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
//   pending   → Approve, and Decline where a new account is a request to
//               attend (shared/registration takesRequestsToAttend)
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
// Every valid ticket nobody has claimed shows here too (#1776), from the same
// server read as the overview and the CSV. A ticket whose email matches an
// account labels that account. Any other is a row of its own, with no account
// action, until its holder signs in.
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
//
// On an organization site (ADR 0012) the page is Accounts: who has an account,
// and the delete for a person who asks for it. The conference parts stay out.
import { Link, useSearchParams } from 'react-router';
import AdminIcon from '../components/AdminIcon.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CATCH_UP_MESSAGE, useListMayBeStale, useListenerFailureReport } from '../useListenerFailureReport.js';
import { isServerDelivery, readStamp } from '../adminWriteClock.js';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { takesSiteRegistrations } from '../../lib/useRegistrationLink.js';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminCollection } from '../adminSource.js';
import { saveTextFile } from '../downloadFile.js';
import {
  DestructiveConfirm,
  Notice,
  SaveStatus,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import { isWaitingRequest } from 'shared/registration';
import { activeQuestions } from 'shared/registrationForm';
import { AttendeeAnswers, RegistrationSummary } from '../components/RegistrationAnswers.jsx';
import AttendeeRecordPanel, { ENTITLEMENT_LOST_NOTE, attendeeName, refusedBeforeDelete, seenStatus } from '../components/AttendeeRecordPanel.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
  StatusBadge,
} from '../components/adminChrome.jsx';
import RecordList from '../components/RecordList.jsx';
import SendAgain from '../components/SendAgain.jsx';
import TicketingConfirmation from '../components/TicketingConfirmation.jsx';
import { ActionFeedback } from '../components/ActionFeedback.jsx';
import SidePanel from '../components/SidePanel.jsx';
import { deadMatter } from '../recordState.js';
import SavedUndo from '../savedUndo.jsx';

// Loaded with the page: as its own chunk it arrived after the list had
// drawn and pushed the search and the list down.
import CustomBadgeReports from '../components/CustomBadgeReports.jsx';

// `pending` is every signed-in account that holds no ticket and no
// approval. "Pending" read as a queue waiting on the organizer (issue #1843),
// so the word states what the account lacks. Where a new account is a request
// to attend (issue #2795) it is that queue, and REQUEST_LABELS says so.
const REGISTRATION_LABELS = {
  pending: 'No ticket',
  ticketed: 'Ticketed',
  approved: 'Approved',
  revoked: 'Revoked',
};
const REQUEST_LABELS = { ...REGISTRATION_LABELS, pending: 'Waiting for approval', revoked: 'Declined or revoked' };

/** The status tabs. Their ids are the export's `filter.status` values. */
const statusFilters = (labels) => [
  ...Object.entries(labels).map(([id, label]) => ({
    id,
    label,
    match: labels === REQUEST_LABELS && id === 'pending' ? isWaitingRequest : (row) => row.registrationStatus === id,
  })),
  { id: 'unclaimed', label: 'Ticket not claimed', match: (row) => Boolean(row.ticketClaim) },
];
const TICKET_FILTERS = statusFilters(REGISTRATION_LABELS);
const REQUEST_FILTERS = statusFilters(REQUEST_LABELS);

/** The row of a ticket holder with no account. Its id can match no account id. */
const holderRow = (ticket) => ({
  id: `ticket/${ticket.id}`, ticketId: ticket.id, email: ticket.email, organization: '',
  ticketHolderName: ticket.name || null, ticketClaim: ticket.label,
});

const REVOKED_WORDS = { entitlement_lost: 'Ticket access ended', declined: 'Declined' };

/**
 * The account's registration status, as a word in a badge whose tint agrees
 * with it, never colour alone (§8.1). `revoked` is dead matter and keeps
 * its word on the standing-matter ink; every other status renders in the
 * neutral tone, because none of them is this admin's Draft/Live vocabulary.
 */
export function registrationState(status, reason) {
  if (status === 'revoked') return deadMatter(REVOKED_WORDS[reason] ?? REGISTRATION_LABELS.revoked);
  return { id: status ?? 'pending', label: REGISTRATION_LABELS[status] ?? status ?? REGISTRATION_LABELS.pending };
}

/** Where an account's access comes from, in the organizer's words. */
function accessFrom(row) {
  // The status alone gives no access here. The mark stays after the speaker
  // record is deleted, so no other page can explain the access.
  if (['pending', 'ticketed'].includes(row.registrationStatus) && row.speakerId == null && row.removedSpeakerId != null) {
    return 'Has access as a former speaker';
  }
  if (!row.approvalSource) return null;
  return row.approvalSource === 'admin' ? 'Approved by an organizer' : 'Approved by ticket';
}

/** The access word: a ticket that waits for a claim is not "No ticket". */
function accessState(row, requests) {
  if (row.ticketId) return { id: 'no_account', label: 'No account' };
  if (row.ticketClaim && row.registrationStatus === 'pending') return null;
  if (requests && row.registrationStatus === 'pending') {
    return { id: 'pending', label: isWaitingRequest(row) ? REQUEST_LABELS.pending : 'Speaker access' };
  }
  return registrationState(row.registrationStatus, row.revocationReason);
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

/** 'refused' or 'unknown' when an approved person's approval email did not go out as it should, or null. */
const emailProblem = (row) => (row.registrationStatus === 'approved' && ['refused', 'unknown'].includes(row.approvalEmail?.state)
  ? row.approvalEmail.state : null);
const needsAccessDecision = (row) => row.registrationStatus === 'revoked' && row.revocationReason === 'admin_revocation' && row.validTicket;
const ACCESS_DECISION = 'Valid ticket needs an access decision';
const EMAIL_WORDS = Object.freeze({
  refused: { tone: 'error', words: 'Did not get the approval email' },
  unknown: { tone: 'caution', words: 'May not have the approval email' },
});
const SENT_WORDS = Object.freeze({
  sent: { tone: 'ok', message: (to) => `The approval email to ${to} was sent.` },
  refused: { tone: 'error', message: (to) => `The approval email to ${to} was refused again. Check the address, or tell them another way.` },
  unknown: { tone: 'caution', message: (to) => `The approval email to ${to} may not have arrived. Ask them before you send it again.` },
});

/** Who the notice above the list names: up to three people, then a count. */
function missedEmailNotice(people) {
  const names = people.slice(0, 3).map(attendeeName);
  const more = people.length - names.length;
  return `Approved, but may not know it: ${names.join(', ')}${more ? ` and ${more} more` : ''}. The approval email did not go out as it should. Use Send again in the list.`;
}

/** "1 attendee", "42 attendees". */
function attendeeCount(count, noun = 'attendee') {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

const nameOf = (row) => row.displayName?.trim() || row.ticketHolderName || 'No name yet';
const badgesOf = (row) => (Array.isArray(row.customBadges)
  ? row.customBadges.filter((badge) => typeof badge === 'string' && badge.trim())
  : []);

export default function AdminAttendees() {
  const call = useAdminApi();
  const { adminTier } = useAuth();
  const { eventConfig, features } = useEventConfig();
  const organization = features.events === true;
  // Whether a new account is a request to attend, which staff approve or decline.
  const requests = takesSiteRegistrations(eventConfig, features);
  const filters = requests ? REQUEST_FILTERS : TICKET_FILTERS;
  // The Overview links to one tab. Later choices stay out of the address.
  const [searchParams] = useSearchParams();
  const [linkedFilter] = useState(() => filters.find(({ id }) => id === searchParams.get('status'))?.id);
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
  // { tone, message } after a send again. The button can leave with the
  // answer, so the focus moves here.
  const [emailResult, setEmailResult] = useState(null);
  const emailResultRef = useRef(null);
  const [approval, setApproval] = useState(null);
  const [approvalError, setApprovalError] = useState(null);
  const [approvalResult, setApprovalResult] = useState(null);
  const approvalResultRef = useRef(null);
  const refreshButtonRef = useRef(null);
  const actingRef = useRef(false);
  // Whether the open panel is waiting on a write; Close waits with it.
  const [panelBusy, setPanelBusy] = useState(false);

  useEffect(() => {
    if (deleteResult) deleteResultRef.current?.focus();
  }, [deleteResult]);
  useEffect(() => {
    if (approvalResult) approvalResultRef.current?.focus({ preventScroll: true });
  }, [approvalResult]);

  // Answer writes invalidate the staff read. Refresh also picks up new checkout seats.
  const [registration, setRegistration] = useState(null);
  const [registrationError, setRegistrationError] = useState(null);
  const [registrationRun, setRegistrationRun] = useState(0);
  const [registrationLoading, setRegistrationLoading] = useState(!organization);
  useEffect(() => {
    // The live settings can turn a conference copy of the page into this one.
    if (organization) {
      setRegistration(null);
      setRegistrationError(null);
      setRegistrationLoading(false);
      return undefined;
    }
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
  }, [call, organization, registrationRun]);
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

  // Holders whose account arrived after the ticket read: the account's own row
  // takes over at once, and the tickets are read again to show the claim.
  const joined = useMemo(() => {
    const accounts = new Map();
    for (const { email } of rows ?? []) {
      const key = typeof email === 'string' ? email.trim().toLowerCase() : '';
      accounts.set(key, (accounts.get(key) ?? 0) + 1);
    }
    return new Set((registration?.unclaimed ?? [])
      .filter((ticket) => !ticket.uid && ticket.email && accounts.get(ticket.email) === 1).map((ticket) => ticket.id));
  }, [rows, registration]);
  const joinedKey = [...joined].join(' ');
  useEffect(() => {
    if (joinedKey) setRegistrationRun((run) => run + 1);
  }, [joinedKey]);

  // Sorted by the name the row shows, so the list matches its "Name,
  // ascending" mark; unnamed accounts then go by email.
  const sorted = useMemo(() => {
    const holders = [];
    const claims = new Map();
    const validTickets = new Set(registration?.validTicketUids);
    for (const ticket of registration?.unclaimed ?? []) {
      if (!ticket.uid) {
        if (!joined.has(ticket.id)) holders.push(holderRow(ticket));
      } else if (ticket.paid || !claims.has(ticket.uid)) claims.set(ticket.uid, ticket.label);
    }
    return [...(rows ?? []).map((row) => ({
      ...row,
      ticketHolderName: !row.displayName?.trim() && Object.hasOwn(registration?.names ?? {}, row.id)
        ? registration.names[row.id] : null,
      ticketClaim: claims.get(row.id) ?? null,
      validTicket: validTickets.has(row.id),
    })), ...(rows ? holders : [])].sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || (a.email || a.id).localeCompare(b.email || b.id));
  }, [rows, registration, joined]);
  // Unsaved past-attendance lists by uid; they outlast a closed panel.
  const pastAttendanceDrafts = useRef(new Map());
  const setPastAttendanceDraft = (uid, lines) => {
    if (lines === null) pastAttendanceDrafts.current.delete(uid);
    else pastAttendanceDrafts.current.set(uid, lines);
  };
  const missedEmails = sorted.filter(emailProblem);
  const openRow = openUid ? sorted.find((row) => row.id === openUid) ?? null : null;

  async function act(endpoint, row) {
    if (actingRef.current) return;
    actingRef.current = true;
    const approves = endpoint === 'approveUser';
    setBusyUid(row.id);
    if (approves) setApprovalError(null);
    try {
      const result = await call(endpoint, { uid: row.id, expected: seenStatus(row) });
      const emailWarning = result?.emailProblem
        ? `${attendeeName(row)} is approved, but the email that tells them ${result.emailProblem === 'refused' ? 'did not go out' : 'may not have arrived'}. Use Send again in the list.`
        : null;
      if (approves) setApproval(null);
      if (result?.approvalId) {
        setApprovalResult({
          uid: row.id, name: attendeeName(row), id: result.approvalId, emailWarning, returnFocus: approval?.returnFocus,
        });
        return;
      }
      if (emailWarning) {
        showToast(emailWarning, { tone: 'error' });
        return;
      }
      showToast(
        result?.changed === false
          ? 'That account was already in this state.'
          : endpoint === 'revokeUser' && canDecline(row) ? `The request from ${attendeeName(row)} is declined.`
          : REGISTRATION_LABELS[result?.registrationStatus]
            ? `Registration set to ${REGISTRATION_LABELS[result.registrationStatus].toLowerCase()}.`
            : 'Registration updated.',
      );
    } catch (err) {
      if (approves) setApprovalError(plannerMessage(err.message));
      else showToast(plannerMessage(err.message), { tone: 'error' });
    } finally {
      actingRef.current = false;
      setBusyUid(null);
    }
  }

  async function sendEmailAgain(row, confirmed) {
    if (actingRef.current) return;
    actingRef.current = true;
    setBusyUid(row.id);
    setEmailResult(null);
    try {
      const { outcome } = await call('resendApprovalEmail', { uid: row.id, seenRound: row.approvalEmail.round, confirmed });
      const { tone, message } = SENT_WORDS[outcome];
      setEmailResult({ tone, message: message(row.email) });
    } catch (err) {
      setEmailResult({ tone: 'error', message: plannerMessage(err.message) });
    } finally {
      actingRef.current = false;
      setBusyUid(null);
      emailResultRef.current?.focus();
    }
  }

  async function exportShown() {
    if (exportingRef.current || view.shown.length === 0) return;
    exportingRef.current = true;
    setExporting(true);
    setExportResult(null);
    try {
      const result = await call('exportAttendees', {
        uids: view.shown.filter((row) => !row.ticketId).map((row) => row.id),
        ticketIds: view.shown.filter((row) => row.ticketId).map((row) => row.ticketId),
        filter: { status: view.filter, searched: view.searched },
      });
      saveTextFile(result.filename, result.csv);
      const attendees = view.shown.length - result.skipped;
      const exported = `Exported ${attendeeCount(attendees)} to ${result.filename}.${result.rowCount > attendees
        ? ` The file has ${result.rowCount} rows, because an attendee with more than one ticket has a row for each.` : ''}`;
      setExportResult(result.skipped > 0
        ? {
          tone: 'caution',
          message: `${exported} ${attendeeCount(result.skipped)} changed since the list loaded and ${result.skipped === 1 ? 'is' : 'are'} not in the file. Select Refresh registration, then download again.`,
        }
        : listStale ? {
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

  function deleteUnfinished({ uid, name, expected, error }) {
    setOpenUid(null);
    setRowDeleteError(null);
    setDeleteResult({
      tone: 'incomplete',
      uid,
      name,
      expected,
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

  function deleteFailed({ uid, name, expected, error }) {
    const stillListed = (rowsRef.current ?? []).some((listed) => listed.id === uid);
    if (refusedBeforeDelete(error) && stillListed) {
      setOpenUid(uid);
      setRowDeleteError({ uid, error });
      return;
    }
    deleteUnfinished({ uid, name, expected, error });
  }

  async function retryDelete() {
    if (deleteResult?.tone !== 'incomplete' || retrying) return;
    const { uid, name, expected } = deleteResult;
    setRetrying(true);
    try {
      await call('deleteAttendee', { uid, expected });
      deleted({ name });
    } catch (err) {
      // The account changed after the first press, so the person confirms again on the record as it is now.
      if (err?.code === 'stale-confirmation') {
        setDeleteResult(null);
        deleteFailed({ uid, name, expected, error: err });
      } else deleteUnfinished({ uid, name, expected, error: err });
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
    // Where tickets have limits (#557), an approval by staff lifts them. After a failed read they may exist.
    const approve = registration?.ticketLimits ?? registrationError !== null ? 'Approve whole event' : ticketApproved ? 'Keep after refund' : 'Approve';
    return (
      <>
        {emailProblem(row) ? (
          <SendAgain to={row.email} mayHaveArrived={emailProblem(row) === 'unknown'} busy={busyUid === row.id} disabled={busyUid !== null}
            onSend={(confirmed) => sendEmailAgain(row, confirmed)} />
        ) : null}
        {canApprove(row) ? (
          <button
            type="button"
            className={secondaryButtonClass}
            aria-label={approve === 'Approve'
              ? (row.displayName?.trim() || row.ticketHolderName ? `Approve ${name}` : `Approve registration for ${name}`)
              : `${approve} for ${name}`}
            aria-haspopup="dialog"
            onClick={(event) => {
              const returnFocus = event.currentTarget.closest('tr, li')?.querySelector('.admin-record-list__open');
              setApprovalError(null);
              setApproval({ row, label: approve, ticketApproved, returnFocus });
            }}
            disabled={busyUid !== null}
          >
            {approve}
          </button>
        ) : null}
        {canDecline(row) ? (
          <span className="inline-block text-start align-top [&>section]:w-72 [&>section]:max-w-full">
            <DestructiveConfirm
              trigger="Decline"
              title={`Decline the request from ${name}`}
              confirmLabel="Decline this request"
              busyLabel="Declining the request…"
              busy={busyUid === row.id}
              disabled={busyUid === row.id}
              consequence="They get no access to the attendee-only pages. The site does not email them, so tell them yourself. You can still approve them later."
              onConfirm={() => act('revokeUser', row)}
            />
          </span>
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

  // A decline and a revocation are one endpoint: the server picks by the status.
  const canDecline = (row) => requests && isWaitingRequest(row);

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
      {accessState(row, requests) ? <RecordState state={accessState(row, requests)} /> : null}
      {row.ticketClaim ? <StatusBadge tone="info">{row.ticketClaim}</StatusBadge> : null}
      {needsAccessDecision(row) ? <StatusBadge tone="caution">{ACCESS_DECISION}</StatusBadge> : null}
      {row.registrationStatus === 'revoked' && row.revocationReason === 'entitlement_lost'
        ? <span className="text-admin-sm text-admin-ink-secondary">{ENTITLEMENT_LOST_NOTE}</span>
        : accessFrom(row) ? <span className="text-admin-sm text-admin-ink-secondary">{accessFrom(row)}</span> : null}
      {emailProblem(row) ? <StatusBadge tone={EMAIL_WORDS[emailProblem(row)].tone}>{EMAIL_WORDS[emailProblem(row)].words}</StatusBadge> : null}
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
        title={organization ? 'Accounts' : 'Attendees'}
        identifiers={attendeesLoaded ? attendeeCount(sorted.length, organization ? 'account' : 'attendee') : organization ? 'Counting accounts…' : 'Counting attendees…'}
        description={organization
          ? 'People who signed in to your site, without your team. Open an account to delete it when the person asks.'
          : `Approve access, revoke it, and download the list. ${registration?.ticketLimits ? 'Your approval opens the whole event, not only the days and sessions of the person’s ticket. ' : ''}Organizer approvals stay in place after refunds. Downloads include private registration answers; keep these files secure.`}
        actions={organization ? null : (<>
          <button ref={refreshButtonRef} type="button" className={secondaryButtonClass} disabled={registrationLoading}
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
      {attendeesLoaded && !organization ? <CustomBadgeReports rows={rows} call={call} isOperator={adminTier === 'operator'} /> : null}

      <div ref={emailResultRef} tabIndex={-1}><ActionFeedback message={emailResult?.message} tone={emailResult?.tone} /></div>
      {approvalResult ? (
        <div ref={approvalResultRef} tabIndex={-1} className="fixed inset-x-md bottom-md z-30 sm:left-auto">
          <Notice tone={approvalResult.emailWarning ? 'caution' : 'ok'}>
            <span className="flex flex-wrap items-center gap-xs">
              <SavedUndo key={approvalResult.id} inline
                message={approvalResult.emailWarning ?? `Approved ${approvalResult.name}.`}
                label="Undo approval"
                undo={() => call('undoApproval', { uid: approvalResult.uid, approvalId: approvalResult.id })}
                undone={`Restored ${approvalResult.name}’s earlier access.`}
              />
              <button type="button" className={secondaryButtonClass} aria-label="Dismiss approval result" onClick={() => {
                const target = approvalResult.returnFocus?.isConnected ? approvalResult.returnFocus : refreshButtonRef.current;
                setApprovalResult(null);
                target?.focus({ preventScroll: true });
              }}>
                <AdminIcon name="close" className="h-[18px] w-[18px]" />
              </button>
            </span>
          </Notice>
        </div>
      ) : null}
      {missedEmails.length && !organization ? <Notice tone="caution" message={missedEmailNotice(missedEmails)} /> : null}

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
            <BusyLabel busy={retrying} pending="Deleting the account…">Try the delete again</BusyLabel>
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
        <AdminLoadingState label={organization ? 'Loading accounts…' : 'Loading attendees…'} rows={6} />
      ) : (
        <RecordList
          name={organization ? 'Accounts' : 'Attendees'}
          noun={organization ? { one: 'account', other: 'accounts' } : { one: 'attendee', other: 'attendees' }}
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
            ...(organization ? [] : [
              { id: 'access', header: 'Access', cell: accessCell },
              { id: 'notes', header: 'Notes', cell: notesCell },
            ]),
          ]}
          search={{
            placeholder: 'Search by name, email or organization',
            text: (row) => [row.displayName, row.ticketHolderName, row.email, row.organization, row.id].filter((value) => typeof value === 'string').join(' '),
          }}
          filters={organization ? undefined : filters}
          initialFilter={linkedFilter}
          sortedBy={{ column: 'name', direction: 'ascending' }}
          onShownChange={(shown, { filter, searched }) => setView({ shown, filter, searched })}
          onOpen={open}
          openKey={openUid}
          rowActions={organization ? undefined : rowActions}
          card={(row) => (
            <span className="flex min-w-0 flex-col gap-3xs">
              {nameCell(row)}
              {row.organization ? <span className="text-admin-sm">{row.organization}</span> : null}
              {organization ? null : accessCell(row)}
              {organization ? null : notesCell(row)}
            </span>
          )}
          empty={organization ? (
            <AdminEmptyState title="No accounts yet" description="A person gets an account when they sign in to your site." />
          ) : (
            <AdminEmptyState
              title="No attendees yet"
              description="Import a registration list to add attendees."
              action={<Link to="/admin/import" className={secondaryButtonClass}>Import attendees</Link>}
            />
          )}
        />
      )}

      {approval ? (
        <TicketingConfirmation
          title={`Approve ${attendeeName(approval.row)}?`}
          confirmLabel={approval.label === 'Approve' ? 'Confirm approval' : approval.label}
          onConfirm={() => act('approveUser', approval.row)}
          onClose={() => setApproval(null)}
          busy={busyUid === approval.row.id}
          busyLabel="Approving this attendee…"
          error={approvalError}
        >
          <p>{approval.ticketApproved
            ? 'This keeps their access if their ticket is refunded.'
            : 'This gives them access to the event. The site sends a registration email the first time you approve them.'}</p>
          <p>Undo restores their earlier access. They may already have received the email.</p>
        </TicketingConfirmation>
      ) : null}

      {openRow ? (
        <SidePanel
          key={openRow.id}
          title={attendeeName(openRow)}
          status={organization ? null : (
            <span className="flex flex-wrap items-center gap-xs">
              {accessState(openRow, requests) ? <RecordState state={accessState(openRow, requests)} /> : null}
              {openRow.ticketClaim ? <StatusBadge tone="info">{openRow.ticketClaim}</StatusBadge> : null}
              {needsAccessDecision(openRow) ? <StatusBadge tone="caution">{ACCESS_DECISION}</StatusBadge> : null}
              {openRow.ticketHolderName ? <span>Name from ticket</span> : null}
              {accessFrom(openRow) ? <span>{accessFrom(openRow)}</span> : null}
            </span>
          )}
          busy={panelBusy}
          onClose={() => { setRowDeleteError(null); setOpenUid(null); }}
        >
          {openRow.ticketId ? (
            <section aria-label={`Record for ${attendeeName(openRow)}`} className="flex flex-col gap-lg">
              <dl className="grid grid-cols-[auto_1fr] gap-x-md gap-y-xs text-admin-base">
                <dt className="text-admin-ink-secondary">Email</dt>
                <dd className="min-w-0 break-all">{openRow.email || 'Not given'}</dd>
              </dl>
              <p className="text-admin-base">This person has a ticket and no account. The ticket joins their account when they sign in with this email address.</p>
              <AttendeeAnswers form={registrationForm} records={(registration?.records ?? []).filter((record) => record.id === openRow.ticketId)} />
            </section>
          ) : <AttendeeRecordPanel
            row={openRow}
            organization={organization}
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
          />}
        </SidePanel>
      ) : null}
    </div>
  );
}
