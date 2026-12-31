import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { plannerError } from '../plannerErrors.js';
import '../plannerFields.css';
// Speaker create/edit form (issue #20), wired to createSpeaker /
// updateSpeaker / deleteSpeaker.
//
// The fields here are exactly EDITABLE_SPEAKER_FIELDS from
// packages/shared/src/speaker.cjs, minus the two the invite pipeline owns:
// `uid` and `inviteToken` are never in a payload, because both halves of the
// users.speakerId ↔ speakers.uid pair move in one server-side transaction
// (ADR 0001, decision 8). The server rejects them by name if one ever leaked
// in, and this form is why that rejection should never fire.
//
// Delete is the interesting control. `deleteSpeaker` is one transaction that
// removes the id from every session, clears the linked account, and deletes
// the record and its projection. When a speaker is on more sessions than a
// transaction can carry, the server refuses (409, nothing changed) and names
// the soft delete as the way through — so this form surfaces that second
// button only after the refusal, rather than offering two delete buttons
// nobody can tell apart.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router';
import { ADMIN_SETTABLE_STATUSES } from 'shared/speaker';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { formatPublishedAt, toMillis } from '../versionHistory.js';
import { useToast } from '../../contexts/ToastContext.jsx';
import SpeakerPhotoField from '../../components/media/SpeakerPhotoField.jsx';
import SpeakerLogisticsPanel from '../components/SpeakerLogisticsPanel.jsx';
import SpeakerPendingEdits from '../components/SpeakerPendingEdits.jsx';
import SpeakerSessionConfirmations from '../components/SpeakerSessionConfirmations.jsx';
import { useAdminApi } from '../adminApi.js';
import SidePanel from '../components/SidePanel.jsx';
import {
  DestructiveConfirm,
  Notice,
  Panel,
  SelectField,
  FieldError,
  ServerErrorSummary,
  TextAreaField,
  TextField,
  fieldLabelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import { EditorActionFeedback, useActionResultFocus } from '../components/ActionFeedback.jsx';
import { AdminEmptyState, AdminLoadingState, RecordState } from '../components/adminChrome.jsx';
import { speakerRecordState, speakerStatusOptions } from '../speakerRecord.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import EditorDraftRecovery, { useEditorDraftRecovery } from '../components/EditorDraftRecovery.jsx';
import { UnsavedChangesDialog, UnsavedEditBadge } from '../components/UnsavedChanges.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import SpeakerOffConfirmation from '../components/SpeakerOffConfirmation.jsx';
import { useOpenedVersion } from '../openedVersion.js';

// What a linked person keeps when a delete or a removal ends their speaker
// access. The page cannot read the account or the ticket rules, so it names
// the two cases in which attendee access ends too or gets smaller.
const ACCOUNT_CONSEQUENCE = ' The person keeps their attendee account. They lose its access if Attendees shows Ticket access ended or Revoked for them. If tickets on your site open only some sessions or pages, they keep only what their own ticket opens. To keep their full access, approve them in Attendees.';

/** What the server says about the linked account after the delete, or '' without one. */
function accountResult({ clearedUid, keptAccess }) {
  if (!clearedUid) return '';
  return keptAccess
    ? ' They keep their attendee account.'
    : ' Their attendee account stays, but it has no access now. To give access back, approve them in Attendees.';
}

const STATUS_OPTIONS = [
  { value: 'draft', label: 'Draft' },
  { value: 'approved', label: 'Published' },
  { value: 'removed', label: 'Removed' },
];

const FIELD_LABELS = {
  firstName: 'First name', lastName: 'Last name', pronouns: 'Pronouns', slug: 'Page link', email: 'Email',
  bio: 'Bio', headshotPath: 'Headshot', organization: 'Organization', jobTitle: 'Job title', socialHandles: 'Links', status: 'Status',
};

const PIPELINE_STATUS_LABELS = {
  invited: 'Invitation sent',
  accepted: 'Accepted, awaiting approval',
};



const EMPTY = {
  firstName: '',
  lastName: '',
  pronouns: '',
  slug: '',
  email: '',
  bio: '',
  headshotPath: '',
  organization: '',
  jobTitle: '',
  status: 'draft',
};

function toForm(speaker) {
  if (!speaker) return { ...EMPTY };
  return {
    firstName: speaker.firstName ?? '',
    lastName: speaker.lastName ?? '',
    pronouns: speaker.pronouns ?? '',
    slug: speaker.slug ?? '',
    email: speaker.email ?? '',
    bio: speaker.bio ?? '',
    headshotPath: speaker.headshotPath ?? '',
    organization: speaker.organization ?? '',
    jobTitle: speaker.jobTitle ?? '',
    // The STORED status, verbatim — never coerced to a value this form can
    // set. Coercing `invited` to `draft` and then sending it on every save
    // meant an unrelated bio edit silently reset the invite pipeline: the
    // speaker still held a token, but the record no longer said so.
    status: speaker.status ?? 'draft',
  };
}

/** The profile fields as the server stores them. Empty string clears the optional scalars. */
function profileFields(form, { includeHeadshot = true } = {}) {
  const payload = {
    firstName: form.firstName,
    lastName: form.lastName,
    pronouns: form.pronouns,
    slug: form.slug,
    email: form.email.trim() === '' ? null : form.email.trim(),
    bio: form.bio,
    organization: form.organization,
    jobTitle: form.jobTitle,
  };
  // Create does not know the document id yet, so it cannot name a
  // speaker-photos path. The photo is set on the edit screen.
  payload.headshotPath = includeHeadshot && form.headshotPath.trim() !== ''
    ? form.headshotPath.trim()
    : null;
  return payload;
}

/**
 * An edit sends only the fields this form changed, so a save from an old
 * tab cannot write back a teammate's newer values. The server re-derives
 * the slug on a name change, and the slug stays fixed after create, so a
 * name change carries the stored slug. A status change is its own move: it
 * names the status this form last saw, and the server refuses it when a
 * teammate has changed the status since (issue #1359). `unsure(field)` is true
 * for a field that a save with a lost answer may have stored, so it goes too.
 */
function editPayload(form, savedForm, unsure) {
  const fields = profileFields(form);
  const saved = profileFields(savedForm);
  const speaker = Object.fromEntries(Object.entries(fields).filter(([field, value]) => value !== saved[field] || unsure(field)));
  delete speaker.slug;
  if ('firstName' in speaker || 'lastName' in speaker) speaker.slug = saved.slug;
  const body = { speaker };
  if (form.status !== savedForm.status || unsure('status')) {
    speaker.status = form.status;
    body.expectedStatus = savedForm.status;
  }
  return body;
}

/** A Firestore time as an ISO string, or null. */
function toIsoOrNull(value) {
  const ms = toMillis(value);
  return ms == null ? null : new Date(ms).toISOString();
}

// Where every exit from the editor goes: closing the panel shows the list
// it opened over.
const SPEAKERS_LIST = '/admin/speakers';
const sectionTitleClass = 'font-admin-ui text-admin-lg font-bold text-admin-ink';

/**
 * The public places this speaker appears once approved, so an edit says
 * what it changes (direction: "Where this shows"). A place whose feature is
 * off shows visitors an unavailable page, so it says so.
 */
function WhereThisShows({ speaker, sessions, features }) {
  const live = speaker?.status === 'approved';
  const directory = features.speakers ? '' : ' (turned off with the speaker directory)';
  const schedule = features.schedule ? null : ' (turned off with the schedule)';
  const allOff = !features.speakers && (!features.schedule || !sessions?.length);
  return (
    <section aria-labelledby="speaker-where" className="flex flex-col gap-xs border-t-admin-hairline border-admin-rule-hairline pt-md">
      <h3 id="speaker-where" className={sectionTitleClass}>Where this speaker shows</h3>
      {!live ? (
        <p className="text-admin-sm text-admin-ink-secondary">Nowhere yet. Once approved, the speaker shows in the places below.</p>
      ) : null}
      <ul className="flex list-disc flex-col gap-3xs ps-md text-admin-base">
        <li>The speakers page{directory}</li>
        {speaker?.slug ? <li>Their own page, at <code className="font-admin-data text-admin-sm">/speakers/{speaker.slug}</code>{directory}</li> : <li>Their own speaker page{directory}</li>}
        {(sessions ?? []).map((session) => (
          <li key={session.id}>Session: <Link to={`/admin/sessions/${encodeURIComponent(session.id)}`} className="text-admin-ink-link underline underline-offset-2">{session.title}</Link>{schedule ?? (session.live ? (session.hidden ? ' (hidden from the site)' : '') : ' (not published yet)')}</li>
        ))}
      </ul>
      {sessions ? null : <p className="text-admin-sm text-admin-ink-secondary">Sessions are still loading, so they are not listed here yet.</p>}
      <p className="text-admin-sm text-admin-ink-secondary">
        {allOff ? 'A saved change shows in these places once they are turned on.' : 'A saved change shows in each of these places that is on.'}
      </p>
    </section>
  );
}

/** The speaker's saved notes. The organizers' email about them can hold an older text. */
function DiscussionPoints({ saved, timeZone }) {
  const at = formatPublishedAt(saved?.submittedAt, timeZone);
  return (
    <Panel title="Discussion points" description="The speaker's own notes to the organizers. Staff only: never published.">
      <p className="text-admin-sm text-admin-ink-secondary">
        {!saved?.text ? 'The speaker has not saved any discussion points yet.' : at ? `Saved ${at}.` : 'Saved at a time not recorded.'}
      </p>
      {saved?.text ? <p className="mt-sm whitespace-pre-wrap text-admin-sm text-admin-ink">{saved.text}</p> : null}
    </Panel>
  );
}

/** The server compares a speaker by its last save (lifecycle.cjs). */
function speakerVersion(speaker) {
  const updatedAt = toMillis(speaker.updatedAt);
  return { seen: { updatedAt }, stamp: updatedAt, live: null };
}

export default function AdminSpeakerEditor({ mode, speakerId, speaker, loading, sessions }) {
  const navigate = useNavigate();
  const { state: arrival } = useLocation();
  const formId = useId();
  const call = useAdminApi();
  const { user } = useAuth();
  const { showToast } = useToast();
  const { eventConfig, features } = useEventConfig();
  const eventTimeZone = eventConfig?.timezone;

  // `savedForm` is the record as this form last saw it. Fields that differ
  // from it are this form's own edits, and only those are saved.
  // The list mounts this editor once the record has loaded, so the form
  // starts from it.
  const [{ form, savedForm }, setEditor] = useState(() => ({
    form: toForm(speaker),
    savedForm: mode === 'create' || speaker ? toForm(speaker) : null,
  }));
  const [error, setError] = useState(null);
  const [errorTitle, setErrorTitle] = useState(undefined);
  const { action, set: setAction, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(null);
  // A new speaker has no id until the server answers, so a second create after a lost answer could make a second speaker.
  const held = mode === 'create' && unconfirmedSave;
  const saving = action !== null || held;
  // A create lands here on the new record's own address, so its result
  // arrives with the navigation.
  const [status, setStatus] = useState(arrival?.created ? 'Speaker added. Add a headshot now that the record exists.' : '');
  // The baseline of a save that waits for its confirmation.
  const [takingOff, setTakingOff] = useState(null);
  const closeTakingOff = useCallback(() => setTakingOff(null), []);
  const [deleteBlocked, setDeleteBlocked] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  // Apply and discard remove their own buttons, so focus goes to the result.
  const actionFocus = useActionResultFocus(action !== null);
  const errorRef = useRef(null);
  const formRef = useRef(null);
  // The listener's last values. After the first adoption, a field that
  // changed there moves the baseline, and the form too unless the admin
  // has edited that field. It starts empty so the first run adopts the
  // record as opened; the conflict hook then sends it as `expected`, moved
  // field by field as the listener refreshes a field the admin has not
  // edited, and by each confirmed save.
  const observedRef = useRef(null);
  const conflict = useEditConflict();
  const { adopt, merge, unsure } = conflict;
  const version = useOpenedVersion(speaker, speakerVersion);
  const { open: openVersion } = version;
  const unsaved = savedForm !== null && (
    Object.keys(EMPTY).some((field) => form[field] !== savedForm[field]) || photoBusy
  );
  const localDraft = useEditorDraftRecovery({
    docPath: `speakers/${speakerId ?? 'new'}`, revision: speaker?.updatedAt,
    value: form, baseline: savedForm, dirty: unsaved, enabled: mode === 'create' || Boolean(speaker),
  });
  const leaveGuard = useUnsavedNavigation(unsaved, {
    blocked: action !== null || photoBusy, onDiscard: localDraft.discard,
  });

  useEffect(() => {
    if (mode !== 'edit' || !speaker || saving) return;
    const incoming = toForm(speaker);
    const observed = observedRef.current;
    observedRef.current = incoming;
    if (!observed) {
      adopt(speaker);
      openVersion(speaker);
      setEditor({ form: incoming, savedForm: incoming });
      return;
    }
    const changed = Object.keys(incoming).filter((field) => incoming[field] !== observed[field]);
    if (changed.length === 0) return;
    setEditor((current) => {
      const next = { ...current.form };
      const baseline = { ...current.savedForm };
      for (const field of changed) {
        // An unsaved status pick keeps the status it was made from, so the
        // server refuses it rather than applying it over a teammate's move.
        if (field === 'status' && (next.status !== baseline.status || unsure(field))) continue;
        if (next[field] === baseline[field] && !unsure(field)) {
          next[field] = incoming[field];
          merge({ [field]: speaker[field] });
        }
        baseline[field] = incoming[field];
      }
      return { form: next, savedForm: baseline };
    });
  }, [mode, speaker, saving, adopt, merge, openVersion, unsure]);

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

  const fieldErrors = useMemo(() => {
    const map = new Map();
    for (const segment of error?.fieldErrors ?? []) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [error]);
  const errorFor = (field) => fieldErrors.get(field);

  const set = (patch) => setEditor((current) => ({ ...current, form: { ...current.form, ...patch } }));

  // `baseline` replaces savedForm for a save over a conflict, made before
  // the state update lands.
  async function submit(event, baseline = savedForm, confirmed = false) {
    event?.preventDefault();
    // Any move from Published takes the speaker off the site at once (#1815).
    if (mode === 'edit' && !confirmed && baseline.status === 'approved' && form.status !== 'approved') {
      setTakingOff(baseline);
      return;
    }
    if (held || !beginSave('draft')) return;
    setError(null);
    setErrorTitle(undefined);
    setStatus('');
    const body = mode === 'edit' ? editPayload(form, baseline, conflict.unsure) : null;
    try {
      if (mode === 'create') {
        const response = await call('createSpeaker', {
          speaker: { ...profileFields(form, { includeHeadshot: false }), status: form.status },
        }, { alreadyDone: 'unconfirmed' });
        localDraft.saved(form);
        navigate(`/admin/speakers/${encodeURIComponent(response.speakerId)}`, { replace: true, state: { created: true, keepScroll: true } });
      } else {
        if (Object.keys(body.speaker).length > 0) {
          conflict.refuseReverts(body.speaker, speaker);
          const expected = conflict.expected(Object.keys(body.speaker), body.speaker, speaker);
          if (conflict.unsure('status')) body.expectedStatus = expected.status ?? 'draft';
          const saved = await call('updateSpeaker', { speakerId, ...body, expected }, { alreadyDone: 'unconfirmed' });
          merge(body.speaker);
          version.saved(saved.savedAt);
        }
        // Only what was sent becomes the baseline. A listener value that
        // arrived during the save stays visible as the stored one.
        const sent = Object.keys(EMPTY).filter((field) => form[field] !== baseline[field] || conflict.unsure(field));
        conflict.clear();
        setEditor((current) => {
          const baseline = { ...current.savedForm };
          for (const field of sent) baseline[field] = form[field];
          return { ...current, savedForm: baseline };
        });
        setStatus('Saved. The public directory updates within moments.');
      }
    } catch (err) {
      if (conflict.capture(err)) return;
      if (body) conflict.noteLost(err, body.speaker);
      if (captureUnconfirmed(err)) return;
      setError(plannerError(err));
    } finally {
      setAction(null);
    }
  }

  function loadLatest() {
    const latest = toForm(speaker);
    observedRef.current = latest;
    adopt(speaker);
    openVersion(speaker);
    setEditor({ form: latest, savedForm: latest });
  }

  async function remove(soft, expected) {
    setAction('delete');
    setError(null);
    setErrorTitle(undefined);
    setStatus('');
    try {
      const response = await call('deleteSpeaker', { speakerId, soft, expected });
      showToast(
        soft
          ? `Speaker marked removed and hidden everywhere.${accountResult(response)}`
          : `Speaker deleted and unlinked from ${
            response.unlinkedSessions.length + response.unlinkedDrafts.length
          } sessions.${accountResult(response)}`,
      );
      navigate(SPEAKERS_LIST);
    } catch (err) {
      setError(plannerError(err));
      if (err?.code === 'stale-confirmation') version.refused();
      setErrorTitle('The speaker was not deleted');
      // The server refused a full unlink and named the soft delete as the
      // way through; nothing was changed.
      if (err?.code === 'too-many-references') setDeleteBlocked(true);
    } finally {
      setAction(null);
    }
  }

  /** `pendingEditsAt` names the changes the panel showed. */
  async function resolveEdits(kind, pendingEditsAt) {
    if (!beginSave(kind)) return;
    actionFocus.remember('edits');
    setError(null);
    setErrorTitle(undefined);
    setStatus('');
    try {
      const resolved = await call(kind === 'apply' ? 'applySpeakerPendingEdits' : 'discardSpeakerPendingEdits', { speakerId, pendingEditsAt });
      // A discard leaves the version of the record as it is.
      if (kind === 'apply') version.saved(resolved.savedAt);
      setStatus(kind === 'apply' ? 'Changes applied. The public directory updates within moments.' : 'Changes discarded. The profile stays as it was.');
    } catch (err) {
      setError(plannerError(err));
    } finally {
      setAction(null);
    }
  }

  const close = () => leaveGuard.leave(SPEAKERS_LIST, { state: { keepScroll: true } });
  const name = mode === 'create' ? 'New speaker' : `${form.firstName} ${form.lastName}`.trim() || speaker?.displayName || 'Speaker';

  if (mode === 'edit' && (loading || !speaker)) {
    return (
      <SidePanel title={loading ? 'Speaker' : 'No such speaker'} onClose={close}>
        {loading ? <AdminLoadingState recover label="Loading speaker…" /> : (
          <AdminEmptyState
            title="No such speaker"
            description="That speaker may have been deleted. Close this panel to choose another."
            action={<Link to={SPEAKERS_LIST} className={secondaryButtonClass}>Back to speakers</Link>}
          />
        )}
      </SidePanel>
    );
  }

  return (
    <SidePanel
      title={name}
      holdKey={mode === 'edit' ? `speakers/${speakerId}` : null}
      busy={action !== null || photoBusy}
      onClose={close}
      status={(
        <span className="flex flex-wrap items-center gap-xs">
          {mode === 'edit' ? <RecordState state={speakerRecordState(speaker)} /> : null}
          {unsaved ? <UnsavedEditBadge /> : null}
        </span>
      )}
      footer={(
        <>
          {status || error
            ? (
              <div ref={actionFocus.resultRef('edits')} tabIndex={-1} className="w-full">
                <EditorActionFeedback unsaved={unsaved} status={status} error={error} errorTitle={errorTitle} />
              </div>
            )
            : <span className="text-admin-sm text-admin-ink-secondary">{mode === 'create' ? 'Add the speaker, then their headshot.' : 'Save to update every place this speaker shows.'}</span>}
          <button type="submit" form={formId} className={primaryButtonClass} disabled={saving || photoBusy} aria-busy={action === 'draft' || undefined}>
            <BusyLabel busy={action === 'draft'} pending="Saving the speaker…">{mode === 'create' ? 'Add speaker' : 'Save changes'}</BusyLabel>
          </button>
        </>
      )}
    >
      {takingOff ? (
        <SpeakerOffConfirmation name={name} onClose={closeTakingOff}
          onConfirm={() => { setTakingOff(null); submit(undefined, takingOff, true); }} />
      ) : null}
      {mode === 'edit' ? (
        <SpeakerPendingEdits speaker={speaker} labels={FIELD_LABELS} timeZone={eventTimeZone} busy={action} disabled={saving || photoBusy}
          onApply={(seen) => resolveEdits('apply', seen)} onDiscard={(seen) => resolveEdits('discard', seen)} />
      ) : null}
      <form id={formId} ref={formRef} className="flex flex-col gap-md" onSubmit={submit}>
        <AdminPendingSave busy={action === 'draft'} to={mode === 'create' ? '/admin/speakers' : '.'} unconfirmed={unconfirmedSave} offline={offline} startOver={held ? 'reload this page' : undefined} />
        <EditorDraftRecovery draft={localDraft} onRestore={(restored) => setEditor((current) => ({ ...current, form: restored }))} />
        <ServerErrorSummary error={error} errorRef={errorRef} title={errorTitle} formRef={formRef} />
        <EditConflictNotice
          conflict={conflict.conflict}
          latest={speaker}
          labels={FIELD_LABELS}
          timeZone={eventTimeZone}
          busy={saving}
          onSaveMine={() => {
            conflict.overrule(speaker);
            // The status pick now replaces the current status on purpose, so
            // the status precondition moves to it too.
            const baseline = { ...savedForm, status: toForm(speaker).status };
            setEditor((current) => ({ ...current, savedForm: { ...current.savedForm, status: baseline.status } }));
            submit(undefined, baseline);
          }}
          onDiscardMine={loadLatest}
        />
        {leaveGuard.pending ? createPortal(
          <UnsavedChangesDialog
            onStay={leaveGuard.stay}
            onDiscard={leaveGuard.discard}
            canDiscard={leaveGuard.canDiscard}
          />,
          document.body,
        ) : null}

        <div className="grid gap-sm sm:grid-cols-2">
          <TextField
            label="First name"
            autoCapitalize="words"
            value={form.firstName}
            onChange={(value) => set({ firstName: value })}
            error={errorFor('firstName')}
            required
          />
          <TextField
            label="Last name"
            autoCapitalize="words"
            value={form.lastName}
            onChange={(value) => set({ lastName: value })}
            error={errorFor('lastName')}
            required
          />
        </div>
        <TextField
          label="Pronouns"
          optional
          width="sm"
          placeholder="she/her"
          hint="Shown with the name."
          value={form.pronouns}
          onChange={(value) => set({ pronouns: value })}
          maxLength={80}
          error={errorFor('pronouns')}
        />
        {mode === 'create' ? (
          <TextField
            label="Page link"
            hint="Leave this blank and the address follows the name. Enter one when that address is already used. It stays fixed after the speaker is added."
            value={form.slug}
            onChange={(value) => set({ slug: value })}
            error={errorFor('slug')}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        ) : null}
        <div className="planner-fields grid gap-sm sm:grid-cols-2">
          <TextField
            label="Job title"
            autoCapitalize="words"
            value={form.jobTitle}
            onChange={(value) => set({ jobTitle: value })}
            error={errorFor('jobTitle')}
          />
          <TextField
            label="Organization"
            autoCapitalize="words"
            value={form.organization}
            onChange={(value) => set({ organization: value })}
            error={errorFor('organization')}
          />
        </div>
        <TextAreaField
          label="Bio"
          hint="The introduction attendees read in the speaker directory."
          rows={5}
          value={form.bio}
          onChange={(value) => set({ bio: value })}
          error={errorFor('bio')}
        />
        {mode === 'edit' ? (
          <div className="flex flex-col gap-3xs">
            <SpeakerPhotoField
              user={user}
              speakerId={speakerId}
              value={form.headshotPath}
              onChange={(path) => set({ headshotPath: path })}
              label="Headshot"
              saveNote={speaker.headshotPath ? 'Save to use this photo. The previous photo stays if another speaker or site content uses it.' : 'Save to use this photo.'}
              appearance="admin"
              onBusyChange={setPhotoBusy}
            />
            <FieldError message={errorFor('headshotPath')} />
          </div>
        ) : null}
        <TextField
          label="Email"
          type="email"
          width="lg"
          hint="Used for invitations and reminders. Visitors never see it."
          value={form.email}
          onChange={(value) => set({ email: value })}
          error={errorFor('email')}
        />
        {ADMIN_SETTABLE_STATUSES.includes(form.status) ? (
          <SelectField
            label="Status"
            width="md"
            hint={form.status === 'removed'
              ? 'Removed takes the speaker listing off the site. The person keeps their attendee account. Draft gives their speaker access back without a new invitation.'
              : 'Published puts the speaker on the site.'}
            value={form.status}
            onChange={(value) => {
              set({ status: value });
            }}
            options={mode === 'edit' && speaker ? speakerStatusOptions(STATUS_OPTIONS, savedForm?.status ?? null) : STATUS_OPTIONS}
            error={errorFor('status')}
          />
        ) : (
          // A speaker mid-invite is shown, not offered. The pipeline
          // states belong to the invitation flow — they mean nothing
          // without the token it issues — so the editor reports where
          // this speaker stands and leaves the state alone. Editing any
          // other field on this page no longer disturbs it.
          <div className="flex flex-col gap-3xs">
            <span className={fieldLabelClass}>Status</span>
            <p className="text-admin-sm text-admin-ink-secondary">
              {PIPELINE_STATUS_LABELS[form.status] ?? form.status}
            </p>
          </div>
        )}
        {speaker?.uid ? (
          <div className="admin-object-row">
            <span className="admin-object-row__icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="12" cy="8" r="3" />
                <path d="M5 20v-2a7 7 0 0 1 14 0v2" />
              </svg>
            </span>
            <div className="admin-object-row__body">
              <h3 className="admin-object-row__title">Linked attendee account</h3>
              <p className="admin-object-row__description">
                {speaker.status === 'removed'
                  ? 'This removed speaker keeps their attendee account. Draft gives their speaker access back.'
                  : 'This speaker has an attendee account.'}
              </p>
            </div>
          </div>
        ) : null}
      </form>

      {mode === 'edit' && speaker ? (
        <div className="mt-md flex flex-col gap-md">
          <SpeakerLogisticsPanel speakerId={speaker.id} submittedAt={toIsoOrNull(speaker.profileSubmittedAt)} timeZone={eventTimeZone} />
          <DiscussionPoints saved={speaker.discussionPoints} timeZone={eventTimeZone} />
          <SpeakerSessionConfirmations speakerId={speaker.id} call={call} disabled={saving} />
          <WhereThisShows features={features} speaker={speaker} sessions={sessions} />
          <section aria-labelledby="speaker-remove" className="flex flex-col items-start gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md">
            <h3 id="speaker-remove" className={sectionTitleClass}>Delete</h3>
            <DestructiveConfirm
              trigger="Delete this speaker"
              triggerIcon="delete"
              title={`Delete ${form.firstName} ${form.lastName}`.trim()}
              confirmLabel="Delete this speaker"
              busyLabel="Deleting the speaker…"
              busy={action === 'delete'}
              disabled={saving}
              consequence={`The speaker record goes, and every session that references them is unlinked. Their profile disappears from the public directory. Cleanup deletes their invitations and unused uploads. Photos stay if another speaker or site content uses them.${speaker.uid ? ACCOUNT_CONSEQUENCE : ''}`}
              permanence="This cannot be undone. To keep the record and only hide it, mark the speaker removed instead."
              seen={version.seen}
              onConfirm={(seen) => remove(false, seen)}
            />
            {deleteBlocked ? (
              <div className="flex flex-col items-start gap-sm">
                <Notice tone="error" message="This speaker could not be deleted. Nothing was changed." />
                <p className="text-admin-base text-admin-ink">
                  Marking the speaker removed hides them from the
                  public directory and every public surface, and leaves the sessions
                  that reference them untouched. The person keeps their attendee account.
                </p>
                <DestructiveConfirm
                  trigger="Mark this speaker removed"
                  confirmLabel="Mark this speaker removed"
                  busyLabel="Marking as removed…"
                  busy={action === 'delete'}
                  disabled={saving}
                  consequence={`The record stays and keeps every field. The speaker listing disappears from the public directory and from every public surface, and the sessions that reference them are left alone.${speaker.uid ? ACCOUNT_CONSEQUENCE : ''} Setting the speaker back to Draft gives their speaker access back without a new invitation.`}
                  seen={version.seen}
                  onConfirm={(seen) => remove(true, seen)}
                />
              </div>
            ) : null}
          </section>
        </div>
      ) : null}
    </SidePanel>
  );
}
