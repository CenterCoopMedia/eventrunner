'use strict';

const { verifyAuthToken } = require('../core/auth.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { sendError, methodNotAllowed, internal } = require('../core/errors.cjs');
const { isValidDocId } = require('../cms/store.cjs');
const { validateDiscussionPoints } = require('shared/speakerDiscussion');
const { speakerDisplayName, accountOwnsSpeaker } = require('shared/speaker');
const { loadTemplate } = require('../email/templates.cjs');
const { formatEventTime, render } = require('../email/render.cjs');
const { transactionalStream } = require('../email/stream.cjs');

const TEMPLATE_ID = 'speaker.discussion_points';
const NOTIFICATION_WINDOW_MS = 15 * 60 * 1000;
/** Longer than a save or a staff send can run, so its email has left or never will. */
const SENDING_MS = 10 * 60 * 1000;
const forbidden = () => ({ ok: false, status: 403, code: 'forbidden', message: 'You may only access your own speaker discussion points.' });
const conflict = () => ({ ok: false, status: 409, code: 'revision-conflict', message: 'Your saved discussion points changed. Load the current submission before saving again.' });

const owns = accountOwnsSpeaker;

function submissionView(submission) {
  if (!submission) return null;
  return {
    text: submission.text,
    revision: submission.revision,
    requestId: submission.requestId,
    submittedAt: typeof submission.submittedAt?.toDate === 'function'
      ? submission.submittedAt.toDate().toISOString() : new Date(submission.submittedAt).toISOString(),
    notification: { state: submission.notification?.state || 'unknown' },
  };
}

async function caller(req, res, auth) {
  const decoded = await verifyAuthToken({ auth }, req);
  if (!decoded?.uid) {
    sendError(res, 401, 'unauthorized', 'Authentication required.');
    return null;
  }
  if (!isValidDocId(req.body?.speakerId)) {
    sendError(res, 400, 'bad-request', 'speakerId: Required.');
    return null;
  }
  return decoded.uid;
}

function createGetSpeakerDiscussionPointsHandler({ db, auth, log = console }) {
  return async function getSpeakerDiscussionPoints(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const uid = await caller(req, res, auth);
    if (!uid) return;
    try {
      const snap = await db.collection('speakers').doc(req.body.speakerId).get();
      const stored = snap.exists ? snap.data() : null;
      if (!owns(stored, uid)) {
        const error = forbidden();
        return sendError(res, error.status, error.code, error.message);
      }
      return res.status(200).json({ submission: submissionView(stored.discussionPoints) });
    } catch {
      log.error('Speaker discussion points read failed');
      return internal(res, 'Your discussion points could not be loaded. Keep this page open and try again.');
    }
  };
}

/** Only the first commit of a request may attempt mail. A crash leaves unknown. */
async function saveSubmission({ db, speakerId, uid, fields, now }) {
  const ref = db.collection('speakers').doc(speakerId);
  const nowMs = now();
  return db.runTransaction(async (tx) => {
    const policy = await checkDemoWrites({ db, transaction: tx });
    if (!policy.ok) return policy;
    const snap = await tx.get(ref);
    const speaker = snap.exists ? snap.data() : null;
    if (!owns(speaker, uid)) return forbidden();
    const previous = speaker.discussionPoints;
    if (previous?.requestId === fields.requestId) {
      if (previous.text !== fields.text || previous.revision !== fields.expectedRevision + 1) return conflict();
      return { ok: true, submission: previous, replay: true };
    }
    const revision = previous?.revision || 0;
    if (revision !== fields.expectedRevision || revision >= Number.MAX_SAFE_INTEGER) return conflict();
    // Reserve one mail attempt per speaker window in the save transaction.
    // Later saves keep the reservation, including failed or ambiguous sends.
    const windowStartedAt = previous?.notificationWindowStartedAt;
    const notify = !(typeof windowStartedAt === 'number' && nowMs - windowStartedAt < NOTIFICATION_WINDOW_MS);
    const submission = {
      text: fields.text,
      revision: revision + 1,
      requestId: fields.requestId,
      submittedAt: new Date(nowMs),
      notificationWindowStartedAt: notify ? nowMs : windowStartedAt,
      notification: { state: notify ? 'unknown' : 'omitted' },
    };
    tx.update(ref, { discussionPoints: submission });
    return { ok: true, submission, speaker, replay: false, notify };
  });
}

/** Where the organizers get these emails, or null. */
async function organizerAddress(db) {
  const address = (await db.collection('config').doc('event').get()).data()?.legal?.supportEmail;
  return typeof address === 'string' && address.trim() ? address.trim() : null;
}

/** The email about one submission, or null when this site cannot send it. */
async function organizerEmail({ db, getConfig, to, speaker, submission }) {
  const config = await getConfig();
  const channel = transactionalStream(config);
  if (!channel.ok) return null;
  const { template, override } = await loadTemplate({ db, id: TEMPLATE_ID });
  const rendered = render({
    template, override, config,
    tokenValues: {
      speaker_name: speakerDisplayName(speaker),
      discussion_points: submission.text,
      submission_revision: String(submission.revision),
      submitted_at: formatEventTime(new Date(submissionView(submission).submittedAt), config?.event?.timezone || 'UTC'),
    },
  });
  return {
    to,
    subject: rendered.subject.replace(/\s+/g, ' ').trim(),
    html: rendered.html,
    text: rendered.text,
    tag: TEMPLATE_ID,
    source: 'speaker-discussion-points',
    storeRendered: false,
    hasLegalFooterHtml: rendered.hasLegalFooterHtml,
    hasLegalFooterText: rendered.hasLegalFooterText,
    ...(channel.stream ? { messageStream: channel.stream } : {}),
  };
}

const onceKeyOf = (speakerId, revision) => `speaker-discussion-points:${speakerId}:${revision}`;

/** The speaker that a send-once key above names, or null. */
const speakerIdOfKey = (onceKey) => /^speaker-discussion-points:(.+):\d+$/.exec(onceKey ?? '')?.[1] ?? null;

/**
 * Whether staff can send the organizers what a speaker has saved now, after an
 * email about it failed (email/resend.cjs). Null when the organizers have the
 * newest text, or when a save or another staff send may be sending it at this
 * moment. A staff send has its start in `notification.at` until it finishes.
 *
 * @returns {{ uncertain: boolean }|null} `uncertain` when it may have arrived
 */
function staffSendOf(speaker, nowMs) {
  const saved = speaker?.discussionPoints;
  const state = saved?.notification?.state;
  if (!saved?.text || state === 'accepted') return null;
  const startedAt = saved.notification?.at ?? Date.parse(submissionView(saved).submittedAt);
  if (state === 'unknown' && nowMs - startedAt < SENDING_MS) return null;
  return { uncertain: state === 'unknown' };
}

const roundOf = (saved) => saved.notification?.round ?? 0;

/**
 * Take the send of `submission` for staff, in the caller's transaction. The
 * speaker's record is the claim, so two failed emails about one speaker still
 * make one send. False when the record is not the one that was read.
 */
function claimStaffSend({ tx, ref, speaker, submission, nowMs }) {
  const saved = speaker?.discussionPoints;
  if (saved?.revision !== submission.revision || saved.requestId !== submission.requestId || roundOf(saved) !== roundOf(submission)) return false;
  tx.update(ref, { discussionPoints: { ...saved, notification: { state: 'unknown', round: roundOf(saved) + 1, at: nowMs } } });
  return true;
}

/** Store how that send went, unless the speaker has saved newer text or staff sent again. */
async function recordStaffSend({ db, ref, submission, state }) {
  const round = roundOf(submission) + 1;
  await db.runTransaction(async (tx) => {
    const saved = (await tx.get(ref)).data()?.discussionPoints;
    if (saved?.revision !== submission.revision || saved.requestId !== submission.requestId || roundOf(saved) !== round) return;
    tx.update(ref, { discussionPoints: { ...saved, notification: { state, round } } });
  });
}

async function notifyOrganizers({ db, getConfig, sendEmail, log, speakerId, speaker, submission }) {
  const ref = db.collection('speakers').doc(speakerId);
  const skipped = await db.runTransaction(async (tx) => {
    const policy = await checkDemoWrites({ db, transaction: tx });
    if (!policy.ok) return { state: 'failed' };
    const current = await tx.get(ref);
    const stored = current.exists ? current.data() : null;
    if (!owns(stored, speaker.uid)) return { state: 'unknown' };
    const saved = stored.discussionPoints;
    if (saved?.revision === submission.revision && saved?.requestId === submission.requestId) return null;
    // No mail was attempted for this superseded save. Release only its unused
    // reservation, preserving the newer text and its omitted notification.
    if (Number.isFinite(submission.notificationWindowStartedAt)
        && saved?.notificationWindowStartedAt === submission.notificationWindowStartedAt
        && saved?.notification?.state === 'omitted') {
      tx.update(ref, { discussionPoints: { ...saved, notificationWindowStartedAt: null } });
    }
    return { state: 'unknown' };
  });
  if (skipped) return skipped;
  const to = await organizerAddress(db);
  if (!to) return { state: 'omitted' };
  const message = await organizerEmail({ db, getConfig, to, speaker, submission });
  if (!message) return { state: 'failed' };
  let result;
  try {
    result = await sendEmail({ ...message, onceKey: onceKeyOf(speakerId, submission.revision) });
  } catch {
    // The provider may have accepted the message before the send call threw.
    log.error('Speaker discussion points notification outcome unknown');
    return { state: 'unknown' };
  }
  if (!result || result.skipped || result.ambiguous) return { state: 'unknown' };
  return { state: result.status === 'sent' ? 'accepted' : 'failed' };
}

/** An older provider result must not replace a later submission or its result. */
async function recordNotification({ db, speakerId, uid, submission, notification }) {
  const ref = db.collection('speakers').doc(speakerId);
  return db.runTransaction(async (tx) => {
    const policy = await checkDemoWrites({ db, transaction: tx });
    const snap = await tx.get(ref);
    const current = snap.exists ? snap.data() : null;
    if (!owns(current, uid)) return forbidden();
    const saved = current.discussionPoints;
    if (saved?.revision !== submission.revision || saved?.requestId !== submission.requestId) return conflict();
    if (!policy.ok) return { ok: true, submission: saved };
    if (saved.notification?.state !== 'unknown') return { ok: true, submission: saved };
    const completed = { ...saved, notification };
    tx.update(ref, { discussionPoints: completed });
    return { ok: true, submission: completed };
  });
}

function createSaveSpeakerDiscussionPointsHandler({ db, auth, getConfig, sendEmail, now = Date.now, log = console }) {
  return async function saveSpeakerDiscussionPoints(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const uid = await caller(req, res, auth);
    if (!uid) return;
    const validation = validateDiscussionPoints(req.body);
    if (!validation.ok) return sendError(res, 400, 'bad-request', validation.errors.join(' '));
    const speakerId = req.body.speakerId;
    let result;
    try {
      result = await saveSubmission({ db, speakerId, uid, fields: validation.fields, now });
    } catch {
      log.error('Speaker discussion points save failed');
      return internal(res, 'Your discussion points could not be saved. Keep your text and try again.');
    }
    if (!result.ok) return sendError(res, result.status, result.code, result.message);
    if (result.replay) return res.status(200).json({ submission: submissionView(result.submission), replay: true });
    if (!result.notify) return res.status(200).json({ submission: submissionView(result.submission) });
    let notification;
    try {
      notification = await notifyOrganizers({ db, getConfig, sendEmail, log, speakerId, ...result });
    } catch {
      // Preparation errors can contain private text.
      notification = { state: 'failed' };
      log.error('Speaker discussion points notification preparation failed');
    }
    try {
      const completed = await recordNotification({ db, speakerId, uid, submission: result.submission, notification });
      if (!completed.ok) return sendError(res, completed.status, completed.code, completed.message);
      return res.status(200).json({ submission: submissionView(completed.submission) });
    } catch {
      // The save succeeded even if its mail-result write did not. Replay is safe.
      log.error('Speaker discussion points notification result could not be stored');
      return res.status(200).json({ submission: submissionView(result.submission) });
    }
  };
}

function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const providerName = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secrets = (SEND_SECRETS_BY_PROVIDER[providerName] || []).map(defineSecret);
  const handle = (createHandler) => async (req, res) => {
    const { applyCors, eventAllowedOrigins } = require('../core/http.cjs');
    if (applyCors(req, res, { allowedOrigins: eventAllowedOrigins(process.env), methods: ['POST'] })) return;
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    const getConfig = () => getEventConfig({ db });
    const sendEmail = (message) => {
      const { createEmailCore } = require('../email/send.cjs');
      const { getEmailProvider } = require('../email/providers/index.cjs');
      return createEmailCore({ db, provider: getEmailProvider({ env: process.env }), getConfig }).send(message);
    };
    await createHandler({ db, auth: getAuth(), getConfig, sendEmail })(req, res);
  };
  return {
    getSpeakerDiscussionPoints: onRequest({ region }, handle(createGetSpeakerDiscussionPointsHandler)),
    saveSpeakerDiscussionPoints: onRequest({ region, secrets }, handle(createSaveSpeakerDiscussionPointsHandler)),
  };
}

module.exports = {
  DISCUSSION_TEMPLATE: TEMPLATE_ID,
  organizerAddress,
  speakerIdOfKey,
  organizerEmail,
  staffSendOf,
  claimStaffSend,
  recordStaffSend,
  createGetSpeakerDiscussionPointsHandler,
  createSaveSpeakerDiscussionPointsHandler,
  get handlers() { return buildHandlers(); },
};
