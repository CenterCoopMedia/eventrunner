// Public-site motion (#2055), after the 2026 Summit site: sections and cards
// that settle in as they reach the screen, numbers that count up, a header
// that changes once the page scrolls, and specks that rest when no one can
// see them. The site turns it on with config/theme.movement, which the shell
// mirrors onto <html> as data-movement for the stylesheet; the shell starts
// this module only when movement is on.
//
// Five limits hold every part (design brief, owner update of Dec. 15, 2026):
//
// - Nothing is hidden before this module has seen it off screen. The
//   observer that reveals an element is the one that hides it, in the same
//   callback, so a page whose script or observer fails shows everything.
// - Nothing on the first screen waits: an element the reader can already
//   see is left alone.
// - Reduced motion runs none of it; the stylesheet draws the finished page.
// - Nothing listens to scroll or wheel input, or takes the focus.
// - Nothing waits on a timer: each step answers an observer or an event.
//
// The markers are attributes, so any page layout can opt in:
//   data-reveal         one element that settles in
//   data-reveal-group   a container whose element children settle in turn
//   data-count-up       a figure whose first number counts up once
//   data-specks         a layer of specks that pauses when off screen

import './siteMotion.css';

const REVEAL = '[data-reveal], [data-reveal-group] > *';
const MOTION_QUERY = '(prefers-reduced-motion: no-preference)';
/** The longest stagger a group spends, in steps; later children share it. */
const STAGGER_STEPS = 5;

function movementOn(doc) {
  const view = doc.defaultView;
  return Boolean(view?.matchMedia?.(MOTION_QUERY).matches)
    && typeof view.IntersectionObserver === 'function';
}

/**
 * The number a figure counts to, and how to print the numbers on the way.
 * Only the first run of digits counts; the rest of the text ("+", "%",
 * "attendees") stays as written.
 *
 * @param {string} text
 * @returns {{ target: number, decimals: number, format: (n: number) => string }|null}
 */
export function countUpPlan(text) {
  const match = /\d[\d,]*(?:\.\d+)?/.exec(text);
  if (!match) return null;
  const digits = match[0];
  const grouped = digits.includes(',');
  const decimals = digits.includes('.') ? digits.split('.')[1].length : 0;
  const target = Number(digits.replace(/,/g, ''));
  if (!Number.isFinite(target) || target === 0) return null;
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + digits.length);
  const format = (n) => {
    const fixed = n.toFixed(decimals);
    const [whole, part] = fixed.split('.');
    const shown = grouped ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : whole;
    return `${before}${shown}${part ? `.${part}` : ''}${after}`;
  };
  return { target, decimals, format };
}

/** The text node of a figure that holds its number, or null. */
function numberNode(element) {
  const walker = element.ownerDocument.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (/\d/.test(node.nodeValue)) return node;
  }
  return null;
}

/**
 * Count one figure up from zero to its printed value, easing out. The
 * printed value is restored at the end unless the page changed it meanwhile.
 * Returns a function that ends the count at once on the printed value.
 */
function countUp(element, duration) {
  const node = numberNode(element);
  const finalText = node?.nodeValue;
  const plan = finalText ? countUpPlan(finalText) : null;
  const view = element.ownerDocument.defaultView;
  if (!plan || !view.requestAnimationFrame) return () => {};
  let written = finalText;
  let start = null;
  let frame = 0;
  // Any write to the figure but the count's own is the page's: a live edit
  // can land on the very text the count last wrote, so the text alone
  // cannot tell them apart. The count's own records are taken as it writes.
  let rewritten = false;
  const observer = typeof view.MutationObserver === 'function'
    ? new view.MutationObserver(() => { rewritten = true; })
    : null;
  observer?.observe(node, { characterData: true });
  const write = (text) => {
    written = text;
    node.nodeValue = text;
    observer?.takeRecords();
  };
  const leftAlone = () => !rewritten && node.nodeValue === written;
  element.dataset.countUp = 'running';
  const finish = () => {
    if (frame) view.cancelAnimationFrame(frame);
    frame = 0;
    if (leftAlone()) write(finalText);
    observer?.disconnect();
    element.dataset.countUp = 'done';
  };
  const step = (now) => {
    frame = 0;
    if (!leftAlone()) { finish(); return; } // the page rewrote it; leave the new value
    start ??= now;
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - (1 - t) ** 3;
    write(t >= 1 ? finalText : plan.format(plan.target * eased));
    if (t < 1) frame = view.requestAnimationFrame(step);
    else finish();
  };
  frame = view.requestAnimationFrame(step);
  return finish;
}

/**
 * The sticky header is layout, not motion, so it is followed under reduced
 * motion too: its height keeps anchors from landing beneath it, and a line
 * at the top of the page that leaves the screen marks the page scrolled.
 * No scroll listener. Returns a stop function.
 *
 * @param {Element} root
 * @returns {() => void}
 */
function followHeader(root) {
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  const header = root.querySelector('#site-top');
  if (!header || !view) return () => {};
  const measure = (size) => root.style.setProperty('--site-header-block', `${Math.ceil(size ?? header.offsetHeight)}px`);
  let headerSize = null;
  if (typeof view.ResizeObserver === 'function') {
    headerSize = new view.ResizeObserver(([entry]) => measure(entry.borderBoxSize?.[0]?.blockSize));
    headerSize.observe(header);
  } else {
    measure();
  }
  let sentinel = null;
  let scrolled = null;
  if (typeof view.IntersectionObserver === 'function') {
    sentinel = doc.createElement('div');
    sentinel.setAttribute('aria-hidden', 'true');
    sentinel.dataset.scrollSentinel = '';
    // Out of the flow, so adding it moves nothing (a flex gap would).
    sentinel.style.cssText = 'position:absolute;inset-block-start:0;inline-size:1px;block-size:1px;pointer-events:none';
    header.before(sentinel);
    scrolled = new view.IntersectionObserver(([entry]) => {
      root.toggleAttribute('data-scrolled', !entry.isIntersecting);
    });
    scrolled.observe(sentinel);
  }
  return () => {
    headerSize?.disconnect();
    scrolled?.disconnect();
    sentinel?.remove();
    root.removeAttribute('data-scrolled');
    root.style.removeProperty('--site-header-block');
  };
}

/**
 * Start the motion inside one scope: the element that carries
 * data-movement, which is <html> on a site and the proof frame in the
 * Branding preview. Returns a stop function. Under reduced motion, or
 * without an observer, it follows only the header.
 *
 * @param {Element} root
 * @returns {() => void}
 */
export function startSiteMotion(root) {
  const doc = root?.ownerDocument;
  if (!doc) return () => {};
  const stopHeader = followHeader(root);
  if (!movementOn(doc)) return stopHeader;
  const view = doc.defaultView;
  const seen = new WeakSet();
  const countDuration = () => (root.dataset.movement === 'lively' ? 1600 : 1100);
  const counting = new Set();

  const reveals = new view.IntersectionObserver((entries) => {
    let order = 0;
    for (const entry of entries) {
      const element = entry.target;
      if (entry.isIntersecting) {
        reveals.unobserve(element);
        if (element.dataset.revealState !== 'waiting') continue; // first screen: never hidden
        const step = element.parentElement?.hasAttribute('data-reveal-group') ? Math.min(order, STAGGER_STEPS) : 0;
        order += 1;
        element.style.setProperty('--reveal-step', String(step));
        element.dataset.revealState = 'shown';
      } else if (!element.dataset.revealState) {
        // The margin starts the reveal a little inside the screen, so an
        // element in that strip is on screen: it stays as it is. Only one
        // wholly off screen waits.
        const box = entry.boundingClientRect;
        if (box.top >= view.innerHeight || box.bottom <= 0) element.dataset.revealState = 'waiting';
        else reveals.unobserve(element);
      }
    }
  }, { rootMargin: '0px 0px -8% 0px' });

  const counts = new view.IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      counts.unobserve(entry.target);
      counting.add(countUp(entry.target, countDuration()));
    }
  }, { threshold: 0.6 });

  const specks = new view.IntersectionObserver((entries) => {
    for (const entry of entries) entry.target.toggleAttribute('data-specks-offscreen', !entry.isIntersecting);
  });

  const scan = () => {
    for (const element of root.querySelectorAll(REVEAL)) {
      if (seen.has(element)) continue;
      seen.add(element);
      reveals.observe(element);
    }
    for (const element of root.querySelectorAll('[data-count-up]')) {
      if (seen.has(element)) continue;
      seen.add(element);
      counts.observe(element);
    }
    for (const element of root.querySelectorAll('[data-specks]')) {
      if (seen.has(element)) continue;
      seen.add(element);
      specks.observe(element);
    }
  };

  const hidden = () => root.toggleAttribute('data-page-hidden', doc.visibilityState === 'hidden');
  doc.addEventListener('visibilitychange', hidden);
  hidden();

  // Pages fill in after their data arrives, so new markers are picked up
  // as they land.
  let frame = 0;
  const mutations = new view.MutationObserver(() => {
    if (frame) return;
    frame = view.requestAnimationFrame(() => { frame = 0; scan(); });
  });
  mutations.observe(root, { childList: true, subtree: true });
  scan();

  // A reader who turns on reduced motion mid-visit gets the finished page.
  let stopped = false;
  const motionQuery = view.matchMedia(MOTION_QUERY);
  const preference = (event) => { if (!event.matches) stopMotion(); };
  motionQuery.addEventListener?.('change', preference);

  const stopMotion = () => {
    if (stopped) return;
    stopped = true;
    motionQuery.removeEventListener?.('change', preference);
    for (const finish of counting) finish();
    counting.clear();
    mutations.disconnect();
    if (frame) view.cancelAnimationFrame(frame);
    reveals.disconnect();
    counts.disconnect();
    specks.disconnect();
    doc.removeEventListener('visibilitychange', hidden);
    root.removeAttribute('data-page-hidden');
    for (const element of root.querySelectorAll('[data-reveal-state]')) delete element.dataset.revealState;
  };
  return () => {
    stopMotion();
    stopHeader();
  };
}

