import TextDisclosure from './TextDisclosure.jsx';
// The attendee panel of the Scheduled reminders page (issue #518, ADR
// 0006): "the event is in N days", with the time, the place and the ticket
// link, to registered attendees before the event starts.
// functions/src/reminders/attendeeActions.cjs is the server side.
//
// The path is settings and wording → save → preview → approve, as in the
// speaker panel. The wording is plain text with one placeholder,
// {{days_until}}. The server adds the facts (start, venue, ticket link) and
// sends on the announcement stream, with the unsubscribe link. Approval
// binds the wording, the settings and the facts the preview showed. The
// next-run panel gives counts only: attendee addresses never reach it.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { reportListenerFailure } from '../useListenerFailureReport.js';
import { buildPreviewDoc } from '../emailPreview.js';
import {
  attendeeLastRunWords,
  attendeeStateWords,
  attendeeWord,
  addressWord,
  dayCount,
  draftProblems,
  eventTime,
  lastSendWords,
  nextRunWords,
  reachWords,
  readOffsetInputs,
} from '../reminderSchedules.js';
import { describeTimeZone } from '../../lib/eventDateTime.js';
import { RemoveItemButton } from './listItemControls.jsx';
import Switch from './Switch.jsx';
import FormErrorSummary from './FormErrorSummary.jsx';
import { SCHEDULE_ACTIONS, UNSAVED_PREVIEW, communicationsError, scheduleError, scheduleProblems } from './communicationsErrors.js';
import {
  FieldError,
  Notice,
  Panel,
  TextAreaField,
  TextField,
  primaryButtonClass,
  secondaryButtonClass,
} from './formControls.jsx';
import { AdminLoadingState, StatusBadge } from './adminChrome.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import { EditHold } from '../editHold.jsx';

const STATE_TONES = { on: 'ok', paused: 'caution', off: 'dead' };
const STATE_LABELS = { on: 'On', paused: 'Paused', off: 'Off' };
const SETTING_KEYS = ['offsetsDays', 'sendTime', 'draft'];
// The server compares the subject and the message one by one.
const SETTING_LABELS = {
  offsetsDays: 'Days before the event', sendTime: 'Attendee send time',
  'draft.subject': 'Attendee reminder subject', 'draft.message': 'Attendee reminder message',
};

/** A schedule's settings as the conflict notice reads them, one entry per field the server compares. */
function settingsOf(data) {
  if (!data) return null;
  const { draft, ...settings } = data.settings;
  return { ...settings, 'draft.subject': draft.subject, 'draft.message': draft.message, updatedBy: data.updatedBy };
}

function formFrom(data) {
  return {
    offsets: data.settings.offsetsDays.map(String),
    sendTime: data.settings.sendTime,
    subject: data.settings.draft.subject.replaceAll('{{days_until}}', '[Days until event]'),
    message: data.settings.draft.message.replaceAll('{{days_until}}', '[Days until event]'),
  };
}

function sameForm(form, data) {
  const offsets = readOffsetInputs(form.offsets).days;
  const { settings } = data;
  return JSON.stringify([offsets, form.sendTime, form.subject.trim().replaceAll('[Days until event]', '{{days_until}}'), form.message.trim().replaceAll('[Days until event]', '{{days_until}}')])
    === JSON.stringify([settings.offsetsDays, settings.sendTime, settings.draft.subject, settings.draft.message]);
}

function SampleBody({ sample, name, testId }) {
  const srcDoc = useMemo(() => (sample.html ? buildPreviewDoc(sample.html) : null), [sample.html]);
  return (
    <div className="flex flex-col gap-xs">
      <dl className="grid grid-cols-[auto_1fr] gap-x-sm gap-y-3xs text-admin-sm">
        <dt className="font-semibold text-admin-ink">Subject</dt>
        <dd className="wrap-anywhere text-admin-ink">{sample.subject}</dd>
      </dl>
      {srcDoc ? (
        <iframe
          sandbox=""
          srcDoc={srcDoc}
          referrerPolicy="no-referrer"
          title={`${name}, preview`}
          className="block h-[20rem] w-full rounded-admin border-admin-hairline border-admin-rule-hairline [color-scheme:light]"
        />
      ) : null}
      <TextDisclosure title="Text preview" defaultOpen={!srcDoc} className="text-admin-sm" titleClassName="admin-target cursor-pointer font-semibold text-admin-ink">
        <pre data-testid={testId} className="mt-2xs max-h-[20rem] overflow-auto whitespace-pre-wrap break-words font-admin-ui text-admin-sm text-admin-ink">
          {sample.text}
        </pre>
      </TextDisclosure>
    </div>
  );
}

function SampleMessage({ sample, timeZone }) {
  const name = `Attendee reminder, ${dayCount(sample.offsetDays)} before`;
  return (
    <section aria-label={name} className="flex flex-col gap-xs border-admin-rule-hairline border-t-admin-hairline pt-sm">
      <div className="flex items-center gap-2xs"><h4 className="text-admin-base font-bold text-admin-ink">{name}</h4></div>
      <p className="text-admin-sm text-admin-ink">
        Sends from {eventTime(sample.opensAt, timeZone)}.
        {sample.state === 'closed' ? ' This reminder date has passed, so it will not send.' : ''}
        {sample.state === 'empty' ? ' Quiet hours cover this whole reminder, so it will not send.' : ''}
      </p>
      <SampleBody sample={sample} name={name} testId={`attendee-preview-text-${sample.offsetDays}`} />
      {sample.spanish ? (
        <TextDisclosure title="Spanish version" className="text-admin-sm" titleClassName="admin-target cursor-pointer font-semibold text-admin-ink">
          <SampleBody sample={sample.spanish} name={`${name}, Spanish`} testId={`attendee-preview-es-${sample.offsetDays}`} />
        </TextDisclosure>
      ) : null}
    </section>
  );
}

function NextRun({ data, headingId }) {
  const { nextRun, timeZone, state } = data;
  const lastSend = lastSendWords(data, 'email');
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-xs">
      <div className="flex items-center gap-2xs"><h3 id={headingId} className="text-admin-base font-bold text-admin-ink">Next run</h3></div>
      {state !== 'on' ? (
        <p className="text-admin-sm text-admin-ink">Nothing sends while the schedule is {state === 'paused' ? 'paused' : 'off'}. This is what it would do when on.</p>
      ) : null}
      <p className="text-admin-sm text-admin-ink" data-testid="attendee-next-run">{nextRunWords(nextRun, timeZone)}</p>
      {nextRun?.reach ? <p className="text-admin-sm text-admin-ink">{reachWords(nextRun.reach)}</p> : null}
      {lastSend ? <p className="text-admin-sm text-admin-ink" data-testid="attendee-last-send">{lastSend}</p> : null}
      <p className="text-admin-sm text-admin-ink" data-testid="attendee-last-run">{attendeeLastRunWords(data.lastRun, timeZone)}</p>
    </section>
  );
}

function Facts({ facts }) {
  if (!facts.ok) return <Notice tone="caution" message="The reminder could not be prepared. Check the event date and venue in Event settings." />;
  return (
    <section aria-label="What every attendee reminder states" className="flex flex-col gap-2xs">
      <p className="text-admin-sm text-admin-ink-secondary">
        Each reminder includes the event details and ticket link shown below.
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-sm gap-y-3xs text-admin-sm">
        <dt className="font-semibold text-admin-ink">Starts</dt>
        <dd className="text-admin-ink">{facts.when}</dd>
        <dt className="font-semibold text-admin-ink">Where</dt>
        <dd className="text-admin-ink">{facts.where || 'No venue set.'}</dd>
        <dt className="font-semibold text-admin-ink">Ticket link</dt>
        <dd className="wrap-anywhere font-admin-data text-admin-ink-data">{facts.ticketUrl}</dd>
      </dl>
    </section>
  );
}

/**
 * @param {{ call: Function, hold?: boolean }} props `hold` keeps the panel
 *   undrawn while its request runs (see AdminReminderSchedules).
 */
export default function AttendeeReminderSchedule({ call, hold = false }) {
  const offsetsId = useId();
  const nextRunId = useId();
  const resultId = useId();
  const previewId = useId();
  const resultRef = useRef(null);
  const busyRef = useRef(false);
  const formRevision = useRef(0);
  const previewRevision = useRef(null);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(null);
  const [offsetsProblem, setOffsetsProblem] = useState(null);
  const [wordingProblems, setWordingProblems] = useState({ subject: null, message: null });
  const [sendTimeProblem, setSendTimeProblem] = useState(null);
  // A save or preview the form's own checks refuse lists the marked fields
  // at the top of the form (#2616); `action` names what was refused.
  const formRef = useRef(null);
  const [refusal, setRefusal] = useState({ attempt: 0, action: 'saving' });
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(null); // 'save' | 'preview' | 'approve' | 'disable'
  const [result, setResult] = useState(null); // { tone, message, seq }
  const edit = useEditConflict();
  const adoptOpened = edit.adopt;

  const show = useCallback((tone, message) => {
    setResult((current) => ({ tone, message, seq: (current?.seq ?? 0) + 1 }));
  }, []);

  const apply = useCallback((next) => {
    adoptOpened(next.settings);
    setData(next);
    setForm(formFrom(next));
    setOffsetsProblem(null);
    setWordingProblems({ subject: null, message: null });
    setSendTimeProblem(null);
    setPreview(null);
    formRevision.current += 1;
    previewRevision.current = null;
  }, [adoptOpened]);

  // False when the read failed, so a saved change can say the schedule on
  // screen is out of date.
  const load = useCallback(async () => {
    setLoading(true);
    const revision = formRevision.current;
    try {
      const next = await call('reminderSchedules', { action: 'get', schedule: 'attendees' });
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

  // Every result moves focus to its heading, so a keyboard or screen reader
  // user hears what happened.
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);

  if (hold) return null;

  const body = (() => {
    if (loadError && !data) return <div className="flex flex-col gap-xs"><Notice tone="error" message={loadError} /><button type="button" className={secondaryButtonClass} onClick={load} disabled={loading} aria-busy={loading || undefined}>{loading ? 'Trying again…' : 'Try again'}</button></div>;
    if (!data || !form) return <AdminLoadingState label="Loading the attendee schedule…" />;
    return null;
  })();
  if (body) {
    return (
      <Panel title="Attendees" description="Remind attendees before the event, with the date, venue and their ticket link.">
        {body}
      </Panel>
    );
  }

  const { timeZone } = data;
  const dirty = !sameForm(form, data);

  function update(patch) {
    if (busyRef.current && busy !== 'preview') return;
    formRevision.current += 1;
    setForm({ ...form, ...patch });
    if ('sendTime' in patch) setSendTimeProblem(null);
    setPreview(null);
    setResult(null);
  }

  async function run(kind, request, onDone) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(kind);
    const revision = formRevision.current;
    try {
      const next = await call('reminderSchedules', { schedule: 'attendees', ...request });
      if (kind === 'preview' && revision !== formRevision.current) return;
      if (next?.refreshError) {
        // The change is stored; only the read after it failed.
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
        edit.readLatest(() => call('reminderSchedules', { action: 'get', schedule: 'attendees' }));
        return;
      }
      const problems = scheduleProblems(err, ['offsetsDays', 'sendTime', 'subject', 'message']);
      if (problems) {
        setOffsetsProblem(problems.offsetsDays ?? null);
        setSendTimeProblem(problems.sendTime ?? null);
        setWordingProblems({ subject: problems.subject ?? null, message: problems.message ?? null });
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

  /** The settings as a save sends them, or null after the form shows what to fix. */
  function checkedSettings(next) {
    const offsets = readOffsetInputs(form.offsets, data.limits);
    const problems = draftProblems({ subject: form.subject.replaceAll('[Days until event]', '{{days_until}}'), message: form.message.replaceAll('[Days until event]', '{{days_until}}') }, data.limits);
    setOffsetsProblem(offsets.problem);
    const readable = Object.fromEntries(Object.entries(problems).map(([key, problem]) => [key, problem?.includes('{{') ? `Use [Days until event] for the time left, then ${next} again.` : problem]));
    setWordingProblems(readable);
    if (offsets.problem || readable.subject || readable.message) {
      setResult(null);
      setRefusal((current) => ({ attempt: current.attempt + 1, action: next === 'preview' ? 'previewing' : 'saving' }));
      return null;
    }
    setRefusal((current) => (current.attempt ? { ...current, attempt: 0 } : current));
    return {
      offsetsDays: offsets.days,
      sendTime: form.sendTime,
      draft: { subject: form.subject.trim().replaceAll('[Days until event]', '{{days_until}}'), message: form.message.trim().replaceAll('[Days until event]', '{{days_until}}') },
    };
  }

  function save(event) {
    event?.preventDefault();
    const settings = checkedSettings('save');
    if (!settings) return;
    run('save', {
      action: 'save',
      ...settings,
      expected: edit.expected(SETTING_KEYS),
    }, (next) => {
      apply(next);
      const paused = next.state === 'paused' && data.state === 'on';
      show(paused ? 'caution' : 'ok', paused
        ? 'Attendee settings saved. The schedule is paused until you preview and approve it again.'
        : 'Attendee settings saved.');
    });
  }

  // Unsaved settings preview as they are in the form; the server writes
  // nothing, and a preview of unsaved settings cannot be approved (issue #2012).
  function runPreview() {
    if (busyRef.current) return;
    let unsaved;
    if (dirty) {
      unsaved = checkedSettings('preview');
      if (!unsaved) return;
    }
    const revision = formRevision.current;
    run('preview', { action: 'preview', ...(unsaved ? { unsaved } : {}) }, (next) => {
      if (revision !== formRevision.current) return;
      previewRevision.current = revision;
      setPreview(next);
      show('ok', `${next.saved === false ? 'Preview ready for settings that are not saved yet' : 'Preview ready'}: ${next.samples.length} ${next.samples.length === 1 ? 'reminder' : 'reminders'}.`);
    });
  }

  function approve() {
    if (!preview || dirty || previewRevision.current !== formRevision.current) {
      setPreview(null);
      show('caution', 'The settings changed. Save them, then preview again before approving.');
      return;
    }
    run('approve', {
      action: 'approve',
      wordingVersion: preview.wordingVersion,
      settingsVersion: preview.settingsVersion,
      factsVersion: preview.factsVersion,
    }, (next) => {
      apply(next);
      show('ok', 'Approved. Scheduled attendee reminders are on.');
    });
  }

  function turnOff() {
    run('disable', { action: 'disable' }, (next) => {
      setData(next);
      show('ok', 'Scheduled attendee reminders are off.');
    });
  }

  const zone = timeZone ? describeTimeZone(timeZone) : 'the event’s time zone';

  return (
    <EditHold holdKey="reminder_schedules/attendees">
    <Panel
      title="Attendees"
      description="Remind attendees before the event, with the date, venue and their ticket link."
      actions={<StatusBadge tone={STATE_TONES[data.state]}>{STATE_LABELS[data.state]}</StatusBadge>}
    >
      <div className="flex flex-col gap-md">
        <Switch hint="Send attendee reminders automatically on the days chosen below." label="Scheduled attendee reminders" checked={data.state !== 'off'} disabled={Boolean(busy)} onChange={(enabled) => { if (!enabled) turnOff(); else if (preview && !dirty && preview.canSend) approve(); else runPreview(); }} />
        <p className="text-admin-base font-semibold text-admin-ink" data-testid="attendee-schedule-state">
          {attendeeStateWords(data.state)}
          {data.state !== 'off' && data.approval?.at ? ` Approved ${eventTime(data.approval.at, timeZone)}.` : ''}
        </p>
        {data.paused ? <Notice tone="caution" message="Reminders are paused because the message or event details changed. Preview and approve them to resume." /> : null}
        {data.state === 'on' && !data.wording.matchesApproval ? (
          <Notice tone="caution" message="The attendee reminder wording is not the wording you approved. The next run sends nothing and pauses the schedule. Preview, then approve again." />
        ) : null}
        {data.state === 'on' && !data.facts.matchesApproval ? (
          <Notice tone="caution" message="The event start, the venue or the ticket link is not what you approved. The next run sends nothing and pauses the schedule. Preview, then approve again." />
        ) : null}
        {!data.channel.canSend ? (
          <Notice tone="caution" message={data.channel.blocker} />
        ) : null}
        {data.eventEnded ? <Notice tone="info" message="The event has ended. Scheduled reminders do not send." /> : null}

        <Facts facts={data.facts} />

        {loadError ? <div className="flex flex-col gap-xs"><Notice tone="error" message={loadError} /><button type="button" className={secondaryButtonClass} onClick={load} disabled={loading}>{loading ? 'Trying again…' : 'Try again'}</button></div> : null}
        <form ref={formRef} className="flex flex-col gap-md" onSubmit={save} noValidate>
          <FormErrorSummary formRef={formRef} attempt={refusal.attempt} active={refusal.attempt > 0} action={refusal.action} />
          <fieldset  disabled={Boolean(busy && busy !== 'preview')} className="flex min-w-0 flex-col gap-md">
          <legend className="sr-only">Attendee reminder settings </legend>
          <fieldset aria-label={["Days before the event "].join('').trim()} aria-describedby={offsetsProblem ? `${offsetsId}-hint ${offsetsId}-error` : `${offsetsId}-hint`} className="flex flex-col gap-xs">
            <legend className="text-admin-base font-semibold text-admin-ink">Days before the event</legend>
            <p id={`${offsetsId}-hint`} className="text-admin-sm text-admin-ink-secondary">
              Choose how many days before the event to send each reminder.
            </p>
            {form.offsets.map((value, index) => (
              <div key={index} className="flex flex-wrap items-end gap-xs">
                <TextField
                  label={`Attendee reminder ${index + 1}, days before`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={data.limits.maxOffsetDays}
                  value={value}
                  onChange={(next) => update({ offsets: form.offsets.map((old, i) => (i === index ? next : old)) })}
                />
                {form.offsets.length > 1 ? (
                  <RemoveItemButton name={`Remove attendee reminder ${index + 1}`} onClick={() => update({ offsets: form.offsets.filter((_, i) => i !== index) })} />
                ) : null}
              </div>
            ))}
            {form.offsets.length < data.limits.maxOffsets ? (
              <div>
                <button type="button" className={secondaryButtonClass} onClick={() => update({ offsets: [...form.offsets, ''] })}>
                  Add an attendee reminder
                </button>
              </div>
            ) : null}
            <FieldError id={`${offsetsId}-error`} message={offsetsProblem} />
          </fieldset>

          <TextField width="sm"
            label="Attendee send time"
            type="time"
            value={form.sendTime}
            onChange={(value) => update({ sendTime: value })}
            error={sendTimeProblem}
            hint={`On the event clock, ${zone}. Nothing sends from 8:00 PM to 8:00 AM; a reminder due then waits for 8:00 AM.`}
          />

          <TextField hint="[Days until event] adds the time left, such as “7 days” or “1 day”."
            label="Attendee reminder subject"
            value={form.subject}
            onChange={(value) => update({ subject: value })}
            maxLength={data.limits.maxSubjectLength}
            error={wordingProblems.subject}
            
          />
          <TextAreaField hint="Use [Days until event] to add the time left."
            label="Attendee reminder message"
            rows={5}
            value={form.message}
            onChange={(value) => update({ message: value })}
            maxLength={data.limits.maxMessageLength}
            error={wordingProblems.message}
            
          />

          <EditConflictNotice
            conflict={edit.conflict}
            read={{ ...edit.read, latest: settingsOf(edit.read.latest) }}
            labels={SETTING_LABELS}
            format={(field, value) => (field === 'offsetsDays' ? (value ?? []).map(dayCount).join(', ') : value || 'Empty')}
            timeZone={timeZone}
            busy={Boolean(busy)}
            onSaveMine={() => { edit.overrule(edit.read.latest.settings); save(); }}
            onDiscardMine={() => apply(edit.read.latest)}
          />
          <div className="flex flex-wrap items-center gap-xs">
            <button type="submit" className={primaryButtonClass} aria-disabled={Boolean(busy) || undefined} aria-busy={busy === 'save' || undefined}>
              <BusyLabel busy={busy === 'save'} pending="Saving the reminder schedule…">Save</BusyLabel>
            </button>
            <button type="button" className={secondaryButtonClass} onClick={runPreview} disabled={Boolean(busy)} aria-busy={busy === 'preview'}>
              <BusyLabel busy={busy === 'preview'} pending="Preparing the preview…">Preview attendee reminders</BusyLabel>
            </button>
          </div>
          </fieldset>
        </form>

        {result ? (
          <section aria-labelledby={resultId} className="flex flex-col gap-2xs">
            <div className="flex items-center gap-2xs"><h3 id={resultId} ref={resultRef} tabIndex={-1} className="text-admin-base font-bold text-admin-ink">
              Result</h3></div>
            <Notice tone={result.tone} message={result.message} />
          </section>
        ) : null}

        {preview ? (
          <section aria-labelledby={previewId} className="flex flex-col gap-sm">
            <div className="flex items-center gap-2xs"><h3 id={previewId} className="text-admin-base font-bold text-admin-ink">Attendee reminder preview</h3></div>
            <p className="text-admin-sm text-admin-ink">
              {preview.recipientCount === null
                ? ''
                : `It would reach ${attendeeWord(preview.recipientCount)} now.`}
              {preview.suppressedCount
                ? ` ${addressWord(preview.suppressedCount)} unsubscribed and ${preview.suppressedCount === 1 ? 'is' : 'are'} left out.`
                : ''}
              {preview.from ? ` From ${preview.from}.` : ''}
            </p>
            <p className="text-admin-sm text-admin-ink-secondary">{preview.unsubscribeNote}</p>
            {preview.saved === false ? <Notice tone="caution" message={UNSAVED_PREVIEW} /> : null}
            {preview.samples.map((sample) => (
              <SampleMessage key={sample.windowKey} sample={sample} timeZone={timeZone} />
            ))}
            {!preview.canSend ? (
              <Notice tone="caution" message={preview.blocker} />
            ) : preview.saved === false ? null : (
              <div>
                <button type="button" className={primaryButtonClass} onClick={approve} disabled={Boolean(busy)} aria-busy={busy === 'approve'}>
                  <BusyLabel busy={busy === 'approve'} pending="Approving the reminders…">Approve and turn on attendee reminders</BusyLabel>
                </button>
              </div>
            )}
          </section>
        ) : null}

        <NextRun data={data} headingId={nextRunId} />
      </div>
    </Panel>
    </EditHold>
  );
}
