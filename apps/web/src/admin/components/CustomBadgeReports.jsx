// Custom badge reports on the Attendees screen (ADR 0011 section 6, issue
// #1081). Above the attendee list the reports take one line of fixed height
// (how many are open, and Review reports), so their arrival never moves the
// list; the reports themselves open in a side panel. It reads the private
// custom_badge_reports store (staff and operators only, whatever the
// customBadges, attendeeDirectory, socialFeed and feedbackInbox flags say)
// and records one disposition per report:
//
//   removed   removeUserCustomBadge with the report id (staff tier), which
//             removes the label, blocks it, and marks the report in one
//             transaction.
//   kept      keepCustomBadgeReport (staff tier).
//   reversed  reverseUserCustomBadgeRemoval with the report id (operator
//             tier), offered only to operators after a removal.
//
// The endpoints decide; a refusal or a failed call is stated on the row and
// the row keeps its actions, so staff can try again. A call whose answer is
// lost (no response, or a gateway error) may have committed, so the row
// re-reads the stored report and shows that, or says the outcome is not
// confirmed. A refresh that started before a decision finished never puts
// the older status back. Nothing here sends a
// message to the reporter or the reported attendee, and the reporter's
// identity is never loaded.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { foldCustomBadgeLabel } from 'shared/badges';
import { plannerMessage } from '../plannerErrors.js';
import { toDate } from '../versionHistory.js';
import {
  BADGE_REPORT_LIMIT, loadCustomBadgeReport, loadCustomBadgeReports,
} from '../customBadgeReportSource.js';
import { StatusBadge } from './adminChrome.jsx';
import SidePanel from './SidePanel.jsx';
import {
  DestructiveConfirm, Notice, SaveStatus, SelectField, secondaryButtonClass,
} from './formControls.jsx';

/** Secondary lines: names, dates and counts use the interface font. */
/** How often a visible page reads the badge reports again. */
export const REPORT_RECHECK_MS = 5 * 60 * 1000;

const META = 'text-admin-sm text-admin-ink-secondary';

/** No answer, or a gateway answer: the call may have committed. */
function ambiguous(err) {
  return !err?.status || err.status === 502 || err.status === 503 || err.status === 504;
}

const STATUS_LABELS = { open: 'Open', removed: 'Removed', kept: 'Kept', reversed: 'Reversed' };
const STATUS_TONES = { open: 'info', removed: 'dead', kept: 'neutral', reversed: 'neutral' };
const REASONS = [
  { value: 'listed-term', label: 'Listed term' },
  { value: 'role-impersonation', label: 'Role impersonation' },
  { value: 'other', label: 'Other' },
];

/** Whether the account row still stores this folded label. */
function stillStored(row, labelKey) {
  if (!row || !Array.isArray(row.customBadges)) return false;
  return row.customBadges.some((entry) => typeof entry === 'string' && foldCustomBadgeLabel(entry) === labelKey);
}

function BadgeReport({ report, row, isOperator, call, onStatus, onBusy, onAccessDenied }) {
  const [reason, setReason] = useState('listed-term');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [result, setResult] = useState('');
  const heading = useRef(null);
  const mounted = useRef(true);
  useEffect(() => {
    // Set on every setup: Strict Mode runs setup, cleanup, setup.
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const name = row ? row.displayName || row.email || 'An attendee' : 'A deleted or unknown account';
  const received = toDate(report.createdAt);
  const shown = stillStored(row, report.labelKey);

  async function run(action, endpoint, body, status, done) {
    if (busy) return;
    setBusy(action);
    onBusy(1);
    setError(null);
    setResult('');
    try {
      await call(endpoint, body);
      if (!mounted.current) return;
      onStatus(report.id, status);
      setResult(done);
      heading.current?.focus();
    } catch (err) {
      if (!mounted.current) return;
      if (err.status === 401) {
        onAccessDenied();
        return;
      }
      if (!ambiguous(err)) {
        setError(`${plannerMessage(err.message)} The report is unchanged; you can try again.`);
        return;
      }
      // The request may have committed before its answer was lost.
      let stored;
      try {
        stored = await loadCustomBadgeReport(report.id);
      } catch {
        stored = undefined;
      }
      if (!mounted.current) return;
      if (stored && stored.status !== report.status) {
        onStatus(report.id, stored.status);
        setResult(`The answer was lost, but the report is stored as ${STATUS_LABELS[stored.status]}.`);
        heading.current?.focus();
      } else if (stored) {
        setError(`${plannerMessage(err.message)} The stored report is still ${STATUS_LABELS[stored.status]}; you can try again.`);
      } else {
        setError(`${plannerMessage(err.message)} The outcome could not be confirmed. Refresh reports before trying again.`);
      }
    } finally {
      onBusy(-1);
      if (mounted.current) setBusy(null);
    }
  }

  const remove = () => run('remove', 'removeUserCustomBadge', {
    uid: report.targetUid, badge: report.label, reason, reportId: report.id,
  }, 'removed', `“${report.label}” was removed and blocked for this account.`);
  const keep = () => run('keep', 'keepCustomBadgeReport', { reportId: report.id }, 'kept', 'Recorded: badge kept.');
  const reverse = () => run('reverse', 'reverseUserCustomBadgeRemoval', {
    uid: report.targetUid, badge: report.label, reportId: report.id,
  }, 'reversed', 'Removal reversed. The attendee may add this badge again.');

  const canDecide = report.status === 'open' || report.status === 'kept';
  return (
    <li className="border-b-admin-hairline border-admin-rule-hairline py-md first:pt-0 last:border-b-0">
      <div className="flex flex-col gap-sm">
        <div className="flex flex-wrap items-center gap-sm">
          <h3 ref={heading} tabIndex={-1} className="break-words text-admin-base font-bold text-admin-ink">
            “{report.label}” on {name}
          </h3>
          <StatusBadge tone={STATUS_TONES[report.status]}>{STATUS_LABELS[report.status]}</StatusBadge>
          {received ? (
            <time dateTime={received.toISOString()} className={META}>Reported {received.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
          ) : null}
        </div>
        {report.status === 'open' && !shown ? (
          <p className={META}>The account no longer stores this badge. Record “Keep” if no action is needed.</p>
        ) : null}
        {error ? <Notice tone="error" message={error} /> : null}
        {result ? <SaveStatus message={result} /> : null}
        {canDecide ? (
          <div className="flex flex-wrap items-end gap-sm">
            <div className="w-full max-w-xs sm:w-auto">
              <SelectField
                label="Removal reason"
                help="Recorded on the private removal decision. Choose the policy reason that applies."
                value={reason}
                onChange={setReason}
                options={REASONS}
                disabled={Boolean(busy)}
              />
            </div>
            <DestructiveConfirm
              trigger="Remove badge"
              title={`Remove “${report.label}”?`}
              confirmLabel={`Remove “${report.label}”`}
              busyLabel="Removing…"
              busy={busy === 'remove'}
              disabled={Boolean(busy)}
              consequence="The badge disappears from the attendee’s profile, and the attendee cannot add it again unless an operator reverses the removal. No message is sent."
              onConfirm={remove}
            />
            {report.status === 'open' ? (
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={Boolean(busy)}
                aria-busy={busy === 'keep' || undefined}
                onClick={keep}
              >
                {busy === 'keep' ? 'Recording…' : 'Keep badge'}
              </button>
            ) : null}
          </div>
        ) : null}
        {report.status === 'removed' && isOperator ? (
          <div>
            <button
              type="button"
              className={secondaryButtonClass}
              disabled={Boolean(busy)}
              aria-busy={busy === 'reverse' || undefined}
              onClick={reverse}
            >
              {busy === 'reverse' ? 'Reversing…' : 'Reverse removal'}
            </button>
          </div>
        ) : null}
      </div>
    </li>
  );
}

/**
 * @param {{ rows: object[]|null, call: Function, isOperator: boolean }} props
 */
export default function CustomBadgeReports({ rows, call, isOperator }) {
  const [cursor, setCursor] = useState(null);
  const [reports, setReports] = useState(null);
  // The cursor that produced `reports`, which may trail `cursor` while the
  // next page loads.
  const [shownCursor, setShownCursor] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);
  const [inFlight, setInFlight] = useState(0);
  const inFlightRef = useRef(0);
  useEffect(() => { inFlightRef.current = inFlight; }, [inFlight]);
  const [open, setOpen] = useState(false);
  const [checkedAt, setCheckedAt] = useState(null);
  const denied = useRef(false);
  // Decisions made on this screen: id -> { status, seq }. A read that
  // started before a decision's seq keeps that decision's status.
  const decisions = useRef(new Map());
  const seq = useRef(0);

  const denyAccess = useCallback(() => {
    denied.current = true;
    setReports(null);
    setError('Your staff access could not be confirmed. Reload the page or sign in again.');
  }, []);

  useEffect(() => {
    let live = true;
    const startedAt = seq.current;
    loadCustomBadgeReports(cursor).then((next) => {
      if (!live || denied.current) return;
      setReports(next.map((entry) => {
        const local = decisions.current.get(entry.id);
        return local && local.seq > startedAt ? { ...entry, status: local.status } : entry;
      }));
      setShownCursor(cursor);
      setCheckedAt(new Date());
      setError(null);
    }, (err) => {
      if (!live) return;
      if (err?.code === 'permission-denied' || err?.code === 'unauthenticated') {
        denyAccess();
        return;
      }
      setReports(null);
      if (!denied.current) setError('We could not read the badge reports. Refresh to try again.');
    });
    return () => { live = false; };
  }, [cursor, reload, denyAccess]);

  // The reports are a one-time read, so the count is read again when staff
  // come back to this tab, every few minutes while it stays in view with the
  // reports closed, and when they open the reports.
  const refresh = useCallback(() => { denied.current = false; setReload((value) => value + 1); }, []);
  const openRef = useRef(false);
  useEffect(() => { openRef.current = open; }, [open]);
  useEffect(() => {
    const idle = () => document.visibilityState === 'visible' && inFlightRef.current === 0;
    const onVisible = () => { if (idle()) refresh(); };
    const timer = setInterval(() => { if (idle() && !openRef.current) refresh(); }, REPORT_RECHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const rowsById = useMemo(() => new Map((rows ?? []).map((row) => [row.id, row])), [rows]);
  const setStatus = useCallback((id, status) => {
    seq.current += 1;
    decisions.current.set(id, { status, seq: seq.current });
    setReports((current) => current?.map((entry) => (entry.id === id ? { ...entry, status } : entry)) ?? current);
  }, []);
  const trackBusy = useCallback((delta) => setInFlight((count) => count + delta), []);

  const last = reports?.length === BADGE_REPORT_LIMIT ? reports[reports.length - 1] : null;
  const openCount = reports?.filter((report) => report.status === 'open').length ?? 0;
  // The count covers only the page on screen, so when more reports may
  // exist the line says which page it counts.
  const scope = shownCursor ? ' on this page of older reports' : last ? ` in the newest ${reports.length}` : '';
  const summary = error
    ? 'The reports could not be read.'
    : reports === null
      ? 'Checking for reports…'
      : openCount
        ? `${openCount} open ${openCount === 1 ? 'report' : 'reports'}${scope}`
        : `No open reports${scope}`;
  return (
    <>
      {/* Two lines at every width, title over its count, so the count's
          arrival never changes the line's height. */}
      <div className="flex items-center justify-between gap-sm rounded-admin-panel border-admin-hairline border-admin-rule-hairline bg-admin-ground-raised px-md py-xs">
        <div className="flex min-w-0 flex-col">
          <span className="text-admin-base font-bold text-admin-ink">Custom badge reports</span>
          <span role="status" className={`text-admin-sm tabular-nums ${openCount && !error ? 'font-semibold text-admin-state-caution' : 'text-admin-ink-secondary'}`}>{summary}</span>
        </div>
        <button type="button" className={`${secondaryButtonClass} shrink-0`} onClick={() => { setOpen(true); if (inFlight === 0 && (reports !== null || error)) refresh(); }}>Review reports</button>
      </div>
      {open ? (
        <SidePanel
          title="Custom badge reports"
          busy={inFlight > 0}
          onClose={() => setOpen(false)}
        >
          <div className="flex flex-col gap-md">
            <div className="flex flex-wrap items-center justify-between gap-sm">
              <p className="min-w-0 basis-64 grow text-admin-sm text-admin-ink-secondary">
                Attendees report a custom badge from its profile. Review each report within one business day, and the same day during the event.
              </p>
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={inFlight > 0}
                onClick={refresh}
              >
                Refresh reports
              </button>
              {checkedAt ? <p className={`${META} w-full`}>Checked at {checkedAt.toLocaleTimeString(undefined, { timeStyle: 'short' })}</p> : null}
            </div>
      {error ? <div><Notice tone="error" message={error} /></div> : null}
      {!error && reports === null ? <p className={META}>Loading badge reports…</p> : null}
      {reports && reports.length === 0 ? (
        <p className={META}>{cursor ? 'No older reports.' : 'No badge reports.'}</p>
      ) : null}
      {reports && reports.length > 0 ? (
        <ul aria-label="Custom badge reports">
          {reports.map((report) => (
            <BadgeReport
              key={report.id}
              report={report}
              row={rowsById.get(report.targetUid)}
              isOperator={isOperator}
              call={call}
              onStatus={setStatus}
              onBusy={trackBusy}
              onAccessDenied={denyAccess}
            />
          ))}
        </ul>
      ) : null}
      {last || cursor ? (
        <div className="flex flex-wrap gap-xs pt-sm">
          {cursor ? (
            <button type="button" className={secondaryButtonClass} onClick={() => setCursor(null)}>Newest reports</button>
          ) : null}
          {last ? (
            <button
              type="button"
              className={secondaryButtonClass}
              onClick={() => setCursor({ createdAt: last.createdAt, id: last.id })}
            >
              Older reports
            </button>
          ) : null}
        </div>
      ) : null}
          </div>
        </SidePanel>
      ) : null}
    </>
  );
}
