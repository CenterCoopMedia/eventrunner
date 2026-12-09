import { useCallback, useLayoutEffect, useRef } from 'react';

/** A newer read owns the result as soon as it starts. */
export default function useLatestRead(scope) {
  const active = useRef(null);

  useLayoutEffect(() => {
    active.current = { scope, sequence: 0 };
    return () => { active.current = null; };
  }, [scope]);

  return useCallback(() => {
    const reads = active.current;
    if (!reads || reads.scope !== scope) return null;
    const sequence = ++reads.sequence;
    return () => active.current === reads && sequence === reads.sequence;
  }, [scope]);
}
