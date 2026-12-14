import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import { isServerDelivery, readStamp } from '../adminWriteClock.js';
import { Link } from 'react-router';
import { flushSync } from 'react-dom';
import { ANNOUNCEMENT_LEVELS, announcementTimeMs } from 'shared/announcement';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { communicationsError } from '../components/communicationsErrors.js';
import { subscribeAdminCollection } from '../adminSource.js';
import {
  DestructiveConfirm,
  Notice,
  Panel,
  SelectField,
  ServerErrorSummary,
  TextAreaField,
  TextField,
  linkButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  StatusBadge,
} from '../components/adminChrome.jsx';
import AnnouncementEmailComposer from '../components/AnnouncementEmailComposer.jsx';
import '../communicationsWorkspace.css';
import BusyLabel from '../../components/BusyLabel.jsx';
import { DELETED_EDIT_NOTICE, EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { EditHold } from '../editHold.jsx';
import { timeRangeError } from '../timeRangeError.js';
import AdminIconControl from '../components/AdminIconControl.jsx';

const EMPTY_FORM = {
  message: '', level: 'info', startsAt: '', endsAt: '', linkUrl: '', linkLabel: '',
};

function localInputValue(value) {
  const millis = announcementTimeMs(value);
  if (millis === null) return '';
  const date = new Date(millis);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function isoValue(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : value;
}

const SAVED_KEYS = ['message', 'level', 'startsAt', 'endsAt', 'link'];
const FIELD_LABELS = { message: 'Message', level: 'Priority', startsAt: 'Starts', endsAt: 'Ends', link: 'Link (optional)' };

/** A stored row in the shape saveAnnouncement reads, which is how the server compares an opened one. */
function announcementOf(row) {
  if (!row) return null;
  const at = (value) => {
    const millis = announcementTimeMs(value);
    return millis === null ? null : new Date(millis).toISOString();
  };
  return {
    message: row.message ?? '',
    level: row.level,
    startsAt: at(row.startsAt),
    endsAt: at(row.endsAt),
    link: row.link ? { url: row.link.url, label: row.link.label } : null,
    // Lets the notice tell whether the listener has caught up with the refusal.
    updatedAt: row.updatedAt,
  };
}

function formOf(row) {
  return {
    message: row.message ?? '',
    level: ANNOUNCEMENT_LEVELS.includes(row.level) ? row.level : 'info',
    startsAt: localInputValue(row.startsAt),
    endsAt: localInputValue(row.endsAt),
    linkUrl: row.link?.url ?? '',
    linkLabel: row.link?.label ?? '',
  };
}

function shownField(field, value) {
  if (field === 'level') return value === 'urgent' ? 'Urgent' : 'Notice';
  if (field === 'startsAt' || field === 'endsAt') return formatAnnouncementWhen(value);
  if (field === 'link') return value ? `${value.label} (${value.url})` : 'Empty';
  return value || 'Empty';
}

function formatAnnouncementWhen(value) {
  const millis = announcementTimeMs(value);
  return millis === null ? 'Date not set' : new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(millis));
}

function stateOf(row, nowMs = Date.now()) {
  const startsAt = announcementTimeMs(row.startsAt);
  const endsAt = announcementTimeMs(row.endsAt);
  if (startsAt === null || endsAt === null) return 'Check dates';
  if (nowMs < startsAt) return 'Scheduled';
  if (nowMs >= endsAt) return 'Ended';
  return 'Active';
}

export default function AdminAnnouncements() {
  const call = useAdminApi();
  const { showToast } = useToast();
  const [rows, setRows] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [listError, setListError] = useState(null);
  const [lastServerRead, setLastServerRead] = useState(undefined);
  const listFailed = useListenerFailureReport('announcements-listener', { error: listError, hasRows: rows !== null, lastServerRead });
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [error, setError] = useState(null);
  const [checkedDates, setCheckedDates] = useState(false);
  const { action: saving, set: setSaving, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [channel, setChannel] = useState('banners');
  const channelRefs = useRef({});
  const formRef = useRef(null);
  const edit = useEditConflict();
  const deleted = edit.conflict?.deleted === true;
  const saveId = deleted ? null : editingId;
  const dateError = timeRangeError(announcementTimeMs(form.startsAt), announcementTimeMs(form.endsAt));

  function focusMessage() { formRef.current?.querySelector('textarea')?.focus(); }

  function changeChannelWithKeyboard(event) {
    const channels = ['banners', 'email'];
    const current = channels.indexOf(channel);
    let next;
    if (event.key === 'ArrowRight') next = channels[(current + 1) % channels.length];
    if (event.key === 'ArrowLeft') next = channels[(current + channels.length - 1) % channels.length];
    if (event.key === 'Home') next = channels[0];
    if (event.key === 'End') next = channels[channels.length - 1];
    if (!next) return;
    event.preventDefault();
    setChannel(next);
    channelRefs.current[next]?.focus();
  }

  useEffect(() => subscribeAdminCollection(
    'announcements',
    (docs, metadata) => {
      setRows(docs);
      setListError(null);
      if (isServerDelivery(metadata)) setLastServerRead(readStamp());
    },
    setListError,
  ), []);

  useEffect(() => {
    const nextBoundary = (rows ?? [])
      .flatMap((row) => [announcementTimeMs(row.startsAt), announcementTimeMs(row.endsAt)])
      .filter((value) => value !== null && value > nowMs)
      .sort((a, b) => a - b)[0];
    if (nextBoundary === undefined) return undefined;
    const timeout = setTimeout(
      () => setNowMs(Date.now()),
      Math.min(Math.max(nextBoundary - Date.now(), 1), 2_147_483_647),
    );
    return () => clearTimeout(timeout);
  }, [nowMs, rows]);

  const ordered = useMemo(() => [...(rows ?? [])].sort(
    (a, b) => (announcementTimeMs(b.startsAt) ?? 0) - (announcementTimeMs(a.startsAt) ?? 0),
  ), [rows]);

  const latestRow = editingId ? rows?.find((row) => row.id === editingId) ?? null : null;
  const latest = announcementOf(latestRow);

  function startEdit(row) {
    setEditingId(row.id);
    setForm(formOf(row));
    edit.adopt(announcementOf(row));
    setError(null);
    setCheckedDates(false);
    requestAnimationFrame(focusMessage);
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    edit.adopt(null);
    setError(null);
    setCheckedDates(false);
  }

  function submit(event) {
    event.preventDefault();
    save();
  }

  async function save() {
    if (saving) return;
    if (dateError) {
      flushSync(() => {
        setError(null);
        setCheckedDates(true);
      });
      formRef.current?.elements.namedItem('endsAt')?.focus();
      return;
    }
    if (!beginSave(true)) return;
    setError(null);
    try {
      const hasLink = form.linkUrl.trim() !== '' || form.linkLabel.trim() !== '';
      await call('saveAnnouncement', {
        ...(saveId ? { id: saveId } : {}),
        announcement: {
          message: form.message,
          level: form.level,
          startsAt: isoValue(form.startsAt),
          endsAt: isoValue(form.endsAt),
          link: hasLink ? { url: form.linkUrl, label: form.linkLabel } : null,
        },
        ...(saveId ? { expected: edit.expected(SAVED_KEYS) } : {}),
      });
      showToast(saveId ? 'Announcement saved.' : 'Announcement created.');
      cancelEdit();
    } catch (err) {
      if (edit.capture(err)) return;
      if (captureUnconfirmed(err)) return;
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  async function remove(id) {
    setDeletingId(id);
    try {
      await call('deleteAnnouncement', { id });
      showToast('Announcement removed.');
      if (editingId === id) cancelEdit();
    } catch (err) {
      showToast(communicationsError(err, 'The announcement could not be removed. Try again.'), { tone: 'error' });
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="admin-communications flex flex-col gap-md">
      <AdminPageHeader
        title="Announcements"
        description="Choose a site banner or an email to your attendees."
        actions={<Link to="/admin/email-log" className={linkButtonClass}>Open email log</Link>}
      />

      <div className="admin-communications__channels" role="tablist" aria-label="Announcement type" onKeyDown={changeChannelWithKeyboard}>
        {[['banners', 'Site banners'], ['email', 'Email']].map(([value, label]) => (
          <button
            key={value}
            ref={(node) => { channelRefs.current[value] = node; }}
            type="button"
            role="tab"
            id={`announcement-channel-${value}`}
            aria-controls={`announcement-panel-${value}`}
            aria-selected={channel === value}
            tabIndex={channel === value ? 0 : -1}
            className="admin-communications__channel"
            onClick={() => setChannel(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Keep both panels mounted so changing channels preserves drafts and email review state. */}
      <div
        id="announcement-panel-banners"
        role="tabpanel"
        aria-labelledby="announcement-channel-banners"
        className="admin-communications__panel flex flex-col gap-md"
        hidden={channel !== 'banners'}
      >
        <Panel
          title={editingId ? 'Edit announcement' : 'Create an announcement'}
          description="Banners appear on your site between the start and end times. A banner that starts now appears as soon as you save."
        >
          <EditHold holdKey={saveId ? `announcements/${saveId}` : null} onLeave={cancelEdit} notice={deleted ? DELETED_EDIT_NOTICE : undefined}>
          <form ref={formRef} className="flex flex-col gap-sm" onSubmit={submit}>
            <AdminPendingSave busy={saving} unconfirmed={unconfirmedSave} offline={offline} />
            <EditConflictNotice
              conflict={deleted ? null : edit.conflict}
              latest={latest}
              labels={FIELD_LABELS}
              format={shownField}
              busy={saving}
              onSaveMine={() => { edit.overrule(latest); save(); }}
              onDiscardMine={() => { if (latestRow) setForm(formOf(latestRow)); edit.adopt(latest); }}
            />
            <ServerErrorSummary error={error ? { code: error.code, message: communicationsError(error, "The announcement could not be saved. Check the message and dates, then try again.") } : null} />
            <TextAreaField
              label="Message"
              value={form.message}
              disabled={saving}
              maxLength={500}
              required
              onChange={(message) => setForm((current) => ({ ...current, message }))}
            />
            <SelectField
              width="sm"
              label="Priority"
              value={form.level}
              disabled={saving}
              options={[{ value: 'info', label: 'Notice' }, { value: 'urgent', label: 'Urgent' }]}
              onChange={(level) => setForm((current) => ({ ...current, level }))}
            />
            <div className="grid gap-sm md:grid-cols-2">
              <TextField hint="In your device’s time zone."
                label="Starts"
                type="datetime-local"
                value={form.startsAt}
                disabled={saving}
                required
                onChange={(startsAt) => setForm((current) => ({ ...current, startsAt }))}
              />
              <TextField hint="In your device’s time zone."
                label="Ends"
                name="endsAt"
                type="datetime-local"
                value={form.endsAt}
                error={checkedDates ? dateError : undefined}
                disabled={saving}
                required
                onChange={(endsAt) => setForm((current) => ({ ...current, endsAt }))}
              />
            </div>
            <div className="grid gap-sm md:grid-cols-2">
              <TextField
                label="Link (optional)"
                type="url"
                value={form.linkUrl}
                disabled={saving}
                placeholder="https://example.org/details"
                onChange={(linkUrl) => setForm((current) => ({ ...current, linkUrl }))}
              />
              <TextField
                label="Link text (optional)"
                value={form.linkLabel}
                disabled={saving}
                maxLength={80}
                onChange={(linkLabel) => setForm((current) => ({ ...current, linkLabel }))}
              />
            </div>
            <div className="flex flex-wrap gap-xs">
              <button type="submit" className={primaryButtonClass} aria-disabled={saving || unconfirmedSave || undefined} aria-busy={saving || undefined}>
                <BusyLabel busy={saving} pending="Saving the announcement…">{deleted ? 'Save as new announcement' : 'Save'}</BusyLabel>
              </button>
              {editingId ? (
                <button type="button" data-hold-exit className={secondaryButtonClass} disabled={saving} onClick={cancelEdit}>Cancel</button>
              ) : null}
            </div>
          </form>
          </EditHold>
        </Panel>

        {listFailed ? (
          <Notice tone="caution" message={listFailed === 'behind'
            ? `${CATCH_UP_MESSAGE} Trying again…`
            : 'Announcements could not be updated. Check your connection; the list will retry.'} />
        ) : null}
        {rows === null ? (
          <AdminLoadingState recover label="Loading announcements…" />
        ) : ordered.length === 0 ? (
          <AdminEmptyState title="No announcements yet" description="Add a banner to share news with attendees." action={<button type="button" className={secondaryButtonClass} onClick={focusMessage}>Add banner</button>} />
        ) : (
          <Panel flush>
            <ul>
              {ordered.map((row) => (
                <li key={row.id} className="border-admin-rule-hairline border-b-admin-hairline last:border-b-0">
                  <div className="grid gap-sm px-md py-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-sm gap-y-2xs">
                        <StatusBadge tone={stateOf(row, nowMs) === 'Active' ? 'ok' : 'info'}>{stateOf(row, nowMs)}</StatusBadge>
                        <span className="text-admin-sm tabular-nums text-admin-ink-secondary">
                          {formatAnnouncementWhen(row.startsAt)} – {formatAnnouncementWhen(row.endsAt)}
                        </span>
                      </div>
                      <p className="mt-3xs text-admin-base text-admin-ink">{row.message}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-xs">
                      <AdminIconControl label="Edit" icon="edit" className={secondaryButtonClass} onClick={() => startEdit(row)} disabled={saving} />
                      <DestructiveConfirm
                        trigger="Remove"
                        triggerIcon="delete"
                        title="Remove this announcement"
                        confirmLabel="Remove this announcement"
                        busyLabel="Removing…"
                        busy={deletingId === row.id}
                        disabled={saving || deletingId === row.id}
                        consequence="The announcement disappears from the public site."
                        permanence="This cannot be undone."
                        onConfirm={() => remove(row.id)}
                      />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>

      <div
        id="announcement-panel-email"
        role="tabpanel"
        aria-labelledby="announcement-channel-email"
        className="admin-communications__panel"
        hidden={channel !== 'email'}
      >
        <AnnouncementEmailComposer />
      </div>
    </div>
  );
}
