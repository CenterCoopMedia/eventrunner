/* global __WHATS_NEW_ID__ */
// Which set of What's new entries this account last opened in this browser
// (issue #2218). One key per account, kept as the tour's mark is
// (tourState.js). The value is a build-time id for the set (whatsNewId.js),
// so the shell reads it on every admin load without loading the entries.
//
// Where browser storage is missing or refuses a call, the mark stays hidden:
// a mark that never clears is worse than none.
import { eventStorageKey } from '../lib/eventBrowserState.js';

/** @param {string} uid */
export const whatsNewStorageKey = (uid) => eventStorageKey(`eventrunner.whatsNew.v1:${uid}`);

let refused = false;

/**
 * @param {string|undefined} uid
 * @returns {boolean} true while this account has entries it has not opened
 */
export function hasUnreadWhatsNew(uid) {
  if (!uid || refused) return false;
  try {
    return localStorage.getItem(whatsNewStorageKey(uid)) !== __WHATS_NEW_ID__;
  } catch {
    return false;
  }
}

/** @param {string|undefined} uid */
export function markWhatsNewSeen(uid) {
  if (!uid) return;
  try {
    localStorage.setItem(whatsNewStorageKey(uid), __WHATS_NEW_ID__);
  } catch {
    refused = true;
  }
}
