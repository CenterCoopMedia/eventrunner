import { plannerMessage } from '../plannerErrors.js';
import { useRef, useState } from 'react';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import { addOnLabel, formatTicketTime, ticketArrivals } from '../../lib/ticketingDetails.js';
import { StatusBadge } from './adminChrome.jsx';
import { Notice, Panel, primaryButtonClass, secondaryButtonClass, TextAreaField, TextField } from './formControls.jsx';
import TicketingConfirmation from './TicketingConfirmation.jsx';

const RESULT_MESSAGES = {
  checked_in: 'Checked in. Admit this attendee.',
  already_checked_in: 'This attendee is already checked in for this event day.',
  invalid: 'Do not admit. This ticket is invalid, canceled, refunded, or unavailable.',
  corrected: 'Check-in corrected. The ticket can be checked in again if it remains valid.',
};

export default function StripeCheckInPanel({ call, isOperator, timezone, onChanged }) {
  const [ticketId, setTicketId] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [correction, setCorrection] = useState(null);
  const [reason, setReason] = useState('');
  const busyRef = useRef(false);
  const formRef = useRef(null);
  // Each refused check-in moves focus to the ticket code (issue #2020).
  const [refusedCheck, setRefusedCheck] = useState(0);
  useFocusFirstError(formRef, refusedCheck);
  async function check(action = 'checkIn') {
    if (busyRef.current) return;
    if (!ticketId.trim() || (action === 'undo' && !reason.trim())) {
      setError(action === 'undo' ? 'Enter a reason for the check-in correction.' : 'Enter or scan the ticket code.');
      if (action !== 'undo') setRefusedCheck((count) => count + 1);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await call('ticketingCheckIn', { ticketId: action === 'undo' ? correction.externalId || correction.id : ticketId.trim(), action, ...(action === 'undo' ? { reason: reason.trim(), confirmed: true, expectedVersion: correction.confirmationVersion } : {}) });
      setResult(response);
      setCorrection(null);
      setReason('');
      onChanged();
      if (action === 'checkIn') formRef.current?.querySelector('input')?.select();
    } catch (err) { setError(plannerMessage(err.message)); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return <Panel help="Scan or enter a ticket code to check in an attendee." title="Online check-in" description="Scan or enter a ticket code to check in an attendee.">
    <form ref={formRef} className="space-y-sm" onSubmit={(event) => { event.preventDefault(); check(); }}>
      <TextField help="Scan or enter the code on the attendee’s ticket to record their arrival." label="Ticket code for check-in" value={ticketId} autoComplete="off" autoCapitalize="none" spellCheck={false} error={error && !correction && !ticketId.trim() ? error : undefined} onChange={(value) => { setTicketId(value); setResult(null); }} />
      <button type="submit" className={primaryButtonClass} aria-busy={busy} aria-disabled={busy}>{busy ? 'Checking ticket…' : 'Check in attendee'}</button>
    </form>
    {error && !correction ? <div className="mt-sm"><Notice tone="error" message={error} /></div> : null}
    {result ? <div className="mt-md space-y-sm">
      <Notice tone={result.result === 'invalid' ? 'error' : result.result === 'already_checked_in' ? 'caution' : 'ok'} message={RESULT_MESSAGES[result.result] || 'Check the ticket status before admitting this attendee.'} />
      {result.ticket ? <div className="space-y-xs">
        <p className="wrap-anywhere text-admin-base font-bold">{result.ticket.firstName} {result.ticket.lastName} · {result.ticket.ticketClass}</p>
        <p className="wrap-anywhere font-admin-data text-admin-sm">{result.ticket.externalId || result.ticket.id}</p>
        {result.ticket.addOns?.length ? <div className="flex flex-wrap items-center gap-xs">
          <span className="text-admin-sm font-semibold">Add-ons</span>
          <ul className="flex flex-wrap gap-xs">{result.ticket.addOns.map((addOn) => <li key={addOn.id}><StatusBadge tone={addOn.status === 'valid' ? 'ok' : 'caution'}>{addOnLabel(addOn)}</StatusBadge></li>)}</ul>
        </div> : null}
        {ticketArrivals(result.ticket).map((at) => <p key={at} className="font-admin-data text-admin-sm">Checked in {formatTicketTime(at, timezone)}.</p>)}
        {isOperator && result.ticket.checkedInAt ? <button type="button" className={secondaryButtonClass} onClick={() => { setCorrection({ ...result.ticket }); setReason(''); setError(''); }}>Undo check-in</button> : null}
      </div> : null}
    </div> : null}
    {correction ? <TicketingConfirmation title="Undo this check-in?" confirmLabel="Undo recorded check-in" busyLabel="Undoing the check-in…" destructive busy={busy} error={error} onClose={() => setCorrection(null)} onConfirm={() => check('undo')}>
      <p>{correction.firstName} {correction.lastName} — {correction.ticketClass}.</p>
      <p className="wrap-anywhere font-admin-data text-admin-sm">Ticket: {correction.externalId || correction.id}</p>
      <p>This removes only the check-in recorded at {formatTicketTime(correction.checkedInAt, timezone)}. A valid ticket can then be admitted again. It does not refund or change ticket ownership.</p>
      <TextAreaField help="Explain why this arrival record needs changing. The reason stays in the ticket history." label="Reason for check-in correction" value={reason} onChange={setReason} required maxLength={500} />
    </TicketingConfirmation> : null}
  </Panel>;
}
