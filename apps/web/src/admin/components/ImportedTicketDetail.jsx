import { useEffect, useRef, useState } from 'react';
import { checkInText, formatTicketTime, ticketStatusLabel } from '../../lib/ticketingDetails.js';
import { useEditConflict } from '../editConflict.jsx';
import { plannerMessage } from '../plannerErrors.js';
import AdminIconControl from './AdminIconControl.jsx';
import { AdminLoadingState, StatusBadge } from './adminChrome.jsx';
import { dangerButtonClass, Notice, Panel, secondaryButtonClass, TextAreaField } from './formControls.jsx';
import { ATTENDEE_KEYS, attendeeOf, AttendeeCorrectionFields, AuditEntry } from './StripeOrderDetail.jsx';
import TicketingConfirmation from './TicketingConfirmation.jsx';

const ENDED = ['cancelled', 'refunded'];

/** A ticket imported before the site sold its own (#1804): the staff changes an order gives a sold ticket. */
export default function ImportedTicketDetail({ call, ticketId, isOperator, timezone, days, onChanged, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [confirm, setConfirm] = useState(null);
  const [reason, setReason] = useState('');
  const [edit, setEdit] = useState(null);
  const opened = useEditConflict();
  const busyRef = useRef(false);
  const headingRef = useRef(null);
  // The cancel button leaves with the ticket's admission, so a finished change moves focus here.
  useEffect(() => { headingRef.current?.focus(); }, [notice]);
  useEffect(() => {
    let active = true;
    setError('');
    call('ticketingCommerceAdmin', { action: 'importedTicket', ticketId })
      .then((result) => { if (active) setData(result); })
      .catch((err) => { if (active) setError(plannerMessage(err.message)); });
    return () => { active = false; };
  }, [call, ticketId, refresh]);
  const ticket = data?.ticket;
  const name = [ticket?.firstName, ticket?.lastName].filter(Boolean).join(' ');
  const needsOperator = !isOperator && Boolean(ticket?.checkedInAt);

  function review(kind) {
    setReason('');
    setError('');
    setNotice(null);
    if (kind === 'edit') {
      setEdit({ ...attendeeOf(ticket), claimed: Boolean(ticket.claimedByUid), checkedIn: Boolean(ticket.checkedInAt) });
      opened.adopt(ticket);
    }
    setConfirm(kind);
  }
  function close() { setConfirm(null); setError(''); opened.adopt(null); }

  async function save() {
    if (busyRef.current) return;
    if (!reason.trim()) { setError('Enter a reason for this change.'); return; }
    const attendee = edit && { firstName: edit.firstName.trim(), lastName: edit.lastName.trim(), email: edit.email.trim() };
    if (confirm === 'edit' && ((ticket.firstName && !attendee.firstName) || (ticket.lastName && !attendee.lastName) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(attendee.email))) {
      setError('Enter the attendee’s name and a valid email.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      setData(await call('ticketingCommerceAdmin', confirm === 'edit'
        ? { action: 'updateAttendee', ticketId, ...attendee, reason: reason.trim(), expected: opened.expected(ATTENDEE_KEYS) }
        : { action: 'cancelImportedTicket', ticketId, reason: reason.trim(), confirmed: true, expectedVersion: data.confirmationVersion }));
      setNotice({ tone: 'ok', message: confirm === 'edit' ? 'Attendee details corrected.' : 'Ticket cancelled. Check-in now refuses it.' });
      close();
      onChanged();
    } catch (err) {
      if (confirm === 'edit' && opened.capture(err)) {
        opened.readLatest(() => call('ticketingCommerceAdmin', { action: 'importedTicket', ticketId }).then((result) => {
          setData(result);
          return result.ticket;
        }));
        return;
      }
      // The dialog closes, so staff review the ticket as it is now before they confirm again.
      if (err.code === 'stale-confirmation') {
        setConfirm(null);
        setRefresh((value) => value + 1);
        setNotice({ tone: 'caution', message: 'This ticket changed after you opened it, so it was not cancelled. Check it below, then try again.' });
        return;
      }
      setError(plannerMessage(err.message));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const fact = (label, value) => <div><dt className="text-admin-base font-semibold">{label}</dt><dd className="wrap-anywhere text-admin-sm">{value}</dd></div>;
  return <Panel title="Imported ticket" actions={<AdminIconControl label="Close ticket details" icon="close" className={secondaryButtonClass} onClick={onClose} />}>
    <h3 ref={headingRef} tabIndex={-1} className="mb-sm wrap-anywhere font-admin-data text-admin-base font-bold">{ticketId}</h3>
    {!ticket && !error ? <AdminLoadingState label="Loading the ticket…" /> : null}
    {error && !confirm ? <Notice tone="error" message={error} /> : null}
    {notice ? <div className="mb-md"><Notice tone={notice.tone} message={notice.message} /></div> : null}
    {ticket ? <div className="space-y-md">
      <dl className="grid min-w-0 gap-md sm:grid-cols-2 lg:grid-cols-3">
        {fact('Attendee', name || 'Not provided')}
        {fact('Email', <span className="font-admin-data">{ticket.email}</span>)}
        {fact('Type', ticket.ticketClass || 'Not provided')}
        {fact('Admission', <StatusBadge tone={ticket.status === 'valid' ? 'ok' : 'caution'}>{ticketStatusLabel(ticket.status)}</StatusBadge>)}
        {fact('Claim', ticket.claimedByUid ? 'Claimed' : 'Unclaimed')}
        {fact('Check-in', checkInText(ticket, timezone))}
        {fact('Imported', formatTicketTime(ticket.createdAt, timezone))}
      </dl>
      <div className="flex flex-wrap gap-sm">
        <button type="button" className={secondaryButtonClass} onClick={() => review('edit')}>Correct attendee</button>
        {ENDED.includes(ticket.status) || needsOperator ? null : <button type="button" className={dangerButtonClass} onClick={() => review('cancel')}>Cancel ticket</button>}
      </div>
      {needsOperator && !ENDED.includes(ticket.status) ? <p className="text-admin-sm text-admin-ink-secondary">An operator must cancel a checked-in ticket.</p> : null}
      <section className="space-y-sm">
        <h3 className="text-admin-lg font-bold">Audit trail</h3>
        {data.audit.length ? <ol className="space-y-sm">{data.audit.map((entry) => <AuditEntry key={entry.id} entry={{ ...entry, ticketIds: null }} timezone={timezone} days={days} />)}</ol> : <p className="text-admin-sm text-admin-ink-secondary">No staff actions have been recorded for this ticket.</p>}
      </section>
    </div> : null}
    {confirm ? <TicketingConfirmation
      title={confirm === 'edit' ? 'Correct attendee details' : 'Cancel this ticket?'}
      confirmLabel={confirm === 'edit' ? 'Save attendee correction' : 'Cancel this ticket'}
      busyLabel={confirm === 'edit' ? 'Saving the attendee correction…' : 'Cancelling the ticket…'}
      destructive={confirm === 'cancel'} error={error} busy={busy} onClose={close} onConfirm={save}
    >
      {confirm === 'edit' ? <AttendeeCorrectionFields edit={edit} setEdit={setEdit} opened={opened} busy={busy} onSave={save} /> : <>
        <p className="wrap-anywhere"><span className="font-semibold">{name || ticketId}</span> — <span className="font-admin-data">{ticket.email}</span>{ticket.checkedInAt ? ' — already checked in' : ''}</p>
        <p>This ticket will lose admission. You cannot undo this. To admit the person again, an operator issues a complimentary ticket.</p>
        <p>This site sends no email about it and refunds no money. Tell the ticket holder yourself.</p>
      </>}
      <TextAreaField hint="Staff see this in the ticket’s audit trail." label="Reason for this action" value={reason} onChange={setReason} required maxLength={500} />
    </TicketingConfirmation> : null}
  </Panel>;
}
