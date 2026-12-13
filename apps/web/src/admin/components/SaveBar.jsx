import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useEditHoldCanSave } from '../editHoldContext.js';
import './saveBar.css';

/**
 * Place a floating bar (`admin-save-bar`): lined up with the workspace,
 * whatever the rail beside it does, and its height given to the page as
 * `heightVar`, so on a phone toasts and the work stay clear of it.
 *
 * A bar in a hidden part of the page (a Branding task not on screen) has no
 * box. It neither sets the height nor clears one, so a bar on screen that
 * shares `heightVar` keeps its own (#1910).
 */
export function useFloatingBar(barRef, shown, heightVar) {
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!shown || !bar || typeof ResizeObserver === 'undefined') return undefined;
    const root = bar.ownerDocument.documentElement;
    const work = bar.ownerDocument.getElementById('admin-content');
    let placed = false;
    const place = () => {
      if (bar.getClientRects().length === 0) {
        if (placed) root.style.removeProperty(heightVar);
        placed = false;
        return;
      }
      if (work) bar.style.setProperty('--admin-save-bar-start', `${work.getBoundingClientRect().left}px`);
      root.style.setProperty(heightVar, `${bar.offsetHeight}px`);
      placed = true;
    };
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    if (work) observer.observe(work);
    place();
    return () => {
      observer.disconnect();
      if (placed) root.style.removeProperty(heightVar);
    };
  }, [barRef, shown, heightVar]);
}

/**
 * The contextual save bar of a page that saves explicitly (settings). It
 * shows while there are unsaved changes, over the page header on a wide
 * screen and along the bottom on a phone. Over the header it takes no room;
 * on a phone the page keeps its height free below the work (saveBar.css).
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
  // While another editor holds the record, this tab cannot save, and the
  // hold bar (editHold.jsx) takes this place to say why.
  const canSave = useEditHoldCanSave();
  const shown = count > 0 && canSave;
  useFloatingBar(barRef, shown, '--admin-save-bar-height');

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
