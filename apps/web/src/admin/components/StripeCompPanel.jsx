import { plannerMessage } from '../plannerErrors.js';
import '../plannerFields.css';
import AdminIconControl from './AdminIconControl.jsx';
import { RemoveItemButton } from './listItemControls.jsx';
import { useMemo, useRef, useState } from 'react';
import { MAX_ORDER_SEATS, normalizeAttendee } from 'shared/ticketCommerce';
import { readCsvText } from '../../lib/csv.js';
import { newTicketingRequestId, validOnText } from '../../lib/ticketingDetails.js';
import { formatTicketMoney } from '../../lib/ticketMoney.js';
import { COMP_CSV_BATCH, compCsvResults, compCsvTemplate, readCompCsv, ticketTypeLabel } from '../compCsv.js';
import { saveTextFile } from '../downloadFile.js';
import { Notice, Panel, secondaryButtonClass, SelectField, TextAreaField, TextField } from './formControls.jsx';
import TicketingConfirmation from './TicketingConfirmation.jsx';
import { plural } from '../overview/figures.jsx';

export default function StripeCompPanel({ call, catalog, days = [], onComplete }) {
  const [ticketTypeId, setTicketTypeId] = useState('');
  const [attendees, setAttendees] = useState([{ firstName: '', lastName: '', email: '' }]);
  const [reason, setReason] = useState('');
  const [confirmation, setConfirmation] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [notice, setNotice] = useState('');
  const [uploadMode, setUploadMode] = useState(false);
  const [csv, setCsv] = useState(null); // { text, note, name }
  const [progress, setProgress] = useState('');
  const [outcome, setOutcome] = useState(null);
  const uploadVersion = useRef(0);
  const type = catalog?.ticketTypes?.find((candidate) => candidate.id === ticketTypeId);
  const maximum = Math.min(catalog?.maxPerOrder || MAX_ORDER_SEATS, type?.maxPerOrder || MAX_ORDER_SEATS, MAX_ORDER_SEATS);
  const ticketTypes = useMemo(() => catalog?.ticketTypes || [], [catalog]);
  const upload = useMemo(() => {
    if (csv === null) return null;
    try { return readCompCsv(csv.text, ticketTypes, ticketTypeId); }
    catch (err) { return { failure: err.message }; }
  }, [csv, ticketTypes, ticketTypeId]);

  async function loadCsv(file) {
    const version = ++uploadVersion.current;
    setCsv(null);
    setOutcome(null);
    setError('');
    setNotice('');
    if (!file) return;
    if (file.size > 256 * 1024) { setError('Choose a CSV file under 256 KB.'); return; }
    let read;
    try { read = await readCsvText(file); }
    catch (err) { if (version === uploadVersion.current) setError(err instanceof SyntaxError ? err.message : 'The CSV file could not be read.'); return; }
    if (version !== uploadVersion.current) return;
    setCsv({ ...read, name: file.name });
  }

  function review(event) {
    event.preventDefault();
    setError('');
    if (uploadMode) {
      if (!upload?.rows || upload.errors.length || !reason.trim()) {
        setError('Upload a CSV, correct every row error, and provide a reason before reviewing.');
        return;
      }
      setConfirmation({ action: 'issueCompCsv', expectedRevision: catalog?.revision, rows: upload.rows, reason: reason.trim(), confirmed: true });
      return;
    }
    const assignments = attendees.map(normalizeAttendee);
    if (!type || !reason.trim() || !assignments.length || assignments.length > maximum || assignments.some((attendee) => !attendee)) {
      setError('Choose a ticket type, enter each attendee’s name and email, and provide a reason within the per-order limit.');
      return;
    }
    setConfirmation({ action: 'issueComp', expectedRevision: catalog?.revision, ticketTypeId, attendees: assignments, requestId: newTicketingRequestId(), reason: reason.trim(), confirmed: true });
  }

  async function issue() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      if (confirmation.action === 'issueCompCsv') { await issueCsv(confirmation); return; }
      const result = await call('ticketingCommerceAdmin', confirmation);
      setConfirmation(null);
      setAttendees([{ firstName: '', lastName: '', email: '' }]);
      setReason('');
      const issued = result.tickets?.length || confirmation.attendees.length;
      setNotice(`${issued} complimentary ${plural(issued, 'ticket', 'tickets')} issued. No money was collected.`);
      onComplete(result.order?.orderId || result.order?.id);
    } catch (err) {
      setError(plannerMessage(err.message));
      // Read the ticket types again, so the next review uses them.
      if (err.code === 'stale-confirmation') onComplete();
    } finally { busyRef.current = false; setBusy(false); }
  }

  // Batches go one at a time. A failed request stops the run, and the server
  // may have issued some rows of that batch before its response was lost.
  // Every row is safe to send again: the server reports issued rows as
  // already issued.
  async function issueCsv({ rows, reason: batchReason, expectedRevision }) {
    const results = [];
    let stopped = '';
    const batches = Math.ceil(rows.length / COMP_CSV_BATCH);
    for (let index = 0; index < batches && !stopped; index += 1) {
      setProgress(`Issuing batch ${index + 1} of ${batches}…`);
      const batch = rows.slice(index * COMP_CSV_BATCH, (index + 1) * COMP_CSV_BATCH);
      try {
        const response = await call('ticketingCommerceAdmin', { action: 'issueCompCsv', rows: batch, reason: batchReason, expectedRevision, confirmed: true });
        results.push(...(response.results || []));
      } catch (err) {
        stopped = plannerMessage(err.message);
        results.push(...batch.map(({ row }) => ({ row, status: 'unknown' })));
      }
    }
    setProgress('');
    setConfirmation(null);
    setCsv(null);
    setReason('');
    const count = (status) => results.filter((result) => result.status === status).length;
    setOutcome({
      rows, results, stopped,
      summary: `${count('issued')} issued, ${count('existing')} already issued, ${count('failed')} not issued${count('unknown') ? `, ${count('unknown')} with an unknown outcome` : ''}${rows.length > results.length ? `, ${rows.length - results.length} not sent` : ''}. No money was collected.`,
    });
    onComplete();
  }

  return <Panel title="Complimentary tickets" description="Issue free admission to named attendees. Comps reserve real capacity and do not create a payment or refund.">
    <form className="space-y-md" onSubmit={review}>
      <SelectField label="Comp ticket type" value={ticketTypeId} onChange={setTicketTypeId} options={[{ value: '', label: 'Choose a ticket type' }, ...(catalog?.ticketTypes || []).filter((candidate) => candidate.active).map((candidate) => ({ value: candidate.id, label: candidate.name }))]} />
      {type?.dayIds ? <p className="text-admin-sm text-admin-ink-secondary">Valid on {validOnText(type.dayIds, days)}.</p> : null}
      <button type="button" className={secondaryButtonClass} onClick={() => { setUploadMode(!uploadMode); setError(''); }}>{uploadMode ? 'Enter attendees manually' : 'Upload attendees from CSV'}</button>
      {uploadMode ? <div className="space-y-sm">
        <AdminIconControl label="Download complimentary ticket CSV template" icon="download" className={secondaryButtonClass} onClick={() => saveTextFile('complimentary-tickets.csv', compCsvTemplate)} />
        <label className="block">
          Complimentary ticket CSV
          <input className="block max-w-full" type="file" accept=".csv,text/csv" onChange={(event) => { loadCsv(event.target.files?.[0]); event.target.value = ''; }} />
        </label>
        {csv ? <p className="break-words text-admin-sm">{csv.name}</p> : null}
        <p>Each row issues one ticket. Name an active ticket type in the ticketType column, or leave it blank to use the comp ticket type above. Uploading the same rows again never issues a second ticket.</p>
        {csv?.note ? <Notice tone="caution" message={csv.note} /> : null}
        {upload?.failure ? <Notice tone="error" message={upload.failure} /> : null}
        {upload?.errors?.length ? <ul aria-label="CSV row errors">{upload.errors.map(({ row, message }) => <li key={row}>Row {row}: {message}</li>)}</ul> : null}
        {upload?.rows ? <p role="status">{upload.rows.length} valid {upload.rows.length === 1 ? 'row' : 'rows'}.</p> : null}
        {outcome ? <div className="space-y-sm" role="status">
          <p>{outcome.summary}</p>
          {outcome.stopped ? <Notice tone="error" message={`${outcome.stopped} Upload the same file again to finish and to learn the unknown outcomes; issued rows are not issued twice.`} /> : null}
          <AdminIconControl label="Download complimentary ticket results" icon="download" className={secondaryButtonClass} onClick={() => saveTextFile('complimentary-ticket-results.csv', compCsvResults(outcome.rows, outcome.results, ticketTypes))} />
        </div> : null}
      </div> : <>
      {attendees.map((attendee, index) => <fieldset className="space-y-sm border-admin-hairline border-admin-rule-hairline p-sm" key={index}>
        <legend className="text-admin-base font-bold">Comp attendee {index + 1}</legend>
        <div className="planner-fields grid gap-sm sm:grid-cols-2">
          {['firstName', 'lastName', 'email'].map((field) => <TextField key={field} label={field === 'firstName' ? 'First name' : field === 'lastName' ? 'Last name' : 'Attendee email'} type={field === 'email' ? 'email' : 'text'} autoCapitalize={field === 'email' ? undefined : 'words'} required maxLength={field === 'email' ? 254 : 100} value={attendee[field]} onChange={(value) => setAttendees((previous) => previous.map((row, current) => current === index ? { ...row, [field]: value } : row))} />)}
        </div>
        {attendees.length > 1 ? <RemoveItemButton name={`Remove comp attendee ${index + 1}`} onClick={() => setAttendees((previous) => previous.filter((_, current) => current !== index))} /> : null}
      </fieldset>)}
      <button type="button" className={secondaryButtonClass} aria-disabled={attendees.length >= maximum} onClick={() => { if (attendees.length < maximum) setAttendees((previous) => [...previous, { firstName: '', lastName: '', email: '' }]); }}>{attendees.length >= maximum ? `Maximum ${maximum} ${plural(maximum, 'attendee', 'attendees')}` : 'Add comp attendee'}</button>
      </>}
      <TextAreaField label="Reason for complimentary admission" value={reason} onChange={setReason} required maxLength={500} />
      {error && !confirmation ? <Notice tone="error" message={error} /> : null}
      {notice ? <Notice tone="ok" message={notice} /> : null}
      <button type="submit" className={secondaryButtonClass}>Review complimentary tickets</button>
    </form>
    {confirmation?.action === 'issueCompCsv' ? <TicketingConfirmation title="Issue complimentary admission from CSV?" confirmLabel={`Issue ${confirmation.rows.length} complimentary ${plural(confirmation.rows.length, 'ticket', 'tickets')}`} busyLabel={progress || 'Issuing complimentary tickets…'} measured busy={busy} error={error} onClose={() => { setConfirmation(null); setError(''); }} onConfirm={issue}>
      <p>{confirmation.rows.length === 1 ? '1 ticket' : `${confirmation.rows.length} tickets in batches of ${COMP_CSV_BATCH}`}. Charge: {formatTicketMoney(0, catalog.currency)}. {plural(confirmation.rows.length, 'This seat counts', 'These seats count')} against event and ticket-type capacity.</p>
      <ul>{confirmation.rows.map(({ row, ticketTypeId: rowType, attendee }) => <li key={row} className="wrap-anywhere">{attendee.firstName} {attendee.lastName} — {attendee.email} — {ticketTypeLabel(ticketTypes, rowType)}</li>)}</ul>
      <p>Each attendee must claim their own admission using a verified email.</p>
      <p>Reason: {confirmation.reason}</p>
    </TicketingConfirmation> : null}
    {confirmation?.action === 'issueComp' ? <TicketingConfirmation title="Issue complimentary admission?" confirmLabel={`Issue ${confirmation.attendees.length} complimentary ${plural(confirmation.attendees.length, 'ticket', 'tickets')}`} busyLabel="Issuing complimentary tickets…" busy={busy} error={error} onClose={() => { setConfirmation(null); setError(''); }} onConfirm={issue}>
      <p>{confirmation.attendees.length} × {type?.name}{type?.dayIds ? `, valid on ${validOnText(type.dayIds, days)}` : ''}. Charge: {formatTicketMoney(0, catalog.currency)}. {plural(confirmation.attendees.length, 'This seat counts', 'These seats count')} against event and ticket-type capacity.</p>
      <ul>{confirmation.attendees.map((attendee, index) => <li key={index} className="wrap-anywhere">{attendee.firstName} {attendee.lastName} — {attendee.email}</li>)}</ul>
      <p>Each attendee must claim their own admission using a verified email.</p>
      <p>Reason: {confirmation.reason}</p>
    </TicketingConfirmation> : null}
  </Panel>;
}
