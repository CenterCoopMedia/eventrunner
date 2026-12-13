'use strict';

// releaseEditHold: the page-exit and tab-hidden writes of the one-editor hold
// (apps/web/src/admin/editHold.jsx, #1949). A browser leaving a page cannot
// wait for a Firestore transaction, so the editor sends these with a keepalive
// request, which the browser delivers after the page is gone. Each action
// changes the hold only while it still names the caller's open editor (uid,
// tab and instance), so a late or repeated request does nothing.
//   release  end the editor's hold, or withdraw its ask
//   away     the holder's tab is hidden; others may take over from the notice
//   back     the holder's tab is shown again

const { requireAdmin } = require('../core/auth.cjs');
const { sendError, methodNotAllowed, badRequest, internal } = require('../core/errors.cjs');

const ACTIONS = new Set(['release', 'away', 'back']);
// The editor's hold keys: `collection/recordId`, stored as `collection__recordId`.
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}\/[^/]{1,400}$/;

const validId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 64;
const names = (entry, uid, tab, instance) => Boolean(entry)
  && entry.uid === uid && entry.tab === tab && entry.instance === instance;

function without(data, fields) {
  const next = { ...data };
  for (const field of fields) delete next[field];
  return next;
}

/** Apply one action to the hold document; resolves what changed. */
async function applyHoldAction({ db, key, uid, tab, instance, action }) {
  const ref = db.collection('edit_holds').doc(key.replace('/', '__'));
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const held = snapshot.exists ? snapshot.data() : null;
    if (!held) return 'none';
    const holder = names(held, uid, tab, instance);
    if (action === 'release') {
      if (holder) {
        tx.delete(ref);
        return 'released';
      }
      if (names(held.ask, uid, tab, instance)) {
        tx.set(ref, without(held, ['ask', 'answer']));
        return 'withdrawn';
      }
      return 'none';
    }
    if (!holder) return 'none';
    if (action === 'away') {
      if (held.away === true) return 'none';
      tx.set(ref, { ...held, away: true });
      return 'away';
    }
    if (held.away !== true) return 'none';
    tx.set(ref, without(held, ['away']));
    return 'back';
  });
}

function createReleaseEditHoldHandler({ db, auth, getConfig, log = console }) {
  return async function releaseEditHold(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const actor = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!actor.ok) return sendError(res, actor.status, actor.code, actor.message);
    const { key, tab, instance, action } = req.body ?? {};
    if (typeof key !== 'string' || !KEY_RE.test(key)) return badRequest(res, 'key: must be collection/recordId');
    if (!validId(tab)) return badRequest(res, 'tab: must be a string of 1 to 64 characters');
    if (!validId(instance)) return badRequest(res, 'instance: must be a string of 1 to 64 characters');
    if (!ACTIONS.has(action)) return badRequest(res, 'action: must be release, away or back');
    try {
      const result = await applyHoldAction({ db, key, uid: actor.uid, tab, instance, action });
      res.status(200).json({ ok: true, result });
    } catch (err) {
      log.error('releaseEditHold failed', err);
      return internal(res, 'The edit hold could not be changed.');
    }
  };
}

function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const { withEventCors } = require('../core/http.cjs');
  return {
    releaseEditHold: onRequest({ region }, withEventCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const { getEventConfig } = require('../core/config.cjs');
      const db = getDb();
      await createReleaseEditHoldHandler({
        db,
        auth: getAuth(),
        getConfig: () => getEventConfig({ db }),
      })(req, res);
    })),
  };
}

module.exports = {
  applyHoldAction,
  createReleaseEditHoldHandler,
  get handlers() {
    return buildHandlers();
  },
};
