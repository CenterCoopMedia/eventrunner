import { useEffect, useId, useRef } from 'react';
import BusyLabel, { COUNT_STALLED_WORDS, useBusyLate } from '../../components/BusyLabel.jsx';
import { dangerButtonClass, Notice, primaryButtonClass, secondaryButtonClass } from './formControls.jsx';
import './ticketingConfirmation.css';

function tabStops(dialog) {
  return Array.from(dialog.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).filter((control) => {
    if (control.tabIndex < 0 || control.matches(':disabled, input[type="hidden"]') || control.closest('[hidden], [inert]')) return false;
    for (let element = control; element && element !== dialog; element = element.parentElement) {
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    }
    return true;
  });
}

/**
 * Action-time confirmation keeps keyboard focus inside and returns it to its
 * opener. `busyLabel` names the work the confirm button is doing; there is no
 * default, so every caller says what it does. `measured` work states its own
 * count in `busyLabel` ("Issuing batch 2 of 5…"), so the count stays on the
 * button and never gives way to late words. The same count shows in a
 * progress line under the body, which a screen reader hears as it changes;
 * the line is in place from the dialog's opening so its first words are heard.
 * A count that stays the same for ten seconds adds the shared stall words;
 * the next count, the end of the work or a failure takes them away.
 */
export default function TicketingConfirmation({ title, children, confirmLabel, onConfirm, onClose, busy, error, destructive = false, busyLabel, measured = false }) {
  const stalled = useBusyLate(measured && busy ? busyLabel : false);
  const dialogRef = useRef(null);
  const headingRef = useRef(null);
  const headingId = useId();
  const bodyId = useId();
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    dialog.showModal();
    headingRef.current?.focus();
    return () => {
      dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  const wrapTab = (event) => {
    if (event.defaultPrevented || event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    const controls = tabStops(dialogRef.current);
    const first = controls[0];
    const last = controls[controls.length - 1];
    const active = document.activeElement;
    // Native showModal keeps the background inert. Explicit boundary wrapping
    // also prevents the browser from moving Tab focus out of the document.
    if (event.shiftKey && (active === first || active === headingRef.current)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  // The submit and the cancel (Escape) stop here: React bubbles a portal's
  // events to the opener's React parents, and a dialog opened from inside a
  // page form or a side panel must not submit the form or close the panel.
  return (
    <dialog ref={dialogRef} className="ticketing-confirmation w-full max-w-2xl rounded-admin-panel border-admin-strong border-admin-rule-strong bg-admin-ground-raised p-md font-admin-ui text-admin-base text-admin-ink" aria-labelledby={headingId} aria-describedby={bodyId} onKeyDown={wrapTab} onCancel={(event) => { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); }}>
      <form className="space-y-md" onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); if (!busy) onConfirm(); }}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-admin-xl font-bold">{title}</h2>
        <div id={bodyId} className="space-y-sm">{children}</div>
        {measured ? <p role="status" aria-atomic="true" className="text-admin-sm text-admin-ink">{busy ? `${busyLabel}${stalled ? ` ${COUNT_STALLED_WORDS} You can keep waiting.` : ''}` : ''}</p> : null}
        {error ? <Notice tone="error" message={error} /> : null}
        <div className="flex flex-wrap gap-sm">
          <button type="submit" className={destructive ? dangerButtonClass : primaryButtonClass} aria-busy={busy} aria-disabled={busy}><BusyLabel busy={busy} measured={measured} pending={busyLabel}>{confirmLabel}</BusyLabel></button>
          <button type="button" className={secondaryButtonClass} aria-disabled={busy} onClick={() => { if (!busy) onClose(); }}>Go back</button>
        </div>
      </form>
    </dialog>
  );
}
