// The session-card schedule's bar height (#2055), written on its screen
// element as --schedule-bar-block-size: each large start time sticks under
// the bar, and a fragment target scrolls to just below it. The header's own
// height comes from the movement layer (--site-header-block, lib/siteMotion.js).
// A ResizeObserver only, no scroll listener; until the first measure the
// style sheet uses its fallback, which moves nothing on load.
import { useEffect } from 'react';

function blockSize(entry) {
  return Math.round(entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height);
}

// `target` is the screen element itself (a callback ref's state), so the
// observer attaches whenever it mounts, including after a live change turns
// the schedule on.
export function useScheduleBarBlockSize(target, enabled) {
  useEffect(() => {
    if (!enabled || !target || typeof ResizeObserver !== 'function') return undefined;
    // On a phone the bar steps aside (display: contents, size 0) and its
    // find row is what sticks, so the bar's size is the larger of the two.
    const elements = [target.querySelector('.schedule-bar'), target.querySelector('.schedule-bar__find')].filter(Boolean);
    const sizes = new Map();
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) sizes.set(entry.target, blockSize(entry));
      target.style.setProperty('--schedule-bar-block-size', `${Math.max(0, ...sizes.values())}px`);
    });
    for (const element of elements) observer.observe(element);
    return () => {
      observer.disconnect();
      target.style.removeProperty('--schedule-bar-block-size');
    };
  }, [target, enabled]);
}
