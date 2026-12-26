'use strict';

/**
 * Announcement email endpoints (issues #202, #203, #497). All five are staff tier,
 * the same tier as the website banner on the Announcements page: event
 * staff write to attendees, and an operator is not needed for routine
 * notices. The safety is in the flow, not the tier: a server-side audience,
 * a preview, a receipt the send must match, an explicit confirmation of
 * the count, send-once keys, and an admin_logs row for every send.
 *
 *   listAnnouncementSends     { limit?, cursor? }         → one page of history, audiences, channel state
 *   getAnnouncementSend       { id }                      → one send's frozen content and failures
 *   previewAnnouncementEmail  { draft, audience }         → rendered email, count, sendId, receipt
 *   sendAnnouncementTest      { draft, to? }              → one copy to the caller, or to `to` when it is on the site team
 *   sendAnnouncementEmail     { sendId, receipt, draft, audience, sendAgain?, sendOverHold? } to start,
 *                             { sendId, sendOverHold? } to continue → the send record after one chunk
 *
 * BOUNDED CHUNKS, NO QUEUE. A send freezes its recipient list on
 * `announcement_sends/{sendId}` when it starts (at most 5,000 addresses).
 * Each sendAnnouncementEmail call sends the next CHUNK_SIZE recipients as
 * one provider batch and moves the cursor. The composer calls again until
 * the record says `sent`. Nothing runs in the background and nothing else
 * reads the record to do work, so this is not a queue (ticket_sync_queue
 * stays the only one). A call that dies part way leaves its lease to expire;
 * the next call takes the same chunk, and the send-once claims skip every
 * recipient the first call reached, so nobody gets two copies.
 *
 * Per-recipient send-once key: `announcement:{sendId}:{suppression id}`.
 * The same send identity and recipient always give the same key.
 *
 * ONE SEND PER INTENT (#1790). The send identity comes from the preview's
 * receipt (the audience, its recipients, the rendered email, the sender
 * and the channel), not from each preview. A second preview, a second tab
 * or a second staff member with the same email for the same audience gets
 * the same identity, so the send continues instead of mailing everybody
 * again.
 *
 * A SECOND COPY IS A CHOICE (#2411). Once a send has ended, or when somebody
 * signs up in between, a new preview is a new send of the same message. The
 * preview's `alreadySent` says how many of its recipients the message was
 * already sent to, when and by whom. The send needs that answer's `key` as
 * `sendAgain`, checked in the transaction that creates the record, so nobody
 * mails a second copy without being told, and two people cannot both do it.
 *
 * RETRY OF FAILED ADDRESSES. Claims are never released, so a recipient
 * whose message failed is never sent again under the same identity. When
 * the provider failed with a transient status (5xx or 429, after the
 * core's own retries), the recipient goes on the record's
 * `retryRecipients`. Staff can start one new send, with its own preview,
 * receipt and identity, limited to that list (`retryOf`). The earlier
 * record then holds `retriedBy`, so the same failures are not retried
 * twice. A refusal for good (an inactive or invalid address) and an
 * uncertain result are never on the list: the first would fail again,
 * and the second may have been delivered. The email core keeps each failure
 * on its claim, so a chunk replayed after a lost progress write counts the
 * same failures again and still lists the transient ones for a retry.
 *
 * The send record, the lease and the chunk itself live in sendRunner.cjs,
 * so the attendee reminder schedule (ADR 0006) sends the same way. A
 * record the schedule made (`reminder` set) shows in the history, but
 * only the schedule moves it on: a staff "Continue sending" would skip the
 * schedule's quiet hours, its window and its approval, so it is refused.
 *
 * A HOLD (issue #671, mailHold.cjs) refuses every send, and stops a send in
 * progress before its next chunk. Near the event an Owner may answer with
 * `sendOverHold`, at the start or to continue: the record keeps
 * `sentOverHold`, so the rest of that one send goes out, and support is told.
 * The test email of a send over the hold goes too: one copy to the site team.
 *
 * HISTORY AND DETAIL (issue #497). The list is a summary: the subject, the
 * audience, the counts and the actor, never a recipient address or the
 * message. It pages newest first by `createdAt`, with the document id as
 * the tiebreaker, so two sends in one millisecond on a page boundary are
 * neither skipped nor repeated. getAnnouncementSend returns one record's
 * frozen composition (the draft and the rendered bodies, with the inert
 * test link in place of each recipient's own) and its failed addresses,
 * and writes one admin_logs row naming the actor and the record path only,
 * as getSentEmail does. The composition is what the send started from, not
 * proof of the bytes a provider delivered; each recipient's copy is in the
 * email log, filtered by the send id. A record past its 90 days keeps only
 * its unsubscribe key (maintenance/cleanup.cjs) and is in neither.
 */

const crypto = require('node:crypto');
const { requireAdmin } = require('../core/auth.cjs');
const { NOT_ON_TEAM, testRecipient } = require('../admin/testRecipients.cjs');
const { withTestNote } = require('../email/templates/testNote.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { AUDIENCES, AudienceError, audienceRule, isAudience, listAudiences, requireListOn, resolveAudience } = require('./audience.cjs');
const { testUnsubscribeUrl } = require('./suppression.cjs');
const { blockerText, channelUnderHold, maySendAnyway, reportHold } = require('./mailHold.cjs');
const {
  composerFields,
  personalize,
  previewBodies,
  receiptFor,
  renderAnnouncement,
  renderSpanishAnnouncement,
  resolveChannel,
  spanishCount,
  announcementFrom,
  senderOf,
  unsubscribeNote,
  validateDraft,
  internals: composeInternals,
} = require('./compose.cjs');
const {
  SENDS,
  CHUNK_SIZE,
  LEASE_MS,
  MAX_FAILURES_KEPT,
  EMPTY_COUNTS,
  toMillis,
  tally,
  isTransientFailure,
  findEarlierCopies,
  startSendRecord,
  takeLease,
  runChunk,
  reachable,
} = require('./sendRunner.cjs');

const HISTORY_LIMIT = 20;
const MAX_HISTORY_LIMIT = 50;
/** The first and the last millisecond a Firestore Timestamp can hold. */
const MIN_TIME = -62_135_596_800_000;
const MAX_TIME = 253_402_300_799_999;
const SEND_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const RECEIPT_RE = /^[0-9a-f]{64}$/;
const TEST_SOURCE = 'announcement-test';

// Why nobody can get an announcement, and what the organizer can do about
// it. A retry has a fixed list, and an audience whose members all
// unsubscribed or have unusable addresses is not empty.
function noRecipientsReason({ rule, retryOf, suppressed = 0, unusable = 0 }) {
  if (retryOf) return 'Nobody from the earlier send can get this email now: every address left has unsubscribed or cannot receive email.';
  if (suppressed + unusable > 0) return 'Everyone in this audience has unsubscribed or has no usable email address, so nobody can get this email.';
  return rule.empty;
}

/**
 * The history row a browser may see: never a recipient address, the
 * message, the bodies, or the key. The detail endpoint has the rest.
 */
function summarize(id, data, nowMs) {
  const counts = { ...EMPTY_COUNTS, ...(data.counts || {}) };
  const leaseUntil = toMillis(data.lease?.until);
  return {
    id,
    status: data.status,
    audience: data.audience,
    audienceLabel: AUDIENCES[data.audience]?.label || data.audienceLabel || data.audience,
    subject: data.subject,
    mode: data.mode,
    total: data.total,
    processed: data.nextIndex || 0,
    counts,
    // Recipient rows the email log could not record (issue #497).
    auditGaps: Number.isInteger(data.auditGaps) ? data.auditGaps : 0,
    // Whether the email log can list this send's rows by its id. A send
    // recorded before rows carried the id cannot be filtered that way.
    recipientRowsLinked: data.recipientRowsCarrySendId === true,
    createdAt: toMillis(data.createdAt),
    createdBy: data.createdBy?.email || null,
    scheduled: Boolean(data.reminder),
    completedAt: toMillis(data.completedAt),
    busy: leaseUntil !== null && leaseUntil > nowMs,
    retryCount: Array.isArray(data.retryRecipients) ? data.retryRecipients.length : 0,
    retryOf: data.retryOf || null,
    retriedBy: data.retriedBy || null,
  };
}

/**
 * The send identity for one receipt, the same email to the same people, in
 * one round. Every press made from one preview is the same send. A new
 * preview after that send ended is a new intent and takes the next round,
 * so a saved message can go to the same audience again.
 */
function sendIdFor(receipt, round = 0) {
  const base = `send-${receipt.slice(0, 40)}`;
  return round === 0 ? base : `${base}-${round}`;
}

/** True when sendId is one of receipt's rounds. */
function isSendIdOf(sendId, receipt) {
  const base = sendIdFor(receipt);
  if (sendId === base) return true;
  const rest = typeof sendId === 'string' && sendId.startsWith(`${base}-`) ? sendId.slice(base.length + 1) : '';
  return /^[1-9][0-9]{0,5}$/.test(rest);
}

/** The first round of receipt with no ended send: the one a new preview offers. */
async function openSendId(db, receipt) {
  for (let round = 0; ; round += 1) {
    const sendId = sendIdFor(receipt, round);
    const earlier = await db.collection(SENDS).doc(sendId).get();
    if (!earlier.exists || earlier.data()?.status === 'sending') return sendId;
  }
}

class RetryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RetryError';
    this.code = code;
  }
}

/**
 * The recipients of a retry: the earlier send's transient failures, less
 * every address that unsubscribed since, and every one staff took off the
 * event email list since. Refuses an earlier send that is
 * missing, still sending, has nothing to retry, or was retried already.
 */
async function resolveRetry({ db, retryOf, audience }) {
  if (typeof retryOf !== 'string' || !SEND_ID_RE.test(retryOf)) {
    throw new AudienceError('bad-retry', 'retryOf: must name an earlier send');
  }
  const snap = await db.collection(SENDS).doc(retryOf).get();
  const earlier = snap.exists ? snap.data() : null;
  if (!earlier) throw new RetryError('not-found', 'The earlier send does not exist.');
  if (earlier.audience !== audience) throw new AudienceError('bad-retry', 'audience: must be the audience of the earlier send');
  if (earlier.retriedBy) {
    throw new RetryError('retry-used', 'The failed addresses of this send were already sent again. Retry from that later send instead.');
  }
  if (earlier.status !== 'sent') throw new RetryError('retry-early', 'Finish this send before you retry its failed addresses.');
  // A retried address keeps the language the earlier send gave it.
  const spanishEmails = new Set((Array.isArray(earlier.recipients) ? earlier.recipients : [])
    .filter((r) => r?.language === 'es').map((r) => r.email));
  await requireListOn({ db, audience });
  const list = (Array.isArray(earlier.retryRecipients) ? earlier.retryRecipients : [])
    .filter((email) => typeof email === 'string')
    .map((email) => ({ uid: null, email, ...(spanishEmails.has(email) ? { language: 'es' } : {}) }));
  if (list.length === 0) throw new RetryError('nothing-to-retry', 'This send has no failed addresses that can be sent again.');
  const recipients = await reachable(db, audience, list);
  return { recipients, suppressed: list.length - recipients.length, unusable: 0 };
}

/** The audience string a receipt binds: a retry never matches a full send. */
function receiptAudience(audience, retryOf) {
  return retryOf ? `${audience}:retry:${retryOf}` : audience;
}

function gateDeps(deps) {
  return { auth: deps.auth, db: deps.db, getConfig: deps.getConfig };
}

/**
 * @typedef {{ db: FirebaseFirestore.Firestore, auth: object, getConfig: () => Promise<object>,
 *   provider: object, emailCore: { send: Function, sendBatch: Function },
 *   now?: () => number, newId?: () => string, log?: Pick<Console, 'error'|'warn'> }} Deps
 */

/**
 * A history page request: `limit` 1 to 50 (20 by default) and the
 * `{ createdAt, id }` cursor a previous page returned.
 */
function parseHistoryRequest(body) {
  const { limit, cursor } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const errors = [];
  if (limit !== undefined && limit !== null && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_HISTORY_LIMIT)) {
    errors.push(`limit: must be a whole number from 1 to ${MAX_HISTORY_LIMIT}`);
  }
  const goodCursor = cursor && typeof cursor === 'object' && !Array.isArray(cursor)
    && Number.isInteger(cursor.createdAt) && cursor.createdAt >= MIN_TIME && cursor.createdAt <= MAX_TIME
    && typeof cursor.id === 'string' && SEND_ID_RE.test(cursor.id);
  if (cursor !== undefined && cursor !== null && !goodCursor) errors.push('cursor: must come from a previous page');
  return {
    errors,
    limit: Number.isInteger(limit) ? limit : HISTORY_LIMIT,
    cursor: goodCursor ? { createdAt: cursor.createdAt, id: cursor.id } : null,
  };
}

/** @param {Deps} deps */
function createListAnnouncementSendsHandler(deps) {
  const { db, getConfig, provider, now = Date.now, log = console } = deps;
  return async function listAnnouncementSends(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin(gateDeps(deps), req, { tier: 'staff', view: true });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const request = parseHistoryRequest(req.body);
    if (request.errors.length > 0) return badRequest(res, `Invalid history request: ${request.errors.join('; ')}`);
    try {
      // One extra record says whether an older page exists. The document id
      // breaks ties; the createdAt index serves it with no composite index.
      let query = db.collection(SENDS).orderBy('createdAt', 'desc').orderBy('__name__', 'desc');
      if (request.cursor) query = query.startAfter(new Date(request.cursor.createdAt), request.cursor.id);
      const snap = await query.limit(request.limit + 1).get();
      const docs = snap.docs.slice(0, request.limit);
      const last = docs[docs.length - 1];
      const lastAt = last ? toMillis(last.data()?.createdAt) : null;
      const config = await getConfig();
      const channel = await resolveChannel({ provider, config, now, log });
      if (channel.hold && gate.tier !== 'view') await reportHold({ db, hold: channel.hold, now, log });
      const policy = await checkDemoWrites({ db });
      const nowMs = now();
      return res.status(200).json({
        sends: docs.map((doc) => summarize(doc.id, doc.data() || {}, nowMs)),
        nextCursor: snap.docs.length > request.limit && lastAt !== null ? { createdAt: lastAt, id: last.id } : null,
        audiences: await listAudiences(db),
        channel: policy.ok
          ? { canSend: channel.ok, blocker: channel.ok ? null : blockerText(channel, config, nowMs), mode: channel.ok ? channel.mode : null,
            canSendAnyway: Boolean(channel.hold) && maySendAnyway({ tier: gate.tier, config, nowMs }) }
          : { canSend: false, blocker: policy.message, mode: null },
      });
    } catch (err) {
      log.error('listAnnouncementSends failed', err);
      return internal(res, 'The send history is temporarily unavailable. Keep this page open and contact support for help.');
    }
  };
}

/** A record's draft in the composer's field names, for "Use this message". */
function draftOf(data) {
  const text = (value) => (typeof value === 'string' ? value : '');
  const link = typeof data.link?.url === 'string' ? { url: data.link.url, label: text(data.link.label) } : null;
  const spanish = data.spanishDraft && typeof data.spanishDraft === 'object'
    ? { subject: text(data.spanishDraft.subject), message: text(data.spanishDraft.message), linkLabel: text(data.spanishDraft.linkLabel) }
    : null;
  return composerFields({ subject: text(data.subject), message: text(data.message), link, spanish });
}

/** @param {Deps} deps */
function createGetAnnouncementSendHandler(deps) {
  const { db, getConfig, now = Date.now, log = console } = deps;
  return async function getAnnouncementSend(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin(gateDeps(deps), req, { tier: 'staff', view: true });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const id = req.body?.id;
    if (typeof id !== 'string' || !SEND_ID_RE.test(id)) {
      return badRequest(res, 'Invalid request: id: must name a send from the history');
    }
    let data;
    let config;
    try {
      const snap = await db.collection(SENDS).doc(id).get();
      // A record past its retention keeps no start time and no content.
      data = snap.exists && toMillis(snap.data()?.createdAt) !== null ? snap.data() : null;
      if (data) config = await getConfig();
    } catch (err) {
      log.error('getAnnouncementSend read failed', err);
      return internal(res, 'The send history is temporarily unavailable. Keep this page open and contact support for help.');
    }
    if (!data) return notFound(res, 'This send is not in the history. The history keeps a send for 90 days.');

    // The row names who read which send, and nothing about the send.
    await logAdminAction({
      db,
      action: 'view-announcement-send',
      docPath: `${SENDS}/${id}`,
      actor: { uid: gate.uid, email: gate.email },
      now,
      log,
    });
    const bodies = previewBodies({
      rendered: { html: typeof data.html === 'string' ? data.html : '', text: typeof data.text === 'string' ? data.text : '' },
      config,
    });
    return res.status(200).json({
      send: {
        ...summarize(id, data, now()),
        draft: draftOf(data),
        renderedSubject: typeof data.renderedSubject === 'string' ? data.renderedSubject : data.subject,
        html: bodies.html,
        text: bodies.text,
        unsubscribeNote: data.mode ? unsubscribeNote(data.mode) : null,
        failures: (Array.isArray(data.failures) ? data.failures : [])
          .map((failure) => ({ email: String(failure?.email ?? ''), error: String(failure?.error ?? '') })),
        failuresKept: MAX_FAILURES_KEPT,
      },
    });
  };
}

/** @param {Deps} deps */
function createPreviewAnnouncementEmailHandler(deps) {
  const { db, getConfig, provider, newId = () => crypto.randomUUID(), now = Date.now, log = console } = deps;
  return async function previewAnnouncementEmail(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin(gateDeps(deps), req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const draft = validateDraft(req.body?.draft);
    const audience = req.body?.audience;
    const errors = [...draft.errors];
    if (!isAudience(audience)) errors.push('audience: must be one of the listed audiences');
    if (errors.length > 0) return badRequest(res, `Invalid announcement: ${errors.join('; ')}`);

    try {
      const config = await getConfig();
      const found = await resolveChannel({ provider, config, now, log });
      if (found.hold) await reportHold({ db, hold: found.hold, now, log });
      const channel = channelUnderHold(found);
      const policy = await checkDemoWrites({ db });
      const mode = channel.ok ? channel.mode : 'app';
      const retryOf = req.body?.retryOf ?? null;
      const withLanguage = Boolean(draft.value.spanish);
      const { recipients, suppressed, unusable } = retryOf
        ? await resolveRetry({ db, retryOf, audience })
        : await resolveAudience({ db, audience, event: config?.event, withLanguage });
      const rule = await audienceRule(db, audience);
      const rendered = renderAnnouncement({ config, draft: draft.value, mode });
      const spanish = renderSpanishAnnouncement({ config, draft: draft.value, mode });
      const sender = senderOf(config);
      const shown = previewBodies({ rendered, config });
      const shownSpanish = spanish ? previewBodies({ rendered: spanish, config }) : null;
      const receipt = channel.ok
        ? receiptFor({ audience: receiptAudience(audience, retryOf), recipients, rendered, spanish, sender, channel })
        : null;
      const sendId = receipt ? await openSendId(db, receipt) : newId();
      const alreadySent = receipt
        ? await findEarlierCopies({ get: (query) => query.get(), db, sendId, draft: draft.value, recipients })
        : null;
      let blocker = null;
      if (!policy.ok) blocker = policy.message;
      else if (!channel.ok) blocker = channel.message;
      else if (recipients.length === 0) blocker = noRecipientsReason({ rule, retryOf, suppressed, unusable });
      // Only the hold may be sent over: every other blocker comes first.
      const heldOnly = blocker === null && Boolean(found.hold);
      if (heldOnly) blocker = blockerText(found, config, now());
      return res.status(200).json({
        sendId,
        receipt,
        audience,
        retryOf,
        audienceLabel: rule.label,
        recipientCount: recipients.length,
        suppressedCount: suppressed,
        unusableCount: unusable,
        alreadySent,
        subject: rendered.subject,
        html: shown.html,
        text: shown.text,
        // What recipients whose language is Spanish get, and how many they are.
        spanish: spanish
          ? { recipientCount: spanishCount(recipients), subject: spanish.subject, html: shownSpanish.html, text: shownSpanish.text }
          : null,
        from: sender.from,
        replyTo: sender.replyTo,
        stream: channel.ok ? channel.stream : null,
        unsubscribeNote: unsubscribeNote(mode),
        canSend: blocker === null,
        canSendAnyway: heldOnly && maySendAnyway({ tier: gate.tier, config, nowMs: now() }),
        blocker,
      });
    } catch (err) {
      if (err instanceof AudienceError) return badRequest(res, `Invalid announcement: ${err.message}`);
      if (err instanceof RetryError) return sendError(res, 409, err.code, err.message);
      log.error('previewAnnouncementEmail failed', err);
      return internal(res, 'The preview could not be built. Keep this page open and contact support for help.');
    }
  };
}

/** @param {Deps} deps */
function createSendAnnouncementTestHandler(deps) {
  const { db, auth, getConfig, provider, emailCore, now = Date.now, log = console } = deps;
  return async function sendAnnouncementTest(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin(gateDeps(deps), req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const draft = validateDraft(req.body?.draft);
    if (!draft.ok) return badRequest(res, `Invalid announcement: ${draft.errors.join('; ')}`);

    const policy = await checkDemoWrites({ db });
    if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);
    let result;
    let recipient;
    try {
      const config = await getConfig();
      const channel = channelUnderHold(await resolveChannel({ provider, config, now, log }));
      if (!channel.ok) return sendError(res, 409, channel.code, channel.message);
      recipient = await testRecipient({ db, auth, now }, gate, req.body?.to);
      if (!recipient) return sendError(res, 409, 'not-on-team', NOT_ON_TEAM);
      const rendered = renderAnnouncement({ config, draft: draft.value, mode: channel.mode });
      const spanish = renderSpanishAnnouncement({ config, draft: draft.value, mode: channel.mode });
      // A draft with a Spanish version sends one test of each, English first.
      for (const [version, prefix, language] of [[rendered, 'Test', 'en'], [spanish, 'Prueba', 'es']]) {
        if (!version) continue;
        const bodies = withTestNote(personalize(version, testUnsubscribeUrl(config)), recipient.sentBy, language);
        result = await emailCore.send({
          to: recipient.email,
          from: announcementFrom(config),
          subject: `${prefix}: ${version.subject}`,
          html: bodies.html,
          text: bodies.text,
          hasLegalFooterHtml: version.hasLegalFooterHtml,
          hasLegalFooterText: version.hasLegalFooterText,
          tag: 'announcement.email',
          source: TEST_SOURCE,
          messageStream: channel.stream,
        });
        if (result.status !== 'sent') break;
      }
    } catch (err) {
      log.error('sendAnnouncementTest failed', err);
      return internal(res, 'The test email could not be sent. Keep this page open and contact support for help.');
    }
    await logAdminAction({
      db,
      action: 'sendAnnouncementTest',
      docPath: SENDS,
      actor: { uid: gate.uid, email: gate.email },
      now,
      log,
      details: { sentTo: recipient.email },
    });
    if (result.status !== 'sent') {
      return sendError(res, 502, 'send-failed', `The test email was not sent: ${result.error || 'the provider refused it'}.`);
    }
    return res.status(200).json({ sentTo: recipient.email });
  };
}

/**
 * Create the send record from a confirmed preview, or refuse. Returns the
 * record's data, or an error to answer with.
 */
async function startSend({ deps, gate, body, sendId, nowMs }) {
  const { db, getConfig, provider, log = console, now = Date.now } = deps;
  const draft = validateDraft(body?.draft);
  const errors = [...draft.errors];
  if (!isAudience(body?.audience)) errors.push('audience: must be one of the listed audiences');
  if (typeof body?.receipt !== 'string' || !RECEIPT_RE.test(body.receipt)) errors.push('receipt: must come from a preview');
  if (errors.length > 0) return { error: [400, 'bad-request', `Invalid announcement: ${errors.join('; ')}`] };

  const config = await getConfig();
  const found = await resolveChannel({ provider, config, now, log });
  const overHold = Boolean(found.hold) && body.sendOverHold === true && maySendAnyway({ tier: gate.tier, config, nowMs });
  const channel = overHold ? channelUnderHold(found) : found;
  if (!channel.ok) return { error: [409, channel.code, channel.message] };
  const retryOf = body.retryOf ?? null;
  let audience;
  let rule;
  try {
    rule = await audienceRule(db, body.audience);
    audience = retryOf
      ? await resolveRetry({ db, retryOf, audience: body.audience })
      : await resolveAudience({ db, audience: body.audience, event: config?.event, withLanguage: Boolean(draft.value.spanish) });
  } catch (err) {
    if (err instanceof AudienceError) return { error: [400, 'bad-request', `Invalid announcement: ${err.message}`] };
    if (err instanceof RetryError) return { error: [409, err.code, err.message] };
    throw err;
  }
  const rendered = renderAnnouncement({ config, draft: draft.value, mode: channel.mode });
  const spanish = renderSpanishAnnouncement({ config, draft: draft.value, mode: channel.mode });
  const sender = senderOf(config);
  const receipt = receiptFor({
    audience: receiptAudience(body.audience, retryOf), recipients: audience.recipients, rendered, spanish, sender, channel,
  });
  if (receipt !== body.receipt || !isSendIdOf(sendId, receipt)) {
    return { error: [409, 'preview-stale', 'The audience or the email changed after the preview. Preview the email again.'] };
  }
  if (audience.recipients.length === 0) {
    return { error: [409, 'no-recipients', noRecipientsReason({ rule, retryOf, suppressed: audience.suppressed, unusable: audience.unusable })] };
  }

  const started = await startSendRecord({
    db,
    sendId,
    nowMs,
    audience: body.audience,
    audienceLabel: rule.label,
    draft: draft.value,
    rendered,
    spanish,
    channel,
    receipt,
    recipients: audience.recipients,
    retryOf,
    createdBy: { uid: gate.uid, email: gate.email },
    extra: overHold ? { sentOverHold: true } : {},
    refuse: async (get) => {
      const copies = await findEarlierCopies({ get, db, sendId, draft: draft.value, recipients: audience.recipients });
      if (!copies || body.sendAgain === copies.key) return null;
      return [409, 'already-sent', `This message was already sent to ${copies.count === 1 ? '1 person' : `${copies.count} people`} on this list. Nothing was sent now. Preview the email again to see when, and to choose if they get a second copy.`];
    },
  });
  if (!started.record) return started;
  const { record } = started;
  if (overHold) await reportHold({ db, hold: found.hold, sendId, now, log });
  await logAdminAction({
    db,
    action: 'startAnnouncementEmail',
    docPath: `${SENDS}/${sendId}`,
    actor: { uid: gate.uid, email: gate.email },
    details: { audience: body.audience, total: record.total, mode: channel.mode, ...(retryOf ? { retryOf } : {}), ...(overHold ? { overHold } : {}) },
    now,
    log,
  });
  return { record };
}

/** Let the rest of a send in progress go over a hold, when this person may. */
async function continueOverHold({ deps, gate, sendId, nowMs }) {
  const { db, getConfig, provider, now = Date.now, log = console } = deps;
  const config = await getConfig();
  if (!maySendAnyway({ tier: gate.tier, config, nowMs })) return;
  const { hold } = await resolveChannel({ provider, config, now, log });
  if (!hold) return;
  await db.collection(SENDS).doc(sendId).update({ sentOverHold: true });
  await reportHold({ db, hold, sendId, now, log });
  await logAdminAction({
    db,
    action: 'continueAnnouncementEmailOverHold',
    docPath: `${SENDS}/${sendId}`,
    actor: { uid: gate.uid, email: gate.email },
    now,
    log,
  });
}

/** @param {Deps} deps */
function createSendAnnouncementEmailHandler(deps) {
  const { db, getConfig, provider, emailCore, now = Date.now, log = console } = deps;
  return async function sendAnnouncementEmail(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin(gateDeps(deps), req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const sendId = req.body?.sendId;
    if (typeof sendId !== 'string' || !SEND_ID_RE.test(sendId)) {
      return badRequest(res, 'Invalid announcement: sendId: must come from a preview');
    }
    // The historical demo refuses before any record, claim, or request.
    const policy = await checkDemoWrites({ db });
    if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);

    const ref = db.collection(SENDS).doc(sendId);
    let lease;
    try {
      const existing = await ref.get();
      if (!existing.exists) {
        const started = await startSend({ deps, gate, body: req.body, sendId, nowMs: now() });
        if (started.error) return sendError(res, ...started.error);
      } else if (existing.data()?.reminder) {
        return sendError(res, 409, 'scheduled-send', 'Scheduled attendee reminders send this email. Only the schedule continues it.');
      } else if (req.body?.receipt !== undefined && req.body.receipt !== existing.data()?.receipt) {
        // A second confirmation under the same identity must be the same send.
        return sendError(res, 409, 'send-conflict', 'This send already exists with different content. Preview the email again.');
      } else if (req.body?.sendOverHold === true && !existing.data()?.sentOverHold) {
        await continueOverHold({ deps, gate, sendId, nowMs: now() });
      }
      lease = await takeLease({ db, sendId, nowMs: now() });
    } catch (err) {
      log.error('sendAnnouncementEmail start failed', err);
      return internal(res, 'The send could not start. Keep this page open and contact support for help.');
    }
    if (lease.missing) return sendError(res, 404, 'not-found', 'This send does not exist.');
    if (lease.done || lease.busy) return res.status(200).json({ send: summarize(sendId, lease.data, now()) });

    const finished = await runChunk({ db, sendId, lease, getConfig, provider, emailCore, now, log });
    if (finished.error) return sendError(res, ...finished.error);
    if (!finished.stale && finished.done) {
      await logAdminAction({
        db,
        action: 'completeAnnouncementEmail',
        docPath: `${SENDS}/${sendId}`,
        actor: { uid: gate.uid, email: gate.email },
        details: { counts: finished.data.counts, total: finished.data.total },
        now,
        log,
      });
    }
    return res.status(200).json({ send: summarize(sendId, finished.data, now()) });
  };
}

/** Deployable exports. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const providerName = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secrets = (SEND_SECRETS_BY_PROVIDER[providerName] || []).map(defineSecret);

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const { getEmailProvider } = require('../email/providers/index.cjs');
    const { createEmailCore } = require('../email/send.cjs');
    const db = getDb();
    // One fresh read for each request. The preview and the send run in separate
    // containers, and a cached copy in one refuses the other's receipt.
    let config;
    const getConfig = () => (config ??= getEventConfig({ db, forceRefresh: true }));
    const provider = getEmailProvider({ env: process.env });
    return { db, auth: getAuth(), getConfig, provider, emailCore: createEmailCore({ db, provider, getConfig }) };
  };
  const { withEventCors } = require('../core/http.cjs');
  const expose = (create, options = {}) => onRequest(
    { region, secrets, ...options },
    withEventCors(async (req, res) => create(buildDeps())(req, res)),
  );

  return {
    listAnnouncementSends: expose(createListAnnouncementSendsHandler),
    getAnnouncementSend: expose(createGetAnnouncementSendHandler),
    previewAnnouncementEmail: expose(createPreviewAnnouncementEmailHandler),
    sendAnnouncementTest: expose(createSendAnnouncementTestHandler),
    // One chunk per call; the lease outlasts this timeout.
    sendAnnouncementEmail: expose(createSendAnnouncementEmailHandler, { timeoutSeconds: 300 }),
  };
}

module.exports = {
  createListAnnouncementSendsHandler,
  createGetAnnouncementSendHandler,
  createPreviewAnnouncementEmailHandler,
  createSendAnnouncementTestHandler,
  createSendAnnouncementEmailHandler,
  get handlers() { return buildHandlers(); },
  internals: {
    SENDS,
    CHUNK_SIZE,
    LEASE_MS,
    MAX_FAILURES_KEPT,
    HISTORY_LIMIT,
    MAX_HISTORY_LIMIT,
    UNSUBSCRIBE_SLOT: composeInternals.UNSUBSCRIBE_SLOT,
    summarize,
    tally,
    isTransientFailure,
    parseHistoryRequest,
  },
};
