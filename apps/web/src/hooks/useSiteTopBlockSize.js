// Sizes the session-card schedule sticks by (#2055), written on its screen
// element: --site-top-block-size, the site header's height, and
// --schedule-bar-block-size, the filter bar's. The bar sticks under the
// header, and each large start time sticks under the bar. ResizeObservers
// only, no scroll listener; the style sheet uses the header's size only
// where the header sticks ([data-movement]). Until the first measure the
// sticks use their fallbacks, which moves nothing on load.
import { useEffect } from 'react';

function blockSize(entry) {
  return Math.round(entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height);
}

export function useSiteTopBlockSize(ref, enabled) {
  useEffect(() => {
    const target = ref.current;
    if (!enabled || !target || typeof ResizeObserver !== 'function') return undefined;
    const sources = [
      ['--site-top-block-size', target.ownerDocument.getElementById('site-top')],
      ['--schedule-bar-block-size', target.querySelector('.schedule-bar')],
    ].filter(([, element]) => element);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const [name] = sources.find(([, element]) => element === entry.target);
        target.style.setProperty(name, `${blockSize(entry)}px`);
      }
    });
    for (const [, element] of sources) observer.observe(element);
    return () => {
      observer.disconnect();
      for (const [name] of sources) target.style.removeProperty(name);
    };
  }, [ref, enabled]);
}
