import { useEmulators } from '../lib/firebaseSettings.js';

// An automated browser (Playwright, Puppeteer, the Chrome DevTools protocol:
// navigator.webdriver is true) opens the live admin read-only (#1974). Its
// editors do not take the hold on open, so an agent that only looks leaves
// no hold behind, even when its browser is killed and never sends the
// pagehide release. It can still take a hold on purpose: press Edit in the
// hold bar, or set this session flag before opening the page. The flag is
// in sessionStorage, so it ends with the browser session.
export const AGENT_EDIT_FLAG = 'eventrunner:agent-edit';

/** Whether an editor takes its hold as soon as it opens. */
export function claimsOnOpen({
  automated = typeof navigator !== 'undefined' && navigator.webdriver === true,
  // The built bundle the e2e suite also runs behaves as production here.
  emulators = import.meta.env.DEV && useEmulators,
  storage,
} = {}) {
  // The emulator e2e suite on the dev server runs in an automated browser
  // and edits on open.
  if (!automated || emulators) return true;
  // Reading sessionStorage itself throws where site storage is blocked.
  try {
    const store = storage === undefined ? globalThis.sessionStorage : storage;
    return store?.getItem(AGENT_EDIT_FLAG) === '1';
  } catch {
    return false;
  }
}
