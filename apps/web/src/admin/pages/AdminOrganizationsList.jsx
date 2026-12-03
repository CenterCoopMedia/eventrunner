import AdminPendingSave from '../components/AdminPendingSave.jsx';
import { plannerMessage } from '../plannerErrors.js';
import PlannerFeatureControls from '../components/PlannerFeatureControls.jsx';
// The organizations list (issue #192): every organization the sponsors page
// can draw, live and draft, in the order it draws them.
//
// A ruled table, not a galley of rows: an operator compares organizations
// by tier and order, which is what columns are for (design vocabulary §3.4).
// b1's admin RuledTable takes no row class, and a row with unpublished
// changes has to sit on the proof ground, so the table is drawn here with
// the galley head the ticketing tables draw.
//
// Each row states its record state as a word, and a record the page will
// not draw says "Hidden" beside it, so no state is left to the tint.
import { useEffect, useRef, useState } from 'react';
import { useListenerFailureReport } from '../useListenerFailureReport.js';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { DeletedRecordResult } from '../deletionUndo.jsx';
import { summarizePublish } from '../publishResult.js';
import { useAdminOrganizations } from '../useAdminOrganizations.js';
import usePublishRun from '../usePublishRun.js';
import PublishRunProgress from '../components/PublishRunProgress.jsx';
import { useOrganizationRepresentatives } from '../useOrganizationRepresentatives.js';
import { orderSaveMessage, ordersToWrite, saveOrderWrites, useDraftOrder } from '../reorder.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import {
  Notice,
  primaryButtonClass,
  rowTitleLinkClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import {
  OrderAnnouncement,
  OrderDraftButtons,
  ReorderControls,
  bindReorderDrop,
} from '../components/ReorderControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
  StatusBadge,
  proofRowClass,
} from '../components/adminChrome.jsx';

const HEAD_CLASS =
  'sticky top-0 z-10 border-b-admin-strong border-admin-rule-strong bg-admin-ground-soft px-sm py-xs ' +
  'text-admin-xs font-semibold text-admin-ink-secondary';

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

export default function AdminOrganizationsList() {
  const { rows, ready, loading, error } = useAdminOrganizations();
  const listFailed = useListenerFailureReport('organizations-listener', { error, hasRows: ready || rows.length > 0 });
  // A representative's edit waiting for review (issue #334) is named on its row.
  const { hasRequest } = useOrganizationRepresentatives();
  const call = useAdminApi();
  const { publish, run } = usePublishRun(call);
  const { showToast } = useToast();
  const draft = useDraftOrder(rows);
  const [publishing, setPublishing] = useState(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const [notice, setNotice] = useState(null);
  const [spoken, setSpoken] = useState('');
  const frameRef = useRef(null);
  const leaveGuard = useUnsavedNavigation(draft.dirty, { blocked: savingOrder || publishing !== null });
  // A failed run's queue and the ids it asked for. A resume is reported
  // against those ids, never the drafts that are dirty now: a draft saved
  // after the failure was never part of the run.
  const [resume, setResume] = useState(null);
  // A saved draft is dirty until it is published, new or not: the same
  // count the overview's readiness table and the pending changes page read.
  const ordered = draft.rows;
  const dirtyIds = rows.filter((row) => row.draft?.status === 'dirty').map((row) => row.id);

  useEffect(() => {
    const node = frameRef.current;
    if (!node) return undefined;
    if (leaveGuard.pending) node.setAttribute('inert', '');
    else node.removeAttribute('inert');
    return () => node.removeAttribute('inert');
  }, [leaveGuard.pending]);

  function moveRow(from, to) {
    const label = text(ordered[from]?.current?.name) ?? 'Unnamed organization';
    const count = ordered.length;
    const moved = draft.move(from, to);
    if (moved) setSpoken(`${label} moved to position ${to + 1} of ${count}`);
    return moved;
  }

  function cancelOrder() {
    draft.cancel();
    setSpoken('');
  }

  async function saveOrder() {
    const writes = ordersToWrite(ordered);
    setSavingOrder(true);
    setNotice(null);
    const failed = await saveOrderWrites(
      writes,
      async ({ row, order }) => {
        await call('cmsUpdateContent', {
          collection: 'cmsOrganizations',
          docId: row.id,
          visible: row.current.visible !== false,
          fields: { order },
        });
      },
      (row) => text(row.current?.name) ?? 'Unnamed organization',
    );
    const verdict = orderSaveMessage(failed);
    setNotice(verdict);
    showToast(verdict.message, { tone: verdict.tone === 'ok' ? undefined : 'error', announce: false });
    setSavingOrder(false);
  }

  function reportPublish(response, ids) {
    const verdict = summarizePublish(response, 'cmsOrganizations', ids, 'organizations');
    setNotice({ tone: verdict.ok ? 'ok' : 'error', message: verdict.message });
    // The notice is the record and the announcement; the toast repeats it
    // silently, so one result is announced once.
    showToast(verdict.message, verdict.ok ? { announce: false } : { tone: 'error', announce: false });
  }

  function reportFailure(err, ids) {
    setNotice({ tone: 'error', message: plannerMessage(err.message) });
    showToast(plannerMessage(err.message), { tone: 'error', announce: false });
    if (err?.queueId) setResume({ queueId: err.queueId, ids });
  }

  async function publishAll() {
    const ids = dirtyIds;
    setPublishing('all');
    setNotice(null);
    setResume(null);
    try {
      reportPublish(await publish({ collection: 'cmsOrganizations', docIds: ids }), ids);
    } catch (err) {
      reportFailure(err, ids);
    } finally {
      setPublishing(null);
    }
  }

  async function resumePublish() {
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

  const addLink = (
    <Link to="new/organization" className={primaryButtonClass}>
      Add an organization
    </Link>
  );

  return (
    <div ref={frameRef} className="flex flex-col gap-md">
      <AdminPendingSave busy={savingOrder || publishing !== null} />
      <AdminPageHeader help="Manage sponsors and partners in the order they appear on the site."
        title="Organizations"
        identifiers={`${rows.length} organization${rows.length === 1 ? '' : 's'}`}
        description="Manage sponsors and partners in the order they appear on the site."
        actions={
          <>
            <OrderDraftButtons
              dirty={draft.dirty}
              saving={savingOrder}
              onSave={saveOrder}
              onCancel={cancelOrder}
            />
            {resume && !draft.dirty ? (
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={resumePublish}
                disabled={publishing !== null || savingOrder}
                aria-busy={publishing === 'resume' || undefined}
              >
                {publishing === 'resume' ? 'Resuming…' : 'Resume publish'}
              </button>
            ) : null}
            {dirtyIds.length > 0 && !draft.dirty ? (
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={publishAll}
                disabled={publishing !== null || savingOrder}
                aria-busy={publishing === 'all' || undefined}
              >
                {publishing === 'all' ? 'Publishing…' : `Publish all (${dirtyIds.length})`}
              </button>
            ) : null}
            {addLink}
          </>
        }
      />
      <PublishRunProgress run={run} />

      <PlannerFeatureControls choices={[{ key: 'sponsors', label: 'Sponsor list' }]} />
      <DeletedRecordResult />
      <OrderAnnouncement message={spoken} />
      {notice ? <Notice tone={notice.tone} message={notice.message} /> : null}

      {listFailed ? (
        <Notice
          tone="caution"
          message="The organization list did not refresh. Reconnecting…"
        />
      ) : null}

      {loading ? (
        <AdminLoadingState recover label="Loading organizations…" />
      ) : ordered.length === 0 ? (
        <AdminEmptyState
          title="No organizations yet"
          description="Add the first organization, then publish it to show it on the sponsors page."
          action={addLink}
        />
      ) : (
        // A scrolling region has to be reachable by keyboard to be scrolled
        // by one, so it takes a tab stop and a name.
        <div
          role="region"
          aria-label="Organizations"
          tabIndex={0}
          className="overflow-auto rounded-admin border-admin-hairline border-admin-rule-hairline bg-admin-ground-raised"
        >
          <table className="w-full min-w-[36rem] border-collapse text-admin-sm">
            <caption className="sr-only">Organizations in the order the sponsors page draws them.</caption>
            <thead>
              <tr>
                <th scope="col" className={`${HEAD_CLASS} text-start`}>Organization</th>
                <th scope="col" className={`${HEAD_CLASS} text-start`}>Tier</th>
                <th scope="col" aria-sort={draft.dirty ? undefined : 'ascending'} className={`${HEAD_CLASS} text-start`}>Order</th>
                <th scope="col" className={`${HEAD_CLASS} text-start`}>State</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((row, index) => {
                const organization = row.current ?? {};
                const tier = text(organization.tier);
                const label = text(organization.name) ?? 'Unnamed organization';
                return (
                  <tr
                    key={row.id}
                    className={`border-b-admin-hairline border-admin-rule-hairline last:border-b-0 ${proofRowClass(row.state.id)}`}
                    {...bindReorderDrop('organization:', index, moveRow)}
                  >
                    <td className="px-sm py-xs align-middle">
                      <Link to={encodeURIComponent(row.id)} className={rowTitleLinkClass}>
                        {label}
                      </Link>
                    </td>
                    <td className={`px-sm py-xs align-middle ${tier ? 'text-admin-ink' : 'text-admin-ink-secondary'}`}>
                      {tier ?? 'None'}
                    </td>
                    <td className="px-sm py-xs align-middle">
                      <div className="flex items-center gap-2xs">
                        <span className="font-admin-data tabular-nums text-admin-ink">
                          {Number.isFinite(organization.order) ? organization.order : 'None'}
                        </span>
                        <ReorderControls
                          label={label}
                          index={index}
                          count={ordered.length}
                          dragToken={`organization:${index}`}
                          onMove={moveRow}
                          disabled={savingOrder || publishing !== null}
                        />
                      </div>
                    </td>
                    <td className="px-sm py-xs align-middle">
                      <span className="flex flex-wrap items-center gap-2xs">
                        <RecordState state={row.state} />
                        {organization.visible === false ? <StatusBadge tone="neutral">Hidden</StatusBadge> : null}
                        {hasRequest(row.id) ? <StatusBadge tone="caution">Edit waiting for review</StatusBadge> : null}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog
          onStay={leaveGuard.stay}
          onDiscard={leaveGuard.discard}
          canDiscard={leaveGuard.canDiscard}
        />,
        document.body,
      ) : null}
    </div>
  );
}
