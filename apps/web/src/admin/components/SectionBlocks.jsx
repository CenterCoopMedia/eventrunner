// The content blocks in one page section, inside the page editor (issue
// #1153): the one place staff add, edit, reorder, publish and delete a
// page's blocks. "Add a block" respects the stored section's
// allowedBlocks/maxBlocks, and is disabled once the section is at its cap.
//
// The page editor owns the leave guard: this list reports an unsaved order
// or a running inline edit through onEditStateChange.
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import { heldBlockTypes, sectionBlockTypes, sectionHasRoom } from 'shared/pageEditing';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { isStarterContent } from 'shared/seed';
import { useToast } from '../../contexts/ToastContext.jsx';
import { blockEditorPath } from '../../lib/adminPaths.js';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useAdminApi } from '../adminApi.js';
import { DeletedRecordResult, useDeletedRecord } from '../deletionUndo.jsx';
import RecordRecovery from './RecordRecovery.jsx';
import { BLOCK_TYPE_IDS, blockTypeLabel } from 'shared/blockTypes';
import { contentBlockTitle, copiedContentFields } from '../contentDoc.js';
import { uniqueEditorialId } from '../editorialId.js';
import { byStoredOrder, nextStoredOrder, orderSaveMessage, ordersToWrite, saveOrderWrites, useDraftOrder } from '../reorder.js';
import { summarizePublish } from '../publishResult.js';
import ActionMenu from './ActionMenu.jsx';
import AdminPendingSave from './AdminPendingSave.jsx';
import BlockTypeIcon from './BlockTypeIcon.jsx';
import './sectionBlocks.css';
import HomeHeroImageEditor from './HomeHeroImageEditor.jsx';
import {
  DestructiveConfirm,
  Notice,
  primaryButtonClass,
  rowClass,
  secondaryButtonClass,
} from './formControls.jsx';
import {
  OrderAnnouncement,
  OrderDraftButtons,
  ReorderControls,
  bindReorderDrop,
} from './ReorderControls.jsx';
import { ActionFeedback, useActionResultFocus } from './ActionFeedback.jsx';
import { AdminLoadingState, RecordListState, StatusBadge, proofRowClass } from './adminChrome.jsx';
import { reviewedAt } from '../publishStamps.js';
import { recordSeen } from '../recordSeen.js';

const FooterPagesEditor = lazy(() => import('./FooterPagesEditor.jsx'));

/**
 * @param {{
 *   page: { id: string, current: object },
 *   section: { id: string, label?: string, maxBlocks?: number },
 *   pageRows: object[],
 *   pagesReady: boolean,
 *   contentRows: object[],
 *   contentReady: boolean,
 *   contentError: unknown,
 *   contentServerRead?: number,
 *   contentStale?: boolean,
 *   onEditStateChange: (sectionId: string, state: { dirty: boolean, busy: boolean }) => void,
 * }} props
 */
export default function SectionBlocks({ page, section, pageRows, pagesReady, contentRows, contentReady, contentError, contentServerRead, contentStale, onEditStateChange }) {
  // A failed refresh with the blocks on screen is reported, not shown, unless
  // they may miss the organizer's own change (adminWriteClock).
  const contentFailed = useListenerFailureReport('content-blocks-listener', { error: contentError, hasRows: Boolean(contentReady), lastServerRead: contentServerRead, stale: contentStale });
  const pageId = page.id;
  const sectionId = section.id;
  const call = useAdminApi();
  const reportDeleted = useDeletedRecord();
  const { showToast } = useToast();
  const [busy, setBusy] = useState(null);
  const requestPending = useRef(false);
  const [rowResults, setRowResults] = useState({});
  const blockedReasonId = useId();
  const headingId = useId();
  const [savingOrder, setSavingOrder] = useState(false);
  const [inlineEdit, setInlineEdit] = useState({ dirty: false, busy: false });
  const [keepHeroEditor, setKeepHeroEditor] = useState(false);
  const [notice, setNotice] = useState(null);
  const [spoken, setSpoken] = useState('');
  // Blocks published in THIS session: their proof tint resolves to the base
  // ground rather than vanishing (moment 1).
  const [resolvedIds, setResolvedIds] = useState(() => new Set());
  const [searchParams] = useSearchParams();
  const opened = searchParams.get('section') === sectionId;

  const serverBlocks = byStoredOrder(contentRows.filter((row) => row.current?.section === sectionId));
  const homeHeroSection = pageId === 'home' && sectionId === 'hero';
  const homeFooterSection = pageId === 'home' && sectionId === 'footer';
  const homeHistorySection = pageId === 'home' && sectionId === 'history';
  const hasHeroImage = serverBlocks.some((row) => row.current?.blockType === 'image');
  const draft = useDraftOrder(serverBlocks);
  const blocks = draft.rows;
  const actionFocus = useActionResultFocus(busy !== null || savingOrder);
  const displayed = blocks.map((row) => ({ row, result: rowResults[row.id] }));
  for (const [id, result] of Object.entries(rowResults)) {
    if (result?.removed && !blocks.some((row) => row.id === id)) {
      displayed.splice(Math.min(result.position, displayed.length), 0, { row: { id }, result });
    }
  }
  const writeBlocked = savingOrder || busy !== null || inlineEdit.busy;
  const allowed = sectionBlockTypes(page.current, section, BLOCK_TYPE_IDS);
  const maxBlocks = Number.isFinite(section.maxBlocks) ? section.maxBlocks : Infinity;
  // While either cmsContent revision is still loading, `blocks` can be an
  // undercount (e.g. the live listener reported an empty result but the
  // drafts listener, which might hold this section's only blocks, has not
  // yet) — treating that as "under the cap" would let an operator start a
  // create past maxBlocks on a slow connection. Block the action instead of
  // guessing until both listeners have actually reported.
  const atMax = !pagesReady || !contentReady
    || !sectionHasRoom(page.current, section, heldBlockTypes(serverBlocks, page.current, section));
  const blockedReason = !pagesReady || !contentReady
    ? 'Waiting for this section and its draft blocks…'
    : atMax ? `This section already has its maximum of ${maxBlocks} blocks.` : '';
  const setRowResult = (id, result) => setRowResults((current) => ({ ...current, [id]: result }));

  const dirty = draft.dirty || inlineEdit.dirty;
  const editBusy = writeBlocked;
  useEffect(() => {
    onEditStateChange(sectionId, { dirty, busy: editBusy });
  }, [onEditStateChange, sectionId, dirty, editBusy]);
  useEffect(() => () => onEditStateChange(sectionId, { dirty: false, busy: false }), [onEditStateChange, sectionId]);

  // The first draft listener must not unmount this session's action result.
  useEffect(() => {
    if (!homeHeroSection) setKeepHeroEditor(false);
    else if (pagesReady && contentReady && !hasHeroImage) setKeepHeroEditor(true);
  }, [homeHeroSection, pagesReady, contentReady, hasHeroImage]);

  useEffect(() => {
    if (!contentReady) return;
    const present = new Set(contentRows.filter((row) => row.current?.section === sectionId).map((row) => row.id));
    setRowResults((current) => {
      let next = current;
      for (const [id, result] of Object.entries(current)) {
        if (!result?.removed) continue;
        if (!present.has(id) && !result.removalObserved) {
          next = { ...next, [id]: { ...result, removalObserved: true } };
        } else if (present.has(id) && result.removalObserved) {
          // Another tab can create the same deterministic section/field ID.
          // Keep the focused result node while restoring the current controls.
          next = { ...next, [id]: { tone: 'ok', message: 'This block is available again. Review its current content.' } };
        }
      }
      return next;
    });
  }, [contentRows, contentReady, sectionId, rowResults]);

  function moveRow(from, to) {
    if (!contentReady || writeBlocked) return false;
    const label = contentBlockTitle(blocks[from]?.current);
    const count = blocks.length;
    const moved = draft.move(from, to);
    if (moved) setSpoken(`${label} moved to position ${to + 1} of ${count}`);
    return moved;
  }

  function cancelOrder() {
    draft.cancel();
    setSpoken('');
  }

  async function saveOrder() {
    if (!contentReady || requestPending.current || inlineEdit.busy) return;
    requestPending.current = true;
    const writes = ordersToWrite(blocks);
    setSavingOrder(true);
    setNotice(null);
    const verdict = orderSaveMessage(await saveOrderWrites(
      writes,
      ({ row, order, expected }) => call('cmsUpdateContent', {
        section: sectionId,
        field: row.current.field,
        visible: row.current.visible !== false,
        fields: { order },
        expected,
      }, { alreadyDone: 'unconfirmed' }),
      (row) => contentBlockTitle(row.current),
      draft.opened,
    ));
    setNotice(verdict);
    showToast(verdict.message, verdict.tone === 'ok' ? { announce: false } : { tone: 'error', announce: false });
    setSavingOrder(false);
    requestPending.current = false;
  }

  async function publishOne(row) {
    if (requestPending.current || inlineEdit.busy) return;
    requestPending.current = true;
    actionFocus.remember(row.id);
    setBusy({ id: row.id, action: 'publish' });
    setRowResult(row.id, null);
    try {
      const response = await call('cmsPublish', {
        collection: 'cmsContent', docIds: [row.id], reviewedAt: reviewedAt('cmsContent', [row.id], [row]),
      }, { alreadyDone: 'unconfirmed' });
      const verdict = summarizePublish(response, 'cmsContent', [row.id], 'content blocks');
      setRowResult(row.id, { tone: verdict.ok ? 'ok' : 'error', message: verdict.message });
      if (verdict.ok) setResolvedIds((current) => new Set([...current, row.id]));
    } catch (err) {
      setRowResult(row.id, { tone: 'error', message: err.message });
    } finally {
      requestPending.current = false;
      setBusy(null);
    }
  }

  async function remove(row, expected) {
    if (requestPending.current || inlineEdit.busy) return;
    requestPending.current = true;
    actionFocus.remember(row.id);
    setBusy({ id: row.id, action: 'delete' });
    setRowResult(row.id, null);
    const label = contentBlockTitle(row.current);
    const position = blocks.findIndex((block) => block.id === row.id);
    try {
      const deleted = await call('cmsDeleteContent', { section: sectionId, field: row.current.field, expected }, { alreadyDone: 'unconfirmed' });
      setRowResult(row.id, { tone: 'ok', message: `${label} deleted. The live block and its draft were removed.`, removed: true, label, position });
      reportDeleted({ ...deleted, collection: 'cmsContent', docId: row.id, pageId, message: `${label} deleted. The live block and its draft were removed.`, editorPath: blockEditorPath(pageId, sectionId, row.current.field) });
    } catch (err) {
      setRowResult(row.id, { tone: 'error', message: err.message });
    } finally {
      requestPending.current = false;
      setBusy(null);
    }
  }

  // A copy is a new draft block at the end of the section, under a new field
  // id, through the same create call the block editor uses. Only a block a
  // copy of would show can be copied: the home hero (Home.jsx) draws its
  // title and subtitle by field id and its photo once, so of its blocks only
  // a call to action has a copy.
  const copyWouldShow = (row) => !homeHeroSection || row.current?.blockType === 'cta';
  const canDuplicate = (row) => !atMax && !writeBlocked && !draft.dirty && copyWouldShow(row)
    && allowed.includes(row.current?.blockType);
  async function duplicate(row) {
    if (requestPending.current || inlineEdit.busy) return;
    requestPending.current = true;
    actionFocus.remember(row.id);
    setBusy({ id: row.id, action: 'duplicate' });
    setRowResult(row.id, null);
    const label = contentBlockTitle(row.current);
    const taken = new Set(contentRows.flatMap((entry) => [entry.current, entry.live, entry.draft])
      .filter((revision) => revision?.section === sectionId)
      .map((revision) => revision.field));
    const field = uniqueEditorialId(`${row.current.field}-copy`, taken, 'block');
    try {
      await call('cmsCreateContent', {
        section: sectionId,
        field,
        pageId,
        visible: row.current.visible !== false,
        fields: copiedContentFields(row.current, nextStoredOrder(serverBlocks)),
      }, { alreadyDone: 'unconfirmed' });
      setRowResult(row.id, { tone: 'ok', message: `A copy of ${label} is saved as a draft at the end of this section.` });
    } catch (err) {
      setRowResult(row.id, { tone: 'error', message: err.message });
    } finally {
      requestPending.current = false;
      setBusy(null);
    }
  }

  const addBlockLabel = homeFooterSection ? 'Add a link, text or image' : 'Add a block';
  const addBlockButton = atMax ? (
    <button
      type="button"
      className={primaryButtonClass}
      disabled
      aria-describedby={blockedReasonId}
      title={blockedReason}
    >
      {addBlockLabel}
    </button>
  ) : (
    <Link to={blockEditorPath(pageId, sectionId, '_new')} className={primaryButtonClass}>
      {addBlockLabel}
    </Link>
  );

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-sm"
      onKeyDown={(event) => {
        // These inputs sit inside the page form. Enter must not save the
        // page while someone edits the footer or the hero picture.
        if (event.key === 'Enter' && event.target.tagName === 'INPUT') event.preventDefault();
      }}
    >
      <AdminPendingSave busy={savingOrder || busy?.action === 'publish'} />
      <div className="flex flex-wrap items-center justify-between gap-xs">
        <div className="min-w-0">
          <h4 id={headingId} className="font-admin-ui text-admin-base font-semibold text-admin-ink">
            {homeFooterSection ? 'Footer content' : 'Blocks'}
          </h4>
          <p className="text-admin-sm text-admin-ink-secondary">
            {homeFooterSection ? 'Choose the pages in the footer. Add custom links, text and images below.'
              : allowed.length === BLOCK_TYPE_IDS.length ? 'Add and edit the content in this section.'
                : `Available content: ${allowed.map(blockTypeLabel).join(', ')}.`}
          </p>
          {allowed.length > 0 && blockedReason ? (
            <p id={blockedReasonId} className="text-admin-sm text-admin-ink-secondary">{blockedReason}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-xs">
          <OrderDraftButtons
            dirty={draft.dirty}
            saving={savingOrder}
            saveDisabled={!contentReady || busy !== null || inlineEdit.busy}
            onSave={saveOrder}
            onCancel={cancelOrder}
          />
          {homeHistorySection ? (
            <Link to="/admin/timeline/new/entry" className={secondaryButtonClass}>Add a timeline entry</Link>
          ) : null}
          {addBlockButton}
        </div>
      </div>
      {notice?.message ? <ActionFeedback message={notice.message} tone={notice.tone} /> : null}

      {/* The block editor's Delete lands on this section (?section=); its
          receipt shows here once, not in every section of the page. */}
      {opened ? <DeletedRecordResult owningPageId={pageId} /> : null}
      <OrderAnnouncement message={spoken} />
      {contentFailed ? (
        <Notice
          tone="caution"
          message={contentFailed === 'behind'
            ? `${CATCH_UP_MESSAGE} Trying again…`
            : 'We lost the connection to the content list; showing the last values we received and retrying.'}
        />
      ) : null}

      {homeHeroSection && (!hasHeroImage || keepHeroEditor) ? (
        <HomeHeroImageEditor
          page={page}
          rows={contentRows}
          ready={pagesReady && contentReady}
          disabled={savingOrder || busy !== null || draft.dirty}
          onEditStateChange={setInlineEdit}
        />
      ) : null}

      {homeFooterSection ? (
        <Suspense fallback={<AdminLoadingState recover label="Loading footer pages…" />}>
          <FooterPagesEditor
            pageRows={pageRows}
            ready={pagesReady}
            disabled={savingOrder || busy !== null}
            onEditStateChange={setInlineEdit}
          />
        </Suspense>
      ) : null}

      {displayed.length === 0 ? (
        <p className="text-admin-sm text-admin-ink-secondary">
          {homeFooterSection ? 'No custom footer content yet.' : 'No blocks yet.'}
        </p>
      ) : (
        <ul className="rounded-admin-small border-admin-hairline border-admin-rule-hairline">
          {displayed.map(({ row, result }) => {
            const index = blocks.findIndex((block) => block.id === row.id);
            const label = result?.removed ? result.label : contentBlockTitle(row.current);
            const typeLabel = homeFooterSection && typeof row.current?.group === 'string' && row.current.group.trim()
              ? row.current.group : blockTypeLabel(row.current?.blockType);
            if (result?.removed) return (
              <li key={row.id} className="border-b-admin-hairline border-admin-rule-hairline last:border-b-0">
                <div className={rowClass}><p className="font-admin-ui text-admin-base font-semibold text-admin-ink">{label}</p><StatusBadge tone="neutral">Deleted</StatusBadge></div>
                <div ref={actionFocus.resultRef(row.id)} tabIndex={-1} className="admin-row-result"><DeletedRecordResult docId={row.id} owningPageId={pageId} fallback={<ActionFeedback {...result} />} /></div>
              </li>
            );
            return (
              <li
                key={row.id}
                className={`border-admin-rule-hairline border-b-admin-hairline last:border-b-0 ${proofRowClass(
                  row.state.id,
                  resolvedIds.has(row.id),
                )}`}
                {...(contentReady ? bindReorderDrop(`content:${sectionId}:`, index, moveRow) : {})}
              >
                {/* One frame per block (redesign slice A2): its type icon, a
                    one-line summary that opens it, the exception badges and
                    one menu. Publish stays visible while the block has
                    unpublished changes, until the page publishes as one. */}
                <div className="admin-block-row">
                  <ReorderControls
                    label={label}
                    index={index}
                    count={blocks.length}
                    dragToken={`content:${sectionId}:${index}`}
                    onMove={moveRow}
                    disabled={!contentReady || writeBlocked}
                  />
                  <BlockTypeIcon type={row.current.blockType} />
                  <p className="admin-block-row__summary">
                    <span className="admin-block-row__type">{typeLabel}:</span>{' '}
                    <Link to={blockEditorPath(pageId, sectionId, row.current.field)} className="admin-block-row__link">{label}</Link>
                  </p>
                  <div className="admin-block-row__actions">
                    <RecordListState state={row.state} live={null} />
                    {row.current.visible === false ? (
                      row.state.hidden ? null : <StatusBadge tone="neutral">Hidden once published</StatusBadge>
                    ) : isStarterContent(row.current) ? (
                      <StatusBadge tone="caution">Hidden until filled in</StatusBadge>
                    ) : null}
                    {row.state.id !== 'live' && !draft.dirty ? (
                      <button
                        type="button"
                        className={secondaryButtonClass}
                        disabled={savingOrder || inlineEdit.busy || (busy !== null && !(busy.id === row.id && busy.action === 'publish'))}
                        aria-disabled={writeBlocked || undefined}
                        aria-busy={busy?.id === row.id && busy.action === 'publish' || undefined}
                        onClick={() => publishOne(row)}
                      >
                        <BusyLabel busy={busy?.id === row.id && busy.action === 'publish'} pending="Publishing the block…">Publish</BusyLabel>
                      </button>
                    ) : null}
                    <DestructiveConfirm
                      trigger="Delete"
                      triggerIcon="delete"
                      title={`Delete ${contentBlockTitle(row.current)}`}
                      confirmLabel="Delete this block"
                      busyLabel="Deleting the block…"
                      busy={busy?.id === row.id && busy.action === 'delete'}
                      disabled={writeBlocked}
                      consequence="The live revision and its draft both go, and the section renders without this block."
                      permanence={<RecordRecovery collection="cmsContent" docId={row.id} />}
                      seen={recordSeen(row)}
                      onConfirm={(seen) => remove(row, seen)}
                    />
                    <ActionMenu
                      label={`More actions for ${label}`}
                      items={[
                        { label: 'Edit', to: blockEditorPath(pageId, sectionId, row.current.field) },
                        ...(canDuplicate(row) ? [{ label: 'Duplicate', onSelect: () => duplicate(row) }] : []),
                      ]}
                    />
                  </div>
                </div>
                <div ref={actionFocus.resultRef(row.id)} tabIndex={-1} className="admin-row-result"><DeletedRecordResult docId={row.id} owningPageId={pageId} fallback={<ActionFeedback message={result?.message} tone={result?.tone} />} /></div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
