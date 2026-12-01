'use strict';

/**
 * Private reports about one attendee's custom badge (ADR 0011 section 6,
 * issue #1081).
 *
 *   reportCustomBadge      POST { uid, badge } — a signed-in account on this
 *                          site reports one custom badge another attendee
 *                          shows. Always answers 202 { reported: true } once
 *                          the request is well formed, the feature is on and
 *                          the reporter is eligible.
 *   keepCustomBadgeReport  POST { reportId } — staff tier. Records the
 *                          "kept" disposition. The "removed" and "reversed"
 *                          dispositions are recorded by removeUserCustomBadge
 *                          and reverseUserCustomBadgeRemoval (customBadges.cjs)
 *                          when they are called with the report's id, in the
 *                          same transaction as the removal or reversal.
 *
 * THE STORE. `custom_badge_reports/{reportIdFor(uid, labelKey, reporterUid)}`:
 *
 *   { targetUid, label, labelKey, reporterUid, createdAt, status: 'open' }
 *
 * `label` is the text the public profile showed; `labelKey` its folded form
 * (shared/badges foldCustomBadgeLabel), which the removal endpoints match
 * on. No reason, message, email or address is collected. A disposition adds
 * { status: 'removed'|'kept'|'reversed', disposedAt, disposedBy }. Only staff
 * and operators read the store (firestore.rules); no client writes it, and
 * nothing in it is projected into users_public. The reporter's identity is
 * never shown to the reported attendee.
 *
 * THE GATE. The report path follows `config/features.customBadges` only. It
 * does not read `feedbackInbox`, `attendeeDirectory` or `socialFeed`, and it
 * applies no ticket resource grant: those gates belong to other features.
 * The reporter needs a verified, unrevoked sign-in and an account document
 * on this site (users/{uid}), read in the transaction on every attempt.
 *
 * NO PROFILE PROBE. A target that does not exist, is private, no longer
 * shows the label (removed, edited, hidden by the policy), or is the
 * reporter's own account gets the same 202 answer as a stored report and
 * spends the same rate-limit slot. Nothing is stored for it. A repeated
 * report by the same account for the same badge lands on the same document
 * and answers the same way, so a retry after a dropped response is safe.
 *
 * RATE LIMIT. A per-reporter sliding window
 * (custom_badge_report_rate_limits/{reporterUid}), the same shape as
 * feedback.cjs, checked and spent in the report transaction.
 *
 * RETENTION (ADR 0011 section 4). Reports stay until the reporter's or the
 * reported attendee's account is deleted, or the site is retired.
 * users/records.cjs PER_ACCOUNT_STORES sweeps them by reporterUid and by
 * targetUid, and the rate-limit window by uid.
 */

const crypto = require('node:crypto');
const { foldCustomBadgeLabel } = require('shared/badges');
const { requireAdmin, verifyAuthToken } = require('../core/auth.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { isValidDocId, logAdminAction } = require('../cms/store.cjs');

const REPORTS = 'custom_badge_reports';
const RATE_LIMITS = 'custom_badge_report_rate_limits';
const MAX_BODY_BYTES = 1024;
/** Longer than any label the save path accepts, with room for spacing. */
const MAX_BADGE_LENGTH = 200;
const RATE_LIMIT_MAX = 10;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const DISPOSITIONS = Object.freeze(['removed', 'kept', 'reversed']);
const REPORT_ID_RE = /^[a-f0-9]{64}$/;
const SHOWN_VISIBILITIES = Object.freeze(['public', 'attendees_only']);

const CLOSED_MESSAGE = 'Custom badges are not available for this event.';
const NO_ACCOUNT_MESSAGE = 'Your account is not set up yet. Try again in a moment.';

/** The deterministic report id for one (attendee, folded label, reporter). */
function reportIdFor(targetUid, labelKey, reporterUid) {
  return crypto.createHash('sha256').update(JSON.stringify([targetUid, labelKey, reporterUid])).digest('hex');
}

function bodyBytes(body) {
  try {
    return Buffer.byteLength(JSON.stringify(body ?? null), 'utf8');
  } catch {
    return Infinity;
  }
}

/** Keep only rate-limit timestamps in the active window (feedback.cjs shape). */
function rateLimitWindow(stored, nowMs) {
  const requests = (Array.isArray(stored) ? stored : [])
    .filter((timestamp) => typeof timestamp === 'number' && nowMs - timestamp < RATE_LIMIT_WINDOW_MS);
  if (requests.length < RATE_LIMIT_MAX) return { limited: false, requests };
  const oldest = Math.min(...requests);
  return { limited: true, retryAfterMs: Math.max(0, oldest + RATE_LIMIT_WINDOW_MS - nowMs) };
}

/**
 * Read `{ uid, badge }` and nothing else. Null for any other shape.
 *
 * @param {unknown} body
 * @returns {{ uid: string, badge: string, labelKey: string }|null}
 */
function readTarget(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length !== 2 || !keys.includes('uid') || !keys.includes('badge')) return null;
  const { uid, badge } = body;
  if (!isValidDocId(uid)) return null;
  if (typeof badge !== 'string' || badge.length > MAX_BADGE_LENGTH || !badge.trim()) return null;
  const labelKey = foldCustomBadgeLabel(badge);
  if (!labelKey) return null;
  return { uid, badge, labelKey };
}

/** The label the target's public profile shows for this folded key, or null. */
function shownLabel(publicSnap, labelKey) {
  if (!publicSnap?.exists) return null;
  const data = publicSnap.data() || {};
  if (!SHOWN_VISIBILITIES.includes(data.profileVisibility)) return null;
  const labels = Array.isArray(data.customBadges) ? data.customBadges : [];
  return labels.find((label) => typeof label === 'string' && foldCustomBadgeLabel(label) === labelKey) ?? null;
}

/**
 * Store one report, once. Every read happens on every attempt.
 *
 * @returns {Promise<{ outcome: 'accepted'|'closed'|'no-account'|'limited', stored?: boolean,
 *                     retryAfterMs?: number }>}
 */
async function storeCustomBadgeReport({ db, reporterUid, target, now = Date.now }) {
  const featuresRef = db.collection('config').doc('features');
  const accountRef = db.collection('users').doc(reporterUid);
  const publicRef = db.collection('users_public').doc(target.uid);
  const limitRef = db.collection(RATE_LIMITS).doc(reporterUid);
  const reportRef = db.collection(REPORTS).doc(reportIdFor(target.uid, target.labelKey, reporterUid));
  return db.runTransaction(async (tx) => {
    const [featuresSnap, accountSnap, publicSnap, limitSnap, reportSnap] = await tx.getAll(
      featuresRef, accountRef, publicRef, limitRef, reportRef,
    );
    if ((featuresSnap.exists ? featuresSnap.data() : null)?.customBadges !== true) return { outcome: 'closed' };
    if (!accountSnap.exists) return { outcome: 'no-account' };
    const nowMs = typeof now === 'function' ? Number(now()) : Date.now();
    const limitData = limitSnap.exists ? limitSnap.data() : null;
    // A retry of a report already accepted in this window (its answer was lost) is answered the same way and
    // spends no slot. The key is the report id, the same whether or not a report was stored, so a replay says
    // nothing about the target either.
    const recentKeys = (Array.isArray(limitData?.keys) ? limitData.keys : [])
      .filter((entry) => typeof entry?.k === 'string' && typeof entry?.t === 'number' && nowMs - entry.t < RATE_LIMIT_WINDOW_MS);
    if (recentKeys.some((entry) => entry.k === reportRef.id)) return { outcome: 'accepted', stored: false };
    const window = rateLimitWindow(limitData?.requests, nowMs);
    if (window.limited) return { outcome: 'limited', retryAfterMs: window.retryAfterMs };
    const at = new Date(nowMs);
    // Every accepted request spends a slot, stored or not, so the limit
    // says nothing about the target.
    tx.set(limitRef, { requests: [...window.requests, nowMs], keys: [...recentKeys, { k: reportRef.id, t: nowMs }], updatedAt: at });
    const label = target.uid === reporterUid ? null : shownLabel(publicSnap, target.labelKey);
    if (!label || reportSnap.exists) return { outcome: 'accepted', stored: false };
    tx.create(reportRef, {
      targetUid: target.uid,
      label,
      labelKey: target.labelKey,
      reporterUid,
      createdAt: at,
      status: 'open',
    });
    return { outcome: 'accepted', stored: true };
  });
}

/**
 * @param {{ db: object, auth: object, now?: () => number, log?: Pick<Console, 'error'> }} deps
 */
function createReportCustomBadgeHandler({ db, auth, now = Date.now, log = console }) {
  return async function reportCustomBadge(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    if ((req.rawBody?.length ?? 0) > MAX_BODY_BYTES || bodyBytes(req.body) > MAX_BODY_BYTES) {
      return sendError(res, 413, 'payload-too-large', 'The request is too large.');
    }
    const decoded = await verifyAuthToken({ auth }, req);
    if (!decoded?.uid) return sendError(res, 401, 'unauthorized', 'Sign in to report a badge.');
    const target = readTarget(req.body);
    if (!target) return badRequest(res, 'Send uid and badge: the attendee and the badge text.');

    const policy = await checkDemoWrites({ db });
    if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);

    let result;
    try {
      result = await storeCustomBadgeReport({ db, reporterUid: decoded.uid, target, now });
    } catch (err) {
      log.error('reportCustomBadge failed', { code: err?.code ?? 'unknown' });
      return internal(res, 'The report could not be sent. Try again.');
    }
    if (result.outcome === 'closed') return notFound(res, CLOSED_MESSAGE);
    if (result.outcome === 'no-account') return sendError(res, 403, 'forbidden', NO_ACCOUNT_MESSAGE);
    if (result.outcome === 'limited') {
      const retryAfterSeconds = result.retryAfterMs ? Math.ceil(result.retryAfterMs / 1000) : null;
      if (retryAfterSeconds) res.set('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: { code: 'rate-limited', message: 'Too many reports. Try again later.', retryAfterSeconds },
      });
    }
    // One answer for stored, repeated, stale, missing and private targets.
    res.status(202).json({ reported: true });
  };
}

/** Whether a stored report names this account and folded label. */
function reportTargets(report, uid, labelKey) {
  return Boolean(report) && report.targetUid === uid && report.labelKey === labelKey;
}

/**
 * The fields a disposition writes on a report.
 *
 * @param {'removed'|'kept'|'reversed'} status
 * @param {{ uid?: string }} actor
 * @param {Date} at
 */
function dispositionFields(status, actor, at) {
  return { status, disposedAt: at, disposedBy: actor?.uid ?? null };
}

/**
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           now?: () => Date, log?: object }} deps
 */
function createKeepCustomBadgeReportHandler({ db, auth, getConfig, now = () => new Date(), log = console }) {
  return async function keepCustomBadgeReport(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!verdict.ok) return sendError(res, verdict.status, verdict.code, verdict.message);
    const reportId = req.body?.reportId;
    if (typeof reportId !== 'string' || !REPORT_ID_RE.test(reportId)) {
      return badRequest(res, 'reportId must be a report id.');
    }
    const ref = db.collection(REPORTS).doc(reportId);
    let found;
    try {
      found = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        // a report another staff member already removed or reversed keeps that decision: a stale screen's
        // "Keep badge" must not overwrite it (and hide the reversal it allows)
        const status = snap.data()?.status;
        if (status === 'removed' || status === 'reversed') return status;
        tx.update(ref, dispositionFields('kept', verdict, now()));
        return true;
      });
    } catch (err) {
      log.error('keepCustomBadgeReport failed', { code: err?.code ?? 'unknown' });
      return internal(res, 'The decision could not be recorded. Keep this page open and try again.');
    }
    if (!found) return notFound(res, 'This report is no longer available.');
    if (found === 'removed' || found === 'reversed') {
      return sendError(res, 409, 'report-decided', `This report was already decided (${found}). Reload the list to see it.`);
    }
    await logAdminAction({
      db,
      action: 'keepCustomBadgeReport',
      docPath: `${REPORTS}/${reportId}`,
      actor: verdict,
      now,
      log,
    });
    res.status(200).json({ reportId, status: 'kept' });
  };
}

/** Deployable exports: reportCustomBadge, keepCustomBadgeReport. */
function buildHandlers() {
  const { onRequest } = require('firebase-functions/v2/https');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const withCors = (handler) => async (req, res) => {
    const { applyCors, eventAllowedOrigins } = require('../core/http.cjs');
    const handled = applyCors(req, res, {
      allowedOrigins: eventAllowedOrigins(process.env),
    });
    if (handled) return;
    await handler(req, res);
  };

  return {
    reportCustomBadge: onRequest({ region }, withCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      await createReportCustomBadgeHandler({ db: getDb(), auth: getAuth() })(req, res);
    })),
    keepCustomBadgeReport: onRequest({ region }, withCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getEventConfig } = require('../core/config.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const db = getDb();
      await createKeepCustomBadgeReportHandler({ db, auth: getAuth(), getConfig: () => getEventConfig({ db }) })(req, res);
    })),
  };
}

module.exports = {
  createKeepCustomBadgeReportHandler,
  createReportCustomBadgeHandler,
  dispositionFields,
  reportIdFor,
  reportTargets,
  storeCustomBadgeReport,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    REPORTS,
    RATE_LIMITS,
    MAX_BODY_BYTES,
    MAX_BADGE_LENGTH,
    RATE_LIMIT_MAX,
    RATE_LIMIT_WINDOW_MS,
    DISPOSITIONS,
    REPORT_ID_RE,
  },
};
