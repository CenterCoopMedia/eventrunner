import { plannerError } from '../plannerErrors.js';
// The call for sessions: open or closed, its deadline, and where people
// pitch. Operator-only. Moved unchanged from the pitch page so the queue
// holds the queue alone (ADR 0008, admin review).
import Switch from './Switch.jsx';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { readPitchFormUrl } from 'shared/pitch';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import EventDateTimeField from './EventDateTimeField.jsx';
import { Radio } from '../../components/forms/Choice.jsx';
import { changedCallSettings, sameCallSettings } from '../pitchCallSettings.js';
import { usePitchSettingsForm } from '../pitchSettingsForms.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { useSnapshotOrder } from '../adminWriteClock.js';
import { Panel, Notice, SaveStatus, TextField, SelectField,
  ServerErrorSummary, fieldHintClass, fieldLabelClass, secondaryButtonClass } from './formControls.jsx';

// A stored null deadline is "Open until I close it" (issue #476). A
// missing deadline (no saved call yet) starts on a set date and time.
const deadlineModeOf = (settings) => (settings?.closesAt === null ? 'open' : 'date');
const intakeOptions = [
  { value: 'native', label: 'This site’s pitch form' },
  { value: 'external', label: 'An external form, such as Airtable' },
];

const CALL_KEYS = ['enabled', 'closesAt', 'externalFormUrl'];
function shownField(field, value, timeZone) {
  if (field === 'enabled') return value === true ? 'Yes' : 'No';
  if (field === 'closesAt') {
    if (value === null) return 'Open until I close it';
    const at = value ? new Date(value) : null;
    return at && !Number.isNaN(at.getTime())
      ? at.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', ...(timeZone ? { timeZone } : {}) })
      : 'Empty';
  }
  return readPitchFormUrl(value) || 'This site’s pitch form';
}

const CALL_LABELS = { enabled: 'Accept session pitches', closesAt: 'Deadline', externalFormUrl: 'External form address' };

export default function PitchCallSettings({ settings, call, timeZone, control }) {
  const [baseline, setBaseline] = useState(settings);
  const [enabled, setEnabled] = useState(settings.enabled === true);
  const [closesAt, setClosesAt] = useState(settings.closesAt || '');
  const [deadlineMode, setDeadlineMode] = useState(deadlineModeOf(settings));
  const deadlineModeId = useId();
  const [deadlineProblem, setDeadlineProblem] = useState(null);
  const [deadlineKey, setDeadlineKey] = useState(0);
  const [showDeadlineError, setShowDeadlineError] = useState(false);
  const [refused, setRefused] = useState(0);
  const [savedElsewhere, setSavedElsewhere] = useState(false);
  // Whether the deadline boxes hold a partial entry since the last load or
  // save, so a date typed without its time (no stored value yet) counts as a
  // change, and erasing it again does not.
  const [deadlineEdited, setDeadlineEdited] = useState(false);
  const deadlineHasText = () => [...(formRef.current?.querySelectorAll('input[type="date"], input[type="time"]') ?? [])]
    .some((input) => input.value !== '');
  // The same reader as the server and /pitch, so the choice shown is the one in effect.
  const savedFormUrl = readPitchFormUrl(settings.externalFormUrl);
  const [intake, setIntake] = useState(savedFormUrl ? 'external' : 'native');
  const [formUrl, setFormUrl] = useState(savedFormUrl || '');
  const [formUrlError, setFormUrlError] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const errorRef = useRef(null);
  const formRef = useRef(null);
  // The call as this form last loaded it, kept when a save elsewhere moves the baseline.
  const opened = useEditConflict();
  const acceptSnapshot = useSnapshotOrder();
  const adoptOpened = opened.adopt;
  useEffect(() => { adoptOpened(settings); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the values first shown
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  useFocusFirstError(formRef, refused);
  function load(next, replaceDraft = true) {
    const nextFormUrl = readPitchFormUrl(next.externalFormUrl);
    setBaseline(next); setEnabled(next.enabled === true); setClosesAt(next.closesAt || ''); setDeadlineMode(deadlineModeOf(next));
    setIntake(nextFormUrl ? 'external' : 'native'); setFormUrl(nextFormUrl || ''); setFormUrlError(''); setSavedElsewhere(false); setDeadlineEdited(false);
    adoptOpened(next);
    if (!replaceDraft) return;
    setDeadlineProblem(null);
    setShowDeadlineError(false);
    setDeadlineKey((key) => key + 1);
    setRefused(0);
    setError(null);
    setResult('');
  }
  // The panel is not keyed on the saved values: a remount on this panel's own
  // save dropped "Call settings saved." and the focus with it (#476). A
  // snapshot that matches the form, or arrives while nothing is edited, is
  // taken in place. One that differs from unsaved edits keeps the edits.
  // The date stays in state while "Open until I close it" is chosen, so
  // going back to a set deadline brings the earlier date back.
  const effectiveClosesAt = deadlineMode === 'open' ? null : closesAt;
  const formNow = { enabled, closesAt: effectiveClosesAt, externalFormUrl: intake === 'external' ? formUrl.trim() : null };
  useLayoutEffect(() => {
    if (!acceptSnapshot(settings.callUpdatedAt)) return;
    if (sameCallSettings(settings, baseline)) return;
    const matchesDraft = sameCallSettings(formNow, settings);
    if (matchesDraft || sameCallSettings(formNow, baseline)) load(settings, !matchesDraft);
    else { setBaseline(settings); setSavedElsewhere(true); }
  }, [settings]); // eslint-disable-line react-hooks/exhaustive-deps -- runs only when the saved settings change
  // Saved through the page's save bar: resolves true once saved.
  async function save() {
    if (busy) return false;
    const externalFormUrl = intake === 'external' ? formUrl.trim() : null;
    // A blank address would save as "no external form" and silently reopen native intake.
    const formUrlProblem = intake !== 'external' ? ''
      : !externalFormUrl ? 'Enter the form address, or choose this site’s pitch form.'
        : !readPitchFormUrl(externalFormUrl) ? 'Use an address that starts with https://.' : '';
    // Mark every refused field at once. Focus goes to the first one, and an
    // earlier "Call settings saved." does not stay beside the new errors.
    const dateProblem = deadlineMode === 'date' ? deadlineProblem : null;
    if (dateProblem || formUrlProblem) {
      if (dateProblem) setShowDeadlineError(true);
      setFormUrlError(formUrlProblem);
      setResult('');
      setRefused((count) => count + 1);
      return false;
    }
    setFormUrlError(''); setError(null); setResult(''); setBusy(true);
    try {
      const response = await call('updatePitchCall', { enabled, closesAt: effectiveClosesAt, externalFormUrl, expected: opened.expected(CALL_KEYS) });
      // The transaction may keep another editor's change to a setting this
      // save left alone, even when their snapshot arrived before this
      // response. Its returned call is the saved state, so the save bar
      // clears at once and the snapshot that follows changes nothing.
      if (acceptSnapshot(response.callUpdatedAt)) {
        load({ ...baseline, enabled, closesAt: effectiveClosesAt, externalFormUrl, ...response }, false);
      }
      setResult('Call settings saved.');
      return true;
    } catch (err) {
      if (opened.capture(err)) return false;
      setError(plannerError(err));
      return false;
    } finally { setBusy(false); }
  }
  // Each of the three settings counts once, by the choice shown as well as
  // the stored value: picking an external form before typing its address,
  // or a set deadline before picking its date, is already a change to save.
  const savedIntake = readPitchFormUrl(baseline.externalFormUrl) ? 'external' : 'native';
  const changedCount = Number((enabled === true) !== (baseline.enabled === true))
    + Number(deadlineMode !== deadlineModeOf(baseline)
      || (deadlineMode === 'date' && (changedCallSettings({ closesAt }, { closesAt: baseline.closesAt }) > 0 || (deadlineEdited && !closesAt))))
    + Number(intake !== savedIntake
      || (intake === 'external' && changedCallSettings({ externalFormUrl: formUrl.trim() }, { externalFormUrl: baseline.externalFormUrl }) > 0));
  // A call left open saves after the options and emails, so it cannot open with settings that then fail
  // to save; a closure saves before them, so their refusal cannot keep the call open.
  usePitchSettingsForm(control, 'call', { count: changedCount, busy, phase: enabled === true ? 'last' : 'first', save, discard: () => load(baseline), formRef });
  return <Panel title="Call settings" description="Choose when and where people can submit proposals.">
    <form ref={formRef} tabIndex={-1} aria-label="Call settings" onSubmit={(event) => { event.preventDefault(); save(); }} className="space-y-sm">
      <ServerErrorSummary error={error} errorRef={errorRef} />
      <EditConflictNotice conflict={opened.conflict} latest={settings && { ...settings, updatedAt: settings.callUpdatedAt }} labels={CALL_LABELS} format={(field, value) => shownField(field, value, timeZone)} timeZone={timeZone} busy={busy}
        onSaveMine={() => { opened.overrule(settings); save(); }} onDiscardMine={() => load(settings)} />
      {savedElsewhere && !opened.conflict ? <><Notice tone="caution" message="The saved call settings changed. Your unsaved edits are still here." /><button type="button" className={secondaryButtonClass} onClick={() => load(baseline)} disabled={busy}>Load saved settings</button></> : null}
      <fieldset disabled={busy} className="space-y-sm">
        <Switch label="Accept session pitches" checked={enabled} onChange={setEnabled} />
        <fieldset className="flex min-w-0 flex-col gap-3xs">
          <legend className={`${fieldLabelClass} mb-3xs`}>When intake closes</legend>
          <Radio tone="admin" name={`${deadlineModeId}-mode`} value="date" checked={deadlineMode === 'date'} onChange={() => setDeadlineMode('date')} label="At a set date and time" />
          <Radio tone="admin" name={`${deadlineModeId}-mode`} value="open" checked={deadlineMode === 'open'} onChange={() => setDeadlineMode('open')} label="Open until I close it" aria-describedby={deadlineMode === 'open' ? `${deadlineModeId}-open-hint` : undefined} />
          {deadlineMode === 'open' ? <p id={`${deadlineModeId}-open-hint`} className={`${fieldHintClass} text-pretty`}>Turn off “Accept session pitches” to close the call.</p> : null}
        </fieldset>
        {deadlineMode === 'date' ? <EventDateTimeField key={deadlineKey} label="Deadline" value={closesAt} timeZone={timeZone} onChange={(value) => { setClosesAt(value || ''); setDeadlineEdited(deadlineHasText()); }} onProblemChange={setDeadlineProblem} required showError={showDeadlineError} summaryPrefix="Intake closes" emptySummary="No deadline is set. Enter one, or choose “Open until I close it”." hint="Intake closes at this date and time." /> : null}
        <SelectField label="Where people pitch" value={intake} onChange={setIntake} options={intakeOptions} hint="With an external form, the site links to it. Use Import pitches to bring the form responses into the queue as CSV." />
        {intake === 'external' ? <TextField name="externalFormUrl" label="External form address" type="url" value={formUrl} onChange={(v) => { setFormUrl(v); setFormUrlError(''); }} required maxLength={2048} error={formUrlError} hint="Use the form’s public https:// share link." /> : null}
      </fieldset>
      {result ? <SaveStatus message={result} /> : null}
    </form>
  </Panel>;
}

