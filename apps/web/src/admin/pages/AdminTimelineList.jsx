// The timeline list (issue #194): every past edition, live and draft, in the
// order it appears in a Timeline block or the history on Home.
//
// The list is the shared RecordList, and an entry opens in a side panel over
// it, so the list keeps its search, filter and place. A live entry with
// nothing waiting shows no status; every other state is a word.
import {
  CATCH_UP_MESSAGE, nothingToPublishMessage, useListMayBeStale, useListenerFailureReport,
} from '../useListenerFailureReport.js';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useContent } from '../../contexts/ContentContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { DeletedRecordResult } from '../deletionUndo.jsx';
import { contentError } from '../contentError.js';
import { summarizePublish } from '../publishResult.js';
import { hiddenFromSite } from '../siteVisibility.js';
import { useAdminTimeline } from '../useAdminTimeline.js';
import usePublishRun from '../usePublishRun.js';
import PublishRunProgress from '../components/PublishRunProgress.jsx';
import {
  Notice,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
  StatusBadge,
} from '../components/adminChrome.jsx';
import { ActionFeedback } from '../components/ActionFeedback.jsx';
import RecordList from '../components/RecordList.jsx';
import '../components/draftRows.css';
import AdminTimelineEditor from './AdminTimelineEditor.jsx';
import { reviewedAt } from '../publishStamps.js';
import BusyLabel from '../../components/BusyLabel.jsx';

const COLLECTION = 'cmsTimeline';

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

const titleOf = (row) => text(row.current?.title) ?? 'Untitled entry';
const yearOf = (row) => (Number.isInteger(row.current?.year) ? row.current.year : null);

export default function AdminTimelineList({ creating = false }) {
  const timeline = useAdminTimeline();
  const { rows, ready, error, lastServerRead, stale } = timeline;
  // A failed refresh with the list on screen is reported, not shown, unless
  // the list may miss the organizer's own change (adminWriteClock).
  const listFailed = useListenerFailureReport('timeline-listener', { error, hasRows: ready, lastServerRead, stale });
  const listStale = useListMayBeStale({ error, lastServerRead, stale });
  const { entryId: openId = null } = useParams();
  const navigate = useNavigate();
  const { pages, getPublicPage, pageHasTimelineBlock, publicPagesConfirmed, contentSource } = useContent();
  const { features } = useEventConfig();
  const { publish, run } = usePublishRun(useAdminApi());
  const { showToast } = useToast();
  const [publishing, setPublishing] = useState(null);
  const [notice, setNotice] = useState(null);
  // A failed run's queue and the ids it asked for. A resume is reported
  // against those ids, not the drafts that are dirty when it is pressed.
  const [resume, setResume] = useState(null);
  const pendingIds = rows.filter((row) => row.state.id !== 'live').map((row) => row.id);
  const showPlacementNotice = rows.length > 0 && publicPagesConfirmed && contentSource === 'live'
    && !pages.some((page) => getPublicPage(page.id, features) && (pageHasTimelineBlock(page)
      || (page.id === 'home' && page.sections?.some((section) => section?.id === 'history'))));

  function reportPublish(response, ids) {
    const verdict = summarizePublish(response, COLLECTION, ids, 'timeline entries');
    const message = verdict.ok ? 'Published.' : verdict.message;
    setNotice({ tone: verdict.ok ? 'ok' : 'error', message });
    showToast(message, verdict.ok ? { announce: false } : { tone: 'error', announce: false });
  }

  function reportFailure(err, ids) {
    setNotice({ tone: 'error', message: contentError(err, { fallback: 'Publishing did not finish. Try again.' }).message });
    showToast(contentError(err, { fallback: 'Publishing did not finish. Try again.' }).message, { tone: 'error', announce: false });
    if (err?.queueId) setResume({ queueId: err.queueId, ids });
  }

  async function publishAll() {
    if (publishing) return;
    // Before both revisions arrive an empty list says nothing about drafts.
    if (!ready) {
      setNotice({ tone: 'error', message: 'The timeline entries have not loaded yet, so nothing was published. Wait for the list, then try again.' });
      return;
    }
    const ids = pendingIds;
    if (ids.length === 0) {
      setNotice({ tone: 'ok', message: nothingToPublishMessage(listStale) });
      return;
    }
    setPublishing('all');
    setNotice(null);
    setResume(null);
    try {
      reportPublish(await publish({ collection: COLLECTION, docIds: ids, reviewedAt: reviewedAt(COLLECTION, ids, rows) }), ids);
    } catch (err) {
      reportFailure(err, ids);
    } finally {
      setPublishing(null);
    }
  }

  async function resumePublish() {
    if (!resume || publishing) return;
    const { queueId, ids } = resume;
    setPublishing('resume');
    try {
      const response = await publish({ queueId });
      setResume(null);
      reportPublish(response, ids);
    } catch (err) {
      reportFailure(err, ids);
    } finally {
      setPublishing(null);
    }
  }

  const addLink = (
    <Link to="/admin/timeline/new/entry" state={{ keepScroll: true }} className={primaryButtonClass}>
      Add an entry
    </Link>
  );

  const statusCell = (row) => (
    <span className="flex flex-wrap items-center gap-2xs">
      {row.state.id === 'live' ? <span className="sr-only">{row.state.label}</span> : <RecordState state={row.state} />}
      {hiddenFromSite(row) ? <StatusBadge tone="neutral">Hidden from site</StatusBadge> : null}
    </span>
  );

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Timeline"
        identifiers={`${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}`}
        description="Published entries appear in Timeline blocks and in the History section on Home when that section is present. Add a Timeline block in a page’s content editor to show these entries."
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
              <BusyLabel busy={publishing === 'all'} measured pending="Publishing the timeline…">{`Publish all (${pendingIds.length})`}</BusyLabel>
            </button>
            {addLink}
          </>
        }
      />
      <PublishRunProgress run={run} />

      <DeletedRecordResult />
      <ActionFeedback message={notice?.message} tone={notice?.tone} />

      {showPlacementNotice ? (
        <Notice tone="caution" message={(
          <>Published entries have no place to appear yet. Add a Timeline block to a page section in <Link to="/admin/pages" className="underline">Pages</Link>.</>
        )} />
      ) : null}

      {listFailed ? (
        <Notice
          tone="caution"
          message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Trying again…` : "The timeline could not refresh. Check your connection."}
        />
      ) : null}

      {/* One listener can fail while the other has rows: those stay readable
          under the notice. Nothing publishes until both have arrived. */}
      {!ready && !(error && rows.length) ? (
        error ? null : <AdminLoadingState recover label="Loading timeline…" rows={4} />
      ) : (
        <RecordList
          name="Timeline entries"
          noun={{ one: 'entry', other: 'entries' }}
          items={rows}
          getKey={(row) => row.id}
          itemName={titleOf}
          columns={[
            {
              id: 'title', header: 'Title', sort: (a, b) => titleOf(a).localeCompare(titleOf(b)),
              cell: (row) => <b className="text-admin-base wrap-anywhere">{titleOf(row)}</b>,
            },
            {
              id: 'year', header: 'Year', sort: (a, b) => yearOf(a) - yearOf(b), blank: (row) => yearOf(row) === null, sortWords: ['Oldest first', 'Newest first'],
              cell: (row) => <span className="tabular-nums">{yearOf(row) ?? 'No year'}</span>,
            },
            { id: 'status', header: 'Status', cell: statusCell },
          ]}
          search={{ placeholder: 'Search by title or year', text: (row) => `${titleOf(row)} ${yearOf(row) ?? ''}` }}
          filters={[
            { id: 'unpublished', label: 'Unpublished changes', match: (row) => row.state.id !== 'live' },
            { id: 'hidden', label: 'Hidden', match: hiddenFromSite },
          ]}
          onOpen={(row) => navigate(`/admin/timeline/${encodeURIComponent(row.id)}`, { state: { keepScroll: true } })}
          openKey={openId}
          card={(row) => (
            <span className="flex min-w-0 flex-col gap-3xs">
              <b className="wrap-anywhere">{titleOf(row)}</b>
              <span className="text-admin-sm tabular-nums text-admin-ink-secondary">{yearOf(row) ?? 'No year'}</span>
              {statusCell(row)}
            </span>
          )}
          empty={(
            <AdminEmptyState
              title="No timeline entries yet"
              description="An entry describes one past edition. To display published entries on a page, add a Timeline block in its content editor."
              action={addLink}
            />
          )}
        />
      )}
      {/* Not keyed by the record: a create moves to the entry's own address,
          and the form must live through it. */}
      {creating || openId ? (
        <AdminTimelineEditor mode={creating ? 'create' : 'edit'} entryId={openId} timeline={timeline} />
      ) : null}
    </div>
  );
}
