// Change requests (issue #188) — every request sent from the public footer
// or from the form on this page, newest first, with a status filter, status
// changes, and an outright removal. Reads `change_requests` directly
// (firestore.rules: isAdmin() read, either tier) the way AdminFeedback reads
// `feedback`; every write goes through an endpoint, because the rules deny
// every client write and each write must commit with its admin_logs row on
// the server (functions/src/admin/changeRequests.cjs).
//
// The flag gates SENDING only. With `changeRequests` off the form is absent
// and the server refuses every submission, but the list, the status changes,
// and the removal still work, so staff can clear the store after the flag
// goes off.
//
// A row is a queue row in the admin story's sense (§3.4): the status word,
// then the one next step as the row's action. Decline is the quieter second
// action, and Remove stands at the row's end behind the destructive moment.
// The request text is the requester's own words: it renders as text in a
// pre-wrapped paragraph, and the page field is text, never a link.
//
// On the December 2026 page anatomy: the list comes first, then the form,
// then one Settings panel (requester emails and the feature switch); the
// status filter is a row of tabs with counts above the list (the address
// still carries it), a row's
// actions go under its text on a phone, times are on the event's clock, and
// the row's status controls stay focusable while another action runs
// (aria-disabled; changeStatus refuses).
//
// Issue #330: every staff member reads which requester emails are on, and
// an operator changes that here. Each row states the delivery of its
// emails, with a retry where the server would allow one, and a done or
// declined row takes the reply and the result link its requester reads
// (components/ChangeRequestEmails.jsx).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import { isServerDelivery, readStamp } from '../adminWriteClock.js';
import { useSearchParams } from 'react-router';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { focusFirstError } from '../../lib/focusFirstError.js';
import { createSubmissionKey } from '../../lib/submissionKey.js';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminCollection, subscribeAdminDoc } from '../adminSource.js';
import { formatPublishedAt, toDate } from '../versionHistory.js';
import ListFilters from '../components/ListFilters.jsx';
import {
  DestructiveConfirm,
  Notice,
  Panel,
  SaveStatus,
  ServerErrorSummary,
  TextAreaField,
  TextField,
  linkButtonClass,
  primaryButtonClass,
  rowMetaClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import {
  ChangeRequestEmailSettings,
  EmailSettingsSummary,
  NoticeDelivery,
  OutcomeDetails,
  readEmailSettings,
} from '../components/ChangeRequestEmails.jsx';
import FeatureSwitch from '../components/FeatureSwitch.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  StatusBadge,
} from '../components/adminChrome.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useScreenshotFiles } from '@screenshot-ui/ScreenshotField.jsx';
import { encodeScreenshots, SIGNED_IN_SCREENSHOT_MIB } from '@screenshot-ui/browser.mjs';
import AdminScreenshotField from '../components/AdminScreenshotField.jsx';
import RequestScreenshots from '../components/RequestScreenshots.jsx';
import { useRequestAnchor } from '../useRequestAnchor.js';
import { isUnconfirmedError } from '../../lib/authedWrite.js';

/** The server's limits (functions/src/admin/changeRequests.cjs). */
const MAX_MESSAGE_LENGTH = 2000;
const MAX_PAGE_LENGTH = 200;

/** One word per status, spelled the same everywhere it appears. */
export const STATUS_LABELS = Object.freeze({
  new: 'New',
  in_progress: 'In progress',
  done: 'Done',
  declined: 'Declined',
});

// The tone under each word. The word is always the first signal.
const STATUS_TONE = Object.freeze({
  new: 'caution',
  in_progress: 'info',
  done: 'ok',
  declined: 'dead',
});

/** The line a successful change states, by the status it set. */
const STATUS_RESULTS = Object.freeze({
  new: 'Request reopened.',
  in_progress: 'Request marked in progress.',
  done: 'Request marked done.',
  declined: 'Request declined.',
});

/** The row's one next step, by status. */
const NEXT_STEP = Object.freeze({
  new: { status: 'in_progress', label: 'Mark in progress' },
  in_progress: { status: 'done', label: 'Mark done' },
  done: { status: 'new', label: 'Reopen' },
  declined: { status: 'new', label: 'Reopen' },
});

const OPEN_STATUSES = Object.freeze(['new', 'in_progress']);

export const FILTERS = Object.freeze([
  { value: 'open', label: 'Open (new and in progress)', empty: 'open' },
  { value: 'all', label: 'All', empty: null },
  { value: 'new', label: 'New', empty: 'new' },
  { value: 'in_progress', label: 'In progress', empty: 'in progress' },
  { value: 'done', label: 'Done', empty: 'done' },
  { value: 'declined', label: 'Declined', empty: 'declined' },
]);
const DEFAULT_FILTER = 'open';

/** The filter the URL names; anything else reads as Open. */
export function readFilter(value) {
  return FILTERS.some((filter) => filter.value === value) ? value : DEFAULT_FILTER;
}

/** A stored status the page does not know reads as New. */
function statusOf(row) {
  return Object.hasOwn(STATUS_LABELS, row?.status) ? row.status : 'new';
}

function matches(row, filter) {
  if (filter === 'all') return true;
  if (filter === 'open') return OPEN_STATUSES.includes(statusOf(row));
  return statusOf(row) === filter;
}

/** "Showing 3 of 12 requests." The noun agrees with the total. */
export function countLine(shown, total) {
  return `Showing ${shown} of ${total} ${total === 1 ? 'request' : 'requests'}.`;
}

/** The form a staff member sends a request from. Rendered only while the flag is on. */
function RequestForm({ call }) {
  const [message, setMessage] = useState('');
  const [page, setPage] = useState('');
  const screenshots = useScreenshotFiles(SIGNED_IN_SCREENSHOT_MIB);
  const [messageError, setMessageError] = useState(null);
  const [error, setError] = useState(null);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState('');
  // One key per form session, resent unchanged on a retry of the same text
  // and replaced after a success or an edit (lib/submissionKey.js), so a
  // retry after a dropped answer is stored once.
  const [submissionKey] = useState(createSubmissionKey);
  const formRef = useRef(null);
  const errorRef = useRef(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  async function submit(event) {
    event.preventDefault();
    if (sending) return;
    setStatus('');
    setError(null);
    if (!message.trim()) {
      setMessageError('Say what should change.');
      // After the render that marks the field; the send control stays
      // enabled, because a dead control announces nothing.
      window.setTimeout(() => focusFirstError(formRef.current), 0);
      return;
    }
    setMessageError(null);
    setSending(true);
    try {
      const request = { message: message.trim(), page: page.trim() || null };
      await call('submitChangeRequest', {
        ...request,
        ...(screenshots.files.length ? await encodeScreenshots(screenshots.files) : {}),
        submissionKey: submissionKey.keyFor({ ...request, files: screenshots.files.map(({ id }) => id) }),
      });
      submissionKey.reset();
      screenshots.reset();
      setMessage('');
      setPage('');
      setStatus('Request sent.');
    } catch (err) {
      setError(err);
    } finally {
      setSending(false);
    }
  }

  return (
    <Panel title="Request a change" description="Staff requests join the same list as requests from the public site.">
      <form ref={formRef} className="flex flex-col gap-sm" onSubmit={submit}
        onPaste={sending ? undefined : screenshots.onPaste} noValidate>
        <ServerErrorSummary error={error} errorRef={errorRef} refusedTitle="The request was not sent" />
        <TextAreaField
          label="What should change?"
          value={message}
          onChange={(next) => {
            setMessage(next);
            if (messageError && next.trim()) setMessageError(null);
          }}
          error={messageError}
          rows={4}
          maxLength={MAX_MESSAGE_LENGTH}
          required
        />
        <TextField hint="The page the change is about, such as /travel."
          label="Page (optional)"
          value={page}
          onChange={setPage}
          maxLength={MAX_PAGE_LENGTH}
          
        />
        <AdminScreenshotField selection={screenshots} disabled={sending} />
        <div className="flex flex-wrap items-center gap-sm">
          <button
            type="submit"
            className={primaryButtonClass}
            aria-busy={sending || undefined}
          >
            <BusyLabel busy={sending} pending="Sending the change request…">Send request</BusyLabel>
          </button>
          {status ? <SaveStatus message={status} /> : null}
        </div>
      </form>
    </Panel>
  );
}

export default function AdminChangeRequests() {
  const call = useAdminApi();
  const { isOperator } = useAuth();
  const { features, eventConfig } = useEventConfig();
  const enabled = features?.changeRequests === true;
  const [searchParams, setSearchParams] = useSearchParams();
  const requestId = searchParams.get('request');
  const filter = readFilter(searchParams.get('status') ?? (requestId ? 'all' : null));
  const filterEntry = FILTERS.find((entry) => entry.value === filter);

  const [rows, setRows] = useState(null);
  useRequestAnchor(requestId, rows);
  const [listError, setListError] = useState(null);
  // The action in flight, keyed to the control that was pressed:
  // { id, control: 'next' | 'decline' | 'remove', row }. The listener can
  // deliver the committed status, or the removal, before the HTTP answer,
  // so the pressed control, not the status it asked for, carries "Saving the status…"
  // until the call settles, and `row` (the row as pressed) holds a removed
  // row on screen until then.
  const [pending, setPending] = useState(null);
  // A failed action, stated on its row until the next try.
  const [rowError, setRowError] = useState(null);
  // The result of the last status change or removal, stated in place.
  const [result, setResult] = useState('');
  const headingRef = useRef(null);

  // When the control the reader pressed is gone, or its row has left the
  // filter, the keyboard goes to the list's own heading rather than to the
  // page body. Focus the reader has already moved elsewhere is left alone.
  const focusListFrom = useCallback((pressed) => {
    const active = typeof document === 'undefined' ? null : document.activeElement;
    if (!active || active === document.body || active === pressed || !active.isConnected) {
      headingRef.current?.focus();
    }
  }, []);

  useEffect(() => subscribeAdminCollection(
    'change_requests',
    (docs, metadata) => { setRows(docs); setListError(null); if (isServerDelivery(metadata)) setLastServerRead(readStamp()); },
    setListError,
  ), []);

  // The requester email settings (issue #330); null until the first snapshot.
  const [emailSettings, setEmailSettings] = useState(null);
  // A failed settings listener leaves the email state unknown; staff are
  // told so until the next good snapshot (review finding 2 on #539).
  const [settingsError, setSettingsError] = useState(null);
  const [lastServerRead, setLastServerRead] = useState(undefined);
  const listFailed = useListenerFailureReport('change-requests-listener', { error: listError, hasRows: rows !== null, lastServerRead });
  // The settings notice stays (the goal is partly blocked); the failure is also reported.
  useListenerFailureReport('change-request-email-settings', { error: settingsError });
  useEffect(() => subscribeAdminDoc(
    'change_request_settings/notices',
    (data) => { setEmailSettings(readEmailSettings([{ id: 'notices', ...data }])); setSettingsError(null); },
    setSettingsError,
  ), []);
  const settingsForRows = emailSettings ?? readEmailSettings([]);

  // The row an action is in flight on stays on screen until the call
  // settles, even when the listener has already removed it or its new
  // status leaves the filter, so the pressed control does not vanish from
  // under the keyboard.
  const listed = useMemo(() => {
    if (!rows || !pending || rows.some((row) => row.id === pending.id)) return rows;
    return [...rows, pending.row];
  }, [rows, pending]);

  const shown = useMemo(() => {
    if (!listed) return [];
    return listed
      .filter((row) => matches(row, filter) || row.id === pending?.id)
      .sort((a, b) => (toDate(b.createdAt)?.getTime() ?? 0) - (toDate(a.createdAt)?.getTime() ?? 0));
  }, [listed, filter, pending]);

  const setFilter = useCallback((value) => {
    const next = new URLSearchParams(searchParams);
    next.delete('request');
    if (value === DEFAULT_FILTER) next.delete('status');
    else next.set('status', value);
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  async function changeStatus(row, status, control, pressed) {
    if (pending) return;
    setPending({ id: row.id, control, row });
    setRowError(null);
    setResult('');
    try {
      await call('updateChangeRequestStatus', { id: row.id, status });
      setResult(STATUS_RESULTS[status]);
      // The next-step control stays on the row with its new words; a
      // Decline goes, and a row whose new status the filter leaves out goes
      // with the settled call.
      if (control !== 'next' || !matches({ status }, filter)) focusListFrom(pressed);
    } catch (err) {
      setRowError({ id: row.id, message: `This did not save. ${err.message}` });
    } finally {
      setPending(null);
    }
  }

  async function remove(row) {
    if (pending) return;
    setPending({ id: row.id, control: 'remove', row });
    setRowError(null);
    setResult('');
    try {
      await call('deleteChangeRequest', { id: row.id });
      setResult('Request removed.');
      // The row and its controls leave with the next snapshot, so the
      // keyboard goes to the list's own heading rather than to the page.
      headingRef.current?.focus();
    } catch (err) {
      setRowError({ id: row.id, message: isUnconfirmedError(err) ? err.message : `The request was not removed. ${err.message}` });
    } finally {
      setPending(null);
    }
  }

  const filterChoices = FILTERS.filter((entry) => entry.value !== 'all').map((entry) => ({
    id: entry.value,
    label: entry.value === 'open' ? 'Open' : entry.label,
    match: (row) => matches(row, entry.value),
  }));
  const noRequests = <AdminEmptyState title="No change requests" description="No one has sent a change request yet." />;

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Change requests"
        identifiers={listed === null ? 'Loading change requests…' : `${listed.filter((row) => OPEN_STATUSES.includes(statusOf(row))).length} open`}
        description="Requests from staff and signed-in visitors for a change to the site."
      />
      <section aria-labelledby="change-requests-heading" className="flex flex-col gap-sm">
        <h2
          id="change-requests-heading"
          ref={headingRef}
          tabIndex={-1}
          className="font-admin-ui text-admin-lg font-bold text-admin-ink"
        >
          Requests
        </h2>
        {listed !== null ? <ListFilters label="Show" filters={filterChoices} value={filter} items={listed} onChange={setFilter} /> : null}
        {listed !== null ? <p role="status" className="text-admin-sm tabular-nums text-admin-ink-secondary">{countLine(shown.length, listed.length)}</p> : null}
        {result ? <SaveStatus message={result} /> : null}
        {/* A failed row can be outside the chosen filter once its call
            settles; its failure then shows here, where it is seen. */}
        {rowError && !shown.some((row) => row.id === rowError.id) ? (
          <Notice tone="error" message={rowError.message} />
        ) : null}

        {listFailed ? (
          <Notice
            tone="caution"
            message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Trying again…` : "We lost the connection to the change requests; showing the last values we received and retrying."}
          />
        ) : null}

        {listed === null ? (
          // Held at the height of an empty list, filters and count included,
          // so an empty answer moves nothing below it.
          <AdminLoadingState
            label="Loading change requests…"
            hold={(
              <div className="flex flex-col gap-sm">
                <ListFilters label="Show" filters={filterChoices} value={filter} items={[]} onChange={() => {}} />
                <p className="text-admin-sm tabular-nums">{countLine(0, 0)}</p>
                {noRequests}
              </div>
            )}
          />
        ) : listed.length === 0 ? (
          noRequests
        ) : shown.length === 0 ? (
          <AdminEmptyState
            title={`No ${filterEntry.empty} requests`}
            description={`None of the ${listed.length} ${listed.length === 1 ? 'request is' : 'requests are'} ${filterEntry.empty}.`}
            action={
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={() => {
                  setFilter('all');
                  // This control goes with the empty state it sits in; the
                  // list heading stays, so the keyboard goes there.
                  headingRef.current?.focus();
                }}
              >
                Show all requests
              </button>
            }
          />
        ) : (
          <Panel flush>
            <ul>
              {shown.map((row) => {
                const status = statusOf(row);
                const next = NEXT_STEP[status];
                const received = toDate(row.createdAt);
                const busy = pending?.id === row.id ? pending : null;
                const locked = Boolean(pending);
                return (
                  <li key={row.id} id={`request-${row.id}`} tabIndex={-1} className="border-admin-rule-hairline border-b-admin-hairline last:border-b-0">
                    {/* The request beside its controls; on a phone the controls go under it. */}
                    <div className="grid gap-sm px-md py-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-sm gap-y-2xs">
                          <StatusBadge tone={STATUS_TONE[status]}>{STATUS_LABELS[status]}</StatusBadge>
                          {received ? (
                            <time dateTime={received.toISOString()} className="text-admin-sm tabular-nums text-admin-ink-secondary">
                              {formatPublishedAt(received.getTime(), eventConfig?.timezone)}
                            </time>
                          ) : null}
                          {row.email ? (
                            <a href={`mailto:${row.email}`} className={`${linkButtonClass} wrap-anywhere`}>
                              {row.email}
                            </a>
                          ) : null}
                        </div>
                        {row.page ? (
                          <p className={`mt-3xs ${rowMetaClass}`}>
                            <span className="font-admin-ui">Page: </span>
                            {row.page}
                          </p>
                        ) : null}
                        <p className="mt-3xs whitespace-pre-wrap break-words text-admin-base text-admin-ink">
                          {row.message}
                        </p>
                        <RequestScreenshots row={row} source="change_requests" call={call} />
                        <NoticeDelivery row={row} settings={settingsForRows} call={call} />
                        {status === 'done' || status === 'declined' ? (
                          // Keyed to the outcome, so a new outcome starts an empty form.
                          <OutcomeDetails key={`${row.id}-${status}`} row={{ ...row, status }} call={call} />
                        ) : null}
                      </div>
                      <div className="flex min-w-0 flex-col items-start gap-2xs sm:items-end">
                        {rowError?.id === row.id ? <Notice tone="error" message={rowError.message} /> : null}
                        <div className="flex flex-wrap items-center gap-xs sm:justify-end">
                          <button
                            type="button"
                            className={secondaryButtonClass}
                            onClick={(event) => changeStatus(row, next.status, 'next', event.currentTarget)}
                            aria-disabled={locked && busy?.control !== 'next' ? 'true' : undefined}
                            aria-busy={busy?.control === 'next' ? 'true' : undefined}
                          >
                            <BusyLabel busy={busy?.control === 'next'} pending="Saving the status…">{next.label}</BusyLabel>
                          </button>
                          {OPEN_STATUSES.includes(status) || busy?.control === 'decline' ? (
                            <button
                              type="button"
                              className={linkButtonClass}
                              onClick={(event) => changeStatus(row, 'declined', 'decline', event.currentTarget)}
                              aria-disabled={locked && busy?.control !== 'decline' ? 'true' : undefined}
                              aria-busy={busy?.control === 'decline' ? 'true' : undefined}
                            >
                              <BusyLabel busy={busy?.control === 'decline'} pending="Declining the request…">Decline</BusyLabel>
                            </button>
                          ) : null}
                          <DestructiveConfirm
                            trigger="Remove"
                            triggerIcon="delete"
                            title="Remove this request"
                            confirmLabel="Remove this request"
                            consequence="The request and its text are deleted. The admin log keeps who sent it and when."
                            permanence="This cannot be undone."
                            // While any action runs, an open confirm is disabled
                            // rather than live and silent (DestructiveConfirm
                            // disables its buttons while `busy`); only the row
                            // being removed reads "Removing the request…".
                            busyLabel={busy?.control === 'remove' ? 'Removing the request…' : undefined}
                            busy={locked}
                            disabled={locked && busy?.control !== 'remove'}
                            onConfirm={() => remove(row)}
                          />
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}
      </section>
      {enabled ? <RequestForm call={call} /> : null}
      {/* Settings come after the work: they arrive on their own listeners,
          and below the list their arrival moves nothing a person is using. */}
      <Panel title="Settings">
        <div className="flex flex-col gap-md">
          {settingsError ? (
            <Notice
              tone="caution"
              message="We could not read the requester email settings, so we do not know which emails are on. Retrying."
            />
          ) : null}
          {emailSettings && !settingsError ? (
            <div className="flex flex-col gap-2xs">
              <EmailSettingsSummary settings={emailSettings} />
              {isOperator ? <ChangeRequestEmailSettings settings={emailSettings} call={call} /> : null}
            </div>
          ) : null}
          <FeatureSwitch featureKeys={['changeRequests']} />
        </div>
      </Panel>
    </div>
  );
}
