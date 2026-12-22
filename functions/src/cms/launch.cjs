'use strict';

/**
 * The coming-soon state of a new site (config/launch).
 *
 * init-event writes `{ comingSoon: true }` on a project's first run, and the
 * public site shows a coming-soon page while it holds (apps/web/src/
 * components/ComingSoon.jsx). Only cmsSetSiteLaunch changes it: the admin's
 * "Open the site" sends `comingSoon: false`, and "Show the coming-soon page
 * again" sends `comingSoon: true`, each after a confirmation. Publishing
 * content never changes it, so a team can publish behind the coming-soon
 * page and open the site when it is ready. A site with no config/launch
 * document is an older site that was never closed, and stays open.
 *
 * config/* is publicly readable, so the document records when the state
 * changed and not who changed it; the admin log names the admin.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { sendError, badRequest, methodNotAllowed } = require('../core/errors.cjs');
const { ConfirmationConflict, requireSeen } = require('../core/confirmation.cjs');
const { draftStamp, logAdminAction } = require('./store.cjs');
const { publisherNotificationSecrets, requestSitePublish, withPublisherNotifier } = require('./publisher.cjs');

/**
 * Whether the site is still on its coming-soon page. A failed read throws,
 * for a caller that must not treat an unknown state as open.
 *
 * @param {object} db
 * @returns {Promise<boolean>}
 */
async function readComingSoon(db) {
  const snap = await db.collection('config').doc('launch').get();
  return snap.exists && snap.data()?.comingSoon === true;
}

/**
 * {@link readComingSoon}, but a failed read answers false, the open-site
 * answer, so a caller that only skips an email never fails on it.
 *
 * @param {{ db: object, log?: Console }} deps
 * @returns {Promise<boolean>}
 */
async function isComingSoon({ db, log = console }) {
  try {
    return await readComingSoon(db);
  } catch (err) {
    log.error('could not read the coming-soon state', err);
    return false;
  }
}

/**
 * POST { comingSoon: boolean } sets the state the admin confirmed. Staff
 * can do both, as they can publish: whoever can open the site can put the
 * coming-soon page back, so a client never needs an operator to undo it.
 *
 * The body names the target state, not a toggle, so a repeated or
 * concurrent press is a no-op: the transaction reads the state, and only a
 * call that changes it writes the flag and a publish-queue row. That row
 * lets the site publisher rebuild the static snapshot, which carries the
 * state for first paint (scripts/lib/emit.cjs).
 */
function createSetSiteLaunchHandler({ db, auth, getConfig, env, fetchImpl, notifyOperator, now = Date.now, log = console }) {
  return async function cmsSetSiteLaunch(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const comingSoon = req.body?.comingSoon;
    if (typeof comingSoon !== 'boolean') return badRequest(res, 'comingSoon must be true or false.');
    const actor = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!actor.ok) return sendError(res, actor.status, actor.code, actor.message);

    const launchRef = db.collection('config').doc('launch');
    const queueRef = db.collection('cmsPublishQueue').doc();
    let changed;
    try {
      changed = await db.runTransaction(async (tx) => {
        const snap = await tx.get(launchRef);
        if ((snap.exists && snap.data()?.comingSoon === true) === comingSoon) return false;
        // The state alone always differs from the one asked for, so the stamp
        // tells whether it was opened and closed again since.
        requireSeen({
          seen: req.body?.expectedUpdatedAt,
          current: draftStamp(snap.data()),
          now: () => `Visitors see ${comingSoon ? 'the full site' : 'the coming-soon page'} now. Go back, then try again.`,
        });
        const at = new Date(now());
        tx.set(launchRef, { comingSoon, [comingSoon ? 'closedAt' : 'openedAt']: at, updatedAt: at }, { merge: true });
        tx.create(queueRef, {
          status: 'done',
          request: {},
          launch: comingSoon ? 'coming-soon' : 'open',
          progress: {},
          plannedChunks: 0,
          requestedBy: actor.email,
          requestedAt: at,
          updatedAt: at,
          finishedAt: at,
        });
        return true;
      });
    } catch (err) {
      if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message);
      throw err;
    }
    if (!changed) return res.status(200).json({ comingSoon, changed: false, queueId: null });

    await logAdminAction({
      db, action: comingSoon ? 'site-coming-soon' : 'site-open', docPath: launchRef.path, actor, now, log,
    });
    // Fail-soft, as after a content publish: a failed rebuild alerts the
    // operator, and the next publish rebuilds the snapshot from the stored
    // state. Visitors read the live document, so a repeated press does not
    // retry the rebuild.
    const publisher = await requestSitePublish({ db, queueId: queueRef.id, env, fetchImpl, notifyOperator, now, log });
    return res.status(200).json({ comingSoon, changed: true, queueId: queueRef.id, publisher });
  };
}

/** Deployable exports. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return withPublisherNotifier({ db, auth: getAuth(), getConfig: () => getEventConfig({ db }), now: Date.now, log: console });
  };
  return {
    cmsSetSiteLaunch: onRequest({ region, secrets: publisherNotificationSecrets() }, async (req, res) => {
      const { applyCors, eventAllowedOrigins } = require('../core/http.cjs');
      if (applyCors(req, res, { allowedOrigins: eventAllowedOrigins(process.env) })) return;
      await createSetSiteLaunchHandler(buildDeps())(req, res);
    }),
  };
}

module.exports = {
  readComingSoon,
  isComingSoon,
  createSetSiteLaunchHandler,
  get handlers() {
    return buildHandlers();
  },
};
