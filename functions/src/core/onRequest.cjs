'use strict';

// Every HTTP function on a site is created here, so every write gets the
// shared idempotency key handling (#1790, shared/idempotency): a repeat of
// a request with the same Idempotency-Key gets the first 2xx answer and the
// action runs once. A request without the key runs as before.

const { onRequest: firebaseOnRequest } = require('firebase-functions/v2/https');
const { withIdempotency } = require('shared/idempotency');
const { verifyAuthToken } = require('./auth.cjs');

function scopeOf(getAuth) {
  return async (req) => {
    // The handler verifies the same token again and reads the cached result.
    const decoded = await verifyAuthToken({ auth: getAuth() }, req);
    return decoded?.uid ? `uid:${decoded.uid}` : 'public';
  };
}

function idempotentHandler(handler, {
  getDb = () => require('./firestore.cjs').getDb(),
  getAuth = () => require('firebase-admin/auth').getAuth(),
  log = console,
} = {}) {
  return withIdempotency({
    getDb,
    scopeOf: scopeOf(getAuth),
    endpoint: () => process.env.FUNCTION_TARGET || '',
    log,
  }, handler);
}

/** firebase-functions onRequest, with the idempotency key handling. */
function onRequest(optsOrHandler, maybeHandler) {
  if (typeof optsOrHandler === 'function') return firebaseOnRequest(idempotentHandler(optsOrHandler));
  return firebaseOnRequest(optsOrHandler, idempotentHandler(maybeHandler));
}

module.exports = { onRequest, idempotentHandler };
