import { startTransition } from 'react';
import { appCheckEnabled } from './firebaseSettings.js';
import { eventAppPath } from './eventPath.js';
import { signedInHinted } from './signedInHint.js';
import { afterPagesShown } from './routePage.jsx';

export { rememberSignedIn } from './signedInHint.js';
let runtime;
let startup;
let loading = false;
let releaseHeroWait = null;

function needsAuthNow() {
  const path = location.hash.startsWith('#/') ? location.hash.slice(1) : eventAppPath(location.pathname);
  if (/^\/(?:admin|profile|dashboard|tickets\/mine|signin)(?:\/|$)/.test(path)) return true;
  return signedInHinted();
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
 * The route's first content, its paint, then its hero; no timer or idle
 * delay. Callers ask from effects, after the first commit; a code-split page
 * still loading is waited for until it commits (afterPagesShown). A hero request can stall without load or error, so the wait also ends when
 * sign-in or another action starts the SDK, or the reader first interacts.
 * An idle reader whose hero never ends keeps the built content until the
 * browser fails that request (#625, coordinator ruling).
 */
function afterHero() {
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
    // Wait for the commit to paint, so the public content draws before the
    // SDK (docs/performance/public-bundle-budget.md, 2026-11-12).
    afterPagesShown(() => requestAnimationFrame(() => requestAnimationFrame(() => {
      if (releaseHeroWait === release) waitForHeroes(release, cleanups);
    })));
  });
}

/**
 * Visible high-priority images (the hero) still loading. A lazy or unrendered
 * one may never load. One with no source yet (its size manifest is still
 * loading) reports complete but loads once the source arrives. One that
 * starts below the first screen is not the paint the SDK waits for: a list
 * names its first photo, which can sit far down the page (#1938).
 */
function loadingHeroes() {
  return [...document.querySelectorAll('img[fetchpriority="high"]')].filter((img) =>
    (!img.complete || !(img.getAttribute('src') || img.getAttribute('srcset')))
    && img.loading !== 'lazy' && img.checkVisibility?.() !== false
    && img.getBoundingClientRect().top < window.innerHeight);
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
  if (!startup) {
    const now = runtime || needsAuthNow();
    startup = (now ? loadFirebase() : afterHero().then(loadFirebase))
      .catch((error) => { startup = null; throw error; });
    if (now) prepareAppCheck();
  }
  return startup;
}

/**
 * Start the live reads at once, without the wait for the page's paint: a page
 * that is held for them (lib/oldCopy.js) has nothing to paint first.
 */
export function startFirebaseNow() {
  const load = loadFirebase();
  startup ||= load.catch((error) => { startup = null; throw error; });
  startup.catch(() => {});
}

/**
 * Start App Check before a likely attested request (a sign-in panel, a
 * signed-in route), so its token is ready by submit. An anonymous public page
 * never loads reCAPTCHA (#625); appCheckHeaders still starts it on demand.
 */
export function prepareAppCheck() {
  if (appCheckEnabled) firebaseReady().then((sdk) => sdk.startAppCheck(), () => {});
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

/**
 * A public page can ask for attestation before any input (the ticketing
 * catalog request), so the attestation waits for the hero like live
 * updates (#625).
 */
export async function appCheckHeaders() {
  if (!appCheckEnabled) return {};
  try {
    return await (await firebaseReady()).appCheckHeaders();
  } catch (error) {
    console.warn('App Check unavailable; sending the request unattested.', error);
    return {};
  }
}
