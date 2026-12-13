import { eventStorageKey } from './eventBrowserState.js';

// A hint this browser keeps for the next load. A hint only: it decides how
// soon the SDK loads and which boxes the header and a waiting control hold
// (components/AuthGate.jsx, Layout.jsx), never what a reader may see.
function browserHint(name) {
  const key = eventStorageKey(name);
  return [
    (on) => {
      try {
        if (on) localStorage.setItem(key, '1');
        else localStorage.removeItem(key);
      } catch { /* A hint never controls authorization. */ }
    },
    () => {
      try { return localStorage.getItem(key) === '1'; } catch { return false; }
    },
  ];
}

// Whether this browser last left a session signed in.
export const [rememberSignedIn, signedInHinted] = browserHint('eventrunner:signed-in');
// Whether this browser's last settled account had more than one view.
export const [rememberAccountMenu, accountMenuHinted] = browserHint('eventrunner:account-menu');
