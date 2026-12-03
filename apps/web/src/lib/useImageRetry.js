import { useCallback, useEffect, useRef, useState } from 'react';

/** How long a failed public image waits before its one retry (#1617). */
export const IMAGE_RETRY_DELAY_MS = 1000;

/**
 * One retry for a public image before the caller shows its fallback (#1617).
 * It stops a dropped connection or slow storage response from leaving a logo
 * on its fallback for the whole visit.
 * An <img> error cannot tell a 404 from a network error, so a deleted object
 * costs one extra request.
 *
 * The caller renders its <img> with `key={attempt}`. The first error waits
 * IMAGE_RETRY_DELAY_MS, then bumps `attempt`, so React remounts the element
 * and the browser requests the same address again. The address is never
 * changed, because a signed or tokened storage URL must stay byte-identical.
 * The second error sets `failed`. A new `src` starts again at attempt 0, so a
 * newly published logo gets its own try.
 *
 * @param {unknown} src the image address
 * @returns {{ failed: boolean, attempt: number, onError: () => void }}
 */
export function useImageRetry(src) {
  const [state, setState] = useState({ src, attempt: 0, failed: false });
  const timer = useRef(null);
  let current = state;
  if (state.src !== src) {
    // A new address replaces the stored state, so returning to an earlier
    // address starts fresh instead of restoring its failure.
    current = { src, attempt: 0, failed: false };
    setState(current);
  }

  // A new address drops the old one's pending retry; so does unmounting.
  useEffect(() => () => {
    clearTimeout(timer.current);
    timer.current = null;
  }, [src]);

  const { attempt } = current;
  const onError = useCallback(() => {
    if (timer.current !== null) return;
    if (attempt > 0) {
      setState({ src, attempt, failed: true });
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      setState({ src, attempt: 1, failed: false });
    }, IMAGE_RETRY_DELAY_MS);
  }, [src, attempt]);

  return { failed: current.failed, attempt, onError };
}
