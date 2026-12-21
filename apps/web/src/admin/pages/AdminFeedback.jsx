import { plannerMessage } from '../plannerErrors.js';
import PlannerFeatureControls from '../components/PlannerFeatureControls.jsx';
// Feedback review tab (issue #28) — every
// submission from the public feedback modal, newest first, with a
// mark-reviewed/archived action. Reads `feedback` directly (firestore.rules:
// isAdmin() read) the same way AdminPagesList reads cmsPages; only the
// status write goes through the admin endpoint (updateFeedbackStatus),
// because firestore.rules deny every client write to the collection.
//
// On the December 2026 page anatomy: the header's status line counts the
// open messages, Share feedback sits with the title, filter tabs with counts
// and a result sentence sit above the galley (hairline rows, no zebra, no
// row cards), dates are on the event's clock, busy controls stay focusable
// (aria-disabled, the write guard refuses), and the
// status word is set in a badge whose tinted ground and ink agree with it,
// because a state is always a word first and colour is never the only
// signal (§8.1). An archived row is dead matter: it takes the dead tone and
// keeps its word.
import { useEffect, useMemo, useRef, useState } from 'react';
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import { isServerDelivery, readStamp } from '../adminWriteClock.js';
import { useSearchParams } from 'react-router';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminCollection } from '../adminSource.js';
import { formatPublishedAt, toDate } from '../versionHistory.js';
import BusyLabel from '../../components/BusyLabel.jsx';
import ListFilters from '../components/ListFilters.jsx';
import FeedbackModal from '../../components/FeedbackModal.jsx';
import RequestScreenshots from '../components/RequestScreenshots.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useRequestAnchor } from '../useRequestAnchor.js';
import {
  Notice,
  Panel,
  linkButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  StatusBadge,
} from '../components/adminChrome.jsx';

const STATUS_OPTIONS = [
  { value: 'new', label: 'New' },
  { value: 'reviewed', label: 'Reviewed' },
  { value: 'archived', label: 'Archived' },
];

// The tabs after "All" (ListFilters draws "All" first). Open is every
// message not archived, and the page opens on it.
const STATUS_FILTERS = [
  { id: 'open', label: 'Open', match: (row) => row.status !== 'archived' },
  ...STATUS_OPTIONS.map((option) => ({ id: option.value, label: option.label, match: (row) => (row.status ?? 'new') === option.value })),
];

const CATEGORY_WORDS = Object.freeze({ bug: 'Bug report', feature: 'Suggestion', general: 'Feedback', feedback: 'Feedback' });

/** A mailto recipient keeps its one @. Each side is encoded so a ? or & cannot add a header. */
function feedbackMailtoHref(email) {
  const value = String(email);
  const at = value.indexOf('@');
  if (at <= 0 || at === value.length - 1) return `mailto:${encodeURIComponent(value)}`;
  return `mailto:${encodeURIComponent(value.slice(0, at))}@${encodeURIComponent(value.slice(at + 1))}`;
}

// The tone under each status word. The word (rendered verbatim below) is
// always the first signal; this is the second one, never the only one.
// `archived` takes the dead tone because an archived submission is dead
// matter — it keeps its word rather than being hidden (admin story part 2).
const STATUS_TONE = Object.freeze({
  new: 'caution',
  reviewed: 'ok',
  archived: 'dead',
});

// One word per status, spelled the same way everywhere it appears (§8.5) —
// the row badge below used to render the raw lowercase status value, which
// read as a different word from this same list's Title Case options.
const STATUS_LABELS = Object.freeze(
  Object.fromEntries(STATUS_OPTIONS.map((option) => [option.value, option.label])),
);

export default function AdminFeedback() {
  const call = useAdminApi();
  const { showToast } = useToast();
  const { features, eventConfig } = useEventConfig();
  const [searchParams] = useSearchParams();
  const requestId = searchParams.get('request');

  const [rows, setRows] = useState(null);
  const [sharing, setSharing] = useState(false);
  const [listError, setListError] = useState(null);
  const [lastServerRead, setLastServerRead] = useState(undefined);
  const listFailed = useListenerFailureReport('feedback-listener', { error: listError, hasRows: rows !== null, lastServerRead });
  const [filter, setFilter] = useState(() => requestId ? 'all' : 'open');
  // Counts filter choices, read by a write that settles later: a person who
  // chose a filter meanwhile (even back to the same one) keeps the focus
  // where they put it.
  const filterChoices = useRef(0);
  const chooseFilter = (next) => {
    filterChoices.current += 1;
    focusAfterRef.current = null;
    setFilter(next);
  };
  useRequestAnchor(requestId, rows);
  const [updating, setUpdating] = useState(null);
  const writeRef = useRef(false);
  const rowRefs = useRef(new Map());
  const filterRef = useRef(null);
  const focusAfterRef = useRef(null);
  const [statusResult, setStatusResult] = useState(null);
  // A failed status change used to be a toast and nothing else. A toast
  // leaves, and when it does there is no record that the write failed —
  // the row simply still says what it said before, which reads as "nothing
  // happened" rather than "this did not save" (admin story part 5: a
  // result is stated in place, beside the control that caused it, and it
  // stays). The toast still fires; it is no longer the only record.
  const [statusError, setStatusError] = useState(null);

  useEffect(() => {
    return subscribeAdminCollection(
      'feedback',
      (docs, metadata) => { setRows(docs); setListError(null); if (isServerDelivery(metadata)) setLastServerRead(readStamp()); },
      setListError,
    );
  }, []);

  const ordered = useMemo(() => {
    if (!rows) return [];
    const match = STATUS_FILTERS.find((item) => item.id === filter)?.match ?? (() => true);
    const filtered = rows.filter(match);
    return filtered.sort((a, b) => (toDate(b.createdAt)?.getTime() ?? 0) - (toDate(a.createdAt)?.getTime() ?? 0));
  }, [rows, filter]);

  // A successful status change can remove the active control or its whole
  // row. Wait for the listener and the write to settle before handing focus
  // to the nearest surviving row, or the chosen filter tab when the list is
  // empty.
  useEffect(() => {
    const request = focusAfterRef.current;
    if (!request || updating || !statusResult) return;
    const source = rows?.find((row) => row.id === request.id);
    if (source && source.status !== request.status) return;
    const target = [request.id, ...request.neighbours]
      .map((id) => rowRefs.current.get(id)?.querySelector('button'))
      .find(Boolean);
    focusAfterRef.current = null;
    (target ?? filterRef.current?.querySelector('[aria-pressed="true"]'))?.focus();
  }, [ordered, rows, updating, statusResult]);

  const resultAnchorId = statusResult
    ? [statusResult.id, ...statusResult.neighbours, ordered[0]?.id]
      .find((id) => ordered.some((row) => row.id === id))
    : null;

  async function setStatus(id, status) {
    if (writeRef.current) return;
    writeRef.current = true;
    const index = ordered.findIndex((row) => row.id === id);
    const neighbours = [...ordered.slice(index + 1), ...ordered.slice(0, index).reverse()]
      .map((row) => row.id);
    const startChoices = filterChoices.current;
    setUpdating({ id, status });
    setStatusError(null);
    setStatusResult(null);
    focusAfterRef.current = null;
    try {
      await call('updateFeedbackStatus', { id, status });
      const message = status === 'archived'
        ? 'Feedback archived.'
        : status === 'reviewed' ? 'Feedback marked reviewed.' : 'Feedback restored.';
      if (filterChoices.current === startChoices) focusAfterRef.current = { id, status, neighbours };
      setStatusResult({ id, neighbours, message });
      showToast(message, { announce: false });
    } catch (err) {
      setStatusError({ id, message: plannerMessage(err.message) });
      showToast(plannerMessage(err.message), { tone: 'error', announce: false });
    } finally {
      writeRef.current = false;
      setUpdating(null);
    }
  }

  const openCount = rows ? rows.filter((row) => row.status !== 'archived').length : 0;
  const filterWord = filter === 'all' ? '' : ` ${(STATUS_FILTERS.find((item) => item.id === filter)?.label ?? '').toLowerCase()}`;
  const busy = (id, status) => updating?.id === id && updating.status === status;
  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Feedback"
        identifiers={rows === null ? 'Loading feedback…' : `${openCount} open ${openCount === 1 ? 'message' : 'messages'}`}
        description="Bug reports and feedback submitted through the public site."
        actions={features.feedbackInbox ? (
          <button type="button" className={secondaryButtonClass} onClick={() => setSharing(true)}>Share feedback</button>
        ) : null}
      />
      <PlannerFeatureControls choices={[{ key: 'feedbackInbox', label: 'Collect feedback' }]} />
      {sharing && features.feedbackInbox ? <FeedbackModal onClose={() => setSharing(false)} /> : null}

      {listFailed ? (
        <Notice
          tone="caution"
          message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Reconnecting to the list…` : "The feedback list did not refresh. Reconnecting…"}
        />
      ) : null}
      {rows === null ? (
        <AdminLoadingState label="Loading feedback…" rows={3} />
      ) : (
        <div className="flex flex-col gap-sm">
          <div ref={filterRef} className="flex flex-col gap-xs">
            <ListFilters
              label="Show"
              filters={STATUS_FILTERS}
              value={filter}
              items={rows}
              onChange={chooseFilter}
            />
            <p role="status" className="text-admin-sm tabular-nums text-admin-ink-secondary">
              {`${ordered.length} of ${rows.length} ${rows.length === 1 ? 'message' : 'messages'}${filterWord ? ` shown:${filterWord}` : ''}`}
            </p>
          </div>
          {statusResult && !resultAnchorId ? (
            <Notice tone="ok" message={statusResult.message} />
          ) : null}
          {/* The tabs stay live during a write, so a failed row can be outside
              the chosen filter; its failure then shows here, where it is seen. */}
          {statusError && !ordered.some((row) => row.id === statusError.id) ? (
            <Notice tone="error" message={`A status change did not save. ${statusError.message}`} />
          ) : null}
          {ordered.length === 0 ? (
            <AdminEmptyState title="No feedback here" description="Show all feedback to check other messages." action={<button type="button" className={secondaryButtonClass} onClick={() => chooseFilter('all')}>Show all feedback</button>} />
          ) : (
            <Panel flush>
              <ul aria-label="Feedback messages">
                {ordered.map((row) => (
                  <li
                    key={row.id}
                    id={`request-${row.id}`}
                    tabIndex={-1}
                    ref={(node) => {
                      if (node) rowRefs.current.set(row.id, node);
                      else rowRefs.current.delete(row.id);
                    }}
                    className="border-admin-rule-hairline border-b-admin-hairline last:border-b-0"
                  >
                    {/* A message of any length beside a fixed column of
                        controls; on a phone the controls go under it. */}
                    <div className="grid gap-sm px-md py-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-sm gap-y-2xs text-admin-sm text-admin-ink-secondary">
                          <StatusBadge tone={STATUS_TONE[row.status] ?? STATUS_TONE.new}>
                            {STATUS_LABELS[row.status] ?? STATUS_LABELS.new}
                          </StatusBadge>
                          <span className="font-semibold text-admin-ink">{CATEGORY_WORDS[row.category] ?? 'Feedback'}</span>
                          <span className="tabular-nums">{formatPublishedAt(toDate(row.createdAt)?.getTime(), eventConfig?.timezone) ?? ''}</span>
                        </div>
                        <p className="mt-2xs whitespace-pre-wrap text-admin-base text-admin-ink wrap-anywhere">
                          {row.message}
                        </p>
                        <RequestScreenshots row={row} source="feedback" call={call} />
                        {row.email ? (
                          <a href={feedbackMailtoHref(row.email)} className={`mt-3xs ${linkButtonClass}`}>
                            {row.email}
                          </a>
                        ) : null}
                      </div>
                      <div className="flex min-w-0 flex-col items-start gap-2xs sm:items-end">
                        {statusResult && resultAnchorId === row.id ? (
                          <Notice tone="ok" message={statusResult.message} />
                        ) : null}
                        {/* The failure stays beside the buttons that caused it,
                            on the row it belongs to, until the next attempt. */}
                        {statusError?.id === row.id ? (
                          <Notice tone="error" message={`This did not save. ${statusError.message}`} />
                        ) : null}
                        <div className="flex flex-wrap gap-xs">
                          {/* Only a `new` row offers "Mark reviewed" — showing it on
                              an archived row would silently unarchive on click. */}
                          {row.status === 'new' || !row.status ? (
                            <button
                              type="button"
                              className={secondaryButtonClass}
                              onClick={() => setStatus(row.id, 'reviewed')}
                              aria-disabled={updating ? 'true' : undefined}
                              aria-busy={busy(row.id, 'reviewed') || undefined}
                            >
                              <BusyLabel busy={busy(row.id, 'reviewed')} pending="Marking reviewed…">Mark reviewed</BusyLabel>
                            </button>
                          ) : null}
                          {row.status !== 'archived' ? (
                            <button
                              type="button"
                              className={secondaryButtonClass}
                              onClick={() => setStatus(row.id, 'archived')}
                              aria-disabled={updating ? 'true' : undefined}
                              aria-busy={busy(row.id, 'archived') || undefined}
                            >
                              <BusyLabel busy={busy(row.id, 'archived')} pending="Archiving feedback…">Archive</BusyLabel>
                            </button>
                          ) : (
                            <button
                              type="button"
                              className={secondaryButtonClass}
                              onClick={() => setStatus(row.id, 'new')}
                              aria-disabled={updating ? 'true' : undefined}
                              aria-busy={busy(row.id, 'new') || undefined}
                            >
                              <BusyLabel busy={busy(row.id, 'new')} pending="Restoring feedback…">Restore</BusyLabel>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}
