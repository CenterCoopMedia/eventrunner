'use strict';

/**
 * Contact form (issue #2099): a visitor writes to the organizers from the
 * site's Contact page, with no mail app on their device.
 *
 *   submitContactMessage POST { email, topic, message, honeypot,
 *                        submissionKey } — unauthenticated.
 *
 * The recipient is `config/event.legal.contactEmail` of the project this
 * function is deployed in, never a value from the request. Each event is
 * its own project, so one event's form cannot reach another event's inbox.
 * An event with no contactEmail has no form, and this answers 404.
 *
 * The message goes out from the event's verified sender with the visitor's
 * address as Reply-To, so the organizer answers with an ordinary reply.
 *
 * Abuse handling is the feedback endpoint's (admin/feedback.cjs): size caps,
 * the hidden honeypot field, its per-IP-hash rate-limit window over this
 * form's own collection, and `submissionKey` as the stored row's id. A retry
 * of the same text replays the row, and the send-once key stops a second
 * email. Changed text under a used key answers 409.
 *
 * A definite failed send answers 502 with code `send-failed`. The client
 * keeps the message and sends it again under a new key, because the
 * send-once claim of a failed key reports the same failure on every replay.
 * An outcome that is not yet known answers 503 `unconfirmed`, and the client
 * keeps the key (see the handler).
 */

const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { sendError, badRequest, notFound, methodNotAllowed } = require('../core/errors.cjs');
const { internals: clientErrorInternals } = require('../telemetry/clientErrors.cjs');
const { internals: feedbackInternals } = require('../admin/feedback.cjs');

const { CONTACT_HEADER } = require('../email/siteMail.cjs');

const { extractClientIp, hashIp } = clientErrorInternals;
const {
  truncateString, feedbackRateLimitWindow, EMAIL_RE, SUBMISSION_KEY_RE,
  MAX_MESSAGE_LEN, MAX_EMAIL_LEN, MAX_BODY_BYTES,
} = feedbackInternals;

const MESSAGE_COLLECTION = 'contact_messages';
const RATE_LIMIT_COLLECTION = 'contact_rate_limits';

/** Topic values the form offers, with the label the organizer's email shows. */
const TOPICS = Object.freeze({
  general: 'General question',
  registration: 'Registration and tickets',
  program: 'Program and speakers',
  sponsors: 'Sponsors and partners',
  press: 'Press',
  other: 'Something else',
});

/** The configured inbox, or null when this event has no contact form. */
function contactInbox(config) {
  const value = config?.event?.legal?.contactEmail;
  return typeof value === 'string' && EMAIL_RE.test(value.trim()) ? value.trim() : null;
}

/** Store one message row and spend its rate-limit slot atomically. */
async function storeMessage({ db, id, email, topic, message, ipHash, nowMs }) {
  const ref = db.collection(MESSAGE_COLLECTION).doc(id);
  const limitRef = db.collection(RATE_LIMIT_COLLECTION).doc(ipHash);
  return db.runTransaction(async (tx) => {
    const limitSnap = await tx.get(limitRef);
    const window = feedbackRateLimitWindow(limitSnap.exists ? limitSnap.data()?.requests : null, nowMs);
    if (window.limited) return { outcome: 'limited', retryAfterMs: window.retryAfterMs };
    const snap = await tx.get(ref);
    const at = new Date(nowMs);
    tx.set(limitRef, { requests: [...window.requests, nowMs], updatedAt: at });
    if (snap.exists) {
      const stored = snap.data() || {};
      const same = stored.email === email && stored.topic === topic && stored.message === message;
      return { outcome: same ? 'replayed' : 'changed' };
    }
    tx.create(ref, { email, topic, message, ipHash, createdAt: at });
    return { outcome: 'stored' };
  });
}

/**
 * @param {{ db: FirebaseFirestore.Firestore,
 *           sendEmail: (m: object, o?: object) => Promise<object>,
 *           getConfig: () => Promise<object>,
 *           now?: () => number, log?: Pick<Console, 'error'> }} deps
 */
function createSubmitContactMessageHandler({ db, sendEmail, getConfig, now = Date.now, log = console }) {
  return async function submitContactMessage(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    if (req.rawBody?.length > MAX_BODY_BYTES) {
      return sendError(res, 413, 'payload-too-large', 'The message is too large.');
    }

    const email = truncateString(req.body?.email, MAX_EMAIL_LEN);
    if (!email || !EMAIL_RE.test(email)) return badRequest(res, 'email: must be a valid address.');
    const topic = req.body?.topic;
    if (!Object.hasOwn(TOPICS, topic)) return badRequest(res, `topic: must be one of ${Object.keys(TOPICS).join(', ')}.`);
    const message = truncateString(req.body?.message, MAX_MESSAGE_LEN);
    if (!message) return badRequest(res, 'message is required.');
    const submissionKey = req.body?.submissionKey;
    if (typeof submissionKey !== 'string' || !SUBMISSION_KEY_RE.test(submissionKey)) {
      return badRequest(res, 'submissionKey: must be 8-128 characters of [A-Za-z0-9_-].');
    }

    // A bot learns nothing: the same answer as a delivered message, before
    // any read or write.
    if (typeof req.body?.honeypot === 'string' && req.body.honeypot.trim()) {
      res.status(201).json({ ok: true });
      return;
    }

    const config = await getConfig();
    const inbox = contactInbox(config);
    if (!inbox) return notFound(res, 'This event has no contact form.');

    const policy = await checkDemoWrites({ db });
    if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);

    const replyTo = email.toLowerCase();
    let stored;
    try {
      stored = await storeMessage({
        db, id: submissionKey, email: replyTo, topic, message,
        ipHash: hashIp(extractClientIp(req)), nowMs: now(),
      });
    } catch (err) {
      log.error('contact message write failed', err);
      return sendError(res, 500, 'internal', 'Your message could not be saved. Try again.');
    }
    if (stored.outcome === 'limited') {
      const retryAfterSeconds = stored.retryAfterMs ? Math.ceil(stored.retryAfterMs / 1000) : null;
      if (retryAfterSeconds) res.set('Retry-After', String(retryAfterSeconds));
      return sendError(res, 429, 'rate-limited', 'Too many messages from this connection. Try again later.');
    }
    if (stored.outcome === 'changed') {
      return sendError(res, 409, 'conflict', 'submissionKey: already used. Send the message again.');
    }

    const eventName = config?.event?.name || 'the event';
    let result;
    try {
      result = await sendEmail({
        to: inbox,
        replyTo,
        subject: `Contact form: ${TOPICS[topic]}`,
        text: [
          `A visitor wrote to ${eventName} through the site's Contact page.`,
          '',
          `From: ${replyTo}`,
          `Topic: ${TOPICS[topic]}`,
          '',
          message,
          '',
          'Reply to this email to answer the visitor.',
        ].join('\n'),
        // The inbox can be the site's own address (email/siteMail.cjs).
        headers: { [CONTACT_HEADER]: '1' },
        tag: 'contact.message',
        source: 'contact',
        onceKey: `contact-message:${submissionKey}`,
      }, { reportPreviousFailure: true });
    } catch (err) {
      // A throw after the claim leaves the provider's answer unknown.
      log.error('contact message send failed', err);
      result = { status: 'failed', ambiguous: true };
    }
    // An outcome that may yet change, or may have reached the inbox, is
    // `unconfirmed`: the client keeps the message and its key, so a retry
    // replays this claim instead of sending a second email. A replay of a
    // send still in flight (accepted: false), a provider answer lost after
    // acceptance (ambiguous), or a claim recorded as uncertain all land here.
    if (result?.status === 'sent' && result.accepted === false) {
      return sendError(res, 503, 'unconfirmed', 'Your message is still being sent.');
    }
    if (result?.status !== 'sent' && (result?.ambiguous || result?.uncertain)) {
      return sendError(res, 503, 'unconfirmed', 'We could not confirm that your message was sent.');
    }
    if (result?.status !== 'sent') {
      return sendError(res, 502, 'send-failed', 'Your message could not be sent.');
    }
    res.status(201).json({ ok: true, id: submissionKey });
  };
}

/** Deployable export: submitContactMessage. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  const { withEventCors } = require('../core/http.cjs');

  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const providerName = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secrets = (SEND_SECRETS_BY_PROVIDER[providerName] || []).map(defineSecret);

  return {
    submitContactMessage: onRequest({ region, secrets }, withEventCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getEventConfig } = require('../core/config.cjs');
      const { getEmailProvider } = require('../email/providers/index.cjs');
      const { createEmailCore } = require('../email/send.cjs');
      const db = getDb();
      const getConfig = () => getEventConfig({ db });
      const emailCore = createEmailCore({ db, provider: getEmailProvider({ env: process.env }), getConfig });
      await createSubmitContactMessageHandler({ db, sendEmail: emailCore.send, getConfig })(req, res);
    })),
  };
}

module.exports = {
  createSubmitContactMessageHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { TOPICS, MESSAGE_COLLECTION, RATE_LIMIT_COLLECTION, contactInbox },
};
