// Updates list (issue #190): every post on the site's Updates page, its
// state, its date and its place in the feed, and the entry points to write,
// edit and publish one.
//
// The two-revision model (ADR 0001, decision 4) is said in the admin's three words
// (admin/recordState.js): Draft, Live, Live with unpublished changes. A
// live update with nothing waiting shows no word. Publishing is cmsPublish over the dirty drafts, the
// same action every other editor takes; an update's date is display
// scheduling and never holds a publish back.
//
// The list is the shared RecordList, in the public feed's order (pinned
// first, then newest first). An update opens in a side panel over it, so the
// list keeps its search, filter and place.
import {
  CATCH_UP_MESSAGE, nothingToPublishMessage, useListMayBeStale, useListenerFailureReport,
} from '../useListenerFailureReport.js';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { publishDateLabel, toPublishDate } from '../../lib/updateDates.js';
import { useAdminApi } from '../adminApi.js';
import { DeletedRecordResult } from '../deletionUndo.jsx';
import { contentError } from '../contentError.js';
import { summarizePublish } from '../publishResult.js';
import { hiddenFromSite } from '../siteVisibility.js';
import { useAdminUpdates } from '../useAdminUpdates.js';
import usePublishRun from '../usePublishRun.js';
import PublishRunProgress from '../components/PublishRunProgress.jsx';
import {
  NEW_UPDATE_PATH,
  UPDATES_ROOT,
  categoryOf,
  dirtyUpdateIds,
  placementOf,
} from '../updatesDoc.js';
import {
  Notice,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import FeatureSwitch from '../components/FeatureSwitch.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
  StatusBadge,
} from '../components/adminChrome.jsx';
import { ActionFeedback } from '../components/ActionFeedback.jsx';
import RecordList from '../components/RecordList.jsx';
import '../components/draftRows.css';
import AdminUpdateEditor from './AdminUpdateEditor.jsx';
import { reviewedAt } from '../publishStamps.js';
import BusyLabel from '../../components/BusyLabel.jsx';

const titleOf = (row) => row.current?.title || 'Untitled update';
/** Null when the update has no date; the list sorts those last. */
const dateOf = (row) => toPublishDate(row.current?.publishAt)?.getTime() ?? null;

export default function AdminUpdatesList({ creating = false }) {
  const updates = useAdminUpdates();
  const { rows, ready, error, lastServerRead, stale } = updates;
  // A failed refresh with the list on screen is reported, not shown, unless
  // the list may miss the organizer's own change (adminWriteClock).
  const listFailed = useListenerFailureReport('updates-listener', { error, hasRows: ready, lastServerRead, stale });
  const listStale = useListMayBeStale({ error, lastServerRead, stale });
  const { updateId: openId = null } = useParams();
  const navigate = useNavigate();
  const { eventConfig } = useEventConfig();
  const { publish, run } = usePublishRun(useAdminApi());
  const { showToast } = useToast();
  const [publishing, setPublishing] = useState(null);
  const [notice, setNotice] = useState(null);
  // A failed run's queue and the ids it asked for. A resume is reported
  // against those ids, never the drafts that are dirty now: a draft saved
  // after the failure was never part of the run.
  const [resume, setResume] = useState(null);
  const dirtyIds = dirtyUpdateIds(rows);
  const timeZone = eventConfig?.timezone;

  /** cmsPublish answers 200 even when it skipped what you asked for. */
  function reportPublish(response, requestedIds) {
    const verdict = summarizePublish(response, 'cmsUpdates', requestedIds, 'updates');
    const message = verdict.ok ? 'Published.' : verdict.message;
    setNotice({ tone: verdict.ok ? 'ok' : 'error', message });
    showToast(message, verdict.ok ? { announce: false } : { tone: 'error', announce: false });
  }

  function reportFailure(err, ids) {
    setNotice({ tone: 'error', message: contentError(err, { fallback: 'Publishing did not finish. Try again.' }).message });
    showToast(contentError(err, { fallback: 'Publishing did not finish. Try again.' }).message, { tone: 'error', announce: false });
    // A part-way failure names the queue row a retry must resume from, so
    // committed chunks are not published a second time.
    if (err?.queueId) setResume({ queueId: err.queueId, ids });
  }

  async function publishAll() {
    if (publishing) return;
    // Before both revisions arrive an empty list says nothing about drafts.
    if (!ready) {
      setNotice({ tone: 'error', message: 'The updates have not loaded yet, so nothing was published. Wait for the list, then try again.' });
      return;
    }
    const ids = dirtyIds;
    if (ids.length === 0) {
      setNotice({ tone: 'ok', message: nothingToPublishMessage(listStale) });
      return;
    }
    setPublishing('all');
    setNotice(null);
    setResume(null);
    try {
      reportPublish(await publish({ collection: 'cmsUpdates', docIds: ids, reviewedAt: reviewedAt('cmsUpdates', ids, rows) }), ids);
    } catch (err) {
      reportFailure(err, ids);
    } finally {
      setPublishing(null);
    }
  }

  async function resumePublish() {
    if (publishing) return;
    setPublishing('resume');
    try {
      const response = await publish({ queueId: resume.queueId });
      setResume(null);
      reportPublish(response, resume.ids);
    } catch (err) {
      reportFailure(err, resume.ids);
    } finally {
      setPublishing(null);
    }
  }

  const writeLink = (
    <Link to={NEW_UPDATE_PATH} state={{ keepScroll: true }} className={primaryButtonClass}>
      Write an update
    </Link>
  );

  const statusCell = (row) => (
    <span className="flex flex-wrap items-center gap-2xs">
      {row.state.id === 'live' ? <span className="sr-only">{row.state.label}</span> : <RecordState state={row.state} />}
      {hiddenFromSite(row) ? <StatusBadge tone="neutral">Hidden from site</StatusBadge> : null}
    </span>
  );
  const dateCell = (row) => {
    const label = publishDateLabel(row.current?.publishAt, timeZone);
    return label
      ? <time className="tabular-nums" dateTime={toPublishDate(row.current.publishAt).toISOString()}>{label}</time>
      : <span className="text-admin-ink-secondary">Undated</span>;
  };

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Updates"
        description="News and announcements for the Updates page."
        identifiers={`${rows.length} update${rows.length === 1 ? '' : 's'}`}
        actions={
          <>
            {resume ? (
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={resumePublish}
                aria-disabled={publishing !== null || undefined}
                aria-busy={publishing === 'resume' || undefined}
              >
                <BusyLabel busy={publishing === 'resume'} measured pending="Resuming the publish…">Resume publish</BusyLabel>
              </button>
            ) : null}
            {/* Always here, so the title row does not move when the drafts
                arrive. With nothing to publish, a press says so. */}
            <button
              type="button"
              className={`${secondaryButtonClass} tabular-nums`}
              onClick={publishAll}
              aria-disabled={publishing !== null || undefined}
              aria-busy={publishing === 'all' || undefined}
            >
              <BusyLabel busy={publishing === 'all'} measured pending="Publishing updates…">{`Publish all (${dirtyIds.length})`}</BusyLabel>
            </button>
            {writeLink}
          </>
        }
      />
      <PublishRunProgress run={run} />

      <DeletedRecordResult />
      <FeatureSwitch featureKeys={['updates']} />

      <ActionFeedback message={notice?.message} tone={notice?.tone} />

      {listFailed ? (
        <Notice
          tone="caution"
          message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Trying again…` : "The update list could not refresh. Check your connection."}
        />
      ) : null}

      {/* One listener can fail while the other has rows: those stay readable
          under the notice. Nothing publishes until both have arrived. */}
      {!ready && !(error && rows.length) ? (
        error ? null : <AdminLoadingState recover label="Loading updates…" rows={4} />
      ) : (
        <RecordList
          name="Updates"
          noun={{ one: 'update', other: 'updates' }}
          items={rows}
          getKey={(row) => row.id}
          itemName={titleOf}
          columns={[
            {
              id: 'title', header: 'Title', sort: (a, b) => titleOf(a).localeCompare(titleOf(b)),
              cell: (row) => <b className="text-admin-base wrap-anywhere">{titleOf(row)}</b>,
            },
            {
              id: 'date', header: 'Date', sort: (a, b) => dateOf(a) - dateOf(b), blank: (row) => dateOf(row) === null, sortWords: ['Oldest first', 'Newest first'],
              cell: dateCell,
            },
            {
              id: 'category', header: 'Category',
              cell: (row) => categoryOf(row.current) ?? <span className="text-admin-ink-secondary">None</span>,
            },
            { id: 'placement', header: 'Placement', cell: (row) => placementOf(row.current) },
            { id: 'status', header: 'Status', cell: statusCell },
          ]}
          search={{ placeholder: 'Search by title or category', text: (row) => [titleOf(row), categoryOf(row.current)].filter(Boolean).join(' ') }}
          filters={[
            { id: 'unpublished', label: 'Unpublished changes', match: (row) => row.state.id !== 'live' },
            { id: 'top', label: 'Pinned or featured', match: (row) => row.current?.pinned === true || row.current?.featured === true },
            { id: 'hidden', label: 'Hidden', match: hiddenFromSite },
          ]}
          onOpen={(row) => navigate(`${UPDATES_ROOT}/${encodeURIComponent(row.id)}`, { state: { keepScroll: true } })}
          openKey={openId}
          card={(row) => (
            <span className="flex min-w-0 flex-col gap-3xs">
              <b className="wrap-anywhere">{titleOf(row)}</b>
              <span className="text-admin-sm text-admin-ink-secondary">
                {dateCell(row)}{categoryOf(row.current) ? ` · ${categoryOf(row.current)}` : ''} · {placementOf(row.current)}
              </span>
              {statusCell(row)}
            </span>
          )}
          empty={(
            <AdminEmptyState
              title="No updates yet"
              description="Write your first update."
              action={writeLink}
            />
          )}
        />
      )}
      {/* Not keyed by the record: a create moves to the update's own address,
          and the form must live through it. */}
      {creating || openId ? (
        <AdminUpdateEditor mode={creating ? 'create' : 'edit'} updateId={openId} updates={updates} />
      ) : null}
    </div>
  );
}
