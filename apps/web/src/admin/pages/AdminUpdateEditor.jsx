// Update editor (issue #190): write, save, publish and delete one post on
// the site's Updates page.
//
// Save writes the DRAFT only (cmsSaveUpdate). "Save and publish" saves and
// then calls cmsPublish for this one update, the publish action every other
// editor takes. The date is display scheduling: a date in the future never
// disables or delays either action, and the update goes live when it is
// published (functions/src/cms/updates.cjs).
//
// ONE ID PER FORM. A new update's id is minted in the browser when the form
// opens and sent with every attempt, so a retry after a failed publish
// rewrites the same draft rather than making a second update.
//
// The picture and the content blocks an update may carry are not edited
// here. They go back to the server unchanged on every save
// (admin/updatesDoc.js toUpdatePayload).
import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { UPDATE_CATEGORY_MAX, validUpdateCategory } from 'shared/update';
import { Link, useNavigate } from 'react-router';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import { useAdminApi } from '../adminApi.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { useDeletedRecord } from '../deletionUndo.jsx';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import RecordRecovery from '../components/RecordRecovery.jsx';
import { contentError, isFieldRefusal } from '../contentError.js';
import { summarizePublish } from '../publishResult.js';
import { nowhereNote } from '../siteVisibility.js';
import { useCommandRecent } from '../commandMenuRecents.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import EditorDraftRecovery, { useEditorDraftRecovery } from '../components/EditorDraftRecovery.jsx';
import { savedStamp } from '../publishStamps.js';
import {
  UPDATES_ROOT,
  blankUpdateForm,
  categoriesIn,
  dayInZone,
  placementSummary,
  toUpdateForm,
  toUpdatePayload,
} from '../updatesDoc.js';
import {
  CheckboxField,
  DestructiveConfirm,
  Notice,
  ServerErrorSummary,
  TextAreaField,
  TextField,
  fieldHintClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import DraftRecordPanel, { panelSectionTitleClass } from '../components/DraftRecordPanel.jsx';
import SidePanel from '../components/SidePanel.jsx';
import {
  AdminEmptyState,
  AdminLoadingState,
} from '../components/adminChrome.jsx';
import { useOpenedVersion } from '../openedVersion.js';

/** A server field name → the form field it marks. */
const SERVER_FIELD = Object.freeze({ title: 'title', body: 'body', publishAt: 'date', category: 'category' });

// The server checks every update key against the opened update (functions/src/cms/updates.cjs).
const UPDATE_KEYS = Object.freeze(['title', 'body', 'publishAt', 'pinned', 'category', 'featured', 'featuredImage', 'content']);
const CONFLICT_LABELS = Object.freeze({
  title: 'Title',
  body: 'Text',
  publishAt: 'Date',
  category: 'Category',
  pinned: 'Pin this update to the top of the list',
  featured: 'Feature this update at the head of the list',
});

/**
 * A new update's id: one per form, resent unchanged on every attempt. The
 * server takes `^[A-Za-z0-9_-]{1,64}$`; a UUID fits it, and the fallback
 * for a page outside a secure context does too (FeedbackModal.jsx).
 */
export function mintUpdateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

/**
 * The checks the editor makes before it sends anything.
 *
 * `dateIncomplete` is the date control's own `validity.badInput`. A date
 * control with only some of its parts filled reports the value '', the
 * same as an empty one, so the value alone would save it as undated.
 */
export function validateUpdateForm(form, { dateIncomplete = false } = {}) {
  const errors = new Map();
  if (!String(form.title ?? '').trim()) errors.set('title', 'Enter a title.');
  if (!String(form.body ?? '').trim()) errors.set('body', 'Enter the text of the update.');
  if (dateIncomplete) errors.set('date', 'Enter the full date, or clear the field.');
  // The rule the server and the public page read (shared/update).
  const category = String(form.category ?? '');
  if (category.trim() && !validUpdateCategory(category)) {
    errors.set(
      'category',
      category.trim().length > UPDATE_CATEGORY_MAX
        ? `Use ${UPDATE_CATEGORY_MAX} characters or fewer.`
        : 'Use one line of plain text.',
    );
  }
  return errors;
}

/**
 * Mounted by the list while an update, or the new one, is open. The list
 * owns both listeners, so the panel and the rows read one record. The same
 * instance stays through the move from the create address to the update's
 * own.
 *
 * @param {{ mode: 'create'|'edit', updateId: string|null, updates: object }} props
 */
export default function AdminUpdateEditor({ mode, updateId, updates }) {
  const navigate = useNavigate();
  const call = useAdminApi();
  const reportDeleted = useDeletedRecord();
  const { showToast } = useToast();
  const { features, eventConfig } = useEventConfig();
  const timeZone = eventConfig?.timezone;
  const { rows, ready, error: listenerError, findRow } = updates;
  const formId = useId();
  const categoryListId = useId();
  const row = mode === 'edit' ? findRow(updateId) : null;
  const version = useOpenedVersion(row);
  const { open: openVersion } = version;

  const [form, setForm] = useState(blankUpdateForm);
  // The form as last filled or saved. A difference is an unsaved edit.
  const [savedForm, setSavedForm] = useState(form);
  // A date can have a part missing even when its control value is empty.
  const [dateIncomplete, setDateIncomplete] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [error, setError] = useState(null);
  const [errorTitle, setErrorTitle] = useState(undefined);
  const [status, setStatus] = useState('');
  // The id this form created, once its first save lands. The route then
  // moves to the update's own address. The router keeps this component
  // (the two routes render the same element), and the draft listener may
  // not have reported the new draft yet, so the form stays up rather than
  // saying there is no such update. The hold ends once that row is adopted.
  const [createdId, setCreatedId] = useState(null);
  const newIdRef = useRef(null);
  if (newIdRef.current === null) newIdRef.current = mintUpdateId();
  const id = mode === 'create' ? newIdRef.current : updateId;
  const { action, set: setAction, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline, isCurrentRecord } = useAdminSaveState(null, id);
  const saving = action !== null;
  // The record the form was filled from. It is filled once, and only after
  // BOTH listeners have reported: they report in no fixed order, and a row
  // built before the drafts arrive is the live doc alone, so a form filled
  // from it and saved would replace the unpublished draft with the live
  // values.
  const [adoptedId, setAdoptedId] = useState(null);
  const awaitingCreatedRow = adoptedId === null && createdId === updateId;
  const errorRef = useRef(null);
  const formRef = useRef(null);
  const editConflict = useEditConflict();
  const { adopt } = editConflict;
  // A new update has a record here only after a create whose answer was lost.
  const stored = findRow(id);
  // The action the last save was for, so "Save mine anyway" resumes a publish.
  const lastPublishRef = useRef(false);

  useEffect(() => {
    if (mode !== 'edit' || !ready || !row) return;
    if (adoptedId === updateId) return;
    setAdoptedId(updateId);
    // A create keeps the text the operator just saved. Filling from the
    // listener would replace it. Adoption still happens, so a later delete
    // closes this form the same way it closes any other loaded update.
    if (awaitingCreatedRow) return;
    adopt(row.current);
    openVersion(row);
    const filled = toUpdateForm(row, timeZone);
    setForm(filled);
    setSavedForm(filled);
    setDateIncomplete(false);
    setAttempted(false);
    setFocusRequest(0);
    setError(null);
    setErrorTitle(undefined);
    setStatus('');
  }, [mode, ready, row, updateId, adoptedId, awaitingCreatedRow, timeZone, adopt, openVersion]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  // After a refused save the marks render first, then focus moves to the
  // first one.
  useFocusFirstError(formRef, focusRequest);

  const localErrors = useMemo(() => validateUpdateForm(form, { dateIncomplete }), [form, dateIncomplete]);
  const serverErrors = useMemo(() => {
    const map = new Map();
    for (const segment of error?.fieldErrors ?? []) {
      const field = SERVER_FIELD[segment.field];
      if (field && !map.has(field)) map.set(field, segment.message);
    }
    return map;
  }, [error]);
  const errorFor = (field) => (attempted ? localErrors.get(field) : undefined) ?? serverErrors.get(field);
  // A delete that lands after the form was filled used to leave the form
  // open, and the next save wrote the update back. A create stays open
  // only until the listener reports that draft. Adoption then makes a
  // later delete close the form.
  const missing = mode === 'edit' && ready && !row && (adoptedId === updateId || !awaitingCreatedRow);
  // A record that is gone has nothing to save, so leaving it never asks.
  const unsaved = !missing && (dateIncomplete || Object.keys(form).some((field) => form[field] !== savedForm[field]));
  const localDraft = useEditorDraftRecovery({
    docPath: `cmsUpdates/${mode === 'create' ? 'new' : id}`, revision: row?.current?.updatedAt,
    value: form, baseline: savedForm, dirty: unsaved, enabled: mode === 'create' || Boolean(row),
  });
  const leaveGuard = useUnsavedNavigation(unsaved, {
    blocked: action !== null, onDiscard: localDraft.discard,
  });
  const close = () => leaveGuard.leave(UPDATES_ROOT, { state: { keepScroll: true } });
  useCommandRecent(row?.current?.title);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  async function save({ publish = false } = {}) {
    if (saving) return;
    const dateField = formRef.current?.elements?.namedItem('date');
    const partialDate = dateField?.validity?.badInput === true;
    setDateIncomplete(partialDate);
    // The save controls stay enabled while a field is invalid: pressing one
    // moves the keyboard to the field that stopped it and sends nothing.
    if (validateUpdateForm(form, { dateIncomplete: partialDate }).size > 0) {
      setAttempted(true);
      // The page's own list replaces the server's list of fields. A notice of what was stored stays.
      if (isFieldRefusal(error) && !errorTitle) setError(null);
      setFocusRequest((count) => count + 1);
      return;
    }
    setAttempted(false);
    if (!beginSave(publish ? 'publish' : 'draft')) return;
    lastPublishRef.current = publish;
    setError(null);
    setErrorTitle(undefined);
    setStatus('');
    let stage = 'save';
    const update = toUpdatePayload(form, row, timeZone);
    try {
      const expected = mode === 'edit' || stored ? editConflict.expected(UPDATE_KEYS, update, stored?.current) : undefined;
      // An already-ran save is reported, so the form stays (#1790).
      const saved = await call('cmsSaveUpdate', {
        id,
        update,
        visible: form.visible,
        ...(expected ? { expected } : {}),
      }, { alreadyDone: 'report' });
      if (mode === 'create' && isCurrentRecord()) setCreatedId(id);
      let message = 'Draft saved. It is not live until you publish it.';
      if (isCurrentRecord()) {
        localDraft.saved(form);
        setSavedForm(form);
        adopt(update);
        version.saved(saved?.savedAt);
      }
      if (publish) {
        stage = 'publish';
        const response = await call('cmsPublish', { collection: 'cmsUpdates', docIds: [id], reviewedAt: savedStamp('cmsUpdates', id, saved) }, { alreadyDone: 'unconfirmed' });
        const verdict = summarizePublish(response, 'cmsUpdates', [id], 'updates');
        if (!verdict.ok) throw Object.assign(new Error(verdict.message), { contentPublishResult: true });
        if (isCurrentRecord()) version.published();
        message = 'Published.';
      }
      if (!isCurrentRecord()) return;
      setStatus(message);
      if (mode === 'create') {
        showToast(message, { announce: false });
        navigate(`${UPDATES_ROOT}/${encodeURIComponent(id)}`, { replace: true, state: { keepScroll: true } });
      }
    } catch (err) {
      if (isCurrentRecord()) editConflict.noteLost(err, update);
      if (captureUnconfirmed(err)) return;
      if (!isCurrentRecord()) return;
      if (editConflict.capture(err)) return;
      if (stage === 'publish') {
        setErrorTitle('The draft is saved, and it is not published');
        if (mode === 'create') {
          navigate(`${UPDATES_ROOT}/${encodeURIComponent(id)}`, { replace: true, state: { keepScroll: true } });
        }
      }
      setError(contentError(err, { fallback: stage === 'publish' ? 'Publishing did not finish. Your draft is saved. Try again.' : undefined, labels: { title: 'Title', body: 'Text', publishAt: 'Date', category: 'Category' } }));
    } finally {
      setAction(null);
    }
  }

  async function remove(expected) {
    setAction('delete');
    setError(null);
    setErrorTitle(undefined);
    try {
      const deleted = await call('cmsDeleteUpdate', { id: updateId, expected });
      if (!isCurrentRecord()) return;
      reportDeleted({ ...deleted, collection: 'cmsUpdates', docId: updateId, editorPath: `${UPDATES_ROOT}/${encodeURIComponent(updateId)}` }, UPDATES_ROOT);
    } catch (err) {
      if (!isCurrentRecord()) return;
      if (err?.code === 'stale-confirmation') version.refused();
      setErrorTitle('Could not delete. Try again.');
      setError(contentError(err, { fallback: 'This item could not be deleted. Try again.', labels: { title: 'Title', body: 'Text', publishAt: 'Date', category: 'Category' } }));
    } finally {
      setAction(null);
    }
  }

  if (missing || (mode === 'edit' && adoptedId !== updateId && !awaitingCreatedRow)) {
    return (
      <SidePanel title="Update" onClose={close}>
        {missing ? (
          <AdminEmptyState
            title="No such update"
            description="This update is no longer available. Choose another update."
            action={<Link to={UPDATES_ROOT} className={secondaryButtonClass}>Back to updates</Link>}
          />
        ) : !ready && listenerError ? (
          // A listener failed before both had reported. The form stays closed
          // rather than opening on one revision; the listener retries, and the
          // form opens when both are in.
          <Notice tone="caution" message="This update could not load. Check your connection and try again." />
        ) : <AdminLoadingState recover label="Loading update…" />}
      </SidePanel>
    );
  }

  const latest = stored?.current ?? null;
  function discardMine() {
    const filled = toUpdateForm(stored, timeZone);
    setForm(filled);
    setSavedForm(filled);
    setDateIncomplete(false);
    setAttempted(false);
    adopt(latest);
    openVersion(stored);
  }

  const placement = placementSummary(
    { ...toUpdatePayload(form, row, timeZone), id, visible: form.visible },
    rows.map((other) => other.live),
  );
  const nowhere = nowhereNote(row?.live ?? null, features && !features.updates ? 'written updates are off.' : null);

  return (
    <DraftRecordPanel
      title={mode === 'create' ? 'New update' : form.title.trim() || 'Untitled update'}
      state={mode === 'edit' ? row?.state : null}
      previewTo={mode === 'edit' && features?.updates ? `/updates/${encodeURIComponent(updateId)}?preview=1` : null}
      formId={formId}
      unsaved={unsaved}
      action={action}
      saving={saving}
      status={status}
      error={error}
      errorTitle={errorTitle}
      leaveGuard={leaveGuard}
      onPublish={() => save({ publish: true })}
      onClose={close}
      holdKey={mode === 'edit' ? `cmsUpdates/${updateId}` : null}
    >
      <form
        id={formId}
        ref={formRef}
        noValidate
        className="flex flex-col gap-md"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <AdminPendingSave busy={action === 'draft' || action === 'publish'} to={mode === 'create' ? '/admin/updates' : '.'} unconfirmed={unconfirmedSave} offline={offline} />
        <EditorDraftRecovery draft={localDraft} onRestore={setForm} />
        <ServerErrorSummary error={error} errorRef={errorRef} title={errorTitle} formRef={formRef} />
        <FormErrorSummary formRef={formRef} active={attempted} />
        <EditConflictNotice
          conflict={editConflict.conflict}
          // The date as the form shows it, not a stored timestamp.
          latest={latest && { ...latest, publishAt: dayInZone(latest.publishAt, timeZone) }}
          labels={CONFLICT_LABELS}
          timeZone={timeZone}
          busy={saving}
          onSaveMine={() => {
            editConflict.overrule(latest);
            save({ publish: lastPublishRef.current });
          }}
          onDiscardMine={discardMine}
        />
        {!features || features.updates ? null : (
          <Notice tone="caution" message="Written updates are off, so the site shows no updates page. An operator turns them on from the updates list." />
        )}

        <TextField
          label="Title"
          hint="The headline attendees see above this update."
          value={form.title}
          onChange={(value) => set({ title: value })}
          error={errorFor('title')}
          required
        />
        <TextAreaField
          label="Text"
          hint="The news attendees read on the Updates page."
          rows={8}
          value={form.body}
          onChange={(value) => set({ body: value })}
          error={errorFor('body')}
          required
        />
        <TextField
          label="Date"
          type="date"
          width="sm"
          hint="The date shown to readers. A future date does not delay publishing."
          name="date"
          value={form.date}
          onChange={(value) => set({ date: value })}
          // A partly filled date moves the value from '' to '' and React
          // reports no change, so the input event is read as well.
          onInput={(event) => setDateIncomplete(event.currentTarget.validity?.badInput === true)}
          error={errorFor('date')}
        />
        <TextField
          label="Category"
          hint="An optional topic, such as Travel or Program."
          value={form.category}
          onChange={(value) => set({ category: value })}
          error={errorFor('category')}
          maxLength={UPDATE_CATEGORY_MAX}
          list={categoryListId}
        />
        {/* The categories other updates use, offered as suggestions so
            one topic is spelt one way. */}
        <datalist id={categoryListId}>
          {categoriesIn(rows).map((category) => (
            <option key={category} value={category} />
          ))}
        </datalist>

        <h3 className={panelSectionTitleClass}>Placement</h3>
        <CheckboxField
          label="Pin this update to the top of the list"
          hint="Pinned updates are listed first, under “Pinned”, newest first. Only the one featured update stands above them."
          checked={form.pinned}
          onChange={(value) => set({ pinned: value })}
        />
        <CheckboxField
          label="Feature this update at the head of the list"
          hint="One featured update appears alone under “Featured”, above the whole list. When several are featured, the first in the list’s order leads: a pinned one before one that is not, then the newest. The others keep their usual place."
          checked={form.featured}
          onChange={(value) => set({ featured: value })}
        />
        <p className={`${fieldHintClass} text-pretty`} aria-live="polite">{placement}</p>
        <CheckboxField
          label="Show this update when it is published"
          hint="Include this update on the public site after publishing."
          checked={form.visible}
          onChange={(value) => set({ visible: value })}
        />
      </form>

      {mode === 'edit' ? (
        <div className="mt-md flex flex-col gap-md">
          <section aria-labelledby="update-where" className="flex flex-col gap-xs border-t-admin-hairline border-admin-rule-hairline pt-md">
            <h3 id="update-where" className={panelSectionTitleClass}>Where this update shows</h3>
            {nowhere ? <p className="text-admin-sm text-admin-ink-secondary">{nowhere}</p> : null}
            <ul className="flex list-disc flex-col gap-3xs ps-md text-admin-base">
              <li>The Updates page</li>
              <li>Its own page, at <code className="font-admin-data text-admin-sm wrap-anywhere">/updates/{updateId}</code></li>
            </ul>
            <p className="text-admin-sm text-admin-ink-secondary">Publish to update each of these places.</p>
          </section>
          <section aria-labelledby="update-remove" className="flex flex-col items-start gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md">
            <h3 id="update-remove" className={panelSectionTitleClass}>Delete</h3>
            <DestructiveConfirm
              trigger="Delete this update"
              triggerIcon="delete"
              title={`Delete ${form.title.trim() || 'Untitled update'}`}
              confirmLabel="Delete this update"
              busyLabel="Deleting the update…"
              busy={action === 'delete'}
              disabled={saving}
              consequence="The live update and its draft are removed together. Its version history stays."
              permanence={<RecordRecovery collection="cmsUpdates" docId={id} />}
              seen={version.seen}
              onConfirm={remove}
            />
          </section>
        </div>
      ) : null}
    </DraftRecordPanel>
  );
}
