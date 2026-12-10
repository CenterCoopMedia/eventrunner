'use strict';

/**
 * One answer per user intent (#1790). A browser sends `Idempotency-Key` on
 * a write; the key is minted once for the intent and shared by its
 * automatic retries (shared/requestIntent). The server claims the key in a
 * transaction before the action runs and marks it done after a 2xx answer.
 * A repeat with the same key gets 409 `already-done` and the action does not
 * run again; a repeat that arrives while the first is still running gets 409
 * `request-in-progress`, which the client retries with the same key.
 *
 * No answer body is ever stored. A stored answer would be handed back before
 * the endpoint's own, current authorization check, so a user whose access
 * ended could still read it. The client treats already-done as success and
 * reloads what it shows.
 *
 * A refusal or a thrown error releases the claim, so a retry runs the
 * action again. A 2xx answer whose done mark could not be stored keeps the
 * claim running: the action committed, so a repeat is told it is still
 * running rather than run a second time. The record id hashes the caller's
 * scope, the endpoint, the key and the body, so one key never stands for
 * another user's request or a different body.
 *
 * A read is never replayed (`isRead`, from the read lists in
 * shared/siteReadCalls and shared/requestIntent): every read passes the
 * endpoint's own authorization check as it is now.
 */

const crypto = require('node:crypto');

const IDEMPOTENCY_HEADER = 'idempotency-key';
const COLLECTION = 'request_replays';
const KEY = /^[A-Za-z0-9_-]{16,128}$/;

const IN_PROGRESS = Object.freeze({
  code: 'request-in-progress',
  message: 'This request is still running. Wait a moment before you check the result.',
});

const AUTH_UNAVAILABLE = Object.freeze({
  code: 'auth-unavailable',
  message: 'Sign-in could not be checked. Try again.',
});

const ALREADY_DONE = Object.freeze({
  code: 'already-done',
  message: 'This request already ran.',
});

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/**
 * The key a request carries: null when it carries none, false when the
 * value is not a key.
 */
function idempotencyKeyOf(req) {
  const raw = typeof req?.get === 'function' ? req.get(IDEMPOTENCY_HEADER) : req?.headers?.[IDEMPOTENCY_HEADER];
  if (raw === undefined || raw === null || raw === '') return null;
  return typeof raw === 'string' && KEY.test(raw) ? raw : false;
}

function replayId({ scope, endpoint, key, body }) {
  return sha256(JSON.stringify([scope, endpoint, key, sha256(JSON.stringify(body ?? null))]));
}

/**
 * Claim a key. Resolves to `{ state: 'claimed' }` for the first request,
 * `{ state: 'done' }` once the first one finished, or
 * `{ state: 'running' }` while it is still running.
 */
async function claimReplay({ db, id, scope, endpoint, now = Date.now }) {
  const ref = db.collection(COLLECTION).doc(id);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.create(ref, { state: 'running', scope, endpoint, createdAt: new Date(now()) });
      return { state: 'claimed' };
    }
    const record = snap.data();
    if (record.state === 'done') return { state: 'done' };
    return { state: 'running' };
  });
}

/**
 * Wrap an express-style handler. A POST without the header runs as before.
 * `scopeOf(req)` names whose request this is (a uid, `public`, or another
 * fixed name). A null scope means it cannot be told now, so the request is
 * refused with 503 auth-unavailable before anything runs: a write that ran
 * unclaimed would run again on the client's retry with the same key.
 *
 * The handler's `res.json` marks the key done before a 2xx answer is sent,
 * so a repeat of a reply the browser never received is told it already ran.
 * Any other answer, or a thrown error, releases the claim.
 */
function withIdempotency({
  getDb, scopeOf, endpoint = () => '', isRead = () => false, log = console, now = Date.now,
}, handler) {
  return async (req, res) => {
    const key = req?.method === 'POST' ? idempotencyKeyOf(req) : null;
    if (key === null || isRead(req)) return handler(req, res);
    if (key === false) {
      res.status(400).json({ error: { code: 'bad-request', message: 'The request is not valid.' } });
      return undefined;
    }
    const db = getDb();
    const scoped = await scopeOf(req);
    if (scoped === null || scoped === undefined) {
      res.status(503).json({ error: { ...AUTH_UNAVAILABLE } });
      return undefined;
    }
    const scope = String(scoped);
    const name = String(endpoint(req) || '');
    const id = replayId({ scope, endpoint: name, key, body: req.body });
    const claim = await claimReplay({ db, id, scope, endpoint: name, now });
    if (claim.state === 'done') {
      res.status(409).json({ error: { ...ALREADY_DONE } });
      return undefined;
    }
    if (claim.state === 'running') {
      res.set('Retry-After', '1');
      res.status(409).json({ error: { ...IN_PROGRESS } });
      return undefined;
    }

    const ref = db.collection(COLLECTION).doc(id);
    const send = res.json.bind(res);
    let settled = null;
    const release = () => ref.delete().catch((error) => log.error('idempotency release failed', error));
    res.json = (body) => {
      res.json = send;
      const status = res.statusCode || 200;
      const store = status >= 200 && status < 300
        ? ref.update({ state: 'done', status })
        : Promise.reject(null);
      settled = store.then(
        () => send(body),
        (error) => {
          // The action committed: keep the claim, so a repeat cannot run it again.
          if (error) {
            log.error('idempotency store failed', error);
            return send(body);
          }
          return release().then(() => send(body));
        },
      );
      return res;
    };
    try {
      await handler(req, res);
    } catch (error) {
      if (settled) await settled;
      else await release();
      throw error;
    } finally {
      res.json = send;
    }
    // A handler that answered without res.json (send, end, redirect) is not
    // marked done, so its key is released.
    if (settled) await settled;
    else await release();
    return undefined;
  };
}

module.exports = {
  COLLECTION,
  IDEMPOTENCY_HEADER,
  IN_PROGRESS,
  claimReplay,
  idempotencyKeyOf,
  replayId,
  withIdempotency,
};
