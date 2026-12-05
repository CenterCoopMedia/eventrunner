// Recovery for a stale entry bundle asking for a chunk that no longer exists.
//
// The admin CMS is code-split out of the visitor bundle (issue #95,
// App.jsx). A tab that has been open across a deploy — or a browser holding a
// cached entry bundle — asks Hosting for an admin chunk filename the new build
// no longer publishes. The dynamic import rejects, and nothing in the app
// catches that on its own: the admin route just fails to render.
//
// One reload fetches the current entry bundle and the correct chunk names with
// it, which fixes every ordinary case. It has to be one per build: if the
// reload does not help (offline, a genuinely broken deploy), reloading again
// would loop forever, so the attempt and its build are recorded in
// sessionStorage and a second failure on that build is left for ErrorBoundary
// to show as a retry panel instead.

import { eventStorageKey } from './eventBrowserState.js';
import { readSavedPublicBuild, reloadPublicPageFromNetwork } from './savedPublicBuild.js';

export const RELOAD_FLAG = eventStorageKey('eventrunner:chunk-reload');

const CHUNK_ERROR_RE =
  /(dynamically imported module|importing a module script failed|loading chunk|failed to fetch dynamically|unable to preload css)/i;
const RECOVERY_FAILURE = 'A page file still failed to load after automatic reload';
const ASSET_NAME_RE = /(?:^|[/\s"'(])([\w-]+\.(?:m?js|css))(?=$|[?\s#"')])/i;
const LANDED = ':landed';
let reloadStartedHere;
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

/**
 * Whether a recovery reload has already been tried in this tab.
 *
 * A storage access that throws (Safari private browsing, blocked site data)
 * reads as "already tried": without somewhere to record the attempt, reloading
 * could not be limited to one, and a reload loop is worse than a retry panel.
 *
 * @param {Storage|null} storage
 * @returns {boolean}
 */
export function hasReloaded(storage = safeStorage()) {
  return readStoredFlag(storage) !== null;
}

function readStoredFlag(storage) {
  try {
    return storage?.getItem(RELOAD_FLAG);
  } catch {
    return undefined;
  }
}

// The stored attempt is the build that reloaded, then each chunk this tab
// reloaded for on that build, space-separated ("index-a1.js schedule-b2.js").
// null: none stored. undefined: storage unavailable.
function readAttempt(storage = safeStorage()) {
  const stored = readStoredFlag(storage);
  if (typeof stored !== 'string') return stored;
  const landed = stored.endsWith(LANDED);
  const [build, ...chunks] = (landed ? stored.slice(0, -LANDED.length) : stored).split(' ');
  return { build, chunks, landed };
}

function writeAttempt(storage, { build, chunks }, landed = false) {
  storage.setItem(RELOAD_FLAG, `${[build, ...chunks].join(' ')}${landed ? LANDED : ''}`);
}

function chunkOf(error) {
  return String(error?.message || error || '').match(ASSET_NAME_RE)?.[1] || error?.chunkName || 'unknown';
}

// The page a recovery reload lands on loads other chunks before a chunk that
// is still broken fails again. If those loads cleared the attempt, every
// landing would reload once more, without end (issue #1583). So the first page
// to read an attempt marks it as landed and never clears it; a later page load
// clears it on its first good chunk, as before. A later deploy still gets its
// reload on the landed page: a chunk that loaded once is never fetched again,
// so the deploy's failure names a chunk the attempt does not hold.
let loadedSinceLanding = false;
function markLanding(storage = safeStorage()) {
  const attempt = readAttempt(storage);
  if (!attempt || attempt.landed) return false;
  try {
    writeAttempt(storage, attempt, true);
  } catch {
    // The page still landed. Without the marker a later page also keeps the
    // attempt, which costs a reload at most and never loops.
  }
  return true;
}

const landedHere = markLanding();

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
  return entry?.match(ASSET_NAME_RE)?.[1];
}

// An attempt written by this document is still in flight. A stored attempt
// read by a new document means the reload happened, even on the same build.
export function isChunkReloadPending() {
  const attempt = readAttempt();
  return reloadStartedHere !== undefined && Boolean(attempt) && !attempt.landed && attempt.build === reloadStartedHere;
}

export function chunkRecoveryFailureMessage(error) {
  const previousBuild = readAttempt()?.build;
  if (!previousBuild) return null;
  return `${RECOVERY_FAILURE}. File ${chunkOf(error)}. Previous build ${previousBuild === '1' ? 'unknown' : previousBuild}. Current build ${currentBuildId() || 'unknown'}.`;
}

/**
 * Reload once per build and chunk to pick up the current bundle.
 *
 * An attempt from another build means that reload reached a newer build, and
 * this failure follows a later deploy (every CMS publish redeploys Hosting), so
 * it gets its own reload (issue 1420). A chunk this tab already reloaded for on
 * this build is spent: reloading again could loop. Chunks that fail while this
 * page's reload is starting, or on a landing before any chunk has loaded, fail
 * together with the one that reloaded: they are recorded, and a fully broken
 * build costs one reload. Without storage there is no automatic reload.
 *
 * Accepted limits (coordinator ruling, Dec. 2, #1583): a failure that names no
 * file is stored as one 'unknown' chunk, so on Safari a later deploy's nameless
 * failure on the landed page is refused and the reader reloads by hand; and a
 * chunk that fails on a landing after another chunk has loaded counts as new,
 * so each distinct broken chunk costs at most one reload. Both trade a missed
 * or extra reload for no loop.
 *
 * @param {{ storage?: Storage|null, reload?: () => void, error?: unknown }} [options]
 * @returns {boolean} true when a reload was started
 */
export function reloadOnce({ storage = safeStorage(), reload, error } = {}) {
  if (readSavedPublicBuild()) return false;
  const build = currentBuildId() || '1';
  const chunk = chunkOf(error);
  const previous = readAttempt(storage);
  if (previous === undefined) return false;
  const sameBuild = previous?.build === build;
  const chunks = sameBuild ? previous.chunks : [];
  const known = chunks.includes(chunk);
  const next = { build, chunks: known ? chunks : [...chunks, chunk] };
  const together = isChunkReloadPending() || (landedHere && sameBuild && !loadedSinceLanding);
  if (known || together) {
    if (!known) {
      try {
        writeAttempt(storage, next, previous.landed);
      } catch {
        // The reload already holds the attempt that matters.
      }
    }
    return false;
  }
  try {
    writeAttempt(storage, next);
  } catch {
    return false;
  }
  reloadStartedHere = build;
  // A plain reload can get the same old shell back from a service worker or
  // a cache, which still names the deleted chunks (ncsummit, Dec. 3, 2026).
  (reload || reloadPublicPageFromNetwork)();
  return true;
}

/**
 * Clear the attempt once a chunk has loaded, so a later deploy gets its own
 * single reload rather than inheriting a spent one. The page a recovery
 * reload landed on keeps it (see markLanding).
 *
 * @param {Storage|null} storage
 */
export function clearReloadFlag(storage = safeStorage()) {
  if (!storage) return;
  if (landedHere) {
    loadedSinceLanding = true;
    return;
  }
  try {
    storage.removeItem(RELOAD_FLAG);
    reloadStartedHere = undefined;
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}

/**
 * Listen for Vite's `vite:preloadError`, which fires when a modulepreload for
 * a lazy chunk fails, and start one reload per build and chunk. It never calls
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
    // concurrent real navigation still reaches ErrorBoundary and its reloadOnce.
    if (isPrefetching()) return;
    // Vite also emits this event when a module throws during evaluation.
    // That is an application error, not a stale chunk.
    if (!isChunkLoadError(event.payload)) return;
    reloadOnce({ reload, error: event.payload });
  };
  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
}
