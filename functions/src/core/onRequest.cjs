'use strict';

// Every HTTP function on a site is created here, so every write gets the
// shared idempotency key handling (#1790, shared/idempotency): a repeat of
// a request with the same Idempotency-Key runs nothing and is told the
// action already ran. A request without the key, and every read, runs as
// before.

const { onRequest: firebaseOnRequest } = require('firebase-functions/v2/https');
const { idempotencyKeyOf, withIdempotency } = require('shared/idempotency');
const { PRIVATE_ADDRESS_FUNCTIONS } = require('shared/privateAddresses');
const { isSiteReadCall } = require('shared/siteReadCalls');
const { checkIdToken, internals: { extractBearerToken } } = require('./auth.cjs');
const { applyCors, eventAllowedOrigins } = require('./http.cjs');
const { internal, notFound } = require('./errors.cjs');

const groupedTargets = new WeakMap();

// Firebase Auth's answers that a token is not valid, as opposed to a failure
// to check it.
const INVALID_TOKEN_CODES = new Set([
  'auth/argument-error', 'auth/id-token-expired', 'auth/id-token-revoked',
  'auth/invalid-id-token', 'auth/user-disabled', 'auth/user-not-found',
]);

/**
 * Whose request this is: the uid of a valid token, `public` with no token,
 * `unverified` for a token Firebase Auth says is not valid (the endpoint's
 * own check refuses it), or null when the token could not be checked now,
 * which the wrapper refuses with 503 auth-unavailable. This only names the
 * claim's scope and never authorizes anything. The endpoint still runs its
 * own, possibly stricter, check; one with the same Auth instance reuses this
 * remote lookup instead of asking again (auth.cjs checkIdToken).
 */
function scopeOf(getAuth) {
  return async (req) => {
    const token = extractBearerToken(req);
    if (!token) return 'public';
    try {
      // checkRevoked: a revoked token gets no claim under its user's scope.
      const decoded = await checkIdToken(getAuth(), req, token);
      return decoded?.uid ? `uid:${decoded.uid}` : 'unverified';
    } catch (error) {
      return INVALID_TOKEN_CODES.has(error?.code) ? 'unverified' : null;
    }
  };
}

// A warm-up request (POST ?warmup=1, a browser beacon). Each function runs as its own Cloud Run
// service whose idle instances stop, so the first write to one waits about
// 3 s for a cold start. An admin screen warms its write endpoints when it
// opens, so the first click does not wait (#1749). The answer comes only
// after the Firestore client has loaded and its connection and Firebase
// Auth's are open, because Cloud Run slows the CPU once an answer is sent.
// It reads no request data and writes nothing; an instance warms once.
function isWarmup(req) {
  return req?.method === 'POST' && req.query?.warmup === '1';
}

async function warmup({ getDb, getAuth }) {
  const db = getDb();
  await Promise.allSettled([
    db.collection('config').doc('bootstrap').get(),
    // The token check's revocation lookup goes to the same Auth API.
    getAuth().getUser('warmup'),
  ]);
}

/**
 * Name the endpoint when the Cloud Run log omits it. Keep the address out of
 * this line because some endpoints accept private codes in their URLs.
 */
function logOutcome(name, res, log) {
  const startedAt = Date.now();
  res.once('close', () => {
    log.info(JSON.stringify({
      severity: 'INFO', message: 'request', function: name, status: res.statusCode, durationMs: Date.now() - startedAt,
      // The caller left before the whole answer was sent.
      ...(res.writableFinished ? {} : { aborted: true }),
    }));
  });
}

function idempotentHandler(handler, {
  getDb = () => require('./firestore.cjs').getDb(),
  getAuth = () => require('firebase-admin/auth').getAuth(),
  target = () => process.env.FUNCTION_TARGET || '',
  log = console,
  admit = (gated) => gated,
} = {}) {
  const endpoint = (req) => groupedTargets.get(req) ?? target();
  const once = withIdempotency({
    getDb,
    scopeOf: scopeOf(getAuth),
    endpoint,
    isRead: (req) => isSiteReadCall(endpoint(req), req.body),
    log,
  }, handler);
  // `admit` (an App Check gate) runs before the claim, so a request the
  // endpoint refuses at the door writes nothing to Firestore.
  const admitted = admit((req, res) => {
    // A replayed or still-running answer returns before the handler sets its
    // CORS headers, and the site calls its functions cross-origin.
    if (req?.method === 'POST' && idempotencyKeyOf(req)) {
      applyCors(req, res, { allowedOrigins: eventAllowedOrigins(process.env) });
    }
    return once(req, res);
  });
  let warmed = null;
  return async (req, res) => {
    const name = endpoint(req);
    if (PRIVATE_ADDRESS_FUNCTIONS.includes(name)) logOutcome(name, res, log);
    if (!isWarmup(req)) return admitted(req, res);
    warmed ||= warmup({ getDb, getAuth }).catch(() => {});
    await warmed;
    res.status(204).end();
  };
}

/**
 * firebase-functions onRequest, with the idempotency key handling. Pass an
 * endpoint's admission gate as `{ admit }`, never around the handler: a
 * gate inside the handler runs only after the claim is written.
 */
function onRequest(optsOrHandler, maybeHandler, { admit } = {}) {
  if (typeof optsOrHandler === 'function') return firebaseOnRequest(idempotentHandler(optsOrHandler, { admit }));
  return firebaseOnRequest(optsOrHandler, idempotentHandler(maybeHandler, { admit }));
}

function recordLoadFailure(name) {
  const { getDb } = require('./firestore.cjs');
  const { logError } = require('../telemetry/systemErrors.cjs');
  return logError({ db: getDb(), kind: 'function-load', message: `Could not load ${name}.`, context: name });
}

function onRequestGroup(resolve, { log = console, recordFailure = recordLoadFailure } = {}) {
  const failures = new Map();
  return firebaseOnRequest(async (req, res) => {
    const route = resolve(req.path);
    if (!route) return notFound(res, 'Endpoint not found.');
    const { name, load } = route;
    groupedTargets.set(req, name);
    logOutcome(name, res, log);
    let handler;
    try {
      handler = load();
      if (typeof handler !== 'function') throw new TypeError('Missing HTTP handler');
    } catch {
      if (!failures.has(name)) {
        log.error(JSON.stringify({ severity: 'ERROR', message: 'Could not load HTTP handler.', function: name }));
        failures.set(name, Promise.resolve().then(() => recordFailure(name)).catch(() => {
          log.error(JSON.stringify({ severity: 'ERROR', message: 'Could not record HTTP handler failure.', function: name }));
        }));
      }
      await failures.get(name);
      return internal(res);
    }
    return handler(req, res);
  });
}

module.exports = { onRequest, onRequestGroup, idempotentHandler };
