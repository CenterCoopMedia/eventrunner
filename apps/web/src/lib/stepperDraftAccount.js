// The account side of the stepper drafts (lib/stepperDraft.js): AuthContext
// clears other accounts' drafts on every auth change, so the shell loads this
// small module and the forms load the rest.
import { eventStorageKey } from './eventBrowserState.js';

const PREFIX = eventStorageKey('stepper-draft:');

export const accountPrefix = (uid) => `${PREFIX}${encodeURIComponent(uid)}:`;

/** Removes every draft except the given account's; with no account, all. */
export function clearStepperDrafts(keepUid = null) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(PREFIX) && !(keepUid && key.startsWith(accountPrefix(keepUid)))) sessionStorage.removeItem(key);
    }
  } catch { /* Storage being unavailable must not block sign-in or sign-out. */ }
}
