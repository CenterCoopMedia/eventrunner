// The code step of the emailed-code sign-in (components/SignInPanel.jsx), kept
// in the tab's session storage so a reload, or a phone that discards the tab
// while the reader is in the mail app, does not lose it. It holds the
// challenge, the address and the expiry time, never the code.
//
// A step belongs to the page it was asked for on and to the account that was
// signed in then, or to nobody. AuthContext clears the steps of everyone else
// on each auth change, so a person who signed in another way does not get the
// step back, and nothing outlives a sign-out.
import { eventStorageKey } from './eventBrowserState.js';

const PREFIX = eventStorageKey('sign-in-step:');
const ownerPrefix = (uid) => `${PREFIX}${encodeURIComponent(uid ?? '')}:`;

export const signInStepKey = (uid, page, entry) => `${ownerPrefix(uid)}${entry}:${page}`;

/** The step kept under this key after a reload or a discarded tab. */
export function readSignInStep(key) {
  const reloaded = globalThis.performance?.getEntriesByType?.('navigation')?.[0]?.type === 'reload';
  if (!reloaded && !globalThis.document?.wasDiscarded) return null;
  return readUnexpiredStep(key);
}

/** The step kept under this key, or null. An expired one is removed. */
function readUnexpiredStep(key) {
  try {
    const step = JSON.parse(sessionStorage.getItem(key));
    if (step?.expiresAt > Date.now()) return step;
    sessionStorage.removeItem(key);
  } catch { /* Storage may be blocked; sign-in starts at the email step. */ }
  return null;
}

export function saveSignInStep(key, { challengeId, email, expiresAt }) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ challengeId, email, expiresAt }));
  } catch { /* The step still works while the page stays open. */ }
}

export function dropSignInStep(key) {
  try { sessionStorage.removeItem(key); } catch { /* Nothing was kept. */ }
}

/** Removes every step except the live ones of `uid` (null for a signed-out reader); with no argument, all. */
export function clearSignInSteps(uid) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(PREFIX)) continue;
      if (uid === undefined || !key.startsWith(ownerPrefix(uid)) || !readUnexpiredStep(key)) sessionStorage.removeItem(key);
    }
  } catch { /* Storage being unavailable must not block sign-in or sign-out. */ }
}
