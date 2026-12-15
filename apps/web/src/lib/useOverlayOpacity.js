import { useEffect, useState } from 'react';
import { watchMinimumOverlay } from './backgroundOverlay.js';

/**
 * The opacity of the surface-colored layer over a background image, for a
 * fade setting from 0 to 100. It starts opaque, which always reads at AA,
 * and drops to the fade setting once lib/backgroundOverlay.js has read the
 * colors `ref` draws with, while `active`.
 */
export function useOverlayOpacity(ref, fade, active) {
  const [minimum, setMinimum] = useState(1);
  useEffect(() => {
    const node = ref.current;
    if (!active || !node) return undefined;
    return watchMinimumOverlay(node, setMinimum);
  }, [ref, active]);
  return minimum + (1 - minimum) * (fade / 100);
}
