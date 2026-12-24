// Where a route change puts the reader (M7 issue 6).
//
// A single-page app keeps the window's scroll position across a navigation,
// so opening a session from the middle of a long schedule used to drop the
// reader into the middle of the session — or, on a shorter page, below its
// end. The browser does this correctly for a document load; the router has
// to do it for a route change.
//
// AND THE ROUTER DOES NOT DO FRAGMENTS EITHER. React Router 6 performs a
// client navigation, not a document load, so the browser never resolves the
// fragment in /travel#section-rooms: nothing in the stack scrolls to it, and
// before this component that link left the reader at whatever offset the
// previous page had.
//
// THE TARGET IS USUALLY NOT THERE YET, WHICH IS THE WHOLE DIFFICULTY. Every
// content route in this app is React.lazy (App.jsx), and ContentPage's
// `#section-<id>` anchors exist only once the chunk has loaded AND the
// Firestore content has rendered. Looking the id up once, in the effect that
// runs on the pathname change, finds nothing on a cold load of
// /travel#section-rooms and on the first visit to any unfetched chunk — and
// then "the fragment names nothing" is the wrong conclusion, drawn a few
// hundred milliseconds too early.
//
// So a fragment that misses is HELD and retried over a bounded window: a
// MutationObserver re-checks whenever the document changes, and the window
// closes after FRAGMENT_WINDOW_MS or on the next navigation, whichever comes
// first. The reader is then taken to the top — a page that opens mid-document
// for a reason that no longer exists is worse than one that opens at its
// beginning. If the page is still loading at that time, which a slow phone's
// can be, the link still names the place: the wait goes on, with no limit of
// its own, until the page has its content. A reader who scrolls, taps or types
// ends the wait at any time.
//
// FOCUS MOVES ONLY WHERE IT IS INVITED. A fragment target that carries a
// tabindex, or that is a heading, is a place a reader is meant to land, and
// focus follows the scroll so a keyboard reader continues from there.
// (ContentPage's section headings carry tabIndex={-1} for exactly this
// reason.) A fragment naming an ordinary wrapper is not: taking focus off
// whatever the reader was using — a link they just followed, a control they
// came from — to park it on a <div> is worse than leaving it alone.
//
// A BACK BUTTON IS NOT A NAVIGATION TO THE TOP. On POP the browser restores
// the scroll position the reader left, which is the behaviour they asked
// for; scrolling to the top on top of that would throw it away. So the top
// reset is skipped for POP. A fragment is still resolved on POP, because a
// URL that names a place still names it whichever way the reader arrived.
//
// IT LIVES BESIDE THE ROUTER, NOT INSIDE A PAGE. Every route is affected,
// including the ones that are code-split and mount a frame later, so one
// component under the router answers for all of them. ContentPage clears
// its own keyword filter on the same `pathname` change and is deliberately
// left alone: that is a page's own state, not the shell's scroll position.
//
// EVERY NAVIGATION IS ONE, INCLUDING A MOVE WITHIN ONE PAGE. This used to
// react to `pathname` alone, on the reasoning that a hash-only or
// query-only move is not a page change. It is not, but it IS a navigation
// the router performs and the browser does not resolve, and skipping it
// went wrong twice. A link from /travel#gone to /travel#rooms resolved
// nothing, so the reader stayed put; and worse, the abandoned #gone window
// was still open, so three seconds later its timer took a reader who was
// reading Rooms to the top of the page. So the effect is keyed on the
// location's own key: every navigation cancels the one before it and
// resolves its own fragment.
//
// WHAT A MOVE WITHIN ONE PAGE MUST STILL NOT DO is reset to the top. The
// top reset belongs to arriving somewhere new; on the page the reader is
// already reading there is nothing to reset, and doing it anyway would
// throw away their place on a filter change or an in-page anchor. So the
// reset is gated on the pathname having actually changed, which is the
// half of the old rule that was right.
//
// A HISTORY STEP THE ROUTER FOLDS AWAY STILL LANDS (#2047). React Router
// commits each navigation in a transition, so Back, Forward and Back in
// quick succession can fold into one commit that keeps the location, its
// key and its type the reader started from. Nothing above re-runs, and a
// page that showed a hidden section again for that step (ContentPage)
// would leave the reader where they were. The browser still reports each
// step, so a step re-runs the landing too, but only when the router shows
// the entry the browser is on (the key React Router keeps in history.state).
// A step the router has not committed yet changes nothing here, so a landing
// still waiting for its target keeps waiting, and the commit's own run lands.
// A step is a POP: it resolves the fragment and never resets to the top.
//
// NOTHING ANIMATES, IN ANY MOTION SETTING — lib/scrollToTop.js states why,
// and both this and the back-to-top control go through it so there is one
// answer rather than two.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { scrollToElement, scrollToPosition, scrollToTop } from '../lib/scrollToTop.js';
import { needsNetworkDocument } from '../lib/offlineRoutes.js';
import { observeSize } from '../lib/observeSize.js';

/**
 * How long a fragment is given to appear before the page opens at its top.
 * Short enough that a reader is not left looking at an unmoved page wondering
 * whether the link worked.
 */
export const FRAGMENT_WINDOW_MS = 3000;

/**
 * Whether the page still waits for its content: the live documents have not all
 * answered (App.jsx LiveDataSignal), or a loading state stands in for the
 * page (LoadingState `pageLoad`).
 */
const pageLoads = () => document.documentElement.dataset.liveData !== 'ready'
  || document.querySelector('[data-page-load]') !== null;

/**
 * The element id a location's hash names, or '' for no usable fragment.
 *
 * A hash is percent-encoded in the URL and raw in the DOM, so it is decoded
 * before the lookup — and decoding is guarded, because a hand-typed or
 * hand-edited URL can carry a lone '%' that decodeURIComponent throws on.
 *
 * @param {string} hash a location hash, with or without its leading '#'
 * @returns {string}
 */
export function fragmentId(hash) {
  const raw = typeof hash === 'string' ? hash.replace(/^#/, '') : '';
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Move focus onto a fragment target, if it is the sort of element a reader
 * is meant to land on.
 *
 * A heading is exactly that, and it is where a SectionIndexNav link sends
 * the reader; it simply cannot ACCEPT focus without a tabindex, so one
 * is set here. `-1` keeps it out of the tab order, which is why leaving it
 * in place afterwards changes nothing a reader can observe.
 *
 * This does NOT go through focusAsDestination: that draws the ring for a
 * control's own "I moved you" case. A fragment target is where the reader
 * is now reading, and the site's ordinary :focus-visible rule is the right
 * indicator for it.
 *
 * @param {HTMLElement} element
 */
function focusFragmentTarget(element) {
  const isHeading = /^H[1-6]$/.test(element.tagName);
  if (!element.hasAttribute('tabindex') && !isHeading) return;
  if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
  // preventScroll: the jump above already put the element where it belongs,
  // and letting focus scroll again would undo the scroll-margin allowance.
  element.focus({ preventScroll: true });
}

/**
 * Call `onReaderScroll` when the page scrolls with no layout change to
 * explain it.
 *
 * Dragging the scrollbar sends no wheel, touch, pointer or key event to the
 * document, so a waiting landing must also watch the scroll position. Layout
 * moves it too: a page that gets shorter clamps the offset, and content that
 * loads above the reader can trigger scroll anchoring. Both change the
 * page's scroll height, and a reader's scroll does not. So a scroll that
 * arrives with a new scroll height records the new offset and height, and a
 * scroll at the same height cancels. A browser may dispatch a layout scroll
 * before its MutationObserver callback runs (WebKit does for a clamp), so the
 * scroll handler makes this check itself. A caller that sees the DOM change
 * calls `record` as well, so a later height change below the reader, which
 * fires no scroll, does not leave a stale height that would excuse the
 * reader's next scroll. Recording the height alone there would hide a
 * clamp's height change from its later scroll event, so `record` takes the
 * offset with it.
 *
 * @param {() => void} onReaderScroll
 * @returns {{ record: () => void, stop: () => void }}
 */
function watchReaderScroll(onReaderScroll) {
  const root = document.documentElement;
  let height;
  let x;
  let y;
  // Height first: reading it lays the page out, which applies any clamp or
  // anchoring before the offset is read.
  const record = () => {
    height = root.scrollHeight;
    x = window.scrollX;
    y = window.scrollY;
  };
  const onScroll = () => {
    if (window.scrollX === x && window.scrollY === y) return;
    if (root.scrollHeight === height) onReaderScroll();
    else record();
  };
  record();
  window.addEventListener('scroll', onScroll, { passive: true });
  return {
    record,
    stop: () => window.removeEventListener('scroll', onScroll),
  };
}

/**
 * Whether a navigation moves the reader at all. A language switch keeps the
 * reader's place on the same page, and an admin side panel opening over its
 * list, or closing back to it, changes the address but not the page under
 * it. Back and Forward always move.
 *
 * @param {unknown} state the location state
 * @param {'POP'|'PUSH'|'REPLACE'} navigationType
 * @param {boolean} samePage whether the pathname stayed the same
 * @returns {boolean}
 */
export function movesReader(state, navigationType, samePage) {
  if (samePage && state?.languageSwitch && navigationType === 'PUSH') return false;
  if (state?.keepScroll && navigationType !== 'POP') return false;
  return true;
}

const USER_SCROLL_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

function readSavedOffset(entry) {
  try {
    return Number(window.sessionStorage.getItem(entry));
  } catch {
    return 0;
  }
}

function usePublicScrollHistory({ pathname, search, hash, key }, navigationType) {
  const offsets = useRef(new Map());
  useLayoutEffect(() => {
    if (hash || needsNetworkDocument(pathname, search)) return undefined;
    const onEntry = () => (window.history.state?.key ?? 'default') === key;
    const entry = `eventrunner:scroll:${import.meta.env.BASE_URL}:${key}:${pathname}`;
    const documentNavigation = window.performance.getEntriesByType?.('navigation')[0]?.type;
    const saved = offsets.current.get(entry) ?? (
      documentNavigation === 'reload' || documentNavigation === 'back_forward' ? readSavedOffset(entry) : 0
    );
    let pending = navigationType === 'POP' && Number.isFinite(saved) && saved > 0;
    let observer;
    let reader;

    function stopRestoring() {
      pending = false;
      observer?.disconnect();
      reader?.stop();
      for (const type of USER_SCROLL_INPUT) window.removeEventListener(type, cancelRestoring);
    }

    function restore() {
      if (!pending || !onEntry()) return;
      const scroller = document.scrollingElement ?? document.documentElement;
      if (scroller.scrollHeight - scroller.clientHeight < saved) return;
      stopRestoring();
      if (window.scrollY !== saved) scrollToPosition(saved);
      offsets.current.set(entry, saved);
    }

    function remember() {
      if (!pending && onEntry()) offsets.current.set(entry, window.scrollY);
    }

    function cancelRestoring() {
      stopRestoring();
      remember();
    }

    function persist() {
      // The browser may have taken its history snapshot before pagehide.
      // Save earlier entries too, since a reload clears this document's map.
      if (onEntry() && !pending && !offsets.current.has(entry)) remember();
      try {
        for (const [savedEntry, offset] of offsets.current) {
          window.sessionStorage.setItem(savedEntry, String(offset));
        }
      } catch {
        // The browser's own restoration and the in-document history still work.
      }
    }

    function persistWhenHidden() {
      if (document.hidden) persist();
    }

    if (pending) {
      restore();
      if (pending) {
        reader = watchReaderScroll(cancelRestoring);
        observer = observeSize(document.body, () => {
          reader.record();
          restore();
        });
        for (const type of USER_SCROLL_INPUT) window.addEventListener(type, cancelRestoring, { passive: true });
      }
    }
    window.addEventListener('scroll', remember, { passive: true });
    window.addEventListener('pagehide', persist);
    document.addEventListener('visibilitychange', persistWhenHidden);
    return () => {
      stopRestoring();
      window.removeEventListener('scroll', remember);
      window.removeEventListener('pagehide', persist);
      document.removeEventListener('visibilitychange', persistWhenHidden);
    };
  }, [pathname, search, hash, key, navigationType]);
}

export default function ScrollReset() {
  const location = useLocation();
  const { pathname, hash, key, state } = location;
  const navigationType = useNavigationType();
  usePublicScrollHistory(location, navigationType);
  // The navigation this effect last ran for, and whether it was a move
  // within one page. Keyed on the location key rather than recomputed every
  // run, so an effect that re-runs for the SAME navigation — which is what
  // React does under StrictMode — does not mistake the repeat for a
  // same-page move and swallow the top reset.
  const lastRun = useRef({ key: null, pathname: null, samePage: false, steps: 0, step: false });
  // One count per Back or Forward step that leaves the router on the entry
  // the browser shows (#2047). React Router keeps the entry's key in
  // history.state; the first entry has none and reads as 'default'. A step
  // the router has not committed yet counts nothing, so a landing still
  // waiting for its target is left alone, and the commit's own run lands.
  const shownKey = useRef(key);
  shownKey.current = key;
  const [steps, setSteps] = useState(0);
  useEffect(() => {
    const step = () => {
      if ((window.history.state?.key ?? 'default') === shownKey.current) setSteps((count) => count + 1);
    };
    window.addEventListener('popstate', step);
    return () => window.removeEventListener('popstate', step);
  }, []);

  useEffect(() => {
    if (lastRun.current.key !== key) {
      lastRun.current = { key, pathname, samePage: lastRun.current.pathname === pathname, steps, step: false };
    } else if (lastRun.current.steps !== steps) {
      lastRun.current.steps = steps;
      lastRun.current.step = true;
    }
    const { samePage, step } = lastRun.current;
    const type = step ? 'POP' : navigationType;
    if (!movesReader(state, type, samePage)) return undefined;
    const id = fragmentId(hash);

    /**
     * Open the page at its beginning — but only when it IS another page,
     * and only when the reader was not restored to a place of their own.
     * POP is a back, a forward, or a reload: the browser restores the
     * position the reader left, and this must not throw that away.
     */
    const openAtTop = () => {
      if (samePage || type === 'POP') return;
      scrollToTop();
    };

    if (!id) {
      openAtTop();
      return undefined;
    }

    const fragmentDeadline = Date.now() + FRAGMENT_WINDOW_MS;
    let cancelLanding;
    /** @returns {boolean} whether the fragment target was found */
    const settle = () => {
      const target = typeof document === 'undefined' ? null : document.getElementById(id);
      // A target the page has not drawn yet, such as the footer held back
      // while the page loads (index.css), is not there to land on yet.
      if (!target || target.checkVisibility?.() === false) return false;
      const doc = target.ownerDocument;
      const land = () => {
        const current = doc.getElementById(id);
        if (!current) return;
        scrollToElement(current);
        focusFragmentTarget(current);
      };
      const fonts = doc.fonts;
      if (!fonts) {
        land();
        return true;
      }
      // A lazy route's fonts may only be requested once its layout is read.
      target.getBoundingClientRect();
      if (fonts.status !== 'loading') {
        land();
        return true;
      }
      const interactionEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusin'];
      const cancel = () => {
        cancelLanding = undefined;
        clearTimeout(deadline);
        scrollWatch.stop();
        for (const type of interactionEvents) doc.removeEventListener(type, cancel, true);
      };
      const scrollWatch = watchReaderScroll(cancel);
      const finish = () => {
        if (!cancelLanding) return;
        cancel();
        land();
      };
      const deadline = setTimeout(finish, Math.max(0, fragmentDeadline - Date.now()));
      cancelLanding = cancel;
      for (const type of interactionEvents) doc.addEventListener(type, cancel, { capture: true, passive: true });
      fonts.ready.then(finish);
      return true;
    };

    if (settle()) return () => cancelLanding?.();

    const ObserverType = globalThis.MutationObserver;
    // No observer, no waiting — the same rule the rest of the shell applies
    // to an absent API: the refinement does not happen, and the reader gets
    // the answer that is available now.
    if (typeof ObserverType !== 'function' || typeof document === 'undefined') {
      openAtTop();
      return undefined;
    }

    let closed = false;
    // A reader who scrolls, taps or types has chosen where to read; the
    // fragment no longer moves them, and the window ending does not either.
    const waitEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    const close = () => {
      closed = true;
      observer.disconnect();
      clearTimeout(timer);
      scrollWatch.stop();
      for (const type of waitEvents) document.removeEventListener(type, close, true);
    };
    const scrollWatch = watchReaderScroll(close);
    const observer = new ObserverType(() => {
      if (closed) return;
      scrollWatch.record();
      if (settle() || (opened && !pageLoads())) close();
    });
    let opened = false;
    const timer = setTimeout(() => {
      if (closed) return;
      if (!pageLoads()) close();
      openAtTop();
      // This move is the page's own, not the reader's.
      scrollWatch.record();
      opened = true;
    }, FRAGMENT_WINDOW_MS);
    observer.observe(document.documentElement, {
      childList: true, subtree: true, attributeFilter: ['data-live-data', 'data-page-load'],
    });
    for (const type of waitEvents) document.addEventListener(type, close, { capture: true, passive: true });

    // The next navigation cancels this one. A reader who has moved on is not
    // waiting for the previous page's fragment — and the key changes on
    // every navigation, so "the next one" includes a move within one page.
    return () => {
      cancelLanding?.();
      close();
    };
  }, [key, pathname, hash, state, navigationType, steps]);

  return null;
}
