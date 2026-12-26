import TextDisclosure from '../components/TextDisclosure.jsx';
// Scheduled reminders (issue #518, ADR 0006): reminders that go out on
// their own, on a schedule staff set, with wording staff approved.
// functions/src/reminders/schedules.cjs is the one staff endpoint.
//
// The path is settings → save → preview → approve:
//   1. Settings: the days before the due date, the due date on the event
//      clock (EventDateTimeField), the send time and the items.
//   2. Preview renders, on the server, one sample message per offset.
//   3. "Approve and turn on" sends the wording version and the settings
//      version the preview showed. The server refuses when either changed.
// The schedule is off by default. A change to the wording (the speaker
// reminders page) or to the settings while it is on pauses it until staff
// approve again. The state, the pause and every result are stated in words.
//
// The attendee section is its own Panel (components/
// AttendeeReminderSchedule.jsx). It follows the same path, with wording
// and the event facts in place of the due date and the items.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { reportListenerFailure } from '../useListenerFailureReport.js';
import useLoadingStage from '../../lib/useLoadingStage.js';
import { Link } from 'react-router';
import { READINESS_ITEMS, READINESS_ITEM_LABELS } from 'shared/speakerReadiness';
import { useAdminApi } from '../adminApi.js';
import { buildPreviewDoc } from '../emailPreview.js';
import { itemLabels } from '../speakerReminders.js';
import {
  dayCount,
  eventTime,
  lastRunWords,
  lastSendWords,
  nextRunWords,
  readOffsetInputs,
  speakerWord,
  stateWords,
} from '../reminderSchedules.js';
import { describeTimeZone } from '../../lib/eventDateTime.js';
import EventDateTimeField from '../components/EventDateTimeField.jsx';
import AttendeeReminderSchedule from '../components/AttendeeReminderSchedule.jsx';
import { RemoveItemButton } from '../components/listItemControls.jsx';
import Switch from '../components/Switch.jsx';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import { SCHEDULE_ACTIONS, UNSAVED_PREVIEW, communicationsError, scheduleError, scheduleProblems } from '../components/communicationsErrors.js';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import {
  CheckboxField,
  FieldError,
  Notice,
  Panel,
  TextField,
  linkButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, { AdminLoadingState, StatusBadge } from '../components/adminChrome.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { EditHold } from '../editHold.jsx';

const STATE_TONES = { on: 'ok', paused: 'caution', off: 'dead' };
const STATE_LABELS = { on: 'On', paused: 'Paused', off: 'Off' };
const SETTING_KEYS = ['offsetsDays', 'sendTime', 'dueAt', 'topics'];
const SETTING_LABELS = { offsetsDays: 'Days before the due date', sendTime: 'Send time', dueAt: 'Due date', topics: 'Items to remind about' };

/** A schedule's settings, with who saved them last, as the conflict notice reads them. */
function settingsOf(data) {
  return data ? { ...data.settings, updatedBy: data.updatedBy } : null;
}

function formFrom(data) {
  return {
    offsets: data.settings.offsetsDays.map(String),
    sendTime: data.settings.sendTime,
    dueAt: data.settings.dueAt,
    topics: new Set(data.settings.topics),
  };
}

function sameForm(form, data) {
  const offsets = readOffsetInputs(form.offsets).days;
  return JSON.stringify([offsets, form.sendTime, form.dueAt, READINESS_ITEMS.filter((item) => form.topics.has(item))])
    === JSON.stringify([data.settings.offsetsDays, data.settings.sendTime, data.settings.dueAt, data.settings.topics]);
}

const LANGUAGE_NAMES = { en: 'English', es: 'Spanish' };

function MessageBody({ message, label, testId, lang }) {
  const srcDoc = useMemo(() => (message.html ? buildPreviewDoc(message.html) : null), [message.html]);
  return (
    <>
      {srcDoc ? (
        <iframe
          sandbox=""
          srcDoc={srcDoc}
          referrerPolicy="no-referrer"
          title={label}
          className="block h-[20rem] w-full rounded-admin border-admin-hairline border-admin-rule-hairline [color-scheme:light]"
        />
      ) : null}
      <TextDisclosure title="Text preview" defaultOpen={!srcDoc} className="text-admin-sm" titleClassName="admin-target cursor-pointer font-semibold text-admin-ink">
        <pre lang={lang} data-testid={testId} className="mt-2xs max-h-[20rem] overflow-auto whitespace-pre-wrap break-words font-admin-ui text-admin-sm text-admin-ink">
          {message.text}
        </pre>
      </TextDisclosure>
    </>
  );
}

function SampleMessage({ sample, timeZone }) {
  const { alternate } = sample;
  return (
    <section aria-label={`${sample.offsetDays}-day reminder`} className="flex flex-col gap-xs border-admin-rule-hairline border-t-admin-hairline pt-sm">
      <div className="flex items-center gap-2xs"><h4 className="text-admin-base font-bold text-admin-ink">
        {sample.offsetDays}-day reminder
      </h4></div>
      <p className="text-admin-sm text-admin-ink">
        Sends from {eventTime(sample.opensAt, timeZone)}.
        {sample.state === 'closed' ? ' This reminder date has passed, so it will not send.' : ''}
        {sample.state === 'empty' ? ' Quiet hours cover this whole reminder, so it will not send.' : ''}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-sm gap-y-3xs text-admin-sm">
        <dt className="font-semibold text-admin-ink">Sample</dt>
        <dd className="text-admin-ink">{sample.sample ? 'A sample speaker. Nobody owes an item now.' : `${sample.speakerName} (${sample.to})`}</dd>
        <dt className="font-semibold text-admin-ink">Subject</dt>
        <dd lang={sample.language} className="wrap-anywhere text-admin-ink">{sample.subject}</dd>
        <dt className="font-semibold text-admin-ink">Items</dt>
        <dd className="text-admin-ink">{itemLabels(sample.items)}</dd>
      </dl>
      <MessageBody message={sample} label={`${sample.offsetDays}-day reminder preview`} testId={`schedule-preview-text-${sample.offsetDays}`} lang={sample.language} />
      {alternate ? (
        <div className="flex flex-col gap-xs">
          <p className="text-admin-sm text-admin-ink">
            Speakers who use the site in {LANGUAGE_NAMES[alternate.language]} get this version. You approve both.
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-sm gap-y-3xs text-admin-sm">
            <dt className="font-semibold text-admin-ink">Subject</dt>
            <dd lang={alternate.language} className="wrap-anywhere text-admin-ink">{alternate.subject}</dd>
          </dl>
          <MessageBody
            message={alternate}
            label={`${sample.offsetDays}-day reminder preview in ${LANGUAGE_NAMES[alternate.language]}`}
            testId={`schedule-preview-text-${sample.offsetDays}-${alternate.language}`}
            lang={alternate.language}
          />
        </div>
      ) : null}
    </section>
  );
}

function NextRunPanel({ data }) {
  const { nextRun, timeZone, state } = data;
  const reach = nextRun?.reach;
  const lastSend = lastSendWords(data, 'reminder');
  return (
    <section aria-labelledby="next-run-heading" className="flex flex-col gap-xs">
      <div className="flex items-center gap-2xs"><h3 id="next-run-heading" className="text-admin-base font-bold text-admin-ink">Next run</h3></div>
      {state !== 'on' ? (
        <p className="text-admin-sm text-admin-ink">Nothing sends while the schedule is {state === 'paused' ? 'paused' : 'off'}. This is what it would do when on.</p>
      ) : null}
      <p className="text-admin-sm text-admin-ink" data-testid="next-run">{nextRunWords(nextRun, timeZone)}</p>
      {reach ? (
        <>
          <p className="text-admin-sm text-admin-ink">
            It would reach {speakerWord(reach.count)}{reach.count ? `: ${reach.names.join(', ')}${reach.count > reach.names.length ? ', and others' : ''}` : ''}.
          </p>
          {reach.waitingCount ? (
            <div className="text-admin-sm text-admin-ink">
              <p>{speakerWord(reach.waitingCount)} {reach.waitingCount === 1 ? 'waits' : 'wait'} on the 24-hour limit after a recent reminder:</p>
              <ul className="list-disc ps-5">
                {reach.waiting.map((row) => (
                  <li key={`${row.name}-${row.until}`}>{row.name}, from {eventTime(row.until, timeZone)}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
      {lastSend ? <p className="text-admin-sm text-admin-ink" data-testid="last-send">{lastSend}</p> : null}
      <p className="text-admin-sm text-admin-ink" data-testid="last-run">{lastRunWords(data.lastRun, timeZone)}</p>
    </section>
  );
}

function SpeakerSchedule({ call, onSettled }) {
  const offsetsId = useId();
  const topicsId = useId();
  const resultRef = useRef(null);
  const busyRef = useRef(false);
  const formRevision = useRef(0);
  const previewRevision = useRef(null);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(null);
  const [dueProblem, setDueProblem] = useState(null);
  const [offsetsProblem, setOffsetsProblem] = useState(null);
  // What the server refused in the other settings; an edit of one clears it.
  const [refused, setRefused] = useState({});
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(null); // 'save' | 'preview' | 'approve' | 'disable'
  const [result, setResult] = useState(null); // { tone, message, seq }
  // A refused preview marks the blank due date until one is set (issue #2012).
  const [previewChecked, setPreviewChecked] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  // Refused days are listed at the top of the form; `action` names what was refused.
  const [refusal, setRefusal] = useState({ attempt: 0, action: 'saving' });
  const formRef = useRef(null);
  useFocusFirstError(formRef, focusRequest);
  const edit = useEditConflict();
  const adoptOpened = edit.adopt;

  const show = useCallback((tone, message) => {
    setResult((current) => ({ tone, message, seq: (current?.seq ?? 0) + 1 }));
  }, []);

  const apply = useCallback((next) => {
    formRevision.current += 1;
    adoptOpened(next.settings);
    setData(next);
    setForm({ ...formFrom(next), loadedVersion: formRevision.current });
    setDueProblem(null);
    setOffsetsProblem(null);
    setRefused({});
    setPreviewChecked(false);
    setPreview(null);
    previewRevision.current = null;
  }, [adoptOpened]);

  // False when the read failed, so a saved change can say the schedule on
  // screen is out of date.
  const load = useCallback(async () => {
    setLoading(true);
    const revision = formRevision.current;
    try {
      const next = await call('reminderSchedules', { action: 'get', schedule: 'speakers' });
      // An edit or a newer answer since this read began wins. React runs the
      // mount effect twice in development, and the later answer would
      // otherwise wipe what was typed.
      if (revision === formRevision.current) apply(next);
      setLoadError(null);
      return true;
    } catch (err) {
      setLoadError(communicationsError(err, 'The schedule could not be loaded. Try again.'));
      return false;
    } finally {
      setLoading(false);
    }
  }, [apply, call]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (data || loadError) onSettled(); }, [data, loadError, onSettled]);

  // Every result moves focus to its heading, so a keyboard or screen reader
  // user hears what happened.
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);

  if (loadError && !data) return <Panel title="Speakers"><Notice tone="error" message={loadError} /><button type="button" className={secondaryButtonClass} onClick={load} disabled={loading} aria-busy={loading || undefined}>{loading ? 'Trying again…' : 'Try again'}</button></Panel>;
  if (!data || !form) return <AdminLoadingState label="Loading the schedule…" />;

  const { timeZone } = data;
  const dirty = !sameForm(form, data);
  const dueMissing = previewChecked && !form.dueAt ? (dueProblem ?? 'Set a due date to preview the reminders.') : null;

  /** The settings as a save sends them. */
  function settingsBody(offsets) {
    return {
      offsetsDays: offsets.days,
      sendTime: form.sendTime,
      dueAt: form.dueAt || null,
      topics: READINESS_ITEMS.filter((item) => form.topics.has(item)),
    };
  }

  function update(patch) {
    if (busyRef.current && busy !== 'preview') return;
    formRevision.current += 1;
    setForm({ ...form, ...patch });
    setRefused((current) => ({ ...current, ...Object.fromEntries(Object.keys(patch).map((key) => [key, null])) }));
    setPreview(null);
    setResult(null);
  }

  async function run(kind, body, onDone) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(kind);
    const revision = formRevision.current;
    try {
      const next = await call('reminderSchedules', { schedule: 'speakers', ...body });
      if (kind === 'preview' && revision !== formRevision.current) return;
      if (next?.refreshError) {
        // The change is stored; only the read after it failed. Read the
        // schedule again.
        setPreview(null);
        // The organizer's change is done, so they see that; the failed
        // re-read is ours to fix and is reported.
        show('ok', 'The change is saved.');
        reportListenerFailure('reminder-schedule-refresh', next.refreshError);
        if (!(await load())) show('caution', 'The change is saved, but the schedule could not be loaded. Refresh the page.');
        return;
      }
      onDone(next);
    } catch (err) {
      if (kind === 'preview' && revision !== formRevision.current) return;
      if (edit.capture(err)) {
        // No listener here, so their version is read again for the notice.
        setResult(null);
        edit.readLatest(() => call('reminderSchedules', { action: 'get', schedule: 'speakers' }));
        return;
      }
      const problems = scheduleProblems(err, SETTING_KEYS);
      if (problems) {
        if (problems.offsetsDays) setOffsetsProblem(problems.offsetsDays);
        setRefused(problems);
        setResult(null);
        setRefusal((current) => ({ attempt: current.attempt + 1, action: SCHEDULE_ACTIONS[kind] }));
        return;
      }
      show('error', scheduleError(err, kind));
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  function save(event) {
    event?.preventDefault();
    if (busyRef.current) return;
    const offsets = readOffsetInputs(form.offsets, data.limits);
    setOffsetsProblem(offsets.problem);
    if (offsets.problem || dueProblem) {
      setResult(null);
      setRefusal((current) => ({ attempt: current.attempt + 1, action: 'saving' }));
      return;
    }
    run('save', {
      action: 'save',
      ...settingsBody(offsets),
      expected: edit.expected(SETTING_KEYS),
    }, (next) => {
      apply(next);
      show(next.state === 'paused' && data.state === 'on' ? 'caution' : 'ok', next.state === 'paused' && data.state === 'on'
        ? 'Settings saved. The schedule is paused until you preview and approve it again.'
        : 'Settings saved.');
    });
  }

  // Unsaved settings preview as they are in the form; the server writes
  // nothing, and a preview of unsaved settings cannot be approved.
  function runPreview() {
    if (busyRef.current) return;
    setPreviewChecked(true);
    if (!form.dueAt) {
      setResult(null);
      setFocusRequest((count) => count + 1);
      return;
    }
    const offsets = readOffsetInputs(form.offsets, data.limits);
    setOffsetsProblem(offsets.problem);
    if (offsets.problem) {
      setResult(null);
      setRefusal((current) => ({ attempt: current.attempt + 1, action: 'previewing' }));
      return;
    }
    const revision = formRevision.current;
    run('preview', { action: 'preview', ...(dirty ? { unsaved: settingsBody(offsets) } : {}) }, (next) => {
      if (revision !== formRevision.current) return;
      previewRevision.current = revision;
      setPreview(next);
      show('ok', `${next.saved === false ? 'Preview ready for settings that are not saved yet' : 'Preview ready'}: ${next.samples.length} ${next.samples.length === 1 ? 'reminder' : 'reminders'}. ${speakerWord(next.audienceCount)} ${next.audienceCount === 1 ? 'owes' : 'owe'} a chosen item now.`);
    });
  }

  function approve() {
    if (!preview || dirty || previewRevision.current !== formRevision.current) {
      setPreview(null);
      show('caution', 'The settings changed. Save them, then preview again before approving.');
      return;
    }
    run('approve', { action: 'approve', wordingVersion: preview.wordingVersion, settingsVersion: preview.settingsVersion }, (next) => {
      apply(next);
      show('ok', 'Approved. Scheduled speaker reminders are on.');
    });
  }

  function turnOff() {
    run('disable', { action: 'disable' }, (next) => {
      setData(next);
      show('ok', 'Scheduled speaker reminders are off.');
    });
  }

  const zone = timeZone ? describeTimeZone(timeZone) : 'the event’s time zone';
  function shownSetting(field, value) {
    if (field === 'offsetsDays') return (value ?? []).map(dayCount).join(', ') || 'Empty';
    if (field === 'dueAt') return value ? eventTime(value, timeZone) : 'Empty';
    if (field === 'topics') return (value ?? []).map((item) => READINESS_ITEM_LABELS[item] ?? item).join(', ') || 'Empty';
    return value || 'Empty';
  }

  return (
    <EditHold holdKey="reminder_schedules/speakers">
    <Panel
      title="Speakers"
      description="Remind speakers about missing items before the due date. Each speaker can receive one reminder every 24 hours."
      actions={<StatusBadge tone={STATE_TONES[data.state]}>{STATE_LABELS[data.state]}</StatusBadge>}
    >
      <div className="flex flex-col gap-md">
        <Switch hint="Send reminders automatically to speakers who still owe the selected items." label="Scheduled speaker reminders" checked={data.state !== 'off'} disabled={Boolean(busy)} onChange={(enabled) => { if (!enabled) turnOff(); else if (preview && !dirty) approve(); else runPreview(); }} />
        <p className="text-admin-base font-semibold text-admin-ink" data-testid="schedule-state">
          {stateWords(data.state)}
          {data.state !== 'off' && data.approval?.at ? ` Approved ${eventTime(data.approval.at, timeZone)}.` : ''}
        </p>
        {data.paused ? (
          <Notice tone="caution" message="Reminders are paused because the message or settings changed. Preview and approve them to resume." />
        ) : null}
        {data.state === 'on' && !data.wording.matchesApproval ? (
          <Notice tone="caution" message="The reminder wording is not the wording you approved. The next run sends nothing and pauses the schedule. Preview, then approve again." />
        ) : null}
        {data.eventEnded ? <Notice tone="info" message="The event has ended. Scheduled reminders do not send." /> : null}
        {loadError ? <div className="flex flex-col gap-xs"><Notice tone="error" message={loadError} /><button type="button" className={secondaryButtonClass} onClick={load} disabled={loading}>{loading ? 'Trying again…' : 'Try again'}</button></div> : null}

        <form ref={formRef} className="flex flex-col gap-md" onSubmit={save} noValidate>
          <FormErrorSummary formRef={formRef} attempt={refusal.attempt} active={refusal.attempt > 0} action={refusal.action} />
          <fieldset  disabled={Boolean(busy && busy !== 'preview')} className="flex min-w-0 flex-col gap-md">
          <legend className="sr-only">Speaker reminder settings </legend>
          <fieldset aria-label={["Days before the due date "].join('').trim()} aria-describedby={offsetsProblem ? `${offsetsId}-hint ${offsetsId}-error` : `${offsetsId}-hint`} className="flex flex-col gap-xs">
            <legend className="text-admin-base font-semibold text-admin-ink">Days before the due date</legend>
            <p id={`${offsetsId}-hint`} className="text-admin-sm text-admin-ink-secondary">
              Choose how many days before the due date to send each reminder.
            </p>
            {form.offsets.map((value, index) => (
              <div key={index} className="flex flex-wrap items-end gap-xs">
                <TextField
                  label={`Reminder ${index + 1}, days before`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={data.limits.maxOffsetDays}
                  value={value}
                  onChange={(next) => update({ offsets: form.offsets.map((old, i) => (i === index ? next : old)) })}
                />
                {form.offsets.length > 1 ? (
                  <RemoveItemButton name={`Remove reminder ${index + 1}`} onClick={() => update({ offsets: form.offsets.filter((_, i) => i !== index) })} />
                ) : null}
              </div>
            ))}
            {form.offsets.length < data.limits.maxOffsets ? (
              <div>
                <button type="button" className={secondaryButtonClass} onClick={() => update({ offsets: [...form.offsets, ''] })}>
                  Add a reminder
                </button>
              </div>
            ) : null}
            <FieldError id={`${offsetsId}-error`} message={offsetsProblem} />
          </fieldset>

          <EventDateTimeField key={form.loadedVersion}
            label="Due date"
            value={form.dueAt}
            timeZone={timeZone}
            onChange={(value) => update({ dueAt: value })}
            onProblemChange={setDueProblem}
            showError={refusal.attempt > 0}
            error={dueMissing ?? refused.dueAt}
            summaryPrefix="Due"
            emptySummary="No due date is set."
            clearable
          />

          <TextField width="sm"
            label="Send time"
            type="time"
            value={form.sendTime}
            onChange={(value) => update({ sendTime: value })}
            error={refused.sendTime}
            hint={`On the event clock, ${zone}. Nothing sends from 8:00 PM to 8:00 AM; a reminder due then waits for 8:00 AM.`}
          />

          <fieldset aria-label={["Items to remind about "].join('').trim()} aria-describedby={refused.topics ? `${topicsId}-hint ${topicsId}-error` : `${topicsId}-hint`} className="flex flex-col gap-xs">
            <legend className="text-admin-base font-semibold text-admin-ink">Items to remind about</legend>
            <p id={`${topicsId}-hint`} className="text-admin-sm text-admin-ink-secondary">
              Each speaker’s message names only the chosen items that speaker still owes.
            </p>
            {READINESS_ITEMS.map((item) => (
              <CheckboxField
                key={item}
                label={READINESS_ITEM_LABELS[item]}
                checked={form.topics.has(item)}
                onChange={() => {
                  const next = new Set(form.topics);
                  if (next.has(item)) next.delete(item);
                  else next.add(item);
                  update({ topics: next });
                }}
              />
            ))}
            <FieldError id={`${topicsId}-error`} message={refused.topics} />
          </fieldset>

          </fieldset>
          <EditConflictNotice
            conflict={edit.conflict}
            read={{ ...edit.read, latest: settingsOf(edit.read.latest) }}
            labels={SETTING_LABELS}
            format={shownSetting}
            timeZone={timeZone}
            busy={Boolean(busy)}
            onSaveMine={() => { edit.overrule(edit.read.latest.settings); save(); }}
            onDiscardMine={() => apply(edit.read.latest)}
          />
          <div className="flex flex-wrap items-center gap-xs">
            <button type="submit" className={primaryButtonClass} aria-disabled={Boolean(busy) || undefined} aria-busy={busy === 'save'}>
              <BusyLabel busy={busy === 'save'} pending="Saving the schedule…">Save</BusyLabel>
            </button>
            <button type="button" className={secondaryButtonClass} onClick={runPreview} disabled={Boolean(busy)} aria-busy={busy === 'preview'}>
              <BusyLabel busy={busy === 'preview'} pending="Preparing the preview…">Preview</BusyLabel>
            </button>
          </div>
        </form>

        {result ? (
          <section aria-labelledby="schedule-result-heading" className="flex flex-col gap-2xs">
            <div className="flex items-center gap-2xs"><h3 id="schedule-result-heading" ref={resultRef} tabIndex={-1} className="text-admin-base font-bold text-admin-ink">
              Result</h3></div>
            <Notice tone={result.tone} message={result.message} />
          </section>
        ) : null}

        {preview ? (
          <section aria-labelledby="schedule-preview-heading" className="flex flex-col gap-sm">
            <div className="flex items-center gap-2xs"><h3 id="schedule-preview-heading" className="text-admin-base font-bold text-admin-ink">Preview</h3></div>
            {preview.usedFallback ? (
              <Notice tone="caution" message="The saved message could not be used. Review the default message below before turning reminders on." />
            ) : null}
            {preview.saved === false ? <Notice tone="caution" message={UNSAVED_PREVIEW} /> : null}
            {preview.samples.map((sample) => (
              <SampleMessage key={sample.windowKey} sample={sample} timeZone={timeZone} />
            ))}
            {preview.saved === false ? null : (
              <div>
                <button type="button" className={primaryButtonClass} onClick={approve} disabled={Boolean(busy)} aria-busy={busy === 'approve'}>
                  <BusyLabel busy={busy === 'approve'} pending="Approving the reminders…">Approve and turn on</BusyLabel>
                </button>
              </div>
            )}
          </section>
        ) : null}

        <NextRunPanel data={data} />
      </div>
    </Panel>
    </EditHold>
  );
}

export default function AdminReminderSchedules() {
  const call = useAdminApi();
  // The Speakers panel loads as one line and grows into a form whose height
  // depends on its data, so nothing drawn below it can keep its place. The
  // Attendees panel requests its data at once but draws only after the
  // Speakers panel has its data or its error, and stays drawn through a later
  // Speakers retry. It can appear after its own data has arrived (coordinator
  // ruling, Dec. 2). The request has no client timeout, so the wait is bounded:
  // at the one-minute loading stage the Attendees panel draws anyway.
  const [speakersSettled, setSpeakersSettled] = useState(false);
  const settleSpeakers = useCallback(() => setSpeakersSettled(true), []);
  const { stage: speakersStage } = useLoadingStage({ active: !speakersSettled, report: false });
  const holdAttendees = !speakersSettled && speakersStage !== 'prolonged';
  return (
    <div className="flex flex-col gap-md">
      <AdminPageHeader
        title="Scheduled reminders"
        description="Send automatic reminders before a deadline or the event. Review each message before turning its schedule on."
        actions={<Link to="/admin/speakers/reminders/send" className={linkButtonClass}>Speaker reminders</Link>}
      />
      <SpeakerSchedule call={call} onSettled={settleSpeakers} />
      <AttendeeReminderSchedule call={call} hold={holdAttendees} />
    </div>
  );
}
