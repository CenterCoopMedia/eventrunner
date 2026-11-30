'use strict';

const { languageFromSearch } = require('shared/languageUrls');

/** Use the same query parsing as the reader, including repeated parameters. */
function requestedContentLanguage(req) {
  const url = req.originalUrl ?? req.url;
  if (typeof url !== 'string') return req.query?.lang;
  const queryStart = url.indexOf('?');
  return queryStart < 0 ? null : languageFromSearch(url.slice(queryStart + 1));
}

/**
 * CORS handling for onRequest handlers (spec §1.3 core/).
 *
 * Exact origins only, no wildcard support on purpose.
 */

/** @param {string|undefined} raw @returns {string[]} */
function parseAllowedOrigins(raw) {
  if (typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** @param {string|undefined} raw @returns {string|null} */
function originOf(raw) {
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/**
 * The origins this event's functions answer. Firebase Hosting serves the
 * event on both of its site's default addresses and on EVENT_PUBLIC_URL, so
 * those come from the deploy values and cannot be left out of a hand-kept
 * list (#1462). EVENT_ALLOWED_ORIGINS (Tier A, spec §2.1) adds any other
 * address the event is served on, such as an earlier `*.eventrunner.org`
 * address after a move to a custom domain.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {string[]}
 */
function eventAllowedOrigins(env = process.env) {
  const site = env.EVENT_HOSTING_SITE || env.EVENT_FIREBASE_PROJECT_ID;
  const origins = site ? [`https://${site}.web.app`, `https://${site}.firebaseapp.com`] : [];
  const publicOrigin = originOf(env.EVENT_PUBLIC_URL);
  if (publicOrigin) origins.push(publicOrigin);
  return [...new Set([...origins, ...parseAllowedOrigins(env.EVENT_ALLOWED_ORIGINS)])];
}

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
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Firebase-AppCheck');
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

module.exports = { applyCors, eventAllowedOrigins, requestedContentLanguage };
