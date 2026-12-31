import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { isFieldRefusal, withFieldNames } from '../contentError.js';
import { plannerError } from '../plannerErrors.js';
import '../plannerFields.css';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import Switch from '../components/Switch.jsx';
// The organization editor (issue #192): create or edit one cmsOrganizations
// record through the generic content endpoints, and publish it through
// cmsPublish like every other editor.
//
//   Save draft        → cmsCreateContent (the first save) or cmsUpdateContent
//   Save and publish  → the same save, then cmsPublish for this record
//   Delete            → cmsDeleteContent, removing live and draft together
//
// The editor is a side panel over the organizations list. Below the form, a
// saved organization lists its representatives and any
// edit one of them sent for review (issue #334,
// components/OrganizationRepresentatives.jsx). It sits outside the form, so
// adding a representative never saves the organization.
//
// The page address is the document id, set once from the name. A form
// creates at most once: as soon as the create succeeds the page moves to
// the record's own address, and every later save from it is an update, so a
// publish that fails after a create is retried as an update rather than
// meeting the "address in use" refusal about its own record.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { useDeletedRecord } from '../deletionUndo.jsx';
import RecordRecovery from '../components/RecordRecovery.jsx';
import { summarizePublish } from '../publishResult.js';
import { nowhereNote } from '../siteVisibility.js';
import {
  nextOrganizationOrder,
  organizationFields,
  organizationSlugFromName,
  tiersInUse,
  validateOrganizationForm,
} from '../organizationDoc.js';
import { useCommandRecent } from '../commandMenuRecents.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import EditorDraftRecovery, { useEditorDraftRecovery } from '../components/EditorDraftRecovery.jsx';
import { savedStamp } from '../publishStamps.js';
import { toMillis } from '../publishRunWords.js';
import OrganizationRepresentatives from '../components/OrganizationRepresentatives.jsx';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import ImagePicker from '../components/media/ImagePicker.jsx';
import SidePanel from '../components/SidePanel.jsx';
import DraftRecordPanel, { panelSectionTitleClass } from '../components/DraftRecordPanel.jsx';
import {
  DestructiveConfirm,
  Notice,
  ServerErrorSummary,
  TextAreaField,
  TextField,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import {
  AdminEmptyState,
  AdminLoadingState,
} from '../components/adminChrome.jsx';
import { useOpenedVersion } from '../openedVersion.js';

const COLLECTION = 'cmsOrganizations';
const ORGANIZATIONS_LIST = '/admin/organizations';

const EMPTY = Object.freeze({
  slug: '',
  name: '',
  tier: '',
  order: '',
  logoPath: '',
  url: '',
  description: '',
  visible: true,
});

const CONFLICT_LABELS = Object.freeze({
  name: 'Name', logoPath: 'Logo', description: 'Description', url: 'Website', tier: 'Tier',
});

const textOf = (value) => (typeof value === 'string' ? value : '');

function toForm(row) {
  const organization = row?.current ?? {};
  return {
    slug: row?.id ?? '',
    name: textOf(organization.name),
    tier: textOf(organization.tier),
    order: Number.isFinite(organization.order) ? String(organization.order) : '',
    logoPath: textOf(organization.logoPath),
    url: textOf(organization.url),
    description: textOf(organization.description),
    visible: organization.visible !== false,
  };
}

/** The public places this organization appears (direction: "Where this shows"). */
function WhereThisShows({ docId, live }) {
  const { features } = useEventConfig();
  const nowhere = nowhereNote(live, features && !features.sponsors
    ? 'the sponsor list is off. An operator can turn it on from the organizations list.' : null);
  return (
    <section aria-labelledby="organization-where" className="flex flex-col gap-xs border-t-admin-hairline border-admin-rule-hairline pt-md">
      <h3 id="organization-where" className={panelSectionTitleClass}>Where this organization shows</h3>
      {nowhere ? <p className="text-admin-sm text-admin-ink-secondary">{nowhere}</p> : null}
      <ul className="flex list-disc flex-col gap-3xs ps-md text-admin-base">
        <li>The sponsors page, with its tier</li>
        <li>The sponsors section on Home, when Home has one</li>
        <li>Its own page, at <code className="font-admin-data text-admin-sm wrap-anywhere">/sponsors/{docId}</code></li>
      </ul>
      <p className="text-admin-sm text-admin-ink-secondary">Publish to update each of these places.</p>
    </section>
  );
}

/**
 * Mounted by the list while an organization, or the new one, is open. The
 * list owns both listeners, so the panel and the rows read one record.
 *
 * @param {{ mode: 'create'|'edit', organizationId: string|null, organizations: object, representatives: object }} props
 */
export default function AdminOrganizationEditor({ mode, organizationId, organizations, representatives }) {
  const navigate = useNavigate();
  const call = useAdminApi();
  const reportDeleted = useDeletedRecord();
  const { showToast } = useToast();
  const { rows, loading, ready, error: listenerError, findRow } = organizations;
  const formId = useId();
  const [{ form, savedForm }, setEditor] = useState({ form: EMPTY, savedForm: EMPTY });
  const [slugTouched, setSlugTouched] = useState(false);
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
  const orderDefaultedRef = useRef(false);
  const tierListId = useId();
  const editConflict = useEditConflict();
  const { adopt, merge, unsure } = editConflict;
  const lastPublishRef = useRef(false);
  const editorRef = useRef(null);
  editorRef.current = { form, savedForm, conflict: editConflict.conflict };

  const creating = mode === 'create' && !createdId;
  const docId = mode === 'edit' ? organizationId : createdId;
  const row = docId ? findRow(docId) : null;
  const version = useOpenedVersion(row);
  const { open: openVersion } = version;
  // Keep the creation lock through the edit route that creation opens.
  const saveScope = docId === createdId ? null : docId;
  const { action, set: setAction, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline, isCurrentRecord } = useAdminSaveState(null, saveScope);
  // A new organization's id is its address, so a second create after a lost answer could make a second organization.
  const held = creating && unconfirmedSave;
  const saving = action !== null || held;

  // Each record is adopted only after BOTH listeners have reported:
  // a row built before the drafts arrive is the live doc alone, and a form
  // filled from it and saved would replace the unpublished draft.
  useEffect(() => {
    if (mode !== 'edit' || !ready || !row || (adoptedRef.current === docId && saving)) return;
    const incoming = toForm(row);
    const observed = observedRef.current;
    observedRef.current = incoming;
    if (adoptedRef.current === docId) {
      // An unrelated snapshot can arrive before the echo of our own save.
      // Only values that changed on the listener can replace our baseline.
      const changed = Object.keys(incoming).filter((field) => incoming[field] !== observed[field]);
      if (changed.length === 0) return;
      // A field the person has not touched shows the newer value, so this
      // form has now opened that value.
      const shown = editorRef.current;
      const taken = changed.filter((field) => shown.form[field] === shown.savedForm[field] && !unsure(field));
      if (taken.length > 0 && !shown.conflict) {
        merge(Object.fromEntries(taken.map((field) => [field, row.current[field]])));
      }
      setEditor((current) => {
        const next = { ...current.form };
        const baseline = { ...current.savedForm };
        for (const field of changed) {
          if (next[field] === baseline[field] && !unsure(field)) next[field] = incoming[field];
          baseline[field] = incoming[field];
        }
        return { form: next, savedForm: baseline };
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

  // A new organization joins the end of the wall unless the operator says
  // otherwise.
  useEffect(() => {
    if (mode !== 'create' || loading || orderDefaultedRef.current) return;
    orderDefaultedRef.current = true;
    setEditor((current) => (current.form.order === ''
      // The default is not an edit, so it joins the saved form too.
      ? {
        form: { ...current.form, order: String(nextOrganizationOrder(rows)) },
        savedForm: { ...current.savedForm, order: String(nextOrganizationOrder(rows)) },
      }
      : current));
  }, [mode, loading, rows]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useFocusFirstError(formRef, focusRequest);

  const localErrors = useMemo(
    () => validateOrganizationForm(form, {
      mode: creating ? 'create' : 'edit',
      takenIds: rows.map((candidate) => candidate.id),
    }),
    [form, creating, rows],
  );
  const serverErrors = useMemo(() => {
    const map = new Map();
    for (const segment of error?.fieldErrors ?? []) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [error]);
  // A field's own check shows only after a save attempt.
  const errorFor = (field) => (attempted ? localErrors.get(field) : undefined) ?? serverErrors.get(field);
  const formFields = organizationFields(form);
  const savedFields = organizationFields(savedForm);
  const isUnsaved = (field) => formFields[field] !== savedFields[field];
  const visibilityChanged = form.visible !== savedForm.visible;
  // A record that a teammate deleted has nothing left to save, so the panel
  // closes without a question.
  const missing = mode === 'edit' && createdId !== docId && ready && !row;
  const unsaved = !missing && (visibilityChanged || Object.keys(formFields).some(isUnsaved) || (creating && form.slug !== savedForm.slug));
  const localDraft = useEditorDraftRecovery({
    docPath: `cmsOrganizations/${docId ?? 'new'}`, revision: row?.current?.updatedAt,
    value: form, baseline: savedForm, dirty: unsaved, enabled: creating || adoptedRef.current === docId,
  });
  const leaveGuard = useUnsavedNavigation(unsaved, {
    blocked: action !== null, onDiscard: localDraft.discard,
  });
  const close = () => leaveGuard.leave(ORGANIZATIONS_LIST, { state: { keepScroll: true } });
  useCommandRecent(mode === 'edit' ? row?.current?.name : null);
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
    // The server merges onto the latest draft. The sponsors list owns order.
    const fields = creating ? formFields : Object.fromEntries(
      Object.entries(formFields).filter(([field, value]) => field !== 'order' && (value !== savedFields[field] || editConflict.unsure(field))),
    );
    const body = { collection: COLLECTION, fields };
    if (creating || visibilityChanged || editConflict.unsure('visible')) body.visible = form.visible;
    const sent = { ...fields, ...('visible' in body ? { visible: body.visible } : {}) };
    let stage = 'save';
    try {
      let id = docId;
      let saved;
      if (creating) {
        id = form.slug;
        saved = await call('cmsCreateContent', { ...body, docId: id }, { alreadyDone: 'unconfirmed' });
        if (isCurrentRecord()) adopt(sent);
        // Created: this form never creates again, and the page moves to the
        // record's own address before the publish runs.
        if (isCurrentRecord()) {
          adoptedRef.current = id;
          observedRef.current = form;
          setCreatedId(id);
          localDraft.saved(form);
          setEditor((current) => ({ ...current, savedForm: form }));
          navigate(`${ORGANIZATIONS_LIST}/${encodeURIComponent(id)}`, { replace: true, state: { keepScroll: true } });
        }
      } else {
        editConflict.refuseReverts(sent, row?.current);
        const expected = Object.keys(sent).length ? editConflict.expected(Object.keys(sent), sent, row?.current) : undefined;
        saved = await call('cmsUpdateContent', { ...body, docId: id, ...(expected ? { expected } : {}) }, { alreadyDone: 'unconfirmed' });
        if (isCurrentRecord()) {
          merge(sent);
          editConflict.clear();
        }
        const savedChanges = Object.fromEntries(Object.keys(fields).map((field) => [field, form[field]]));
        if ('visible' in body) savedChanges.visible = body.visible;
        if (isCurrentRecord()) setEditor((current) => ({ ...current, savedForm: { ...current.savedForm, ...savedChanges } }));
      }
      if (isCurrentRecord()) version.saved(saved.savedAt);
      let message = 'Draft saved. It is not live until you publish it.';
      if (publish) {
        stage = 'publish';
        const response = await call('cmsPublish', { collection: COLLECTION, docIds: [id], reviewedAt: savedStamp(COLLECTION, id, saved) }, { alreadyDone: 'unconfirmed' });
        const verdict = summarizePublish(response, COLLECTION, [id], 'organizations');
        if (!verdict.ok) throw new Error(verdict.message);
        if (isCurrentRecord()) version.published();
        message = verdict.message;
      }
      if (!isCurrentRecord()) return;
      setStatus(message);
      if (creating) showToast(publish ? message : 'Organization draft saved.', { announce: false });
    } catch (err) {
      if (!creating && isCurrentRecord() && stage === 'save') {
        editConflict.noteLost(err, sent);
      }
      if (captureUnconfirmed(err)) return;
      if (!isCurrentRecord()) return;
      if (editConflict.capture(err)) return;
      if (stage === 'publish') setErrorTitle('The draft is saved, and it is not published');
      setError(plannerError(withFieldNames(err, CONFLICT_LABELS)));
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
      reportDeleted({ ...deleted, collection: COLLECTION, docId, editorPath: `${ORGANIZATIONS_LIST}/${encodeURIComponent(docId)}` }, ORGANIZATIONS_LIST);
    } catch (err) {
      if (!isCurrentRecord()) return;
      if (err?.code === 'stale-confirmation') version.refused();
      setErrorTitle('The organization was not deleted');
      setError(plannerError(withFieldNames(err, CONFLICT_LABELS)));
    } finally {
      setAction(null);
    }
  }

  if (mode === 'edit' && createdId !== docId && !ready) {
    // A listener failed before both had reported. The form stays closed
    // rather than opening on one revision; the listener retries, and the
    // form opens when both are in.
    return (
      <SidePanel title="Organization" onClose={close}>
        {listenerError
          ? <Notice tone="caution" message="The organization did not load. Reconnecting…" />
          : <AdminLoadingState recover label="Loading organization…" />}
      </SidePanel>
    );
  }
  if (missing) {
    return (
      <SidePanel title="Organization" onClose={close}>
        <AdminEmptyState
          title="No such organization"
          description="That organization may have been deleted. Close this panel to choose another."
          action={<Link to={ORGANIZATIONS_LIST} className={secondaryButtonClass}>Back to organizations</Link>}
        />
      </SidePanel>
    );
  }

  if (mode === 'edit' && adoptedRef.current !== docId) {
    return <SidePanel title="Organization" onClose={close}><AdminLoadingState recover label="Loading organization…" /></SidePanel>;
  }

  const tiers = tiersInUse(rows);

  // Applied text is already in the draft. Keep any typing since Apply began.
  const adoptApplied = (fields) => {
    // The next save expects the applied values even if the listener already
    // showed them under new typing. A different newer value stays protected.
    const shown = editorRef.current;
    merge(Object.fromEntries(Object.entries(fields).filter(([field, value]) => (
      Object.hasOwn(EMPTY, field) && (shown.savedForm[field] === savedForm[field] || shown.savedForm[field] === textOf(value))
    ))));
    setEditor((current) => {
      const next = { ...current.form };
      const baseline = { ...current.savedForm };
      for (const [field, value] of Object.entries(fields)) {
        if (!Object.hasOwn(EMPTY, field) || baseline[field] !== savedForm[field]) continue;
        if (next[field] === form[field]) next[field] = textOf(value);
        baseline[field] = textOf(value);
      }
      return { form: next, savedForm: baseline };
    });
  };

  return (
    <DraftRecordPanel
      holdKey={creating ? null : `${COLLECTION}/${docId}`}
      title={creating ? 'New organization' : form.name || 'Unnamed organization'}
      state={!creating && row ? row.state : null}
      previewTo={creating ? null : `/sponsors/${encodeURIComponent(docId)}?preview=1`}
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
        <AdminPendingSave busy={action === 'draft' || action === 'publish'} to={creating ? '/admin/organizations' : '.'} unconfirmed={unconfirmedSave} offline={offline} startOver={held ? 'reload this page' : undefined} />
        <EditorDraftRecovery draft={localDraft} onRestore={(restored) => setForm(() => restored)} />
        <ServerErrorSummary error={error} errorRef={errorRef} title={errorTitle} formRef={formRef} />
        <FormErrorSummary formRef={formRef} active={attempted} />
        <EditConflictNotice
          conflict={editConflict.conflict}
          latest={row?.current}
          labels={CONFLICT_LABELS}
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

        <TextField
          label="Name"
          autoCapitalize="words"
          value={form.name}
          onChange={(value) => {
            set('name', value);
            if (creating && !slugTouched) {
              setForm((current) => ({ ...current, slug: organizationSlugFromName(value) }));
            }
          }}
          error={errorFor('name')}
          required
        />
        {creating ? (
          <TextField
            label="Page address"
            hint="The end of this organization’s page link. It is fixed after the first save."
            value={form.slug}
            onChange={(value) => {
              setSlugTouched(true);
              set('slug', value);
            }}
            error={errorFor('slug')}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            className="font-admin-data"
            required
          />
        ) : null}
        <ImagePicker
          label="Logo"
          hint="Shown on the sponsors page and on the organization’s own page."
          folder="cms-images"
          value={form.logoPath}
          onChange={(value) => set('logoPath', value)}
          error={errorFor('logoPath')}
        />
        <TextAreaField
          label="Description"
          hint="One or two sentences on what this organization supports."
          rows={3}
          value={form.description}
          onChange={(value) => set('description', value)}
          error={errorFor('description')}
        />
        <TextField
          label="Website"
          type="url"
          value={form.url}
          onChange={(value) => set('url', value)}
          error={errorFor('url')}
        />
        <div>
          <TextField
            label="Tier"
            hint="Organizations with the same tier show together."
            value={form.tier}
            onChange={(value) => set('tier', value)}
            error={errorFor('tier')}
            list={tiers.length > 0 ? tierListId : undefined}
          />
          {tiers.length > 0 ? (
            <datalist id={tierListId}>
              {tiers.map((tier) => <option key={tier} value={tier} />)}
            </datalist>
          ) : null}
        </div>
        <Switch
          label="Show on the sponsors page"
          hint="Include this organization on the public sponsors page after publishing."
          checked={form.visible}
          onChange={(value) => set('visible', value)}
        />
      </form>

      {!creating && docId ? (
        <div className="mt-md flex flex-col gap-md">
          {representatives.ready || representatives.error ? (
            <OrganizationRepresentatives
              key={docId}
              organizationId={docId}
              current={row?.current ?? null}
              draftSavedAt={toMillis(row?.draft?.updatedAt)}
              grants={representatives.grantsFor(docId)}
              request={representatives.requestFor(docId)}
              listenerError={representatives.error}
              listenerReady={representatives.ready}
              listenerServerRead={representatives.lastServerRead}
              listenerStale={representatives.stale}
              isUnsaved={isUnsaved}
              onApplied={adoptApplied}
            />
          ) : null}
          <WhereThisShows docId={docId} live={row?.live ?? null} />
          <section aria-labelledby="organization-remove" className="flex flex-col items-start gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md">
            <h3 id="organization-remove" className={panelSectionTitleClass}>Delete</h3>
            <DestructiveConfirm
              trigger="Delete this organization"
              triggerIcon="delete"
              title={`Delete ${form.name || 'Unnamed organization'}`}
              confirmLabel="Delete this organization"
              busyLabel="Deleting the organization…"
              busy={action === 'delete'}
              disabled={saving}
              consequence="The live organization and its draft are removed. Its page address is free again. The logo stays in the media library. Its representatives lose access, and an edit waiting for review is removed."
              permanence={<RecordRecovery collection="cmsOrganizations" docId={docId} />}
              seen={version.seen}
              onConfirm={remove}
            />
          </section>
        </div>
      ) : null}
    </DraftRecordPanel>
  );
}
