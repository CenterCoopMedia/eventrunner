'use strict';


/**
 * Free-text custom badges on the server (issue #176, ADR 0011).
 *
 *   saveOwnCustomBadges          an attendee saves their own list. The
 *                                server decides; the form's check is advice.
 *   removeUserCustomBadge        staff or an operator removes one label and
 *                                records a removal decision for it.
 *   reverseUserCustomBadgeRemoval an operator reverses a removal decision.
 *
 * Decision data (ADR 0011 section 4), private to the server and never in
 * users_public:
 *
 *   custom_badge_blocks/{uid}    { uid, labels: string[], updatedAt } — the
 *     folded labels this account may not save again. Every attendee save,
 *     removal and reversal reads this document in its transaction, so the
 *     three agree on the current state: a save that read the account before a
 *     removal committed retries, sees the block, and is refused.
 *   custom_badge_decisions/{id}  one row per decision: { uid, label (folded),
 *     action: 'removed'|'reversed', reason, actorUid, at, policyVersion,
 *     reportId }. A reversal adds a row; the earlier row stays.
 *
 * A removal or reversal called with the id of a stored report
 * (custom_badge_reports, customBadgeReports.cjs) records that report's
 * disposition in the same transaction. A report that names another account
 * or label is refused with 409 and nothing changes.
 *
 * Both are deleted with the account (users/records.cjs PER_ACCOUNT_STORES).
 */

const { foldCustomBadgeLabel, MAX_CUSTOM_BADGES } = require('shared/badges');
const { reviewCustomBadgeChange, customBadgeProblemMessage } = require('shared/customBadgeSave');
const { isValidProfileVisibility } = require('shared/profile');
const { requireAdmin, verifyAuthToken } = require('../core/auth.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { dispositionFields, reportTargets, internals: reportInternals } = require('./customBadgeReports.cjs');

const USERS = 'users';
const BLOCKS = 'custom_badge_blocks';
const DECISIONS = 'custom_badge_decisions';
const REASON_CODES = Object.freeze(['role-impersonation', 'listed-term', 'other']);
/** A request longer than this is not a form submission. */
const MAX_REQUESTED_ENTRIES = MAX_CUSTOM_BADGES * 4;
const MAX_REQUESTED_LENGTH = 200;
const MAX_REPORT_ID_LENGTH = 128;

/** @param {unknown} value @returns {string|null} */
function readUid(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Read the badge the request names. Matched by its folded form against the
 * stored list, because the attendee's capitalisation and compatibility
 * spelling are not part of the identification.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function readBadge(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** @param {unknown} value @returns {string|null|undefined} undefined = invalid */
function readReason(value) {
  if (value === undefined || value === null || value === '') return 'other';
  return REASON_CODES.includes(value) ? value : undefined;
}

/** @param {unknown} value @returns {string|null|undefined} undefined = invalid */
function readReportId(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > MAX_REPORT_ID_LENGTH || value.includes('/')) return undefined;
  return value;
}

const REPORT_MISMATCH = {
  ok: false,
  status: 409,
  code: 'report-mismatch',
  message: 'That report is about a different badge. Reload the reports and try again.',
};

/** The stored report a decision names, or null when it names none. */
function reportRefOf(db, reportId) {
  return reportId ? db.collection(reportInternals.REPORTS).doc(reportId) : null;
}

/** null when the decision may go ahead; otherwise the refusal. */
function reportProblem(reportSnap, uid, key) {
  if (!reportSnap?.exists) return null;
  return reportTargets(reportSnap.data(), uid, key) ? null : REPORT_MISMATCH;
}

function blockedLabels(snap) {
  const labels = snap?.exists ? snap.data()?.labels : null;
  return Array.isArray(labels) ? labels.filter((label) => typeof label === 'string') : [];
}

function policyVersionOf(snap) {
  const version = snap?.exists ? snap.data()?.customBadgePolicyVersion : null;
  return typeof version === 'string' && version ? version : null;
}

/**
 * Remove one custom badge from a user's account document and record the
 * removal decision, in one transaction.
 *
 * @param {{ db: object, uid: string, badge: string,
 *           actor?: { uid?: string }, reason?: string, reportId?: string|null,
 *           now?: () => Date }} args
 * @returns {Promise<{ ok: boolean, status?: number, code?: string, message?: string,
 *                     removed?: string, customBadges?: string[], already?: boolean }>}
 */
async function applyRemoveCustomBadge({
  db, uid, badge, actor = {}, reason = 'other', reportId = null, now = () => new Date(),
}) {
  const ref = db.collection(USERS).doc(uid);
  const blockRef = db.collection(BLOCKS).doc(uid);
  const badgesRef = db.collection('config').doc('badges');
  const rowRef = db.collection(DECISIONS).doc();
  const reportRef = reportRefOf(db, reportId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const blockSnap = await tx.get(blockRef);
    const badgesSnap = await tx.get(badgesRef);
    const reportSnap = reportRef ? await tx.get(reportRef) : null;
    if (!snap.exists) {
      return { ok: false, status: 404, code: 'not-found', message: 'No such account.' };
    }
    const stored = Array.isArray(snap.data()?.customBadges) ? snap.data().customBadges : [];
    const key = foldCustomBadgeLabel(badge);
    const mismatch = reportProblem(reportSnap, uid, key);
    if (mismatch) return mismatch;
    const removed = stored.find((entry) => foldCustomBadgeLabel(entry) === key);
    const labels = blockedLabels(blockSnap);
    // Already removed and blocked: an earlier press did it, so this one gets
    // the same success and writes nothing (#1790). A report named with it
    // that is not yet marked removed (another press removed the label) is
    // marked now. A label that is gone but not blocked was reversed by an
    // operator, so it stays a 404.
    if (removed === undefined && labels.includes(key)) {
      if (reportSnap?.exists && reportSnap.data()?.status !== 'removed') {
        tx.update(reportRef, dispositionFields('removed', actor, now()));
        return { ok: true, removed: badge, customBadges: stored };
      }
      return { ok: true, removed: badge, customBadges: stored, already: true };
    }
    if (removed === undefined) {
      return {
        ok: false,
        status: 404,
        code: 'not-found',
        message: 'That account carries no such custom badge.',
      };
    }
    const next = stored.filter((entry) => foldCustomBadgeLabel(entry) !== key);
    const at = now();
    tx.set(ref, { customBadges: next }, { merge: true });
    tx.set(blockRef, { uid, labels: labels.includes(key) ? labels : [...labels, key], updatedAt: at });
    tx.set(rowRef, {
      uid,
      label: key,
      action: 'removed',
      reason,
      actorUid: actor.uid ?? null,
      at,
      policyVersion: policyVersionOf(badgesSnap),
      reportId,
    });
    if (reportSnap?.exists) tx.update(reportRef, dispositionFields('removed', actor, at));
    return { ok: true, removed, customBadges: next };
  });
}

/**
 * Reverse a removal decision: the attendee may save the label again. The
 * account's stored list is not changed. In one transaction with the block
 * document every save and removal reads.
 *
 * A repeat of a reversal that is already stored gets the same success and
 * adds no decision row. A report named with it that still says "removed"
 * (the reversal was made from the attendee's record) is marked reversed.
 *
 * @param {{ db: object, uid: string, badge: string, actor?: { uid?: string },
 *           reason?: string, reportId?: string|null, now?: () => Date }} args
 */
async function applyReverseCustomBadgeRemoval({
  db, uid, badge, actor = {}, reason = 'other', reportId = null, now = () => new Date(),
}) {
  const ref = db.collection(USERS).doc(uid);
  const blockRef = db.collection(BLOCKS).doc(uid);
  const badgesRef = db.collection('config').doc('badges');
  const rowRef = db.collection(DECISIONS).doc();
  const reportRef = reportRefOf(db, reportId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const blockSnap = await tx.get(blockRef);
    const badgesSnap = await tx.get(badgesRef);
    const reportSnap = reportRef ? await tx.get(reportRef) : null;
    if (!snap.exists) {
      return { ok: false, status: 404, code: 'not-found', message: 'No such account.' };
    }
    const key = foldCustomBadgeLabel(badge);
    const mismatch = reportProblem(reportSnap, uid, key);
    if (mismatch) return mismatch;
    const labels = blockedLabels(blockSnap);
    if (!labels.includes(key)) {
      const earlier = await tx.get(db.collection(DECISIONS)
        .where('uid', '==', uid).where('label', '==', key).where('action', '==', 'reversed').limit(1));
      if (earlier.empty) {
        return {
          ok: false,
          status: 404,
          code: 'not-found',
          message: 'That account has no current removal for this custom badge.',
        };
      }
      if (reportSnap?.exists && reportSnap.data()?.status === 'removed') {
        tx.update(reportRef, dispositionFields('reversed', actor, now()));
        return { ok: true, reversed: key };
      }
      return { ok: true, reversed: key, already: true };
    }
    const at = now();
    tx.set(blockRef, { uid, labels: labels.filter((label) => label !== key), updatedAt: at });
    tx.set(rowRef, {
      uid,
      label: key,
      action: 'reversed',
      reason,
      actorUid: actor.uid ?? null,
      at,
      policyVersion: policyVersionOf(badgesSnap),
      reportId,
    });
    if (reportSnap?.exists) tx.update(reportRef, dispositionFields('reversed', actor, at));
    return { ok: true, reversed: key };
  });
}

class PolicyUnavailableError extends Error {}

/**
 * Save an attendee's own custom badge list against the CURRENT account,
 * feature state, policy and removal decisions, all read in one transaction
 * (ADR 0011 sections 3 to 5).
 *
 * A request that only removes or reorders stored labels is never refused,
 * and needs no policy. Anything else needs the feature on and a readable
 * policy; the added or changed labels must pass the matching rule and carry
 * no removal decision.
 *
 * `profileVisibility`, when given, is the visibility the attendee selected
 * on the same form. It is written in the same transaction as the badges, so
 * a new label never lands while the account still carries a wider
 * visibility the attendee is leaving, and the projection never reads one
 * without the other. It is checked like the rules check a direct write: one
 * of the three values, and a move TO `public` needs
 * config/features.publicAttendeeProfiles.
 *
 * @param {{ db: object, uid: string, requested: string[], profileVisibility?: string,
 *           now?: () => Date,
 *           readPolicy?: (tx: object) => Promise<{ features: object|null, badges: object|null }> }} args
 * @returns {Promise<{ ok: true, customBadges: string[], changed: boolean } |
 *                   { ok: false, status: number, code: string, message: string, index?: number }>}
 */
async function applySaveOwnCustomBadges({ db, uid, requested, profileVisibility, now = () => new Date(), readPolicy }) {
  const ref = db.collection(USERS).doc(uid);
  const blockRef = db.collection(BLOCKS).doc(uid);
  const featuresRef = db.collection('config').doc('features');
  const badgesRef = db.collection('config').doc('badges');
  const read = readPolicy ?? (async (tx) => {
    const featuresSnap = await tx.get(featuresRef);
    const badgesSnap = await tx.get(badgesRef);
    return {
      features: featuresSnap.exists ? featuresSnap.data() : null,
      badges: badgesSnap.exists ? badgesSnap.data() : null,
    };
  });
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const blockSnap = await tx.get(blockRef);
      if (!snap.exists) {
        return { ok: false, status: 404, code: 'not-found', message: 'Your account is not set up yet. Try again in a moment.' };
      }
      const stored = Array.isArray(snap.data()?.customBadges) ? snap.data().customBadges : [];
      const storedVisibility = snap.data()?.profileVisibility;
      const removal = reviewCustomBadgeChange({ stored, requested });
      const toPublic = profileVisibility === 'public' && storedVisibility !== 'public';
      let review = removal;
      let policy = null;
      if (!removal.removalOnly || toPublic) {
        try {
          policy = await read(tx);
        } catch (err) {
          throw new PolicyUnavailableError('custom badge policy unavailable', { cause: err });
        }
      }
      if (toPublic && policy.features?.publicAttendeeProfiles !== true) {
        return {
          ok: false,
          status: 403,
          code: 'public-profiles-off',
          message: 'This event does not offer public profiles. Choose another visibility, then save again.',
        };
      }
      if (!removal.removalOnly) {
        if (policy.features?.customBadges !== true) {
          return {
            ok: false,
            status: 409,
            code: 'custom-badges-off',
            message: 'Custom badges are turned off for this event. You can remove saved badges, but not add or change them.',
          };
        }
        review = reviewCustomBadgeChange({
          stored,
          requested,
          blockList: policy.badges?.customBadgeBlockList,
          removed: blockedLabels(blockSnap),
        });
      }
      if (!review.ok) {
        return {
          ok: false,
          status: 400,
          code: `custom-badge-${review.reason}`,
          message: customBadgeProblemMessage(review.reason, review.index),
          index: review.index,
        };
      }
      const badgesChanged = JSON.stringify(review.customBadges) !== JSON.stringify(stored);
      const visibilityChanged = profileVisibility !== undefined && profileVisibility !== storedVisibility;
      const changed = badgesChanged || visibilityChanged;
      if (changed) {
        tx.set(ref, {
          customBadges: review.customBadges,
          ...(visibilityChanged ? { profileVisibility } : {}),
          updatedAt: now(),
        }, { merge: true });
      }
      return { ok: true, customBadges: review.customBadges, changed };
    });
  } catch (err) {
    if (err instanceof PolicyUnavailableError) {
      return {
        ok: false,
        status: 503,
        code: 'policy-unavailable',
        message: 'Your custom badges could not be checked right now. Try saving again later.',
      };
    }
    throw err;
  }
}

/** Read and bound the requested list. Null when the body is not a list of short strings. */
function readRequested(value) {
  if (!Array.isArray(value) || value.length > MAX_REQUESTED_ENTRIES) return null;
  if (!value.every((entry) => typeof entry === 'string' && entry.length <= MAX_REQUESTED_LENGTH)) return null;
  return value.filter((entry) => entry.trim().length > 0);
}

/**
 * @param {{ db: object, auth: object, now?: () => Date, log?: object }} deps
 */
function createSaveOwnCustomBadgesHandler({ db, auth, now = () => new Date(), log = console }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const decoded = await verifyAuthToken({ auth }, req);
    if (!decoded?.uid) return sendError(res, 401, 'unauthorized', 'Sign in to save your custom badges.');
    // The caller's own account is the only target. A body that names
    // another account is refused rather than silently redirected.
    if (req.body?.uid !== undefined && req.body.uid !== decoded.uid) {
      return sendError(res, 403, 'forbidden', 'You can change only your own custom badges.');
    }
    const requested = readRequested(req.body?.customBadges);
    if (!requested) {
      return badRequest(res, `customBadges must be a list of at most ${MAX_CUSTOM_BADGES} badges.`);
    }
    const profileVisibility = req.body?.profileVisibility;
    if (profileVisibility !== undefined && !isValidProfileVisibility(profileVisibility)) {
      return badRequest(res, 'profileVisibility must be public, attendees_only or private.');
    }

    let result;
    try {
      result = await applySaveOwnCustomBadges({ db, uid: decoded.uid, requested, profileVisibility, now });
    } catch (err) {
      log.error('saveOwnCustomBadges failed', err);
      return internal(res, 'Your custom badges could not be saved. Try again.');
    }
    if (!result.ok) {
      const error = { code: result.code, message: result.message };
      if (Number.isInteger(result.index)) error.index = result.index;
      return res.status(result.status).json({ error });
    }
    res.status(200).json({ ok: true, customBadges: result.customBadges });
  };
}

/**
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           now?: () => Date, log?: object }} deps
 */
function createRemoveUserCustomBadgeHandler({ db, auth, getConfig, now = () => new Date(), log = console }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!verdict.ok) return sendError(res, verdict.status, verdict.code, verdict.message);

    const uid = readUid(req.body?.uid);
    if (!uid) return badRequest(res, 'uid is required.');
    const badge = readBadge(req.body?.badge);
    if (!badge) return badRequest(res, 'badge is required.');
    const reason = readReason(req.body?.reason);
    if (!reason) return badRequest(res, `reason must be one of ${REASON_CODES.join(', ')}.`);
    const reportId = readReportId(req.body?.reportId);
    if (reportId === undefined) return badRequest(res, 'reportId must be a report id.');

    let result;
    try {
      result = await applyRemoveCustomBadge({
        db, uid, badge, actor: verdict, reason, reportId, now,
      });
    } catch (err) {
      log.error('removeUserCustomBadge failed', err);
      return internal(res, 'The custom badge could not be removed. Keep this page open and contact support for help.');
    }
    if (!result.ok) {
      return result.status === 404
        ? notFound(res, result.message)
        : sendError(res, result.status, result.code, result.message);
    }

    if (!result.already) await logAdminAction({
      db,
      action: 'removeUserCustomBadge',
      docPath: `${USERS}/${uid}`,
      actor: verdict,
      now,
      log,
    });

    res.status(200).json({ ok: true, uid, removed: result.removed, customBadges: result.customBadges });
  };
}

/**
 * Operators reverse a removal (ADR 0011 section 4); staff are refused, so
 * the staff member who removed a label cannot undo another's removal.
 *
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           now?: () => Date, log?: object }} deps
 */
function createReverseUserCustomBadgeRemovalHandler({ db, auth, getConfig, now = () => new Date(), log = console }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'operator' });
    if (!verdict.ok) return sendError(res, verdict.status, verdict.code, verdict.message);

    const uid = readUid(req.body?.uid);
    if (!uid) return badRequest(res, 'uid is required.');
    const badge = readBadge(req.body?.badge);
    if (!badge) return badRequest(res, 'badge is required.');
    const reason = readReason(req.body?.reason);
    if (!reason) return badRequest(res, `reason must be one of ${REASON_CODES.join(', ')}.`);
    const reportId = readReportId(req.body?.reportId);
    if (reportId === undefined) return badRequest(res, 'reportId must be a report id.');

    let result;
    try {
      result = await applyReverseCustomBadgeRemoval({ db, uid, badge, actor: verdict, reason, reportId, now });
    } catch (err) {
      log.error('reverseUserCustomBadgeRemoval failed', err);
      return internal(res, 'The removal could not be reversed. Keep this page open and contact support for help.');
    }
    if (!result.ok) {
      return result.status === 404
        ? notFound(res, result.message)
        : sendError(res, result.status, result.code, result.message);
    }

    if (!result.already) await logAdminAction({
      db,
      action: 'reverseUserCustomBadgeRemoval',
      docPath: `${USERS}/${uid}`,
      actor: verdict,
      now,
      log,
    });

    res.status(200).json({ ok: true, uid, reversed: result.reversed });
  };
}

/** Deployable exports: saveOwnCustomBadges, removeUserCustomBadge, reverseUserCustomBadgeRemoval. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const { withEventCors } = require('../core/http.cjs');

  const buildAdminDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getEventConfig } = require('../core/config.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }) };
  };

  return {
    saveOwnCustomBadges: onRequest({ region }, withEventCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      await createSaveOwnCustomBadgesHandler({ db: getDb(), auth: getAuth() })(req, res);
    })),
    removeUserCustomBadge: onRequest({ region }, withEventCors(async (req, res) => {
      await createRemoveUserCustomBadgeHandler(buildAdminDeps())(req, res);
    })),
    reverseUserCustomBadgeRemoval: onRequest({ region }, withEventCors(async (req, res) => {
      await createReverseUserCustomBadgeRemovalHandler(buildAdminDeps())(req, res);
    })),
  };
}

module.exports = {
  applyRemoveCustomBadge,
  applyReverseCustomBadgeRemoval,
  applySaveOwnCustomBadges,
  createRemoveUserCustomBadgeHandler,
  createReverseUserCustomBadgeRemovalHandler,
  createSaveOwnCustomBadgesHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { USERS, BLOCKS, DECISIONS, REASON_CODES },
};
