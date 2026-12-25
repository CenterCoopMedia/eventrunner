// The scheduled reminders page (functions/src/reminders/schedules.cjs).
// Mocks adminApi directly, as AdminSpeakerReminders.test.jsx does: the
// endpoint is the only data source, and every message is rendered on the
// server. The page loads two panels, so each answer is routed by the
// request's `schedule`.
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const callMock = vi.fn();
vi.mock('../adminApi.js', () => ({ useAdminApi: () => callMock }));

import AdminReminderSchedules from './AdminReminderSchedules.jsx';
import {
  attendeeLastRunWords,
  attendeeStateWords,
  lastRunWords,
  lastSendWords,
  reachWords,
  nextRunWords,
  readOffsetInputs,
  stateWords,
} from '../reminderSchedules.js';

const ZONE = 'America/New_York';

function state(overrides = {}) {
  return {
    schedule: 'speakers',
    state: 'off',
    settings: { offsetsDays: [14, 7, 2], sendTime: '10:00', dueAt: '2026-11-20T22:00:00.000Z', topics: ['account', 'bio', 'headshot', 'description', 'materials'] },
    approval: { wordingVersion: null, at: null, by: null },
    paused: null,
    wording: { version: 'shipped:abc', matchesApproval: false },
    timeZone: ZONE,
    eventEnded: false,
    defaults: { offsetsDays: [14, 7, 2], sendTime: '10:00' },
    limits: { maxOffsets: 6, maxOffsetDays: 365 },
    quietHours: { start: '20:00', end: '08:00' },
    readinessItems: ['account', 'bio', 'headshot', 'description', 'materials'],
    nextRun: {
      status: 'upcoming',
      at: '2026-11-06T15:00:00.000Z',
      offsetDays: 14,
      windowKey: '2026-11-20-14d',
      windows: [],
      reach: { count: 1, names: ['Ada Lee'], waiting: [{ name: 'Ben Ode', until: '2026-11-06T16:00:00.000Z' }], waitingCount: 1 },
    },
    lastRun: null,
    ...overrides,
  };
}

function sample(offsetDays) {
  return {
    offsetDays,
    windowKey: `2026-11-20-${offsetDays}d`,
    fireAt: '2026-11-06T15:00:00.000Z',
    opensAt: '2026-11-06T15:00:00.000Z',
    closesAt: '2026-11-13T15:00:00.000Z',
    state: 'upcoming',
    daysLeft: offsetDays,
    speakerName: 'Ada Lee',
    sample: false,
    to: 'ada@example.test',
    items: ['bio'],
    subject: 'Items we still need for Example Event',
    html: '<p>Hi Ada.</p>',
    text: `Hi Ada. Please send them by Friday. ${offsetDays}`,
  };
}

const PREVIEW = {
  schedule: 'speakers',
  wordingVersion: 'shipped:abc',
  settingsVersion: 'settings-1',
  usedFallback: false,
  audienceCount: 1,
  samples: [sample(14), sample(7), sample(2)],
};

// A preview of unsaved settings: no versions, so nothing to approve (issue #2012).
const { wordingVersion: _w, settingsVersion: _s, ...UNSAVED_PREVIEW_ANSWER } = { ...PREVIEW, saved: false };
const UNSAVED_WORDS = 'These settings are not saved yet. The preview shows them as they are in the form. Save them, then preview again to turn reminders on.';

function renderPage() {
  return render(<MemoryRouter><AdminReminderSchedules /></MemoryRouter>);
}

function speakerPanel() {
  return screen.getByRole('heading', { level: 2, name: 'Speakers' }).closest('section');
}

function refusal(message, { code, status }) {
  return Object.assign(new Error(message), { code, status });
}

const DEFAULT_DRAFT = {
  subject: 'Your event is {{days_until}} away',
  message: 'The event is {{days_until}} away. The details are below. We look forward to seeing you.',
};

function attendeeState(overrides = {}) {
  return {
    schedule: 'attendees',
    state: 'off',
    settings: { offsetsDays: [7, 1], sendTime: '10:00', draft: { ...DEFAULT_DRAFT } },
    approval: { wordingVersion: null, factsVersion: null, at: null, by: null },
    paused: null,
    wording: { version: 'shipped:def', shipped: true, matchesApproval: false },
    facts: {
      ok: true,
      version: 'facts-1',
      when: 'Tuesday, December 1, 2026 at 9:00 AM EST',
      where: 'Example Hall, Example City',
      ticketUrl: 'https://site.example.test/dashboard',
      ticketLabel: 'Open your dashboard',
      matchesApproval: false,
    },
    channel: { canSend: true, blocker: null, mode: 'app' },
    timeZone: ZONE,
    eventEnded: false,
    defaults: { offsetsDays: [7, 1], sendTime: '10:00', draft: { ...DEFAULT_DRAFT } },
    limits: { maxOffsets: 6, maxOffsetDays: 365, maxSubjectLength: 120, maxMessageLength: 5000 },
    placeholder: '{{days_until}}',
    quietHours: { start: '20:00', end: '08:00' },
    nextRun: {
      status: 'upcoming',
      at: '2026-11-24T15:00:00.000Z',
      offsetDays: 7,
      windowKey: '2026-12-01-7d',
      windows: [],
      reach: { count: 2, suppressed: 1, unusable: 0 },
    },
    lastRun: null,
    ...overrides,
  };
}

function attendeeSample(offsetDays) {
  const days = offsetDays === 1 ? '1 day' : `${offsetDays} days`;
  return {
    offsetDays,
    windowKey: `2026-12-01-${offsetDays}d`,
    fireAt: '2026-11-24T15:00:00.000Z',
    opensAt: '2026-11-24T15:00:00.000Z',
    closesAt: '2026-11-30T15:00:00.000Z',
    state: 'upcoming',
    daysUntil: offsetDays,
    subject: `Your event is ${days} away`,
    html: `<p>The event is ${days} away.</p>`,
    text: `The event is ${days} away.\n\nWhen: Tuesday, December 1, 2026 at 9:00 AM EST\n\nOpen your dashboard: https://site.example.test/dashboard`,
  };
}

const ATTENDEE_PREVIEW = {
  schedule: 'attendees',
  wordingVersion: 'shipped:def',
  settingsVersion: 'att-settings-1',
  factsVersion: 'facts-1',
  recipientCount: 2,
  suppressedCount: 1,
  unusableCount: 0,
  from: 'Example Event <events@example.test>',
  replyTo: null,
  stream: 'announcements',
  unsubscribeNote: 'Each recipient gets their own unsubscribe link at the end of the message. The link in this preview and in a test send changes nothing.',
  canSend: true,
  blocker: null,
  samples: [attendeeSample(7), attendeeSample(1)],
};

/**
 * Answer each request from the queue of its schedule, in order. An Error
 * in a queue is thrown. The attendee panel's first load gets the default
 * attendee state unless a test gives its own queue.
 */
function route({ speakers = [state()], attendees = [attendeeState()] } = {}) {
  const queues = { speakers: [...speakers], attendees: [...attendees] };
  callMock.mockImplementation(async (_name, body) => {
    const queue = queues[body.schedule];
    if (!queue || queue.length === 0) throw new Error(`unexpected ${body.schedule} request: ${body.action}`);
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next;
  });
}

function callsFor(schedule) {
  return callMock.mock.calls.filter(([, body]) => body.schedule === schedule);
}

function attendeePanel() {
  return screen.getByRole('heading', { level: 2, name: 'Attendees' }).closest('section');
}

beforeEach(() => {
  callMock.mockReset();
});

describe('AdminReminderSchedules', () => {
  it('does not restore a speaker preview after the settings change while it loads', async () => {
    let finish;
    route({ speakers: [state(), new Promise((resolve) => { finish = resolve; })] });
    renderPage();
    await screen.findByTestId('schedule-state');
    fireEvent.click(screen.getByRole('button', { name: 'Preview', exact: true }));
    fireEvent.change(screen.getByLabelText('Send time'), { target: { value: '11:00' } });
    await act(async () => finish(PREVIEW));
    expect(screen.queryByRole('button', { name: 'Approve and turn on', exact: true })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Send time')).toHaveValue('11:00');
  });

  it('keeps speaker settings fixed while saving and exposes a truthful pending action', async () => {
    let finish;
    route({ speakers: [state(), new Promise((resolve) => { finish = resolve; })] });
    renderPage();
    await screen.findByTestId('schedule-state');
    fireEvent.click(screen.getAllByRole('button', { name: 'Save', exact: true })[0]);
    expect(screen.getByLabelText('Send time')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Preview', exact: true })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Saving the schedule…' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => finish(state()));
    expect(screen.getByLabelText('Send time')).not.toBeDisabled();
  });

  it('recovers a failed initial schedule load without leaving the page', async () => {
    route({ speakers: [new Error('The schedule could not be loaded.'), state()] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('schedule-state')).toHaveTextContent('Scheduled speaker reminders are off.');
    expect(callsFor('speakers')).toHaveLength(2);
  });
  it('keeps an edit when the second development load answers after it', async () => {
    let finish;
    route({ speakers: [state(), new Promise((resolve) => { finish = resolve; })], attendees: [attendeeState(), attendeeState()] });
    render(<StrictMode><MemoryRouter><AdminReminderSchedules /></MemoryRouter></StrictMode>);
    await screen.findByTestId('schedule-state');
    fireEvent.change(screen.getByLabelText('Send time'), { target: { value: '11:00' } });
    await act(async () => finish(state()));
    expect(callsFor('speakers')).toHaveLength(2);
    expect(screen.getByLabelText('Send time')).toHaveValue('11:00');
  });

  it('draws the Attendees panel once the Speakers panel has its data or its error, and keeps it through a retry', async () => {
    let fail;
    route({ speakers: [new Promise((_resolve, reject) => { fail = reject; }), state()] });
    renderPage();
    await waitFor(() => expect(callsFor('attendees')).toHaveLength(1));
    expect(screen.queryByRole('heading', { level: 2, name: 'Attendees' })).not.toBeInTheDocument();
    await act(async () => fail(new Error('The schedule could not be loaded.')));
    expect(await screen.findByRole('heading', { level: 2, name: 'Attendees' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Attendees' })).toBeInTheDocument();
    expect(await screen.findByTestId('schedule-state')).toBeInTheDocument();
  });

  it('draws the Attendees panel at the one-minute stage when the Speakers request stalls', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      route({ speakers: [new Promise(() => {})] });
      renderPage();
      await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
      expect(screen.queryByRole('heading', { level: 2, name: 'Attendees' })).not.toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(screen.getByRole('heading', { level: 2, name: 'Attendees' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('states the schedule in words and shows the next run with the zone, the reach and who waits', async () => {
    route({ speakers: [state()] });
    renderPage();
    expect(await screen.findByTestId('schedule-state')).toHaveTextContent('Scheduled speaker reminders are off.');
    expect(callMock).toHaveBeenCalledWith('reminderSchedules', { action: 'get', schedule: 'speakers' });
    const next = screen.getByTestId('next-run');
    expect(next).toHaveTextContent('Next: the 14-day reminder, Friday, November 6, 2026 at 10:00 AM Eastern Standard Time');
    expect(next).not.toHaveTextContent('America/New_York');
    expect(screen.getByText('It would reach 1 speaker: Ada Lee.')).toBeInTheDocument();
    expect(screen.getByText(/1 speaker waits on the 24-hour limit/)).toBeInTheDocument();
    expect(screen.getByText(/Ben Ode, from/)).toBeInTheDocument();
    expect(screen.getByTestId('last-run')).toHaveTextContent('The schedule has not run yet.');
    expect(screen.getByRole('link', { name: 'Speaker reminders' })).toHaveAttribute('href', '/admin/speakers/reminders/send');
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
  });

  it('on a site that offers Spanish, shows each reminder in both languages for approval', async () => {
    const both = (days) => ({
      ...sample(days),
      language: 'en',
      alternate: { language: 'es', subject: 'Lo que aún necesitamos para Example Event', html: '<p>Hola, Ada:</p>', text: `Hola, Ada: Envíalos a más tardar el viernes. ${days}` },
    });
    route({ speakers: [state(), { ...PREVIEW, samples: [both(14), both(7), both(2)] }] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    expect(await screen.findByTestId('schedule-preview-text-14-es')).toHaveTextContent('Envíalos a más tardar el viernes. 14');
    expect(screen.getByTestId('schedule-preview-text-14-es')).toHaveAttribute('lang', 'es');
    expect(screen.getByTestId('schedule-preview-text-14')).toHaveTextContent('Please send them by Friday. 14');
    expect(screen.getAllByText('Speakers who use the site in Spanish get this version. You approve both.')).toHaveLength(3);
    expect(screen.getAllByText('Lo que aún necesitamos para Example Event')[0]).toHaveAttribute('lang', 'es');
  });

  it('previews one sample per offset, approves with the versions the preview returned, and announces the result', async () => {
    route({ speakers: [state(), PREVIEW, state({ state: 'on', approval: { wordingVersion: 'shipped:abc', at: '2026-11-01T15:00:00.000Z', by: 'staff@example.test' } })] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('heading', { name: 'Preview' })).toBeInTheDocument();
    for (const days of [14, 7, 2]) {
      expect(screen.getByRole('heading', { name: `${days}-day reminder` })).toBeInTheDocument();
      expect(screen.getByTestId(`schedule-preview-text-${days}`)).toHaveTextContent(`Please send them by Friday. ${days}`);
    }
    const resultHeading = screen.getByRole('heading', { name: 'Result' });
    await waitFor(() => expect(resultHeading).toHaveFocus());
    expect(within(resultHeading.closest('section')).getByRole('status')).toHaveTextContent('Preview ready: 3 reminders. 1 speaker owes a chosen item now.');

    fireEvent.click(screen.getByRole('button', { name: 'Approve and turn on' }));
    await waitFor(() => expect(screen.getByTestId('schedule-state')).toHaveTextContent('Scheduled speaker reminders are on.'));
    expect(callMock).toHaveBeenLastCalledWith('reminderSchedules', {
      schedule: 'speakers', action: 'approve', wordingVersion: 'shipped:abc', settingsVersion: 'settings-1',
    });
    expect(screen.getByText('Approved. Scheduled speaker reminders are on.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('heading', { name: 'Result' })).toHaveFocus();
    expect(screen.getByRole('switch', { name: 'Scheduled speaker reminders' })).toBeInTheDocument();
  });

  it('warns when the schedule is on but the wording is no longer the approved wording', async () => {
    route({ speakers: [state({ state: 'on', wording: { version: 'v2', matchesApproval: false } })] });
    renderPage();
    expect(await screen.findByText(/The reminder wording is not the wording you approved\./)).toHaveAttribute('role', 'status');
  });

  it('shows the paused banner in text, and turns the schedule off', async () => {
    route({ speakers: [state({
        state: 'paused',
        paused: { reason: 'wording-changed', message: 'The reminder wording changed after it was approved. Preview the wording, then approve it again.', at: '2026-11-02T15:00:00.000Z' },
      }), state()] });
    renderPage();
    expect(await screen.findByTestId('schedule-state')).toHaveTextContent('Scheduled speaker reminders are paused.');
    expect(screen.getByText('Reminders are paused because the message or settings changed. Preview and approve them to resume.')).toHaveAttribute('role', 'status');
    expect(screen.getByText(/Nothing sends while the schedule is paused/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Scheduled speaker reminders' }));
    await waitFor(() => expect(screen.getByTestId('schedule-state')).toHaveTextContent('Scheduled speaker reminders are off.'));
    expect(callMock).toHaveBeenLastCalledWith('reminderSchedules', { schedule: 'speakers', action: 'disable' });
  });

  it('previews unsaved settings as they are in the form, without saving them or offering approval, then saves', async () => {
    route({ speakers: [state(), UNSAVED_PREVIEW_ANSWER, state({ settings: { offsetsDays: [14, 7, 3], sendTime: '09:30', dueAt: '2026-11-20T22:00:00.000Z', topics: ['account', 'headshot', 'description', 'materials'] } })] });
    renderPage();
    const third = await screen.findByLabelText('Reminder 3, days before');
    fireEvent.change(third, { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Send time'), { target: { value: '09:30' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Biography' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(UNSAVED_WORDS)).toBeInTheDocument();
    expect(callMock).toHaveBeenLastCalledWith('reminderSchedules', {
      schedule: 'speakers', action: 'preview',
      unsaved: { offsetsDays: [14, 7, 3], sendTime: '09:30', dueAt: '2026-11-20T22:00:00.000Z', topics: ['account', 'headshot', 'description', 'materials'] },
    });
    expect(screen.getByText(/^Preview ready for settings that are not saved yet: 3 reminders\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve and turn on' })).not.toBeInTheDocument();
    expect(screen.queryByText(/could not be updated/)).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
    await waitFor(() => expect(screen.getByText('Settings saved.')).toBeInTheDocument());
    expect(callMock).toHaveBeenLastCalledWith('reminderSchedules', {
      schedule: 'speakers', action: 'save', offsetsDays: [14, 7, 3], sendTime: '09:30', dueAt: '2026-11-20T22:00:00.000Z', topics: ['account', 'headshot', 'description', 'materials'],
      expected: state().settings,
    });
  });

  it('sends the settings as opened and keeps the typing when someone else changed them', async () => {
    const theirs = state({ settings: { ...state().settings, sendTime: '11:00' } });
    route({ speakers: [state(), Object.assign(new Error('Someone else changed this.'), { status: 409, code: 'edit-conflict', conflict: { fields: ['sendTime'] } }), theirs] });
    renderPage();
    fireEvent.change(await screen.findByLabelText('Send time'), { target: { value: '09:30' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(callsFor('speakers')[1][1].expected).toEqual(state().settings);
    expect(screen.getByLabelText('Send time')).toHaveValue('09:30');
    await waitFor(() => expect(callsFor('speakers')).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Send time')).toHaveValue('11:00');
  });

  it('refuses offsets it cannot save, before any request', async () => {
    route({ speakers: [state()] });
    renderPage();
    fireEvent.change(await screen.findByLabelText('Reminder 1, days before'), { target: { value: '7' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
    expect(await screen.findAllByText('Each number of days may appear once.')).not.toHaveLength(0);
    expect(callsFor('speakers')).toHaveLength(1);
  });

  it('says a committed change is saved when the server could not read it back, and reloads', async () => {
    route({ speakers: [state(), PREVIEW, { schedule: 'speakers', state: 'on', refreshError: 'The change is saved, but the schedule could not be read again. Reload the page.' }, state({ state: 'on' })] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and turn on' }));
    expect(await screen.findByText('The change is saved.')).toHaveAttribute('role', 'status');
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('schedule-state')).toHaveTextContent('Scheduled speaker reminders are on.'));
    expect(callMock).toHaveBeenLastCalledWith('reminderSchedules', { action: 'get', schedule: 'speakers' });
  });

  it('says the speaker schedule on screen may be out of date when the reload after a saved change fails', async () => {
    route({ speakers: [state(), PREVIEW, { schedule: 'speakers', state: 'on', refreshError: 'Readback failed.' }, new Error('read failed')] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and turn on' }));
    expect(await screen.findByText('The change is saved, but the schedule could not be loaded. Refresh the page.')).toBeInTheDocument();
    expect(screen.queryByText('The change is saved.')).not.toBeInTheDocument();
    expect(callsFor('speakers').map(([, { action }]) => action)).toEqual(['get', 'preview', 'approve', 'get']);
  });

  it('clears validation from replaced speaker reminder settings after a reload', async () => {
    route({ speakers: [state({ state: 'on' }), { refreshError: 'Readback failed.' }, state()] });
    renderPage();
    fireEvent.change(await screen.findByLabelText('Reminder 1, days before'), { target: { value: '7' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
    await screen.findAllByText('Each number of days may appear once.');

    fireEvent.click(screen.getByRole('switch', { name: 'Scheduled speaker reminders' }));
    await waitFor(() => expect(screen.getByTestId('schedule-state')).toHaveTextContent('Scheduled speaker reminders are off.'));
    expect(screen.getByLabelText('Reminder 1, days before')).toHaveValue(14);
    expect(screen.queryAllByText('Each number of days may appear once.')).toHaveLength(0);
    expect(callsFor('speakers').map(([, { action }]) => action)).toEqual(['get', 'disable', 'get']);
  });

  it('names a missing due date at the field before any request, focuses it, and previews once a date is set (issue 2012)', async () => {
    const blank = state({ settings: { ...state().settings, dueAt: null } });
    route({ speakers: [blank, UNSAVED_PREVIEW_ANSWER] });
    renderPage();
    await screen.findByTestId('schedule-state');
    const panel = within(speakerPanel());
    fireEvent.click(panel.getByRole('button', { name: 'Preview' }));
    const date = panel.getByLabelText('Due date Date');
    expect(date).toHaveFocus();
    expect(date).toHaveAttribute('aria-invalid', 'true');
    expect(date).toHaveAccessibleDescription(expect.stringContaining('Set a due date to preview the reminders.'));
    expect(callsFor('speakers')).toHaveLength(1);
    expect(panel.queryByRole('heading', { name: 'Result' })).not.toBeInTheDocument();
    expect(panel.getByRole('switch', { name: 'Scheduled speaker reminders' })).not.toBeChecked();

    fireEvent.change(date, { target: { value: '2026-11-20' } });
    fireEvent.change(panel.getByLabelText('Due date Time'), { target: { value: '17:00' } });
    expect(date).not.toHaveAttribute('aria-invalid');
    fireEvent.click(panel.getByRole('button', { name: 'Preview' }));
    expect(await panel.findByText(UNSAVED_WORDS)).toBeInTheDocument();
    expect(callsFor('speakers').at(-1)[1].unsaved.dueAt).toBe('2026-11-20T22:00:00.000Z');
  });

  it('keeps a service error its own words, and shows a plain not-ready reason as written', async () => {
    route({ speakers: [
      state(),
      refusal('The schedule request could not be completed. Try again.', { code: 'internal', status: 500 }),
      refusal('The event has no time zone. Set it in Event settings.', { code: 'not-ready', status: 409 }),
      refusal('anchor: Must be an instant, or a date and time on the event clock.', { code: 'not-ready', status: 409 }),
    ] });
    renderPage();
    const preview = await screen.findByRole('button', { name: 'Preview' });
    fireEvent.click(preview);
    expect(await screen.findByText('The preview could not be prepared. Nothing was saved or sent. Try again.')).toHaveAttribute('role', 'alert');
    fireEvent.click(preview);
    expect(await screen.findByText('The event has no time zone. Set it in Event settings.')).toHaveAttribute('role', 'alert');
    fireEvent.click(preview);
    expect(await screen.findByText('The preview could not be prepared. Nothing was saved or sent. Try again.')).toBeInTheDocument();
    expect(screen.queryByText(/anchor:/)).not.toBeInTheDocument();
  });

  it('marks a due date with no time when a save is refused (issue 2622)', async () => {
    route({ speakers: [state()] });
    renderPage();
    const panel = within(await screen.findByRole('group', { name: 'Due date' }));
    fireEvent.change(panel.getByLabelText('Time'), { target: { value: '' } });
    fireEvent.click(within(speakerPanel()).getByRole('button', { name: 'Save' }));
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Fix 1 thing before saving.');
    fireEvent.click(within(summary).getByRole('button'));
    expect(panel.getByLabelText('Time')).toHaveFocus();
    expect(callsFor('speakers').map(([, body]) => body.action)).toEqual(['get']);
  });

  it('marks the days and links to them when no reminder is left at approval (issue 2622)', async () => {
    const words = 'No reminder is left before the due date. Choose a later due date or fewer days.';
    route({ speakers: [state(), PREVIEW, Object.assign(refusal(`offsetsDays: ${words}`, { code: 'not-ready', status: 409 }), {
      fieldErrors: [{ field: 'offsetsDays', message: `Offsets days: ${words}` }],
    })] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and turn on' }));
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Fix 1 thing before approving.');
    await waitFor(() => expect(summary).toHaveFocus());
    fireEvent.click(within(summary).getByRole('button', { name: words }));
    expect(screen.getByRole('spinbutton', { name: 'Reminder 1, days before' })).toHaveFocus();
  });

  it('marks and links the items and the send time that the server refuses (issue 2622)', async () => {
    // The words of functions/src/reminders/speakerSchedule.cjs and scheduleCore.cjs.
    const refused = (...fieldErrors) => Object.assign(refusal('refused', { code: 'bad-request', status: 400 }), { fieldErrors });
    const time = { field: 'sendTime', message: 'Send time: Choose a send time.' };
    route({
      speakers: [state(), refused({ field: 'topics', message: 'Topics: Choose at least one item.' }, time)],
      attendees: [attendeeState(), refused(time)],
    });
    renderPage();
    await screen.findAllByRole('button', { name: 'Save' });
    const speakers = within(speakerPanel());
    fireEvent.click(speakers.getByRole('button', { name: 'Save' }));
    fireEvent.click(await speakers.findByRole('button', { name: 'Choose at least one item.' }));
    const items = speakers.getByRole('group', { name: 'Items to remind about' });
    expect(items).toContainElement(document.activeElement);
    expect(items).toHaveAccessibleDescription(/Choose at least one item\./);
    expect(speakers.getByLabelText('Send time')).toHaveAttribute('aria-invalid', 'true');
    expect(speakers.getByRole('alert')).toHaveTextContent('before saving');
    fireEvent.click(speakers.getByRole('button', { name: 'Choose a send time.' }));
    expect(speakers.getByLabelText('Send time')).toHaveFocus();
    fireEvent.change(speakers.getByLabelText('Send time'), { target: { value: '09:30' } });
    expect(speakers.getByLabelText('Send time')).not.toHaveAttribute('aria-invalid');

    const attendees = within(attendeePanel());
    fireEvent.click(attendees.getByRole('button', { name: 'Save' }));
    fireEvent.click(await attendees.findByRole('button', { name: 'Choose a send time.' }));
    expect(attendees.getByLabelText('Attendee send time')).toHaveFocus();
  });

  it('states a server refusal in the result', async () => {
    route({ speakers: [state(), PREVIEW, new Error('The reminder wording changed after the preview. Preview again, then approve.')] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and turn on' }));
    expect(await screen.findByText('The message or recipients changed. Preview the email again before sending.')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('schedule-state')).toHaveTextContent('off');
  });
});

describe('AdminReminderSchedules, attendees', () => {
  it('does not offer approval for an attendee preview that finished after an edit', async () => {
    let finish;
    route({ attendees: [attendeeState(), new Promise((resolve) => { finish = resolve; })] });
    renderPage();
    await screen.findByTestId('attendee-schedule-state');
    fireEvent.click(screen.getByRole('button', { name: 'Preview attendee reminders' }));
    fireEvent.change(screen.getByLabelText('Attendee reminder message'), { target: { value: 'A newer message.' } });
    await act(async () => finish(ATTENDEE_PREVIEW));
    expect(screen.queryByRole('button', { name: 'Approve and turn on attendee reminders' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Attendee reminder message')).toHaveValue('A newer message.');
  });
  it('states the attendee schedule in words, with the facts, the next run as a count and no addresses', async () => {
    route();
    renderPage();
    expect(await screen.findByTestId('attendee-schedule-state')).toHaveTextContent('Scheduled attendee reminders are off.');
    expect(callMock).toHaveBeenCalledWith('reminderSchedules', { action: 'get', schedule: 'attendees' });
    const panel = within(attendeePanel());
    expect(panel.getByText('Tuesday, December 1, 2026 at 9:00 AM EST')).toBeInTheDocument();
    expect(panel.getByText('Example Hall, Example City')).toBeInTheDocument();
    expect(panel.getByText('https://site.example.test/dashboard')).toBeInTheDocument();
    expect(screen.getByTestId('attendee-next-run')).toHaveTextContent('Next: the 7-day reminder, Tuesday, November 24, 2026 at 10:00 AM Eastern Standard Time');
    expect(panel.getByText('It would reach 2 attendees. 1 address unsubscribed and is left out.')).toBeInTheDocument();
    expect(screen.getByTestId('attendee-last-run')).toHaveTextContent('The schedule has not run yet.');
    expect(panel.getByLabelText('Attendee reminder subject')).toHaveValue(DEFAULT_DRAFT.subject.replaceAll('{{days_until}}', '[Days until event]'));
    expect(panel.getByLabelText('Attendee reminder message')).toHaveValue(DEFAULT_DRAFT.message.replaceAll('{{days_until}}', '[Days until event]'));
    expect(panel.queryByRole('button', { name: 'Turn off attendee reminders' })).toBeNull();
  });

  it('saves the settings and the wording, previews each reminder day, and approves with the three versions', async () => {
    const saved = attendeeState({ settings: { offsetsDays: [7, 2], sendTime: '09:30', draft: { subject: 'See you in {{days_until}}', message: 'Doors open at 8.' } } });
    route({
      attendees: [
        attendeeState(),
        { ...ATTENDEE_PREVIEW, saved: false, wordingVersion: undefined, settingsVersion: undefined, factsVersion: undefined },
        saved,
        ATTENDEE_PREVIEW,
        attendeeState({ ...saved, state: 'on', approval: { wordingVersion: 'shipped:def', factsVersion: 'facts-1', at: '2026-11-01T15:00:00.000Z', by: 'staff@example.test' } }),
      ],
    });
    renderPage();
    await screen.findByTestId('attendee-schedule-state');
    const panel = within(attendeePanel());
    fireEvent.change(panel.getByLabelText('Attendee reminder 2, days before'), { target: { value: '2' } });
    fireEvent.change(panel.getByLabelText('Attendee send time'), { target: { value: '09:30' } });
    fireEvent.change(panel.getByLabelText('Attendee reminder subject'), { target: { value: 'See you in {{days_until}}' } });
    fireEvent.change(panel.getByLabelText('Attendee reminder message'), { target: { value: 'Doors open at 8.' } });
    fireEvent.click(panel.getByRole('button', { name: 'Preview attendee reminders' }));
    expect(await panel.findByText(UNSAVED_WORDS)).toBeInTheDocument();
    expect(callsFor('attendees').at(-1)[1]).toEqual({
      schedule: 'attendees', action: 'preview',
      unsaved: { offsetsDays: [7, 2], sendTime: '09:30', draft: { subject: 'See you in {{days_until}}', message: 'Doors open at 8.' } },
    });
    expect(panel.queryByRole('button', { name: 'Approve and turn on attendee reminders' })).not.toBeInTheDocument();

    fireEvent.click(panel.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(panel.getByText('Attendee settings saved.')).toBeInTheDocument());
    expect(callMock).toHaveBeenLastCalledWith('reminderSchedules', {
      schedule: 'attendees', action: 'save', offsetsDays: [7, 2], sendTime: '09:30', draft: { subject: 'See you in {{days_until}}', message: 'Doors open at 8.' },
      expected: attendeeState().settings,
    });

    fireEvent.click(panel.getByRole('button', { name: 'Preview attendee reminders' }));
    expect(await panel.findByRole('heading', { name: 'Attendee reminder preview' })).toBeInTheDocument();
    for (const days of [7, 1]) {
      expect(panel.getByRole('heading', { name: `Attendee reminder, ${days === 1 ? '1 day' : `${days} days`} before` })).toBeInTheDocument();
    }
    expect(screen.getByTestId('attendee-preview-text-7')).toHaveTextContent('The event is 7 days away.');
    expect(screen.getByTestId('attendee-preview-text-1')).toHaveTextContent('The event is 1 day away.');
    expect(panel.getByText(/It would reach 2 attendees now\. 1 address unsubscribed and is left out\./)).toBeInTheDocument();
    const resultHeading = panel.getByRole('heading', { name: 'Result' });
    await waitFor(() => expect(resultHeading).toHaveFocus());
    expect(within(resultHeading.closest('section')).getByRole('status')).toHaveTextContent('Preview ready: 2 reminders.');

    fireEvent.click(panel.getByRole('button', { name: 'Approve and turn on attendee reminders' }));
    await waitFor(() => expect(screen.getByTestId('attendee-schedule-state')).toHaveTextContent('Scheduled attendee reminders are on.'));
    expect(callMock).toHaveBeenLastCalledWith('reminderSchedules', {
      schedule: 'attendees', action: 'approve', wordingVersion: 'shipped:def', settingsVersion: 'att-settings-1', factsVersion: 'facts-1',
    });
    expect(panel.getByText('Approved. Scheduled attendee reminders are on.')).toHaveAttribute('role', 'status');
    // The speaker panel is untouched.
    expect(screen.getByTestId('schedule-state')).toHaveTextContent('Scheduled speaker reminders are off.');
  });

  it('says the attendee schedule on screen may be out of date when the reload after a saved change fails', async () => {
    route({ attendees: [attendeeState(), { refreshError: 'Readback failed.' }, new Error('read failed')] });
    renderPage();
    await screen.findByTestId('attendee-schedule-state');
    const panel = within(attendeePanel());
    fireEvent.click(panel.getByRole('button', { name: 'Save' }));
    expect(await panel.findByText('The change is saved, but the schedule could not be loaded. Refresh the page.')).toBeInTheDocument();
    expect(panel.queryByText('The change is saved.')).not.toBeInTheDocument();
    expect(callsFor('attendees').map(([, { action }]) => action)).toEqual(['get', 'save', 'get']);
  });

  it('sends the attendee settings as opened and keeps the typing when someone else changed them', async () => {
    const theirs = attendeeState({ settings: { ...attendeeState().settings, draft: { ...DEFAULT_DRAFT, subject: 'Theirs' } } });
    route({ attendees: [attendeeState(), Object.assign(new Error('Someone else changed this.'), { status: 409, code: 'edit-conflict', conflict: { fields: ['draft.subject'] } }), theirs] });
    renderPage();
    await screen.findByTestId('attendee-schedule-state');
    const panel = within(attendeePanel());
    fireEvent.change(panel.getByLabelText('Attendee reminder subject'), { target: { value: 'Mine' } });
    fireEvent.click(panel.getByRole('button', { name: 'Save' }));
    expect(await panel.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(callsFor('attendees')[1][1].expected).toEqual(attendeeState().settings);
    expect(panel.getByLabelText('Attendee reminder subject')).toHaveValue('Mine');
    await waitFor(() => expect(callsFor('attendees')).toHaveLength(3));
    fireEvent.click(panel.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(panel.getByLabelText('Attendee reminder subject')).toHaveValue('Theirs');
  });

  it('shows a pause for changed facts, and warns when the facts on screen are not the approved ones', async () => {
    route({
      attendees: [attendeeState({
        state: 'paused',
        paused: { reason: 'facts-changed', message: 'The event start, the venue or the ticket link changed after the reminders were approved. Preview the reminders, then approve them again.', at: '2026-11-02T15:00:00.000Z' },
      })],
    });
    renderPage();
    expect(await screen.findByTestId('attendee-schedule-state')).toHaveTextContent('Scheduled attendee reminders are paused.');
    expect(screen.getByText('Reminders are paused because the message or event details changed. Preview and approve them to resume.')).toHaveAttribute('role', 'status');
  });

  it('shows the last send of both schedules after a later run with nothing to send', async () => {
    const lastSend = { startedAt: '2026-11-24T15:05:00.000Z', finishedAt: '2026-11-24T15:05:30.000Z', outcome: 'completed', offsetDays: 7, counts: { sent: 2 } };
    const lastRun = { startedAt: '2026-11-24T16:05:00.000Z', finishedAt: '2026-11-24T16:05:01.000Z', outcome: 'completed', offsetDays: 7, counts: { sent: 0 } };
    route({ speakers: [state({ state: 'on', lastSend, lastRun })], attendees: [attendeeState({ state: 'on', lastSend, lastRun })] });
    renderPage();
    expect(await screen.findByTestId('last-send')).toHaveTextContent('the 7-day reminder: sent 2 reminders.');
    expect(await screen.findByTestId('attendee-last-send')).toHaveTextContent('the 7-day reminder: sent 2 emails.');
  });

  it('warns while on when the facts or the wording are no longer the approved ones', async () => {
    route({
      attendees: [attendeeState({
        state: 'on',
        wording: { version: 'v2', shipped: false, matchesApproval: false },
        facts: { ...attendeeState().facts, matchesApproval: false },
      })],
    });
    renderPage();
    expect(await screen.findByText(/The attendee reminder wording is not the wording you approved\./)).toHaveAttribute('role', 'status');
    expect(screen.getByText(/The event start, the venue or the ticket link is not what you approved\./)).toHaveAttribute('role', 'status');
  });

  it('says when announcement email cannot be sent, and offers no approval from such a preview', async () => {
    const blocker = 'Announcement email needs the Postmark or console email provider. The webhook relay has no batch send or unsubscribe contract yet.';
    route({
      attendees: [
        attendeeState({ channel: { canSend: false, blocker, mode: null } }),
        { ...ATTENDEE_PREVIEW, canSend: false, blocker },
      ],
    });
    renderPage();
    expect(await screen.findByText(blocker)).toBeInTheDocument();
    const panel = within(attendeePanel());
    fireEvent.click(panel.getByRole('button', { name: 'Preview attendee reminders' }));
    expect(await panel.findByRole('heading', { name: 'Attendee reminder preview' })).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Approve and turn on attendee reminders' })).toBeNull();
    expect(panel.getAllByText(blocker)).toHaveLength(2);
  });

  it('shows why reminders cannot send on a preview of unsaved settings too', async () => {
    const blocker = 'This audience has more than 5,000 addresses. Announcement email cannot reach it.';
    route({ attendees: [attendeeState(), { ...ATTENDEE_PREVIEW, saved: false, wordingVersion: undefined, settingsVersion: undefined, factsVersion: undefined, canSend: false, blocker }] });
    renderPage();
    await screen.findByTestId('attendee-schedule-state');
    const panel = within(attendeePanel());
    fireEvent.change(panel.getByLabelText('Attendee send time'), { target: { value: '09:30' } });
    fireEvent.click(panel.getByRole('button', { name: 'Preview attendee reminders' }));
    expect(await panel.findByText(UNSAVED_WORDS)).toBeInTheDocument();
    expect(panel.getByText(blocker)).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Approve and turn on attendee reminders' })).toBeNull();
  });

  it('refuses a draft with another placeholder before any request', async () => {
    route();
    renderPage();
    await screen.findByTestId('attendee-schedule-state');
    const panel = within(attendeePanel());
    fireEvent.change(panel.getByLabelText('Attendee reminder subject'), { target: { value: 'Hi {{name}}' } });
    fireEvent.click(panel.getByRole('button', { name: 'Save' }));
    expect(await panel.findAllByText('Use [Days until event] for the time left, then save again.')).not.toHaveLength(0);
    expect(callsFor('attendees')).toHaveLength(1);
  });

  it('lists every field its own check refuses in one alert at the top of the form', async () => {
    route();
    renderPage();
    await screen.findByTestId('attendee-schedule-state');
    const panel = within(attendeePanel());
    fireEvent.change(panel.getByLabelText('Attendee reminder 1, days before'), { target: { value: '0' } });
    fireEvent.change(panel.getByLabelText('Attendee reminder subject'), { target: { value: 'Hi {{name}}' } });
    fireEvent.click(panel.getByRole('button', { name: 'Preview attendee reminders' }));
    const summary = await panel.findByRole('alert');
    expect(panel.getAllByRole('alert')).toHaveLength(1);
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent('Fix 2 things before previewing.');
    fireEvent.click(within(summary).getByRole('button', { name: /from 1 to 365/ }));
    expect(panel.getByLabelText('Attendee reminder 1, days before')).toHaveFocus();
    fireEvent.click(within(summary).getByRole('button', { name: 'Use [Days until event] for the time left, then preview again.' }));
    expect(panel.getByLabelText('Attendee reminder subject')).toHaveFocus();
    expect(callsFor('attendees')).toHaveLength(1);
  });
});

describe('reminderSchedules helpers', () => {
  it('reads offsets and says why it cannot', () => {
    expect(readOffsetInputs(['2', '14', ' 7 ', ''])).toEqual({ days: [14, 7, 2], problem: null });
    expect(readOffsetInputs(['']).problem).toBe('Enter at least one number of days.');
    expect(readOffsetInputs(['0']).problem).toMatch(/from 1 to 365/);
    expect(readOffsetInputs(['1.5']).problem).toMatch(/whole number/);
  });

  it('words the state, the next run and the last run', () => {
    expect(stateWords('on')).toBe('Scheduled speaker reminders are on.');
    expect(nextRunWords({ status: 'due', offsetDays: 7 }, ZONE)).toBe('The 7-day reminder is due now. The next hourly run sends it.');
    expect(nextRunWords({ status: 'none', message: 'No reminder is left before the due date.' }, ZONE)).toBe('No reminder is left before the due date.');
    expect(lastRunWords({ finishedAt: '2026-11-13T15:31:00.000Z', outcome: 'completed', offsetDays: 7, counts: { sent: 2, waiting: 1 } }, ZONE))
      .toMatch(/^Last run Friday, November 13, 2026 at 10:31 AM Eastern Standard Time \(UTC.05:00\): the 7-day reminder: sent 2 reminders, 1 speaker waited on the 24-hour limit\.$/);
    expect(lastRunWords({ finishedAt: '2026-11-13T15:31:00.000Z', outcome: 'nothing-due', counts: {} }, ZONE)).toMatch(/nothing was due\.$/);
    expect(lastRunWords({ finishedAt: '2026-11-14T01:00:30.000Z', outcome: 'completed', reason: 'quiet-hours', offsetDays: 7, counts: { sent: 1, deferred: 1 } }, ZONE))
      .toMatch(/sent 1 reminder, quiet hours began, so 1 speaker waits for the next run\.$/);
  });

  it('keeps the count of the last send when a later run had nothing to send', () => {
    const lastSend = { startedAt: '2026-11-24T15:04:00.000Z', finishedAt: '2026-11-24T15:05:00.000Z', outcome: 'completed', reason: 'time-limit', offsetDays: 7, counts: { sent: 250, failed: 2, uncertain: 1, deferred: 3 } };
    const lastRun = { startedAt: '2026-11-24T16:05:00.000Z', finishedAt: '2026-11-24T16:05:01.000Z', outcome: 'completed', offsetDays: 7, counts: { sent: 0, recorded: 250 } };
    expect(lastSendWords({ lastSend, lastRun, timeZone: ZONE }, 'email'))
      .toMatch(/^Last send Tuesday, November 24, 2026 at 10:05 AM .*: the 7-day reminder: sent 250 emails, 2 could not be emailed, 1 may have gone \(check the Email log\)\.$/);
    // One sentence is enough while the last run is the one that sent.
    expect(lastSendWords({ lastSend, lastRun: lastSend, timeZone: ZONE }, 'email')).toBe('');
    // A run that failed part way does not say its count, and a day's last run says only its own.
    expect(lastSendWords({ lastSend, lastRun: { ...lastSend, outcome: 'failed' }, timeZone: ZONE }, 'email')).toMatch(/sent 250 emails/);
    expect(lastSendWords({ lastSend, lastRun: { ...lastSend, counts: { sent: 1 } }, timeZone: ZONE }, 'email')).toMatch(/sent 250 emails/);
    expect(lastSendWords({ lastSend: null, lastRun, timeZone: ZONE }, 'email')).toBe('');
    expect(lastRunWords(lastRun, ZONE)).toMatch(/: the 7-day reminder: nothing was left to send\.$/);
    expect(attendeeLastRunWords(lastRun, ZONE)).toMatch(/: the 7-day reminder: nothing was left to send\.$/);
  });

  it('words a run cut at its time limit, and the addresses left in a send in progress', () => {
    const at = '2026-11-24T15:31:00.000Z';
    expect(lastRunWords({ finishedAt: at, outcome: 'completed', reason: 'time-limit', offsetDays: 7, counts: { sent: 3, deferred: 2 } }, ZONE))
      .toMatch(/sent 3 reminders, the run reached its time limit, so 2 speakers wait for the next run\.$/);
    expect(attendeeLastRunWords({ finishedAt: at, outcome: 'completed', reason: 'time-limit', offsetDays: 7, counts: { sent: 200, deferred: 1 } }, ZONE))
      .toMatch(/sent 200 emails, the run reached its time limit, so 1 address waits for the next run\.$/);
    expect(reachWords({ count: 1, remaining: true })).toBe('1 address is left in this reminder day’s send.');
    expect(reachWords({ count: 0, remaining: true })).toBe('0 addresses are left in this reminder day’s send.');
  });

  it('words the attendee schedule and its last run, in addresses', () => {
    expect(attendeeStateWords('paused')).toBe('Scheduled attendee reminders are paused.');
    const at = '2026-11-24T15:31:00.000Z';
    expect(attendeeLastRunWords({ finishedAt: at, outcome: 'completed', offsetDays: 7, counts: { sent: 2, suppressed: 1 } }, ZONE))
      .toMatch(/: the 7-day reminder: sent 2 emails, 1 address unsubscribed during the send\.$/);
    expect(attendeeLastRunWords({ finishedAt: at, outcome: 'completed', reason: 'quiet-hours', offsetDays: 7, counts: { sent: 200, deferred: 1 } }, ZONE))
      .toMatch(/sent 200 emails, quiet hours began, so 1 address waits for the next run\.$/);
    expect(attendeeLastRunWords({ finishedAt: at, outcome: 'completed', reason: 'superseded', offsetDays: 7, counts: {} }, ZONE))
      .toMatch(/the send began on an earlier approval, so it stopped and sends no more\.$/);
    expect(attendeeLastRunWords({ finishedAt: at, outcome: 'paused', reason: 'facts-changed', counts: {} }, ZONE))
      .toMatch(/the event start, the venue or the ticket link was not the approved one, so it sent nothing and paused the schedule\.$/);
    expect(attendeeLastRunWords({ finishedAt: at, outcome: 'failed', error: { message: 'The announcement stream is archived.' }, counts: {} }, ZONE))
      .toMatch(/it stopped before completing; preview the reminders and try again\.$/);
  });
});
