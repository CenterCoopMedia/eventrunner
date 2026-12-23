import { useEffect, useRef, useState } from 'react';
import BusyLabel from '../../components/BusyLabel.jsx';
import { secondaryButtonClass } from './formControls.jsx';

/**
 * Send one failed email again. An email that may have arrived asks first,
 * because the answer decides whether the person can get two.
 *
 * @param {{ to: string, mayHaveArrived: boolean, busy: boolean, disabled: boolean,
 *           onSend: (confirmed: boolean) => Promise<void> }} props
 *   `onSend` moves the focus to its result, because this control can leave
 *   with the answer.
 */
export default function SendAgain({ to, mayHaveArrived, busy, disabled, onSend }) {
  const [asking, setAsking] = useState(false);
  const question = useRef(null);
  const trigger = useRef(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (asking) question.current?.focus();
    else if (wasAsking.current) trigger.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  const send = async () => {
    await onSend(true);
    // The page has moved the focus to the result.
    wasAsking.current = false;
    setAsking(false);
  };
  const button = (label, onClick) => (
    <button ref={trigger} type="button" className={secondaryButtonClass} aria-label={`${label} to ${to}`} disabled={disabled} aria-busy={busy || undefined} onClick={onClick}>
      <BusyLabel busy={busy} pending="Sending the email…">{label}</BusyLabel>
    </button>
  );
  if (!mayHaveArrived) return button('Send again', () => onSend(false));
  if (!asking) return button('Send again', () => setAsking(true));
  return (
    <span role="group" className="flex flex-col items-start gap-xs whitespace-normal">
      <span ref={question} tabIndex={-1} className="text-admin-sm text-admin-ink">
        The first email to {to} may have arrived. If you send it again, they can get it twice.
      </span>
      <span className="flex flex-wrap gap-xs">
        {button('Send it again', send)}
        <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => setAsking(false)}>Do not send</button>
      </span>
    </span>
  );
}
