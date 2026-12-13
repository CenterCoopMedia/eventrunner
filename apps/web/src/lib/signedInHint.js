import { eventStorageKey } from './eventBrowserState.js';

// Whether this browser last left a session signed in. A hint only: it
// decides how soon the SDK loads and whether a control waits for auth
// (components/AuthGate.jsx), never what a reader may see.
const SIGNED_IN_HINT = eventStorageKey('eventrunner:signed-in');

export function rememberSignedIn(signedIn) {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN_HINT, '1');
    else localStorage.removeItem(SIGNED_IN_HINT);
  } catch { /* A hint never controls authorization. */ }
}

export function signedInHinted() {
  try { return localStorage.getItem(SIGNED_IN_HINT) === '1'; } catch { return false; }
}

// Whether this browser's last settled account had more than one view, so the
// header holds the account menu's place while a return restores (Layout.jsx).
const ACCOUNT_MENU_HINT = eventStorageKey('eventrunner:account-menu');

export function rememberAccountMenu(shown) {
  try {
    if (shown) localStorage.setItem(ACCOUNT_MENU_HINT, '1');
    else localStorage.removeItem(ACCOUNT_MENU_HINT);
  } catch { /* A hint never controls authorization. */ }
}

export function accountMenuHinted() {
  try { return localStorage.getItem(ACCOUNT_MENU_HINT) === '1'; } catch { return false; }
}
