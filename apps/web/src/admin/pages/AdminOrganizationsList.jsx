// The organizations list (issue #192): every organization the sponsors page
// can draw, live and draft, in their own order. The page groups that order by
// tier, from the published, visible ones only.
//
// The list is the shared RecordList, and an organization opens in a side
// panel over it, so the list keeps its search, filter and place. Changing
// the order has its own panel (OrganizationOrderPanel).
//
// A state shows only for the exception: a live record with nothing waiting
// shows no word. Every state is a word, never a tint alone.
import {
  CATCH_UP_MESSAGE, nothingToPublishMessage, useListMayBeStale, useListenerFailureReport,
} from '../useListenerFailureReport.js';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { DeletedRecordResult } from '../deletionUndo.jsx';
import { plannerMessage } from '../plannerErrors.js';
import { summarizePublish } from '../publishResult.js';
import { hiddenFromSite } from '../siteVisibility.js';
import { useAdminOrganizations } from '../useAdminOrganizations.js';
import usePublishRun from '../usePublishRun.js';
import { useOrganizationRepresentatives } from '../useOrganizationRepresentatives.js';
import AdminPendingSave from '../components/AdminPendingSave.jsx';
import { ActionFeedback } from '../components/ActionFeedback.jsx';
import OrganizationOrderPanel from '../components/OrganizationOrderPanel.jsx';
import PlannerFeatureControls from '../components/PlannerFeatureControls.jsx';
import PublishRunProgress from '../components/PublishRunProgress.jsx';
import RecordList from '../components/RecordList.jsx';
import { Notice, primaryButtonClass, secondaryButtonClass } from '../components/formControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
  StatusBadge,
} from '../components/adminChrome.jsx';
import '../components/draftRows.css';
import AdminOrganizationEditor from './AdminOrganizationEditor.jsx';
import { reviewedAt } from '../publishStamps.js';
import BusyLabel from '../../components/BusyLabel.jsx';

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const nameOf = (row) => text(row.current?.name) ?? 'Unnamed organization';
const tierOf = (row) => text(row.current?.tier);

/** What the public profile still lacks, in the organizer's words. */
function stillNeeded({ current }) {
  return [['logoPath', 'logo'], ['description', 'description'], ['url', 'website']]
    .filter(([field]) => !text(current?.[field]))
    .map(([, word]) => word);
}

export default function AdminOrganizationsList({ creating = false }) {
  const organizations = useAdminOrganizations();
  const { rows, ready, error, lastServerRead, stale } = organizations;
  // A failed refresh with the list on screen is reported, not shown, unless
  // the list may miss the organizer's own change (adminWriteClock).
  const listFailed = useListenerFailureReport('organizations-listener', { error, hasRows: ready, lastServerRead, stale });
  const listStale = useListMayBeStale({ error, lastServerRead, stale });
  const { organizationId: openId = null } = useParams();
  const navigate = useNavigate();
  // A representative's edit waiting for review (issue #334) is named on its row.
  const representatives = useOrganizationRepresentatives();
  const { hasRequest } = representatives;
  const call = useAdminApi();
  const { publish, run } = usePublishRun(call);
  const { showToast } = useToast();
  const [publishing, setPublishing] = useState(null);
  const [ordering, setOrdering] = useState(false);
  const recordOpen = creating || openId !== null;
  // Back or a link can open a record while the order panel is up. This list
  // stays mounted then, so it closes the order panel itself.
  useEffect(() => { if (recordOpen) setOrdering(false); }, [recordOpen]);
  const [result, setResult] = useState(null);
  // A failed run's queue and the ids it asked for. A resume is reported
  // against those ids, never the drafts that are dirty now: a draft saved
  // after the failure was never part of the run.
  const [resume, setResume] = useState(null);
  // A saved draft is dirty until it is published, new or not: the same
  // count the overview's readiness table and the pending changes page read.
  const dirtyIds = rows.filter((row) => row.draft?.status === 'dirty').map((row) => row.id);
  const items = rows.map((row, index) => ({ ...row, position: index + 1 }));

  function reportPublish(response, ids) {
    const verdict = summarizePublish(response, 'cmsOrganizations', ids, 'organizations');
    setResult({ tone: verdict.ok ? 'ok' : 'error', message: verdict.message });
    // The line in place is the record and the announcement; the toast repeats
    // it silently, so one result is announced once.
    showToast(verdict.message, verdict.ok ? { announce: false } : { tone: 'error', announce: false });
  }

  function reportFailure(err, ids) {
    setResult({ tone: 'error', message: plannerMessage(err.message) });
    showToast(plannerMessage(err.message), { tone: 'error', announce: false });
    if (err?.queueId) setResume({ queueId: err.queueId, ids });
  }

  async function publishAll() {
    if (publishing) return;
    // Before both revisions arrive an empty list says nothing about drafts.
    if (!ready) {
      setResult({ tone: 'error', message: 'The organizations have not loaded yet, so nothing was published. Wait for the list, then try again.' });
      return;
    }
    const ids = dirtyIds;
    if (ids.length === 0) {
      setResult({ tone: 'ok', message: nothingToPublishMessage(listStale) });
      return;
    }
    setPublishing('all');
    setResult(null);
    setResume(null);
    try {
      reportPublish(await publish({ collection: 'cmsOrganizations', docIds: ids, reviewedAt: reviewedAt('cmsOrganizations', ids, rows) }), ids);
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

  function openOrder() {
    if (publishing) setResult({ tone: 'ok', message: 'Wait until publishing finishes, then change the order.' });
    else if (ready) setOrdering(true);
    else setResult({ tone: 'error', message: 'The organizations have not loaded yet. Wait for the list, then change the order.' });
  }

  const addLink = (
    <Link to="/admin/organizations/new/organization" state={{ keepScroll: true }} className={primaryButtonClass}>
      Add an organization
    </Link>
  );

  const statusCell = (row) => (
    <span className="flex flex-wrap items-center gap-2xs">
      {row.state.id === 'live' ? <span className="sr-only">{row.state.label}</span> : <RecordState state={row.state} />}
      {hiddenFromSite(row) ? <StatusBadge tone="neutral">Hidden from site</StatusBadge> : null}
      {hasRequest(row.id) ? <StatusBadge tone="caution">Edit waiting for review</StatusBadge> : null}
    </span>
  );
  const needsCell = (row) => {
    const needs = stillNeeded(row);
    return needs.length
      ? <span className="font-semibold text-admin-state-caution">No {needs.join(', no ')}</span>
      : <span className="sr-only">Nothing</span>;
  };

  return (
    <div className="flex flex-col gap-md">
      <AdminPendingSave busy={publishing !== null} />
      <AdminPageHeader
        title="Organizations"
        identifiers={`${rows.length} organization${rows.length === 1 ? '' : 's'}`}
        description="Manage sponsors and partners."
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
              <BusyLabel busy={publishing === 'all'} measured pending="Publishing organizations…">{`Publish all (${dirtyIds.length})`}</BusyLabel>
            </button>
            {addLink}
          </>
        }
        more={[{ label: 'Change order', onSelect: openOrder }]}
      />
      <PublishRunProgress run={run} />

      <PlannerFeatureControls choices={[{ key: 'sponsors', label: 'Sponsor list' }]} />
      <DeletedRecordResult />
      <ActionFeedback message={result?.message} tone={result?.tone} />

      {listFailed ? (
        <Notice
          tone="caution"
          message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Trying again…` : "The organization list did not refresh. Reconnecting…"}
        />
      ) : null}

      {/* One listener can fail while the other has rows: those stay readable
          under the notice. Nothing publishes until both have arrived. */}
      {!ready && !(error && rows.length) ? (
        error ? null : <AdminLoadingState recover label="Loading organizations…" rows={4} />
      ) : (
        <RecordList
          name="Organizations"
          noun={{ one: 'organization', other: 'organizations' }}
          items={items}
          getKey={(row) => row.id}
          itemName={nameOf}
          columns={[
            {
              id: 'name', header: 'Name', sort: (a, b) => nameOf(a).localeCompare(nameOf(b)),
              cell: (row) => <b className="text-admin-base wrap-anywhere">{nameOf(row)}</b>,
            },
            {
              id: 'tier', header: 'Tier', sort: (a, b) => tierOf(a).localeCompare(tierOf(b)), blank: (row) => tierOf(row) == null,
              cell: (row) => tierOf(row) ?? <span className="text-admin-ink-secondary">No tier</span>,
            },
            {
              id: 'position', header: 'Order', sort: (a, b) => a.position - b.position, sortWords: ['First to last', 'Last to first'],
              cell: (row) => <span className="tabular-nums">{row.position}</span>,
            },
            { id: 'needs', header: 'Still needed', cell: needsCell },
            { id: 'status', header: 'Status', cell: statusCell },
          ]}
          search={{ placeholder: 'Search by name, tier or website', text: (row) => [nameOf(row), tierOf(row), text(row.current?.url)].filter(Boolean).join(' ') }}
          filters={[
            { id: 'needs', label: 'Needs something', match: (row) => stillNeeded(row).length > 0 },
            { id: 'unpublished', label: 'Unpublished changes', match: (row) => row.state.id !== 'live' },
            { id: 'hidden', label: 'Hidden', match: hiddenFromSite },
            { id: 'review', label: 'To review', match: (row) => hasRequest(row.id) },
          ]}
          describe={({ shown, total, filter }) => {
            const of = shown === total ? `${total} ${total === 1 ? 'organization' : 'organizations'}` : `${shown} of ${total} organizations`;
            return filter === 'needs' ? `${of} still need something` : of;
          }}
          onOpen={(row) => navigate(`/admin/organizations/${encodeURIComponent(row.id)}`, { state: { keepScroll: true } })}
          openKey={openId}
          card={(row) => (
            <span className="flex min-w-0 flex-col gap-3xs">
              <b className="wrap-anywhere">{nameOf(row)}</b>
              <span className="text-admin-sm text-admin-ink-secondary">{tierOf(row) ?? 'No tier'}</span>
              {needsCell(row)}
              {statusCell(row)}
            </span>
          )}
          empty={(
            <AdminEmptyState
              title="No organizations yet"
              description="Add the first organization, then publish it to show it on the sponsors page."
              action={addLink}
            />
          )}
        />
      )}
      {ordering && !recordOpen ? (
        <OrganizationOrderPanel
          rows={rows}
          nameOf={nameOf}
          saveOne={({ row, order, expected }) => call('cmsUpdateContent', {
            collection: 'cmsOrganizations',
            docId: row.id,
            visible: row.current.visible !== false,
            fields: { order },
            expected,
          })}
          onClose={() => setOrdering(false)}
        />
      ) : null}
      {/* Not keyed by the record: a create moves to the record's own address
          while its publish still runs, and the form must live through it. */}
      {recordOpen ? (
        <AdminOrganizationEditor mode={creating ? 'create' : 'edit'} organizationId={openId}
          organizations={organizations} representatives={representatives} />
      ) : null}
    </div>
  );
}
