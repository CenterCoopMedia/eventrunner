import { plannerError } from '../plannerErrors.js';
import '../plannerFields.css';
// One session pitch, in a side panel over the queue (/admin/pitches/:pitchId):
// its answers, the decision, staff edits, private notes, the emails to the
// submitter, and the drafts an accepted pitch becomes (ADR 0008, admin
// review). The decision buttons sit in the panel's foot, so they stay in
// reach while the proposal scrolls.
//
// DECISIONS ARE BUTTONS. Accept, Decline and Mark in review each save at
// once through reviewSessionPitch, with the expected status and revision,
// so two reviewers cannot both win. A decision sends no email; the emails
// stay a separate, explicit send below. Choosing another button reverses
// it.
//
// EDITS are a staff correction of the proposal (editSessionPitch). The
// first one keeps the submitted copy on the pitch. An edit raises the
// review revision, as a decision does.
//
// CONFLICTS. The page holds the revision it last read. When the live pitch
// moves on (another reviewer or a CSV import), the controls stop and a
// notice offers the current version. Notes (PitchNotes) do not move the
// revision, so they never cause a conflict.
import AdminIconControl from '../components/AdminIconControl.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import { useReportBusy, useReportUnsaved } from '../pitchUnsaved.js';
import { Link, useNavigate } from 'react-router';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { subscribePitchCall } from '../../lib/pitchSource.js';
import { speakerCandidates } from 'shared/pitchForm';
import { useAdminApi } from '../adminApi.js';
import { useAdminSpeakers } from '../useAdminSpeakers.js';
import { conversionMessage, presentersKey, splitName } from '../pitchConversion.js';
import { subscribeAdminDoc } from '../adminSource.js';
import { PITCH_STATUS_LABELS, PITCH_STATUS_TONES, pitchRevision, pitchRow } from '../pitchStatus.js';
import { dayOptionLabel } from '../sessionDoc.js';
import { describeTimeZone } from '../../lib/eventDateTime.js';
import PitchDetails from '../components/PitchDetails.jsx';
import PitchEditForm from '../components/PitchEditForm.jsx';
import PitchNotes from '../components/PitchNotes.jsx';
import { PitchEmailDelivery } from '../components/PitchEmails.jsx';
import PitchSourceMarkers from './PitchSourceMarkers.jsx';
import { AdminEmptyState, AdminLoadingState, StatusBadge } from '../components/adminChrome.jsx';
import SidePanel from '../components/SidePanel.jsx';
import { EditHold } from '../editHold.jsx';
import {
  CheckboxField, Notice, SaveStatus, SelectField, ServerErrorSummary, TextField,
  primaryButtonClass, secondaryButtonClass,
} from '../components/formControls.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';

const QUEUE = '/admin/pitches';
const sectionTitleClass = 'font-admin-ui text-admin-lg font-bold text-admin-ink';

/** A titled part of the panel, ruled from the one above it. */
function Section({ id, title, description, actions, children }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-sm border-t-admin-hairline border-admin-rule-hairline pt-md first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-start justify-between gap-xs">
        <div className="flex min-w-0 flex-col gap-3xs">
          <h3 id={id} className={sectionTitleClass}>{title}</h3>
          {description ? <p className="text-admin-sm text-admin-ink-secondary">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

const DECISIONS = Object.freeze([
  { status: 'accepted', label: 'Accept' },
  { status: 'declined', label: 'Decline' },
  { status: 'in_review', label: 'Mark in review' },
]);

function ConvertToDrafts({ pitch, call, disabled, onConverted, onUnsaved, onBusy }) {
  const { eventConfig: event } = useEventConfig();
  const { speakers, loading: speakersLoading } = useAdminSpeakers();
  const candidates = speakerCandidates(pitch);
  const [names, setNames] = useState(() => candidates.map((presenter) => splitName(presenter.name)));
  const [dayId, setDayId] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [invite, setInvite] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useReportBusy(onBusy, 'convert', busy);
  const [error, setError] = useState(null);
  const [startNames] = useState(names);
  const clock = event.timezone
    ? `the event time zone, ${describeTimeZone(event.timezone)}`
    : 'the event’s local clock (the event has no time zone set yet)';
  useReportUnsaved(onUnsaved, 'convert', Boolean(dayId || startTime || endTime || confirmed) || invite !== true || JSON.stringify(names) !== JSON.stringify(startNames));
  // The server links a presenter whose email is already on a speaker.
  const known = (presenter) => (presenter.email ? speakers.find((speaker) => speaker.email === presenter.email.toLowerCase()) : null) ?? null;
  const setName = (index, part, value) => setNames((previous) => previous.map((pair, i) => (i === index ? (part === 0 ? [value, pair[1]] : [pair[0], value]) : pair)));
  async function convert(submitEvent) {
    submitEvent.preventDefault();
    if (busy || disabled || !confirmed || speakersLoading) return;
    setBusy(true); setError(null);
    try {
      const response = await call('convertSessionPitch', {
        id: pitch.id, expectedRevision: pitchRevision(pitch), dayId, startTime, endTime, invite,
        // Each name carries its email; the server refuses one that no longer matches.
        speakers: candidates.map((presenter, index) => (known(presenter)
          ? { email: presenter.email }
          : { email: presenter.email, firstName: names[index][0], lastName: names[index][1] })),
      });
      onConverted(response);
    } catch (err) { setError(plannerError(err)); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={convert} className="space-y-sm">
      <p className="text-admin-sm text-admin-ink-secondary">Check the presenters and time before creating drafts.</p>
      <ServerErrorSummary error={error} />
      <fieldset disabled={busy} className="space-y-sm">
        <ul aria-label="Presenters" className="space-y-sm">
          {candidates.map((presenter, index) => {
            const speaker = known(presenter);
            const label = presenter.lead ? 'Lead presenter' : `Co-presenter ${index}`;
            return (
              <li key={presenter.email || index} className="space-y-xs">
                <p className="text-admin-sm"><span className="font-medium">{label}</span> <span className="text-admin-ink-secondary">{presenter.email || 'No email'}</span></p>
                {speaker ? (
                  <p className="text-admin-sm text-admin-ink-secondary">Already a speaker: {speaker.displayName}.</p>
                ) : (
                  <div className="planner-fields grid gap-sm sm:grid-cols-2">
                    <TextField data-help-skip="The label directly names the presenter’s first or last name." label={`${label} first name`} value={names[index][0]} onChange={(value) => setName(index, 0, value)} required maxLength={100} />
                    <TextField data-help-skip="The label directly names the presenter’s first or last name." label={`${label} last name`} value={names[index][1]} onChange={(value) => setName(index, 1, value)} required maxLength={100} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <SelectField help="Place this session on one of the days set up in Event settings." label="Event day" value={dayId} onChange={setDayId} required options={[{ value: '', label: 'Choose a day' }, ...(event.days || []).map((day, i) => ({ value: day.id, label: dayOptionLabel(day, i, event.timezone) }))]} />
        <div className="planner-fields grid gap-sm sm:grid-cols-2"><TextField help={`Enter when the session begins, in ${clock}.`} label="Start time" type="time" value={startTime} onChange={setStartTime} required /><TextField help={`Enter when the session ends, in ${clock}.`} label="End time" type="time" value={endTime} onChange={setEndTime} required /></div>
        <CheckboxField help="Each new speaker gets the speaker invite email, to make an account and fill in a profile. Linked speakers get nothing." label="Invite the presenters now" hint="Each new speaker gets the speaker invite email, to make an account and fill in a profile. Linked speakers get nothing." checked={invite} onChange={setInvite} />
        <CheckboxField help="Confirm these details are ready before creating session and speaker drafts." label="I reviewed the proposal, the presenters, consent, and the time." checked={confirmed} onChange={setConfirmed} />
      </fieldset>
      <button className={secondaryButtonClass} disabled={busy || disabled || !confirmed || speakersLoading}><BusyLabel busy={busy} pending="Creating the drafts…">Create drafts</BusyLabel></button>
    </form>
  );
}

function PitchReview({ initial, current, call, settings }) {
  const { eventConfig: event } = useEventConfig();
  // Each form in the panel reports unsaved text; closing the panel, or any
  // other way out, asks first while one does.
  const [unsavedForms, setUnsavedForms] = useState({});
  const reportUnsaved = useCallback((key, value) => setUnsavedForms((forms) => (Boolean(forms[key]) === value ? forms : { ...forms, [key]: value })), []);
  const unsaved = Object.values(unsavedForms).some(Boolean);
  const [baseline, setBaseline] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [editError, setEditError] = useState(null);
  // Each result shows next to the control that caused it: { where, message }.
  const [result, setResultState] = useState(null);
  const setResult = (message, where = 'top') => setResultState(message ? { where, message } : null);
  // Bumped by "Load the current version": the draft-creation form starts
  // again, so a confirmation given for the old proposal never carries over.
  const [loads, setLoads] = useState(0);
  const errorRef = useRef(null);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  const conflict = !current || pitchRevision(current) !== pitchRevision(baseline) || current.status !== baseline.status;
  // A note, an email or the draft conversion writes on its own; Close
  // waits for it too, so its result is shown (#1681).
  const [busyForms, setBusyForms] = useState({});
  const reportBusy = useCallback((key, value) => setBusyForms((forms) => (Boolean(forms[key]) === value ? forms : { ...forms, [key]: value })), []);
  const writing = busy || Object.values(busyForms).some(Boolean);
  const leaveGuard = useUnsavedNavigation(unsaved, { blocked: writing });
  const onClose = () => leaveGuard.leave(QUEUE, { state: { keepScroll: true } });

  async function review(status, message) {
    if (busy || conflict) return;
    setBusy(true); setError(null); setResult('');
    try {
      const response = await call('reviewSessionPitch', { id: baseline.id, status, expectedStatus: baseline.status, expectedRevision: pitchRevision(baseline) });
      setBaseline((previous) => ({ ...previous, status, reviewRevision: response.revision }));
      setResult(message, 'decision');
    } catch (err) { setError(plannerError(err)); } finally { setBusy(false); }
  }
  async function saveEdit(pitch) {
    if (busy || conflict) return;
    setBusy(true); setEditError(null); setResult('');
    try {
      const response = await call('editSessionPitch', { id: baseline.id, expectedRevision: pitchRevision(baseline), pitch });
      setEditing(false);
      setBaseline((previous) => ({ ...previous, reviewRevision: response.revision }));
      setResult(response.changed.length ? 'Changes saved. The submitted copy is kept. No email was sent.' : 'Nothing changed.', 'proposal');
    } catch (err) { setEditError(err); } finally { setBusy(false); }
  }
  function reload() {
    if (!current || busy) return;
    setBaseline(current); setEditing(false); setError(null); setLoads((n) => n + 1); setResult('Current version loaded.');
  }

  // After an own save the live row catches up; show it, so the answers are current.
  const shown = !conflict && current ? current : baseline;
  const created = shown.conversion;
  return (
    <SidePanel
      title={shown.title}
      onClose={onClose}
      busy={writing}
      status={(
        <span className="flex flex-wrap items-center gap-xs">
          <StatusBadge tone={PITCH_STATUS_TONES[baseline.status]}>{PITCH_STATUS_LABELS[baseline.status]}</StatusBadge>
          <span>{shown.email}</span>
        </span>
      )}
      footer={(
        <div className="flex min-w-0 flex-col gap-xs">
          {created ? (
            <p className="text-admin-sm text-admin-ink-secondary">This pitch is already a draft session, so the decision stays Accepted. To change it, delete that session first.</p>
          ) : (
            <div className="flex flex-wrap gap-xs" role="group" aria-label="Decision">
              {DECISIONS.filter((choice) => choice.status !== baseline.status).map((choice) => (
                <button
                  key={choice.status}
                  type="button"
                  className={choice.status === 'accepted' ? primaryButtonClass : secondaryButtonClass}
                  onClick={() => review(choice.status, `${PITCH_STATUS_LABELS[choice.status]}. No email was sent.`)}
                  disabled={busy || conflict}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          )}
          {result?.where === 'decision'
            ? <SaveStatus message={result.message} />
            : <p className="text-admin-sm text-admin-ink-secondary">A decision sends no email and publishes nothing. You can change it.</p>}
        </div>
      )}
    >
      <div className="flex flex-col gap-md">
        {leaveGuard.pending ? createPortal(
          <UnsavedChangesDialog onStay={leaveGuard.stay} onDiscard={leaveGuard.discard} canDiscard={leaveGuard.canDiscard} />,
          document.body,
        ) : null}
        {conflict ? (
          <div className="flex flex-col gap-xs">
            <Notice tone="caution" message="Someone else changed this pitch while you had it open. Load the current version to continue." />
            <div><button type="button" className={secondaryButtonClass} onClick={reload} disabled={busy || !current}>Load the current version</button></div>
          </div>
        ) : null}
        <ServerErrorSummary error={error} errorRef={errorRef} />
        {result?.where === 'top' ? <SaveStatus message={result.message} /> : null}

        <Section
          id="pitch-proposal"
          title="Proposal"
          description={shown.submitted ? 'Edited by staff. The original proposal is kept.' : 'As submitted.'}
          actions={editing ? null : <AdminIconControl label="Edit pitch" icon="edit" className={secondaryButtonClass} onClick={() => { setEditing(true); setEditError(null); }} disabled={busy || conflict} />}
        >
          {editing ? (
            // Reading, notes, emails and decisions stay open to all staff;
            // only editing the proposal is held.
            <EditHold holdKey={`session_pitches/${initial.id}`} onLeave={() => setEditing(false)}>
              <PitchEditForm pitch={shown} settings={settings} busy={busy} error={editError} onSave={saveEdit} onCancel={() => setEditing(false)} onUnsaved={reportUnsaved} />
            </EditHold>
          ) : (
            <div className="flex flex-col gap-sm">
              <PitchDetails pitch={shown} />
              <p className="text-admin-sm text-admin-ink-secondary">Consent: {shown.consent ? 'Recorded for organizer review' : 'Not recorded. Ask the submitter to confirm before you use this pitch.'}</p>
              <PitchSourceMarkers row={shown} detailed timeZone={event.timezone} />
              {result?.where === 'proposal' ? <SaveStatus message={result.message} /> : null}
            </div>
          )}
        </Section>

        <Section id="pitch-notes" title="Private notes" description="Staff only. Each note shows who wrote it. You can edit your own notes. Notes never go to the submitter or into public drafts.">
          <PitchNotes pitch={current ?? baseline} call={call} onUnsaved={reportUnsaved} onBusy={reportBusy} />
        </Section>

        {/* The delivery block names itself ("Emails to the submitter") and draws its own rule. */}
        <PitchEmailDelivery pitch={baseline} notices={current?.notices} disabled={busy || conflict} call={call} onUnsaved={reportUnsaved} onBusy={reportBusy} />

        {created ? (
          <Section id="pitch-drafts" title="Drafts from this pitch">
            <div className="flex flex-wrap gap-sm">
              <Link to={`/admin/sessions/${encodeURIComponent(created.sessionId)}`} className={secondaryButtonClass}>Review session draft</Link>
              {(Array.isArray(created.speakerIds) ? created.speakerIds : [created.speakerId]).map((speakerId, index, all) => (
                <Link key={speakerId} to={`/admin/speakers/${encodeURIComponent(speakerId)}`} className={secondaryButtonClass}>
                  {all.length === 1 ? 'Review speaker draft' : `Review speaker ${index + 1}`}
                </Link>
              ))}
            </div>
          </Section>
        ) : baseline.status === 'accepted' ? (
          <Section id="pitch-convert" title="Create session and speaker drafts" description="Turn the accepted proposal into drafts you review and publish separately.">
            {/* The saved proposal, so a staff edit to the presenters shows here;
                a change to them starts the names and confirmation again. */}
            <ConvertToDrafts
              key={`${loads}:${presentersKey(shown)}`}
              pitch={shown}
              call={call}
              disabled={conflict}
              onUnsaved={reportUnsaved}
              onBusy={reportBusy}
              onConverted={(response) => {
                setBaseline((previous) => ({ ...previous, conversion: response, reviewRevision: response.revision }));
                setResult(conversionMessage(response));
              }}
            />
          </Section>
        ) : null}
      </div>
    </SidePanel>
  );
}

/**
 * Whether Firestore could hold a document with this id. Any other id in the
 * address cannot name a pitch, so the page says so without a read.
 */
function isDocumentId(id) {
  return typeof id === 'string' && id !== '' && id !== '.' && id !== '..' && !id.includes('/')
    && !/^__.*__$/.test(id) && new TextEncoder().encode(id).length <= 1500;
}

/**
 * The pitch the address names, read as one document (not the whole queue),
 * in a side panel over the queue.
 *
 * @param {{ pitchId: string }} props
 */
export function SessionPitchPanel({ pitchId }) {
  const call = useAdminApi();
  const navigate = useNavigate();
  const readable = isDocumentId(pitchId);
  // Each state names the pitch it belongs to, so a new address never shows
  // the last pitch while its own document loads.
  const [loaded, setLoaded] = useState(null);
  const [failedId, setFailedId] = useState(null);
  const [settings, setSettings] = useState(null);
  useEffect(() => {
    if (!readable) return undefined;
    return subscribeAdminDoc(`session_pitches/${pitchId}`, (data) => {
      setLoaded({ pitchId, row: data ? pitchRow({ id: pitchId, ...data }) : null });
      setFailedId(null);
    }, () => setFailedId(pitchId));
  }, [pitchId, readable]);
  useEffect(() => subscribePitchCall(setSettings, () => {}), []);
  const close = () => navigate(QUEUE, { state: { keepScroll: true } });
  const current = !readable ? null : loaded?.pitchId === pitchId ? loaded.row : undefined;
  if (current === undefined) {
    return (
      <SidePanel title="Pitch" onClose={close}>
        {failedId === pitchId ? <Notice tone="caution" message="This pitch did not load. Trying again…" /> : <AdminLoadingState label="Loading the pitch…" />}
      </SidePanel>
    );
  }
  if (!current) {
    return (
      <SidePanel title="Pitch not found" onClose={close}>
        <AdminEmptyState
          title="No such pitch"
          description="It may have been removed, or the address is wrong. Close this panel to choose another."
          action={<Link to={QUEUE} state={{ keepScroll: true }} className={secondaryButtonClass}>Back to the queue</Link>}
        />
      </SidePanel>
    );
  }
  return <PitchReview key={current.id} initial={current} current={current} call={call} settings={settings} />;
}
