// Pages list (issue #13): the galley — every cmsPages document with its
// publish state, plus the entry points to create, edit, and publish.
//
// The two-revision model (ADR 0001, decision 4) is visible rather than hidden. It is
// said in the admin's three words (admin/recordState.js): a page is `Draft`
// (draft only), `Live with unpublished changes` (a dirty draft over a live
// doc), or `Live`. Publishing is a Firestore revision copy via cmsPublish,
// so it happens right here — no deploy.
//
// Moment 1: a row with a draft sits on the proof ground, the word is always
// beside it, and a successful publish resolves the tint away over 160ms on
// opacity — instantly under reduced motion.
//
// A move stays in this list until the organizer publishes the menu order.
//
// The order is the site menu, so this list keeps its own rows: no search or
// sort stands between a page and its place. A navigation link opens in a side
// panel over it; a page opens the page editor.
import {
  CATCH_UP_MESSAGE, nothingToPublishMessage, useListMayBeStale, useListenerFailureReport,
} from '../useListenerFailureReport.js';
import AdminPendingSave from '../components/AdminPendingSave.jsx';
import { Fragment, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useParams } from 'react-router';
import { isNavigationLink, isPublicPage, pageFeatureGate } from 'shared/page';
import { buildNavEntries, TOP_MENU_SIZE } from '../../lib/siteNavigation.js';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { featureLabel } from '../featureChoices.js';
import { useAdminApi } from '../adminApi.js';
import { DeletedRecordResult } from '../deletionUndo.jsx';
import OrphanedContent from '../components/OrphanedContent.jsx';
import { pageSectionPath } from '../../lib/adminPaths.js';
import { contentError } from '../contentError.js';
import { useAdminPages } from '../useAdminPages.js';
import usePublishRun from '../usePublishRun.js';
import PublishRunProgress from '../components/PublishRunProgress.jsx';
import AdminNavigationLinkEditor from './AdminNavigationLinkEditor.jsx';
import { storedOrder, useDraftOrder } from '../reorder.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import AdminIconControl from '../components/AdminIconControl.jsx';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import { summarizePublish } from '../publishResult.js';
import {
  Notice,
  Panel,
  fieldHintClass,
  primaryButtonClass,
  rowClass,
  rowMetaClass,
  rowTitleLinkClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import {
  OrderAnnouncement,
  ReorderControls,
  bindReorderDrop,
  useRowDrag,
} from '../components/ReorderControls.jsx';
import { reviewedAt, reviewedOrder } from '../publishStamps.js';
import { hiddenState } from '../recordState.js';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordListState,
  RecordState,
  StatusBadge,
  proofRowClass,
} from '../components/adminChrome.jsx';

const PAGES_PATH = '/admin/pages';

/**
 * Whether a reader can open the page, as a word, and why when the word is
 * not the whole story (launch rehearsal, admin-03-pages.png: every row read
 * "Live" and none said whether the page was on the site).
 *
 * The word is about the public site, so it reads the PUBLISHED revision with
 * the predicate the site applies (shared/page isPublicPage): `visible`
 * strictly true, and a system page's feature on. A page never published is
 * Hidden, whatever its draft says; its state badge already says Draft. A
 * visibility change that is saved but not published is named under the
 * word, because the site does not have it yet.
 *
 * @returns {{ word: 'Visible'|'Hidden', reason: string|null }}
 */
function pageVisibility(row, features, visibleLinks) {
  const live = row.live ?? null;
  if (!live) return { word: 'Hidden', reason: null };
  const visible = isNavigationLink(live) ? visibleLinks.has(`link:${row.id}`) : isPublicPage(live, features);
  const word = visible ? 'Visible' : 'Hidden';
  const draftVisible = row.draft ? row.draft.visible === true : live.visible === true;
  if (draftVisible !== (live.visible === true)) {
    const noun = isNavigationLink(live) ? 'link' : 'page';
    return {
      word,
      reason: draftVisible
        ? `Your unpublished changes show this ${noun}. Publish to show it.`
        : `Your unpublished changes hide this ${noun}. Publish to hide it.`,
    };
  }
  const gate = live.visible === true ? pageFeatureGate(live) : null;
  if (gate && features?.[gate] !== true) {
    return { word, reason: `${featureLabel(gate)} is off. This page is hidden.` };
  }
  return { word, reason: null };
}

function PageRow({ row, index, count, moveRow, disabled, resolved, features, visibleLinks }) {
  const label = row.current?.label || 'Untitled page';
  const custom = isNavigationLink(row.current);
  const editPath = custom ? `${PAGES_PATH}/links/${row.id}` : `${PAGES_PATH}/${row.id}`;
  const visibility = pageVisibility(row, features, visibleLinks);
  const drag = useRowDrag(`page:${index}`, disabled);
  const drop = bindReorderDrop('page:', index, moveRow);
  const [over, setOver] = useState(false);
  const sections = row.current?.sections ?? [];
  return (
    <li
      className={`border-admin-rule-hairline border-b-admin-hairline last:border-b-0 ${proofRowClass(
        row.state.id,
        resolved,
      )}${over ? ' border-t-admin-strong border-admin-action bg-admin-action-soft' : ''}`}
      {...drag}
      onDragOver={(event) => {
        drop.onDragOver(event);
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setOver(false);
      }}
      onDrop={(event) => {
        drop.onDrop(event);
        setOver(false);
      }}
    >
      <div className={rowClass}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-sm gap-y-2xs">
            <Link to={editPath} state={custom ? { keepScroll: true } : undefined} className={rowTitleLinkClass} data-reorder-block="">
              {label}
            </Link>
            <RecordListState state={visibility.word === 'Hidden' ? hiddenState(row.state) : row.state} live={<RecordState state={row.state} />} />
            {custom ? <StatusBadge tone="neutral">Navigation link</StatusBadge> : row.current?.systemPage ? (
              <StatusBadge tone="neutral">Built-in page</StatusBadge>
            ) : null}
            {visibility.word === 'Visible' ? <StatusBadge tone="neutral">Visible</StatusBadge> : null}
          </div>
          <p className={`mt-3xs wrap-anywhere ${rowMetaClass}`} data-reorder-block="">
            {custom ? row.current.url : `${sections.length} section${sections.length === 1 ? '' : 's'}`}
          </p>
          {visibility.reason ? (
            <p className={`mt-3xs ${fieldHintClass}`} data-reorder-block="">
              {visibility.reason}
            </p>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-xs">
          <ReorderControls
            label={label}
            index={index}
            count={count}
            dragToken={`page:${index}`}
            onMove={moveRow}
            disabled={disabled}
          />
          <AdminIconControl as={Link} to={editPath} state={custom ? { keepScroll: true } : undefined} label={`Edit ${label}`} icon="edit" data-reorder-block="" />
        </div>
      </div>
    </li>
  );
}

function menuLabel(row) {
  const page = row.live ?? row.current;
  const label = String(page?.label ?? '');
  return isNavigationLink(page) ? label.trim() : label;
}

export default function AdminPagesList() {
  const pages = useAdminPages({ includeNavigationLinks: true });
  const { rows, ready, loading, error, lastServerRead, stale } = pages;
  // A failed refresh with the list on screen is reported, not shown, unless
  // the list may miss the organizer's own change (adminWriteClock).
  const listFailed = useListenerFailureReport('pages-listener', { error, hasRows: ready, lastServerRead, stale });
  const listStale = useListMayBeStale({ error, lastServerRead, stale });
  const { linkId = null } = useParams();
  const call = useAdminApi();
  const { publish, run } = usePublishRun(call);
  const { showToast } = useToast();
  const { features } = useEventConfig();
  // The public menu breaks ties by label. Draft labels must not move a live page.
  const menuRows = useMemo(() => [...rows].sort((a, b) => (
    storedOrder(a) - storedOrder(b) || menuLabel(a).localeCompare(menuLabel(b))
  )), [rows]);
  const draft = useDraftOrder(menuRows);
  const [publishing, setPublishing] = useState(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const [notice, setNotice] = useState(null);
  const [spoken, setSpoken] = useState('');
  // A failed run's queue and the ids it asked for. A resume is reported
  // against those ids, never the drafts that are dirty now.
  const [resume, setResume] = useState(null);
  // Rows that published in THIS session. Their proof tint resolves to the
  // base ground rather than vanishing: the row is the same row, and the
  // operator watched it change (moment 1).
  const [resolvedIds, setResolvedIds] = useState(() => new Set());
  const leaveGuard = useUnsavedNavigation(draft.dirty, { blocked: savingOrder || publishing !== null });

  const ordered = draft.rows;
  const linkCount = rows.filter((row) => isNavigationLink(row.current)).length;
  const pageCount = rows.length - linkCount;
  // Use published labels, paths and visibility while previewing the order in this list.
  const menu = buildNavEntries(ordered.map((row, order) => row.live && { ...row.live, order }), features);
  const visibleLinks = new Set(menu.map(({ item }) => item.key));
  const lastTopMenuId = menu.length > TOP_MENU_SIZE ? menu[TOP_MENU_SIZE - 1].id : null;
  const pendingIds = rows.filter((row) => row.state.id !== 'live').map((row) => row.id);
  const menuOrderPending = draft.dirty || rows.some(({ live, draft: savedDraft }) => (
    live && Number.isFinite(savedDraft?.order) && savedDraft.order !== live.order
  ));

  function moveRow(from, to) {
    if (savingOrder || publishing !== null) return false;
    const label = ordered[from]?.current?.label || 'Page';
    const count = ordered.length;
    const moved = draft.move(from, to);
    if (moved) setSpoken(`${label} moved to position ${to + 1} of ${count}`);
    return moved;
  }

  function cancelOrder() {
    draft.cancel();
    setSpoken('');
  }

  async function publishOrder() {
    if (savingOrder || publishing !== null || !ready || error) return;
    setSavingOrder(true);
    setNotice(null);
    try {
      await publish({ menuOrder: ordered.map((row) => row.id), reviewedOrder: reviewedOrder(rows) });
      setNotice({ tone: 'ok', message: 'Menu order published. Page drafts stay unpublished.' });
    } catch (err) {
      const recovery = {
        'menu-list-changed': 'The page list changed. Check the list, then publish the menu order again.',
        'menu-too-large': 'This menu has too many changes to publish together. Contact support for help.',
      };
      const message = recovery[err?.code] ?? contentError(err, {
        fallback: 'The menu order could not be confirmed. Check the page list before trying again.',
      }).message;
      setNotice({ tone: 'error', message });
    } finally {
      setSavingOrder(false);
    }
  }

  async function publishAll() {
    if (publishing !== null || savingOrder) return;
    if (!ready) {
      setNotice({ tone: 'error', message: 'The pages have not loaded yet, so nothing was published. Wait for the list, then press Publish all.' });
      return;
    }
    if (draft.dirty) {
      setNotice({ tone: 'caution', message: 'The menu order has changes. Publish or cancel them first, then press Publish all.' });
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
      // Only the pages with something to publish. cmsPublish skips a clean
      // page that is already live, so this keeps the result to real changes.
      const response = await publish({
        collection: 'cmsPages',
        docIds: ids,
        reviewedAt: reviewedAt('cmsPages', ids, rows),
      });
      reportPublish(response, ids);
    } catch (err) {
      showToast(contentError(err, { fallback: 'Publishing did not finish. Try again.' }).message, { tone: 'error' });
      setNotice({ tone: 'error', message: contentError(err, { fallback: 'Publishing did not finish. Try again.' }).message });
      // A part-way failure names the queue row a retry must resume from,
      // so committed chunks are not published a second time.
      if (err?.queueId) setResume({ queueId: err.queueId, ids });
    } finally {
      setPublishing(null);
    }
  }

  /** cmsPublish answers 200 even when it skipped what you asked for. */
  function reportPublish(response, requestedIds) {
    const verdict = summarizePublish(response, 'cmsPages', requestedIds);
    const message = verdict.ok ? 'Published.' : verdict.message;
    setNotice({ tone: verdict.ok ? 'ok' : 'error', message });
    if (verdict.ok) {
      setResolvedIds((current) => new Set([...current, ...requestedIds]));
    }
    showToast(message, verdict.ok ? undefined : { tone: 'error' });
  }

  /** Resume a part-way publish; { queueId } skips the committed chunks. */
  async function resumePublish() {
    if (!resume) return;
    const { queueId, ids } = resume;
    setPublishing('resume');
    try {
      const response = await publish({ queueId });
      setResume(null);
      reportPublish(response, ids);
    } catch (err) {
      showToast(contentError(err, { fallback: 'Publishing did not finish. Try again.' }).message, { tone: 'error' });
      setNotice({ tone: 'error', message: contentError(err, { fallback: 'Publishing did not finish. Try again.' }).message });
      if (err?.queueId) setResume({ queueId: err.queueId, ids });
    } finally {
      setPublishing(null);
    }
  }

  const dirtyCount = pendingIds.length;
  const contentPages = rows.filter((row) => !isNavigationLink(row.current));
  const hasFooter = rows.some((row) => row.id === 'home' && row.current?.sections?.some(({ id }) => id === 'footer'));

  return (
    <div className="flex flex-col gap-md">
      <AdminPendingSave busy={savingOrder || publishing !== null} />
      <AdminPageHeader
        title="Pages"
        identifiers={`${pageCount} page${pageCount === 1 ? '' : 's'}${linkCount ? ` · ${linkCount} navigation link${linkCount === 1 ? '' : 's'}` : ''}`}
        description="Manage pages, their web addresses and the menu order. Open a page to edit its sections and blocks."
        actions={
          <>
            {resume && !draft.dirty ? (
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={resumePublish}
                disabled={publishing !== null || savingOrder}
              >
                <BusyLabel busy={publishing === 'resume'} measured pending="Resuming the publish…">Resume publish</BusyLabel>
              </button>
            ) : null}
            {/* Always here, so the title row does not move when drafts arrive
                or a page moves. With nothing to publish, a press says so. */}
            <button
              type="button"
              className={`${secondaryButtonClass} tabular-nums`}
              onClick={publishAll}
              aria-disabled={publishing !== null || savingOrder || undefined}
              aria-busy={publishing === 'all' || undefined}
            >
              <BusyLabel busy={publishing === 'all'} measured pending="Publishing pages…">{`Publish all${ready ? ` (${dirtyCount})` : ''}`}</BusyLabel>
            </button>
            <Link to={`${PAGES_PATH}/new`} className={primaryButtonClass}>
              Create a page
            </Link>
          </>
        }
        more={[
          // Not a link: the menu then gives focus back to its button, which the
          // panel returns to, and the list keeps its scroll place.
          { label: 'Add a navigation link', onSelect: () => leaveGuard.leave(`${PAGES_PATH}/links/new`, { state: { keepScroll: true } }) },
          ...(hasFooter ? [{ label: 'Edit footer', to: pageSectionPath('home', 'footer') }] : []),
        ]}
      />
      <PublishRunProgress run={run} />

      <DeletedRecordResult />
      <OrderAnnouncement message={spoken} />
      {notice ? <Notice tone={notice.tone} message={notice.message} /> : null}

      {listFailed ? (
        <Notice
          tone="caution"
          message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Trying again…` : "The page list could not refresh. Check your connection."}
        />
      ) : null}

      {loading ? (
        <AdminLoadingState recover label="Loading pages…" />
      ) : ordered.length === 0 ? (
        <AdminEmptyState
          title="No pages yet"
          description="Create your first page."
          action={
            <Link to={`${PAGES_PATH}/new`} className={primaryButtonClass}>
              Create a page
            </Link>
          }
        />
      ) : (
        <Panel flush>
          {/* Both buttons and, on phones, two lines of words keep their room
              while hidden, so a first move never pushes the rows down. */}
          <div className="flex flex-wrap items-center gap-xs border-admin-rule-hairline border-b-admin-hairline px-md py-xs">
            <p className="min-h-[2lh] min-w-0 flex-1 basis-64 sm:min-h-0 text-admin-sm text-admin-ink-secondary">
              {draft.dirty ? 'The new menu order is not published yet.'
                : menuOrderPending ? 'A saved menu order is not published yet.'
                  : 'The site menu follows this order. Drag a row, or use its arrows.'}
            </p>
            <button type="button" className={secondaryButtonClass} onClick={cancelOrder} disabled={savingOrder}
              style={draft.dirty ? undefined : { visibility: 'hidden' }}>
              Cancel
            </button>
            <button type="button" className={secondaryButtonClass} onClick={publishOrder}
              disabled={!ready || Boolean(error) || savingOrder || publishing !== null} aria-busy={savingOrder || undefined}
              style={menuOrderPending || savingOrder ? undefined : { visibility: 'hidden' }}>
              <BusyLabel busy={savingOrder} pending="Publishing the menu order…">Publish menu order</BusyLabel>
            </button>
          </div>
          {/* The galley: hairline rows, fixed column order, no zebra
              striping and no row cards — the hairline already does that
              work, and striping is the tell of a default table. */}
          <ul>
            {ordered.map((row, index) => (
              <Fragment key={row.id}>
                <PageRow
                  row={row}
                  index={index}
                  count={ordered.length}
                  moveRow={moveRow}
                  disabled={savingOrder || publishing !== null}
                  resolved={resolvedIds.has(row.id)}
                  features={features}
                  visibleLinks={visibleLinks}
                />
                {row.id === lastTopMenuId ? (
                  <li className="border-t-admin-strong border-admin-rule-hairline px-md py-xs">
                    <p className={fieldHintClass}>On wide screens with a top menu, visible pages and links below this line appear under More.</p>
                  </li>
                ) : null}
              </Fragment>
            ))}
          </ul>
        </Panel>
      )}
      <OrphanedContent pages={contentPages} pagesReady={ready && !error} />
      {linkId ? <AdminNavigationLinkEditor pages={pages} linkId={linkId} /> : null}
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog
          onStay={leaveGuard.stay}
          // A navigation link opens over this list, which then stays mounted,
          // so the discarded order goes back here too.
          onDiscard={() => { leaveGuard.discard(); cancelOrder(); }}
          canDiscard={leaveGuard.canDiscard}
        />,
        document.body,
      ) : null}
    </div>
  );
}
