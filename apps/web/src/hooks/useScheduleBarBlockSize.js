// The session-card schedule's bar height (#2055), written on its screen
// element as --schedule-bar-block-size: each large start time sticks under
// the bar, and a fragment target scrolls to just below it. The header's own
// height comes from the movement layer (--site-header-block, lib/siteMotion.js).
// A size observer only (lib/observeSize.js), no scroll listener; until the first measure the
// style sheet uses its fallback, which moves nothing on load.
import { useEffect } from 'react';
import { observeSize } from '../lib/observeSize.js';

// `target` is the screen element itself (a callback ref's state), so the
// observer attaches whenever it mounts, including after a live change turns
// the schedule on.
export function useScheduleBarBlockSize(target, enabled) {
  useEffect(() => {
    if (!enabled || !target) return undefined;
    // On a phone the bar steps aside (display: contents, size 0) and its
    // find row is what sticks, so the bar's size is the larger of the two.
    const elements = [target.querySelector('.schedule-bar'), target.querySelector('.schedule-bar__find')].filter(Boolean);
    const observer = observeSize(elements, () => {
      const sizes = elements.map((element) => Math.round(element.getBoundingClientRect().height));
      target.style.setProperty('--schedule-bar-block-size', `${Math.max(0, ...sizes)}px`);
    });
    return () => {
      observer.disconnect();
      target.style.removeProperty('--schedule-bar-block-size');
    };
  }, [target, enabled]);
}
