// The event editor (#685): create or edit one event of an organization site
// through the generic content endpoints, and publish it with cmsPublish. The
// id is the event's page address, so a new address moves the draft, and the
// first publish fixes it.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { contentLanguages } from 'shared/contentLanguages';
import { EVENTS_PATH } from 'shared/smallEvent';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useToast } from '../../contexts/ToastContext.jsx';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import { useComingSoon } from '../../lib/launchSource.js';
import { useAdminApi } from '../adminApi.js';
import { useCommandRecent } from '../commandMenuRecents.js';
import { inNewRow } from '../newRows.js';
import { contentError, isFieldRefusal } from '../contentError.js';
import { useDeletedRecord } from '../deletionUndo.jsx';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { summarizePublish } from '../publishResult.js';
import { reviewedAt, savedStamp } from '../publishStamps.js';
import { changedSmallEventFields, copiedEventForm, meetingLinkIn, needsMeetingLink, slugFor, smallEventFields, smallEventForm, smallEventFormErrors, withEnd, withStart, withoutMeetingLink } from '../smallEventDoc.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import EditorDraftRecovery, { useEditorDraftRecovery } from '../components/EditorDraftRecovery.jsx';
import AdminPendingSave, { mayBeStored, useAdminSaveState } from '../components/AdminPendingSave.jsx';
import DraftRecordPanel, { panelSectionTitleClass } from '../components/DraftRecordPanel.jsx';
import EventDateTimeField from '../components/EventDateTimeField.jsx';
import EventMeetingSection from '../components/EventMeetingSection.jsx';
import EventCoOrganizerFields from '../components/EventCoOrganizerFields.jsx';
import EventPeopleFields from '../components/EventPeopleFields.jsx';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import RecordRecovery from '../components/RecordRecovery.jsx';
import RichTextField from '../components/RichTextField.jsx';
import SidePanel from '../components/SidePanel.jsx';
import TimeZoneField from '../components/TimeZoneField.jsx';
import { useSignupEmailChoice } from '../components/signupEmailChoice.jsx';
import { AdminEmptyState, AdminLoadingState } from '../components/adminChrome.jsx';
import {
  CheckboxField, DestructiveConfirm, FieldError, Notice, SelectField, ServerErrorSummary, TextAreaField, TextField, secondaryButtonClass,
} from '../components/formControls.jsx';
import ContentTranslations from '../components/ContentTranslations.jsx';
import ImagePicker from '../components/media/ImagePicker.jsx';
import WideCrop from '../components/media/WideCrop.jsx';
import { useOpenedVersion } from '../openedVersion.js';

const COLLECTION = 'cmsEvents';
const LIST = '/admin/events';
const FORMATS = [
  { value: 'online', label: 'Online' },
  { value: 'in_person', label: 'In person' },
  { value: 'hybrid', label: 'In person and online' },
];
const TYPES = ['Webinar', 'Workshop', 'Press briefing', 'Conference'];
const LABELS = {
  slug: 'Page address', title: 'Title', subtitle: 'Summary', eventType: 'Type', linkUrl: 'Event site', timezone: 'Time zone',
  startsAt: 'Start', endsAt: 'End', format: 'Format', venueName: 'Venue', venueAddress: 'Venue address', description: 'Description',
  image: 'Picture', alt: 'Alt text', color: 'Color', people: 'People', cancelled: 'Cancelled', visible: 'Visibility',
  signup: 'Sign-up', capacity: 'Places', coOrganizers: 'Co-organizers',
};
// The server names a field of one person or organization by its place in the list.
const ROW_NAMES = { people: 'Person', coOrganizers: 'Co-organizer' };

/** The color input shows black for no color, so "none" is a control of its own. */
function ColorField({ value, onChange, error }) {
  return (
    <div className="flex items-end gap-xs">
      <input type="color" aria-label="Color picker" value={/^#[0-9a-f]{6}$/i.test(value) ? value : undefined}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-admin-control w-12 rounded-admin-small border-admin-hairline border-admin-rule-control bg-admin-ground-input p-3xs" />
      <div className="min-w-0 flex-1">
        <TextField label="Color" hint="The background of this event when it is the flagship. Leave it blank for the site’s own." width="sm" value={value} onChange={onChange} error={error} />
      </div>
    </div>
  );
}

/** Mounted by the list while an event, or the new one, is open; the list owns the listeners. */
export default function AdminEventEditor({ mode, eventId, events }) {
  const navigate = useNavigate();
  const { call, dialog: emailDialog } = useSignupEmailChoice(useAdminApi());
  const reportDeleted = useDeletedRecord();
  const { showToast } = useToast();
  const { eventConfig } = useEventConfig();
  const comingSoon = useComingSoon();
  // Spanish fields only while the site offers Spanish (#2440).
  const spanishOn = contentLanguages(eventConfig).available.includes('es');
  const { rows, ready, error: listenerError, findRow } = events;
  const formId = useId();
  const [{ form, savedForm }, setEditor] = useState(() => {
    const blank = smallEventForm(null, eventConfig.timezone);
    return { form: blank, savedForm: blank };
  });
  // null while the address is the stored one, or follows the title of a new event.
  const [typedSlug, setTypedSlug] = useState(null);
  // A new event can start as a copy of the one that ?from= names. `taken` holds the addresses in use when
  // the copy was made: a save that is still under way must not find its own address among them.
  const from = useSearchParams()[0].get('from');
  const [copy, setCopy] = useState(null);
  // The id a save gave this event, until the route has it (null for a new event).
  const [given, setGiven] = useState(null);
  // The address a move sent when its answer was lost, until the list shows it or a save is confirmed.
  const [lostMove, setLostMove] = useState(null);
  // 'draft' or 'publish' once that press was refused; publishing asks for more.
  const [attempted, setAttempted] = useState(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const [timeProblems, setTimeProblems] = useState({});
  const [error, setError] = useState(null);
  const [errorTitle, setErrorTitle] = useState(undefined);
  const [status, setStatus] = useState('');
  // The meeting link saves apart from the event. Each opened event starts it afresh.
  const [meeting, setMeeting] = useState({ unsaved: false, saving: false, hasLink: false, ready: false });
  const meetingRef = useRef(null);
  const [opening, setOpening] = useState(0);
  const errorRef = useRef(null);
  const formRef = useRef(null);
  const adoptedRef = useRef(null);
  const observedRef = useRef(null);
  const lastPublishRef = useRef(false);
  // The draft this editor saved last, which its listener may not show yet.
  const savedAtRef = useRef(null);
  const editConflict = useEditConflict();
  const { adopt, merge, unsure } = editConflict;
  const editorRef = useRef(null);
  editorRef.current = { form, savedForm, conflict: editConflict.conflict };

  const givenId = given && (given.route === eventId || given.id === eventId) ? given.id : null;
  const creating = mode === 'create' && !givenId;
  const storedId = givenId ?? eventId;
  const slug = typedSlug ?? storedId ?? slugFor(form.title, copy?.taken);
  const docId = storedId ?? slug;
  const moving = !creating && slug !== docId;
  const row = creating ? null : findRow(docId);
  const version = useOpenedVersion(row);
  const { open: openVersion } = version;
  // One save state for the whole create: its id changes while the title is typed.
  const { action, set: setAction, begin: beginSave, capture: captureUnconfirmed, unconfirmed, offline, isCurrentRecord } = useAdminSaveState(null, mode === 'edit' ? eventId : 'new');
  // The title can change the address while the first create is unconfirmed.
  const held = creating && unconfirmed;
  const saving = action !== null || held;

  const source = mode === 'create' && from && !copy ? findRow(from) : null;
  useEffect(() => {
    if (!ready || !source) return;
    const copied = copiedEventForm(source.current);
    setCopy({ title: copied.title.trim() || 'Untitled event', taken: new Set(rows.map((item) => item.id)) });
    setEditor({ form: copied, savedForm: copied });
  }, [ready, source, rows]);

  // Open the stored event, and keep the fields nobody touched current.
  useEffect(() => {
    if (mode !== 'edit' || !ready || !row || (adoptedRef.current === docId && saving)) return;
    const incoming = smallEventForm(row.current);
    const observed = observedRef.current;
    observedRef.current = incoming;
    if (adoptedRef.current === docId) {
      const changed = changedSmallEventFields(incoming, observed);
      if (!changed.size) return;
      const shown = editorRef.current;
      const edited = changedSmallEventFields(shown.form, shown.savedForm);
      const taken = [...changed].filter((field) => !edited.has(field) && !unsure(field));
      if (taken.length > 0 && !shown.conflict) merge(Object.fromEntries(taken.map((field) => [field, row.current[field]])));
      const pick = (fields) => Object.fromEntries(fields.map((field) => [field, incoming[field]]));
      setEditor((current) => ({ form: { ...current.form, ...pick(taken) }, savedForm: { ...current.savedForm, ...pick([...changed]) } }));
      return;
    }
    adoptedRef.current = docId;
    savedAtRef.current = null;
    adopt(row.current);
    setOpening((count) => count + 1);
    openVersion(row);
    setEditor({ form: incoming, savedForm: incoming });
    setAttempted(null);
    setError(null);
    setErrorTitle(undefined);
    setStatus('');
  }, [mode, docId, ready, row, saving, adopt, merge, openVersion, unsure]);

  // The list shows that the lost move was stored: this form goes on at the new address.
  const lostId = lostMove?.route === eventId ? lostMove.id : null;
  const moved = lostId !== null && !row && Boolean(findRow(lostId));
  useEffect(() => {
    if (!moved) return;
    adoptedRef.current = lostId;
    setGiven({ route: eventId, id: lostId });
    setTypedSlug((current) => (current === lostId ? null : current));
    setLostMove(null);
    // A save sent to the old address meanwhile was refused only for the address.
    setError((current) => (current?.status === 404 ? null : current));
  }, [moved, lostId, eventId]);

  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  useFocusFirstError(formRef, focusRequest);

  const errorsFor = (publish) => {
    const errors = smallEventFormErrors(form, { slug: creating || moving ? slug : null, taken: (id) => Boolean(findRow(id)), publish });
    for (const [field, problem] of Object.entries(timeProblems)) if (problem) errors.set(field, problem);
    return errors;
  };
  const localErrors = errorsFor(attempted === 'publish');
  const serverErrors = useMemo(() => new Map((error?.fieldErrors ?? []).map((item) => [item.field, item.message])), [error]);
  const errorFor = (field) => (attempted && !inNewRow(form, field) ? localErrors.get(field) : undefined) ?? serverErrors.get(field);
  const editedFields = changedSmallEventFields(form, savedForm);
  // While a new address is saved, or its answer is lost, the list can lose the old one first.
  const copying = mode === 'create' && Boolean(from) && !copy;
  const missing = (copying && ready && !source) || (mode === 'edit' && !givenId && ready && !row && !saving && lostId === null);
  const unsaved = !missing && (editedFields.size > 0 || moving || (creating && typedSlug !== null));
  const localDraft = useEditorDraftRecovery({
    docPath: `cmsEvents/${creating ? `new:${from ?? ''}` : docId}`, revision: row?.current?.updatedAt,
    value: { ...form, typedSlug }, baseline: { ...savedForm, typedSlug: null }, dirty: unsaved, enabled: creating ? !copying || Boolean(copy) : adoptedRef.current === docId,
  });
  const leaveGuard = useUnsavedNavigation(unsaved || meeting.unsaved || meeting.saving, {
    blocked: action !== null || meeting.saving, onDiscard: localDraft.discard,
  });
  const close = () => leaveGuard.leave(LIST, { state: { keepScroll: true } });
  useCommandRecent(row?.current?.title);
  const patch = (field, update) => {
    setEditor((current) => ({ ...current, form: update(current.form) }));
  };
  const set = (field) => (value) => patch(field, (current) => ({ ...current, [field]: value }));
  // The number of places hides with sign-up, so a wrong number cannot stay behind and stop a save.
  const setSignup = (value) => patch('signup', (current) => ({
    ...current, signup: value, ...(!value && localErrors.has('capacity') ? { capacity: savedForm.capacity } : {}),
  }));
  const field = (key) => ({ label: LABELS[key], value: form[key], onChange: set(key), error: errorFor(key) });
  const timeProblem = (key) => (problem) => setTimeProblems((current) => (current[key] === problem ? current : { ...current, [key]: problem }));

  async function storeMeeting(id, publish) {
    const stored = await (meetingRef.current?.save(id, publish) ?? {});
    if (stored) return stored;
    throw Object.assign(new Error('The meeting details were not saved. Read the message under Meeting link, then try again.'), { contentPublishResult: true });
  }

  async function save({ publish = false } = {}) {
    if (saving) return;
    if (errorsFor(publish).size > 0) {
      setAttempted(publish ? 'publish' : 'draft');
      // The copy ends the grace of new rows, so this refusal marks them too.
      setEditor((current) => ({ ...current, form: structuredClone(current.form) }));
      // The page's own list replaces the server's list of fields. A notice of what was stored stays.
      if (isFieldRefusal(error) && !errorTitle) setError(null);
      setFocusRequest((count) => count + 1);
      return;
    }
    if (meetingRef.current?.check() === false) return;
    if (!beginSave(publish ? 'publish' : 'draft')) return;
    setAttempted(null);
    lastPublishRef.current = publish;
    setError(null);
    setErrorTitle(undefined);
    setStatus('');
    const values = smallEventFields(form);
    const fields = creating ? values : Object.fromEntries(Object.entries(values).filter(([key]) => editedFields.has(key) || editConflict.unsure(key)));
    const body = { collection: COLLECTION, docId, fields };
    if (creating || editedFields.has('visible') || editConflict.unsure('visible')) body.visible = form.visible;
    // The title goes with a new address, so the server knows a repeat of this save.
    if (moving) {
      fields.title = values.title;
      body.moveTo = slug;
    }
    const sent = { ...fields, ...('visible' in body ? { visible: body.visible } : {}) };
    let stage = 'save';
    let meetingSave;
    try {
      let saved;
      if (creating) {
        saved = await call('cmsCreateContent', body, { alreadyDone: 'unconfirmed' });
        if (isCurrentRecord()) {
          observedRef.current = form;
        }
      } else {
        // A link that left the description must be stored before the event is.
        meetingSave = await storeMeeting(docId, publish);
        editConflict.refuseReverts(sent, row?.current);
        const expected = Object.keys(sent).length ? editConflict.expected(Object.keys(sent), sent, row?.current) : undefined;
        saved = await call('cmsUpdateContent', { ...body, ...(expected ? { expected } : {}),
          // A publish follows, and it must not take along a draft that was not shown here.
          ...(publish ? { reviewedAt: Math.max(reviewedAt(COLLECTION, [docId], row ? [row] : [])[COLLECTION][docId] ?? 0, savedAtRef.current ?? 0) || null } : {}),
        }, { alreadyDone: 'unconfirmed' });
      }
      savedAtRef.current = saved?.savedAt ?? null;
      if (isCurrentRecord()) {
        setLostMove(null);
        if (creating || moving) {
          adoptedRef.current = slug;
          setGiven({ route: eventId, id: slug });
          // An address typed while the save ran stays, as an unsaved edit.
          setTypedSlug((current) => (current === typedSlug ? null : current));
        }
        if (creating) adopt(sent);
        else {
          merge(sent);
          editConflict.clear();
        }
        version.saved(saved?.savedAt);
        localDraft.saved({ ...form, typedSlug: null }, { ...form, typedSlug });
        setEditor((current) => ({ ...current, savedForm: form }));
      }
      if (creating && isCurrentRecord()) {
        stage = 'meeting';
        meetingSave = await storeMeeting(slug, publish);
      }
      let message = 'Draft saved. It is not live until you publish it.';
      if (publish) {
        stage = 'publish';
        const response = await call('cmsPublish', {
          collection: COLLECTION, docIds: [slug], reviewedAt: savedStamp(COLLECTION, slug, saved),
          ...(meetingSave?.stagedRevision ? { meetingRevision: meetingSave.stagedRevision } : {}),
        }, { alreadyDone: 'unconfirmed' });
        const verdict = summarizePublish(response, COLLECTION, [slug], 'events');
        if (!verdict.ok) throw Object.assign(new Error(verdict.message), { contentPublishResult: true });
        if (isCurrentRecord()) {
          meetingSave?.finish?.();
          version.published();
        }
        message = comingSoon && form.visible ? 'Published. Visitors see it when you open the site.' : 'Published.';
        // The first publish fixes the address.
        if (isCurrentRecord()) setTypedSlug(null);
      }
      if (!isCurrentRecord()) return;
      setStatus(message);
      if (mode === 'create') showToast(message, { announce: false });
      if (slug !== eventId) navigate(`${LIST}/${slug}`, { replace: true, state: { keepScroll: true } });
    } catch (err) {
      if (!creating && isCurrentRecord() && stage === 'save') {
        editConflict.noteLost(err, sent);
        if (moving && stage === 'save' && mayBeStored(err)) setLostMove({ route: eventId, id: slug });
      }
      if (captureUnconfirmed(err)) return;
      if (!isCurrentRecord()) return;
      if (editConflict.capture(err)) return;
      if (stage === 'publish' && mode === 'edit' && moving) navigate(`${LIST}/${slug}`, { replace: true, state: { keepScroll: true } });
      if (stage === 'publish') setErrorTitle('The draft is saved, and it is not published');
      if (stage === 'meeting') setErrorTitle(publish ? 'The draft is saved, and it is not published' : 'The draft is saved without its meeting link');
      setError(contentError(err, { fallback: stage === 'publish' ? 'Publishing did not finish. Your draft is saved. Try again.' : undefined, labels: LABELS, named: ROW_NAMES }));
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
      reportDeleted({ ...deleted, collection: COLLECTION, docId, editorPath: `${LIST}/${docId}` }, LIST);
    } catch (err) {
      if (!isCurrentRecord()) return;
      if (err?.code === 'has-signups') {
        setErrorTitle('This event was not deleted');
        setError({ message: err.message, fieldErrors: [], status: err.status });
        return;
      }
      if (err?.code === 'stale-confirmation') version.refused();
      setErrorTitle('Could not delete. Try again.');
      setError(contentError(err, { fallback: 'This event could not be deleted. Try again.', labels: LABELS, named: ROW_NAMES }));
    } finally {
      setAction(null);
    }
  }

  if (missing || copying || (mode === 'edit' && adoptedRef.current !== docId)) {
    return (
      <SidePanel title="Event" onClose={close}>
        {missing ? (
          <AdminEmptyState title="No such event" description="That event does not exist. It may have been deleted."
            action={<Link to={LIST} className={secondaryButtonClass}>Open the event list</Link>} />
        ) : !ready && listenerError ? (
          <Notice tone="caution" message="This event could not load. Check your connection and try again." />
        ) : <AdminLoadingState recover label="Loading event…" />}
      </SidePanel>
    );
  }

  const types = [...new Set([...TYPES, ...rows.map((item) => item.current.eventType?.trim()).filter(Boolean)])];
  const linkMissing = !creating && needsMeetingLink(row?.live, form) && events.lacksLink(docId);
  const inPerson = form.format !== 'online';
  const publicLink = meetingLinkIn(form.description) ?? meetingLinkIn(form.translations?.es?.description);
  const takesMeeting = form.format !== 'in_person' && !form.linkUrl;
  const time = (key, onChange) => (
    <EventDateTimeField label={LABELS[key]} value={form[key]} timeZone={form.timezone} onChange={onChange} onProblemChange={timeProblem(key)}
      showError={attempted !== null} error={errorFor(key)} emptySummary="Not set. You need it before you publish." />
  );
  return (
    <DraftRecordPanel
      holdKey={creating ? null : `${COLLECTION}/${docId}`}
      title={creating ? 'New event' : form.title.trim() || 'Untitled event'}
      state={row ? row.state : null}
      viewTo={row?.live?.visible === true && !row.live.linkUrl ? `${EVENTS_PATH}/${encodeURIComponent(docId)}` : null}
      previewTo={row && (row.state.id !== 'live' || row.live.visible !== true) && !row.current.linkUrl ? `${EVENTS_PATH}/${encodeURIComponent(docId)}?preview=1` : null}
      formId={formId} unsaved={unsaved || meeting.unsaved} action={action} saving={saving} status={status} error={error} errorTitle={errorTitle}
      leaveGuard={leaveGuard} onPublish={() => save({ publish: true })} onClose={close}
    >
      <form id={formId} ref={formRef} className="flex flex-col gap-md" noValidate onSubmit={(event) => { event.preventDefault(); save(); }}>
        <AdminPendingSave busy={action === 'draft' || action === 'publish'} to={slug === eventId ? '.' : LIST} unconfirmed={unconfirmed} offline={offline} startOver={held ? 'reload this page' : undefined} />
        <EditorDraftRecovery draft={localDraft} onRestore={({ typedSlug: address, ...restored }) => { setTypedSlug(address); setEditor((current) => ({ ...current, form: restored })); }} />
        <ServerErrorSummary error={error} errorRef={errorRef} title={errorTitle} formRef={formRef} />
        <FormErrorSummary formRef={formRef} active={attempted !== null} />
        <EditConflictNotice conflict={editConflict.conflict} latest={row?.current} labels={LABELS} busy={saving}
          onSaveMine={() => { editConflict.overrule(row?.current); save({ publish: lastPublishRef.current }); }}
          onDiscardMine={() => {
            const latest = smallEventForm(row?.current);
            observedRef.current = latest;
            setEditor({ form: latest, savedForm: latest });
            setTypedSlug(null);
            adopt(row?.current);
            openVersion(row);
          }} />

        {creating && copy ? <p className="text-admin-sm text-admin-ink-secondary">{`This is a copy of “${copy.title}”. Set its date. The meeting link and the people who signed up were not copied.`}</p> : null}
        <TextField {...field('title')} required />
        {creating || !row?.live ? (
          <TextField label={LABELS.slug} hint={`The page is at ${EVENTS_PATH}/${slug || 'address'}. The address cannot change after the event is first published.`}
            autoComplete="off" autoCapitalize="none" spellCheck={false}
            value={slug} onChange={(value) => setTypedSlug(value)} error={errorFor('slug')} required />
        ) : null}
        <TextField {...field('subtitle')} hint="One sentence, shown under the title in the list." />
        <TextField {...field('eventType')} width="sm" hint="Choose a type or write your own." list={`${formId}-types`} />
        <datalist id={`${formId}-types`}>{types.map((type) => <option key={type} value={type} />)}</datalist>

        <TimeZoneField label={LABELS.timezone} value={form.timezone} onChange={set('timezone')} error={errorFor('timezone')} />
        {time('startsAt', (value) => patch('startsAt', (current) => withStart(current, value)))}
        {time('endsAt', (value) => patch('endsAt', (current) => withEnd(current, value)))}
        <TextField {...field('linkUrl')} inputMode="url" hint="Only for an event with a site of its own, such as a conference. The list then links there, and the event has no page here." />
        <SelectField {...field('format')} options={FORMATS} width="sm" />
        {inPerson ? <TextField {...field('venueName')} autoCapitalize="words" /> : null}
        {inPerson ? <TextAreaField {...field('venueAddress')} autoCapitalize="words" rows={2} /> : null}

        <RichTextField label={LABELS.description} value={form.description} onChange={set('description')} error={errorFor('description')}
          onNormalize={(stored, normalized) => setEditor((current) => ({
            form: current.form.description === stored ? { ...current.form, description: normalized } : current.form,
            savedForm: current.savedForm.description === stored ? { ...current.savedForm, description: normalized } : current.savedForm,
          }))} />
        {publicLink ? (
          <Notice tone="caution" message={takesMeeting
            ? 'The description is public, and it holds a meeting link that anyone can join with. The link belongs under Meeting link below. Only the people who sign up get that one.'
            : 'The description is public, and it holds a meeting link that anyone can join with.'}>
            {takesMeeting && !meeting.hasLink ? (
              <span className="mt-xs block">
                <button type="button" className={secondaryButtonClass} disabled={saving || !meeting.ready} onClick={() => {
                  meetingRef.current?.take(publicLink);
                  patch('description', (current) => ({
                    ...current, description: withoutMeetingLink(current.description, publicLink),
                    ...(current.translations?.es?.description ? { translations: {
                      ...current.translations, es: { ...current.translations.es, description: withoutMeetingLink(current.translations.es.description, publicLink) },
                    } } : {}),
                  }));
                }}>Move it to Meeting link</button>
              </span>
            ) : null}
          </Notice>
        ) : null}
        {spanishOn ? (
          <ContentTranslations kind="event" record={form} onChange={set('translations')}
            labels={{ title: LABELS.title.toLowerCase(), subtitle: LABELS.subtitle.toLowerCase(), eventType: LABELS.eventType.toLowerCase(), description: LABELS.description.toLowerCase() }}
            errorFor={errorFor}
            onNormalize={(field, stored, normalized) => setEditor((current) => {
              const fix = (state) => (state.translations?.es?.[field] === stored
                ? { ...state, translations: { ...state.translations, es: { ...state.translations.es, [field]: normalized } } } : state);
              return { form: fix(current.form), savedForm: fix(current.savedForm) };
            })} />
        ) : null}
        <ImagePicker label={LABELS.image} value={form.image} onChange={set('image')} error={errorFor('image')}
          onSelectionChange={(value, libraryAlt) => patch('image', (current) => ({ ...current, image: value, alt: libraryAlt ?? '' }))} />
        {form.image ? <WideCrop path={form.image} alt={form.alt} onCropped={set('image')} /> : null}
        {form.image ? <TextField {...field('alt')} hint="Describe the picture for someone who cannot see it." required /> : null}
        <ColorField value={form.color} onChange={set('color')} error={errorFor('color')} />
        <EventCoOrganizerFields coOrganizers={form.coOrganizers} onChange={set('coOrganizers')} errorFor={errorFor} />
        <EventPeopleFields people={form.people} onChange={set('people')} errorFor={errorFor} />

        <CheckboxField label="Show this event when it is published" hint="Clear this to take a published event off the site at the next publish."
          checked={form.visible} onChange={set('visible')} />
        <CheckboxField label="This event is cancelled" hint="It leaves the list. Its page stays and says that the event is cancelled."
          checked={form.cancelled} onChange={set('cancelled')} />
        {form.signup || !form.linkUrl ? (
          <div className="flex flex-col gap-3xs">
            <CheckboxField label="People can sign up on the event’s page" hint="Sign-up is free. Each person gets the details by email, then a reminder before the event."
              checked={form.signup} onChange={setSignup} aria-invalid={errorFor('signup') ? 'true' : undefined} aria-describedby={errorFor('signup') ? `${formId}-signup-error` : undefined} />
            <FieldError id={`${formId}-signup-error`} message={errorFor('signup')} />
          </div>
        ) : null}
        {form.signup ? <TextField {...field('capacity')} width="sm" inputMode="numeric" autoComplete="off" hint="How many people can sign up. Leave it blank for no limit." /> : null}
      </form>

      {meeting.unsaved || linkMissing || takesMeeting ? (
        <EventMeetingSection key={opening} actionsRef={meetingRef} eventId={creating ? null : docId} disabled={saving} onState={setMeeting}
          linkMissing={linkMissing} signupOff={!form.signup} />
      ) : null}
      {!creating && row?.live ? (
        <section aria-labelledby={`${formId}-signups`} className="mt-md flex flex-col items-start gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md">
          <h3 id={`${formId}-signups`} className={panelSectionTitleClass}>Sign-ups</h3>
          <Link to={`${LIST}/${encodeURIComponent(docId)}/signups`} className={secondaryButtonClass}>See who signed up</Link>
        </section>
      ) : null}

      {!creating ? (
        <section aria-labelledby={`${formId}-remove`} className="mt-md flex flex-col items-start gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md">
          <h3 id={`${formId}-remove`} className={panelSectionTitleClass}>Delete</h3>
          <DestructiveConfirm trigger="Delete this event" triggerIcon="delete" title={`Delete ${form.title.trim() || 'Untitled event'}`}
            confirmLabel="Delete this event" busyLabel="Deleting the event…" busy={action === 'delete'} disabled={saving}
            consequence="The live event and its draft are removed together. Its version history stays."
            permanence={<RecordRecovery collection={COLLECTION} docId={docId} />} seen={version.seen} onConfirm={remove} />
        </section>
      ) : null}
      {emailDialog}
    </DraftRecordPanel>
  );
}
