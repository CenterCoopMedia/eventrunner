import { startTransition } from 'react';
import { appCheckEnabled } from './firebaseSettings.js';
import { eventAppPath } from './eventPath.js';
import { eventStorageKey } from './eventBrowserState.js';

const SIGNED_IN_HINT = eventStorageKey('eventrunner:signed-in');
let runtime;
let startup;
let loading = false;
let releaseHeroWait = null;

export function rememberSignedIn(signedIn) {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN_HINT, '1');
    else localStorage.removeItem(SIGNED_IN_HINT);
  } catch { /* A hint never controls authorization. */ }
}

function needsAuthNow() {
  const path = location.hash.startsWith('#/') ? location.hash.slice(1) : eventAppPath(location.pathname);
  if (/^\/(?:admin|profile|dashboard|tickets\/mine|signin)(?:\/|$)/.test(path)) return true;
  try { return localStorage.getItem(SIGNED_IN_HINT) === '1'; } catch { return false; }
}

export function isFirebaseLoading() { return loading; }

/** One runtime and one SDK instance across concurrent providers and actions. */
export function loadFirebase() {
  if (!runtime) {
    loading = true;
    globalThis.performance?.mark?.('eventrunner:firebase-start');
    runtime = import('../firebase.js')
      .catch((error) => { runtime = null; throw error; })
      .finally(() => { loading = false; });
    releaseHeroWait?.();
  }
  return runtime;
}

/**
 * The next frame after a painted frame, then the hero; no timer or idle delay.
 * A hero request can stall without load or error, so the wait also ends when
 * any caller starts the SDK (sign-in, App Check, an action) or the reader
 * first interacts. An idle reader whose hero never ends keeps the built
 * content until the browser fails that request (#625, coordinator ruling).
 */
function afterPaint() {
  return new Promise((resolve) => {
    const cleanups = [];
    const release = () => {
      if (releaseHeroWait !== release) return;
      releaseHeroWait = null;
      for (const cleanup of cleanups) cleanup();
      resolve();
    };
    releaseHeroWait = release;
    for (const type of ['pointerdown', 'keydown', 'scroll']) {
      addEventListener(type, release, { capture: true, passive: true });
      cleanups.push(() => removeEventListener(type, release, { capture: true }));
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (releaseHeroWait === release) waitForHeroes(release, cleanups);
    }));
  });
}

/** Visible high-priority images (the hero) still loading. A lazy or unrendered one may never load. */
function loadingHeroes() {
  return [...document.querySelectorAll('img[fetchpriority="high"]')].filter((img) =>
    !img.complete && img.loading !== 'lazy' && img.checkVisibility?.() !== false);
}

/**
 * Calls release once every loading hero has loaded, failed or left the
 * document, so the SDK does not share its bandwidth (#625). A hero that
 * replaces one that left (a new size set renders a new element) is waited
 * for in turn. Release runs the cleanups, which disconnect the observer.
 */
function waitForHeroes(release, cleanups) {
  const pending = new Set();
  const seen = new WeakSet();
  const observer = new MutationObserver(() => {
    watch();
    for (const img of pending) if (!img.isConnected) settle(img);
  });
  cleanups.push(() => observer.disconnect());
  function settle(img) {
    if (pending.delete(img) && !pending.size) release();
  }
  function watch() {
    for (const img of loadingHeroes()) {
      if (seen.has(img)) continue;
      seen.add(img);
      pending.add(img);
      img.addEventListener('load', () => settle(img), { once: true });
      img.addEventListener('error', () => settle(img), { once: true });
    }
  }
  watch();
  if (!pending.size) return release();
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

export function firebaseReady() {
  if (!startup) startup = (runtime || needsAuthNow() ? loadFirebase() : afterPaint().then(loadFirebase))
    .catch((error) => { startup = null; throw error; });
  return startup;
}

/** Keep the synchronous unsubscribe contract while the SDK loads. */
export function subscribeToFirebase(attach, onError = (error) => console.warn('Live updates could not start.', error)) {
  let stopped = false;
  let detach;
  firebaseReady().then((sdk) => {
    if (!stopped) detach = attach(sdk);
  }).catch((error) => {
    // An unavailable background runtime must not replace a still-hydrating
    // snapshot. The callback still runs now; React can finish hydration
    // before committing its error/status state.
    if (!stopped) startTransition(() => onError(error));
  });
  return () => { stopped = true; detach?.(); };
}

export async function appCheckHeaders() {
  if (!appCheckEnabled) return {};
  try {
    return await (await loadFirebase()).appCheckHeaders();
  } catch (error) {
    console.warn('App Check unavailable; sending the request unattested.', error);
    return {};
  }
}
