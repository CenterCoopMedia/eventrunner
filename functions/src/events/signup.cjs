'use strict';

/**
 * Sign-up for a small event, with no account.
 *
 *   getEventSignupStatus  GET ?eventId= → { state }: open, full or closed.
 *   submitEventSignup     POST { eventId, name, email, submissionKey,
 *                         honeypot } → { ok, emailed }.
 *   cancelEventSignup     GET and POST at the link in the email. GET shows a
 *                         button and POST cancels, because mail scanners
 *                         fetch every link.
 *
 * ONE RECORD PER PERSON PER EVENT. `event_signups/{id}` where id is a hash of
 * the event and the lowercased address, so a second sign-up finds the first
 * one and nobody takes two places.
 *
 * WHERE. Only a site with the `events` feature on takes sign-ups, because the
 * email links to the event's page and that feature serves it. The cancel link
 * keeps working when the feature is turned off.
 *
 * THE COUNT. `event_signup_totals/{event id}` holds the number of people
 * signed up. It changes only in the transaction that changes a sign-up, so
 * two people cannot take the last place. The event is read in the same
 * transaction, so a sign-up cannot land on an event being deleted
 * (cms/content.cjs refuses to delete one that has sign-ups).
 *
 * WHAT A STRANGER CAN LEARN. Every request takes one path: the limits, then
 * whether the event is open, full or closed. The answer comes from those
 * alone, so it never says who signed up or who cancelled. A full event says
 * "full" to everybody, after the same wait, and emails the person who holds
 * a place their link again. The address limit can stop that email; it does
 * not change the answer. Two things can still hint at a past sign-up: its
 * own requests count against the address limit for a day, and with exactly
 * one place left, a repeat leaves the event open where a new person fills it.
 *
 * REPEATS. The form keeps one submissionKey until it gets an answer. The
 * same key again takes no second place and gets no second confirmation, and
 * `submissions` keeps the accepted keys, so a late copy of an old request
 * cannot undo a cancellation. A later sign-up has a new key and sends the
 * email again, for a person who lost it.
 *
 * The cancel token is stored as it is. Only server code reads this
 * collection, the token cancels this one sign-up and nothing else, and the
 * reminders must repeat the same link. It never goes into a staff answer or
 * a log.
 */

const crypto = require('node:crypto');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { sendError, badRequest, notFound, methodNotAllowed } = require('../core/errors.cjs');
const { internals: { extractClientIp, hashIp } } = require('../telemetry/clientErrors.cjs');
const { internals: { EMAIL_RE, SUBMISSION_KEY_RE, MAX_EMAIL_LEN, MAX_BODY_BYTES } } = require('../admin/feedback.cjs');
const { rateBucketHash } = require('../auth/challenges.cjs');
const { internals: { page, sendPage } } = require('../announcements/suppression.cjs');
const { SMALL_EVENTS_COLLECTION, smallEventSlugError, smallEventSignupState } = require('shared/smallEvent');
const { EVENT_PRIVATE } = require('./meeting.cjs');
const { CANCEL_PATH, cancelUrl, eventTokens, icsAttachment } = require('./eventEmail.cjs');

const SIGNUPS = 'event_signups';
const TOTALS = 'event_signup_totals';
const RATE_LIMITS = 'event_signup_rate_limits';
const MAX_NAME_LENGTH = 120;
// A newsroom or a class can sign up from one network, so that limit is
// generous. The address limit is what protects a stranger's inbox.
const NETWORK_LIMIT = Object.freeze({ max: 30, windowMs: 15 * 60 * 1000 });
const ADDRESS_LIMIT = Object.freeze({ max: 5, windowMs: 24 * 60 * 60 * 1000 });
/** How long everybody waits for "full", so the time does not show that an email left. */
const FULL_ANSWER_MS = 2000;

const REFUSALS = Object.freeze({
  limited: [429, 'rate-limited', 'Too many sign-ups from this address or network. Try again later.'],
  full: [409, 'event-full', 'This event is full. If you already have a place, look for the link in your email.'],
  closed: [409, 'signup-closed', 'Sign-up for this event is closed.'],
  missing: [404, 'not-found', 'This event is not on the site.'],
});

const sha256 = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const signupIdFor = (eventId, email) => sha256(`${eventId}\n${email}`);

/** The timestamps still inside the window, and whether they fill it. */
function readWindow(snap, { max, windowMs }, nowMs) {
  const stored = snap.exists ? snap.data()?.requests : null;
  const requests = (Array.isArray(stored) ? stored : [])
    .filter((at) => typeof at === 'number' && nowMs - at < windowMs);
  return { requests, limited: requests.length >= max };
}

/** @param {unknown} body */
function readSignupRequest(body) {
  const source = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (smallEventSlugError(source.eventId)) return { ok: false, message: 'eventId: must be an event address.' };
  const name = typeof source.name === 'string' ? source.name.trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH || /\p{Cc}/u.test(name)) {
    return { ok: false, message: `name: enter a name of up to ${MAX_NAME_LENGTH} characters.` };
  }
  const email = typeof source.email === 'string' ? source.email.trim().toLowerCase() : '';
  if (email.length > MAX_EMAIL_LEN || !EMAIL_RE.test(email)) return { ok: false, message: 'email: enter a valid email address.' };
  if (typeof source.submissionKey !== 'string' || !SUBMISSION_KEY_RE.test(source.submissionKey)) {
    return { ok: false, message: 'submissionKey: must be 8-128 characters of [A-Za-z0-9_-].' };
  }
  return { ok: true, eventId: source.eventId, name, email, submissionKey: source.submissionKey };
}

/** Take a place, or find the one this address already holds. */
async function storeSignup({ db, request, ipHash, nowMs }) {
  const { eventId, name, email, submissionKey } = request;
  const signupId = signupIdFor(eventId, email);
  const refs = {
    features: db.collection('config').doc('features'),
    event: db.collection(SMALL_EVENTS_COLLECTION).doc(eventId),
    signup: db.collection(SIGNUPS).doc(signupId),
    total: db.collection(TOTALS).doc(eventId),
    network: db.collection(RATE_LIMITS).doc(`network-${ipHash}`),
    address: db.collection(RATE_LIMITS).doc(`address-${sha256(`${eventId}\n${rateBucketHash(email)}`)}`),
  };
  return db.runTransaction(async (tx) => {
    const [features, event, signup, total, network, address] = await Promise.all(Object.values(refs).map((ref) => tx.get(ref)));
    const stored = signup.exists ? signup.data() : null;
    const registered = stored?.status === 'registered';
    const found = (record) => ({ outcome: 'registered', signupId, signup: record, event: event.data() });
    const submissions = stored?.submissions ?? [];

    const windows = [[refs.network, readWindow(network, NETWORK_LIMIT, nowMs)], [refs.address, readWindow(address, ADDRESS_LIMIT, nowMs)]];
    const [networkLimited, addressLimited] = windows.map(([, window]) => window.limited);
    const count = total.exists ? total.data().registered : 0;
    const state = features.data()?.events === true && event.exists
      ? smallEventSignupState(event.data(), count, nowMs) : null;
    if (networkLimited || (state === 'open' && addressLimited)) return { outcome: 'limited' };
    const at = new Date(nowMs);
    for (const [ref, { requests, limited }] of windows) {
      if (!limited) tx.set(ref, { requests: [...requests, nowMs], updatedAt: at });
    }

    if (state !== 'open') {
      return { ...(state === 'full' && registered && !addressLimited ? found(stored) : {}), outcome: state ?? 'missing' };
    }
    // Cancelled since or not: the email's own key keeps it from sending again.
    if (submissions.includes(submissionKey)) return found(stored);

    const kept = [...submissions, submissionKey];
    const record = registered ? { ...stored, submissions: kept } : {
      eventId,
      name,
      email,
      status: 'registered',
      submissions: kept,
      cancelToken: crypto.randomBytes(32).toString('hex'),
      registeredAt: at,
      cancelledAt: null,
    };
    tx.set(refs.signup, record);
    if (!registered) tx.set(refs.total, { registered: count + 1 });
    return found(record);
  });
}

/** Give the place back. A repeat finds it already given back. */
async function cancelSignup({ db, signupId, token, nowMs }) {
  const ref = db.collection(SIGNUPS).doc(signupId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || !tokenMatches(snap.data(), token)) return false;
    const signup = snap.data();
    if (signup.status !== 'registered') return true;
    const totalRef = db.collection(TOTALS).doc(signup.eventId);
    const total = await tx.get(totalRef);
    tx.update(ref, { status: 'cancelled', cancelledAt: new Date(nowMs) });
    tx.set(totalRef, { registered: Math.max(0, (total.data()?.registered ?? 0) - 1) });
    return true;
  });
}

function tokenMatches(signup, token) {
  return crypto.timingSafeEqual(Buffer.from(sha256(signup.cancelToken)), Buffer.from(sha256(token)));
}

/** @returns {Promise<boolean>} whether the provider accepted the email */
async function sendConfirmation({ db, sendEmail, canAttach, getConfig, result, request, nowMs, log }) {
  const { outcome, signupId, signup, event } = result;
  try {
    const { renderAttendeeTemplate } = require('../email/attendeeTemplates.cjs');
    const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
    const { getDefaultTemplate } = require('../email/templates.cjs');
    const { transactionalStream } = require('../email/stream.cjs');
    const config = await getConfig();
    const channel = transactionalStream(config);
    const cancel = cancelUrl(config, signupId, signup.cancelToken);
    if (!channel.ok || !cancel) {
      log.error('event sign-up email cannot be sent', { reason: channel.ok ? 'no-site-url' : 'transactional-stream' });
      return false;
    }
    const meetingSnap = await db.collection(EVENT_PRIVATE).doc(signup.eventId).get();
    const about = {
      config, eventId: signup.eventId, event, language: attendeeLanguage(null, config?.event),
      meeting: meetingSnap.exists ? meetingSnap.data() : null,
    };
    const template = getDefaultTemplate('event.signup_confirmation');
    const rendered = renderAttendeeTemplate({
      template, override: null, config, language: about.language, now: () => new Date(nowMs),
      tokenValues: { ...eventTokens(about), cancel_url: cancel },
    });
    const sent = await sendEmail({
      to: signup.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      tag: template.id,
      source: 'event-signup',
      // "Full" has a key of its own, so its email cannot stand in for the
      // confirmation when the same request is accepted later.
      onceKey: `event-signup:${signupId}:${outcome === 'full' ? 'full:' : ''}${request.submissionKey}`,
      storeRendered: rendered.storeRendered,
      hasLegalFooterHtml: rendered.hasLegalFooterHtml,
      hasLegalFooterText: rendered.hasLegalFooterText,
      ...(canAttach ? { attachments: [icsAttachment({ ...about, now: new Date(nowMs) })] } : {}),
      ...(channel.stream ? { messageStream: channel.stream } : {}),
    }, { reportPreviousFailure: true });
    // `accepted` is false while an earlier call with this key still waits for
    // the provider, which can refuse the message.
    return sent?.status === 'sent' && sent.accepted !== false;
  } catch (err) {
    log.error('event sign-up email failed', { signupId, error: String(err?.message || err) });
    return false;
  }
}

/**
 * @param {{ db, getConfig, sendEmail: Function, canAttach?: boolean,
 *           now?: () => number, wait?: (ms: number) => Promise<void>, log?: Console }} deps
 */
function createSubmitEventSignupHandler({
  db, getConfig, sendEmail, canAttach = false, now = Date.now, wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), log = console,
}) {
  return async function submitEventSignup(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    if (req.rawBody?.length > MAX_BODY_BYTES) return sendError(res, 413, 'payload-too-large', 'The request is too large.');
    const request = readSignupRequest(req.body);
    if (!request.ok) return badRequest(res, request.message);
    // A bot learns nothing: the same answer as a sign-up, before any read.
    if (typeof req.body.honeypot === 'string' && req.body.honeypot.trim()) {
      return res.status(200).json({ ok: true, emailed: true });
    }
    const policy = await checkDemoWrites({ db });
    if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);

    const nowMs = now();
    let result;
    try {
      result = await storeSignup({ db, request, ipHash: hashIp(extractClientIp(req)), nowMs });
    } catch (err) {
      log.error('event sign-up write failed', err);
      return sendError(res, 500, 'internal', 'You are not signed up yet. Try again.');
    }
    const sending = result.signup
      ? sendConfirmation({ db, sendEmail, canAttach, getConfig, result, request, nowMs, log }) : false;
    if (result.outcome !== 'registered') {
      if (result.outcome === 'full') await wait(FULL_ANSWER_MS);
      sendError(res, ...REFUSALS[result.outcome]);
      await sending;
      return undefined;
    }
    // The place is taken whether or not the email leaves. `emailed: false`
    // tells the form to say so and to offer another try under a new key.
    return res.status(200).json({ ok: true, emailed: await sending });
  };
}

/** @param {{ db, now?: () => number }} deps */
function createGetEventSignupStatusHandler({ db, now = Date.now }) {
  return async function getEventSignupStatus(req, res) {
    if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);
    const eventId = req.query?.eventId;
    if (smallEventSlugError(eventId)) return badRequest(res, 'eventId: must be an event address.');
    const [features, event, total] = await Promise.all([
      db.collection('config').doc('features').get(),
      db.collection(SMALL_EVENTS_COLLECTION).doc(eventId).get(), db.collection(TOTALS).doc(eventId).get(),
    ]);
    const state = features.data()?.events === true && event.exists
      ? smallEventSignupState(event.data(), total.exists ? total.data().registered : 0, now()) : null;
    if (!state) return notFound(res, 'This event does not take sign-ups here.');
    res.set('Cache-Control', 'no-store');
    return res.status(200).json({ state });
  };
}

/** @param {{ db, now?: () => number, log?: Console }} deps */
function createCancelEventSignupHandler({ db, now = Date.now, log = console }) {
  return async function cancelEventSignup(req, res) {
    if (req.method === 'OPTIONS') {
      // The deploy smoke job preflights every export; no CORS is granted.
      res.set('Allow', 'GET, POST');
      return res.status(204).send('');
    }
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.set('Allow', 'GET, POST');
      return sendPage(res, 405, page({ title: 'Cancel a sign-up', body: 'Open the link from your email.' }));
    }
    const { s: signupId, t: token } = req.query ?? {};
    const invalid = () => sendPage(res, 400, page({
      title: 'This link is not valid', body: 'Copy the whole link from your email, or reply to the email to ask the organizers.',
    }));
    if (![signupId, token].every((value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value))) return invalid();
    try {
      const snap = await db.collection(SIGNUPS).doc(signupId).get();
      if (!snap.exists || !tokenMatches(snap.data(), token)) return invalid();
      const event = await db.collection(SMALL_EVENTS_COLLECTION).doc(snap.data().eventId).get();
      const title = event.exists ? event.data().title : 'this event';
      const done = () => sendPage(res, 200, page({
        title: 'Your sign-up is cancelled', body: `You are no longer signed up for ${title}. You will get no more email about it.`,
      }));
      if (snap.data().status !== 'registered') return done();
      if (req.method === 'GET') {
        return sendPage(res, 200, page({
          title: 'Cancel your sign-up', body: `Give up your place at ${title}?`,
          // A query-only action posts back to the path this page came from.
          form: { action: `?${new URLSearchParams({ s: signupId, t: token })}`, label: 'Cancel my sign-up' },
        }));
      }
      const policy = await checkDemoWrites({ db });
      if (!policy.ok) return sendPage(res, policy.status || 503, page({ title: 'Nothing changed', body: policy.message }));
      return await cancelSignup({ db, signupId, token, nowMs: now() }) ? done() : invalid();
    } catch (err) {
      log.error('cancelEventSignup failed', err);
      return sendPage(res, 500, page({ title: 'Nothing changed', body: 'The server could not cancel this sign-up. Try the link again later.' }));
    }
  };
}

/** Deployable exports. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  const { withEventCors } = require('../core/http.cjs');
  const { appCheckEnforced, withAppCheckGate } = require('../auth/otp.cjs').internals;
  const { getDb, getAppCheck } = require('../core/firestore.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const providerName = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secrets = (SEND_SECRETS_BY_PROVIDER[providerName] || []).map(defineSecret);
  const gated = (handler) => withEventCors(withAppCheckGate(handler, { enforced: appCheckEnforced(process.env), getAppCheck }), ['POST']);

  return {
    submitEventSignup: onRequest({ region, secrets }, async (req, res) => {
      const { getEventConfig } = require('../core/config.cjs');
      const { getEmailProvider } = require('../email/providers/index.cjs');
      const { createEmailCore } = require('../email/send.cjs');
      const db = getDb();
      const getConfig = () => getEventConfig({ db });
      const provider = getEmailProvider({ env: process.env });
      const { send } = createEmailCore({ db, provider, getConfig });
      await createSubmitEventSignupHandler({
        db, getConfig, sendEmail: send, canAttach: provider.capabilities?.attachments === true,
      })(req, res);
    }, { admit: gated }),
    getEventSignupStatus: onRequest({ region }, withEventCors(async (req, res) => {
      await createGetEventSignupStatusHandler({ db: getDb() })(req, res);
    }, ['GET'])),
    // Reached from a mail client through the site's rewrite, so no CORS.
    cancelEventSignup: onRequest({ region }, async (req, res) => {
      await createCancelEventSignupHandler({ db: getDb() })(req, res);
    }),
  };
}

module.exports = {
  get handlers() { return buildHandlers(); },
  SIGNUPS,
  TOTALS,
  createSubmitEventSignupHandler,
  createGetEventSignupStatusHandler,
  createCancelEventSignupHandler,
  internals: { signupIdFor, CANCEL_PATH, NETWORK_LIMIT, ADDRESS_LIMIT, FULL_ANSWER_MS },
};
