import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import BusyLabel from '../../components/BusyLabel.jsx';
import './saveBar.css';

/**
 * The contextual save bar of a page that saves explicitly (settings). It
 * shows while there are unsaved changes, over the page header on a wide
 * screen and along the bottom on a phone, and takes no room from the page.
 * Save changes submits `form` when given, so the form's own checks run.
 *
 * @param {{
 *   count: number,
 *   where?: string,
 *   form?: string,
 *   onSave?: () => void,
 *   onDiscard: () => void,
 *   busy?: boolean,
 * }} props
 */
export default function SaveBar({ count, where, form, onSave, onDiscard, busy = false }) {
  const barRef = useRef(null);
  const shown = count > 0;

  // Line the bar up with the workspace, whatever the rail beside it does.
  useLayoutEffect(() => {
    const bar = barRef.current;
    const work = bar?.ownerDocument.getElementById('admin-content');
    if (!bar || !work || typeof ResizeObserver === 'undefined') return undefined;
    const place = () => bar.style.setProperty('--admin-save-bar-start', `${work.getBoundingClientRect().left}px`);
    const observer = new ResizeObserver(place);
    observer.observe(work);
    place();
    return () => observer.disconnect();
  }, [shown]);

  if (!shown) return null;
  return createPortal(
    <div className="admin-room">
      <div ref={barRef} role="region" aria-label="Unsaved changes" className="admin-save-bar font-admin-ui">
        <p className="admin-save-bar__count">
          <b>{count === 1 ? '1 unsaved change' : `${count} unsaved changes`}</b>
          {where ? <span className="admin-save-bar__where"> {where}</span> : null}
        </p>
        <div className="admin-save-bar__actions">
          <button type="button" className="admin-save-bar__button" onClick={onDiscard} disabled={busy}>Discard</button>
          <button
            type={form ? 'submit' : 'button'}
            form={form}
            className="admin-save-bar__button admin-save-bar__button--save"
            aria-disabled={busy || undefined}
            // Stays focusable while busy, so focus never drops from the pressed button.
            onClick={(event) => {
              if (busy) event.preventDefault();
              else if (!form) onSave?.();
            }}
          >
            <BusyLabel busy={busy} pending="Saving your changes…">Save changes</BusyLabel>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
