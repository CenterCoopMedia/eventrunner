import { useEffect, useState } from 'react';

/**
 * The opacity of the surface-colored layer over a background image, for a
 * fade setting from 0 to 100. It starts opaque, which always reads at AA,
 * and drops to the fade setting once lib/backgroundOverlay.js has read the
 * colors `ref` draws with. That module loads only while `active`, so a
 * page without a background image does not fetch it.
 */
export function useOverlayOpacity(ref, fade, active) {
  const [minimum, setMinimum] = useState(1);
  useEffect(() => {
    const node = ref.current;
    if (!active || !node) return undefined;
    let stop = null;
    let cancelled = false;
    import('./backgroundOverlay.js').then(({ watchMinimumOverlay }) => {
      if (!cancelled) stop = watchMinimumOverlay(node, setMinimum);
    }, () => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [ref, active]);
  return minimum + (1 - minimum) * (fade / 100);
}
