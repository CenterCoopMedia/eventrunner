'use strict';

const { parseEventPublicBase } = require('./publicBase.cjs');

/** @param {string|undefined} raw @returns {string[]} */
function parseOriginList(raw) {
  if (typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * The browser origins an event is served on, for CORS. Firebase Hosting
 * serves the event on both of its site's default addresses and on
 * EVENT_PUBLIC_URL, so those come from the deploy values and cannot be left
 * out of a hand-kept list (#1462). EVENT_ALLOWED_ORIGINS adds any other
 * address the event is served on, such as an earlier `*.eventrunner.org`
 * address after a move to a custom domain. The event functions
 * (functions/src/core/http.cjs) and the Storage CORS deploy step both use
 * this list.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {string[]}
 */
function eventAllowedOrigins(env = process.env) {
  const site = (env.EVENT_HOSTING_SITE || env.EVENT_FIREBASE_PROJECT_ID || '').trim();
  const origins = site ? [`https://${site}.web.app`, `https://${site}.firebaseapp.com`] : [];
  try {
    const { origin } = parseEventPublicBase(env.EVENT_PUBLIC_URL?.trim());
    if (origin) origins.push(origin);
  } catch {
    // Deploy validation refuses an invalid EVENT_PUBLIC_URL; nothing to add.
  }
  return [...new Set([...origins, ...parseOriginList(env.EVENT_ALLOWED_ORIGINS)])];
}

module.exports = { eventAllowedOrigins };
