'use strict';

/**
 * Checks a GitHub Actions OIDC token, so a Console function can accept a
 * call from one named workflow on `main` in this repository without a
 * shared secret (report-outcome.yml and email-reconcile.yml call the
 * Console; email-reconcile.yml also calls each client site).
 */

const crypto = require('node:crypto');

const ISSUER = 'https://token.actions.githubusercontent.com';
const JWKS_URL = `${ISSUER}/.well-known/jwks`;
const SKEW_SECONDS = 60;
const TIMEOUT_MS = 10000;
// GitHub's key endpoint answered one call with a 503 (ncsummit, Dec. 22,
// 2026). Keys are kept this long and a 5xx or network error is read again once.
const KEYS_TTL_MS = 5 * 60_000;
const RETRY_DELAY_MS = 500;

class ActionsTokenError extends Error {}

function decodePart(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

// One cache per fetch function: a function instance shares globalThis.fetch's,
// and a test's own fetch starts empty.
const keyCache = new WeakMap();

async function fetchKeys(fetch) {
  for (let attempt = 1; ; attempt += 1) {
    let response;
    try {
      response = await fetch(JWKS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      if (attempt === 1) {
        await new Promise((resolve) => { setTimeout(resolve, RETRY_DELAY_MS); });
        continue;
      }
      throw new Error(`GitHub signing keys unavailable (${err.message})`);
    }
    if (response.status >= 500 && attempt === 1) {
      await new Promise((resolve) => { setTimeout(resolve, RETRY_DELAY_MS); });
      continue;
    }
    if (!response.ok) throw new Error(`GitHub signing keys unavailable (HTTP ${response.status})`);
    try {
      const { keys } = await response.json();
      return Array.isArray(keys) ? keys : [];
    } catch (err) {
      throw new Error(`GitHub signing keys unavailable (${err.message})`);
    }
  }
}

/** GitHub's keys, from the cache unless `fresh`; `cached` says which. */
async function readKeys({ fetch, now, fresh }) {
  const entry = keyCache.get(fetch);
  if (!fresh && entry && now() - entry.at < KEYS_TTL_MS) return { keys: entry.keys, cached: true };
  const keys = await fetchKeys(fetch);
  keyCache.set(fetch, { keys, at: now() });
  return { keys, cached: false };
}

/**
 * The claims of a GitHub Actions OIDC token for `audience` from `workflow`
 * on main in `repository`, run by one of `events`; throws ActionsTokenError
 * otherwise. Throws a plain Error when GitHub's signing keys cannot be read.
 */
async function verifyActionsToken({ token, repository, fetch, now, audience, workflow, events }) {
  const parts = typeof token === 'string' ? token.split('.') : [];
  if (parts.length !== 3) throw new ActionsTokenError('not a token');
  let header;
  let claims;
  try {
    header = decodePart(parts[0]);
    claims = decodePart(parts[1]);
  } catch {
    throw new ActionsTokenError('unreadable token');
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new ActionsTokenError('wrong algorithm');
  const find = (keys) => keys.find((key) => key.kid === header.kid && key.kty === 'RSA');
  const read = await readKeys({ fetch, now, fresh: false });
  let jwk = find(read.keys);
  // GitHub can rotate in a new key before the cache expires.
  if (!jwk && read.cached) jwk = find((await readKeys({ fetch, now, fresh: true })).keys);
  if (!jwk) throw new ActionsTokenError('unknown signing key');
  const signed = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`),
    crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
  if (!signed) throw new ActionsTokenError('bad signature');
  const seconds = Math.floor(now() / 1000);
  const expected = {
    iss: ISSUER,
    aud: audience,
    repository,
    ref: 'refs/heads/main',
    workflow_ref: `${repository}/${workflow}@refs/heads/main`,
  };
  for (const [name, value] of Object.entries(expected)) {
    if (claims[name] !== value) throw new ActionsTokenError(`wrong ${name}`);
  }
  if (!events.includes(claims.event_name)) throw new ActionsTokenError('wrong event_name');
  if (!(claims.exp > seconds - SKEW_SECONDS) || !(claims.nbf <= seconds + SKEW_SECONDS)) {
    throw new ActionsTokenError('token out of date');
  }
  return claims;
}

module.exports = { ActionsTokenError, verifyActionsToken };
