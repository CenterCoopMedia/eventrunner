import { useId, useState } from 'react';

/** A small text control that opens and closes the content under it. */
export default function TextDisclosure({ title, children, defaultOpen = false, className = '', titleClassName = '' }) {
  const [open, setOpen] = useState(defaultOpen);
  const contentId = useId();
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="flex">
        <button type="button" className={`inline-flex min-w-0 items-center gap-2xs text-left ${titleClassName}`} aria-expanded={open} aria-controls={contentId} onClick={() => setOpen((value) => !value)}>
          <span aria-hidden="true">{open ? '▾' : '▸'}</span>
          <span>{title}</span>
        </button>
      </div>
      <div id={contentId} hidden={!open}>{children}</div>
    </div>
  );
}
