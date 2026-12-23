'use strict';

/**
 * Send one failed email of the email log again, for staff (issue #2446).
 *
 * WHICH ONES. The emails in RESENDABLE: each is sent once by itself, no other
 * screen can send it again, and its text stays true. An email with a state of
 * its own (an invoice, an invitation, a ticket, an event) is sent again from
 * the screen that shows that state, so it is not here. The log must hold the
 * whole body, because the stored email is what leaves.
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

const COLLECTION = 'sent_emails';
const STALE_MS = 10 * 60 * 1000;
const RESENDABLE = new Set([
  'account.welcome', 'feedback.confirmation', 'speaker.accepted', 'speaker.profile_received',
  'ticket.claim_prompt', 'ticket.get_ticket',
]);

const millis = (value) => value?.toMillis?.() ?? value?.getTime?.() ?? 0;

/**
 * How a row of the log can be sent again, or null.
 *
 * @param {object} row a stored `sent_emails` document
 * @returns {{ round: number, mayHaveArrived: boolean }|null}
 */
function resendOf(row, nowMs) {
  if (row?.status !== 'failed' || !RESENDABLE.has(row.templateId) || !row.to || row.bodyStored === false || row.bodyTruncated === true) return null;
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
 * @param {{ id: string, seenRound: number, confirmed: boolean }} request
 * @returns {Promise<'nothing'|'confirm'|'cannot-send'|'sent'|'refused'|'unknown'>}
 */
async function resendFailedEmail({ db, getConfig, sendEmail, now = Date.now }, { id, seenRound, confirmed }) {
  const channel = transactionalStream(await getConfig());
  if (!channel.ok) return 'cannot-send';
  const ref = db.collection(COLLECTION).doc(id);
  const claim = await db.runTransaction(async (tx) => {
    const row = (await tx.get(ref)).data();
    const resend = resendOf(row, now());
    if (!resend || resend.round !== seenRound || !(row.html || row.text)) return { refusal: 'nothing' };
    if (resend.mayHaveArrived && !confirmed) return { refusal: 'confirm' };
    const round = resend.round + 1;
    tx.update(ref, { resend: { state: 'started', round, at: new Date(now()) } });
    return { row, round, doubt: resend.mayHaveArrived };
  });
  if (claim.refusal) return claim.refusal;
  const { row, round, doubt } = claim;
  const onceKey = `email-resend:${id}:${round}`;
  const sent = await sendEmail({
    to: row.to, subject: row.subject, html: row.html ?? undefined, text: row.text ?? undefined,
    tag: row.templateId, source: row.source, onceKey,
    // The stored body is the one that left, legal footer included.
    hasLegalFooterHtml: true, hasLegalFooterText: true,
    ...(channel.stream ? { messageStream: channel.stream } : {}),
  }, { reportPreviousFailure: true });
  const uncertain = Boolean(sent.ambiguous || sent.uncertain);
  // The email core sends on when it cannot write its row (send.cjs).
  const newRow = sent.status === 'sent' ? null : (await db.collection(COLLECTION).where('onceKey', '==', onceKey).limit(1).get()).docs[0];
  if (newRow && doubt) await newRow.ref.update({ doubt });
  const state = newRow || sent.status === 'sent' ? 'done' : 'failed';
  await ref.update({ resend: { state, round, uncertain: uncertain || doubt, at: new Date(now()) } });
  if (sent.status === 'sent') return 'sent';
  return uncertain ? 'unknown' : 'refused';
}

module.exports = { resendFailedEmail, resendOf, STALE_MS, RESENDABLE };
