import { plannerMessage } from '../plannerErrors.js';
// Attendee registration tab (issue #32) — the surface where an
// organizer approves a scholarship attendee, a volunteer, or a press pass,
// and revokes access when someone should no longer have it.
//
// Reads `users` directly (firestore.rules: isAdmin() read) the same way
// AdminFeedback reads `feedback`; both state writes go through the admin
// endpoints (approveUser / revokeUser), because every registration field is
// server-owned — firestore.rules deny a client write to registrationStatus
// and approvalSource even for the account's own owner.
//
// The buttons offered per row mirror the §3.4 transition table exactly, so
// the UI never invites a click the server will answer 409 to:
//   pending   → Approve
//   ticketed  → Approve, Revoke
//   approved  → Revoke (and "Keep after refund" only while the grant came
//               from a ticket: it re-approves, pinning approvalSource to
//               'admin' so a later refund cannot reverse it)
//   revoked   → Approve; Revoke access also appears after ticket access ended
//               so an organizer can prevent a later ticket from restoring it.
//
// Registration status is a different axis from the admin's Draft/Live/dirty
// publish vocabulary (recordState.js): a user account is never a
// two-revision CMS record, so it keeps its own words, the same way
// AdminSpeakersList keeps its invite-pipeline words apart from the record
// state. A revoked account keeps its word on the standing-matter ink.
//
// Export (issue #184): the title row's one action saves the rows on screen
// as a CSV file. The page sends the uids it shows, in the order it shows
// them, plus the status filter and whether a search narrowed the list —
// never the search text, which can name a person and would outlive them in
// the audit row. The server re-reads each account, writes the admin_logs
// row, and only then returns the file (functions/src/users/export.cjs).
//
// The list is the shared RecordList: search, status tabs with counts, a
// result sentence, then the table. A row's Approve and Revoke stay on the
// row; everything else about one person (contact facts, custom badges,
// registration answers, past attendance and the account delete) opens in a
// side panel over the list, so the list keeps its search, tab and place.
//
// The organizer record (issue #185): a deleted row leaves through the
// listener, often before the call answers, so a delete's result is stated
// HERE, at page level: a success line that takes focus, or an error notice
// that keeps the uid and offers "Try the delete again" until a retry
// succeeds. Only a refusal made before anything was deleted, for a row
// still listed, goes back to that row's panel (refusedBeforeDelete). Every
// other failure (delete-incomplete, a gateway timeout, a dropped
// connection) may have come after the directory commit, and the retry
// resumes it.
//
// Custom badge reports (ADR 0011 section 6, issue #1081): the
// CustomBadgeReports panel lists stored reports and records each one's
// disposition through the removal, keep and operator-only reversal
// endpoints. This screen is not behind any feature flag, so staff reach the
// reports with customBadges, attendeeDirectory, socialFeed or
// feedbackInbox off.
import { Link } from 'react-router';
import AdminIcon from '../components/AdminIcon.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CATCH_UP_MESSAGE, useListMayBeStale, useListenerFailureReport } from '../useListenerFailureReport.js';
import { isServerDelivery, readStamp } from '../adminWriteClock.js';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminCollection } from '../adminSource.js';
import { saveTextFile } from '../downloadFile.js';
import {
  DestructiveConfirm,
  Notice,
  SaveStatus,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import { activeQuestions } from 'shared/registrationForm';
import { RegistrationSummary } from '../components/RegistrationAnswers.jsx';
import AttendeeRecordPanel, { ENTITLEMENT_LOST_NOTE, attendeeName, refusedBeforeDelete } from '../components/AttendeeRecordPanel.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
  StatusBadge,
} from '../components/adminChrome.jsx';
import RecordList from '../components/RecordList.jsx';
import SidePanel from '../components/SidePanel.jsx';
import { deadMatter } from '../recordState.js';

// Loaded with the page: as its own chunk it arrived after the list had
// drawn and pushed the search and the list down.
import CustomBadgeReports from '../components/CustomBadgeReports.jsx';

// `pending` is every signed-in account that holds no ticket and no
// approval. "Pending" read as a queue waiting on the organizer (issue #1843),
// so the word states what the account lacks.
const REGISTRATION_LABELS = {
  pending: 'No ticket',
  ticketed: 'Ticketed',
  approved: 'Approved',
  revoked: 'Revoked',
};

/** The status tabs. Their ids are the export's `filter.status` values. */
const STATUS_FILTERS = Object.entries(REGISTRATION_LABELS).map(([id, label]) => ({
  id, label, match: (row) => row.registrationStatus === id,
}));

/**
 * The account's registration status, as a word in a badge whose tint agrees
 * with it, never colour alone (§8.1). `revoked` is dead matter and keeps
 * its word on the standing-matter ink; every other status renders in the
 * neutral tone, because none of them is this admin's Draft/Live vocabulary.
 */
export function registrationState(status, reason) {
  if (status === 'revoked') return deadMatter(reason === 'entitlement_lost' ? 'Ticket access ended' : REGISTRATION_LABELS.revoked);
  return { id: status ?? 'pending', label: REGISTRATION_LABELS[status] ?? status ?? REGISTRATION_LABELS.pending };
}

/** Who granted an approved account its access, in the organizer's words. */
export function approvedBy(row) {
  if (!row.approvalSource) return null;
  return row.approvalSource === 'admin' ? 'Approved by an organizer' : 'Approved by ticket';
}

/** Rows an organizer can act on, per the §3.4 table. */
function canApprove(row) {
  if (row.registrationStatus === 'approved') return row.approvalSource !== 'admin';
  return ['pending', 'ticketed', 'revoked'].includes(row.registrationStatus);
}

function canRevoke(row) {
  // A removed speaker keeps attendee access while pending; staff can end it.
  return ['ticketed', 'approved'].includes(row.registrationStatus) ||
    (row.registrationStatus === 'pending' && row.removedSpeakerId != null) ||
    (row.registrationStatus === 'revoked' && row.revocationReason === 'entitlement_lost');
}

/** "1 attendee", "42 attendees". */
function attendeeCount(count) {
  return `${count} attendee${count === 1 ? '' : 's'}`;
}

const nameOf = (row) => row.displayName?.trim() || row.ticketHolderName || 'No name yet';
const badgesOf = (row) => (Array.isArray(row.customBadges)
  ? row.customBadges.filter((badge) => typeof badge === 'string' && badge.trim())
  : []);

export default function AdminAttendees() {
  const call = useAdminApi();
  const { adminTier } = useAuth();
  const { showToast } = useToast();

  const [rows, setRows] = useState(null);
  // The latest listener delivery, for a delete result that arrives after it.
  const rowsRef = useRef(null);
  const [listError, setListError] = useState(null);
  // The rows on screen in screen order, and the tab and search behind them,
  // as the list reports them: the export sends exactly these.
  const [view, setView] = useState({ shown: [], filter: 'all', searched: false });
  const [lastServerRead, setLastServerRead] = useState(undefined);
  const listFailed = useListenerFailureReport('attendees-listener', { error: listError, hasRows: rows !== null, lastServerRead });
  // The export sends the rows on screen, so a list that could not refresh
  // makes a file that may miss people who registered since (#1726).
  const listStale = useListMayBeStale({ error: listError, lastServerRead });
  const [busyUid, setBusyUid] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState(null);
  // A second press in the same tick, before the busy state renders, must
  // not start a second export: each one writes an audit row.
  const exportingRef = useRef(false);
  const [openUid, setOpenUid] = useState(null);
  // { tone: 'ok', message } after a delete, or { tone: 'incomplete', uid,
  // name, message } while an account is out of the directory with data
  // still to clear. It outlives the row, which the listener removes.
  const [deleteResult, setDeleteResult] = useState(null);
  const [retrying, setRetrying] = useState(false);
  const deleteResultRef = useRef(null);
  // { uid, error }: a refusal made before anything was deleted, shown in
  // that row's panel while the row is still listed.
  const [rowDeleteError, setRowDeleteError] = useState(null);
  // Whether the open panel is waiting on a write; Close waits with it.
  const [panelBusy, setPanelBusy] = useState(false);

  useEffect(() => {
    if (deleteResult) deleteResultRef.current?.focus();
  }, [deleteResult]);

  // Answer writes invalidate the staff read. Refresh also picks up new checkout seats.
  const [registration, setRegistration] = useState(null);
  const [registrationError, setRegistrationError] = useState(null);
  const [registrationRun, setRegistrationRun] = useState(0);
  const [registrationLoading, setRegistrationLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    setRegistrationLoading(true);
    (async () => {
      try {
        const result = await call('getAttendeeRegistration', {});
        if (!cancelled) {
          setRegistration(result);
          setRegistrationError(null);
        }
      } catch (err) {
        if (!cancelled) setRegistrationError(plannerMessage(err.message));
      } finally {
        if (!cancelled) setRegistrationLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [call, registrationRun]);
  useEffect(() => {
    let loaded = false;
    return subscribeAdminCollection('ticket_answers', (_docs, metadata) => {
      if (!isServerDelivery(metadata)) return;
      if (loaded) setRegistrationRun((run) => run + 1);
      loaded = true;
    });
  }, []);
  const registrationForm = registration?.form;
  const attendeesLoaded = rows !== null && (registration !== null || !registrationLoading);
  const answersByUid = useMemo(() => {
    const map = new Map();
    for (const record of registration?.records ?? []) {
      if (!record.uid) continue;
      map.set(record.uid, [...(map.get(record.uid) ?? []), record].sort((a, b) => a.id.localeCompare(b.id)));
    }
    return map;
  }, [registration]);
  const asksQuestions = activeQuestions(registrationForm).length > 0;

  useEffect(() => {
    return subscribeAdminCollection(
      'users',
      (docs, metadata) => {
        // Owners and Editors sign in to run the site, not to attend
        // (issue #1850): their accounts stay out of the list, its counts
        // and the export.
        const attendees = docs.filter((row) => row.role !== 'site_team');
        rowsRef.current = attendees;
        setRows(attendees);
        setListError(null);
        if (isServerDelivery(metadata)) setLastServerRead(readStamp());
      },
      setListError,
    );
  }, []);

  // Folded labels each account may not save again (ADR 0011 section 4),
  // read with the list so an opened record shows them from its first frame.
  const [blockedBadges, setBlockedBadges] = useState(new Map());
  const [blockedBadgesFailed, setBlockedBadgesFailed] = useState(false);
  useEffect(() => subscribeAdminCollection('custom_badge_blocks', (docs) => {
    setBlockedBadges(new Map(docs.map((entry) => [entry.id, entry.labels])));
    setBlockedBadgesFailed(false);
  }, () => setBlockedBadgesFailed(true)), []);

  // Sorted by the name the row shows, so the list matches its "Name,
  // ascending" mark; unnamed accounts then go by email.
  const sorted = useMemo(() => {
    const unclaimedPaid = new Set(registration?.unclaimedPaidUids);
    return (rows ?? []).map((row) => ({
      ...row,
      ticketHolderName: !row.displayName?.trim() && Object.hasOwn(registration?.names ?? {}, row.id)
        ? registration.names[row.id] : null,
      pendingPaidClaim: unclaimedPaid.has(row.id),
    })).sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || (a.email || a.id).localeCompare(b.email || b.id));
  }, [rows, registration]);
  // Unsaved past-attendance lists by uid; they outlast a closed panel.
  const pastAttendanceDrafts = useRef(new Map());
  const setPastAttendanceDraft = (uid, lines) => {
    if (lines === null) pastAttendanceDrafts.current.delete(uid);
    else pastAttendanceDrafts.current.set(uid, lines);
  };
  const openRow = openUid ? sorted.find((row) => row.id === openUid) ?? null : null;

  async function act(endpoint, row) {
    setBusyUid(row.id);
    try {
      const result = await call(endpoint, { uid: row.id, expected: { registrationStatus: row.registrationStatus ?? null, approvalSource: row.approvalSource ?? null } });
      showToast(
        result?.changed === false
          ? 'That account was already in this state.'
          : REGISTRATION_LABELS[result?.registrationStatus]
            ? `Registration set to ${REGISTRATION_LABELS[result.registrationStatus].toLowerCase()}.`
            : 'Registration updated.',
      );
    } catch (err) {
      showToast(plannerMessage(err.message), { tone: 'error' });
    } finally {
      setBusyUid(null);
    }
  }

  async function exportShown() {
    if (exportingRef.current || view.shown.length === 0) return;
    exportingRef.current = true;
    setExporting(true);
    setExportResult(null);
    try {
      const result = await call('exportAttendees', {
        uids: view.shown.map((row) => row.id),
        filter: { status: view.filter, searched: view.searched },
      });
      saveTextFile(result.filename, result.csv);
      const exported = `Exported ${attendeeCount(result.rowCount)} to ${result.filename}.`;
      setExportResult(listStale
        ? {
          tone: 'caution',
          message: `${exported} The attendee list could not refresh, so this file may be missing people who registered since it last loaded. Reload the page and download again to include them.`,
        }
        : { tone: 'ok', message: exported });
    } catch (err) {
      setExportResult({ tone: 'error', message: plannerMessage(err.message) });
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  }

  function deleted({ name }) {
    setOpenUid(null);
    setRowDeleteError(null);
    setDeleteResult({ tone: 'ok', message: `Deleted the account for ${name}.` });
  }

  function deleteUnfinished({ uid, name, error }) {
    setOpenUid(null);
    setRowDeleteError(null);
    setDeleteResult({
      tone: 'incomplete',
      uid,
      name,
      // The server's own words when it says what happened; otherwise the
      // call's own failure, with what it may mean.
      message: error?.code === 'delete-incomplete'
        ? error.message
        : `The delete may not have finished. ${error?.message ?? ''}`.trim(),
    });
  }

  function deleteStarted(uid) {
    setRowDeleteError((current) => (current?.uid === uid ? null : current));
  }

  function deleteFailed({ uid, name, error }) {
    const stillListed = (rowsRef.current ?? []).some((listed) => listed.id === uid);
    if (refusedBeforeDelete(error) && stillListed) {
      setOpenUid(uid);
      setRowDeleteError({ uid, error });
      return;
    }
    deleteUnfinished({ uid, name, error });
  }

  async function retryDelete() {
    if (deleteResult?.tone !== 'incomplete' || retrying) return;
    const { uid, name } = deleteResult;
    setRetrying(true);
    try {
      await call('deleteAttendee', { uid });
      deleted({ name });
    } catch (err) {
      deleteUnfinished({ uid, name, error: err });
    } finally {
      setRetrying(false);
    }
  }

  function open(row) {
    setRowDeleteError(null);
    setOpenUid(row.id);
  }

  function rowActions(row) {
    const name = attendeeName(row);
    // A ticket-approved row already has access. Its approve keeps that access
    // through a refund (approvalSource becomes 'admin'), so the button says so.
    const ticketApproved = row.registrationStatus === 'approved' && row.approvalSource === 'ticket';
    return (
      <>
        {canApprove(row) ? (
          <button
            type="button"
            className={secondaryButtonClass}
            aria-label={ticketApproved ? `Keep after refund for ${name}` : `Approve ${name}`}
            onClick={() => act('approveUser', row)}
            disabled={busyUid === row.id}
          >
            {ticketApproved ? 'Keep after refund' : 'Approve'}
          </button>
        ) : null}
        {canRevoke(row) ? (
          // The open confirmation wraps its own text at a readable width.
          <span className="inline-block text-start align-top [&>section]:w-72 [&>section]:max-w-full">
            <DestructiveConfirm
              trigger="Revoke access"
              title={`Revoke access for ${name}`}
              confirmLabel="Revoke this person’s access"
              busyLabel="Revoking access…"
              busy={busyUid === row.id}
              disabled={busyUid === row.id}
              consequence={`They lose access to the attendee-only pages.${row.approvalSource === 'ticket' ? ' Their ticket is not refunded.' : ''} A new ticket will not restore access. Their bookmarks and profile stay on the record. Approving them again restores access.`}
              onConfirm={() => act('revokeUser', row)}
            />
          </span>
        ) : null}
      </>
    );
  }

  const nameCell = (row) => (
    <span className="flex min-w-0 flex-col">
      <span>
        <b className="text-admin-base">{nameOf(row)}</b>
        {row.ticketHolderName ? <span className="ml-xs text-admin-xs text-admin-ink-secondary">From ticket</span> : null}
      </span>
      <span className="text-admin-sm text-admin-ink-secondary [overflow-wrap:break-word]">{row.email}</span>
    </span>
  );
  const accessCell = (row) => (
    <span className="flex flex-col items-start gap-3xs">
      <RecordState state={registrationState(row.registrationStatus, row.revocationReason)} />
      {row.pendingPaidClaim ? <StatusBadge tone="info">Ticket not yet claimed</StatusBadge> : null}
      {row.registrationStatus === 'revoked' && row.revocationReason === 'entitlement_lost'
        ? <span className="text-admin-sm text-admin-ink-secondary">{ENTITLEMENT_LOST_NOTE}</span>
        : approvedBy(row) ? <span className="text-admin-sm text-admin-ink-secondary">{approvedBy(row)}</span> : null}
    </span>
  );
  const notesCell = (row) => {
    const badges = badgesOf(row);
    const past = Array.isArray(row.pastAttendance) ? row.pastAttendance.filter((entry) => typeof entry === 'string') : [];
    if (!row.speakerId && !badges.length && !past.length) return <span className="sr-only">None</span>;
    return (
      <span className="flex flex-wrap items-center gap-x-xs gap-y-3xs text-admin-sm text-admin-ink-secondary">
        {row.speakerId ? <StatusBadge tone="info">Speaker</StatusBadge> : null}
        {badges.length ? <span>{badges.length} custom {badges.length === 1 ? 'badge' : 'badges'}</span> : null}
        {past.length ? <span>Past attendance: {past.join('; ')}</span> : null}
      </span>
    );
  };

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Attendees"
        identifiers={attendeesLoaded ? attendeeCount(rows.length) : 'Counting attendees…'}
        description="Approve access, revoke it, and download the list. Organizer approvals stay in place after refunds. Downloads include private registration answers; keep these files secure."
        actions={(<>
          <button type="button" className={secondaryButtonClass} disabled={registrationLoading}
            onClick={() => setRegistrationRun((run) => run + 1)}>
            Refresh registration
          </button>
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={exportShown}
            disabled={!attendeesLoaded || exporting || view.shown.length === 0}
            aria-busy={exporting ? 'true' : undefined}
          >
            <AdminIcon name="download" className="h-[18px] w-[18px] shrink-0" />
            <BusyLabel busy={exporting} pending="Downloading the list…">
              Download<span className="sr-only"> {attendeeCount(view.shown.length)}</span>
            </BusyLabel>
          </button>
        </>)}
      />

      {registrationError ? <Notice tone="error" message={registrationError} /> : null}

      {attendeesLoaded && asksQuestions ? <RegistrationSummary form={registrationForm} records={registration.records} /> : null}
      {attendeesLoaded ? <CustomBadgeReports rows={rows} call={call} isOperator={adminTier === 'operator'} /> : null}

      {exportResult?.tone === 'ok' ? <SaveStatus message={exportResult.message} /> : null}
      {exportResult?.tone === 'error' ? <Notice tone="error" message={exportResult.message} /> : null}
      {exportResult?.tone === 'caution' ? <Notice tone="caution" message={exportResult.message} /> : null}

      {deleteResult?.tone === 'ok' ? (
        <p
          ref={deleteResultRef}
          tabIndex={-1}
          role="status"
          className="text-admin-sm text-admin-ink-secondary"
        >
          {deleteResult.message}
        </p>
      ) : null}
      {deleteResult?.tone === 'incomplete' ? (
        <div ref={deleteResultRef} tabIndex={-1} className="flex flex-col items-start gap-xs">
          <Notice tone="error" message={`${deleteResult.name}: ${deleteResult.message}`} />
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={retryDelete}
            disabled={retrying}
            aria-busy={retrying ? 'true' : undefined}
          >
            <BusyLabel busy={retrying} pending="Deleting the attendee…">Try the delete again</BusyLabel>
          </button>
        </div>
      ) : null}

      {listFailed ? (
        <Notice
          tone="caution"
          message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Trying again…` : "The list did not refresh. Trying again…"}
        />
      ) : null}

      {!attendeesLoaded ? (
        <AdminLoadingState label="Loading attendees…" rows={6} />
      ) : (
        <RecordList
          name="Attendees"
          noun={{ one: 'attendee', other: 'attendees' }}
          items={sorted}
          getKey={(row) => row.id}
          itemName={attendeeName}
          columns={[
            { id: 'name', header: 'Name', sort: (a, b) => nameOf(a).localeCompare(nameOf(b)), cell: nameCell },
            {
              id: 'organization', header: 'Organization',
              sort: (a, b) => a.organization.localeCompare(b.organization),
              blank: (row) => !row.organization,
              cell: (row) => row.organization || <span className="text-admin-ink-secondary">Not given</span>,
            },
            { id: 'access', header: 'Access', cell: accessCell },
            { id: 'notes', header: 'Notes', cell: notesCell },
          ]}
          search={{
            placeholder: 'Search by name, email or organization',
            text: (row) => [row.displayName, row.ticketHolderName, row.email, row.organization, row.id].filter((value) => typeof value === 'string').join(' '),
          }}
          filters={STATUS_FILTERS}
          sortedBy={{ column: 'name', direction: 'ascending' }}
          onShownChange={(shown, { filter, searched }) => setView({ shown, filter, searched })}
          onOpen={open}
          openKey={openUid}
          rowActions={rowActions}
          card={(row) => (
            <span className="flex min-w-0 flex-col gap-3xs">
              {nameCell(row)}
              {row.organization ? <span className="text-admin-sm">{row.organization}</span> : null}
              {accessCell(row)}
              {notesCell(row)}
            </span>
          )}
          empty={(
            <AdminEmptyState
              title="No attendees yet"
              description="Import a registration list to add attendees."
              action={<Link to="/admin/import" className={secondaryButtonClass}>Import attendees</Link>}
            />
          )}
        />
      )}

      {openRow ? (
        <SidePanel
          key={openRow.id}
          title={attendeeName(openRow)}
          status={(
            <span className="flex flex-wrap items-center gap-xs">
              <RecordState state={registrationState(openRow.registrationStatus, openRow.revocationReason)} />
              {openRow.pendingPaidClaim ? <StatusBadge tone="info">Ticket not yet claimed</StatusBadge> : null}
              {openRow.ticketHolderName ? <span>Name from ticket</span> : null}
              {approvedBy(openRow) ? <span>{approvedBy(openRow)}</span> : null}
            </span>
          )}
          busy={panelBusy}
          onClose={() => { setRowDeleteError(null); setOpenUid(null); }}
        >
          <AttendeeRecordPanel
            row={openRow}
            blockedBadges={blockedBadges.get(openRow.id)}
            blockedBadgesFailed={blockedBadgesFailed}
            isOperator={adminTier === 'operator'}
            registrationForm={registrationForm}
            answers={answersByUid.get(openRow.id) ?? []}
            deleteError={rowDeleteError?.uid === openRow.id ? rowDeleteError.error : null}
            draft={pastAttendanceDrafts.current.get(openRow.id) ?? null}
            onDraftChange={(lines) => setPastAttendanceDraft(openRow.id, lines)}
            onBusyChange={setPanelBusy}
            onDeleteStart={deleteStarted}
            onDeleted={deleted}
            onDeleteFailed={deleteFailed}
          />
        </SidePanel>
      ) : null}
    </div>
  );
}
