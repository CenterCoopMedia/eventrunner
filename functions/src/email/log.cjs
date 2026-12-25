'use strict';

/**
 * The outbound email log (issue #183): four staff-tier POST endpoints over
 * `sent_emails`, the audit row email/send.cjs writes for every send() call.
 *
 *   listSentEmails { q?, source?, status?, sendId?, limit?, cursor? } → { rows, nextCursor, scanned }
 *   getSentEmail   { id }                                    → { row }
 *   countFailedEmails {}                                     → { count, days }
 *   resendFailedEmail { id, seenRound, confirmed }           → { outcome }
 *
 * `sent_emails` is server-only (firestore.rules: allow read, write: if
 * false, admins included), so these are its only readers, through the
 * Admin SDK. send.cjs writes the rows, and resend.cjs marks one that staff
 * sent again. Nothing else here writes to it.
 *
 * THE COUNT is for the overview: a failed email that nobody looks for stays
 * unseen (issue #2446). It covers FAILED_DAYS and reads no row.
 *
 * FAILED MEANS NOT DELIVERED: the mail service refused the email, or took it
 * and reported later that it bounced. The second kind keeps `status: 'sent'`
 * and has `deliveryStatus: 'bounced'`. The failed filter and the count use the
 * same condition, so the number and the rows it links to agree.
 *
 * A LIST AND A ROW, APART. A list never carries a body: the query selects
 * LIST_FIELDS, which holds neither `html` nor `text`, so a body never leaves
 * Firestore for a list. Each body can be 100 KB, and a page of 25 with both
 * bodies could reach 5 MB. getSentEmail returns one row with its bodies.
 *
 * WHO. Both endpoints are staff tier (parity plan: "the overview and the
 * email log are staff visible"). An operator reaches them too. Reading a
 * person's mail is the sensitive act, so getSentEmail writes one admin_logs
 * row per read that names the actor and the path only: never an address,
 * never a subject. A list is a read of the log, and writes none, as
 * listSystemErrors writes none.
 *
 * SEARCH IS A BOUNDED SCAN. Firestore has no substring query, and `to` is
 * stored as the caller gave it (only auth/otp.cjs normalizes), so an
 * equality lookup would miss rows. With `q`, one request reads at most
 * SCAN_CAP rows, newest first, and keeps a row when its recipient or its
 * subject contains `q`, compared lowercased; a null field never matches.
 * The cursor is the last row EXAMINED, not the last row returned, so the
 * next call continues the scan where this one stopped. `q` is compared in
 * memory only: it never reaches a query, a log line, or an error message.
 *
 * `source` and `status` are equality filters, so each shape has its
 * composite index in firestore.indexes.json (log.test.cjs pins them).
 * `sendId` (issue #497) is one more: the exact id of one announcement send,
 * which email/send.cjs stores on each recipient's row. Rows written before
 * it, and every other sender's rows, have none and never match it. The
 * cursor is `{ sentAt, id }` with `__name__` as the tiebreaker, the same
 * shape listSystemErrors pages with: two sends in one millisecond on a page
 * boundary are neither skipped nor repeated.
 */

const { Filter } = require('firebase-admin/firestore');
const { requireAdmin } = require('../core/auth.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { finishDiscussionRows, resendFailedEmail, resendOf } = require('./resend.cjs');

const COLLECTION = 'sent_emails';
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;
/** The most rows one search request reads. */
const SCAN_CAP = 500;
const MAX_QUERY_LENGTH = 200;
const MAX_ID_LENGTH = 128;
const SOURCE_RE = /^[a-z0-9-]{1,64}$/;
/** The announcement send id shape (announcements/sends.cjs). */
const SEND_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** How far back the overview's count of failed emails goes. */
const FAILED_DAYS = 7;
const STATUSES = Object.freeze(['sent', 'failed']);
/**
 * The first and the last millisecond a Firestore Timestamp can hold
 * (0001-01-01T00:00:00Z and 9999-12-31T23:59:59.999Z). The Admin SDK throws
 * synchronously when startAfter gets a Date outside them.
 */
const MIN_SENT_AT = -62_135_596_800_000;
const MAX_SENT_AT = 253_402_300_799_999;

/** Every field a list row carries. Never a body. */
const LIST_FIELDS = Object.freeze([
  'sentAt',
  'to',
  'from',
  'subject',
  'templateId',
  'source',
  'status',
  'deliveryStatus',
  'deliveryUpdatedAt',
  'bounceReason',
  'error',
  'retries',
  'bodyStored',
  'bodyTruncated',
  'sendId',
  'providerStatus',
  'resend',
  'doubt',
  'onceKey',
  'speakerId',
]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * A Firestore document id this endpoint will pass to `doc()` or
 * `startAfter()`: 1 to 128 characters, no `/`, not `.` or `..`, and not a
 * reserved `__…__` name. Each of those makes the SDK throw, and a thrown
 * query is a 500 where a 400 is the honest answer.
 */
function isValidDocId(id) {
  return (
    typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= MAX_ID_LENGTH &&
    !id.includes('/') &&
    id !== '.' &&
    id !== '..' &&
    !/^__.*__$/.test(id)
  );
}

/** A cursor's sentAt: whole milliseconds inside the Firestore timestamp range. */
function isValidCursorTime(sentAt) {
  return Number.isInteger(sentAt) && sentAt >= MIN_SENT_AT && sentAt <= MAX_SENT_AT;
}

/** @param {unknown} v @returns {number|null} millis, or null if not a usable instant */
function toMillis(v) {
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  if (typeof v?.toMillis === 'function') return v.toMillis();
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

const str = (v) => (typeof v === 'string' ? v : null);

/** One list row: named fields only, so a new stored field never leaks by default. */
function toRow(doc, nowMs, event) {
  const data = doc.data() || {};
  return {
    id: doc.id,
    sentAt: toMillis(data.sentAt),
    to: str(data.to),
    from: str(data.from),
    subject: str(data.subject),
    templateId: str(data.templateId),
    source: str(data.source),
    status: str(data.status),
    deliveryStatus: str(data.deliveryStatus),
    deliveryUpdatedAt: toMillis(data.deliveryUpdatedAt),
    bounceReason: str(data.bounceReason),
    error: str(data.error),
    retries: Number.isInteger(data.retries) ? data.retries : null,
    bodyStored: data.bodyStored !== false,
    bodyTruncated: data.bodyTruncated === true,
    sendId: str(data.sendId),
    // How staff can send a failed email again, and whether they already did.
    resend: resendOf(data, nowMs, event),
    triedAgain: data.resend?.state === 'done',
    tryStarted: data.resend?.state === 'started',
  };
}

/** One row for the preview: the list fields plus the bodies and the provider fields. */
function toDetail(doc, nowMs, event) {
  const data = doc.data() || {};
  return {
    ...toRow(doc, nowMs, event),
    html: str(data.html),
    text: str(data.text),
    providerMessageId: str(data.providerMessageId),
    providerStatus: Number.isFinite(data.providerStatus) ? data.providerStatus : null,
  };
}

/**
 * Validate a list request. Each refusal names its field and never repeats
 * the value it was given: a search value is personal data.
 *
 * @returns {{ ok: true, q: string|null, source: string|null, status: string|null,
 *             sendId: string|null, limit: number, cursor: { sentAt: number, id: string }|null } |
 *           { ok: false, message: string }}
 */
function parseListRequest(body) {
  const { q, source, status, sendId, limit, cursor } = isPlainObject(body) ? body : {};
  const absent = (v) => v === undefined || v === null;

  let query = null;
  if (!absent(q)) {
    if (typeof q !== 'string' || q.trim().length > MAX_QUERY_LENGTH) {
      return { ok: false, message: `q must be text of at most ${MAX_QUERY_LENGTH} characters.` };
    }
    query = q.trim().toLowerCase() || null;
  }
  if (!absent(source) && !(typeof source === 'string' && SOURCE_RE.test(source))) {
    return { ok: false, message: 'source must be a source id: lowercase letters, digits and hyphens, at most 64.' };
  }
  if (!absent(status) && !STATUSES.includes(status)) {
    return { ok: false, message: 'status must be sent or failed.' };
  }
  if (!absent(sendId) && !(typeof sendId === 'string' && SEND_ID_RE.test(sendId))) {
    return { ok: false, message: 'sendId must be an announcement send id: 8 to 64 letters, digits, hyphens or underscores.' };
  }
  if (!absent(limit) && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT)) {
    return { ok: false, message: `limit must be a whole number from 1 to ${MAX_LIMIT}.` };
  }
  if (!absent(cursor) && !(isPlainObject(cursor) && isValidCursorTime(cursor.sentAt) && isValidDocId(cursor.id))) {
    return { ok: false, message: 'cursor must be { sentAt, id } from a previous page.' };
  }
  return {
    ok: true,
    q: query,
    source: absent(source) ? null : source,
    status: absent(status) ? null : status,
    sendId: absent(sendId) ? null : sendId,
    limit: absent(limit) ? DEFAULT_LIMIT : limit,
    cursor: absent(cursor) ? null : { sentAt: cursor.sentAt, id: cursor.id },
  };
}

/** Whether a row's recipient or subject contains `q` (already lowercased). */
function matches(row, q) {
  return [row.to, row.subject].some((field) => typeof field === 'string' && field.toLowerCase().includes(q));
}

/** Refused by the mail service, or bounced after it was accepted. Each half has its own indexes. */
const notDelivered = () => Filter.or(Filter.where('status', '==', 'failed'), Filter.where('deliveryStatus', '==', 'bounced'));

const cursorOf = (row) => ({ sentAt: row.sentAt, id: row.id });

/**
 * @param {{ db: FirebaseFirestore.Firestore, auth, getConfig, log?: Pick<Console, 'error'> }} deps
 */
function createListSentEmailsHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function listSentEmails(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const request = parseListRequest(req.body);
    if (!request.ok) return badRequest(res, request.message);
    const { q, source, status, sendId, limit, cursor } = request;

    // Without q, one extra row decides nextCursor without a second query.
    // With q, one query of SCAN_CAP rows is the whole budget.
    const asked = q ? SCAN_CAP : limit + 1;
    let snap;
    let event;
    try {
      // The whole query is built inside the try: the SDK validates as it
      // builds and throws synchronously, and a throw here must still answer.
      // Each filter shape has its composite index (firestore.indexes.json);
      // the __name__ tiebreaker rides on every index automatically.
      let query = db.collection(COLLECTION);
      if (sendId) query = query.where('sendId', '==', sendId);
      if (source) query = query.where('source', '==', source);
      if (status) query = status === 'failed' ? query.where(notDelivered()) : query.where('status', '==', status);
      query = query.orderBy('sentAt', 'desc').orderBy('__name__', 'desc');
      if (cursor) query = query.startAfter(new Date(cursor.sentAt), cursor.id);
      snap = await query.select(...LIST_FIELDS).limit(asked).get();
      ({ event } = await getConfig());
    } catch (err) {
      log.error('listSentEmails query failed', err);
      return internal(res, 'The email log is temporarily unavailable. Keep this page open and contact support for help.');
    }
    const all = snap.docs.map((doc) => toRow(doc, now(), event));
    try {
      await finishDiscussionRows({ db, entries: all.map((row, index) => ({ row, data: snap.docs[index].data() })), nowMs: now() });
    } catch (err) {
      log.error('listSentEmails speaker read failed', err);
      return internal(res, 'The email log is temporarily unavailable. Keep this page open and contact support for help.');
    }

    if (!q) {
      const rows = all.slice(0, limit);
      const nextCursor = all.length > limit ? cursorOf(rows[rows.length - 1]) : null;
      return res.status(200).json({ rows, nextCursor, scanned: rows.length });
    }

    const rows = [];
    let scanned = 0;
    for (const row of all) {
      scanned += 1;
      if (matches(row, q)) rows.push(row);
      if (rows.length >= limit) break;
    }
    // Null only when the query came back short AND every row it returned
    // was examined: then nothing older is left to scan.
    const exhausted = all.length < asked && scanned === all.length;
    const nextCursor = exhausted ? null : cursorOf(all[scanned - 1]);
    return res.status(200).json({ rows, nextCursor, scanned });
  };
}

/**
 * @param {{ db: FirebaseFirestore.Firestore, auth, getConfig, now?: () => number,
 *           log?: Pick<Console, 'error'|'warn'> }} deps
 */
function createGetSentEmailHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function getSentEmail(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const id = isPlainObject(req.body) ? req.body.id : undefined;
    if (!isValidDocId(id)) return badRequest(res, 'id must be a message id from the email log.');

    let snap;
    let event;
    try {
      snap = await db.collection(COLLECTION).doc(id).get();
      ({ event } = await getConfig());
    } catch (err) {
      log.error('getSentEmail read failed', err);
      return internal(res, 'The email log is temporarily unavailable. Keep this page open and contact support for help.');
    }
    if (!snap.exists) return notFound(res, 'This message is not in the email log.');

    // The row names who read which message, and nothing about the message.
    await logAdminAction({
      db,
      action: 'view-sent-email',
      docPath: `${COLLECTION}/${id}`,
      actor: { uid: gate.uid, email: gate.email },
      now,
      log,
    });
    return res.status(200).json({ row: toDetail(snap, now(), event) });
  };
}

/**
 * @param {{ db: FirebaseFirestore.Firestore, auth, getConfig, now?: () => number,
 *           log?: Pick<Console, 'error'> }} deps
 */
function createCountFailedEmailsHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function countFailedEmails(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    try {
      const failed = await db.collection(COLLECTION).where(notDelivered())
        .where('sentAt', '>=', new Date(now() - FAILED_DAYS * 24 * 60 * 60 * 1000))
        // The order of the (status, sentAt) and (deliveryStatus, sentAt) indexes; without it Firestore asks for others.
        .orderBy('sentAt', 'desc').count().get();
      return res.status(200).json({ count: failed.data().count, days: FAILED_DAYS });
    } catch (err) {
      log.error('countFailedEmails query failed', err);
      return internal(res, 'The failed emails could not be counted. Open the email log to see them.');
    }
  };
}

const RESEND_REFUSALS = Object.freeze({
  nothing: 'Nothing was sent now. This email was sent again, or something about it changed, since the log was read. Refresh the log.',
  confirm: 'This email may have arrived. Confirm that you want to send it again.',
  'cannot-send': 'This site cannot send this email now. Contact support for help.',
});

/** @param {{ db, auth, getConfig, sendEmail: Function, now?: () => number, log?: Console }} deps */
function createResendFailedEmailHandler({ db, auth, getConfig, sendEmail, now = Date.now, log = console }) {
  return async function resendFailedEmailHandler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const { id, seenRound, confirmed, to } = isPlainObject(req.body) ? req.body : {};
    if (!isValidDocId(id)) return badRequest(res, 'id must be a message id from the email log.');
    if (!Number.isSafeInteger(seenRound) || seenRound < 0) return badRequest(res, 'seenRound must be the round that the log showed.');
    try {
      const policy = await checkDemoWrites({ db });
      if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);
      const outcome = await resendFailedEmail({ db, getConfig, sendEmail, now }, { id, seenRound, confirmed: confirmed === true, to: str(to) });
      if (RESEND_REFUSALS[outcome]) return sendError(res, 409, `resend-${outcome}`, RESEND_REFUSALS[outcome]);
      await logAdminAction({
        db, action: 'resend-failed-email', docPath: `${COLLECTION}/${id}`, actor: { uid: gate.uid, email: gate.email }, details: { outcome }, now, log,
      });
      return res.status(200).json({ outcome });
    } catch (err) {
      log.error('resendFailedEmail failed', err);
      return internal(res, 'The email may not have been sent. Refresh the log to see what is known.');
    }
  };
}

/** Deployable exports: listSentEmails, getSentEmail, countFailedEmails, resendFailedEmail. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }) };
  };

  const { withEventCors } = require('../core/http.cjs');

  const expose = (create) =>
    onRequest({ region }, withEventCors(async (req, res) => {
      await create(buildDeps())(req, res);
    }));

  const { defineSecret } = require('firebase-functions/params');
  const { createEmailCore, internals: { SEND_SECRETS_BY_PROVIDER } } = require('./send.cjs');
  const secrets = (SEND_SECRETS_BY_PROVIDER[(process.env.EVENT_EMAIL_PROVIDER || '').trim()] || []).map(defineSecret);

  return {
    resendFailedEmail: onRequest({ region, secrets }, withEventCors(async (req, res) => {
      const deps = buildDeps();
      const provider = require('./providers/index.cjs').getEmailProvider({ env: process.env });
      await createResendFailedEmailHandler({ ...deps, sendEmail: createEmailCore({ ...deps, provider }).send })(req, res);
    })),
    listSentEmails: expose(createListSentEmailsHandler),
    getSentEmail: expose(createGetSentEmailHandler),
    countFailedEmails: expose(createCountFailedEmailsHandler),
  };
}

module.exports = {
  createListSentEmailsHandler,
  createGetSentEmailHandler,
  createCountFailedEmailsHandler,
  createResendFailedEmailHandler,
  // Lazily built so requiring this module in tests never pulls in
  // firebase-functions.
  get handlers() {
    return buildHandlers();
  },
  internals: {
    toRow,
    toDetail,
    toMillis,
    isValidDocId,
    isValidCursorTime,
    parseListRequest,
    LIST_FIELDS,
    SCAN_CAP,
    DEFAULT_LIMIT,
    MAX_LIMIT,
  },
};
