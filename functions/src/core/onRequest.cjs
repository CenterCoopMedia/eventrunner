'use strict';

// Every HTTP function on a site is created here, so every write gets the
// shared idempotency key handling (#1790, shared/idempotency): a repeat of
// a request with the same Idempotency-Key runs nothing and is told the
// action already ran. A request without the key, and every read, runs as
// before.

const { onRequest: firebaseOnRequest } = require('firebase-functions/v2/https');
const { idempotencyKeyOf, withIdempotency } = require('shared/idempotency');
const { isSiteReadCall } = require('shared/siteReadCalls');
const { internals: { extractBearerToken } } = require('./auth.cjs');
const { applyCors, eventAllowedOrigins } = require('./http.cjs');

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
 * claim's scope. It never authorizes anything and is not cached on the
 * request, so each endpoint still runs its own, possibly stricter, check
 * (requestScreenshots.cjs freshScreenshotAuth).
 */
function scopeOf(getAuth) {
  return async (req) => {
    const token = extractBearerToken(req);
    if (!token) return 'public';
    try {
      // checkRevoked: a revoked token gets no claim under its user's scope.
      const decoded = await getAuth().verifyIdToken(token, true);
      return decoded?.uid ? `uid:${decoded.uid}` : 'unverified';
    } catch (error) {
      return INVALID_TOKEN_CODES.has(error?.code) ? 'unverified' : null;
    }
  };
}

function idempotentHandler(handler, {
  getDb = () => require('./firestore.cjs').getDb(),
  getAuth = () => require('firebase-admin/auth').getAuth(),
  target = () => process.env.FUNCTION_TARGET || '',
  log = console,
  admit = (gated) => gated,
} = {}) {
  const once = withIdempotency({
    getDb,
    scopeOf: scopeOf(getAuth),
    endpoint: target,
    isRead: (req) => isSiteReadCall(target(), req.body),
    log,
  }, handler);
  // `admit` (an App Check gate) runs before the claim, so a request the
  // endpoint refuses at the door writes nothing to Firestore.
  return admit((req, res) => {
    // A replayed or still-running answer returns before the handler sets its
    // CORS headers, and the site calls its functions cross-origin.
    if (req?.method === 'POST' && idempotencyKeyOf(req)) {
      applyCors(req, res, { allowedOrigins: eventAllowedOrigins(process.env) });
    }
    return once(req, res);
  });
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

module.exports = { onRequest, idempotentHandler };
