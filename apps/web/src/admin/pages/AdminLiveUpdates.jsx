// Live updates admin form (issue #28) — compose,
// edit, and delete entries in the `live_updates` feed. Wired to
// saveLiveUpdate/deleteLiveUpdate; no draft/publish step, unlike the CMS
// tabs — a save here is live immediately (spec: admin-form authored, no
// Slack ingestion, no two-revision model).
//
// Issue #200: each entry has a category (optional, one short line) and an
// audience. The audience is enforced by firestore.rules, not by the card,
// so the field says who can read the entry, not who sees it first. A row
// saved before the audience field existed has none, and the rules show it
// to admins only: the list names it, and saving it again gives it one.
import { useEffect, useMemo, useRef, useState } from 'react';
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import { isServerDelivery, readStamp } from '../adminWriteClock.js';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { subscribeAdminCollection } from '../adminSource.js';
import { formatPublishedAt, toDate } from '../versionHistory.js';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import {
  Notice,
  Panel,
  CheckboxField,
  ServerErrorSummary,
  SelectField,
  TextAreaField,
  TextField,
  DestructiveConfirm,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import FeatureSwitch from '../components/FeatureSwitch.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  IDENTIFIERS_PENDING,
  StatusBadge,
} from '../components/adminChrome.jsx';
import { UPDATE_CATEGORY_MAX } from 'shared/update';
import '../operationRecovery.css';
import BusyLabel from '../../components/BusyLabel.jsx';
import { DELETED_EDIT_NOTICE, EditConflictNotice, openedValues, useEditConflict } from '../editConflict.jsx';
import { EditHold } from '../editHold.jsx';
import SavedUndo from '../savedUndo.jsx';
import AdminIconControl from '../components/AdminIconControl.jsx';

const EMPTY_FORM = { message: '', pinned: false, category: '', audience: 'everyone' };
const SAVED_KEYS = ['message', 'pinned', 'category', 'audience'];
const FIELD_LABELS = { message: 'Message', pinned: 'Pinned', category: 'Category', audience: 'Who can read it' };

/** The audience choices, widest first, and the badge word each row shows. */
const AUDIENCE_OPTIONS = [
  { value: 'everyone', label: 'Everyone, signed in or not' },
  { value: 'attendees', label: 'Approved attendees and speakers' },
  { value: 'speakers', label: 'Speakers only' },
];
const AUDIENCE_BADGE = { everyone: 'For everyone', attendees: 'For attendees', speakers: 'For speakers' };

function audienceBadge(audience) {
  return Object.hasOwn(AUDIENCE_BADGE, audience ?? '') ? AUDIENCE_BADGE[audience] : null;
}

function formOf(row) {
  return {
    message: row.message ?? '',
    pinned: row.pinned === true,
    category: typeof row.category === 'string' ? row.category : '',
    // A row with no audience (saved before #200) opens on Everyone, what
    // it meant when it was written; the save stores that choice.
    audience: audienceBadge(row.audience) ? row.audience : 'everyone',
  };
}

/** The form's values as saveLiveUpdate reads them. */
function updateOf(form) {
  return {
    message: form.message,
    pinned: form.pinned,
    category: form.category.trim() ? form.category.trim() : null,
    audience: form.audience,
  };
}

function shownField(field, value) {
  if (field === 'audience') return AUDIENCE_OPTIONS.find((option) => option.value === value)?.label ?? 'Everyone, signed in or not';
  if (field === 'pinned') return value === true ? 'Yes' : 'No';
  return typeof value === 'string' && value ? value : 'Empty';
}

export default function AdminLiveUpdates() {
  const call = useAdminApi();
  const { showToast } = useToast();
  const { eventConfig } = useEventConfig();

  const [rows, setRows] = useState(null);
  const [listError, setListError] = useState(null);
  const [lastServerRead, setLastServerRead] = useState(undefined);
  const listFailed = useListenerFailureReport('live-updates-listener', { error: listError, hasRows: rows !== null, lastServerRead });
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const [rowErrors, setRowErrors] = useState({});
  const [removed, setRemoved] = useState('');
  const composerRef = useRef(null);
  const errorRef = useRef(null);
  const removedRef = useRef(null);
  const writeRef = useRef(false);
  const saveCount = useRef(0);
  const edit = useEditConflict();
  const deleted = edit.conflict?.deleted === true;
  const saveId = deleted ? null : editingId;

  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  useEffect(() => { if (removed) removedRef.current?.focus(); }, [removed]);

  function focusComposer() {
    composerRef.current?.querySelector('textarea')?.focus();
  }

  useEffect(() => {
    return subscribeAdminCollection(
      'live_updates',
      (docs, metadata) => { setRows(docs); setListError(null); if (isServerDelivery(metadata)) setLastServerRead(readStamp()); },
      setListError,
    );
  }, []);

  const ordered = useMemo(() => {
    if (!rows) return [];
    return [...rows].sort((a, b) => {
      const at = toDate(a.postedAt)?.getTime() ?? 0;
      const bt = toDate(b.postedAt)?.getTime() ?? 0;
      return bt - at;
    });
  }, [rows]);

  const latest = editingId ? rows?.find((row) => row.id === editingId) ?? null : null;
  const withoutAudience = ordered.filter((row) => !audienceBadge(row.audience)).length;

  function startEdit(row) {
    if (writeRef.current) return;
    setEditingId(row.id);
    setForm(formOf(row));
    edit.adopt(row);
    setError(null);
    setOutcome(null);
    focusComposer();
  }

  function cancelEdit() {
    if (writeRef.current) return;
    setEditingId(null);
    setForm(EMPTY_FORM);
    edit.adopt(null);
    setError(null);
    setOutcome(null);
    focusComposer();
  }

  function submit(event) {
    event.preventDefault();
    save();
  }

  async function save() {
    if (writeRef.current) return;
    writeRef.current = true;
    setSaving(true);
    setError(null);
    setOutcome(null);
    try {
      const update = updateOf(form);
      const opened = saveId ? edit.expected(SAVED_KEYS) : null;
      const { id } = await call('saveLiveUpdate', {
        ...(saveId ? { id: saveId, update, expected: opened } : { update }),
      });
      const message = saveId ? 'Live update saved.' : 'Live update posted.';
      saveCount.current += 1;
      setOutcome({
        key: saveCount.current,
        message,
        ...(saveId ? {
          undone: 'Undone. The live update is back to how it was before your change.',
          // A row with no audience is for admins only, and no save can put
          // that back: it would show the row to visitors instead.
          undo: audienceBadge(opened?.audience)
            ? () => call('saveLiveUpdate', { id: saveId, update: updateOf(formOf(opened)), expected: update, undo: true })
            : undefined,
        } : {
          undone: 'Undone. The live update is off the site.',
          undo: () => call('deleteLiveUpdate', { id, expected: update }),
        }),
      });
      showToast(message, { announce: false });
      setEditingId(null);
      setForm(EMPTY_FORM);
      edit.adopt(null);
    } catch (err) {
      if (edit.capture(err)) return;
      setError(err);
    } finally {
      writeRef.current = false;
      setSaving(false);
    }
  }

  async function remove(row) {
    const { id } = row;
    if (writeRef.current) return;
    writeRef.current = true;
    setDeletingId(id);
    setRemoved('');
    setOutcome(null);
    setRowErrors((current) => ({ ...current, [id]: null }));
    try {
      await call('deleteLiveUpdate', { id, expected: openedValues(row, SAVED_KEYS) });
      setRemoved('Live update removed.');
      showToast('Live update removed.', { announce: false });
      if (editingId === id) {
        setEditingId(null);
        setForm(EMPTY_FORM);
        edit.adopt(null);
        setError(null);
      }
    } catch (err) {
      setRowErrors((current) => ({ ...current, [id]: err.message }));
      showToast(err.message, { tone: 'error', announce: false });
    } finally {
      writeRef.current = false;
      setDeletingId(null);
    }
  }

  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader help="Short posts shown on the live updates card. No approval step — posting here is live immediately."
        title="Live updates"
        description="Short posts shown on the live updates card. No approval step — posting here is live immediately."
        identifiers={rows ? `${ordered.length} update${ordered.length === 1 ? '' : 's'}` : IDENTIFIERS_PENDING}
      />

      <FeatureSwitch featureKeys={['liveUpdates']} />

      {withoutAudience > 0 ? (
        <Notice
          tone="caution"
          message={`${withoutAudience === 1 ? '1 update has' : `${withoutAudience} updates have`} no audience, so only admins can read ${withoutAudience === 1 ? 'it' : 'them'}. Edit and save each one to choose who can read it.`}
        />
      ) : null}

      <Panel title={editingId ? 'Edit update' : 'Post an update'}>
        <EditHold holdKey={saveId ? `live_updates/${saveId}` : null} onLeave={cancelEdit} notice={deleted ? DELETED_EDIT_NOTICE : undefined}>
        <form ref={composerRef} className="flex flex-col gap-sm" onSubmit={submit}>
          <fieldset  disabled={saving || Boolean(deletingId)} className="admin-live-composer min-w-0">
          <legend className="sr-only">Update details </legend>
          <div className="admin-live-composer__message min-w-0">
          <TextAreaField
            label="Message"
            value={form.message}
            onChange={(value) => setForm((f) => ({ ...f, message: value }))}
            rows={5}
          />
          </div>
          <div className="flex min-w-0 flex-col gap-sm">
          <TextField help="One or two words shown as a tag beside the update. Leave it empty for none."
            label="Category"
            
            value={form.category}
            onChange={(value) => setForm((f) => ({ ...f, category: value }))}
            maxLength={UPDATE_CATEGORY_MAX}
          />
          <SelectField
            label="Who can read it"
            hint="The database enforces this. A reader outside the audience cannot load the update, not only cannot see it."
            value={form.audience}
            onChange={(value) => setForm((f) => ({ ...f, audience: value }))}
            options={AUDIENCE_OPTIONS}
          />
          <CheckboxField help="Pinned entries show first, above newer unpinned entries."
            label="Pinned"
            
            checked={form.pinned}
            onChange={(checked) => setForm((f) => ({ ...f, pinned: checked }))}
          />
          </div>
          </fieldset>
          <EditConflictNotice
            conflict={deleted ? null : edit.conflict}
            latest={latest}
            labels={FIELD_LABELS}
            format={shownField}
            timeZone={eventConfig?.timezone}
            busy={saving}
            onSaveMine={() => { edit.overrule(latest); save(); }}
            onDiscardMine={() => { if (latest) setForm(formOf(latest)); edit.adopt(latest); }}
          />
          <ServerErrorSummary error={error} errorRef={errorRef} />
          <div className="flex flex-wrap gap-xs">
            <button type="submit" className={primaryButtonClass} disabled={saving || Boolean(deletingId)} aria-busy={saving || undefined}>
              <BusyLabel busy={saving} pending={saveId ? 'Saving the update…' : 'Posting the update…'}>
                {deleted ? 'Post as new update' : editingId ? 'Save changes' : 'Post update'}
              </BusyLabel>
            </button>
            {editingId ? (
              <button type="button" data-hold-exit className={secondaryButtonClass} onClick={cancelEdit} disabled={saving || Boolean(deletingId)}>
                Cancel
              </button>
            ) : null}
          </div>
          {outcome ? <SavedUndo key={outcome.key} message={outcome.message} undo={outcome.undo} undone={outcome.undone} /> : null}
        </form>
        </EditHold>
      </Panel>

      {removed ? <div ref={removedRef} tabIndex={-1} className="admin-operation-result"><Notice tone="ok" message={removed} /></div> : null}

      {listFailed ? (
        <Notice
          tone="caution"
          message={listFailed === 'behind' ? `${CATCH_UP_MESSAGE} Trying again…` : "We lost the connection to the live updates list; showing the last values we received and retrying."}
        />
      ) : null}

      {rows === null ? (
        <AdminLoadingState label="Loading live updates…" />
      ) : ordered.length === 0 ? (
        <AdminEmptyState title="No live updates yet" description="Post one using the form above." />
      ) : (
        <Panel flush>
          {/* The galley: hairline rows, no zebra striping, no row cards. */}
          <ul>
            {ordered.map((row) => (
              <li
                key={row.id}
                className="border-admin-rule-hairline border-b-admin-hairline last:border-b-0"
              >
                {/* The galley rhythm, but aligned to the top rather than
                    centred: an update is a message of any length beside a
                    fixed column of controls. */}
                <div className="grid gap-sm px-md py-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-sm gap-y-2xs">
                      {row.pinned ? <StatusBadge tone="info">Pinned</StatusBadge> : null}
                      {audienceBadge(row.audience) ? (
                        <StatusBadge tone="neutral">{audienceBadge(row.audience)}</StatusBadge>
                      ) : (
                        <StatusBadge tone="caution">Admins only, no audience set</StatusBadge>
                      )}
                      {typeof row.category === 'string' && row.category ? (
                        <StatusBadge tone="neutral">{row.category}</StatusBadge>
                      ) : null}
                      <span className="text-admin-sm tabular-nums text-admin-ink-secondary">
                        {formatPublishedAt(toDate(row.postedAt)?.getTime(), eventConfig?.timezone) ?? ''}
                      </span>
                    </div>
                    <p className="mt-3xs text-admin-base text-admin-ink">{row.message}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-xs">
                    <AdminIconControl label="Edit" icon="edit" className={secondaryButtonClass} disabled={saving || Boolean(deletingId)} onClick={() => startEdit(row)} />
                    <DestructiveConfirm
                      trigger="Remove"
                      triggerIcon="delete"
                      title="Remove this update"
                      confirmLabel="Remove this update"
                      busyLabel="Removing the update…"
                      busy={deletingId === row.id}
                      disabled={saving || Boolean(deletingId)}
                      consequence="The update disappears from the public updates feed and from its own page."
                      permanence="This cannot be undone."
                      onConfirm={() => remove(row)}
                    />
                  </div>
                </div>
                {rowErrors[row.id] ? <div className="px-md pb-sm"><Notice tone="error" message={rowErrors[row.id]} /></div> : null}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
