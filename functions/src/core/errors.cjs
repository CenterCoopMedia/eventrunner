'use strict';

/**
 * Uniform HTTP error responses for onRequest handlers.
 *
 * Every error body has the same shape: `{ error: { code, message } }`.
 * `message` must be safe for the caller's eyes — no stack traces, no
 * provider payloads, no internal identifiers.
 * The server owns the complete failure fact and next action. Clients keep
 * that message intact, including partial-success and delivery instructions.
 */

function sendError(res, status, code, message, details = {}) {
  res.status(status).json({ error: { ...details, code, message } });
}

function badRequest(res, message) {
  sendError(res, 400, 'bad-request', message);
}

function unauthorized(res, message = 'Authentication required.') {
  sendError(res, 401, 'unauthorized', message);
}

function forbidden(res, message = 'Not allowed.') {
  sendError(res, 403, 'forbidden', message);
}

function notFound(res, message = 'Not found.') {
  sendError(res, 404, 'not-found', message);
}

function methodNotAllowed(res, allowed) {
  res.set('Allow', allowed.join(', '));
  sendError(res, 405, 'method-not-allowed', `Use ${allowed.join(' or ')}.`);
}

function internal(res, message = 'The request could not be completed. Keep this page open and contact support for help.') {
  sendError(res, 500, 'internal', message);
}

module.exports = {
  sendError,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  methodNotAllowed,
  internal,
};
