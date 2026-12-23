// A stale entry bundle can request a chunk that Hosting no longer serves.
// When the network shell names a newer entry, one automatic reload per build
// per tab fetches it. Otherwise a reload cannot help: the entry names every
// lazy chunk by hash, so the same entry asks for the same files. The failure
// was the network or a navigation away (WebKit rejects an import that is in
// flight when the page is leaving, and iOS Safari fires no event first), and
// the reader can reload from the retry panel.

import { eventStorageKey } from './eventBrowserState.js';
import { readSavedPublicBuild, reloadPublicPageFromNetwork } from './savedPublicBuild.js';

export const RELOAD_FLAG = eventStorageKey('eventrunner:chunk-reload');
// Builds whose failure the network shell answered with the same entry. Kept
// apart from RELOAD_FLAG, so a deploy that lands later still gets its reload.
export const SAME_ENTRY_FLAG = eventStorageKey('eventrunner:chunk-same-entry');

const CHUNK_ERROR_RE =
  /(dynamically imported module|importing a module script failed|loading chunk|failed to fetch dynamically|unable to preload css)/i;
const RECOVERY_FAILURE = 'A page file still failed to load';
const ASSET_NAME_RE = /(?:^|[/\s"'(])([\w-]+\.(?:m?js|css))(?=$|[?\s#"')])/i;
let reloadStartedFor;
let shellCheck;
// The shell answer whose decision is made. Callers that shared it decide once.
let decidedCheck;
// The build whose failure the last shell answer confirmed a second time.
let repeatedFailure;
const MISSING_LAZY_MODULE_RE =
  /^undefined is not an object \(evaluating ['"][\w$]+\._result\.default['"]\)$/i;
// V8 and Firefox word a lazy module with no default like any read of
// `default` from undefined (issue 1024). They count only when the boundary's
// component stack starts at React.lazy under Suspense.
const LAZY_DEFAULT_READ_RES = [
  /^Cannot read properties of undefined \(reading ['"]default['"]\)$/,
  /^can't access property ["']default["'], [\w$.]+ is undefined$/,
];
const LAZY_FRAME_RE = /^\s*(?:at\s+)?Lazy\b/;
const SUSPENSE_FRAME_RE = /^\s*(?:at\s+)?Suspense\b/m;

function thrownByLazyUnderSuspense(componentStack) {
  if (typeof componentStack !== 'string') return false;
  const [first, ...rest] = componentStack.split('\n').filter((line) => line.trim());
  return LAZY_FRAME_RE.test(first ?? '') && SUSPENSE_FRAME_RE.test(rest.join('\n'));
}

/**
 * Is this a missing module or React.lazy reading an absent module's default?
 *
 * The message differs per engine (Chrome, Firefox, and Safari each word it
 * their own way), so this matches on the shared fragments rather than one
 * exact string. The Chrome and Firefox lazy-module wordings also need the
 * boundary's component stack.
 *
 * @param {unknown} error
 * @param {string} [componentStack] React's component stack for a caught error
 * @returns {boolean}
 */
export function isChunkLoadError(error, componentStack) {
  if (!error) return false;
  if (error.name === 'ChunkLoadError') return true;
  const message = String(error.message || error);
  if (CHUNK_ERROR_RE.test(message) || message.startsWith(RECOVERY_FAILURE)) return true;
  if (error.name !== 'TypeError') return false;
  return MISSING_LAZY_MODULE_RE.test(message) ||
    (LAZY_DEFAULT_READ_RES.some((re) => re.test(message)) && thrownByLazyUnderSuspense(componentStack));
}

function readAttempts(storage, key = RELOAD_FLAG) {
  try {
    if (!storage) return undefined;
    const stored = storage.getItem(key);
    // Each line starts with the build ID. Earlier records also include chunk names.
    return stored ? stored.split('\n').map((line) => line.split(' ', 1)[0]) : [];
  } catch {
    return undefined;
  }
}

export function hasReloaded(storage = safeStorage()) {
  return readAttempts(storage)?.includes(currentBuildId()) ?? true;
}

function chunkOf(error) {
  return String(error?.message || error || '').match(ASSET_NAME_RE)?.[1] || error?.chunkName || 'unknown';
}

function safeStorage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function currentBuildId() {
  // The build puts its content-hashed entry in this link. It also identifies
  // content-only rebuilds by the publisher, which can reuse the same Git SHA.
  const entry = globalThis.document?.querySelector('link[data-app-entry]')?.href;
  return entry?.match(ASSET_NAME_RE)?.[1] || '1';
}

// The service worker leaves app-shell.html to the network
// (scripts/lib/offline-worker.js), and no-store skips the HTTP cache.
function checkServedBuild() {
  if (shellCheck) return shellCheck;
  const check = (async () => {
    const base = new URL(import.meta.env.BASE_URL, globalThis.location.origin);
    const shell = new URL('app-shell.html', base);
    const response = await fetch(shell, { cache: 'no-store', redirect: 'error' });
    if (!response.ok) return null;
    const shellDocument = new DOMParser().parseFromString(await response.text(), 'text/html');
    const entry = shellDocument.querySelector('link[data-app-entry]')?.getAttribute('href');
    return entry?.match(ASSET_NAME_RE)?.[1] ?? null;
  })().catch(() => null).finally(() => {
    // Dropped once answered, so a later failure reads the shell again and
    // sees a newer deploy.
    if (shellCheck === check) shellCheck = undefined;
  });
  shellCheck = check;
  return check;
}

/** Does the site answer now? A phone can join a network that does not reach it. */
export async function siteAnswers() {
  return Boolean(await checkServedBuild());
}

// A reload belongs to the document that started it, and it reserves the
// served build, which is not the running one.
export function isChunkReloadPending() {
  return reloadStartedFor?.from === currentBuildId()
    && Boolean(readAttempts(safeStorage())?.includes(reloadStartedFor.build));
}

export function resetChunkRecoveryForTest() {
  reloadStartedFor = undefined;
  shellCheck = undefined;
  decidedCheck = undefined;
  repeatedFailure = undefined;
}

export function chunkRecoveryFailureMessage(error) {
  const build = currentBuildId();
  if (repeatedFailure !== build) return null;
  const label = build === '1' ? 'unknown' : build;
  return `${RECOVERY_FAILURE}. File ${chunkOf(error)}. Build ${label}.`;
}

/**
 * Spend the current build's budget before navigating. Keeping it for the
 * lifetime of the tab covers other failing chunks and a return to an older
 * cached build. Without storage there is no automatic reload.
 *
 * @param {{ storage?: Storage|null, reload?: () => void, build?: string }} [options]
 * @returns {boolean} true when a reload was started
 */
export function reloadOnce({ storage = safeStorage(), reload, build = currentBuildId() } = {}) {
  if (readSavedPublicBuild()) return false;
  const attempts = readAttempts(storage);
  if (!attempts || attempts.includes(build)) return false;
  try {
    storage.setItem(RELOAD_FLAG, [...attempts, build].join('\n'));
  } catch {
    return false;
  }
  reloadStartedFor = { from: currentBuildId(), build };
  // Bypass the service worker and cache, which may still serve the old shell.
  (reload || reloadPublicPageFromNetwork)();
  return true;
}

/**
 * Reload once when the network serves a newer build. The same entry, or no
 * answer (offline, or a page that is leaving), starts no reload.
 *
 * @returns {Promise<boolean>} true when a reload is pending
 */
export async function recoverChunk({ reload } = {}) {
  if (isChunkReloadPending()) return true;
  if (readSavedPublicBuild()) return false;
  const check = checkServedBuild();
  const served = await check;
  // Failures that shared one shell answer count once.
  if (decidedCheck === check) return isChunkReloadPending();
  decidedCheck = check;
  repeatedFailure = undefined;
  // No answer (offline, or a page that is leaving) records nothing.
  if (!served) return isChunkReloadPending();
  const current = currentBuildId();
  // Reserve the newer build before starting its reload.
  if (served !== current) return reloadOnce({ reload, build: served }) || isChunkReloadPending();
  // The same entry again, or after a reload into this build, is reported.
  const storage = safeStorage();
  const seen = [RELOAD_FLAG, SAME_ENTRY_FLAG].some((key) => readAttempts(storage, key)?.includes(current));
  if (seen) repeatedFailure = current;
  else {
    try {
      storage?.setItem(SAME_ENTRY_FLAG, [...readAttempts(storage, SAME_ENTRY_FLAG) ?? [], current].join('\n'));
    } catch {
      // Without storage a repeated failure is not recognized.
    }
  }
  return isChunkReloadPending();
}

/**
 * Listen for Vite's `vite:preloadError`, which fires when a modulepreload for
 * a lazy chunk fails, and start one reload per build. It never calls
 * `preventDefault()`: Vite then resolves the `import()` with `undefined`, and
 * every caller that reads the module would crash on it (issue #1581). The
 * import rejects with the real chunk error instead, which the error reporter's
 * stale-bundle filter drops; ErrorBoundary stays quiet while the reload is
 * pending.
 *
 * @param {EventTarget} [target]
 * @param {{ reload?: () => void, isPrefetching?: () => boolean }} [options]
 * @returns {() => void} removes the listener
 */
export function installChunkReload(target = globalThis, { reload, isPrefetching = () => false } = {}) {
  const onPreloadError = (event) => {
    // Speculative imports catch their own rejection and never reload. A
    // concurrent real navigation still reaches ErrorBoundary and recovery.
    if (isPrefetching()) return;
    // Vite also emits this event when a module throws during evaluation.
    // That is an application error, not a stale chunk.
    if (!isChunkLoadError(event.payload)) return;
    void recoverChunk({ reload });
  };
  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
}
