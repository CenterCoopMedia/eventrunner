'use strict';

/**
 * The event email list of an organization site (#2212).
 *
 *   requestEventEmails      POST { email, language, submissionKey, honeypot }
 *                           → { ok, emailed }. Emails a confirm link.
 *   confirmEventEmails      GET and POST at that link. GET shows a button and
 *                           POST joins, because mail scanners fetch every link.
 *
 *   Staff:
 *   getEventEmailList       POST → { subscribers }, oldest first.
 *   exportEventEmailList    POST → { filename, csv, rowCount }.
 *   deleteEventEmailPerson  POST { subscriberId } → { ok }.
 *
 * ONLY A CONFIRMED ADDRESS IS ON THE LIST. Anyone can type an address that is
 * not theirs. A request waits in `event_email_requests/{id}` for 7 days, and
 * the link in the email moves it to `event_email_subscribers/{id}` with the
 * words the person agreed to and the time. The id is the address's suppression
 * id (announcements/suppression.cjs), so one address is one record.
 *
 * LEAVING. The unsubscribe link of every announcement deletes both records and
 * leaves a suppression record. Only a request made after that has a working
 * link, so an old email cannot put a person back. Confirming it removes the
 * suppression record, and then the email provider's own block. When that block
 * stays, or nobody knows, `emailBlock` on the person says so to staff and the
 * page says so to the person (#2323).
 *
 * WHAT A STRANGER CAN LEARN. Nothing about who is on the list: every address
 * takes the same path and gets the same email and the same answer. The address
 * limit covers a whole week, so a stranger can cause few emails, to an address
 * that unsubscribed as to any other.
 *
 * WHERE. Only a site with small events on, and with `eventEmails` on. Turning
 * either off stops requests and confirmations. Unsubscribing keeps working.
 *
 * The confirm token is stored as it is. Only server code reads these
 * collections, and it never goes into a staff answer or a log.
 */

const crypto = require('node:crypto');
const { eventEmailConsent, organizerName } = require('shared/organizer');
const { requireAdmin } = require('../core/auth.cjs');
const { eventPageUrl } = require('../core/config.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { internals: { extractClientIp, hashIp } } = require('../telemetry/clientErrors.cjs');
const { internals: { EMAIL_RE, SUBMISSION_KEY_RE, MAX_EMAIL_LEN, MAX_BODY_BYTES } } = require('../admin/feedback.cjs');
const { rateBucketHash } = require('../auth/challenges.cjs');
const {
  SUPPRESSIONS, SUBSCRIBERS, SUBSCRIBER_REQUESTS, suppressionIdFor, liftProviderBlock, recordSuppression, saveEmailBlock, internals: { page, sendPage, signaturesMatch },
} = require('../announcements/suppression.cjs');
const { eventClock } = require('../admin/exportRecords.cjs');
const { internals: { csvFile, isoOf } } = require('./signupList.cjs');
const { internals: { readWindow } } = require('./signup.cjs');
const { eventEmailFrom, organizerFrame } = require('./eventEmail.cjs');

// Below a reserved address, so no page that a client made can be there.
const CONFIRM_PATH = '/tickets/confirm-emails';
const RATE_LIMITS = 'event_email_rate_limits';
const ADMIN_LOGS = 'admin_logs';
const TEMPLATE_ID = 'event.email_confirmation';
const DAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_TTL_MS = 7 * DAY_MS;
const NETWORK_LIMIT = Object.freeze({ max: 30, windowMs: 15 * 60 * 1000 });
const ADDRESS_LIMIT = Object.freeze({ max: 3, windowMs: REQUEST_TTL_MS });
const ID_RE = /^[0-9a-f]{64}$/;
const SWEEP_BATCH = 200;
const MAX_SWEEP_BATCHES = 10;

const isOn = (features) => features?.events === true && features?.eventEmails === true;
const millisOf = (value) => (value?.toDate?.() ?? value)?.getTime?.() ?? 0;

/** @param {unknown} body */
function readRequest(body) {
  const source = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const email = typeof source.email === 'string' ? source.email.trim().toLowerCase() : '';
  if (email.length > MAX_EMAIL_LEN || !EMAIL_RE.test(email)) return { ok: false, message: 'email: enter a valid email address.' };
  if (typeof source.submissionKey !== 'string' || !SUBMISSION_KEY_RE.test(source.submissionKey)) {
    return { ok: false, message: 'submissionKey: must be 8-128 characters of [A-Za-z0-9_-].' };
  }
  return { ok: true, email, language: source.language, submissionKey: source.submissionKey };
}

/** Store the request, or find the one that still waits, so every link sent for it works. */
async function storeRequest({ db, email, language, consent, ipHash, nowMs }) {
  const id = suppressionIdFor(email);
  const refs = {
    features: db.collection('config').doc('features'),
    request: db.collection(SUBSCRIBER_REQUESTS).doc(id),
    network: db.collection(RATE_LIMITS).doc(`network-${ipHash}`),
    address: db.collection(RATE_LIMITS).doc(`address-${rateBucketHash(email)}`),
  };
  return db.runTransaction(async (tx) => {
    const [features, request, network, address] = await Promise.all(Object.values(refs).map((ref) => tx.get(ref)));
    if (!isOn(features.data())) return { outcome: 'missing' };
    const windows = [[refs.network, readWindow(network, NETWORK_LIMIT, nowMs)], [refs.address, readWindow(address, ADDRESS_LIMIT, nowMs)]];
    if (windows.some(([, { limited }]) => limited)) return { outcome: 'limited' };
    const at = new Date(nowMs);
    for (const [ref, { requests }] of windows) tx.set(ref, { requests: [...requests, nowMs], updatedAt: at });
    const token = isWaiting(request, nowMs) ? request.data().token : crypto.randomBytes(32).toString('hex');
    tx.set(refs.request, { email, language, consent, token, requestedAt: at });
    return { outcome: 'waiting', id, token };
  });
}

const isWaiting = (snap, nowMs) => snap.exists && nowMs - millisOf(snap.data().requestedAt) < REQUEST_TTL_MS;

/** @returns {Promise<boolean>} whether the provider accepted the email */
async function sendConfirmation({ sendEmail, config, log }, { id, token, email, language, submissionKey, nowMs }) {
  const { renderAttendeeTemplate } = require('../email/attendeeTemplates.cjs');
  const { getDefaultTemplate } = require('../email/templates.cjs');
  const { transactionalStream } = require('../email/stream.cjs');
  try {
    const channel = transactionalStream(config);
    const url = eventPageUrl(config, CONFIRM_PATH);
    if (!channel.ok || !url) {
      log.error('event email confirmation cannot be sent', { reason: channel.ok ? 'no-site-url' : 'transactional-stream' });
      return false;
    }
    const rendered = renderAttendeeTemplate({
      template: getDefaultTemplate(TEMPLATE_ID), override: null, config, language, now: () => new Date(nowMs),
      tokenValues: { ...organizerFrame(config), confirm_url: `${url}?${new URLSearchParams({ r: id, t: token })}` },
    });
    const sent = await sendEmail({
      to: email,
      from: eventEmailFrom(config),
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      tag: TEMPLATE_ID,
      source: 'event-emails',
      onceKey: `event-emails:${id}:${submissionKey}`,
      storeRendered: rendered.storeRendered,
      hasLegalFooterHtml: rendered.hasLegalFooterHtml,
      hasLegalFooterText: rendered.hasLegalFooterText,
      ...(channel.stream ? { messageStream: channel.stream } : {}),
    }, { reportPreviousFailure: true });
    return sent?.status === 'sent' && sent.accepted !== false;
  } catch (err) {
    log.error('event email confirmation failed', { error: String(err?.message || err) });
    return false;
  }
}

/** @param {{ db, getConfig, sendEmail: Function, now?: () => number, log?: Console }} deps */
function createRequestEventEmailsHandler({ db, getConfig, sendEmail, now = Date.now, log = console }) {
  const { requestLanguage } = require('../email/attendeeLanguage.cjs');
  return async function requestEventEmails(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    if (req.rawBody?.length > MAX_BODY_BYTES) return sendError(res, 413, 'payload-too-large', 'The request is too large.');
    const request = readRequest(req.body);
    if (!request.ok) return badRequest(res, request.message);
    // A bot learns nothing: the same answer as a request, before any read.
    if (typeof req.body.honeypot === 'string' && req.body.honeypot.trim()) {
      return res.status(200).json({ ok: true, emailed: true });
    }
    const policy = await checkDemoWrites({ db });
    if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);
    const nowMs = now();
    const { email, submissionKey } = request;
    let config;
    let language;
    let result;
    try {
      config = await getConfig();
      language = requestLanguage(config.event, request.language);
      result = await storeRequest({
        db, email, language, consent: eventEmailConsent(organizerName(config), language), ipHash: hashIp(extractClientIp(req)), nowMs,
      });
    } catch (err) {
      log.error('event email request failed', { error: String(err?.message || err) });
      return internal(res, 'Your address was not saved. Try again.');
    }
    if (result.outcome === 'missing') return notFound(res, 'This site has no event emails.');
    if (result.outcome === 'limited') {
      return sendError(res, 429, 'rate-limited', 'Too many requests for this address or network. Look for the email we sent, or try again later.');
    }
    const emailed = await sendConfirmation({ sendEmail, config, log }, { ...result, email, language, submissionKey, nowMs });
    return res.status(200).json({ ok: true, emailed });
  };
}

/** What the link can do now: 'joined' already, 'waiting', or null for a link that does not work. */
function linkState({ request, subscriber, token, nowMs }) {
  if (subscriber.exists && signaturesMatch(subscriber.data().token, token)) return 'joined';
  return isWaiting(request, nowMs) && signaturesMatch(request.data().token, token) ? 'waiting' : null;
}

/** Put the person on the list. A repeat finds them there. */
async function confirm({ db, id, token, nowMs }) {
  const refs = [
    db.collection('config').doc('features'), db.collection(SUBSCRIBER_REQUESTS).doc(id),
    db.collection(SUBSCRIBERS).doc(id), db.collection(SUPPRESSIONS).doc(id),
  ];
  return db.runTransaction(async (tx) => {
    const [features, request, subscriber, suppression] = await Promise.all(refs.map((ref) => tx.get(ref)));
    const state = linkState({ request, subscriber, token, nowMs });
    if (state !== 'waiting') return state;
    if (!isOn(features.data())) return 'off';
    const at = new Date(nowMs);
    // Unknown until the provider has answered, so a crash here is not a silent block.
    tx.set(refs[2], { ...request.data(), confirmedAt: at, emailBlock: 'unknown' });
    tx.delete(refs[1]);
    if (suppression.exists) {
      tx.delete(refs[3]);
      tx.set(db.collection(ADMIN_LOGS).doc(), {
        action: 'confirmEventEmails', docPath: `${SUPPRESSIONS}/${id}`, uid: null, email: null, at, details: { suppression: 'removed' },
      });
    }
    return 'joined';
  });
}

/** What the page says, in the language of the person's request. */
const pageText = (name, language) => {
  const say = (en, es) => (language === 'es' ? es : en);
  return {
    waiting: { title: say('Confirm your email address', 'Confirma tu dirección de correo'), label: say('Get event emails', 'Recibir correos') },
    off: { title: say('Nothing changed', 'Nada cambió'), body: say(`${name} does not send event emails now.`, `${name} no envía correos sobre eventos ahora.`) },
    joined: {
      title: say('You are on the list', 'Ya estás en la lista'),
      body: say(`${name} will email you about its events. Every email has a link to unsubscribe.`,
        `${name} te enviará correos sobre sus eventos. Cada correo tiene un enlace para dejar de recibirlos.`),
    },
    refused: {
      title: say('You are on the list, but our emails may not reach you', 'Ya estás en la lista, pero es posible que no recibas nuestros correos'),
      body: say('Our email service blocks your address. This can happen when an earlier email was reported as spam. For help, reply to the email with the link that you just opened.',
        'Nuestro servicio de correo bloquea tu dirección. Esto puede pasar cuando un correo anterior se marcó como spam. Para pedir ayuda, responde al correo con el enlace que acabas de abrir.'),
    },
    newer: {
      title: say('You are not on the list', 'No estás en la lista'),
      body: say('You unsubscribed after you confirmed. To get event emails again, ask for them on the site.',
        'Dejaste de recibir los correos después de confirmar. Para recibirlos otra vez, pídelos en el sitio.'),
    },
    unknown: {
      title: say('You are on the list, but our emails may not reach you yet', 'Ya estás en la lista, pero es posible que todavía no recibas nuestros correos'),
      body: say('We could not check whether our email service blocks your address. Try again in a few minutes. If you see this page again, reply to the email with the link that you just opened.',
        'No pudimos comprobar si nuestro servicio de correo bloquea tu dirección. Inténtalo de nuevo en unos minutos. Si vuelves a ver esta página, responde al correo con el enlace que acabas de abrir.'),
      label: say('Try again', 'Intentar de nuevo'),
    },
  };
};

/**
 * After the person confirmed, and only then: remove the provider's block, and
 * keep the outcome. A failure to keep it leaves `unknown`, which is safe.
 */
async function openDelivery({ db, config, getProvider, id, now, log }) {
  let shown = 'unknown';
  try {
    // A person who left meanwhile keeps the provider's block.
    const person = (await db.collection(SUBSCRIBERS).doc(id).get()).data();
    if (!person) return 'none';
    const { outcome, at } = await liftProviderBlock({ getProvider, config, email: person.email, askedAt: millisOf(person.confirmedAt), log });
    // The provider's own report of a newer opt-out has not arrived yet. The page
    // says that the person is off the list only after they are.
    if (outcome === 'newer') {
      await recordSuppression({ db, id, via: 'provider', at, now });
      return outcome;
    }
    shown = outcome;
    await saveEmailBlock({ db, id, outcome });
    if (outcome === 'removed') {
      await db.collection(ADMIN_LOGS).doc().set({
        action: 'confirmEventEmails', docPath: `${SUPPRESSIONS}/${id}`, uid: null, email: null, at: new Date(now()), details: { provider: 'removed' },
      });
    }
  } catch (err) {
    log.error('event email delivery state was not saved', { error: String(err?.message || err) });
  }
  return shown;
}

/** @param {{ db, getConfig, getProvider: () => object, now?: () => number, log?: Console }} deps */
function createConfirmEventEmailsHandler({ db, getConfig, getProvider, now = Date.now, log = console }) {
  return async function confirmEventEmails(req, res) {
    if (req.method === 'OPTIONS') {
      // The deploy smoke job preflights every export; no CORS is granted.
      res.set('Allow', 'GET, POST');
      return res.status(204).send('');
    }
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.set('Allow', 'GET, POST');
      return sendPage(res, 405, page({ title: 'Event emails', body: 'Open the link from your email.' }));
    }
    const { r: id, t: token } = req.query ?? {};
    const invalid = () => sendPage(res, 400, page({
      title: 'This link does not work', body: 'It can be used for 7 days. Ask for a new email on the site.',
    }));
    if (![id, token].every((value) => typeof value === 'string' && ID_RE.test(value))) return invalid();
    try {
      const nowMs = now();
      const [features, request, subscriber] = await Promise.all([
        db.collection('config').doc('features').get(), db.collection(SUBSCRIBER_REQUESTS).doc(id).get(), db.collection(SUBSCRIBERS).doc(id).get(),
      ]);
      let state = linkState({ request, subscriber, token, nowMs });
      if (!state) return invalid();
      if (state === 'waiting' && !isOn(features.data())) state = 'off';
      const config = await getConfig();
      const { language } = (subscriber.exists && state === 'joined' ? subscriber : request).data();
      const words = pageText(organizerName(config), language);
      // A query-only action posts back to the path this page came from.
      const action = `?${new URLSearchParams({ r: id, t: token })}`;
      const show = (status, { label, ...content }) => sendPage(res, status, page({ ...content, language, form: label ? { action, label } : null }));
      if (state === 'waiting' && req.method === 'GET') return show(200, { ...words.waiting, body: request.data().consent });
      let block = subscriber.data()?.emailBlock;
      if (state === 'waiting' || (req.method === 'POST' && state === 'joined' && block === 'unknown')) {
        const policy = await checkDemoWrites({ db });
        if (!policy.ok) return sendPage(res, policy.status || 503, page({ title: 'Nothing changed', body: policy.message }));
        if (state === 'waiting') state = await confirm({ db, id, token, nowMs });
        if (!state) return invalid();
        if (state === 'joined') block = await openDelivery({ db, config, getProvider, id, now, log });
      }
      if (state === 'off') return show(409, words.off);
      return show(200, words[block] ?? words.joined);
    } catch (err) {
      log.error('confirmEventEmails failed', { error: String(err?.message || err) });
      return sendPage(res, 500, page({ title: 'Nothing changed', body: 'The server could not add your address. Try the link again later.' }));
    }
  };
}

async function readList(db) {
  const snap = await db.collection(SUBSCRIBERS).select('email', 'confirmedAt', 'emailBlock').get();
  return snap.docs.map((doc) => ({ id: doc.id, email: doc.data().email, confirmedAt: isoOf(doc.data().confirmedAt), emailBlock: doc.data().emailBlock ?? null }))
    .sort((a, b) => a.confirmedAt.localeCompare(b.confirmedAt) || a.id.localeCompare(b.id));
}

/** The method and staff checks that all three share. */
function staffHandler({ db, auth, getConfig, log = console }, failed, run, { view = false } = {}) {
  return async (req, res) => {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff', view });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    res.set('Cache-Control', 'no-store');
    try {
      return await run({ req, res, gate });
    } catch (err) {
      log.error('event email list request failed', { error: String(err?.message || err) });
      return internal(res, failed);
    }
  };
}

function createGetEventEmailListHandler(deps) {
  return staffHandler(deps, 'The list could not be read. Try again.', async ({ res }) => (
    res.status(200).json({ subscribers: await readList(deps.db) })
  ), { view: true });
}

/** The audit row is written before the file leaves, and there is no file without it. */
function createExportEventEmailListHandler({ now = Date.now, ...deps }) {
  return staffHandler(deps, 'The file could not be made. Try again.', async ({ res, gate }) => {
    const [subscribers, config] = await Promise.all([readList(deps.db), deps.getConfig()]);
    const clock = eventClock(config?.event);
    const at = new Date(now());
    await deps.db.collection(ADMIN_LOGS).doc().set({
      action: 'export-event-email-list', docPath: SUBSCRIBERS, uid: gate.uid, email: gate.email, at, details: { rowCount: subscribers.length },
    });
    return res.status(200).json({
      filename: `event-email-list-${at.toISOString().slice(0, 10)}.csv`,
      csv: csvFile([['Email', `Confirmed at (${clock.zone})`], ...subscribers.map(({ email, confirmedAt }) => [email, clock.at(confirmedAt)])]),
      rowCount: subscribers.length,
    });
  });
}

/** Take one person off the list, for a person who asks. Deleting again changes nothing. */
function createDeleteEventEmailPersonHandler({ now = Date.now, ...deps }) {
  const { db } = deps;
  return staffHandler(deps, 'The person was not deleted. Try again.', async ({ req, res, gate }) => {
    const id = req.body?.subscriberId;
    if (typeof id !== 'string' || !ID_RE.test(id)) return badRequest(res, 'subscriberId: must be the id of a person on the list.');
    const ref = db.collection(SUBSCRIBERS).doc(id);
    await db.runTransaction(async (tx) => {
      if (!(await tx.get(ref)).exists) return;
      tx.delete(ref);
      tx.delete(db.collection(SUBSCRIBER_REQUESTS).doc(id));
      tx.set(db.collection(ADMIN_LOGS).doc(), {
        action: 'delete-event-email-person', docPath: `${SUBSCRIBERS}/${id}`, uid: gate.uid, email: gate.email, at: new Date(now()), details: {},
      });
    });
    return res.status(200).json({ ok: true });
  });
}

/**
 * Delete the requests nobody confirmed and the limits that ended. The
 * transaction keeps a record that a new request changed meanwhile.
 */
async function sweepEventEmailRequests({ db, now = Date.now }) {
  const before = new Date(now() - REQUEST_TTL_MS);
  for (const [name, field] of [[SUBSCRIBER_REQUESTS, 'requestedAt'], [RATE_LIMITS, 'updatedAt']]) {
    const query = db.collection(name).where(field, '<', before).limit(SWEEP_BATCH);
    for (let batch = 0, size = SWEEP_BATCH; size === SWEEP_BATCH && batch < MAX_SWEEP_BATCHES; batch += 1) {
      size = await db.runTransaction(async (tx) => {
        const found = await tx.get(query);
        for (const { ref } of found.docs) tx.delete(ref);
        return found.size;
      });
    }
  }
}

/** Deployable exports. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  const { withEventCors } = require('../core/http.cjs');
  const { appCheckEnforced, withAppCheckGate } = require('../auth/otp.cjs').internals;
  const { getDb, getAppCheck } = require('../core/firestore.cjs');
  const { getEventConfig } = require('../core/config.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const providerName = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secrets = (SEND_SECRETS_BY_PROVIDER[providerName] || []).map(defineSecret);
  const gated = (handler) => withEventCors(withAppCheckGate(handler, { enforced: appCheckEnforced(process.env), getAppCheck }), ['POST']);
  const depsOf = () => {
    const db = getDb();
    return { db, getConfig: () => getEventConfig({ db }) };
  };
  const staff = (create) => onRequest({ region }, withEventCors(async (req, res) => {
    const { getAuth } = require('firebase-admin/auth');
    await create({ ...depsOf(), auth: getAuth() })(req, res);
  }, ['POST']));

  return {
    requestEventEmails: onRequest({ region, secrets }, async (req, res) => {
      const { getEmailProvider } = require('../email/providers/index.cjs');
      const { createEmailCore } = require('../email/send.cjs');
      const deps = depsOf();
      const { send } = createEmailCore({ ...deps, provider: getEmailProvider({ env: process.env }) });
      await createRequestEventEmailsHandler({ ...deps, sendEmail: send })(req, res);
    }, { admit: gated }),
    // Reached from a mail client through the site's rewrite, so no CORS.
    confirmEventEmails: onRequest({ region, secrets }, async (req, res) => {
      const { getEmailProvider } = require('../email/providers/index.cjs');
      await createConfirmEventEmailsHandler({ ...depsOf(), getProvider: () => getEmailProvider({ env: process.env }) })(req, res);
    }),
    getEventEmailList: staff(createGetEventEmailListHandler),
    exportEventEmailList: staff(createExportEventEmailListHandler),
    deleteEventEmailPerson: staff(createDeleteEventEmailPersonHandler),
  };
}

module.exports = {
  get handlers() { return buildHandlers(); },
  createRequestEventEmailsHandler,
  createConfirmEventEmailsHandler,
  createGetEventEmailListHandler,
  createExportEventEmailListHandler,
  createDeleteEventEmailPersonHandler,
  sweepEventEmailRequests,
  internals: { CONFIRM_PATH, RATE_LIMITS, REQUEST_TTL_MS, NETWORK_LIMIT, ADDRESS_LIMIT },
};
