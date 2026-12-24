import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useShownWhenHeld } from '../editHoldContext.js';

/**
 * Sent from a field, bubbling, before something moves the focus to it (a
 * summary link, #2551). Each closed disclosure around the field opens at
 * once, so the field is visible when it takes the focus.
 */
export const REVEAL_FIELD_EVENT = 'admin-reveal-field';

/** Mounted fields keep their draft values; a server error reveals its section. */
export default function EditorDisclosure({ title, description, children, defaultOpen = false, reveal = false, headingLevel = 'h3', className = '' }) {
  const [chosen, setOpen] = useState(defaultOpen || reveal);
  const open = useShownWhenHeld(chosen);
  const [revealed, setRevealed] = useState(reveal);
  const contentId = useId();
  const contentRef = useRef(null);
  const Heading = headingLevel;
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return undefined;
    const reveal = () => flushSync(() => setOpen(true));
    content.addEventListener(REVEAL_FIELD_EVENT, reveal);
    return () => content.removeEventListener(REVEAL_FIELD_EVENT, reveal);
  }, []);
  // Open in the same render that brings the error, not one commit later in
  // an effect: no frame shows the error with its section shut. The reader
  // can still close it by hand while the error stands.
  if (reveal !== revealed) {
    setRevealed(reveal);
    if (reveal) setOpen(true);
  }
  return (
    <div className={`admin-editor-disclosure ${className}`} data-open={open}>
      <Heading>
        <button type="button" className="admin-editor-disclosure__toggle" aria-expanded={open} aria-controls={contentId} onClick={() => setOpen((value) => !value)}>
          <span className="admin-editor-disclosure__label"><span>{title}</span>{description ? <span className="admin-editor-disclosure__description">{description}</span> : null}</span>
          <span className="admin-editor-disclosure__indicator" aria-hidden="true">{open ? '−' : '+'}</span>
        </button>
      </Heading>
      <div ref={contentRef} id={contentId} hidden={!open} className="admin-editor-disclosure__content">{children}</div>
    </div>
  );
}
