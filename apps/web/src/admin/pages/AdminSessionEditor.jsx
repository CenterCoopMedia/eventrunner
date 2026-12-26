// A session opens in a side panel over the sessions list (direction:
// record editors), so the list keeps its search, filter and place. The list
// owns the session and speaker listeners and passes them in, so the panel
// and the list read one copy of each.
//
// Fields run in one column; the day and its two times share a row, and so
// do the room and track. Clashes of room or speaker are warnings with a link
// to the other session, and never block a save (direction: sessions). The
// panel ends with "Where this shows" and Delete.
import { useListenerFailureReport } from '../useListenerFailureReport.js';
import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { createContent } from '../contentCreate.js';
import { isFieldRefusal } from '../contentError.js';
import { plannerError } from '../plannerErrors.js';
import '../plannerFields.css';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import Switch from '../components/Switch.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router';
import { sessionCancelled } from 'shared/sessionCancelled';
import { isSafeUrl } from 'shared/urlSafety';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { useDeletedRecord } from '../deletionUndo.jsx';
import RecordRecovery from '../components/RecordRecovery.jsx';
import ContentTranslations from '../components/ContentTranslations.jsx';
import SidePanel from '../components/SidePanel.jsx';
import { summarizePublish } from '../publishResult.js';
import {
  dayOptionLabel,
  lockSessionId,
  publishSetForSession,
  resolveDayLabel,
  sessionFields,
} from '../sessionDoc.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import EditorDraftRecovery, { useEditorDraftRecovery } from '../components/EditorDraftRecovery.jsx';
import { UnsavedChangesDialog, UnsavedEditBadge } from '../components/UnsavedChanges.jsx';
import { clashKey, draftParentRoomClashes, endsAfterDay, roomClashes, roomKeys, roomWarning, rowClashes, speakerClashes } from '../sessionWarnings.js';
import { focusFirstError } from '../../lib/focusFirstError.js';
import { NewTabNote } from '../../components/ExternalLink.jsx';
import { clock24, formatSessionTimeRange } from '../../lib/sessionTime.js';
import { describeTimeZone } from '../../lib/eventDateTime.js';
import {
  DestructiveConfirm,
  Notice,
  SelectField,
  ServerErrorSummary,
  TextAreaField,
  TextField,
  fieldHintClass,
  fieldLabelClass,
  linkButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import { EditorActionFeedback } from '../components/ActionFeedback.jsx';
import { AddItemButton, RemoveItemButton } from '../components/listItemControls.jsx';
import {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
} from '../components/adminChrome.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { useCommandRecent } from '../commandMenuRecents.js';
import { reviewedAt, savedStamp } from '../publishStamps.js';
import { useOpenedVersion } from '../openedVersion.js';
import { EMAIL_DRAFT_STATE, cancelledSessionEmail } from '../cancelledSessionEmail.js';

const EMPTY = {
  id: '',
  title: '',
  description: '',
  dayId: '',
  startTime: '',
  endTime: '',
  track: '',
  placeId: '',
  location: '',
  parentId: '',
  speakerIds: [],
  recordingUrl: '',
  materialsNotNeeded: false,
  cancelled: false,
  visible: true,
};

function toForm(row) {
  const session = row?.current ?? {};
  return {
    id: row?.id ?? '',
    title: session.title ?? '',
    description: session.description ?? '',
    dayId: session.dayId ?? '',
    // A time input shows only HH:MM, and older sessions hold "9:00 AM".
    startTime: clock24(session.startTime) ?? '',
    endTime: clock24(session.endTime) ?? '',
    track: session.track ?? '',
    placeId: session.placeId ?? '',
    location: session.location ?? '',
    parentId: session.parentId ?? '',
    speakerIds: Array.isArray(session.speakerIds) ? session.speakerIds : EMPTY.speakerIds,
    recordingUrl: session.recordingUrl ?? '',
    materialsNotNeeded: session.materialsNotNeeded === true,
    cancelled: session.cancelled === true,
    visible: session.visible !== false,
    ...(session.translations ? { translations: session.translations } : {}),
  };
}

const CONFLICT_LABELS = Object.freeze({
  title: 'Public title',
  description: 'Public description',
  dayId: 'Day',
  startTime: 'Start time',
  endTime: 'End time',
  placeId: 'Room',
  track: 'Track',
  location: 'Location shown to attendees',
  parentId: 'Part of',
  speakerIds: 'Speakers',
  recordingUrl: 'Recording link',
  materialsNotNeeded: 'Request speaker materials',
  cancelled: 'This session is cancelled',
});

function editorSnapshot(form) {
  return JSON.stringify(form);
}

function validateForm(form) {
  const errors = new Map();
  if (!form.title.trim()) errors.set('title', 'Enter a public title.');
  if (!form.dayId) errors.set('dayId', 'Select an event day.');
  if (!form.startTime) errors.set('startTime', 'Enter a start time.');
  if (!form.endTime) errors.set('endTime', 'Enter an end time.');
  if (form.startTime && form.endTime && form.startTime >= form.endTime) {
    errors.set('endTime', 'End time must be after start time.');
  }
  // The recording link is optional, so an empty box is valid. A filled one
  // goes through the same protocol allowlist the server applies
  // (functions/src/schedule/sessions.cjs), so a save with a bad link sends
  // nothing.
  const recordingUrl = String(form.recordingUrl ?? '').trim();
  if (recordingUrl && !isSafeUrl(recordingUrl)) {
    errors.set('recordingUrl', 'Enter a link that starts with http:// or https://.');
  }
  return errors;
}

// Where every exit from the editor goes: closing the panel shows the list
// it opened over.
const SESSIONS_LIST = '/admin/sessions';
const sessionPath = (id) => `${SESSIONS_LIST}/${encodeURIComponent(id)}`;
const sectionTitleClass = 'font-admin-ui text-admin-lg font-bold text-admin-ink';
const inlineLinkClass = 'text-admin-ink-link underline underline-offset-2';

/** Links that open each clashing session in this panel's place. */
function ClashLinks({ clashes, search = '' }) {
  if (clashes.length === 0) return null;
  return (
    <span className="mt-3xs flex flex-wrap gap-x-sm gap-y-3xs">
      {[...new Map(clashes.map((clash) => [clash.id, clash])).values()].map((clash) => (
        <Link key={clash.id} to={`${sessionPath(clash.id)}${search}`} state={{ keepScroll: true }} className={inlineLinkClass}>
          Open “{clash.title}”
        </Link>
      ))}
    </span>
  );
}

/**
 * The public places this session appears once published, so an edit says
 * what it changes (direction: "Where this shows").
 */
function WhereThisShows({ row, form, speakers }) {
  const { features } = useEventConfig();
  const live = Boolean(row?.live);
  // What the site shows now can differ from the draft until it is published.
  // The public schedule lists only a session stored with visible true.
  const shownNow = live && row.live.visible === true;
  const listed = speakers.filter((speaker) => speaker?.status === 'approved' && speaker.slug);
  const places = (
    <ul className="flex list-disc flex-col gap-3xs ps-md text-admin-base">
      <li>The schedule</li>
      <li>Its own page, at <code className="font-admin-data text-admin-sm">/schedule/{row?.id ?? form.id ?? '…'}</code></li>
      {/* A speaker's page exists only while the speaker directory is on. */}
      {features.speakers ? listed.map((speaker) => (
        <li key={speaker.id}>{speaker.displayName}’s page, at <code className="font-admin-data text-admin-sm">/speakers/{speaker.slug}</code></li>
      )) : null}
    </ul>
  );
  // With the schedule feature off, the site shows no session anywhere, published or not.
  if (!features.schedule) {
    return (
      <section aria-labelledby="session-where" className="flex flex-col gap-xs border-t-admin-hairline border-admin-rule-hairline pt-md">
        <h3 id="session-where" className={sectionTitleClass}>Where this session shows</h3>
        <p className="text-admin-base">Nowhere on the site: the schedule is turned off for this event, so the site shows no sessions.</p>
        {form.visible ? (
          <>
            <p className="text-admin-sm text-admin-ink-secondary">Once the schedule is on, a published session shows in these places:</p>
            {places}
          </>
        ) : null}
      </section>
    );
  }
  return (
    <section aria-labelledby="session-where" className="flex flex-col gap-xs border-t-admin-hairline border-admin-rule-hairline pt-md">
      <h3 id="session-where" className={sectionTitleClass}>Where this session shows</h3>
      {!live ? (
        <p className="text-admin-sm text-admin-ink-secondary">Nowhere yet. Once published, the session shows in the places below.</p>
      ) : null}
      {form.visible && live && !shownNow ? (
        <p className="text-admin-sm text-admin-ink-secondary">Hidden from the site now. It shows in these places once you publish.</p>
      ) : null}
      {form.visible ? places : (
        <p className="text-admin-base">
          {shownNow
            ? 'On the site until you publish; then hidden from it.'
            : 'Hidden from the site. Turn on Show on the schedule and publish to list it.'}
        </p>
      )}
      <p className="text-admin-sm text-admin-ink-secondary">A change shows in each of these places once you publish it.</p>
    </section>
  );
}

/** Offers a written, unsent email about a published cancellation (#2274). */
function TellPeople({ row }) {
  const { eventConfig } = useEventConfig();
  const url = new URL(`${import.meta.env.BASE_URL}schedule/${encodeURIComponent(row.id)}`, window.location.origin).href;
  return (
    <section aria-labelledby="session-tell" className="flex flex-col items-start gap-xs border-t-admin-hairline border-admin-rule-hairline pt-md">
      <h3 id="session-tell" className={sectionTitleClass}>Tell people</h3>
      <p className="text-admin-base">No email goes out by itself. You can open a draft about this cancellation, change it, choose who gets it and send it.</p>
      <Link to="/admin/announcements" state={{ [EMAIL_DRAFT_STATE]: cancelledSessionEmail(row, eventConfig, url) }} className={secondaryButtonClass}>
        Open a draft email
      </Link>
    </section>
  );
}

/**
 * @param {{
 *   mode: 'create' | 'edit',
 *   sessionId: string | null,
 *   onCreated?: (docId: string) => void, told the new id, so the list keeps this panel as the address moves to it,
 *   sessions: { rows: object[], ready: boolean, error: unknown, findRow: (id: string) => object | null },
 *   speakers: { speakers: object[], loading: boolean, error: unknown, findSpeaker: (id: string) => object | null },
 * }} props
 */
export default function AdminSessionEditor({ mode, sessionId, onCreated, sessions, speakers: speakerState }) {
  const navigate = useNavigate();
  // The list's view (list or schedule) rides in the address; every way back keeps it.
  const { search } = useLocation();
  const formId = useId();
  const zoneNoteId = useId();
  const call = useAdminApi();
  const reportDeleted = useDeletedRecord();
  const { showToast } = useToast();
  const { eventConfig, features } = useEventConfig();
  const { rows, ready, error: listenerError, findRow } = sessions;
  // The room check states its own limits (roomWarning); a lasting failure is reported.
  useListenerFailureReport('session-room-check', { error: listenerError, hasRows: ready });
  const { speakers, loading: speakersLoading, error: speakersError, findSpeaker } = speakerState;
  const [createdId, setCreatedId] = useState(null);
  const creating = mode === 'create' && !createdId;
  const currentId = mode === 'edit' ? sessionId : createdId;
  const row = !creating ? findRow(currentId) : null;
  const version = useOpenedVersion(row);
  const { open: openVersion } = version;
  const [form, setForm] = useState(EMPTY);
  const [savedForm, setSavedForm] = useState(mode === 'create' ? EMPTY : null);
  const [speakerToAdd, setSpeakerToAdd] = useState('');
  const [error, setError] = useState(null);
  const [errorTitle, setErrorTitle] = useState(undefined);
  // Keep the creation lock through the edit address that creation opens.
  const saveScope = currentId === createdId ? null : currentId;
  const { action, set: setAction, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline, isCurrentRecord } = useAdminSaveState(null, saveScope);
  const saving = action !== null;
  const [status, setStatus] = useState('');
  const errorRef = useRef(null);
  const formRef = useRef(null);
  const speakerFieldRef = useRef(null);
  const adoptedRef = useRef(null);
  const editConflict = useEditConflict();
  const { adopt } = editConflict;
  const lastPublishRef = useRef(false);
  const availableSpeakers = speakers.filter((speaker) => (
    speaker.status !== 'removed' && !form.speakerIds.includes(speaker.id)
  ));
  const availableChoice = availableSpeakers.some((speaker) => speaker.id === speakerToAdd)
    ? speakerToAdd : '';
  const unsaved = savedForm !== null && (
    Boolean(availableChoice) || editorSnapshot(form) !== editorSnapshot(savedForm)
  );
  const localDraft = useEditorDraftRecovery({
    docPath: `cmsSchedule/${currentId ?? 'new'}`, revision: row?.current?.updatedAt,
    value: form, baseline: savedForm, dirty: unsaved, enabled: creating || adoptedRef.current === currentId,
  });
  const leaveGuard = useUnsavedNavigation(unsaved, {
    blocked: action !== null, onDiscard: localDraft.discard,
  });

  useEffect(() => {
    if (mode !== 'edit' || adoptedRef.current === currentId || !ready || !row) return;
    adoptedRef.current = currentId;
    const next = toForm(row);
    setForm(next);
    setSavedForm(next);
    setSpeakerToAdd('');
    setError(null);
    setErrorTitle(undefined);
    adopt(row.current);
    openVersion(row);
  }, [mode, currentId, ready, row, adopt, openVersion]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    const node = formRef.current;
    if (!node) return undefined;
    if (leaveGuard.pending) node.setAttribute('inert', '');
    else node.removeAttribute('inert');
    return () => node.removeAttribute('inert');
  }, [leaveGuard.pending]);

  const [saveAttempted, setSaveAttempted] = useState(false);
  const localErrors = useMemo(() => validateForm(form), [form]);
  const serverErrors = useMemo(() => {
    const map = new Map();
    for (const segment of error?.fieldErrors ?? []) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [error]);
  const errorFor = (field) => (saveAttempted ? localErrors.get(field) : undefined) ?? serverErrors.get(field);
  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  const configuredDays = eventConfig.days ?? [];
  const dayOptions = [
    { value: '', label: 'Select a day' },
    ...configuredDays.map((day, index) => ({
      value: day.id,
      label: dayOptionLabel(day, index, eventConfig.timezone),
    })),
    // A saved session can point at a day the event no longer configures (an
    // operator removed it, or an environment's demo sessions outran its own
    // config/event — #248 review follow-up). A <select> whose value matches
    // none of its <option>s silently shows the first option instead, which
    // reads as "no day chosen" even though the stored value is something
    // else, so the stored value gets an option that says to choose again.
    ...(form.dayId && !configuredDays.some((day) => day.id === form.dayId)
      ? [{ value: form.dayId, label: 'Choose a different event day' }]
      : []),
  ];
  // A session that is part of another takes that session's track unless
  // it names its own.
  const trackOptions = [
    { value: '', label: form.parentId ? 'Same as the session it is part of' : 'No track' },
    ...(eventConfig.tracks ?? []).map((track) => ({
      value: track.letter,
      label: track.name || `Track ${track.letter}`,
    })),
  ];
  // Times in warnings read as the schedule does, on the 12-hour clock. A
  // session on another day (one that meets this one across midnight) names
  // its own day.
  const spanText = (other) => {
    const dayId = other.dayId ?? form.dayId;
    const range = formatSessionTimeRange(eventConfig, { dayId, startTime: other.startTime, endTime: other.endTime });
    const times = range?.endLabel ? `from ${range.startLabel} to ${range.endLabel}` : `from ${other.startTime} to ${other.endTime}`;
    const index = dayId !== form.dayId ? configuredDays.findIndex((day) => day.id === dayId) : -1;
    const day = index >= 0 ? resolveDayLabel(configuredDays[index], index, eventConfig.timezone) : null;
    return day ? `on ${day} ${times}` : times;
  };
  const clockOf = (time) => formatSessionTimeRange(eventConfig, { dayId: form.dayId, startTime: time, endTime: null })?.startLabel ?? time;
  const clashForm = { ...form, id: currentId ?? form.id };
  const formRoomWarning = roomWarning(clashForm, rows, { ready, error: listenerError, eventConfig, span: spanText });
  const formRoomClashes = ready ? roomClashes(clashForm, rows, eventConfig) : [];
  // A speaker picked but not yet added is saved with the session, so the
  // clash check counts them too.
  const formSpeakerClashes = ready
    ? speakerClashes({ ...clashForm, speakerIds: availableChoice ? [...form.speakerIds, availableChoice] : form.speakerIds }, rows, eventConfig)
    : [];
  // Name the published version's clashes that the form does not already list.
  const publishedOnly = (list, formList) => {
    const formKeys = new Set(formList.map(clashKey));
    return list.filter((clash) => !formKeys.has(clashKey(clash)));
  };
  const liveClashes = ready && row?.live
    ? rowClashes({ id: row.id, current: row.live }, rows, eventConfig)
    : { room: [], speaker: [] };
  const liveRoomClashes = publishedOnly(liveClashes.room, formRoomClashes);
  const liveSpeakerClashes = publishedOnly(liveClashes.speaker, formSpeakerClashes);
  const versionWord = (clash) => (clash.version === 'published' ? ' (published version)' : clash.version === 'draft' ? ' (unpublished draft)' : '');
  // A published-version clash names both sessions, the version of each, and
  // the room, day and times read from those versions' own fields. It makes
  // no claim about what the public site shows (#1692).
  const places = eventConfig.venue?.places ?? [];
  const dayName = (dayId) => {
    const index = configuredDays.findIndex((day) => day.id === dayId);
    return index >= 0 ? resolveDayLabel(configuredDays[index], index, eventConfig.timezone) : 'a day the event no longer lists';
  };
  const timesOf = (revision) => {
    const range = formatSessionTimeRange(eventConfig, { dayId: revision.dayId, startTime: revision.startTime, endTime: revision.endTime });
    return range?.endLabel ? `from ${range.startLabel} to ${range.endLabel}` : `from ${revision.startTime} to ${revision.endTime}`;
  };
  const roomName = (key) => (key?.startsWith('location:')
    ? key.slice('location:'.length)
    : places.find((place) => `place:${place.id}` === key)?.name ?? 'a room the venue no longer lists');
  const clashVersion = (clash) => {
    const other = findRow(clash.id);
    if (clash.version === 'published' || (!clash.version && other?.live && !other?.draft)) {
      return { word: 'published version', revision: other?.live };
    }
    if (clash.version === 'draft' || (!clash.version && !other?.live)) return { word: 'unpublished draft', revision: other?.draft };
    return { word: 'published version and draft', revision: other?.draft };
  };
  const liveNote = (clash, shared) => {
    const mine = row.live;
    const { word, revision } = clashVersion(clash);
    const theirs = revision ?? clash;
    const what = shared ?? `are both in ${roomName(roomKeys(theirs, places).find((key) => roomKeys(mine, places).includes(key)))}`;
    const theirDay = theirs.dayId && theirs.dayId !== mine.dayId ? `on ${dayName(theirs.dayId)} ` : '';
    return `This session’s published version and “${clash.title}” (${word}) ${what} on ${dayName(mine.dayId)}: this session ${timesOf(mine)}, “${clash.title}” ${theirDay}${timesOf(theirs)}.`;
  };
  const liveRoomNote = liveRoomClashes.map((clash) => liveNote(clash)).join(' ');
  // Publishing this session also publishes a draft-only parent, so that
  // parent's room clashes go live with it (#1572).
  const parentClash = ready ? draftParentRoomClashes(clashForm, rows, eventConfig) : null;
  const parentRoomNote = parentClash
    ? [
      `Publishing this session also publishes “${parentClash.parent.title}”, the unpublished session it is part of.`,
      ...parentClash.clashes.map((clash) => `“${clash.title}”${versionWord(clash)} is in that session’s room ${spanText(clash)}.`),
    ].join(' ')
    : '';
  const scheduleNote = features.schedule ? '' : 'The public schedule is turned off. The site shows no sessions.';
  const placeWarning = [formRoomWarning, liveRoomNote, liveRoomNote && scheduleNote, parentRoomNote].filter(Boolean).join(' ');
  const placeClashes = [...formRoomClashes, ...liveRoomClashes, ...(parentClash?.clashes ?? [])];
  const peopleClashes = [...formSpeakerClashes, ...liveSpeakerClashes];
  const dayEnd = endsAfterDay(form, configuredDays);
  const placeOptions = [
    { value: '', label: 'No room' },
    ...(eventConfig.venue?.places ?? []).map((place) => ({
      value: place.id,
      label: place.name,
    })),
  ];
  const parentOptions = [
    { value: '', label: 'Not part of another session' },
    ...rows
      .filter((candidate) =>
        candidate.id !== currentId
        && candidate.current.dayId === form.dayId
        && !candidate.current.parentId,
      )
      .map((candidate) => ({ value: candidate.id, label: candidate.current.title || 'Untitled session' })),
  ];
  const speakerNameCounts = new Map();
  for (const speaker of speakers) {
    speakerNameCounts.set(speaker.displayName, (speakerNameCounts.get(speaker.displayName) ?? 0) + 1);
  }
  const speakerLabel = (speaker) => (
    speakerNameCounts.get(speaker.displayName) > 1 && speaker.email
      ? `${speaker.displayName} (${speaker.email})` : speaker.displayName
  );
  const speakerOptions = [
    { value: '', label: availableSpeakers.length ? 'Choose a speaker' : 'No speakers to add' },
    ...availableSpeakers.map((speaker) => ({ value: speaker.id, label: speakerLabel(speaker) })),
  ];
  const speakerWarning = peopleClashes.length ? (
    <>
      {formSpeakerClashes.map((clash) => {
        const names = clash.speakerIds.map((id) => findSpeaker(id)?.displayName ?? 'A speaker').join(' and ');
        return `${names} ${clash.speakerIds.length > 1 ? 'are' : 'is'} also in “${clash.title}”${versionWord(clash)} ${spanText(clash)}. `;
      }).join('')}
      {liveSpeakerClashes.map((clash) => {
        const names = clash.speakerIds.map((id) => findSpeaker(id)?.displayName ?? 'A speaker').join(' and ');
        return `${liveNote(clash, `both list ${names}`)} `;
      }).join('')}
      {liveSpeakerClashes.length > 0 && scheduleNote ? `${scheduleNote} ` : ''}
      You can still save.
      <ClashLinks clashes={peopleClashes} search={search} />
    </>
  ) : '';

  function addSpeaker() {
    set({ speakerIds: [...form.speakerIds, availableChoice] });
    setSpeakerToAdd('');
    speakerFieldRef.current?.querySelector('select')?.focus();
  }

  function removeSpeaker(id) {
    set({ speakerIds: form.speakerIds.filter((speakerId) => speakerId !== id) });
    speakerFieldRef.current?.querySelector('select')?.focus();
  }

  async function save({ publish = false } = {}) {
    if (saving) return;
    // The submit control stays enabled while a field is invalid (#219). A
    // disabled control announces nothing, so an operator who pastes a bad
    // value and presses Save would get silence. Pressing it now moves the
    // operator to the field that stopped the save, and sends nothing.
    if (localErrors.size > 0) {
      // The page's own list replaces the server's list of fields. A notice of what was stored stays.
      flushSync(() => {
        setSaveAttempted(true);
        if (isFieldRefusal(error) && !errorTitle) setError(null);
      });
      focusFirstError(formRef.current);
      return;
    }
    const withSpeaker = availableChoice ? { ...form, speakerIds: [...form.speakerIds, availableChoice] } : form;
    const nextForm = creating
      ? lockSessionId(withSpeaker, rows.map((candidate) => candidate.id))
      : withSpeaker;
    if (nextForm !== form) setForm(nextForm);
    setSpeakerToAdd('');
    const docId = creating ? nextForm.id : currentId;
    if (!beginSave(publish ? 'publish' : 'draft')) return;
    setSaveAttempted(false);
    lastPublishRef.current = publish;
    setError(null);
    setErrorTitle(undefined);
    setStatus('');
    let stage = 'save';
    const fields = sessionFields(nextForm);
    try {
      // Keep translation edits saved by another organizer after this form opened.
      if (!creating && !editConflict.unsure('translations') && editorSnapshot(nextForm.translations) === editorSnapshot(savedForm?.translations)) {
        delete fields.translations;
      }
      // An unrelated edit must preserve speaker links added or removed since this form opened.
      if (creating || editConflict.unsure('speakerIds') || editorSnapshot(nextForm.speakerIds) !== editorSnapshot(savedForm?.speakerIds)) {
        fields.speakerIds = nextForm.speakerIds;
      }
      const expected = editConflict.expected(Object.keys(fields), fields, row?.current);
      const body = { collection: 'cmsSchedule', docId, fields, visible: nextForm.visible };
      const saved = creating
        ? await createContent(call, body, expected)
        : await call('cmsUpdateContent', { ...body, ...(expected ? { expected } : {}) }, { alreadyDone: 'unconfirmed' });
      if (isCurrentRecord()) {
        if (creating) adopt(fields);
        else {
          editConflict.merge(fields);
          editConflict.clear();
        }
        if (creating) {
          adoptedRef.current = docId;
          setCreatedId(docId);
          onCreated?.(docId);
        }
        localDraft.saved(nextForm, form);
        setSavedForm(nextForm);
        version.saved(saved?.savedAt);
      }
      let message = 'Draft saved. It is not live until you publish it.';
      if (publish) {
        stage = 'publish';
        // Use the fields just saved. `row` still has the parent from before
        // this edit, so publishing from it can include an unrelated draft.
        const publishRow = { id: docId, current: fields };
        const ids = publishSetForSession(publishRow, rows);
        // This session's stamp is the one its save returned; a parent in the
        // set is published as the list shows it (#1790).
        const stamps = {
          cmsSchedule: {
            ...reviewedAt('cmsSchedule', ids, rows).cmsSchedule,
            ...savedStamp('cmsSchedule', docId, saved).cmsSchedule,
          },
        };
        const response = await call('cmsPublish', { collection: 'cmsSchedule', docIds: ids, reviewedAt: stamps }, { alreadyDone: 'unconfirmed' });
        const verdict = summarizePublish(response, 'cmsSchedule', ids, 'sessions');
        if (!verdict.ok) throw new Error(verdict.message);
        if (isCurrentRecord()) version.published();
        message = verdict.message;
      }
      if (!isCurrentRecord()) return;
      setStatus(message);
      if (mode === 'create') {
        showToast(publish ? message : 'Session draft saved.', { announce: false });
        navigate(`${sessionPath(docId)}${search}`, { replace: true, state: { keepScroll: true } });
      }
    } catch (err) {
      if (isCurrentRecord()) editConflict.noteLost(err, fields);
      if (captureUnconfirmed(err)) return;
      if (!isCurrentRecord()) return;
      if (editConflict.capture(err)) {
        // The record is there, so this form updates it from now on.
        if (creating) {
          adoptedRef.current = docId;
          setCreatedId(docId);
          onCreated?.(docId);
        }
        return;
      }
      if (stage === 'publish') setErrorTitle('The draft is saved, and it is not published');
      setError(plannerError(err));
    } finally {
      setAction(null);
    }
  }

  function discardMine() {
    const latest = toForm(row);
    setForm(latest);
    setSavedForm(latest);
    setSpeakerToAdd('');
    adopt(row?.current);
    openVersion(row);
  }

  // Their version in the words the form uses: a day, room or session by name.
  function conflictValue(field, value) {
    const named = (options) => options.find((option) => option.value === (value ?? ''))?.label;
    if (field === 'dayId') return named(dayOptions) ?? 'Empty';
    if (field === 'placeId') return named(placeOptions) ?? 'Empty';
    if (field === 'track') return named(trackOptions) ?? 'Empty';
    if (field === 'parentId') return value ? findRow(value)?.current?.title || 'Untitled session' : 'Empty';
    if (field === 'speakerIds') {
      return Array.isArray(value) && value.length > 0 ? value.map((id) => findSpeaker(id)?.displayName ?? 'A speaker').join(', ') : 'Empty';
    }
    if (field === 'materialsNotNeeded') return value === true ? 'No' : 'Yes';
    if (field === 'cancelled') return value === true ? 'Yes' : 'No';
    return typeof value === 'string' && value.trim() ? value : 'Empty';
  }

  async function remove(expected) {
    setAction('delete');
    setError(null);
    setErrorTitle(undefined);
    try {
      const deleted = await call('cmsDeleteContent', { collection: 'cmsSchedule', docId: currentId, expected });
      if (!isCurrentRecord()) return;
      reportDeleted({ ...deleted, collection: 'cmsSchedule', docId: currentId, editorPath: sessionPath(currentId) }, SESSIONS_LIST);
    } catch (err) {
      if (!isCurrentRecord()) return;
      if (err?.code === 'stale-confirmation') version.refused();
      setErrorTitle('The session was not deleted');
      setError(plannerError(err));
    } finally {
      setAction(null);
    }
  }

  const close = () => leaveGuard.leave(`${SESSIONS_LIST}${search}`, { state: { keepScroll: true } });
  // The command menu's recent records name the session as it is stored.
  useCommandRecent(row?.current?.title ?? null);

  if (mode === 'edit' && createdId !== currentId && ready && !row) {
    return (
      <SidePanel title="Session not found" onClose={close}>
        <AdminEmptyState
          title="No such session"
          description="That session may have been deleted. Close this panel to choose another."
          action={<Link to={SESSIONS_LIST} state={{ keepScroll: true }} className={secondaryButtonClass}>Back to sessions</Link>}
        />
      </SidePanel>
    );
  }

  if (mode === 'edit' && adoptedRef.current !== currentId) {
    return (
      <SidePanel title="Session" onClose={close}>
        {!ready && listenerError
          ? <Notice tone="caution" message="The session did not load. Reconnecting…" />
          : <AdminLoadingState recover label="Loading session…" />}
      </SidePanel>
    );
  }

  // A talk is still on if its live version or its draft says so: publishing
  // this session does not publish a cancellation saved on a talk.
  const talksStillOn = rows
    .filter((other) => !creating && [other.live, other.current]
      .some((version) => version?.parentId === currentId && !sessionCancelled(version)))
    .map((other) => `“${other.current.title || 'Untitled session'}”`);
  const selectedSpeakers = form.speakerIds.map((id) => findSpeaker(id)).filter(Boolean);

  return (
    <SidePanel
      title={creating ? 'New session' : form.title || 'Session'}
      holdKey={creating ? null : `cmsSchedule/${currentId}`}
      busy={action !== null}
      onClose={close}
      status={(
        <span className="flex flex-wrap items-center gap-xs">
          {mode === 'edit' ? <RecordState state={row?.state} /> : null}
          {unsaved ? <UnsavedEditBadge /> : null}
        </span>
      )}
      menu={mode === 'edit' ? (
        <Link
          to={`/schedule/${encodeURIComponent(sessionId)}?preview=1`}
          target="_blank"
          rel="noreferrer"
          className={linkButtonClass}
        >
          Preview draft
          {/* The preview opens a tab, so it says so inside its own name
              (issue 236). */}
          <NewTabNote />
        </Link>
      ) : null}
      footer={(
        <>
          {status || error
            ? <EditorActionFeedback unsaved={unsaved} status={status} error={error} errorTitle={errorTitle} />
            : <span className="text-admin-sm text-admin-ink-secondary">{creating ? 'Save a draft, or publish it to the schedule.' : 'Changes stay in the draft until you publish.'}</span>}
          <span className="flex shrink-0 items-center gap-xs">
            <button
              type="submit"
              form={formId}
              className={secondaryButtonClass}
              disabled={saving}
              aria-busy={action === 'draft' || undefined}
            >
              <BusyLabel busy={action === 'draft'} pending="Saving the session…">Save draft</BusyLabel>
            </button>
            <button
              type="button"
              className={primaryButtonClass}
              disabled={saving}
              aria-busy={action === 'publish' || undefined}
              onClick={() => save({ publish: true })}
            >
              <BusyLabel busy={action === 'publish'} pending="Publishing the session…">Publish</BusyLabel>
            </button>
          </span>
        </>
      )}
    >
      <form
        id={formId}
        ref={formRef}
        className="flex flex-col gap-md"
        noValidate
        onSubmit={(event) => { event.preventDefault(); save(); }}
      >
        <AdminPendingSave busy={action === 'draft' || action === 'publish'} to={mode === 'create' ? SESSIONS_LIST : '.'} unconfirmed={unconfirmedSave} offline={offline} />
        <EditorDraftRecovery draft={localDraft} onRestore={setForm} />
        <ServerErrorSummary error={error} errorRef={errorRef} title={errorTitle} formRef={formRef} />
        <FormErrorSummary formRef={formRef} active={saveAttempted} />
        <EditConflictNotice
          conflict={editConflict.conflict}
          latest={row?.current}
          labels={CONFLICT_LABELS}
          format={conflictValue}
          timeZone={eventConfig.timezone}
          busy={saving}
          onSaveMine={() => {
            editConflict.overrule(row?.current);
            save({ publish: lastPublishRef.current });
          }}
          onDiscardMine={discardMine}
        />
        {leaveGuard.pending ? createPortal(
          <UnsavedChangesDialog
            onStay={leaveGuard.stay}
            onDiscard={leaveGuard.discard}
            canDiscard={leaveGuard.canDiscard}
          />,
          document.body,
        ) : null}

        <TextField
          label="Public title"
          value={form.title}
          onChange={(value) => set({ title: value })}
          error={errorFor('title')}
          required
        />
        <TextAreaField
          label="Public description"
          hint="What attendees will learn or do."
          rows={5}
          value={form.description}
          onChange={(value) => set({ description: value })}
          error={errorFor('description')}
        />
        <ContentTranslations kind="session" record={form} onChange={(translations) => set({ translations })}
          labels={{ title: 'public title', description: 'public description' }} errorFor={errorFor} />

        <div className="admin-session-when planner-fields grid gap-sm sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <SelectField
            label="Day"
            value={form.dayId}
            onChange={(value) => set({ dayId: value, parentId: '' })}
            options={dayOptions}
            error={errorFor('dayId')}
          />
          <TextField
            label="Start time"
            type="time"
            value={form.startTime}
            onChange={(value) => set({ startTime: value })}
            error={errorFor('startTime')}
            aria-describedby={zoneNoteId}
          />
          <TextField
            label="End time"
            type="time"
            value={form.endTime}
            onChange={(value) => set({ endTime: value })}
            error={errorFor('endTime')}
            warning={dayEnd ? `This session ends at ${clockOf(form.endTime)}, after the event day ends at ${clockOf(dayEnd)}. You can still save it.` : ''}
            aria-describedby={zoneNoteId}
          />
        </div>
        <p id={zoneNoteId} className={fieldHintClass}>
          {eventConfig.timezone
            ? `Start and end times are in the event time zone, ${describeTimeZone(eventConfig.timezone)}.`
            : 'The event has no time zone set. Set it in Event settings.'}
        </p>
        <div className="planner-fields grid gap-sm sm:grid-cols-2">
          <SelectField
            label="Room"
            value={form.placeId}
            onChange={(value) => set({ placeId: value })}
            options={placeOptions}
            error={errorFor('placeId')}
            warning={placeWarning ? <>{placeWarning}<ClashLinks clashes={placeClashes} search={search} /></> : ''}
          />
          <SelectField
            label="Track"
            value={form.track}
            onChange={(value) => set({ track: value })}
            options={trackOptions}
            error={errorFor('track')}
          />
        </div>
        <TextField
          label="Location shown to attendees"
          optional
          width="lg"
          hint="Leave this empty to show the name of the room."
          placeholder="Main hall, second floor"
          value={form.location}
          onChange={(value) => set({ location: value })}
          error={errorFor('location')}
        />
        <SelectField
          label="Part of"
          optional
          width="md"
          hint="For a talk inside a block, such as a breakout in a workshop afternoon."
          value={form.parentId}
          onChange={(value) => set({ parentId: value })}
          options={parentOptions}
          error={errorFor('parentId')}
        />

        {speakersLoading ? <Notice message="Loading speakers…" /> : speakersError ? (
          <Notice tone="caution" message="Speakers could not be loaded. Reconnecting." />
        ) : (
          <div ref={speakerFieldRef} className="flex flex-col gap-3xs">
            <span className={fieldLabelClass} id={`${formId}-speakers`}>Speakers</span>
            {form.speakerIds.length > 0 ? (
              <ul className="flex flex-col gap-3xs" aria-label="Session speakers">
                {form.speakerIds.map((id) => {
                  const speaker = findSpeaker(id);
                  const name = speaker ? speakerLabel(speaker) : 'Unavailable speaker';
                  return (
                    <li key={id} className="flex items-center justify-between gap-xs text-admin-base text-admin-ink">
                      <span className="min-w-0 break-words">{name}</span>
                      <RemoveItemButton name={`Remove ${name}`} unavailable={saving} onClick={() => removeSpeaker(id)} />
                    </li>
                  );
                })}
              </ul>
            ) : <p className="text-admin-sm text-admin-ink-secondary">No speakers yet.</p>}
            <div className="flex flex-wrap items-end gap-xs">
              <div className="min-w-0 flex-1">
                <SelectField
                  label="Speaker to add"
                  width="md"
                  value={availableChoice}
                  onChange={setSpeakerToAdd}
                  options={speakerOptions}
                  error={errorFor('speakerIds')}
                  warning={speakerWarning}
                  disabled={saving}
                />
              </div>
              <AddItemButton unavailable={saving || !availableChoice} onClick={addSpeaker}>Add speaker</AddItemButton>
            </div>
          </div>
        )}

        <TextField
          label="Recording link"
          optional
          width="lg"
          type="url"
          hint="Add the public recording when it is ready to watch."
          value={form.recordingUrl}
          onChange={(value) => set({ recordingUrl: value })}
          error={errorFor('recordingUrl')}
        />
        <Switch
          hint="Turn off for sessions that do not need slides or other files."
          label="Request speaker materials"
          checked={!form.materialsNotNeeded}
          onChange={(value) => set({ materialsNotNeeded: !value })}
        />
        <Switch
          hint="The session stays on the schedule and says that it is cancelled. Nobody can newly save it, and its speakers get no reminders about it. Turn this off to bring the session back. Takes effect when you publish."
          label="This session is cancelled"
          checked={form.cancelled}
          onChange={(value) => set({ cancelled: value })}
        />
        {form.cancelled && talksStillOn.length > 0 ? (
          <Notice tone="caution" message={`These sessions are part of this one and are not cancelled yet: ${talksStillOn.join(', ')}. Cancel and publish each one that will not take place.`} />
        ) : null}
        <Switch
          hint="Takes effect when you publish."
          label="Show on the schedule"
          checked={form.visible}
          onChange={(value) => set({ visible: value })}
        />
      </form>

      {mode === 'edit' ? (
        <div className="mt-md flex flex-col gap-md">
          {/* A cancellation the site shows now. Nothing is sent from here. */}
          {sessionCancelled(row?.live) && row.live.visible === true ? <TellPeople row={row} /> : null}
          <WhereThisShows row={row} form={form} speakers={selectedSpeakers} />
          <section aria-labelledby="session-remove" className="flex flex-col items-start gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md">
            <h3 id="session-remove" className={sectionTitleClass}>Delete</h3>
            <DestructiveConfirm
              trigger="Delete this session"
              triggerIcon="delete"
              title={`Delete ${form.title || 'this session'}`}
              confirmLabel="Delete this session"
              busyLabel="Deleting the session…"
              busy={action === 'delete'}
              disabled={saving}
              consequence="The live session and its draft are removed. A session that others are part of cannot be deleted until they are moved."
              permanence={<RecordRecovery collection="cmsSchedule" docId={currentId} />}
              seen={version.seen}
              onConfirm={remove}
            />
          </section>
        </div>
      ) : null}
    </SidePanel>
  );
}
