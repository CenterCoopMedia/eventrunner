import { useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useEditHoldCanSave } from '../editHoldContext.js';
import { useMountedElement } from '../../lib/useMountedElement.js';
import './saveBar.css';

// The height each floating bar on screen gives its variable, per document.
const barHeights = new WeakMap();

const inPageOrder = (a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

/** Record `bar`'s height for `heightVar` (null when it has no box) and set
 * the variable, or clear it when no bar is on screen. Bars that do not
 * stack share one place, so the variable is the tallest. Bars that stack
 * (`stack`) sit one after another in page order, away from the edge they
 * float on (down from the top, or up from the bottom on a phone): each is
 * given the heights of the bars before it as `--admin-float-offset`, and the
 * variable is their total (#2071). A bar never moves for one after it in
 * the page. */
function giveHeight(root, heightVar, bar, height, stack) {
  let byVar = barHeights.get(root);
  if (!byVar) barHeights.set(root, (byVar = new Map()));
  let bars = byVar.get(heightVar);
  if (!bars) byVar.set(heightVar, (bars = new Map()));
  if (height === null) bars.delete(bar);
  else bars.set(bar, height);
  let total = 0;
  if (stack) {
    if (height === null) bar.style.removeProperty('--admin-float-offset');
    for (const each of [...bars.keys()].sort(inPageOrder)) {
      each.style.setProperty('--admin-float-offset', `${total}px`);
      total += bars.get(each);
    }
  }
  if (bars.size === 0) root.style.removeProperty(heightVar);
  else root.style.setProperty(heightVar, `${stack ? total : Math.max(...bars.values())}px`);
}

/**
 * Place a floating bar (`admin-save-bar`): lined up with the workspace,
 * whatever the rail beside it does, and its height given to the page as
 * `heightVar`, so on a phone toasts and the work stay clear of it.
 *
 * Bars that share `heightVar` each give their own height and the tallest on
 * screen wins; with `stack`, they sit one after another and give their total
 * instead, so two edit holds on one page do not cover each other (#2071). A
 * bar in a hidden part of the page (a Branding task not on screen) has no box
 * and gives none, so it cannot zero or clear the height of a bar that is on
 * screen (#1910). The bar is placed when it mounts, even when that is after
 * it became shown (useMountedElement).
 */
export function useFloatingBar(barRef, shown, heightVar, { stack = false } = {}) {
  const bar = useMountedElement(barRef);
  useLayoutEffect(() => {
    if (!shown || !bar || typeof ResizeObserver === 'undefined') return undefined;
    const root = bar.ownerDocument.documentElement;
    const work = bar.ownerDocument.getElementById('admin-content');
    const place = () => {
      const onScreen = bar.getClientRects().length > 0;
      if (onScreen && work) bar.style.setProperty('--admin-save-bar-start', `${work.getBoundingClientRect().left}px`);
      giveHeight(root, heightVar, bar, onScreen ? bar.offsetHeight : null, stack);
    };
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    if (work) observer.observe(work);
    place();
    return () => {
      observer.disconnect();
      giveHeight(root, heightVar, bar, null, stack);
    };
  }, [bar, shown, heightVar, stack]);
}

/**
 * The contextual save bar of a page that saves explicitly (settings). It
 * shows while there are unsaved changes, over the page header on a wide
 * screen and along the bottom on a phone. Over the header it takes no room;
 * on a phone the page keeps its height free below the work (saveBar.css).
 * Save changes submits `form` when given, so the form's own checks run.
 *
 * Every page with this bar writes the live settings when it saves (event,
 * coming-soon page, features, badges, pitch call, registration form); none
 * keeps a draft. So the bar says beside the button, on every screen width,
 * that saving updates the live site, and the button names that line as its
 * description (#2002). Content editors keep drafts and do not use this bar.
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
  const liveId = useId();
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
          <span id={liveId} className="admin-save-bar__live"> Saving updates the live site.</span>
        </p>
        <div className="admin-save-bar__actions">
          <button type="button" className="admin-save-bar__button" onClick={onDiscard} disabled={busy}>Discard</button>
          <button
            type={form ? 'submit' : 'button'}
            form={form}
            className="admin-save-bar__button admin-save-bar__button--save"
            aria-describedby={liveId}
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
