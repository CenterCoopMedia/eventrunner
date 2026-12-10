'use strict';

/**
 * One answer per user intent (#1790). A browser sends `Idempotency-Key` on
 * a write; the key is minted once for the intent and kept until the server
 * confirms it (shared/requestIntent). The server claims the key in a
 * transaction before the action runs and stores the action's 2xx answer.
 * A repeat, a second click, an automatic retry or a reload with the same
 * key gets that stored answer and the action does not run again. A repeat
 * that arrives while the first is still running gets 409
 * `request-in-progress`, which the client retries with the same key.
 *
 * A refusal or failure releases the claim, so a retry runs the action again.
 * The record id hashes the caller's scope, the endpoint, the key and the
 * body, so one key can never replay another user's answer or the answer to
 * a different body.
 */

const crypto = require('node:crypto');

const IDEMPOTENCY_HEADER = 'idempotency-key';
const COLLECTION = 'request_replays';
const KEY = /^[A-Za-z0-9_-]{16,128}$/;

const IN_PROGRESS = Object.freeze({
  code: 'request-in-progress',
  message: 'This request is still running. Wait a moment before you check the result.',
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
    if (record.state === 'done') return { state: 'replay', status: record.status, body: JSON.parse(record.response) };
    return { state: 'running' };
  });
}

/**
 * Wrap an express-style handler. A POST without the header runs as before.
 * `scopeOf(req)` names whose answer this is (a uid, or `public`).
 *
 * The handler's `res.json` stores a 2xx answer before it is sent, so a
 * reply the browser never received is still replayable. Any other answer,
 * or a thrown error, releases the claim.
 */
function withIdempotency({ getDb, scopeOf, endpoint = () => '', log = console, now = Date.now }, handler) {
  return async (req, res) => {
    const key = req?.method === 'POST' ? idempotencyKeyOf(req) : null;
    if (key === null) return handler(req, res);
    if (key === false) {
      res.status(400).json({ error: { code: 'bad-request', message: 'The request is not valid.' } });
      return undefined;
    }
    const db = getDb();
    const scope = String(await scopeOf(req));
    const name = String(endpoint(req) || '');
    const id = replayId({ scope, endpoint: name, key, body: req.body });
    const claim = await claimReplay({ db, id, scope, endpoint: name, now });
    if (claim.state === 'replay') {
      res.set('Idempotent-Replayed', 'true');
      res.status(claim.status).json(claim.body);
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
        ? ref.update({ state: 'done', status, response: JSON.stringify(body ?? null) })
        : Promise.reject(null);
      settled = store.then(
        () => send(body),
        (error) => {
          if (error) log.error('idempotency store failed', error);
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
