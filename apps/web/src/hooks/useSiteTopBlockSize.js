// Sizes the session-card schedule sticks by (#2055), written on its screen
// element: --site-top-block-size, the site header's height, and
// --schedule-bar-block-size, the filter bar's. The bar sticks under the
// header, each large start time sticks under the bar, and a fragment
// target scrolls to just below both. ResizeObservers
// only, no scroll listener; the style sheet uses the header's size only
// where the header sticks ([data-movement]). Until the first measure the
// sticks use their fallbacks, which moves nothing on load.
import { useEffect } from 'react';

function blockSize(entry) {
  return Math.round(entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height);
}

// `target` is the screen element itself (a callback ref's state), so the
// observers attach whenever it mounts, including after a live change
// turns the schedule on.
export function useSiteTopBlockSize(target, enabled) {
  useEffect(() => {
    if (!enabled || !target || typeof ResizeObserver !== 'function') return undefined;
    // On a phone the bar steps aside (display: contents, size 0) and its
    // find row is what sticks, so the bar's size is the larger of the two.
    const sources = [
      ['--site-top-block-size', target.ownerDocument.getElementById('site-top')],
      ['--schedule-bar-block-size', target.querySelector('.schedule-bar')],
      ['--schedule-bar-block-size', target.querySelector('.schedule-bar__find')],
    ].filter(([, element]) => element);
    const sizes = new Map();
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) sizes.set(entry.target, blockSize(entry));
      for (const name of new Set(sources.map(([key]) => key))) {
        const size = Math.max(0, ...sources.filter(([key]) => key === name).map(([, element]) => sizes.get(element) ?? 0));
        target.style.setProperty(name, `${size}px`);
      }
    });
    for (const [, element] of sources) observer.observe(element);
    return () => {
      observer.disconnect();
      for (const [name] of sources) target.style.removeProperty(name);
    };
  }, [target, enabled]);
}
