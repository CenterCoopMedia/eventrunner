'use strict';

/** HTTP helpers both delivery providers share: webhook auth checks and Retry-After. */

const crypto = require('node:crypto');

/**
 * Constant-time string equality: compare SHA-256 digests so length never
 * short-circuits through timingSafeEqual's length precondition.
 * @param {string} a @param {string} b
 */
function safeEqual(a, b) {
  const da = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const db = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(da, db);
}

/** Case-insensitive header lookup. @param {Record<string,string>} headers @param {string} name */
function header(headers, name) {
  if (!headers) return undefined;
  if (name in headers) return headers[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return undefined;
}

/** Retry-After (delay-seconds or HTTP-date) → ms, or undefined. @param {string|null|undefined} value */
function retryAfterMsFrom(value, now = Date.now) {
  const raw = String(value ?? '').trim();
  if (!raw) return undefined;
  // Delay-seconds form. HTTP-dates (IMF-fixdate) never start with a digit,
  // so a leading integer is unambiguous.
  if (/^-?\d+$/.test(raw)) {
    const seconds = Number.parseInt(raw, 10);
    return seconds >= 0 ? seconds * 1000 : undefined;
  }
  // HTTP-date form (RFC 9110): a past date clamps to 0, unparseable is no hint.
  const at = Date.parse(raw);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - now());
}

module.exports = { safeEqual, header, retryAfterMsFrom };
