import { useLayoutEffect } from 'react';

export default function useRestoreFocus(control) {
  useLayoutEffect(() => {
    const node = control.current;
    return () => {
      if (!node || document.activeElement !== node) return;
      queueMicrotask(() => {
        const active = document.activeElement;
        if (active !== document.body && document.contains(active)) return;
        const main = document.querySelector('main');
        (main?.querySelector('h1') || main?.querySelector('button:not([disabled]), a[href]') || main)?.focus();
      });
    };
  }, [control]);
}
