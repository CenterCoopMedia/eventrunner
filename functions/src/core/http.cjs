'use strict';

const { languageFromSearch } = require('shared/languageUrls');
const { eventAllowedOrigins } = require('shared/config/origins');

/** Use the same query parsing as the reader, including repeated parameters. */
function requestedContentLanguage(req) {
  const url = req.originalUrl ?? req.url;
  if (typeof url !== 'string') return req.query?.lang;
  const queryStart = url.indexOf('?');
  return queryStart < 0 ? null : languageFromSearch(url.slice(queryStart + 1));
}

/**
 * CORS handling for onRequest handlers.
 *
 * Exact origins only, no wildcard support on purpose. Handlers pass
 * eventAllowedOrigins(process.env) (shared/config/origins): the event's own Hosting
 * addresses, its public address and EVENT_ALLOWED_ORIGINS.
 */

/**
 * Apply CORS headers and answer preflights.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{ allowedOrigins: string[], methods?: string[] }} opts
 * @returns {boolean} true when the request was fully handled (a preflight)
 *   and the handler must return without doing work. Non-preflight requests
 *   always proceed: this helper is header-only CORS — the browser enforces
 *   the missing allow-origin header, and endpoint auth is a separate check,
 *   never this one.
 */
function applyCors(req, res, { allowedOrigins, methods = ['POST'] }) {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && allowedOrigins.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', methods.join(', '));
    // X-Firebase-AppCheck is not a CORS-safelisted request header, so the
    // attestation the web client attaches (issue #45) turns both OTP POSTs
    // into preflighted requests. Omitting it here would make the browser
    // fail the preflight and block sign-in entirely the moment a
    // deployment configures an App Check site key.
    // Idempotency-Key: every write from the site carries one (#1790,
    // core/onRequest.cjs), and it is not safelisted either.
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Firebase-AppCheck, Idempotency-Key');
    res.set('Access-Control-Max-Age', '3600');
    // Retry-After is not CORS-safelisted; without this the browser client
    // cannot read the 429 hint.
    res.set('Access-Control-Expose-Headers', 'Retry-After');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return true;
  }
  return false;
}

/**
 * Wrap an HTTPS handler so it answers CORS for the event's allowed origins.
 * An OPTIONS preflight ends at applyCors; every other request runs the
 * handler. `methods` defaults to applyCors's own default.
 */
function withEventCors(handler, methods) {
  return async (req, res) => {
    if (applyCors(req, res, { allowedOrigins: eventAllowedOrigins(process.env), methods })) return;
    await handler(req, res);
  };
}

module.exports = { applyCors, eventAllowedOrigins, requestedContentLanguage, withEventCors };
