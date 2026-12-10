'use strict';

/**
 * One answer per user intent (#1790). A browser sends `Idempotency-Key` on
 * a write; the key is minted once for the intent and shared by its
 * automatic retries (shared/requestIntent). The server claims the key in a
 * transaction before the action runs and stores the action's 2xx answer.
 * A repeat with the same key gets that stored answer and the action does
 * not run again. A repeat
 * that arrives while the first is still running gets 409
 * `request-in-progress`, which the client retries with the same key.
 *
 * A refusal or a thrown error releases the claim, so a retry runs the
 * action again. A 2xx answer whose record could not be stored keeps the
 * claim running: the action committed, so a repeat is told it is still
 * running rather than run a second time. The record id hashes the caller's
 * scope, the endpoint, the key and the body, so one key can never replay
 * another user's answer or the answer to a different body.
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

const ALREADY_DONE = Object.freeze({
  code: 'already-done',
  message: 'This request already ran. Reload the page to see its result.',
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
 * `{ state: 'replay', status, body }` once the first one finished, or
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
    if (record.state === 'done' && record.response === null) return { state: 'done' };
    if (record.state === 'done') return { state: 'replay', status: record.status, body: JSON.parse(record.response) };
    return { state: 'running' };
  });
}

/**
 * Wrap an express-style handler. A POST without the header runs as before.
 * `scopeOf(req)` names whose answer this is (a uid, or `public`). A null
 * scope means it cannot be told, and the request runs with no replay.
 * `keepsAnswer(req)` false marks an answer that holds private data: the
 * action still runs once, but its answer is not stored, and a repeat is told
 * it already ran (409 already-done). A stored answer is replayed before the
 * endpoint's own authorization, so private data is never stored to replay.
 *
 * The handler's `res.json` stores a 2xx answer before it is sent, so a
 * reply the browser never received is still replayable. Any other answer,
 * or a thrown error, releases the claim.
 */
function withIdempotency({
  getDb, scopeOf, endpoint = () => '', isRead = () => false, keepsAnswer = () => true, log = console, now = Date.now,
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
    if (scoped === null || scoped === undefined) return handler(req, res);
    const scope = String(scoped);
    const name = String(endpoint(req) || '');
    const id = replayId({ scope, endpoint: name, key, body: req.body });
    const claim = await claimReplay({ db, id, scope, endpoint: name, now });
    if (claim.state === 'replay') {
      res.set('Idempotent-Replayed', 'true');
      res.status(claim.status).json(claim.body);
      return undefined;
    }
    if (claim.state === 'done') {
      // The action ran and its answer holds private data, so it was not kept.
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
        ? ref.update({ state: 'done', status, response: keepsAnswer(req) ? JSON.stringify(body ?? null) : null })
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
    // A handler that answered without res.json (send, end, redirect) has no
    // answer to replay.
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
