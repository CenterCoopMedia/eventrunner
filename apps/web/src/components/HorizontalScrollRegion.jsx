import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { observeSize } from '../lib/observeSize.js';

export function hasHorizontalOverflow(node) {
  return Boolean(node) && node.scrollWidth > node.clientWidth;
}

export default function HorizontalScrollRegion({
  label,
  className = '',
  children,
  ...props
}) {
  const regionRef = useRef(null);
  const [overflowing, setOverflowing] = useState(false);

  const measure = useCallback(() => {
    const next = hasHorizontalOverflow(regionRef.current);
    setOverflowing((current) => (current === next ? current : next));
  }, []);

  // Content can change without replacing this component. Measure after each
  // render, then keep the answer current as layout and descendants change.
  useLayoutEffect(() => {
    measure();
  });

  useLayoutEffect(() => {
    const node = regionRef.current;
    if (!node) return undefined;

    const resizeObserver = observeSize([], measure);
    const observeContent = () => {
      resizeObserver.observe(node);
      resizeObserver.observe(node.firstElementChild);
    };
    observeContent();

    const MutationObserverType = globalThis.MutationObserver;
    const mutationObserver =
      typeof MutationObserverType === 'function'
        ? new MutationObserverType(() => {
            observeContent();
            measure();
          })
        : null;
    mutationObserver?.observe(node, {
      characterData: true,
      childList: true,
      subtree: true,
    });

    return () => {
      resizeObserver.disconnect();
      mutationObserver?.disconnect();
    };
  }, [measure]);

  return (
    <div
      {...props}
      ref={regionRef}
      className={['horizontal-scroll-region', className].filter(Boolean).join(' ')}
      data-scroll-label={label}
      tabIndex={overflowing ? 0 : undefined}
      role={overflowing ? 'region' : undefined}
      aria-label={overflowing ? label : undefined}
    >
      {children}
    </div>
  );
}
