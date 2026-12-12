// Sign-out revocation for local drafts. The shell loads this small module so
// sign-out never waits on a download; localDraft.js loads with the forms.
import { eventStorageKey } from './eventBrowserState.js';

export const PREFIX = eventStorageKey('eventrunner:admin-draft:');
const SIGN_OUT_PREFIX = eventStorageKey('eventrunner:admin-draft-signout:');
export const LOCAL_DRAFTS_CLEARED = eventStorageKey('admin-drafts-cleared');
export const generations = new Map();

export function accountPrefix(accountId) {
  return `${PREFIX}${encodeURIComponent(accountId)}:`;
}

export function signOutKey(accountId) {
  return `${SIGN_OUT_PREFIX}${encodeURIComponent(accountId)}`;
}

export function clearLocalDrafts(accountId) {
  if (!accountId) return;
  generations.set(accountId, (generations.get(accountId) ?? 0) + 1);
  const value = `${Date.now()}:${Math.random()}`;
  let marked = false;
  function mark() {
    try { localStorage.setItem(signOutKey(accountId), value); marked = true; } catch { /* Still clear copies. */ }
  }
  function removeCopies() {
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(accountPrefix(accountId))) localStorage.removeItem(key);
      }
    } catch { /* Storage being unavailable must not prevent sign-out. */ }
  }
  // Revoke first, including tabs with no copy yet. If quota blocked the small
  // marker, deleting copies frees space; revoke and clear any intervening write.
  mark();
  removeCopies();
  if (!marked) { mark(); removeCopies(); }
  window.dispatchEvent(new Event(LOCAL_DRAFTS_CLEARED));
}
