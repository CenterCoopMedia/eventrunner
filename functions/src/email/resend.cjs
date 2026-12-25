'use strict';

/**
 * Send one failed email of the email log again, for staff (issue #2446).
 *
 * WHICH ONES. The emails in RESENDABLE: each is sent once by itself, no other
 * screen can send it again, and its text stays true. The two ticket prompts are
 * there only until people can no longer act on them (promptOver). An email
 * with a state of its own (an invoice, an invitation, a ticket, an event) is
 * sent again from the screen that shows that state, so it is not here. The log
 * must hold the whole body, because the stored email is what leaves.
 *
 * A speaker's discussion points are private, so the log has no body of that
 * email. It is written again from what the speaker has saved now, and goes to
 * the organizers' address of now, which staff see on the button (`to`). The
 * row names its speaker by its send-once key, and a new try by `speakerId`.
 * The speaker's record says if it is still needed, and is part of the claim.
 *
 * ONCE. A failed row can be sent again one time. The new try writes a row of
 * its own, and that row can be sent again if it fails too. `resend` on the old
 * row is the claim, taken in a transaction before the email leaves:
 *
 *   state  'started', then 'done', or 'failed' when the new try failed and
 *          its own row could not be written, so this row keeps the button
 *   round  names the send-once key, so two presses from one view send once
 *
 * A try that stops half way stays 'started'. After STALE_MS staff can send it
 * again, and they are told that the email may have arrived. `doubt` on a new
 * row says that an earlier try may have arrived, which a refusal of this one
 * does not take back.
 */

const { transactionalStream } = require('./stream.cjs');

const {
  DISCUSSION_TEMPLATE, claimStaffSend, organizerAddress, organizerEmail, recordStaffSend, speakerIdOfKey, staffSendOf,
} = require('../speakers/discussionPoints.cjs');

const { promptOver } = require('../ticketing/registrationPrompt.cjs');

const COLLECTION = 'sent_emails';
const STALE_MS = 10 * 60 * 1000;
const RESENDABLE = new Set([
  'account.welcome', 'feedback.confirmation', 'speaker.accepted', 'speaker.profile_received',
  'ticket.claim_prompt', 'ticket.get_ticket',
]);

/** The speaker whose discussion points a row was about, or null for any other email. */
const discussionSpeaker = (row) => (row.templateId === DISCUSSION_TEMPLATE ? row.speakerId ?? speakerIdOfKey(row.onceKey) : null);

const millis = (value) => value?.toMillis?.() ?? value?.getTime?.() ?? 0;

/**
 * How a row of the log can be sent again, or null.
 *
 * @param {object} row a stored `sent_emails` document
 * @param {object|null|undefined} event config/event
 * @returns {{ round: number, mayHaveArrived: boolean }|null}
 */
function resendOf(row, nowMs, event) {
  if (row?.status !== 'failed' || promptOver(row.templateId, event, new Date(nowMs))) return null;
  const stored = RESENDABLE.has(row.templateId) && Boolean(row.to) && row.bodyStored !== false && row.bodyTruncated !== true;
  if (!stored && !discussionSpeaker(row)) return null;
  const { resend } = row;
  if (!resend) {
    // A provider that refused an email gave a status. No status means that the
    // connection broke, and the provider may have taken the email.
    return { round: 0, mayHaveArrived: row.doubt === true || !Number.isFinite(row.providerStatus) };
  }
  if (resend.state === 'failed') return { round: resend.round, mayHaveArrived: resend.uncertain === true };
  return resend.state === 'started' && nowMs - millis(resend.at) >= STALE_MS ? { round: resend.round, mayHaveArrived: true } : null;
}

/**
 * @param {{ db, getConfig, sendEmail: Function, now?: () => number }} deps
 * @param {{ id: string, seenRound: number, confirmed: boolean, to?: string }} request
 *   `to` is the organizers' address that staff saw
 * @returns {Promise<'nothing'|'confirm'|'cannot-send'|'sent'|'refused'|'unknown'>}
 */
async function resendFailedEmail({ db, getConfig, sendEmail, now = Date.now }, { id, seenRound, confirmed, to }) {
  const config = await getConfig();
  const channel = transactionalStream(config);
  if (!channel.ok) return 'cannot-send';
  const ref = db.collection(COLLECTION).doc(id);
  const speakerId = discussionSpeaker((await ref.get()).data() ?? {});
  const speakerRef = speakerId && db.collection('speakers').doc(speakerId);
  let discussion = null;
  if (speakerId) {
    const speaker = (await speakerRef.get()).data();
    if (!staffSendOf(speaker, now()) || !to || to !== await organizerAddress(db)) return 'nothing';
    const submission = speaker.discussionPoints;
    const message = await organizerEmail({ db, getConfig, to, speaker, submission });
    if (!message) return 'cannot-send';
    discussion = { message, submission };
  }
  const claim = await db.runTransaction(async (tx) => {
    const row = (await tx.get(ref)).data();
    const speaker = discussion && (await tx.get(speakerRef)).data();
    const needed = discussion && staffSendOf(speaker, now());
    const resend = resendOf(row, now(), config?.event);
    if (discussion && !needed) return { refusal: 'nothing' };
    if (!resend || resend.round !== seenRound || !(discussion || row.html || row.text)) return { refusal: 'nothing' };
    const doubt = resend.mayHaveArrived || needed?.uncertain === true;
    if (doubt && !confirmed) return { refusal: 'confirm' };
    if (discussion && !claimStaffSend({ tx, ref: speakerRef, speaker, submission: discussion.submission, nowMs: now() })) return { refusal: 'nothing' };
    const round = resend.round + 1;
    tx.update(ref, { resend: { state: 'started', round, at: new Date(now()) } });
    return { row, round, doubt };
  });
  if (claim.refusal) return claim.refusal;
  const { row, round, doubt } = claim;
  const onceKey = `email-resend:${id}:${round}`;
  const sent = await sendEmail(discussion ? { ...discussion.message, onceKey } : {
    to: row.to, subject: row.subject, html: row.html ?? undefined, text: row.text ?? undefined,
    tag: row.templateId, source: row.source, onceKey,
    // The stored body is the one that left, legal footer included.
    hasLegalFooterHtml: true, hasLegalFooterText: true,
    ...(channel.stream ? { messageStream: channel.stream } : {}),
  }, { reportPreviousFailure: true });
  const uncertain = Boolean(sent.ambiguous || sent.uncertain);
  // The email core sends on when it cannot write its row (send.cjs).
  const newRow = sent.status === 'sent' ? null : (await db.collection(COLLECTION).where('onceKey', '==', onceKey).limit(1).get()).docs[0];
  if (newRow && (doubt || speakerId)) await newRow.ref.update({ doubt, ...(speakerId ? { speakerId } : {}) });
  if (discussion) {
    const state = sent.status === 'sent' ? 'accepted' : uncertain || doubt ? 'unknown' : 'failed';
    await recordStaffSend({ db, ref: speakerRef, submission: discussion.submission, state });
  }
  const state = newRow || sent.status === 'sent' ? 'done' : 'failed';
  await ref.update({ resend: { state, round, uncertain: uncertain || doubt, at: new Date(now()) } });
  if (sent.status === 'sent') return 'sent';
  return uncertain ? 'unknown' : 'refused';
}

/**
 * Finish `resend` on list rows about discussion points: where the email goes
 * now, and whether the organizers still need it.
 *
 * @param {{ row: object, data: object }[]} entries each list row with its stored fields
 */
async function finishDiscussionRows({ db, entries, nowMs }) {
  const about = entries.filter(({ row, data }) => row.resend && discussionSpeaker(data));
  if (about.length === 0) return;
  const to = await organizerAddress(db);
  const speakers = await Promise.all(about.map(({ data }) => db.collection('speakers').doc(discussionSpeaker(data)).get()));
  about.forEach(({ row }, index) => {
    const needed = to && staffSendOf(speakers[index].data(), nowMs);
    row.resend = needed ? { ...row.resend, to, mayHaveArrived: row.resend.mayHaveArrived || needed.uncertain } : null;
  });
}

module.exports = { finishDiscussionRows, resendFailedEmail, resendOf, STALE_MS, RESENDABLE };
