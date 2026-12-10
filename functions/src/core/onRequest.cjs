'use strict';

// Every HTTP function on a site is created here, so every write gets the
// shared idempotency key handling (#1790, shared/idempotency): a repeat of
// a request with the same Idempotency-Key gets the first 2xx answer and the
// action runs once. A request without the key, and every read, runs as
// before.

const { onRequest: firebaseOnRequest } = require('firebase-functions/v2/https');
const { idempotencyKeyOf, withIdempotency } = require('shared/idempotency');
const { isSiteReadCall } = require('shared/siteReadCalls');
const { internals: { extractBearerToken } } = require('./auth.cjs');
const { applyCors, eventAllowedOrigins } = require('./http.cjs');

/**
 * Whose answer a request's is: the uid of a valid token, `public` with no
 * token, or null when a token was sent but could not be verified. A null
 * scope runs the request with no replay, so an answer the endpoint's own
 * check allows is never stored where a request without that token could
 * reach it. This only names the replay scope. It never authorizes anything
 * and is not cached on the request, so each endpoint still runs its own,
 * possibly stricter, check (requestScreenshots.cjs freshScreenshotAuth).
 */
function scopeOf(getAuth) {
  return async (req) => {
    const token = extractBearerToken(req);
    if (!token) return 'public';
    try {
      // checkRevoked: a revoked token must not reach answers stored for it.
      const decoded = await getAuth().verifyIdToken(token, true);
      return decoded?.uid ? `uid:${decoded.uid}` : null;
    } catch {
      return null;
    }
  };
}

// Site endpoints whose write answers carry private data (billing contacts,
// attendee names and addresses). A repeat of one of their writes runs once
// and is told it already ran; its answer is never stored for replay, since a
// replay comes before the endpoint's own, current authorization check.
const PRIVATE_ANSWER_ENDPOINTS = new Set(['invoiceAdmin', 'ticketingCommerceAdmin', 'ticketingCheckIn', 'ticketingImportCsv']);

function idempotentHandler(handler, {
  getDb = () => require('./firestore.cjs').getDb(),
  getAuth = () => require('firebase-admin/auth').getAuth(),
  target = () => process.env.FUNCTION_TARGET || '',
  log = console,
} = {}) {
  const once = withIdempotency({
    getDb,
    scopeOf: scopeOf(getAuth),
    endpoint: target,
    isRead: (req) => isSiteReadCall(target(), req.body),
    keepsAnswer: () => !PRIVATE_ANSWER_ENDPOINTS.has(target()),
    log,
  }, handler);
  return (req, res) => {
    // A replayed or still-running answer returns before the handler sets its
    // CORS headers, and the site calls its functions cross-origin.
    if (req?.method === 'POST' && idempotencyKeyOf(req)) {
      applyCors(req, res, { allowedOrigins: eventAllowedOrigins(process.env) });
    }
    return once(req, res);
  };
}

/** firebase-functions onRequest, with the idempotency key handling. */
function onRequest(optsOrHandler, maybeHandler) {
  if (typeof optsOrHandler === 'function') return firebaseOnRequest(idempotentHandler(optsOrHandler));
  return firebaseOnRequest(optsOrHandler, idempotentHandler(maybeHandler));
}

module.exports = { onRequest, idempotentHandler };
