import { useCallback, useRef, useState } from 'react';

/**
 * A button with aria-expanded and a body that renders only while open. Escape
 * and close() return the focus to the button. Not <details>: a closed one
 * keeps VoiceOver on its hidden content.
 */
export default function useMenu() {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);
  const toggle = () => {
    // Safari does not focus a clicked button, and Escape needs the focus here.
    triggerRef.current?.focus();
    setOpen((was) => !was);
  };
  const onKeyDown = (event) => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    close();
  };
  return { open, setOpen, toggle, close, triggerRef, onKeyDown };
}
