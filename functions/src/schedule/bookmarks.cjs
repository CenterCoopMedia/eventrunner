'use strict';

/**
 * bookmarkSession — toggle a personal session bookmark (it is
 * split out of the shared reactions/bookmarks backend block the reference
 * implementation occupied; access gated via `hasAttendeeAccess`).
 *
 * Two collections:
 *   users/{uid}/bookmarks/{sessionId}   { bookmarkedAt } — the per-user
 *     membership record. Private to its owner (firestore.rules: self-read,
 *     no client write — every write goes through this handler). The
 *     frontend's "my schedule" view reads this subcollection directly.
 *   sessionBookmarks/{sessionId}        { count, updatedAt } — the public
 *     aggregate the table (§4.1) describes. Kept in the SAME transaction as
 *     the membership write so the two can never drift out of sync.
 *
 * `bookmarked` in the request body is the caller's DESIRED state, not a
 * toggle signal — idempotent by construction: bookmarking an
 * already-bookmarked session (e.g. a retried request) is a no-op, not a
 * double-increment.
 */

const { requireAttendeeAccess } = require('../core/auth.cjs');
const { assertSessionGrant, decideSessionGrant, readGrantContext, SessionGrantError } = require('../ticketing/resourceAccess.cjs');
const { sessionCancelled } = require('shared/sessionCancelled');
const {
  sendError,
  badRequest,
  notFound,
  methodNotAllowed,
  internal,
} = require('../core/errors.cjs');

class SessionNotFoundError extends Error {
  constructor(sessionId) {
    super(`cmsSchedule/${sessionId} does not exist or is not visible`);
    this.name = 'SessionNotFoundError';
  }
}

/** The account the caller was admitted through is gone (deleted mid-request). */
class AccountGoneError extends Error {
  constructor(uid) {
    super(`users/${uid} no longer exists`);
    this.name = 'AccountGoneError';
  }
}

class ScheduleVisibilityChangedError extends Error {}

/** A new save on a cancelled session (#2274). Earlier saves stay, and can be removed. */
class SessionCancelledError extends Error {}

/**
 * @param {{ db: FirebaseFirestore.Firestore, uid: string, sessionId: string,
 *           bookmarked: boolean, now?: () => number }} args
 * @returns {Promise<{ bookmarked: boolean, count: number }>}
 * @throws {SessionNotFoundError} the session does not exist or is hidden
 */
async function toggleSessionBookmark({ db, uid, sessionId, bookmarked, expectedScheduleVisibility, requireAccount = false, checkGrant = false, bootstrapEmail = null, now = Date.now }) {
  const sessionRef = db.collection('cmsSchedule').doc(sessionId);
  const membershipRef = db.collection(`users/${uid}/bookmarks`).doc(sessionId);
  const aggregateRef = db.collection('sessionBookmarks').doc(sessionId);
  const accountRef = db.collection('users').doc(uid);

  return db.runTransaction(async (tx) => {
    // An account delete removes users/{uid} in one transaction and then
    // sweeps the bookmarks (users/records.cjs). Reading the account here
    // puts this write in conflict with that delete, so a bookmark either
    // commits before it (and is swept) or finds the account gone and writes
    // nothing; none can land after the sweep (connector review of PR 274).
    if (requireAccount && !(await tx.get(accountRef)).exists) throw new AccountGoneError(uid);
    if (expectedScheduleVisibility !== undefined) {
      const share = await tx.get(db.collection('schedule_shares').doc(uid));
      const stored = share.data()?.scheduleVisibility;
      const visibility = ['public', 'attendees_only'].includes(stored) ? stored : 'private';
      if (visibility !== expectedScheduleVisibility) throw new ScheduleVisibilityChangedError();
    }
    const sessionSnap = await tx.get(sessionRef);
    if (!sessionSnap.exists || sessionSnap.data()?.visible !== true) {
      throw new SessionNotFoundError(sessionId);
    }
    // Adding needs the caller's ticket grant for this session (#557); removal
    // keeps the binary gate so a downgraded attendee can still tidy up.
    if (checkGrant && bookmarked) await assertSessionGrant({ db, tx, uid, sessionId, session: sessionSnap.data(), bootstrapEmail });
    const [membershipSnap, aggregateSnap] = await Promise.all([
      tx.get(membershipRef),
      tx.get(aggregateRef),
    ]);
    const alreadyBookmarked = membershipSnap.exists;
    const storedCount =
      aggregateSnap.exists && typeof aggregateSnap.data()?.count === 'number'
        ? aggregateSnap.data().count
        : 0;

    // Desired state already holds — no-op, but still report the true count
    // rather than trusting a caller's stale copy.
    if (bookmarked === alreadyBookmarked) {
      return { bookmarked: alreadyBookmarked, count: storedCount };
    }
    if (bookmarked && sessionCancelled(sessionSnap.data())) throw new SessionCancelledError(sessionId);

    const at = new Date(now());
    const nextCount = bookmarked ? storedCount + 1 : Math.max(0, storedCount - 1);
    if (bookmarked) {
      tx.set(membershipRef, { bookmarkedAt: at });
    } else {
      tx.delete(membershipRef);
    }
    tx.set(aggregateRef, { count: nextCount, updatedAt: at });
    return { bookmarked, count: nextCount };
  });
}

/**
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           now?: () => number, log?: Pick<Console, 'warn'|'error'> }} deps
 */
function createBookmarkSessionHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

    // Defense in depth: the client already hides bookmark UI behind this
    // flag (Schedule.jsx), but a direct POST must not bypass it.
    const config = await getConfig();
    if (config?.features?.sessionBookmarks !== true) {
      return notFound(res, 'Session bookmarking is not enabled for this event.');
    }

    const gate = await requireAttendeeAccess({ auth, db, getConfig }, req);
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const { sessionId, bookmarked, expectedScheduleVisibility } = req.body || {};
    if (typeof sessionId !== 'string' || !sessionId) {
      return badRequest(res, 'sessionId: must be a non-empty string');
    }
    if (typeof bookmarked !== 'boolean') {
      return badRequest(res, 'bookmarked: must be a boolean');
    }
    if (expectedScheduleVisibility !== undefined && !['private', 'attendees_only', 'public'].includes(expectedScheduleVisibility)) {
      return badRequest(res, 'expectedScheduleVisibility: must be private, attendees_only or public');
    }

    let result;
    try {
      result = await toggleSessionBookmark({
        db, uid: gate.uid, sessionId, bookmarked, expectedScheduleVisibility, requireAccount: gate.viaAccount === true,
        checkGrant: true, bootstrapEmail: gate.viaAccount === true ? null : gate.email, now,
      });
    } catch (err) {
      if (err instanceof SessionNotFoundError) return sendError(res, 404, 'session-unavailable', 'Session not found.');
      if (err instanceof SessionCancelledError) return sendError(res, 409, 'session-cancelled', 'This session is cancelled, so it cannot be saved.');
      if (err instanceof SessionGrantError) return sendError(res, err.decision.status, err.decision.code, err.decision.message);
      if (err instanceof AccountGoneError) return sendError(res, 403, 'forbidden', 'Attendee access required.');
      if (err instanceof ScheduleVisibilityChangedError) return sendError(res, 409, 'visibility-changed', 'Your schedule visibility changed. Review it before adding browser saves.');
      log.error('bookmarkSession failed', err);
      return internal(res, 'The bookmark could not be saved. Try again.');
    }
    res.status(200).json(result);
  };
}

/** Recheck a displayed refusal without retrying the action that raised it. */
function createCheckSessionAccessHandler({ db, auth, getConfig, log = console }) {
  return async function handler(req, res) {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const { sessionId, interactions } = req.body ?? {};
    if (typeof sessionId !== 'string' || !sessionId || sessionId.includes('/') || typeof interactions !== 'boolean') {
      return badRequest(res, 'A session ID and interactions flag are required.');
    }

    try {
      const feature = interactions ? 'sessionReactions' : 'sessionBookmarks';
      if ((await getConfig())?.features?.[feature] !== true) return notFound(res, 'This session action is disabled.');
      const gate = await requireAttendeeAccess({ auth, db, getConfig }, req);
      if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
      const decision = await db.runTransaction(async (tx) => {
        const session = (await tx.get(db.collection('cmsSchedule').doc(sessionId))).data();
        if (session?.visible !== true) return null;
        const access = await readGrantContext({ db, tx, uid: gate.uid, bootstrapEmail: gate.viaAccount ? null : gate.email });
        return decideSessionGrant({ ...access, session, sessionId, interactions });
      }, { readOnly: true });
      if (!decision) return notFound(res, 'Session not found.');
      if (!decision.ok) return sendError(res, decision.status, decision.code, decision.message);
      return res.status(200).json({ ok: true });
    } catch (err) {
      log.error('checkSessionAccess failed', err);
      return internal(res, 'Session access could not be checked.');
    }
  };
}

/**
 * Deployable exports: bookmarkSession and checkSessionAccess. firebase-functions and firebase-admin
 * are required lazily HERE ONLY (house rule).
 */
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

  return {
    checkSessionAccess: onRequest(
      { region },
      withEventCors(async (req, res) => {
        await createCheckSessionAccessHandler(buildDeps())(req, res);
      }),
    ),
    bookmarkSession: onRequest(
      { region },
      withEventCors(async (req, res) => {
        await createBookmarkSessionHandler(buildDeps())(req, res);
      }),
    ),
  };
}

module.exports = {
  createBookmarkSessionHandler,
  createCheckSessionAccessHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: { toggleSessionBookmark, SessionNotFoundError, AccountGoneError, ScheduleVisibilityChangedError, SessionCancelledError },
};
