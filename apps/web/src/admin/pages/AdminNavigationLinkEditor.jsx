import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
// A navigation link in the side panel over the Pages list. Saving keeps a
// draft; the list sets its place and publishes it.
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { isNavigationLink, navigationLinkUrl } from 'shared/page';
import { SYSTEM_PAGE_ROUTES, isCanonicalPagePath } from 'shared/routing';
import { useToast } from '../../contexts/ToastContext.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useAdminApi } from '../adminApi.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { assignPageIds, toPagePayload } from '../pageDoc.js';
import { nextStoredOrder } from '../reorder.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { useDeletedRecord } from '../deletionUndo.jsx';
import { contentError } from '../contentError.js';
import { RecordState } from '../components/adminChrome.jsx';
import SidePanel from '../components/SidePanel.jsx';
import RecordRecovery from '../components/RecordRecovery.jsx';
import { CheckboxField, DestructiveConfirm, Notice, SelectField, TextField, primaryButtonClass } from '../components/formControls.jsx';
import { UnsavedChangesDialog, UnsavedEditBadge } from '../components/UnsavedChanges.jsx';
import { recordSeen } from '../recordSeen.js';

const PAGES_PATH = '/admin/pages';
// The list under the panel keeps its place.
const KEEP_SCROLL = { state: { keepScroll: true } };
const CONFLICT_LABELS = { label: 'Menu label', url: 'Link destination', visible: 'Show in the navigation' };
const kindOf = (url) => (navigationLinkUrl(url).startsWith('https://') ? 'external' : 'internal');
// The server compares a missing visible flag as false.
const openedLink = (link) => ({ ...link, visible: link?.visible === true });

function NavigationLinkForm({ initial, rows, creating, state }) {
  const call = useAdminApi();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const reportDeleted = useDeletedRecord();
  const [baseline, setBaseline] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [kind, setKind] = useState(kindOf(initial.url));
  const editConflict = useEditConflict();
  const { adopt } = editConflict;
  useEffect(() => adopt(openedLink(baseline)), [adopt, baseline]);
  const stored = rows.find((row) => row.id === initial.id) ?? null;
  const latest = stored?.current ?? null;
  // The form keeps the link it opened, so a delete names that version.
  const [opened, setOpened] = useState(() => recordSeen(stored));
  const { action: busy, set: setBusy, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(null);
  // A refused id gives a new link another one, so a second create after a lost answer could make a second link.
  const held = creating && unconfirmedSave;
  const [error, setError] = useState('');
  const saved = useRef(false);
  const rejectedIds = useRef(new Set());
  const formId = useId();
  const unsaved = !saved.current && JSON.stringify(draft) !== JSON.stringify(baseline);
  const leave = useUnsavedNavigation(unsaved, { blocked: busy !== null });
  const paths = new Map();
  for (const { current } of rows) {
    if (isNavigationLink(current)) continue;
    const path = current.systemPage ? SYSTEM_PAGE_ROUTES[current.id]?.to : current.path;
    if (isCanonicalPagePath(path)) paths.set(path, `${current.label} (${path})`);
  }
  if (kind === 'internal' && draft.url && !paths.has(draft.url)) paths.set(draft.url, `${draft.url} (unavailable)`);

  async function save(event) {
    event?.preventDefault();
    if (busy !== null || held) return;
    const url = navigationLinkUrl(draft.url);
    if (!draft.label.trim() || !url || (kind === 'external' ? !url.startsWith('https://') : !paths.has(url))) {
      setError('Enter a menu label and choose a page or enter a valid https URL.');
      return;
    }
    setError('');
    if (!beginSave('save')) return;
    const page = creating
      ? assignPageIds({ ...draft, url, order: nextStoredOrder(rows) }, { pageIds: [...rows.map((row) => row.id), ...rejectedIds.current] })
      : { ...draft, url };
    const payload = toPagePayload(page);
    let changes = null;
    try {
      if (creating) {
        await call('cmsSavePage', { page: payload, create: true, expectedRevision: null }, { alreadyDone: 'unconfirmed' });
      } else {
        const previous = toPagePayload({ ...baseline, url: navigationLinkUrl(baseline.url) });
        changes = Object.fromEntries(['label', 'url', 'visible']
          .filter((field) => payload[field] !== previous[field] || editConflict.unsure(field))
          .map((field) => [field, payload[field]]));
        const expected = Object.keys(changes).length > 0 ? editConflict.expected(Object.keys(changes), changes, latest) : undefined;
        await call('cmsSavePage', { navigationLink: { id: payload.id, ...changes }, ...(expected ? { expected } : {}) }, { alreadyDone: 'unconfirmed' });
      }
      saved.current = true;
      showToast('Navigation link saved as a draft.');
      navigate(PAGES_PATH, KEEP_SCROLL);
    } catch (failure) {
      if (changes) editConflict.noteLost(failure, changes);
      if (captureUnconfirmed(failure)) return;
      if (editConflict.capture(failure)) return;
      if (creating && failure?.status === 409) {
        rejectedIds.current.add(page.id);
        setError('That link ID was already taken. Save again to use a new one.');
      } else {
        setError(contentError(failure, { fallback: 'The navigation link could not be saved.' }).message);
      }
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setError('');
    setBusy('delete');
    try {
      const deleted = await call('cmsDeletePage', { id: draft.id, expected: opened });
      saved.current = true;
      reportDeleted({
        ...deleted,
        collection: 'cmsPages',
        docId: draft.id,
        editorPath: `${PAGES_PATH}/links/${encodeURIComponent(draft.id)}`,
        message: 'Navigation link deleted.',
      }, PAGES_PATH);
    } catch (failure) {
      // The refusal says what is stored now, so the next press is for that version.
      if (failure?.code === 'stale-confirmation') setOpened(recordSeen(stored));
      setError(contentError(failure, { fallback: 'The navigation link could not be deleted.' }).message);
      setBusy(null);
    }
  }

  return (
    <SidePanel
      title={creating ? 'Add a navigation link' : initial.label}
      holdKey={creating ? null : `cmsPages/${initial.id}`}
      busy={busy !== null}
      onClose={() => leave.leave(PAGES_PATH, KEEP_SCROLL)}
      status={(
        <span className="flex flex-wrap items-center gap-xs">
          {creating ? null : <RecordState state={state} />}
          {unsaved ? <UnsavedEditBadge /> : null}
        </span>
      )}
      footer={(
        <>
          <span className="text-admin-sm text-admin-ink-secondary">Save keeps a private draft. Publish it from the Pages list.</span>
          <button type="submit" form={formId} className={`${primaryButtonClass} ms-auto self-end`}
            aria-disabled={busy !== null || held || undefined} aria-busy={busy === 'save' || undefined}>
            <BusyLabel busy={busy === 'save'} pending="Saving the link…">Save draft</BusyLabel>
          </button>
        </>
      )}
    >
      <form id={formId} className="flex flex-col gap-md" onSubmit={save}>
        <AdminPendingSave busy={busy === 'save'} to={PAGES_PATH} unconfirmed={unconfirmedSave} offline={offline} startOver={held ? 'reload this page' : undefined} />
        {error ? <Notice tone="error" message={error} /> : null}
        <EditConflictNotice
          conflict={editConflict.conflict}
          latest={latest}
          labels={CONFLICT_LABELS}
          busy={busy !== null}
          onSaveMine={() => {
            editConflict.overrule(openedLink(latest));
            save();
          }}
          onDiscardMine={() => {
            setBaseline(latest);
            setDraft(latest);
            setKind(kindOf(latest.url));
          }}
        />
        <TextField label="Menu label" hint="The name visitors see in the site menu."
          value={draft.label} maxLength={80} required disabled={busy !== null}
          onChange={(label) => setDraft((current) => ({ ...current, label }))} />
        <SelectField label="Link destination" hint="Choose an existing page or enter an external website address."
          value={kind} disabled={busy !== null}
          options={[{ value: 'internal', label: 'A page on this site' }, { value: 'external', label: 'An external website' }]}
          onChange={(value) => { setKind(value); setDraft((current) => ({ ...current, url: '' })); }} />
        {kind === 'internal' ? (
          <SelectField label="Page" hint="The link appears once the destination page is published and visible."
            value={draft.url} required disabled={busy !== null}
            options={[{ value: '', label: 'Choose a page' }, ...Array.from(paths, ([value, label]) => ({ value, label }))]}
            onChange={(url) => setDraft((current) => ({ ...current, url }))} />
        ) : (
          <TextField label="HTTPS URL" hint="Copy the full address, starting with https://. This link opens in the current tab."
            type="url" value={draft.url} maxLength={2048} required disabled={busy !== null}
            onChange={(url) => setDraft((current) => ({ ...current, url }))} />
        )}
        <CheckboxField label="Show in the navigation" hint="Clear this to keep the link in Pages and hide it from the site menu."
          checked={draft.visible} disabled={busy !== null}
          onChange={(visible) => setDraft((current) => ({ ...current, visible }))} />
      </form>
      <section aria-label="Where this shows" className="mt-md border-t-admin-hairline border-admin-rule-hairline pt-md">
        <h3 className="font-admin-ui text-admin-lg font-bold text-admin-ink">Where this shows</h3>
        <p className="text-admin-base text-admin-ink">This link joins the Pages list. Set its position there and publish it with your other page drafts.</p>
      </section>
      {creating ? null : (
        <div className="mt-md border-t-admin-hairline border-admin-rule-hairline pt-md">
          <DestructiveConfirm
            trigger="Delete this link"
            title={`Delete ${initial.label}`}
            confirmLabel="Delete this link"
            busyLabel="Deleting the link…"
            busy={busy === 'delete'}
            disabled={busy !== null}
            consequence="Visitors stop seeing this link. Both the live link and its draft are removed."
            permanence={<RecordRecovery collection="cmsPages" docId={draft.id} />}
            onConfirm={remove}
          />
        </div>
      )}
      {leave.pending ? createPortal(<UnsavedChangesDialog onStay={leave.stay} onDiscard={leave.discard} canDiscard={leave.canDiscard} />, document.body) : null}
    </SidePanel>
  );
}

/** @param {{ pages: ReturnType<typeof import('../useAdminPages.js').useAdminPages>, linkId: string }} props */
export default function AdminNavigationLinkEditor({ pages, linkId }) {
  const navigate = useNavigate();
  const { rows, ready, loading } = pages;
  const creating = linkId === 'new';
  const row = rows.find((item) => item.id === linkId);
  // The list under the panel says that it is loading.
  if (loading) return null;
  if (!ready || (!creating && !isNavigationLink(row?.current))) {
    return (
      <SidePanel title="Navigation link unavailable" onClose={() => navigate(PAGES_PATH, KEEP_SCROLL)}>
        <p className="text-admin-base text-admin-ink">
          {ready
            ? 'This link is not in the Pages list. It may have been deleted. Close this panel to see the list.'
            : 'The pages could not load, so this link cannot open. Check your connection, then open the link again.'}
        </p>
      </SidePanel>
    );
  }
  const initial = creating
    ? { id: '', label: '', url: '', order: 0, visible: true, systemPage: false }
    : row.current;
  return <NavigationLinkForm key={linkId} initial={initial} rows={rows} creating={creating} state={row?.state ?? null} />;
}
