import { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import AdminIconControl from './AdminIconControl.jsx';
import { ghostButtonClass } from './formControls.jsx';
import useModalDialog, { wrapModalTab } from './useModalDialog.js';
import './sidePanel.css';
import { EditHoldBar, EditHoldFields, EditHoldStatus, useEditHold } from '../editHold.jsx';

/**
 * A record opened beside its list: a modal dialog docked to the right, and
 * the whole screen on a phone. The head holds the title, an optional status
 * line and menu, and Close; the body scrolls and the footer stays put.
 * Escape, Close and a click on the dimmed page all call `onClose`, unless
 * `busy` holds the panel open while a write finishes. Mount it to open it.
 *
 * @param {{
 *   title: import('react').ReactNode,
 *   status?: import('react').ReactNode,
 *   menu?: import('react').ReactNode,
 *   footer?: import('react').ReactNode,
 *   onClose: () => void,
 *   busy?: boolean,
 *   initialFocusRef?: import('react').RefObject<HTMLElement>,
 *   returnFocusRef?: import('react').RefObject<HTMLElement>,
 *   holdKey?: string|null,
 *   children: import('react').ReactNode,
 * }} props
 */
export default function SidePanel({ title, status, menu, footer, onClose, busy = false, initialFocusRef, returnFocusRef, holdKey = null, children }) {
  const hold = useEditHold(holdKey);
  const headingId = useId();
  const panelRef = useRef(null);
  useModalDialog(panelRef, { initialFocusRef, returnFocusRef });
  const close = () => { if (!busy) onClose(); };
  // Where the press began: a drag from inside the record that ends on the
  // dimmed page clicks the dialog too, and must not close it.
  const pressedOutside = useRef(false);

  return createPortal(
    <div className="admin-room">
      <dialog
        ref={panelRef}
        aria-labelledby={headingId}
        tabIndex={-1}
        className="admin-side-panel font-admin-ui text-admin-base text-admin-ink"
        onKeyDown={wrapModalTab}
        onSubmit={(event) => event.stopPropagation()}
        onCancel={(event) => { event.preventDefault(); event.stopPropagation(); close(); }}
        // The dialog box fills the panel, so a press on the dialog itself is
        // a press on the dimmed page beside it.
        onPointerDown={(event) => { pressedOutside.current = event.target === panelRef.current; }}
        onClick={(event) => {
          if (event.target === panelRef.current && pressedOutside.current) close();
          pressedOutside.current = false;
        }}
      >
        <div className="admin-side-panel__box">
          <header className="admin-side-panel__head">
            <div className="min-w-0">
              <h2 id={headingId} className="admin-side-panel__title">{title}</h2>
              {status ? <div className="text-admin-sm text-admin-ink-secondary">{status}</div> : null}
            </div>
            <div className="flex shrink-0 items-center gap-3xs">
              {menu}
              <AdminIconControl label="Close" icon="close" onClick={close} disabled={busy}
                className={`${ghostButtonClass} min-w-[var(--admin-control-height)]`} />
            </div>
          </header>
          <div className="admin-side-panel__body">
            <EditHoldStatus hold={hold} />
            <EditHoldFields hold={hold}>{children}</EditHoldFields>
          </div>
          {/* While this tab cannot save, the hold bar takes the footer's
              place; Close in the head still closes. A holder who is asked
              for the record sees the bar above their footer. */}
          {hold.barred ? <footer className="admin-side-panel__foot admin-side-panel__foot--hold"><EditHoldBar hold={hold} placement="panel" /></footer> : null}
          {footer && hold.canSave ? <footer className="admin-side-panel__foot">{footer}</footer> : null}
        </div>
      </dialog>
    </div>,
    document.body,
  );
}
