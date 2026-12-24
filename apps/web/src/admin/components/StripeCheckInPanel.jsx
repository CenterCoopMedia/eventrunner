import { reasonOf } from '../userMessage.js';
import { plannerMessage } from '../plannerErrors.js';
import { useEffect, useRef, useState } from 'react';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import { addOnLabel, formatTicketTime, ticketArrivals, validOnText } from '../../lib/ticketingDetails.js';
import { StatusBadge } from './adminChrome.jsx';
import { Notice, Panel, primaryButtonClass, secondaryButtonClass, ServerErrorSummary, TextAreaField, TextField } from './formControls.jsx';
import TicketingConfirmation from './TicketingConfirmation.jsx';

const RESULT_MESSAGES = {
  checked_in: 'Checked in. Admit this attendee.',
  already_checked_in: 'This attendee is already checked in for this event day.',
  wrong_day: 'Wrong day. This ticket is not valid today. Nobody is checked in yet.',
  invalid: 'Do not admit. This ticket is invalid, canceled, refunded, or unavailable.',
  corrected: 'Check-in corrected. The ticket can be checked in again if it remains valid.',
};

// A write whose answer was lost and that the server already ran. The door asks
// again instead of reloading the page, so staff learn who to admit.
const ALREADY_RAN = 'already-done';
const NO_ANSWER = 'No answer came back, so this check-in may or may not be recorded. Check the same ticket again: one event day is never counted twice.';

const RECOVERED_MESSAGE = 'The connection dropped, but this ticket is checked in for this event day. Compare the time below before you admit this attendee.';

export default function StripeCheckInPanel({ call, isOperator, timezone, days = [], onChanged }) {
  const [ticketId, setTicketId] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  // A refusal of the code itself (issue #2622): it marks the box, and the summary links to it.
  const [codeRefusal, setCodeRefusal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [correction, setCorrection] = useState(null);
  const [reason, setReason] = useState('');
  const [wrongDayReason, setWrongDayReason] = useState('');
  const [wrongDayError, setWrongDayError] = useState('');
  // The event day the server counts now: undefined while it is read, null when it could not be read.
  const [today, setToday] = useState(undefined);
  const busyRef = useRef(false);
  const formRef = useRef(null);
  const wrongDayRef = useRef(null);
  const severalDays = days.length > 1;
  // Each refused check-in moves focus to the ticket code (issue #2020).
  const [refusedCheck, setRefusedCheck] = useState(0);
  useFocusFirstError(formRef, refusedCheck);
  const [refusedReason, setRefusedReason] = useState(0);
  useFocusFirstError(wrongDayRef, refusedReason);

  // A door phone can stay on this page overnight, so the day is read again
  // when the page comes back into view.
  useEffect(() => {
    if (!severalDays) return undefined;
    let active = true;
    const read = () => {
      if (document.visibilityState === 'hidden') return;
      call('ticketingCheckIn', { action: 'today' }).then(
        (answer) => { if (active) setToday(answer?.today ?? null); },
        () => { if (active) setToday((known) => known ?? null); },
      );
    };
    read();
    document.addEventListener('visibilitychange', read);
    return () => { active = false; document.removeEventListener('visibilitychange', read); };
  }, [call, severalDays]);

  const clearWrongDay = () => { setWrongDayReason(''); setWrongDayError(''); };
  const codeField = () => formRef.current?.querySelector('input');
  // The wrong-day controls go away after they are used, so focus goes back to the code.
  const focusCode = () => { codeField()?.focus(); codeField()?.select(); };

  /** Send one check-in. An answer that was lost is asked for again. */
  async function send(body) {
    try {
      return await call('ticketingCheckIn', body, { alreadyDone: 'report' });
    } catch (err) {
      if (err.code !== ALREADY_RAN) throw err;
      const { reason: _reason, expectedVersion: _version, ...scan } = body;
      const answer = await call('ticketingCheckIn', scan, { alreadyDone: 'report' });
      return { ...answer, recovered: true };
    }
  }

  async function run(request) {
    busyRef.current = true;
    setBusy(true);
    setError('');
    setCodeRefusal(null);
    try {
      const response = await request();
      setResult(response);
      if (response.today) setToday(response.today);
      setCorrection(null);
      setReason('');
      clearWrongDay();
      onChanged();
      return true;
    } catch (err) {
      const refused = err.fieldErrors?.find((segment) => segment.field === 'ticketId');
      if (refused && !correction) {
        const message = reasonOf(refused);
        setResult(null);
        clearWrongDay();
        setCodeRefusal({ status: err.status, message, fieldErrors: [{ field: 'ticketId', message }] });
        setRefusedCheck((count) => count + 1);
      } else if (err.code === 'stale-confirmation' && !correction) {
        setResult(null);
        clearWrongDay();
        setError('This ticket changed after you checked it. Check it again.');
      } else setError(err.code === 'unconfirmed' && !correction ? NO_ANSWER : plannerMessage(err.message));
      return false;
    } finally { busyRef.current = false; setBusy(false); }
  }

  /** @returns {Promise<boolean>} whether the server answered */
  async function check(code = ticketId.trim()) {
    if (busyRef.current) return false;
    if (!code) {
      setCodeRefusal(null);
      setError('Enter or scan the ticket code.');
      setRefusedCheck((count) => count + 1);
      return false;
    }
    const answered = await run(() => send({ ticketId: code, action: 'checkIn' }));
    if (answered) codeField()?.select();
    return answered;
  }

  async function checkOther() {
    if (busyRef.current) return;
    setTicketId(result.otherTicket.id);
    if (await check(result.otherTicket.id)) focusCode();
  }

  async function admitWrongDay() {
    if (busyRef.current) return;
    if (!wrongDayReason.trim()) {
      setWrongDayError('Enter a reason to admit this person on the wrong day.');
      setRefusedReason((count) => count + 1);
      return;
    }
    const { ticket } = result;
    if (await run(() => send({
      ticketId: ticket.externalId || ticket.id, action: 'checkIn', reason: wrongDayReason.trim(), expectedVersion: ticket.confirmationVersion,
    }))) focusCode();
  }

  async function undo() {
    if (busyRef.current) return;
    if (!reason.trim()) { setError('Enter a reason for the check-in correction.'); return; }
    await run(() => call('ticketingCheckIn', { ticketId: correction.externalId || correction.id, action: 'undo', reason: reason.trim(), confirmed: true, expectedVersion: correction.confirmationVersion }));
  }

  const wrongDay = result?.result === 'wrong_day';
  const recovered = result?.recovered && result.result === 'already_checked_in';
  const tone = result?.result === 'invalid' ? 'error' : wrongDay || result?.result === 'already_checked_in' ? 'caution' : 'ok';
  const todayText = today ? validOnText([today], days) : null;
  return <Panel title="Online check-in" description="Scan or enter a ticket code to check in an attendee.">
    {severalDays ? <p className="mb-sm text-admin-sm text-admin-ink-secondary">{today === null
      ? 'Today’s event day could not be loaded. Check-in still uses the event’s own clock.'
      : <>Today counts as <span className="font-semibold text-admin-ink">{todayText || '…'}</span>.</>}</p> : null}
    <form ref={formRef} className="space-y-sm" onSubmit={(event) => { event.preventDefault(); check(); }}>
      <TextField label="Ticket code for check-in" value={ticketId} autoComplete="off" autoCapitalize="none" spellCheck={false} error={codeRefusal?.message ?? (error && !correction && !ticketId.trim() ? error : undefined)} onChange={(value) => { setTicketId(value); setResult(null); setCodeRefusal(null); clearWrongDay(); }} />
      <button type="submit" className={primaryButtonClass} aria-busy={busy} aria-disabled={busy}>{busy ? 'Checking ticket…' : 'Check in attendee'}</button>
    </form>
    {codeRefusal ? <div className="mt-sm"><ServerErrorSummary error={codeRefusal} title="The ticket was not checked in" formRef={formRef} /></div> : null}
    {error && !correction ? <div className="mt-sm"><Notice tone="error" message={error} /></div> : null}
    {result ? <div className="mt-md space-y-sm">
      <Notice tone={tone} message={(recovered && RECOVERED_MESSAGE) || RESULT_MESSAGES[result.result] || 'Check the ticket status before admitting this attendee.'} />
      {result.ticket ? <div className="space-y-xs">
        <p className="wrap-anywhere text-admin-base font-bold">{result.ticket.firstName} {result.ticket.lastName} · {result.ticket.ticketClass}</p>
        <p className="wrap-anywhere font-admin-data text-admin-sm">{result.ticket.externalId || result.ticket.id}</p>
        {wrongDay || result.ticket.dayIds ? <dl className="grid gap-xs text-admin-sm sm:grid-cols-2">
          <div><dt className="font-semibold">Valid on</dt><dd>{validOnText(result.ticket.dayIds, days)}</dd></div>
          {wrongDay ? <div><dt className="font-semibold">Today</dt><dd>{validOnText([result.today], days)}</dd></div> : null}
        </dl> : null}
        {result.ticket.addOns?.length ? <div className="flex flex-wrap items-center gap-xs">
          <span className="text-admin-sm font-semibold">Add-ons</span>
          <ul className="flex flex-wrap gap-xs">{result.ticket.addOns.map((addOn) => <li key={addOn.id}><StatusBadge tone={addOn.status === 'valid' ? 'ok' : 'caution'}>{addOnLabel(addOn)}</StatusBadge></li>)}</ul>
        </div> : null}
        {ticketArrivals(result.ticket).map((at) => {
          const wrong = result.ticket.wrongDays?.find((entry) => entry.at === at);
          return <div key={at} className="space-y-3xs text-admin-sm">
            <p className="font-admin-data">Checked in {formatTicketTime(at, timezone)}.</p>
            {wrong ? <p className="wrap-anywhere text-admin-ink-secondary">Wrong day. Reason: {wrong.reason}</p> : null}
          </div>;
        })}
        {isOperator && result.ticket.checkedInAt ? <button type="button" className={secondaryButtonClass} onClick={() => { setCorrection({ ...result.ticket }); setReason(''); setError(''); }}>Undo check-in</button> : null}
      </div> : null}
      {wrongDay ? <div ref={wrongDayRef} className="space-y-md">
        {result.otherTicket ? <div className="space-y-sm">
          <Notice message={`This person also has a ticket that is valid today: ${result.otherTicket.ticketClass}.`} />
          <button type="button" className={primaryButtonClass} aria-busy={busy} aria-disabled={busy} onClick={checkOther}>Check in with {result.otherTicket.ticketClass}</button>
        </div> : null}
        <TextAreaField label="Reason to admit on the wrong day" hint="Saved with your name and the time. Admins can see it on the order." value={wrongDayReason} error={wrongDayError || undefined} onChange={(value) => { setWrongDayReason(value); setWrongDayError(''); }} required maxLength={500} />
        <div className="flex flex-wrap gap-sm">
          <button type="button" className={secondaryButtonClass} aria-busy={busy} aria-disabled={busy} onClick={admitWrongDay}>Admit with this reason</button>
          <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => { setResult(null); clearWrongDay(); setError(''); focusCode(); }}>Do not admit</button>
        </div>
      </div> : null}
    </div> : null}
    {correction ? <TicketingConfirmation title="Undo this check-in?" confirmLabel="Undo recorded check-in" busyLabel="Undoing the check-in…" destructive busy={busy} error={error} onClose={() => setCorrection(null)} onConfirm={undo}>
      <p>{correction.firstName} {correction.lastName} — {correction.ticketClass}.</p>
      <p className="wrap-anywhere font-admin-data text-admin-sm">Ticket: {correction.externalId || correction.id}</p>
      <p>This removes only the check-in recorded at {formatTicketTime(correction.checkedInAt, timezone)}. A valid ticket can then be admitted again. It does not refund or change ticket ownership.</p>
      <TextAreaField hint="The reason stays in the ticket history." label="Reason for check-in correction" value={reason} onChange={setReason} required maxLength={500} />
    </TicketingConfirmation> : null}
  </Panel>;
}
