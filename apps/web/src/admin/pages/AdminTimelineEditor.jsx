// The timeline entry editor (issue #194): create or edit one entry, a past
// edition of the event, through the generic content endpoints, and publish it
// through cmsPublish like every other editor.
//
//   Save draft        → cmsCreateContent (the first save) or cmsUpdateContent
//   Save and publish  → the same save, then cmsPublish for this entry
//   Delete            → cmsDeleteContent, removing live and draft together
//
// The id is minted in the browser once per form. A form creates at most
// once: after the create succeeds, every later save from it is an update on
// the same id, so a publish that fails after a create is retried as an
// update rather than as a second entry or a refusal.
//
import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { useDeletedRecord } from '../deletionUndo.jsx';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import RecordRecovery from '../components/RecordRecovery.jsx';
import { createContent } from '../contentCreate.js';
import { contentError, isFieldRefusal } from '../contentError.js';
import { summarizePublish } from '../publishResult.js';
import { nowhereNote } from '../siteVisibility.js';
import { timelineFields, validateTimelineForm } from '../timelineDoc.js';
import { useCommandRecent } from '../commandMenuRecents.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import EditorDraftRecovery, { useEditorDraftRecovery } from '../components/EditorDraftRecovery.jsx';
import { savedStamp } from '../publishStamps.js';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import {
  CheckboxField,
  DestructiveConfirm,
  Notice,
  ServerErrorSummary,
  TextAreaField,
  TextField,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import DraftRecordPanel, { panelSectionTitleClass } from '../components/DraftRecordPanel.jsx';
import SidePanel from '../components/SidePanel.jsx';
import {
  AdminEmptyState,
  AdminLoadingState,
} from '../components/adminChrome.jsx';
import ImagePicker from '../components/media/ImagePicker.jsx';
import { useOpenedVersion } from '../openedVersion.js';

const COLLECTION = 'cmsTimeline';
const TIMELINE_LIST = '/admin/timeline';

const EMPTY = Object.freeze({ year: '', title: '', description: '', url: '', image: '', alt: '', visible: true });
const FIELD_LABELS = { year: 'Year', title: 'Title', description: 'Description', url: 'Link', image: 'Image', alt: 'Alt text' };

const textOf = (value) => (typeof value === 'string' ? value : '');

function changedTimelineFields(next, previous) {
  const changed = new Set(Object.keys(next).filter((field) => next[field] !== previous[field]));
  if (changed.has('image') || changed.has('alt')) {
    changed.add('image');
    changed.add('alt');
  }
  return changed;
}

function toForm(row) {
  const entry = row?.current ?? {};
  return {
    year: Number.isInteger(entry.year) ? String(entry.year) : textOf(entry.year),
    title: textOf(entry.title),
    description: textOf(entry.description),
    url: textOf(entry.url),
    image: textOf(entry.image),
    alt: textOf(entry.alt),
    visible: entry.visible !== false,
  };
}

/** A new id for a new entry: the browser's own UUID. */
function mintId() {
  return globalThis.crypto.randomUUID();
}

/**
 * Mounted by the list while an entry, or the new one, is open. The list
 * owns both listeners, so the panel and the rows read one record. The same
 * instance stays through the move from the create address to the entry's
 * own.
 *
 * @param {{ mode: 'create'|'edit', entryId: string|null, timeline: object }} props
 */
export default function AdminTimelineEditor({ mode, entryId, timeline }) {
  const navigate = useNavigate();
  const call = useAdminApi();
  const reportDeleted = useDeletedRecord();
  const { showToast } = useToast();
  const { ready, error: listenerError, findRow } = timeline;
  const formId = useId();
  const [{ form, savedForm }, setEditor] = useState({ form: EMPTY, savedForm: EMPTY });
  // Minted once per form, on the first render in create mode.
  const [newId] = useState(() => (mode === 'create' ? mintId() : null));
  // The id this form created, once it has. From then on it only updates.
  const [createdId, setCreatedId] = useState(null);
  const [attempted, setAttempted] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [error, setError] = useState(null);
  const [errorTitle, setErrorTitle] = useState(undefined);
  const [status, setStatus] = useState('');
  const errorRef = useRef(null);
  const formRef = useRef(null);
  const adoptedRef = useRef(null);
  const observedRef = useRef(null);
  const editConflict = useEditConflict();
  const { adopt, merge, unsure } = editConflict;
  const lastPublishRef = useRef(false);
  const editorRef = useRef(null);
  editorRef.current = { form, savedForm, conflict: editConflict.conflict };

  const creating = mode === 'create' && !createdId;
  const docId = mode === 'edit' ? entryId : (createdId ?? newId);
  const row = mode === 'edit' || createdId ? findRow(docId) : null;
  const version = useOpenedVersion(row);
  const { open: openVersion } = version;
  const { action, set: setAction, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline, isCurrentRecord } = useAdminSaveState(null, docId);
  const saving = action !== null;

  // Start from the merged row and keep untouched fields current as the
  // listeners report newer values.
  useEffect(() => {
    if (mode !== 'edit' || !ready || !row || (adoptedRef.current === docId && saving)) return;
    const incoming = toForm(row);
    const observed = observedRef.current;
    observedRef.current = incoming;
    if (adoptedRef.current === docId) {
      // An unrelated snapshot can precede the echo of our latest save.
      const changed = changedTimelineFields(incoming, observed);
      if (!changed.size) return;
      // A field the person has not touched shows the newer value, so this
      // form has now opened that value.
      const shown = editorRef.current;
      const edited = changedTimelineFields(shown.form, shown.savedForm);
      const taken = [...changed].filter((field) => !edited.has(field) && !unsure(field));
      if (taken.length > 0 && !shown.conflict) {
        merge(Object.fromEntries(taken.map((field) => [field, row.current[field]])));
      }
      setEditor((current) => {
        const edited = changedTimelineFields(current.form, current.savedForm);
        const nextForm = { ...current.form };
        const nextSaved = { ...current.savedForm };
        for (const field of changed) {
          if (!edited.has(field) && !unsure(field)) nextForm[field] = incoming[field];
          nextSaved[field] = incoming[field];
        }
        return { form: nextForm, savedForm: nextSaved };
      });
      return;
    }
    adoptedRef.current = docId;
    adopt(row.current);
    openVersion(row);
    setEditor({ form: incoming, savedForm: incoming });
    setAttempted(false);
    setError(null);
    setErrorTitle(undefined);
    setStatus('');
  }, [mode, docId, ready, row, saving, adopt, merge, openVersion, unsure]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useFocusFirstError(formRef, focusRequest);

  const localErrors = useMemo(() => validateTimelineForm(form), [form]);
  const serverErrors = useMemo(() => {
    const map = new Map();
    for (const segment of error?.fieldErrors ?? []) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [error]);
  // A field's own check shows only after a save attempt.
  const errorFor = (field) => (attempted ? localErrors.get(field) : undefined) ?? serverErrors.get(field);
  const editedFields = changedTimelineFields(form, savedForm);
  const missing = mode === 'edit' && createdId !== docId && ready && !row;
  // A record that is gone has nothing to save, so leaving it never asks.
  const unsaved = !missing && editedFields.size > 0;
  const localDraft = useEditorDraftRecovery({
    docPath: `cmsTimeline/${creating ? 'new' : docId}`, revision: row?.current?.updatedAt,
    value: form, baseline: savedForm, dirty: unsaved, enabled: creating || adoptedRef.current === docId,
  });
  const leaveGuard = useUnsavedNavigation(unsaved, {
    blocked: action !== null, onDiscard: localDraft.discard,
  });
  const close = () => leaveGuard.leave(TIMELINE_LIST, { state: { keepScroll: true } });
  useCommandRecent(row?.current?.title);
  const setForm = (update) => setEditor((current) => ({ ...current, form: update(current.form) }));
  const set = (field, value) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  async function save({ publish = false } = {}) {
    if (saving) return;
    // The submit control stays enabled while a field is invalid (#219): a
    // press moves the operator to the field that stopped the save, and
    // sends nothing.
    if (localErrors.size > 0) {
      setAttempted(true);
      // The page's own list replaces the server's list of fields. A notice of what was stored stays.
      if (isFieldRefusal(error) && !errorTitle) setError(null);
      setFocusRequest((count) => count + 1);
      return;
    }
    if (!beginSave(publish ? 'publish' : 'draft')) return;
    setAttempted(false);
    lastPublishRef.current = publish;
    setError(null);
    setErrorTitle(undefined);
    setStatus('');
    const values = timelineFields(form);
    const fields = creating ? values : Object.fromEntries(
      Object.entries(values).filter(([field]) => editedFields.has(field) || editConflict.unsure(field)),
    );
    const body = { collection: COLLECTION, docId, fields };
    if (creating || editedFields.has('visible') || editConflict.unsure('visible')) body.visible = form.visible;
    const sent = { ...fields, ...('visible' in body ? { visible: body.visible } : {}) };
    let stage = 'save';
    try {
      let saved;
      if (creating) {
        saved = await createContent(call, body, editConflict.expected(Object.keys(sent), sent));
        // Created: this form never creates again.
        if (isCurrentRecord()) {
          adoptedRef.current = docId;
          observedRef.current = form;
          setCreatedId(docId);
        }
      } else {
        editConflict.refuseReverts(sent, row?.current);
        const expected = Object.keys(sent).length ? editConflict.expected(Object.keys(sent), sent, row?.current) : undefined;
        saved = await call('cmsUpdateContent', { ...body, ...(expected ? { expected } : {}) }, { alreadyDone: 'unconfirmed' });
      }
      if (isCurrentRecord()) {
        if (creating) adopt(sent);
        else {
          merge(sent);
          editConflict.clear();
        }
        version.saved(saved?.savedAt);
        localDraft.saved(form);
        setEditor((current) => ({ ...current, savedForm: form }));
      }
      let message = 'Draft saved. It is not live until you publish it.';
      if (publish) {
        stage = 'publish';
        const response = await call('cmsPublish', { collection: COLLECTION, docIds: [docId], reviewedAt: savedStamp(COLLECTION, docId, saved) }, { alreadyDone: 'unconfirmed' });
        const verdict = summarizePublish(response, COLLECTION, [docId], 'timeline entries');
        if (!verdict.ok) throw Object.assign(new Error(verdict.message), { contentPublishResult: true });
        if (isCurrentRecord()) version.published();
        message = 'Published.';
      }
      if (!isCurrentRecord()) return;
      setStatus(message);
      if (mode === 'create') {
        showToast(message, { announce: false });
        navigate(`${TIMELINE_LIST}/${encodeURIComponent(docId)}`, { replace: true, state: { keepScroll: true } });
      }
    } catch (err) {
      if (isCurrentRecord()) editConflict.noteLost(err, { ...fields, ...('visible' in body ? { visible: body.visible } : {}) });
      if (captureUnconfirmed(err)) return;
      if (!isCurrentRecord()) return;
      if (editConflict.capture(err)) {
        // The record is there, so this form updates it from now on.
        if (creating) {
          adoptedRef.current = docId;
          observedRef.current = form;
          setCreatedId(docId);
        }
        return;
      }
      if (stage === 'publish') setErrorTitle('The draft is saved, and it is not published');
      setError(contentError(err, { fallback: stage === 'publish' ? 'Publishing did not finish. Your draft is saved. Try again.' : undefined, labels: FIELD_LABELS }));
    } finally {
      setAction(null);
    }
  }

  async function remove(expected) {
    setAction('delete');
    setError(null);
    setErrorTitle(undefined);
    try {
      const deleted = await call('cmsDeleteContent', { collection: COLLECTION, docId, expected });
      if (!isCurrentRecord()) return;
      reportDeleted({ ...deleted, collection: COLLECTION, docId, editorPath: `${TIMELINE_LIST}/${encodeURIComponent(docId)}` }, TIMELINE_LIST);
    } catch (err) {
      if (!isCurrentRecord()) return;
      if (err?.code === 'stale-confirmation') version.refused();
      setErrorTitle('Could not delete. Try again.');
      setError(contentError(err, { fallback: 'This item could not be deleted. Try again.', labels: FIELD_LABELS }));
    } finally {
      setAction(null);
    }
  }

  if (missing || (mode === 'edit' && adoptedRef.current !== docId)) {
    return (
      <SidePanel title="Timeline entry" onClose={close}>
        {missing ? (
          <AdminEmptyState
            title="No such entry"
            description="That entry does not exist. It may have been deleted."
            action={<Link to={TIMELINE_LIST} className={secondaryButtonClass}>Open the timeline list</Link>}
          />
        ) : !ready && listenerError ? (
          // A listener failed before both had reported. The form stays closed
          // rather than opening on one revision; the listener retries, and the
          // form opens when both are in.
          <Notice tone="caution" message="This entry could not load. Check your connection and try again." />
        ) : <AdminLoadingState recover label="Loading entry…" />}
      </SidePanel>
    );
  }

  const nowhere = nowhereNote(row?.live ?? null);

  return (
    <DraftRecordPanel
      holdKey={creating ? null : `${COLLECTION}/${docId}`}
      title={creating ? 'New entry' : form.title.trim() || 'Untitled entry'}
      state={!creating && row ? row.state : null}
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
    >
      <form
        id={formId}
        ref={formRef}
        className="flex flex-col gap-md"
        noValidate
        onSubmit={(event) => { event.preventDefault(); save(); }}
      >
        <AdminPendingSave busy={action === 'draft' || action === 'publish'} to={mode === 'create' ? '/admin/timeline' : '.'} unconfirmed={unconfirmedSave} offline={offline} />
        <EditorDraftRecovery draft={localDraft} onRestore={(restored) => setForm(() => restored)} />
        <ServerErrorSummary error={error} errorRef={errorRef} title={errorTitle} formRef={formRef} />
        <FormErrorSummary formRef={formRef} active={attempted} />
        <EditConflictNotice
          conflict={editConflict.conflict}
          latest={row?.current}
          labels={FIELD_LABELS}
          busy={saving}
          onSaveMine={() => {
            editConflict.overrule(row?.current);
            save({ publish: lastPublishRef.current });
          }}
          onDiscardMine={() => {
            const latest = toForm(row);
            observedRef.current = latest;
            setEditor({ form: latest, savedForm: latest });
            adopt(row?.current);
            openVersion(row);
          }}
        />
        {creating ? <p className="text-admin-sm text-admin-ink-secondary">An entry describes one past edition.</p> : null}

        <TextField
          label="Year"
          width="xs"
          hint="The year of this past event."
          inputMode="numeric"
          autoComplete="off"
          value={form.year}
          onChange={(value) => set('year', value)}
          error={errorFor('year')}
          className="tabular-nums"
          required
        />
        <TextField
          label="Title"
          hint="What made this event memorable?"
          value={form.title}
          onChange={(value) => set('title', value)}
          error={errorFor('title')}
          required
        />
        <TextAreaField
          label="Description"
          hint="One or two sentences about this event."
          rows={3}
          value={form.description}
          onChange={(value) => set('description', value)}
          error={errorFor('description')}
        />
        <TextField
          label="Link"
          hint="Make the title a link. Enter a full HTTPS address or an internal path like /schedule."
          inputMode="url"
          value={form.url}
          onChange={(value) => set('url', value)}
          error={errorFor('url')}
        />
        <ImagePicker
          label="Image"
          hint="Choose a photo or illustration for this edition from the media library."
          value={form.image}
          onChange={(value) => set('image', value)}
          onSelectionChange={(value, libraryAlt) => {
            set('image', value);
            setForm((current) => ({ ...current, alt: libraryAlt }));
          }}
          error={errorFor('image')}
        />
        {form.image ? (
          <TextField
            label="Alt text"
            hint="Describe the image for someone who cannot see it."
            value={form.alt}
            onChange={(value) => set('alt', value)}
            error={errorFor('alt')}
            required
          />
        ) : null}
        <CheckboxField
          label="Show this entry when it is published"
          hint="Include this past event in the public timeline after publishing."
          checked={form.visible}
          onChange={(value) => set('visible', value)}
        />
      </form>

      <div className="mt-md flex flex-col gap-md">
        <section aria-labelledby="entry-where" className="flex flex-col gap-xs border-t-admin-hairline border-admin-rule-hairline pt-md">
          <h3 id="entry-where" className={panelSectionTitleClass}>Where this entry shows</h3>
          {nowhere ? <p className="text-admin-sm text-admin-ink-secondary">{nowhere}</p> : null}
          <ul className="flex list-disc flex-col gap-3xs ps-md text-admin-base">
            <li>Timeline blocks on your pages</li>
            <li>The History section on Home, when that section is present</li>
          </ul>
          <p className="text-admin-sm text-admin-ink-secondary">Publish to update each of these places.</p>
        </section>
        {!creating ? (
          <section aria-labelledby="entry-remove" className="flex flex-col items-start gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md">
            <h3 id="entry-remove" className={panelSectionTitleClass}>Delete</h3>
            <DestructiveConfirm
              trigger="Delete this entry"
              triggerIcon="delete"
              title={`Delete ${form.title.trim() || 'Untitled entry'}`}
              confirmLabel="Delete this entry"
              busyLabel="Deleting the entry…"
              busy={action === 'delete'}
              disabled={saving}
              consequence="The live entry and its draft are removed together. Its version history stays."
              permanence={<RecordRecovery collection="cmsTimeline" docId={docId} />}
              seen={version.seen}
              onConfirm={remove}
            />
          </section>
        ) : null}
      </div>
    </DraftRecordPanel>
  );
}
