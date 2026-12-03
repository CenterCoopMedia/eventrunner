// Updates list (issue #190): every post on the site's Updates page, its
// state, its date and its place in the feed, and the entry points to write,
// edit and publish one.
//
// The two-revision model (ADR 0001, decision 4) is said in the admin's three words
// (admin/recordState.js): Draft, Live, Live with unpublished changes. A
// row that is not Live sits on the proof ground, and the word is always
// beside it (moment 1). Publishing is cmsPublish over the dirty drafts, the
// same action every other editor takes; an update's date is display
// scheduling and never holds a publish back.
//
// A RULED TABLE, DRAWN HERE. The rows are in the public feed's order
// (pinned first, then newest first), and each row that is not Live takes
// the proof tint, which the shared admin table does not carry. The head is the galley head
// the ticketing tables draw, sticky at the top of the table's own box, and
// the box is a focusable region so a keyboard can scroll it both ways.
import { useState } from 'react';
import { useListenerFailureReport } from '../useListenerFailureReport.js';
import { Link } from 'react-router';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { publishDateLabel, toPublishDate } from '../../lib/updateDates.js';
import { useAdminApi } from '../adminApi.js';
import { DeletedRecordResult } from '../deletionUndo.jsx';
import { contentError } from '../contentError.js';
import { summarizePublish } from '../publishResult.js';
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
  rowTitleLinkClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import FeatureSwitch from '../components/FeatureSwitch.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
  StatusBadge,
  proofRowClass,
} from '../components/adminChrome.jsx';
import AdminTableScroll from '../components/AdminTableScroll.jsx';

// The galley head (AdminTicketing.jsx GalleyHead), copied rather than
// imported: that component is local to the ticketing page.
const HEAD_CLASS =
  'sticky top-0 z-10 border-b-admin-strong border-admin-rule-strong bg-admin-ground-soft px-sm py-xs ' +
  'text-start text-admin-xs font-semibold text-admin-ink-secondary';
const CELL_CLASS = 'px-sm py-xs align-top';

export default function AdminUpdatesList() {
  const { rows, ready, loading, error } = useAdminUpdates();
  const listFailed = useListenerFailureReport('updates-listener', { error, hasRows: ready || rows.length > 0 });
  const { eventConfig } = useEventConfig();
  const { publish, run } = usePublishRun(useAdminApi());
  const { showToast } = useToast();
  const [publishing, setPublishing] = useState(null);
  const [notice, setNotice] = useState(null);
  // A failed run's queue and the ids it asked for. A resume is reported
  // against those ids, never the drafts that are dirty now: a draft saved
  // after the failure was never part of the run.
  const [resume, setResume] = useState(null);
  // Rows that published in this session: their proof tint resolves to the
  // base ground rather than vanishing (moment 1).
  const [resolvedIds, setResolvedIds] = useState(() => new Set());

  const dirtyIds = dirtyUpdateIds(rows);
  const timeZone = eventConfig?.timezone;

  /** cmsPublish answers 200 even when it skipped what you asked for. */
  function reportPublish(response, requestedIds) {
    const verdict = summarizePublish(response, 'cmsUpdates', requestedIds, 'updates');
    const message = verdict.ok ? 'Published.' : verdict.message;
    setNotice({ tone: verdict.ok ? 'ok' : 'error', message });
    if (verdict.ok) setResolvedIds((current) => new Set([...current, ...requestedIds]));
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
    setPublishing('all');
    setNotice(null);
    setResume(null);
    const ids = dirtyIds;
    try {
      reportPublish(await publish({ collection: 'cmsUpdates', docIds: ids }), ids);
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
    <Link to={NEW_UPDATE_PATH} className={primaryButtonClass}>
      Write an update
    </Link>
  );

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader help="News and announcements for the Updates page."
        title="Updates"
        description="News and announcements for the Updates page."
        identifiers={loading ? null : `${rows.length} update${rows.length === 1 ? '' : 's'}`}
        actions={
          <>
            {resume ? (
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={resumePublish}
                disabled={publishing !== null}
                aria-busy={publishing === 'resume' || undefined}
              >
                {publishing === 'resume' ? 'Resuming…' : 'Resume publish'}
              </button>
            ) : null}
            {dirtyIds.length > 0 ? (
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={publishAll}
                disabled={publishing !== null}
                aria-busy={publishing === 'all' || undefined}
              >
                {publishing === 'all' ? 'Publishing…' : `Publish all (${dirtyIds.length})`}
              </button>
            ) : null}
            {writeLink}
          </>
        }
      />
      <PublishRunProgress run={run} />

      <DeletedRecordResult />
      <FeatureSwitch featureKeys={['updates']} />

      {notice ? <Notice tone={notice.tone} message={notice.message} /> : null}

      {listFailed ? (
        <Notice
          tone="caution"
          message="The update list could not refresh. Check your connection."
        />
      ) : null}

      {loading ? (
        <AdminLoadingState label="Loading updates…" />
      ) : rows.length === 0 ? (
        <AdminEmptyState
          title="No updates yet"
          description="Write your first update."
          action={writeLink}
        />
      ) : (
        <AdminTableScroll
          role="region"
          aria-label="Updates"
          tabIndex={0}
          className="max-h-[36rem] overflow-auto rounded-admin border-admin-hairline border-admin-rule-hairline bg-admin-ground-raised"
        >
          <table className="w-full min-w-[42rem] border-collapse text-admin-sm">
            <caption className="sr-only">Updates, pinned first, then newest first</caption>
            <thead>
              <tr>
                <th scope="col" className={HEAD_CLASS}>Update</th>
                <th scope="col" className={HEAD_CLASS}>State</th>
                <th scope="col" className={HEAD_CLASS}>Date</th>
                <th scope="col" className={HEAD_CLASS}>Category</th>
                <th scope="col" className={HEAD_CLASS}>Placement</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const update = row.current ?? {};
                const dateLabel = publishDateLabel(update.publishAt, timeZone);
                // The proof tint is drawn on each cell, not on the row: its
                // ground is a pseudo-element, and one on a <tr> takes a cell
                // of its own and pushes the row one column over. Every cell
                // holds one element, which the tint rule lifts above it.
                const cell = `${CELL_CLASS} ${proofRowClass(row.state.id, resolvedIds.has(row.id))}`;
                return (
                  <tr
                    key={row.id}
                    data-record-row={row.state.id}
                    className="border-b-admin-hairline border-admin-rule-hairline last:border-b-0"
                  >
                    <td className={cell}>
                      <div>
                        <Link to={`${UPDATES_ROOT}/${encodeURIComponent(row.id)}`} className={rowTitleLinkClass}>
                          {update.title || 'Untitled update'}
                        </Link>
                      </div>
                    </td>
                    <td className={cell}>
                      <div className="flex flex-wrap items-center gap-2xs">
                        <RecordState state={row.state} />
                        {update.visible === false ? <StatusBadge tone="neutral">Hidden</StatusBadge> : null}
                      </div>
                    </td>
                    <td className={`${cell} whitespace-nowrap font-admin-data tabular-nums text-admin-ink-data`}>
                      {dateLabel ? (
                        <time className="block" dateTime={toPublishDate(update.publishAt).toISOString()}>{dateLabel}</time>
                      ) : (
                        <span className="block">Undated</span>
                      )}
                    </td>
                    <td className={`${cell} text-admin-ink-secondary`}>
                      <span className="block">{categoryOf(update) ?? 'None'}</span>
                    </td>
                    <td className={`${cell} text-admin-ink-secondary`}>
                      <span className="block">{placementOf(update)}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </AdminTableScroll>
      )}
    </div>
  );
}
