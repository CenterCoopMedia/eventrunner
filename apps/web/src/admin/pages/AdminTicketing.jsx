import { TICKET_STATUSES } from 'shared/ticketCommerce';
import { plannerMessage } from '../plannerErrors.js';
import '../plannerFields.css';
// Ticketing tab (issue #31): provider status, CSV import with column
// mapping + dry-run preview, and a searchable ticket list. Two staff
// actions (audit 01 #5): "Sync all tickets" calls ticketingSync, and
// "Create account" on a ticket row calls createUserFromTicket.
//
// `tickets/{externalId}` is server-only (firestore.rules `allow read, write:
// if false` — same reasoning as the other two ticketing collections), so
// every read and write here goes through an admin-gated endpoint rather
// than a live Firestore subscription: getTicketingStatus, ticketingImportCsv,
// ticketingListTickets (functions/src/ticketing/{index,csvImport}.cjs).
//
// FLEXIBLE COLUMN MAPPING (maintainer decision, issue #31): a client's CSV
// export names its own columns, so the browser parses the file and lets the
// admin point our fixed vocabulary (email, id, ...) at whichever header
// holds it, rather than assuming a fixed header shape.
//
// The two tables here are galleys (admin story part 2): hairline rows, a
// sticky head on --admin-rule-strong, fixed column order, data columns in
// the mono with tabular figures, numbers right-aligned. No zebra striping,
// no row cards, no row shadows, no hover lift. Each import verdict is a word
// in a tinted badge at the smallest radius, never a pill (admin story part 5
// refuses that device by name): the word carries the meaning and the tint
// agrees with it.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseCsvFile } from '../../lib/csv.js';
import { useAdminApi } from '../adminApi.js';
import AdminIcon from '../components/AdminIcon.jsx';
import RecordList from '../components/RecordList.jsx';
import {
  Notice,
  Panel,
  SelectField,
  fieldLabelClass,
  inputClass,
  primaryButtonClass,
  rowMetaClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  StatusBadge,
} from '../components/adminChrome.jsx';
import AdminTableScroll from '../components/AdminTableScroll.jsx';
import { ticketStatusLabel } from '../../lib/ticketingDetails.js';
import TicketingConfirmation from '../components/TicketingConfirmation.jsx';
import StripeFirstConnection from '../components/StripeFirstConnection.jsx';
import TicketButtonSettings from '../components/TicketButtonSettings.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import CreateAccountFromTicket, { canCreateAccountFromTicket } from '../components/CreateAccountFromTicket.jsx';
import { isUnconfirmedError } from '../../lib/authedWrite.js';

const StripeTicketingWorkspace = lazy(() => import('../components/StripeTicketingWorkspace.jsx'));

const MAPPING_FIELDS = [
  { id: 'email', label: 'Email address', required: true },
  { id: 'id', label: 'Ticket reference', required: true },
  { id: 'orderId', label: 'Order reference (if different)', required: false },
  { id: 'name', label: 'Full name', required: false },
  { id: 'firstName', label: 'First name (if separate from full name)', required: false },
  { id: 'lastName', label: 'Last name (if separate from full name)', required: false },
  { id: 'ticketClass', label: 'Ticket type', required: false },
  { id: 'ticketClassId', label: 'Ticket type ID (if your export has one)', required: false },
  { id: 'status', label: 'Status', required: false },
  { id: 'purchasedAt', label: 'Purchase date', required: false },
];

const PROVIDER_LABELS = { stripe: 'Stripe', eventbrite: 'Eventbrite', manual: 'Manual list', none: 'None' };

function localDateTime(value) {
  const ms = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(ms) ? new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
}

const VERDICT_LABELS = {
  create: 'New ticket',
  update: 'Update existing',
  conflict: 'Left unchanged',
  duplicate: 'Duplicate in file',
  invalid: 'Invalid',
};
// The badge tone each verdict is set in. The word above is always rendered
// with it, so the tint is the second signal and never the only one.
const VERDICT_TONES = {
  create: 'ok',
  update: 'neutral',
  conflict: 'caution',
  duplicate: 'caution',
  invalid: 'error',
};

/**
 * A galley table head cell. Both tables here scroll inside their own box, so
 * the head stays sticky and holds the top of that box while the rows move.
 */
function GalleyHead({ children, align = 'start' }) {
  return (
    <th
      scope="col"
      className={`sticky top-0 z-10 border-b-admin-strong border-admin-rule-strong bg-admin-ground-soft px-sm py-xs text-admin-xs font-semibold text-admin-ink-secondary ${
        align === 'end' ? 'text-end' : 'text-start'
      }`}
    >
      {children}
    </th>
  );
}

/** "1 new ticket", "3 new tickets". */
function counted(n, singular, plural) {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** What a sync or an import took from accounts, or nothing. */
function lostTicketsSentence(accounts) {
  return accounts
    ? ` ${counted(accounts, 'account lost its ticket', 'accounts lost their ticket')} and the answers saved with it, because of a new email on the ticket.`
    : '';
}

const STOP_SENTENCES = {
  'time-limit': 'The sync stopped at its time limit before it reached every ticket.',
  'page-limit': 'The sync stopped at its page limit before it reached every ticket.',
  'provider-error': 'The sync stopped because the ticketing provider could not be read.',
};

/**
 * The result line for one sync: the running totals of its runs, and what
 * to do next. `progress.result` is the 200 answer of the last run.
 */
function syncResultNotice(progress) {
  const { result, runs } = progress;
  const created = counted(progress.created, 'new ticket', 'new tickets');
  const checked = counted(progress.updated, 'existing ticket', 'existing tickets');
  const skipped = progress.skipped
    ? ` ${counted(progress.skipped, 'record had', 'records had')} no ticket reference and Event Runner skipped ${progress.skipped === 1 ? 'it' : 'them'}.`
    : '';
  const lost = lostTicketsSentence(progress.accountsLosingTicket);
  if (result.skippedReason === 'read-only-demo') {
    return { tone: 'caution', message: (progress.created || progress.updated)
      ? `This historical demo is read-only. The sync stopped after it saved ${created} and checked ${checked}.${lost}`
      : 'This historical demo is read-only. No tickets changed.' };
  }
  if (result.skippedReason === 'accounts-deleted') {
    return { tone: 'caution', message: `This event is over and its attendee data was deleted, so the site takes no tickets. ${progress.created || progress.updated
      ? `The sync stopped after it saved ${created} and checked ${checked}.${lost}`
      : 'No tickets changed.'}` };
  }
  if (result.truncated) {
    const stopped = STOP_SENTENCES[result.stoppedReason] || 'The sync stopped before it reached every ticket.';
    const next = result.nextCursor
      ? 'Select Continue sync to go on from where it stopped.'
      : 'Select Sync all tickets to start again from the beginning.';
    return { tone: 'caution', message: `${stopped} So far the sync saved ${created} and checked ${checked}.${lost}${skipped} ${next}` };
  }
  const across = runs > 1 ? `Across ${runs} runs it` : 'It';
  return { tone: 'ok', message: `Sync finished. ${across} saved ${created} and checked ${checked}.${lost}${skipped}` };
}

/** Words for a failed sync. The upsert is idempotent, so a new run is safe. */
function syncErrorMessage(err) {
  if (err?.code === 'provider-error') return plannerMessage(err.message);
  if (isUnconfirmedError(err) || (err?.status >= 500 && err?.code !== 'config-unavailable')) {
    return 'The sync did not answer. Some tickets may be saved. Run the sync again. It does not make duplicate tickets.';
  }
  return plannerMessage(err?.message ?? 'The sync did not finish. Try again.');
}

/**
 * "Sync all tickets": the recovery tool after missed provider updates.
 * Shown only when the status says the provider supports a full sync.
 */
function SyncAllTickets({ call, providerLabel, onSynced }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [continueError, setContinueError] = useState('');
  // The runs of one sync: totals so far and the last answer. The cursor
  // in that answer lives only here, never in Firestore.
  const [progress, setProgress] = useState(null);
  const busyRef = useRef(false);

  /** A fresh sync sends no cursor. Continue sends the last run's cursor. */
  async function run(cursor) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setContinueError('');
    const fresh = cursor === undefined;
    if (fresh) setProgress(null);
    try {
      const result = await call('ticketingSync', fresh ? {} : { cursor });
      setOpen(false);
      setProgress((prev) => {
        const base = fresh || !prev ? { created: 0, updated: 0, skipped: 0, accountsLosingTicket: 0, runs: 0 } : prev;
        return {
          created: base.created + (result.created || 0),
          updated: base.updated + (result.updated || 0),
          skipped: base.skipped + (result.skipped || 0),
          accountsLosingTicket: base.accountsLosingTicket + (result.accountsLosingTicket || 0),
          runs: base.runs + 1,
          result,
        };
      });
      onSynced();
    } catch (err) {
      const message = syncErrorMessage(err);
      if (fresh) {
        setError(message);
      } else {
        setContinueError(message);
        // A refused cursor cannot be sent again. The sync starts over.
        if (err?.code === 'bad-cursor') setProgress((prev) => prev && { ...prev, result: { ...prev.result, nextCursor: null } });
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const notice = progress ? syncResultNotice(progress) : null;
  const cursor = progress?.result?.truncated ? progress.result.nextCursor : null;

  return (
    <div className="mt-md flex flex-col items-start gap-sm">
      <div className="flex flex-wrap gap-xs">
        <button type="button" className={secondaryButtonClass} onClick={() => { setError(''); setOpen(true); }}>
          Sync all tickets
        </button>
        {cursor ? (
          <button type="button" className={secondaryButtonClass} aria-busy={busy && !open} aria-disabled={busy}
            onClick={() => run(cursor)}>
            <BusyLabel busy={busy && !open} pending="Syncing the remaining tickets…">Continue sync</BusyLabel>
          </button>
        ) : null}
      </div>
      {busy && !open ? <AdminLoadingState label="Syncing tickets…" /> : null}
      {notice ? <Notice tone={notice.tone} message={notice.message} /> : null}
      {continueError ? <Notice tone="error" message={continueError} /> : null}
      {open ? (
        <TicketingConfirmation
          title="Sync all tickets?"
          confirmLabel="Sync all tickets"
          busyLabel="Syncing all tickets…"
          busy={busy}
          error={error}
          onClose={() => { setOpen(false); setError(''); }}
          onConfirm={() => run(undefined)}
        >
          <p>Event Runner reads every ticket from {providerLabel} and updates the tickets here. Use this when ticket updates were missed.</p>
          <p>Claimed tickets stay claimed while their email stays the same. If a ticket has a new email, the current account loses the ticket and the answers saved with it. Refunded and canceled tickets stay refunded or canceled.</p>
          <p>The sync starts from the beginning and can take several minutes. Keep this page open until it finishes. If the sync stops before it reaches every ticket, select Continue sync.</p>
          {busy ? <AdminLoadingState label="Syncing tickets…" /> : null}
        </TicketingConfirmation>
      ) : null}
    </div>
  );
}

function StatusCard({ status, error, onRefresh, busy, call }) {
  return (
    <Panel
      title="Ticket updates"
      description="Connection and recent ticket updates."
      actions={
        <button type="button" className={`${secondaryButtonClass} inline-flex items-center gap-xs`} onClick={onRefresh} disabled={busy}>
          <AdminIcon name="refresh" />
          <BusyLabel busy={busy} pending="Checking for updates…">Refresh</BusyLabel>
        </button>
      }
    >
      {busy && status ? <AdminLoadingState quiet label="Loading ticketing status…" onRetry={onRefresh} /> : null}
      {error ? (
        <Notice tone="error" message={error} />
      ) : !status ? (
        <AdminLoadingState label="Loading ticketing status…" onRetry={onRefresh} />
      ) : (
        <dl className="grid grid-cols-1 gap-sm text-admin-sm sm:grid-cols-2">
          <div>
            <dt className="font-admin-ui text-admin-base font-semibold text-admin-ink">Provider</dt>
            <dd className="tabular-nums text-admin-ink">{PROVIDER_LABELS[status.provider] || 'Other'}</dd>
          </div>
          <div>
            <dt className="font-admin-ui text-admin-base font-semibold text-admin-ink">Automatic updates</dt>
            <dd className="text-admin-ink-secondary">
              {status.credentialCheck === 'rejected' ? 'Connection needs attention'
                : status.webhookSupported ? 'Available' : 'Tickets are imported from a file'}
            </dd>
          </div>
          {status.webhookSupported ? (
            <div>
              <dt className="font-admin-ui text-admin-base font-semibold text-admin-ink">Connection</dt>
              <dd className="text-admin-ink-secondary">
                {status.credentialCheck === 'rejected' ? (
                  'Eventbrite denied access. Contact support to restore ticket updates.'
                ) : status.webhookRegisteredAt && status.credentialCheck === 'unavailable' ? (
                  'Could not check Eventbrite access. Refresh to try again.'
                ) : status.webhookRegisteredAt ? (
                  <span className="tabular-nums text-admin-ink">
                    {localDateTime(status.webhookRegisteredAt) ? `Connected on ${localDateTime(status.webhookRegisteredAt)}` : 'Connected'}
                  </span>
                ) : status.provider === 'stripe' ? (
                  'Check ticket updates in your Stripe dashboard.'
                ) : (
                  'Not connected. Contact support to connect ticket updates.'
                )}
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="font-admin-ui text-admin-base font-semibold text-admin-ink">Last ticket update</dt>
            <dd className="tabular-nums text-admin-ink">{localDateTime(status.lastDeliveryAt) ?? 'None'}</dd>
          </div>
          <div>
            <dt className="font-admin-ui text-admin-base font-semibold text-admin-ink">Updates</dt>
            <dd className="tabular-nums text-admin-ink">
              Updates waiting: {status.queue.pending}{status.queue.pendingCapped ? '+' : ''}.
              {' '}Updates that failed: {status.queue.exhausted}{status.queue.exhaustedCapped ? '+' : ''}.
            </dd>
          </div>
        </dl>
      )}
      {status?.fullSyncSupported ? (
        <SyncAllTickets call={call} providerLabel={PROVIDER_LABELS[status.provider] || 'the ticketing provider'} onSynced={onRefresh} />
      ) : null}
    </Panel>
  );
}

function MappingForm({ headers, mapping, onChange, disabled }) {
  const options = [{ value: '', label: 'Not in this file' }, ...headers.map((h) => ({ value: h, label: MAPPING_FIELDS.find((field) => field.id === h)?.label || h }))];
  return (
    <div className="planner-fields grid grid-cols-1 gap-sm sm:grid-cols-2">
      {MAPPING_FIELDS.map((field) => (
        <SelectField
          key={field.id}
          label={field.required ? `${field.label} (required)` : field.label}
          value={mapping[field.id] ?? ''}
          disabled={disabled}
          onChange={(value) => onChange({ ...mapping, [field.id]: value })}
          options={options}
        />
      ))}
    </div>
  );
}

function PreviewTicketDetails({ row }) {
  const fields = [
    ['Ticket reference', row.externalId],
    ['Order reference', row.orderId],
    ['First name', row.firstName],
    ['Last name', row.lastName],
    ['Ticket type', row.ticketClass],
    ['Ticket type ID', row.ticketClassId],
    ['Status', row.status && ticketStatusLabel(row.status)],
    ['Purchase date', row.purchasedAt],
    ['Quantity', row.quantity],
  ];
  return (
    <details>
      <summary className="cursor-pointer">Ticket details</summary>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-sm gap-y-3xs py-xs">
        {fields.map(([label, value]) => (
          <div key={label} className="contents">
            <dt>{label}</dt>
            <dd className="break-words font-admin-data text-admin-ink-data">{value ?? '—'}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function PreviewTable({ preview }) {
  // Every row left unchanged or with a note stays listed, so staff can see each one.
  const rows = preview.rows.filter((row, i) => i < 50 || row.verdict === 'conflict' || row.notes);
  return (
    <div className="flex flex-col gap-sm">
      <div className="flex flex-wrap items-center gap-xs">
        {Object.entries(preview.summary).map(([verdict, count]) => (
          <StatusBadge key={verdict} tone={VERDICT_TONES[verdict] ?? 'neutral'}>
            {count} {VERDICT_LABELS[verdict] ?? verdict}
          </StatusBadge>
        ))}
      </div>
      <AdminTableScroll className="max-h-[28rem] overflow-auto rounded-admin border-admin-hairline border-admin-rule-hairline">
        <table className="w-full min-w-[36rem] border-collapse text-admin-sm">
          <thead>
            <tr>
              <GalleyHead align="end">Row</GalleyHead>
              <GalleyHead>Result</GalleyHead>

              <GalleyHead>Email</GalleyHead>
              <GalleyHead>Details</GalleyHead>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.index} className="border-b-admin-hairline border-admin-rule-hairline last:border-b-0">
                <td className="px-sm py-xs text-end font-admin-data text-admin-ink-data">{row.index + 1}</td>
                <td className="px-sm py-xs">
                  <StatusBadge tone={VERDICT_TONES[row.verdict] ?? 'neutral'}>
                    {VERDICT_LABELS[row.verdict] ?? row.verdict}
                  </StatusBadge>
                </td>

                <td className="px-sm py-xs font-admin-data text-admin-ink-data">{row.email ?? '—'}</td>
                <td className="px-sm py-xs text-admin-ink-secondary">
                  {row.notes ? <p>{row.notes.join(' ')}</p> : null}
                  {row.verdict === 'create' || row.verdict === 'update'
                    ? <PreviewTicketDetails row={row} />
                    : (row.reasons ?? []).join('; ') || '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </AdminTableScroll>
      {preview.rows.length > rows.length ? (
        <p className="text-admin-sm text-admin-ink-secondary">
          Showing {rows.length} of {preview.rows.length} rows, including every row left unchanged{preview.rows.some((row) => row.notes) ? ' or with a note' : ''}.
        </p>
      ) : null}
    </div>
  );
}

function ImportPanel({ call, onImported }) {
  const [parsed, setParsed] = useState(null); // { headers, rows, fileName }
  const [mapping, setMapping] = useState({});
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  async function chooseFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setNotice(null);
    setPreview(null);
    setParsed(null);
    setMapping({});
    try {
      const text = await file.text();
      const { headers, rows } = parseCsvFile(text);
      if (rows.length === 0) {
        setNotice({ kind: 'error', message: 'That file has no data rows.' });
        return;
      }
      setParsed({ headers, rows, fileName: file.name });
      // Best-effort auto-mapping: an exact (case-insensitive) header match
      // saves the obvious case from being mapped by hand.
      const guess = {};
      for (const field of MAPPING_FIELDS) {
        // An exact name wins: a file can also have a column for the buyer's email.
        const hit = headers.find((h) => h.toLowerCase() === field.id.toLowerCase()) ?? headers.find((h) =>
          (field.id === 'email' && /e-?mail/i.test(h)) ||
          (field.id === 'id' && !/ticket.*(?:class|type).*id/i.test(h) && /order.*id|ticket.*id|order.*#/i.test(h)));
        if (hit) guess[field.id] = hit;
      }
      setMapping(guess);
    } catch (err) {
      setNotice({ kind: 'error', message: err instanceof SyntaxError ? err.message : 'That file could not be read as text.' });
    }
  }

  const canPreview = parsed && mapping.email && mapping.id;

  async function runPreview() {
    setBusy('preview');
    setNotice(null);
    try {
      const result = await call('ticketingImportCsv', { mapping, rows: parsed.rows, dryRun: true });
      setPreview(result);
    } catch (err) {
      setNotice({ kind: 'error', message: plannerMessage(err?.message ?? 'The preview could not be built.') });
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    setBusy('import');
    setNotice(null);
    try {
      // The commit names the preview it confirms; a ticket changed since is refused.
      const result = await call('ticketingImportCsv', { mapping, rows: parsed.rows, dryRun: false, expectedVersion: preview?.confirmationVersion });
      setNotice({
        kind: 'ok',
        message: `Imported: ${result.created} new, ${result.updated} updated. ${result.summary.invalid} rows skipped as invalid, ${result.summary.duplicate} as duplicates, ${result.summary.conflict ?? 0} left unchanged.${lostTicketsSentence(result.accountsLosingTicket)}`,
      });
      setPreview(result);
      setParsed(null);
      onImported();
    } catch (err) {
      setNotice({ kind: 'error', message: plannerMessage(err?.message ?? 'The import did not finish. Try again.') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Import tickets from a CSV"
      description="Choose a CSV file and match its columns, then review the tickets before importing."
    >
      <div className="flex flex-col gap-md">
        <div className="flex flex-col gap-3xs">
          <label htmlFor="ticketing-csv-file" className={fieldLabelClass}>
            CSV file
          </label>
          <input
            id="ticketing-csv-file"
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            onChange={chooseFile}
            className={inputClass}
          />
          {parsed ? (
            <p className={rowMetaClass}>
              {parsed.fileName} · {parsed.rows.length} row{parsed.rows.length === 1 ? '' : 's'}
            </p>
          ) : null}
        </div>

        {parsed ? (
          <>
            <MappingForm headers={parsed.headers} mapping={mapping} disabled={busy} onChange={(next) => {
              setMapping(next);
              setPreview(null);
            }} />
            <div className="flex flex-wrap items-center gap-xs">
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={runPreview}
                disabled={!canPreview || busy}
              >
                <BusyLabel busy={busy === 'preview'} pending="Checking the file…">Preview import</BusyLabel>
              </button>
              {preview ? (
                <button type="button" className={primaryButtonClass} onClick={commit} disabled={busy}
                  aria-describedby={preview.accountsLosingTicket ? 'ticketing-import-loss' : undefined}>
                  <BusyLabel busy={busy === 'import'} pending="Importing tickets…">{`Import ${preview.summary.create + preview.summary.update} tickets`}</BusyLabel>
                </button>
              ) : null}
              {preview?.accountsLosingTicket ? (
                <p id="ticketing-import-loss" className="text-admin-sm text-admin-ink">
                  {counted(preview.accountsLosingTicket, 'account loses its ticket', 'accounts lose their ticket')} and the answers saved with it.
                </p>
              ) : null}
            </div>
          </>
        ) : null}

        {notice ? <Notice tone={notice.kind === 'error' ? 'error' : 'ok'} message={notice.message} /> : null}

        {preview ? <PreviewTable preview={preview} /> : null}
      </div>
    </Panel>
  );
}

const STATUS_TABS = [
  { value: '', label: 'All' },
  ...TICKET_STATUSES.map((value) => ({ value, label: ticketStatusLabel(value) })),
];
const TICKET_TONES = { valid: 'ok', pending_info: 'caution' };

/** "Showing 3 tickets." The noun agrees with the count. */
function ticketCountLine(count, more) {
  const noun = count === 1 ? 'ticket' : 'tickets';
  return more ? `Showing ${count} ${noun}. There are more.` : `Showing ${count} ${noun}.`;
}

const holderName = (t) => [t.firstName, t.lastName].filter(Boolean).join(' ');

function holderCell(t) {
  const name = holderName(t);
  return (
    <span className="flex min-w-0 flex-col">
      <b className="font-semibold text-admin-ink [overflow-wrap:anywhere]">{name || t.email || 'No name given'}</b>
      {name && t.email ? <span className="text-admin-sm text-admin-ink-secondary [overflow-wrap:anywhere]">{t.email}</span> : null}
    </span>
  );
}

function statusBadge(t) {
  return t.status
    ? <StatusBadge tone={TICKET_TONES[t.status] ?? 'neutral'}>{ticketStatusLabel(t.status)}</StatusBadge>
    : <span className="text-admin-ink-secondary">No status</span>;
}

function TicketList({ call, refreshToken }) {
  const [email, setEmail] = useState('');
  const [tickets, setTickets] = useState(null);
  const [cursor, setCursor] = useState(null);
  // The filter that produced the list on screen. Load more pages that list,
  // so it sends this and not the form, which may have been edited since.
  const [applied, setApplied] = useState({});
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const pendingAppend = useRef(false);
  const pendingFilter = useRef(null);
  const [error, setError] = useState(null);
  const [accountResult, setAccountResult] = useState(null);
  const accountResultRef = useRef(null);

  // The row's action goes away once the ticket is claimed, so focus moves
  // to the result line instead of the page body.
  useEffect(() => {
    if (accountResult) accountResultRef.current?.focus();
  }, [accountResult]);

  const onAccountDone = useCallback(({ ticketId, uid, message }) => {
    setTickets((prev) => (prev ?? []).map((t) => (t.id === ticketId ? { ...t, claimedByUid: uid || t.claimedByUid } : t)));
    setAccountResult({ message });
  }, []);

  const search = useCallback(
    // A status tab passes its filter whole: it keeps the submitted email,
    // not one still being typed. The tab, cursor and rows change only when
    // the answer arrives, so a failed request leaves the list it had.
    async (append = false, nextFilter = null) => {
      const id = ++request.current;
      pendingAppend.current = append;
      setLoading(true);
      setError(null);
      setAccountResult(null);
      try {
        let filter = append ? applied : nextFilter;
        if (!filter) {
          filter = {};
          if (email.trim()) filter.email = email.trim();
          if (applied.status) filter.status = applied.status;
        }
        // The latest list asked for: Retry and an import refresh repeat it.
        if (!append) pendingFilter.current = filter;
        const body = append && cursor ? { ...filter, cursor } : filter;
        const result = await call('ticketingListTickets', body);
        if (request.current !== id) return;
        setTickets((prev) => (append ? [...(prev ?? []), ...result.tickets] : result.tickets));
        setCursor(result.nextCursor);
        setApplied(filter);
      } catch (err) {
        if (request.current === id) setError(plannerMessage(err?.message ?? 'The ticket list could not be loaded.'));
      } finally {
        if (request.current === id) setLoading(false);
      }
    },
    [call, email, cursor, applied],
  );

  useEffect(() => {
    // A tab or search still loading survives an import: repeat what it asked for.
    search(false, pendingFilter.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refreshToken is a deliberate re-fetch trigger, not a dependency of `search` itself
  }, [refreshToken]);

  const accountCell = (t) => (canCreateAccountFromTicket(t)
    ? <CreateAccountFromTicket call={call} ticket={t} ticketId={t.id} onDone={onAccountDone} />
    : <span className="text-admin-ink-secondary">{t.claimedByUid ? 'Has an account' : 'Not available'}</span>);

  return (
    <Panel title="Tickets" description="Find tickets by email address and status.">
      <div className="mb-md flex flex-wrap items-center gap-xs">
        <form
          role="search"
          aria-label="Find tickets"
          className="flex min-w-0 grow basis-80 items-center gap-xs sm:max-w-xl"
          onSubmit={(event) => {
            event.preventDefault();
            search(false);
          }}
        >
          <div className="admin-record-list__search grow">
            <AdminIcon name="search" className="admin-record-list__search-icon" />
            <input
              type="email"
              aria-label="Email"
              placeholder="attendee@example.com"
              className={inputClass}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <button type="submit" className={`${secondaryButtonClass} shrink-0`} disabled={loading}>
            Search
          </button>
        </form>
        <div role="group" aria-label="Show tickets" className="admin-chipset">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value || 'all'}
              type="button"
              aria-pressed={(applied.status ?? '') === tab.value}
              disabled={loading}
              onClick={() => {
                const next = applied.email ? { email: applied.email } : {};
                if (tab.value) next.status = tab.value;
                search(false, next);
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {error ? <Notice tone="error" message={error} /> : null}
      {accountResult ? (
        <div ref={accountResultRef} tabIndex={-1} className="mb-sm">
          <Notice tone="ok" message={accountResult.message} />
        </div>
      ) : null}

      {loading ? <AdminLoadingState label="Loading tickets…" quiet={tickets !== null} onRetry={() => search(pendingAppend.current, pendingFilter.current)} /> : null}
      {tickets === null ? null : tickets.length === 0 ? (
        <AdminEmptyState title="No tickets found" description="Import a CSV above, or adjust your search." />
      ) : (
        <RecordList
          name="Tickets"
          noun={{ one: 'ticket', other: 'tickets' }}
          items={tickets}
          getKey={(t) => t.id}
          itemName={(t) => holderName(t) || t.email || 'Ticket'}
          describe={() => ticketCountLine(tickets.length, Boolean(cursor))}
          columns={[
            { id: 'holder', header: 'Ticket holder', cell: holderCell },
            { id: 'status', header: 'Status', cell: statusBadge },
            { id: 'claimed', header: 'Claimed', cell: (t) => (t.claimedByUid ? 'Yes' : 'No') },
            { id: 'account', header: 'Account', cell: accountCell },
          ]}
          card={(t) => (
            <span className="flex min-w-0 flex-col gap-3xs">
              {holderCell(t)}
              <span className="flex flex-wrap items-center gap-x-sm gap-y-3xs">
                {statusBadge(t)}
                <span className="text-admin-sm text-admin-ink-secondary">{t.claimedByUid ? 'Claimed' : 'Not claimed'}</span>
              </span>
              {canCreateAccountFromTicket(t) ? accountCell(t) : null}
            </span>
          )}
          empty={null}
        />
      )}

      {cursor ? (
        <div className="mt-sm">
          <button
            type="button"
            className={secondaryButtonClass}
            aria-busy={loading || undefined}
            aria-disabled={loading || undefined}
            onClick={() => { if (!loading) search(true); }}
          >
            <BusyLabel busy={loading} pending="Loading more tickets…">Load more</BusyLabel>
          </button>
        </div>
      ) : null}
    </Panel>
  );
}

export default function AdminTicketing() {
  const call = useAdminApi();
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const statusRequest = useRef(0);
  const [refreshToken, setRefreshToken] = useState(0);

  const refreshStatus = useCallback(async () => {
    const id = ++statusRequest.current;
    setStatusBusy(true);
    setStatusError(null);
    try {
      const result = await call('getTicketingStatus', {});
      if (statusRequest.current === id) setStatus(result);
    } catch (err) {
      if (statusRequest.current === id) setStatusError(plannerMessage(err?.message ?? 'The ticketing status could not be loaded.'));
    } finally {
      if (statusRequest.current === id) setStatusBusy(false);
    }
  }, [call]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  const onImported = useMemo(() => () => setRefreshToken((n) => n + 1), []);
  const confirmedProvider = !statusBusy && statusError === null ? status?.provider : null;
  // The ticket button panel saves config/event, not provider data, so a
  // status refresh (a sync finishing, Refresh) must not unmount it and drop
  // an unsaved edit: it keeps the last provider a status confirmed.
  const [buttonProvider, setButtonProvider] = useState(null);
  useEffect(() => {
    if (confirmedProvider) setButtonProvider(confirmedProvider);
  }, [confirmedProvider]);

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Ticketing"
        description="Manage ticket sales, registration records, and attendee admission. For Stripe tickets, buyers answer the Registration form questions at checkout after you publish tickets. Each ticket holder answers the photo and directory questions on Complete your registration. Other attendees answer everything there."
      />

      <StatusCard status={status} error={statusError} onRefresh={refreshStatus} busy={statusBusy} call={call} />
      {buttonProvider ? <TicketButtonSettings call={call} provider={buttonProvider} /> : null}
      {confirmedProvider === 'stripe' ? <>
        <Suspense fallback={<AdminLoadingState recover label="Loading Stripe ticketing…" />}>
          <StripeTicketingWorkspace call={call} chargesEnabled={status.chargesEnabled} />
        </Suspense>
      </> : ['eventbrite', 'manual', 'none'].includes(confirmedProvider) ? <>
        <ImportPanel call={call} onImported={onImported} />
        <TicketList call={call} refreshToken={refreshToken} />
        {confirmedProvider === 'manual' ? <StripeFirstConnection call={call} onOpen={refreshStatus} /> : null}
      </> : null}
    </div>
  );
}
