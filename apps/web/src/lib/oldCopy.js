// Holds a page back while the copy built into the site is older than the site.
//
// The app paints the built-in copy first, then the live documents replace it.
// After a change that no rebuild has picked up, that first paint is wrong and
// the page jumps (#2253). routeMeta names the case in the served HTML
// (functions/src/public/oldCopy.cjs); a current copy has no mark, so nothing
// here delays it. The page then keeps its loading frame until its live
// documents answer. A read that fails counts as an answer, and a page with no
// connection never waits: both show the old copy.
import { IS_DEMO } from './demoMode.js';
import { startFirebaseNow } from './firebaseLoader.js';
import { readSavedPublicBuild } from './savedPublicBuild.js';

/** How long a page waits before it shows the old copy, in milliseconds. */
export const OLD_COPY_WAIT_MS = 4000;
/** The wait of the whole site, header included, when its settings changed. */
export const WHOLE_SITE = 'site';

const answered = new Set();
const waits = new Map();
let gaveUp = false;

const oldCopy = () => (IS_DEMO ? undefined
  : globalThis.document?.querySelector('meta[name="eventrunner-old-copy"]')?.content);

/** Ends the wait of one page, or of the whole site. Later calls do nothing. */
export function endOldCopyWait(key) {
  answered.add(key);
  waits.get(key)?.end();
}

function waitFor(key) {
  if (answered.has(key) || gaveUp || navigator.onLine === false || readSavedPublicBuild()) return null;
  if (!waits.has(key)) {
    let end;
    const promise = new Promise((resolve) => { end = resolve; });
    // No answer in time: later pages would not get one either.
    const timer = setTimeout(() => { gaveUp = true; end(); }, OLD_COPY_WAIT_MS);
    startFirebaseNow();
    waits.set(key, { promise, end: () => { clearTimeout(timer); end(); } });
  }
  return waits.get(key).promise;
}

/** The promise a held page or site waits on, or null when nothing holds it. */
export function oldCopyWait(page) {
  const mark = oldCopy();
  return mark && (page !== WHOLE_SITE || mark === 'settings') ? waitFor(page) : null;
}

/**
 * Put beside a page inside its Suspense boundary: the boundary keeps the
 * page's own loading frame, and the page's code still loads meanwhile.
 *
 * @param {{ page: string }} props a pathname, or WHOLE_SITE
 */
export function OldCopyWait({ page }) {
  const wait = oldCopyWait(page);
  if (wait) throw wait;
  return null;
}

export function resetOldCopyForTest() {
  for (const { end } of waits.values()) end();
  answered.clear();
  waits.clear();
  gaveUp = false;
}
