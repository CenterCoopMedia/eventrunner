import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CATCH_UP_MESSAGE, useListenerFailureReport } from '../useListenerFailureReport.js';
import { isServerDelivery, readStamp } from '../adminWriteClock.js';
import { Link, useLocation, useNavigate } from 'react-router';
import { flushSync } from 'react-dom';
import { ANNOUNCEMENT_LEVELS, announcementTimeMs } from 'shared/announcement';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { communicationsError } from '../components/communicationsErrors.js';
import { contentError, isFieldRefusal } from '../contentError.js';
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
import { EMAIL_DRAFT_STATE } from '../cancelledSessionEmail.js';
import BusyLabel from '../../components/BusyLabel.jsx';
import { DELETED_EDIT_NOTICE, EditConflictNotice, openedValues, useEditConflict } from '../editConflict.jsx';
import { EditHold } from '../editHold.jsx';
import SavedUndo from '../savedUndo.jsx';
import { timeRangeError } from '../timeRangeError.js';
import AdminIconControl from '../components/AdminIconControl.jsx';
import EventDateTimeField from '../components/EventDateTimeField.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { isKnownTimeZone } from '../../lib/eventDateTime.js';

// Banner times are on the event's clock, like every other admin date (#1637):
// the form holds stored RFC3339 instants, and EventDateTimeField reads and
// writes them in config/event.timezone, not the organizer's device zone.
const EMPTY_FORM = {
  message: '', level: 'info', startsAt: null, endsAt: null, linkUrl: '', linkLabel: '',
};

function storedInstant(value) {
  const millis = announcementTimeMs(value);
  return millis === null ? null : new Date(millis).toISOString();
}

const SAVED_KEYS = ['message', 'level', 'startsAt', 'endsAt', 'link'];
const FIELD_LABELS = { message: 'Message', level: 'Priority', startsAt: 'Starts', endsAt: 'Ends', link: 'Link (optional)' };
// The server names the link's parts on their own.
const SERVER_LABELS = { message: 'Message', level: 'Priority', startsAt: 'Starts', endsAt: 'Ends', 'link.url': 'Link', 'link.label': 'Link text' };

/** A stored row in the shape saveAnnouncement reads, which is how the server compares an opened one. */
function announcementOf(row) {
  if (!row) return null;
  return {
    message: row.message ?? '',
    level: row.level,
    startsAt: storedInstant(row.startsAt),
    endsAt: storedInstant(row.endsAt),
    link: row.link ? { url: row.link.url, label: row.link.label } : null,
    // Lets the notice tell whether the listener has caught up with the refusal.
    updatedAt: row.updatedAt,
  };
}

function formOf(row) {
  return {
    message: row.message ?? '',
    level: ANNOUNCEMENT_LEVELS.includes(row.level) ? row.level : 'info',
    startsAt: storedInstant(row.startsAt),
    endsAt: storedInstant(row.endsAt),
    linkUrl: row.link?.url ?? '',
    linkLabel: row.link?.label ?? '',
  };
}

function shownField(field, value, timeZone) {
  if (field === 'level') return value === 'urgent' ? 'Urgent' : 'Notice';
  if (field === 'startsAt' || field === 'endsAt') return formatAnnouncementWhen(value, timeZone);
  if (field === 'link') return value ? `${value.label} (${value.url})` : 'Empty';
  return value || 'Empty';
}

function formatAnnouncementWhen(value, timeZone) {
  const millis = announcementTimeMs(value);
  return millis === null ? 'Date not set' : new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(millis));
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
  const { eventConfig, features } = useEventConfig();
  const organization = features.events === true;
  // A site that runs only small events (ADR 0012) has no attendees or speakers
  // to email. It has the event email list (#2212), while that is on.
  const bannersOnly = organization && features.eventEmails !== true;
  // The same fallback EventDateTimeField uses, so the list and the form agree.
  const timeZone = isKnownTimeZone(eventConfig?.timezone) ? eventConfig.timezone : 'UTC';
  const [rows, setRows] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [listError, setListError] = useState(null);
  const [lastServerRead, setLastServerRead] = useState(undefined);
  const listFailed = useListenerFailureReport('announcements-listener', { error: listError, hasRows: rows !== null, lastServerRead });
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  // A new key reloads the date fields from the form, including half-typed ones.
  const [formKey, setFormKey] = useState(0);
  const [startProblem, setStartProblem] = useState(null);
  const [endProblem, setEndProblem] = useState(null);
  const [error, setError] = useState(null);
  const [checkedDates, setCheckedDates] = useState(false);
  const startRef = useRef(null);
  const endRef = useRef(null);
  const { action: saving, set: setSaving, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(false, formKey);
  const [deletingId, setDeletingId] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const saveCount = useRef(0);
  // A session editor can open this page with an email already written (#2274).
  // The draft is taken once: a reload or a later visit starts empty.
  const location = useLocation();
  const navigate = useNavigate();
  const [openedDraft] = useState(() => location.state?.[EMAIL_DRAFT_STATE] ?? null);
  useEffect(() => {
    if (location.state?.[EMAIL_DRAFT_STATE]) navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);
  const [channel, setChannel] = useState(openedDraft ? 'email' : 'banners');
  const channelRefs = useRef({});
  const formRef = useRef(null);
  const edit = useEditConflict();
  const deleted = edit.conflict?.deleted === true;
  const saveId = deleted ? null : editingId;
  // A new announcement has no id until the server answers, so a second create after a lost answer could make a second one.
  const held = !saveId && unconfirmedSave;
  const dateError = timeRangeError(form.startsAt && Date.parse(form.startsAt), form.endsAt && Date.parse(form.endsAt));
  // The fields a refused save names are marked, so the summary links them (#2551).
  const refusedFields = isFieldRefusal(error) ? contentError(error, { labels: SERVER_LABELS }).fieldErrors : [];
  const serverError = (field) => refusedFields.find((item) => item.field === field)?.message ?? null;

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

  function loadForm(next) {
    setForm(next);
    setFormKey((key) => key + 1);
  }

  function startEdit(row) {
    setOutcome(null);
    setEditingId(row.id);
    loadForm(formOf(row));
    edit.adopt(announcementOf(row));
    setError(null);
    setCheckedDates(false);
    requestAnimationFrame(focusMessage);
  }

  function cancelEdit() {
    setEditingId(null);
    loadForm(EMPTY_FORM);
    edit.adopt(null);
    setError(null);
    setCheckedDates(false);
  }

  function submit(event) {
    event.preventDefault();
    save();
  }

  async function save() {
    if (saving || held) return;
    if (startProblem || endProblem || dateError) {
      flushSync(() => {
        setError(null);
        setCheckedDates(true);
      });
      const field = (startProblem ? startRef : endRef).current;
      (field?.querySelector('[aria-invalid="true"]') ?? field?.querySelector('input'))?.focus();
      return;
    }
    if (!beginSave(true)) return;
    setError(null);
    setOutcome(null);
    const hasLink = form.linkUrl.trim() !== '' || form.linkLabel.trim() !== '';
    const announcement = {
      message: form.message,
      level: form.level,
      startsAt: form.startsAt,
      endsAt: form.endsAt,
      link: hasLink ? { url: form.linkUrl, label: form.linkLabel } : null,
    };
    try {
      const { id, saved, replaced } = await call('saveAnnouncement', {
        ...(saveId ? { id: saveId } : {}),
        announcement,
        ...(saveId ? { expected: edit.expected(SAVED_KEYS, announcement, latest) } : {}),
      }, { alreadyDone: 'unconfirmed' });
      const message = saveId ? 'Announcement saved.' : 'Announcement created.';
      saveCount.current += 1;
      setOutcome({
        key: saveCount.current,
        message,
        ...(saveId ? {
          undone: 'Undone. The announcement is back to how it was before your change.',
          undo: replaced
            ? () => call('saveAnnouncement', { id, announcement: replaced, expected: saved, undo: true })
            : undefined,
        } : {
          undone: 'Undone. The announcement is off the site.',
          undo: () => call('deleteAnnouncement', { id, expected: saved }),
        }),
      });
      cancelEdit();
    } catch (err) {
      if (edit.capture(err)) return;
      if (saveId) edit.noteLost(err, announcement);
      if (captureUnconfirmed(err)) return;
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  async function remove(row) {
    const { id } = row;
    setDeletingId(id);
    setOutcome(null);
    try {
      await call('deleteAnnouncement', { id, expected: openedValues(announcementOf(row), SAVED_KEYS) });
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
        description={bannersOnly ? 'Show a banner on your site.' : `Choose a site banner or an email to your ${organization ? 'event email list' : 'attendees'}.`}
        actions={(
          <>
            {bannersOnly ? null : <Link to="/admin/email-design" className={linkButtonClass}>Change email design</Link>}
            <Link to="/admin/email-log" className={linkButtonClass}>Open email log</Link>
          </>
        )}
      />

      {bannersOnly ? null : <div className="admin-communications__channels" role="tablist" aria-label="Announcement type" onKeyDown={changeChannelWithKeyboard}>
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
      </div>}

      {/* Keep both panels mounted so changing channels preserves drafts and email review state. */}
      <div
        id="announcement-panel-banners"
        {...(bannersOnly ? null : { role: 'tabpanel', 'aria-labelledby': 'announcement-channel-banners' })}
        className="admin-communications__panel flex flex-col gap-md"
        hidden={channel !== 'banners'}
      >
        <Panel
          title={editingId ? 'Edit announcement' : 'Create an announcement'}
          description="Banners appear on your site between the start and end times. A banner that starts now appears as soon as you save."
        >
          <EditHold holdKey={saveId ? `announcements/${saveId}` : null} onLeave={cancelEdit} notice={deleted ? DELETED_EDIT_NOTICE : undefined}>
          <form ref={formRef} className="flex flex-col gap-sm" onSubmit={submit}>
            <AdminPendingSave busy={saving} unconfirmed={unconfirmedSave} offline={offline} startOver={held ? 'reload this page' : undefined} />
            <EditConflictNotice
              conflict={deleted ? null : edit.conflict}
              latest={latest}
              labels={FIELD_LABELS}
              format={(field, value) => shownField(field, value, timeZone)}
              busy={saving}
              onSaveMine={() => { edit.overrule(latest); save(); }}
              onDiscardMine={() => { if (latestRow) loadForm(formOf(latestRow)); edit.adopt(latest); }}
            />
            <ServerErrorSummary
              error={error ? { code: error.code, status: error.status, fieldErrors: refusedFields, message: communicationsError(error, "The announcement could not be saved. Check the message and dates, then try again.") } : null}
              formRef={formRef}
            />
            <TextAreaField
              label="Message"
              value={form.message}
              disabled={saving}
              maxLength={500}
              required
              error={serverError('message')}
              onChange={(message) => setForm((current) => ({ ...current, message }))}
            />
            <SelectField
              width="sm"
              label="Priority"
              value={form.level}
              disabled={saving}
              options={[{ value: 'info', label: 'Notice' }, { value: 'urgent', label: 'Urgent' }]}
              error={serverError('level')}
              onChange={(level) => setForm((current) => ({ ...current, level }))}
            />
            <div className="grid gap-sm md:grid-cols-2">
              <div ref={startRef} className="min-w-0">
                <EventDateTimeField
                  key={`start-${formKey}`}
                  label="Starts"
                  value={form.startsAt}
                  timeZone={eventConfig?.timezone}
                  disabled={saving}
                  required
                  showError={checkedDates}
                  error={serverError('startsAt')}
                  summaryPrefix="Starts"
                  emptySummary="No start time set."
                  onChange={(startsAt) => setForm((current) => ({ ...current, startsAt }))}
                  onProblemChange={setStartProblem}
                />
              </div>
              <div ref={endRef} className="min-w-0">
                <EventDateTimeField
                  key={`end-${formKey}`}
                  label="Ends"
                  value={form.endsAt}
                  timeZone={eventConfig?.timezone}
                  disabled={saving}
                  required
                  showError={checkedDates}
                  error={(checkedDates ? dateError : null) ?? serverError('endsAt')}
                  summaryPrefix="Ends"
                  emptySummary="No end time set."
                  onChange={(endsAt) => setForm((current) => ({ ...current, endsAt }))}
                  onProblemChange={setEndProblem}
                />
              </div>
            </div>
            <div className="grid gap-sm md:grid-cols-2">
              <TextField
                label="Link (optional)"
                type="url"
                value={form.linkUrl}
                disabled={saving}
                placeholder="https://example.org/details"
                error={serverError('link.url')}
                onChange={(linkUrl) => setForm((current) => ({ ...current, linkUrl }))}
              />
              <TextField
                label="Link text (optional)"
                value={form.linkLabel}
                disabled={saving}
                maxLength={80}
                error={serverError('link.label')}
                onChange={(linkLabel) => setForm((current) => ({ ...current, linkLabel }))}
              />
            </div>
            <div className="flex flex-wrap gap-xs">
              <button type="submit" className={primaryButtonClass} aria-disabled={saving || held || undefined} aria-busy={saving || undefined}>
                <BusyLabel busy={saving} pending="Saving the announcement…">{deleted ? 'Save as new announcement' : 'Save'}</BusyLabel>
              </button>
              {editingId ? (
                <button type="button" data-hold-exit className={secondaryButtonClass} disabled={saving} onClick={cancelEdit}>Cancel</button>
              ) : null}
            </div>
            {outcome ? <SavedUndo key={outcome.key} message={outcome.message} undo={outcome.undo} undone={outcome.undone} /> : null}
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
          <AdminEmptyState title="No announcements yet" description={organization ? 'Add a banner to share news on your site.' : 'Add a banner to share news with attendees.'} action={<button type="button" className={secondaryButtonClass} onClick={focusMessage}>Add banner</button>} />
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
                          {formatAnnouncementWhen(row.startsAt, timeZone)} – {formatAnnouncementWhen(row.endsAt, timeZone)}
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
                        busyLabel="Removing the announcement…"
                        busy={deletingId === row.id}
                        disabled={saving || deletingId === row.id}
                        consequence="The announcement disappears from the public site."
                        permanence="This cannot be undone."
                        onConfirm={() => remove(row)}
                      />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>

      {bannersOnly ? null : <div
        id="announcement-panel-email"
        role="tabpanel"
        aria-labelledby="announcement-channel-email"
        className="admin-communications__panel"
        hidden={channel !== 'email'}
      >
        <AnnouncementEmailComposer openedDraft={openedDraft} />
      </div>}
    </div>
  );
}
