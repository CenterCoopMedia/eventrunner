import { forwardRef, useEffect, useState } from 'react';

/** A busy control says the work is late after ten seconds, like LoadingState. */
export const LATE_AFTER = 10000;

/** "Sending…" becomes "Still sending…". */
export function lateWords(pending) {
  return `Still ${pending.charAt(0).toLowerCase()}${pending.slice(1)}`;
}

/** True once `busy` has held for LATE_AFTER; false again the moment it ends. */
export function useLate(busy) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!busy) return undefined;
    const timer = setTimeout(() => setLate(true), LATE_AFTER);
    return () => clearTimeout(timer);
  }, [busy]);
  return Boolean(busy) && late;
}

/**
 * A button that runs a request. While `busy` it stays focusable (aria-disabled,
 * never `disabled`, which drops keyboard focus), exposes aria-busy, refuses a
 * second press (a submit button does not submit its form again), and shows
 * `pending` ("Sending…"). Past ten seconds it says the work is still going,
 * and the status line beside it, in place from the press, announces that once.
 */
const BusyButton = forwardRef(function BusyButton({ busy = false, pending, onClick, children, className = 'button', type = 'button', ...props }, ref) {
  const late = useLate(busy);
  function press(event) {
    if (busy) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  }
  const words = late ? lateWords(pending) : pending;
  return (
    <>
      <button {...props} ref={ref} type={type} className={className} aria-busy={busy || undefined}
        aria-disabled={busy || undefined} onClick={press}>
        {busy ? words : children}
      </button>
      {busy ? <span className="visually-hidden" role="status">{late ? `${words.replace(/…$/, '.')} This is taking longer than usual.` : ''}</span> : null}
    </>
  );
});

export default BusyButton;
