import { useCallback, useRef, useState } from 'react';

// A menu that Escape closes: a button with aria-expanded opens a body
// that renders only while open, and Escape or close() returns focus to the
// button. Use it instead of <details>. VoiceOver can read inside the open body
// while focus stays on the button. After Escape it reads the button's
// collapsed state only when the button carries aria-expanded and the body has
// left the page. A closed <details> keeps VoiceOver on its hidden content
// (#1928).
export function useMenu(initialOpen = false) {
  const [open, setOpen] = useState(initialOpen);
  const triggerRef = useRef(null);
  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);
  const onKeyDown = (event) => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    close();
  };
  return { open, setOpen, triggerRef, close, onKeyDown };
}
