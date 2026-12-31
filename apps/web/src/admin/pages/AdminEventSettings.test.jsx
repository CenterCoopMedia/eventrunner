// Event settings: the announce and archive dates (audit 07 #1, #6). Mocks
// adminApi directly, as AdminSpeakerMail.test.jsx does, and serves the
// stored config/event from a mocked EventConfigContext. The dates are the
// operator's (functions/src/admin/config.cjs refuses a staff change), so
// each role has its own cases.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { AdminApiError } from '../adminApi.js';

const callMock = vi.fn();
vi.mock('../adminApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useAdminApi: () => callMock,
}));

const showToastMock = vi.fn();
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: showToastMock }) }));

let tier = 'operator';
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ adminTier: tier }) }));

let eventConfig;
let features = {};
let source;
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig, features, sources: { event: source } }),
}));

const ticketing = vi.hoisted(() => ({ provider: 'manual' }));
vi.mock('@generated/eventConfig.js', async (importOriginal) => ({ ...(await importOriginal()), ticketing }));

let mailDoc = null;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: () => () => {},
  subscribeAdminDoc: (path, next) => { next(mailDoc); return () => {}; },
}));

import AdminEventSettings, { keepEditedStored, unionChanges } from './AdminEventSettings.jsx';

const ZONE = 'America/New_York';

function storedEvent(overrides = {}) {
  return {
    name: 'Example Summit',
    shortName: 'EX27',
    timezone: ZONE,
    days: [{ id: 'day-1', label: 'Thursday', date: '2027-05-13', startTime: '09:00', endTime: '17:00' }],
    registration: { opensAt: null, closesAt: null },
    sender: { email: 'summit@example.org', name: 'Example Summit', replyTo: null },
    announcedAt: null,
    archivedAt: null,
    ...overrides,
  };
}

function panel() {
  return screen.getByRole('heading', { name: 'Announce and archive' }).closest('section');
}

function dateTimeInputs(legend) {
  const group = screen.getByRole('group', { name: legend });
  return {
    group,
    date: within(group).getByLabelText(/Date/),
    time: within(group).getByLabelText(/Time/),
  };
}

const page = () => <MemoryRouter><AdminEventSettings /></MemoryRouter>;

function saveBar() {
  return screen.queryByRole('region', { name: 'Unsaved changes' });
}

it('shows only the settings of a site that runs small events, and leaves the rest of the document alone', async () => {
  features = { events: true };
  tier = 'operator';
  source = 'live';
  eventConfig = storedEvent({ days: [] });
  callMock.mockReset().mockResolvedValue({});
  render(page());
  fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'Press Club' } });
  save();
  await waitFor(() => expect(sentEvent()).toEqual({ shortName: 'Press Club' }));
  features = {};
  expect(screen.getAllByRole('heading', { level: 2 }).map((node) => node.textContent)).not.toContain('Venue');
  for (const name of ['Event name', 'Venue name', 'Registration opens', 'Search description', 'Slide template link']) {
    expect(screen.queryByLabelText(name)).toBeNull();
  }
  expect(screen.getByRole('link', { name: 'Edit organizer profile' })).toHaveAttribute('href', '/admin/events/organizer/profile');
  expect(screen.queryByRole('heading', { name: 'Co-organizers' })).toBeNull();
});

it('saves a conference co-organizer under Contacts, and sends nothing for an untouched empty list', async () => {
  features = {};
  render(page());
  fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'EX' } });
  save();
  await waitFor(() => expect(sentEvents()).toHaveLength(1));
  expect('coOrganizers' in sentEvent()).toBe(false);
  callMock.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Add a co-organizer' }));
  fireEvent.change(screen.getByLabelText(/^Organization name/), { target: { value: 'Example Library' } });
  save();
  await waitFor(() => expect(sentEvent()).toEqual({ coOrganizers: [{ name: 'Example Library', website: null, logo: null }] }));
});

const SITE_SENDER = { email: 'hello@summit.eventrunner.org', name: 'Example Summit', replyTo: null };
const sentMail = () => callMock.mock.calls.filter(([name]) => name === 'updateSiteMail').map(([, body]) => body);

it('saves who gets the mail to the site address on its own, away from the public settings', async () => {
  mailDoc = { recipients: ['ana@example.org'] };
  eventConfig = storedEvent({ sender: SITE_SENDER });
  callMock.mockResolvedValue({ saved: { recipients: ['ana@example.org', 'ben@example.org'] }, updatedAt: '2026-11-09T15:00:00.000Z' });
  render(page());
  const field = screen.getByLabelText(/^Mail to hello@summit\.eventrunner\.org goes to/);
  expect(field).toHaveValue('ana@example.org');
  fireEvent.change(field, { target: { value: 'ana@example.org\nben@example.org' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save recipients' }));
  await waitFor(() => expect(sentMail()).toEqual([
    { mail: { recipients: ['ana@example.org', 'ben@example.org'] }, expected: { recipients: ['ana@example.org'] } },
  ]));
  expect(sentEvents()).toEqual([]);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save recipients' })).toBeDisabled());
  mailDoc = null;
});

it('refuses a site address as a recipient, and offers no list for a sender on another domain', () => {
  eventConfig = storedEvent({ sender: SITE_SENDER });
  const { unmount } = render(page());
  fireEvent.change(screen.getByLabelText(/^Mail to/), { target: { value: SITE_SENDER.email } });
  fireEvent.click(screen.getByRole('button', { name: 'Save recipients' }));
  expect(screen.getByText(/is the address of a site\. Enter a person's own address/)).toBeInTheDocument();
  expect(sentMail()).toEqual([]);
  unmount();
  eventConfig = storedEvent();
  render(page());
  expect(screen.queryByLabelText(/^Mail to/)).toBeNull();
});

function save() {
  fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));
}

function sentEvent() {
  const call = callMock.mock.calls.find(([name]) => name === 'updateEventConfig');
  return call?.[1].event.changes;
}

function sentEvents() {
  return callMock.mock.calls.filter(([name]) => name === 'updateEventConfig').map(([, body]) => body.event.changes);
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-11-09T15:00:00Z'));
  tier = 'operator';
  source = 'live';
  eventConfig = storedEvent();
  callMock.mockReset();
  callMock.mockResolvedValue({ ok: true });
  showToastMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('AdminEventSettings: announce and archive', () => {
  it('shows an operator two clearable date fields and the phase the site is in now', () => {
    render(page());
    expect(within(panel()).getByText(/Phase now:/).closest('p').textContent).toBe('Phase now: Not announced. The home page has no countdown yet.');
    const announced = dateTimeInputs('Announced');
    expect(within(announced.group).getByText(/Before this date the home page has no countdown/)).toBeTruthy();
    expect(within(announced.group).getByText('Not set. The home page has no countdown.')).toBeTruthy();
    expect(dateTimeInputs('Archived').date).toBeTruthy();
    expect(within(panel()).queryByText(/Our team sets these dates/)).toBeNull();
  });

  it('sends an entered announce date as an event-local stamp, and leaves the untouched archive date out', async () => {
    render(page());
    const announced = dateTimeInputs('Announced');
    fireEvent.change(announced.date, { target: { value: '2026-11-01' } });
    fireEvent.change(announced.time, { target: { value: '09:30' } });
    save();
    await waitFor(() => expect(sentEvent()).toBeTruthy());
    expect(sentEvent().announcedAt).toBe('2026-11-01T09:30');
    expect('archivedAt' in sentEvent()).toBe(false);
    expect(await screen.findByText('Saved. The site picks the change up live.')).toBeTruthy();
  });

  it('shows the stored dates on the event clock, and Clear sends null', async () => {
    eventConfig = storedEvent({ announcedAt: '2026-10-01T09:00:00', archivedAt: '2026-11-01T00:00' });
    render(page());
    expect(within(panel()).getByText(/Phase now:/).closest('p').textContent).toBe('Phase now: Archived.');
    const archived = dateTimeInputs('Archived');
    expect(archived.date.value).toBe('2026-11-01');
    expect(archived.time.value).toBe('00:00');
    expect(dateTimeInputs('Announced').date.value).toBe('2026-10-01');
    fireEvent.click(within(archived.group).getByRole('button', { name: 'Clear archived' }));
    save();
    await waitFor(() => expect(sentEvent()).toBeTruthy());
    // The announce date was not edited, so the save leaves it to the server.
    expect('announcedAt' in sentEvent()).toBe(false);
    expect(sentEvent().archivedAt).toBeNull();
  });

  it('leaves both dates out of an operator save that did not touch them, so a change made elsewhere stays', async () => {
    eventConfig = storedEvent({ announcedAt: '2026-10-01T09:00' });
    render(page());
    // Another operator archives the event while this page is open. The
    // form adopted the live config once and does not show the change.
    eventConfig = storedEvent({ announcedAt: '2026-10-01T09:00', archivedAt: '2026-11-05T00:00' });
    fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'EX28' } });
    save();
    await waitFor(() => expect(sentEvent()).toBeTruthy());
    expect(sentEvent().shortName).toBe('EX28');
    expect('announcedAt' in sentEvent()).toBe(false);
    expect('archivedAt' in sentEvent()).toBe(false);
  });

  it('measures the next save against the dates the last save sent', async () => {
    render(page());
    const announced = dateTimeInputs('Announced');
    fireEvent.change(announced.date, { target: { value: '2026-11-01' } });
    fireEvent.change(announced.time, { target: { value: '09:30' } });
    save();
    expect(await screen.findByText('Saved. The site picks the change up live.')).toBeTruthy();
    // Nothing differs from what the save sent, so the bar is gone.
    expect(saveBar()).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'EX28' } });
    save();
    await waitFor(() => expect(sentEvents()).toHaveLength(2));
    expect('announcedAt' in sentEvents()[1]).toBe(false);
    fireEvent.click(within(dateTimeInputs('Announced').group).getByRole('button', { name: 'Clear announced' }));
    save();
    await waitFor(() => expect(sentEvents()).toHaveLength(3));
    expect(sentEvents()[2].announcedAt).toBeNull();
    expect('archivedAt' in sentEvents()[2]).toBe(false);
  });

  it('keeps the chosen one of a time the clocks pass twice, and sends the wall clock', async () => {
    render(page());
    const announced = dateTimeInputs('Announced');
    fireEvent.change(announced.date, { target: { value: '2026-11-01' } });
    fireEvent.change(announced.time, { target: { value: '01:30' } });
    const later = within(announced.group).getByRole('radio', { name: /after the clocks go back/ });
    fireEvent.click(later);
    expect(later.checked).toBe(true);
    save();
    await waitFor(() => expect(sentEvent()).toBeTruthy());
    expect(sentEvent().announcedAt).toBe('2026-11-01T01:30');
    expect(later.checked).toBe(true);
  });

  it('refuses to save a date with no time, and links the field from a summary that takes the focus', async () => {
    render(page());
    const announced = dateTimeInputs('Announced');
    fireEvent.change(announced.date, { target: { value: '2026-11-01' } });
    save();
    await vi.advanceTimersByTimeAsync(1);
    expect(callMock.mock.calls.some(([name]) => name === 'updateEventConfig')).toBe(false);
    expect(within(announced.group).getByText('Enter a time.')).toBeTruthy();
    const summary = screen.getByRole('alert');
    expect(summary.textContent).toMatch(/Fix 1 thing before saving\./);
    expect(document.activeElement).toBe(summary);
    fireEvent.click(within(summary).getByRole('button', { name: 'Enter a time.' }));
    expect(document.activeElement).toBe(announced.time);
    // Fixing the field takes it off the summary.
    fireEvent.change(announced.time, { target: { value: '09:30' } });
    await waitFor(() => expect(screen.queryByText(/Fix 1 thing/)).toBeNull());
  });

  it('shows a server refusal under the field it names', async () => {
    callMock.mockRejectedValue(new AdminApiError({ code: 'bad-request', status: 400, message: 'Invalid event: archivedAt: needs an announce date' }));
    render(page());
    const archived = dateTimeInputs('Archived');
    fireEvent.change(archived.date, { target: { value: '2026-12-01' } });
    fireEvent.change(archived.time, { target: { value: '00:00' } });
    save();
    await waitFor(() => expect(within(panel()).getAllByText(/needs an announce date/).length).toBe(1));
    expect(screen.getByRole('alert').textContent).toMatch(/needs an announce date/);
    // The summary links to the field (issue 2622).
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: /needs an announce date/ }));
    expect(archived.group).toContainElement(document.activeElement);
  });

  it('shows the server\'s refusal to remove a day that tickets use under the days (issue 2616)', async () => {
    // removedDayTickets' words (functions/src/admin/config.cjs); config.test.cjs pins them.
    callMock.mockRejectedValue(new AdminApiError({ code: 'bad-request', status: 400, message: 'days: cannot remove Friday because it is used by the ticket type Friday pass' }));
    render(page());
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'A changed name' } });
    save();
    await waitFor(() => expect(screen.getAllByText(/cannot remove Friday because it is used by the ticket type Friday pass/)).toHaveLength(2));
    expect(screen.getByRole('alert').textContent).toMatch(/cannot remove Friday/);
    const [underDays] = screen.getAllByText(/cannot remove Friday because it is used by the ticket type Friday pass/)
      .filter((element) => !element.closest('[role="alert"]'));
    expect(underDays.closest('.admin-panel')).toHaveTextContent(/^Days/);
  });

  it('keeps the edited value and explains how to recover from a conflict', async () => {
    source = 'snapshot';
    const view = render(page());
    const name = screen.getByLabelText('Event name');
    fireEvent.change(name, { target: { value: 'My new name' } });
    eventConfig = storedEvent({ name: 'Name from another operator' });
    source = 'live';
    view.rerender(page());
    callMock.mockRejectedValueOnce(new AdminApiError({
      code: 'settings-conflict',
      status: 409,
      message: 'name: changed since you opened these settings.; Open this page in a new tab to review the latest settings. Reapply your edits there and save.',
    }));
    save();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Name.*changed since you opened/);
    expect(alert.textContent).toMatch(/Open this page in a new tab/);
    expect(name.value).toBe('My new name');
    expect(callMock).toHaveBeenCalledWith('updateEventConfig', {
      event: { changes: { name: 'My new name' }, expected: { name: 'Example Summit' } },
    }, { alreadyDone: 'unconfirmed' });
  });

  it('shows staff the dates as text and leaves them out of the save', async () => {
    tier = 'staff';
    eventConfig = storedEvent({ announcedAt: '2026-10-01T09:00' });
    render(page());
    expect(within(panel()).queryByRole('group', { name: 'Announced' })).toBeNull();
    expect(within(panel()).getByText(/Thursday, October 1, 2026/)).toBeTruthy();
    expect(within(panel()).getByText('Not set.')).toBeTruthy();
    expect(within(panel()).getByText('Our team sets these dates. To change them, contact us.')).toBeTruthy();
    expect(within(panel()).getByText(/Phase now:/).closest('p').textContent).toBe('Phase now: Registration is open.');
    fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'EX28' } });
    save();
    await waitFor(() => expect(sentEvent()).toBeTruthy());
    expect('announcedAt' in sentEvent()).toBe(false);
    expect('archivedAt' in sentEvent()).toBe(false);
    expect('sender' in sentEvent()).toBe(false);
  });
});

describe('AdminEventSettings: the save bar and the section index', () => {
  it('shows no save bar until an edit, and counts each edited field', () => {
    render(page());
    expect(saveBar()).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'EX28' } });
    expect(within(saveBar()).getByText('1 unsaved change')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^City/), { target: { value: 'Raleigh' } });
    expect(within(saveBar()).getByText('2 unsaved changes')).toBeTruthy();
    // Typing the old value back is no change.
    fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'EX27' } });
    expect(within(saveBar()).getByText('1 unsaved change')).toBeTruthy();
  });

  it('marks the sections with unsaved edits in words', () => {
    render(page());
    const index = screen.getByRole('navigation', { name: 'Event settings sections' });
    expect(within(index).queryByText('Unsaved')).toBeNull();
    fireEvent.change(screen.getByLabelText(/^City/), { target: { value: 'Raleigh' } });
    const venue = within(index).getByRole('link', { name: /Venue and rooms/ });
    expect(within(venue).getByText('Unsaved')).toBeTruthy();
    expect(within(within(index).getByRole('link', { name: /Basics/ })).queryByText('Unsaved')).toBeNull();
  });

  it('puts the saved settings back on Discard and sends nothing', () => {
    render(page());
    const name = screen.getByLabelText('Event name');
    fireEvent.change(name, { target: { value: 'Typed by mistake' } });
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Discard' }));
    // The fields mount again, so read the field anew.
    expect(screen.getByLabelText('Event name').value).toBe('Example Summit');
    expect(saveBar()).toBeNull();
    expect(callMock).not.toHaveBeenCalled();
    expect(showToastMock).toHaveBeenCalledWith('Changes discarded.');
  });

  it('keeps the bar and the edit after a refused save', async () => {
    callMock.mockRejectedValue(new AdminApiError({ code: 'bad-request', status: 400, message: 'Invalid event: name: too long' }));
    render(page());
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'A new name' } });
    save();
    await screen.findByRole('alert');
    expect(screen.getByLabelText('Event name').value).toBe('A new name');
    expect(within(saveBar()).getByText('1 unsaved change')).toBeTruthy();
  });

  it('drops a date typed without its time on Discard', async () => {
    render(page());
    const announced = dateTimeInputs('Announced');
    fireEvent.change(announced.date, { target: { value: '2026-11-01' } });
    expect(saveBar()).not.toBeNull();
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(dateTimeInputs('Announced').date.value).toBe(''));
    expect(saveBar()).toBeNull();
  });

  it('ends on the saved values after Discard once the listener brings the save', async () => {
    const view = render(page());
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'Saved name' } });
    save();
    expect(await screen.findByText('Saved. The site picks the change up live.')).toBeTruthy();
    // Discard before the listener has brought the saved document.
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'Typed by mistake' } });
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Discard' }));
    eventConfig = storedEvent({ name: 'Saved name' });
    view.rerender(page());
    expect(screen.getByLabelText('Event name').value).toBe('Saved name');
    expect(saveBar()).toBeNull();
  });

  it('shows the saved values on Discard before the listener brings the save', async () => {
    render(page());
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'Saved name' } });
    save();
    expect(await screen.findByText('Saved. The site picks the change up live.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'EX28' } });
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Event name').value).toBe('Saved name');
    expect(screen.getByLabelText(/^Short name/).value).toBe('EX27');
    expect(saveBar()).toBeNull();
  });

  it('uses the later listener value on Discard after an earlier save replies', async () => {
    let reply;
    callMock.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
    const view = render(page());
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'My saved name' } });
    save();
    eventConfig = storedEvent({ name: 'Their newer name', updatedAt: new Date('2026-12-05T20:00:01.000Z') });
    view.rerender(page());
    await act(async () => reply({ updatedAt: '2026-12-05T20:00:00.000Z' }));

    fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'Other edit' } });
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Event name')).toHaveValue('Their newer name');
    expect(saveBar()).toBeNull();
  });

  it('keeps the draft and the save bar when the save result is lost, and saves again', async () => {
    // The server's rule: a field is stored only over the expected value or the same value.
    let stored = 'Example Summit';
    let answerLost = true;
    callMock.mockImplementation(async (name, body) => {
      if (name !== 'updateEventConfig') return {};
      const { changes, expected } = body.event;
      if (![expected.name, changes.name].includes(stored)) {
        throw new AdminApiError({ code: 'settings-conflict', status: 409, message: 'name: changed since you opened these settings.' });
      }
      stored = changes.name;
      if (answerLost) throw new AdminApiError({ code: 'unavailable', status: 504, message: 'Gateway timeout' });
      return {};
    });
    render(page());
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'A new name' } });
    save();
    expect(await screen.findByText(/could not tell if this was saved|have not heard back about this save/i)).toBeTruthy();
    expect(screen.getByLabelText('Event name').value).toBe('A new name');
    answerLost = false;
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(saveBar()).toBeNull());
    expect(screen.queryByText(/could not tell if this was saved/i)).toBeNull();
    // Both saves name the value the form opened, so a newer change is refused, not overwritten.
    const sent = callMock.mock.calls.filter(([name]) => name === 'updateEventConfig').map(([, body]) => body);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ event: { changes: { name: 'A new name' }, expected: { name: 'Example Summit' } } });
  });

  it('puts the focus on the summary again for a refusal after a discard', async () => {
    render(page());
    const refuse = async () => {
      fireEvent.change(dateTimeInputs('Announced').date, { target: { value: '2026-11-01' } });
      save();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('alert')));
    };
    await refuse();
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(saveBar()).toBeNull());
    await refuse();
  });

  it('keeps an edit made before the live settings came, and adopts the rest', () => {
    source = 'snapshot';
    const view = render(page());
    fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'Typed early' } });
    eventConfig = storedEvent({ name: 'Live name', shortName: 'LIVE' });
    source = 'live';
    view.rerender(page());
    expect(screen.getByLabelText('Event name').value).toBe('Live name');
    expect(screen.getByLabelText(/^Short name/).value).toBe('Typed early');
    // Discard shows what is saved now.
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Event name').value).toBe('Live name');
    expect(screen.getByLabelText(/^Short name/).value).toBe('LIVE');
  });
});

describe('AdminEventSettings: live changes while editing', () => {
  it('gives an untouched field the new live value', () => {
    const view = render(page());
    fireEvent.change(screen.getByLabelText(/^Short name/), { target: { value: 'EX28' } });
    eventConfig = storedEvent({ name: 'Renamed by a teammate' });
    view.rerender(page());
    expect(screen.getByLabelText('Event name').value).toBe('Renamed by a teammate');
    expect(screen.getByLabelText(/^Short name/).value).toBe('EX28');
    // The teammate's change is not this person's unsaved change.
    expect(within(saveBar()).getByText('1 unsaved change')).toBeTruthy();
  });

  it('keeps an edited field, and a live change to it still meets the conflict check on save', async () => {
    const view = render(page());
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'My name' } });
    eventConfig = storedEvent({ name: 'Their name' });
    view.rerender(page());
    expect(screen.getByLabelText('Event name').value).toBe('My name');
    callMock.mockRejectedValueOnce(new AdminApiError({
      code: 'settings-conflict',
      status: 409,
      message: 'name: changed since you opened these settings.; Open this page in a new tab to review the latest settings. Reapply your edits there and save.',
    }));
    save();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/changed since you opened/);
    // The check expects the name that was live when the edit began.
    expect(callMock).toHaveBeenCalledWith('updateEventConfig', {
      event: { changes: { name: 'My name' }, expected: { name: 'Example Summit' } },
    }, { alreadyDone: 'unconfirmed' });
  });

  it('never moves a field while the person types in it', () => {
    const view = render(page());
    const name = screen.getByLabelText('Event name');
    fireEvent.change(name, { target: { value: 'Half typ' } });
    eventConfig = storedEvent({ name: 'Their name', shortName: 'THEIRS' });
    view.rerender(page());
    expect(name.value).toBe('Half typ');
    fireEvent.change(name, { target: { value: 'Half typed' } });
    expect(name.value).toBe('Half typed');
    expect(screen.getByLabelText(/^Short name/).value).toBe('THEIRS');
  });

  it('moves the focus to the notice when the answer to a save is lost', async () => {
    callMock.mockRejectedValue(new AdminApiError({ code: 'unavailable', status: 504, message: 'Gateway timeout' }));
    render(page());
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'A new name' } });
    save();
    const notice = await screen.findByText(/could not tell if this was saved|have not heard back about this save/i);
    await waitFor(() => expect(document.activeElement).toBe(notice.closest('.admin-settings-pending')));
  });

  it('shows the newer live value of an edited field on Discard', () => {
    const view = render(page());
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'My name' } });
    eventConfig = storedEvent({ name: 'Their name' });
    view.rerender(page());
    expect(screen.getByLabelText('Event name').value).toBe('My name');
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Event name').value).toBe('Their name');
    expect(saveBar()).toBeNull();
  });

  it('keeps a date typed without its time when a live date arrives for it', () => {
    const view = render(page());
    fireEvent.change(dateTimeInputs('Announced').date, { target: { value: '2026-11-01' } });
    eventConfig = storedEvent({ announcedAt: '2026-10-01T09:00', shortName: 'THEIRS' });
    view.rerender(page());
    expect(screen.getByLabelText(/^Short name/).value).toBe('THEIRS');
    const announced = dateTimeInputs('Announced');
    expect(announced.date.value).toBe('2026-11-01');
    expect(announced.time.value).toBe('');
    expect(saveBar()).not.toBeNull();
  });

  it('says the home page parts stay hidden only while the announce date is empty', () => {
    eventConfig = storedEvent({ homePage: { deadline: { label: 'Early-bird price ends', at: '2026-12-01T17:00:00.000Z' } } });
    render(page());
    const links = screen.getAllByRole('link', { name: 'Set the Announced date' });
    expect(links).toHaveLength(2);
    expect(document.querySelector(links[0].getAttribute('href')).contains(dateTimeInputs('Announced').date)).toBe(true);
    expect(within(dateTimeInputs('Deadline').group).queryByText(/Counts down to/)).toBeNull();
    fireEvent.change(dateTimeInputs('Announced').date, { target: { value: '2026-11-01' } });
    fireEvent.change(dateTimeInputs('Announced').time, { target: { value: '09:30' } });
    expect(screen.queryByText(/The event is not announced/)).toBeNull();
    expect(within(dateTimeInputs('Deadline').group).getByText(/^Counts down to/)).toBeTruthy();
  });

  it('tells staff to ask an operator for the announce date', () => {
    tier = 'staff';
    render(page());
    expect(screen.getAllByText(/Ask an operator to set the Announced date/)).toHaveLength(2);
    expect(screen.queryByRole('link', { name: 'Set the Announced date' })).toBeNull();
  });

  it('keeps the deadline date staff typed without its time, and the deadline it will be checked against', async () => {
    tier = 'staff';
    eventConfig = storedEvent({ homePage: { deadline: { label: 'Early-bird price ends', at: '2026-12-01T17:00:00.000Z' } } });
    const view = render(page());
    fireEvent.change(dateTimeInputs('Deadline').date, { target: { value: '2026-12-05' } });
    fireEvent.change(dateTimeInputs('Deadline').time, { target: { value: '' } });
    const theirs = { label: 'Early-bird price ends', at: '2026-12-20T17:00:00.000Z' };
    eventConfig = storedEvent({ shortName: 'THEIRS', homePage: { deadline: theirs } });
    view.rerender(page());
    expect(screen.getByLabelText(/^Short name/).value).toBe('THEIRS');
    expect(dateTimeInputs('Deadline').date.value).toBe('2026-12-05');
    expect(dateTimeInputs('Deadline').time.value).toBe('');
    fireEvent.change(dateTimeInputs('Deadline').time, { target: { value: '12:00' } });
    save();
    await waitFor(() => expect(callMock).toHaveBeenCalled());
    const sent = JSON.stringify(callMock.mock.calls[0]);
    expect(sent).toContain('2026-12-01T17:00:00.000Z');
    expect(sent).not.toContain('2026-12-20T17:00:00.000Z');
  });

  it('saves the occurrence staff choose for a deadline in the hour the clocks repeat', async () => {
    tier = 'staff';
    eventConfig = storedEvent({ homePage: { deadline: { label: 'Sales close', at: '2027-11-06T05:30:00.000Z' } } });
    render(page());
    fireEvent.change(dateTimeInputs('Deadline').date, { target: { value: '2027-11-07' } });
    fireEvent.click(within(dateTimeInputs('Deadline').group).getAllByRole('radio')[1]);
    save();
    await waitFor(() => expect(callMock).toHaveBeenCalled());
    expect(JSON.stringify(callMock.mock.calls[0])).toMatch(/2027-11-07T06:30:00/);
  });

  it('applies a held live time zone once the partial date is complete', () => {
    const view = render(page());
    fireEvent.change(dateTimeInputs('Announced').date, { target: { value: '2026-11-01' } });
    eventConfig = storedEvent({ timezone: 'America/Chicago', shortName: 'THEIRS' });
    view.rerender(page());
    expect(screen.getByLabelText(/^Short name/).value).toBe('THEIRS');
    expect(dateTimeInputs('Announced').date.value).toBe('2026-11-01');
    expect(screen.getByText(/On the event’s clock \(America\/New_York\)/)).toBeInTheDocument();

    fireEvent.change(dateTimeInputs('Announced').time, { target: { value: '09:30' } });
    expect(screen.getByText(/On the event’s clock \(America\/Chicago\)/)).toBeInTheDocument();
    expect(dateTimeInputs('Announced').date.value).toBe('2026-11-01');
    expect(dateTimeInputs('Announced').time.value).toBe('09:30');
  });

  it('keeps the conflict expectation of a field edited only in its spaces', async () => {
    eventConfig = storedEvent({ tagline: 'A' });
    const view = render(page());
    const tagline = screen.getByLabelText(/^One-line description/);
    fireEvent.change(tagline, { target: { value: 'A ' } });
    eventConfig = storedEvent({ tagline: 'B' });
    view.rerender(page());
    fireEvent.change(screen.getByLabelText(/^One-line description/), { target: { value: 'C' } });
    save();
    await waitFor(() => expect(sentEvent()).toBeTruthy());
    const body = callMock.mock.calls.find(([name]) => name === 'updateEventConfig')[1].event;
    expect(body.changes.tagline).toBe('C');
    expect(body.expected.tagline).toBe('A');
  });

  it('keeps a focused day field mounted when an unrelated live setting changes', () => {
    const view = render(page());
    const day = screen.getByLabelText('Day 1 label');
    day.focus();
    eventConfig = storedEvent({ shortName: 'THEIRS' });
    view.rerender(page());
    expect(screen.getByLabelText(/^Short name/).value).toBe('THEIRS');
    expect(document.activeElement).toBe(day);
    expect(day.isConnected).toBe(true);
  });
});

describe('AdminEventSettings: a map draft and a live map removal', () => {
  it('keeps the edited map whole when a teammate removes the map', () => {
    const venue = { name: 'Hall', places: [{ id: 'main-hall', name: 'Main hall' }], movements: [] };
    eventConfig = storedEvent({ venue: { ...venue, map: { image: 'cms-images/a/plan.png', alt: 'A plan.', markers: [] } } });
    const view = render(page());
    fireEvent.change(screen.getByLabelText('Map alt text'), { target: { value: 'The ground floor plan.' } });
    eventConfig = storedEvent({ venue: { ...venue, map: null } });
    view.rerender(page());
    expect(screen.getByLabelText('Map alt text').value).toBe('The ground floor plan.');
    expect(saveBar()).not.toBeNull();
  });
});

describe('AdminEventSettings: a map edit and a live image replacement', () => {
  it('sends the whole map and expects the picture the edit began on', async () => {
    const venue = { name: 'Hall', places: [{ id: 'main-hall', name: 'Main hall' }], movements: [] };
    eventConfig = storedEvent({ venue: { ...venue, map: { image: 'cms-images/a/plan.png', alt: 'A plan.', markers: [] } } });
    const view = render(page());
    fireEvent.change(screen.getByLabelText('Map alt text'), { target: { value: 'The ground floor plan.' } });
    eventConfig = storedEvent({ venue: { ...venue, map: { image: 'cms-images/b/new.png', alt: 'A plan.', markers: [] } } });
    view.rerender(page());
    save();
    await waitFor(() => expect(sentEvent()).toBeTruthy());
    const body = callMock.mock.calls.find(([name]) => name === 'updateEventConfig')[1].event;
    expect(body.changes.venue.map.alt).toBe('The ground floor plan.');
    expect(body.changes.venue.map.image).toBe('cms-images/a/plan.png');
    expect(body.expected.venue.map.image).toBe('cms-images/a/plan.png');
    expect(body.expected.venue.map.$present).toBe(true);
    // Caption and credit go too, so one a teammate added is compared.
    expect(body.changes.venue.map).toHaveProperty('caption', null);
    expect(body.expected.venue.map).toHaveProperty('caption', null);
    expect(body.expected.venue.map).toHaveProperty('credit', null);
  });
});

describe('AdminEventSettings: conflict expectations for a cleared map', () => {
  it('keeps the whole stored map, keys the form never had included, for an edited map', () => {
    const oldStored = { venue: { map: { image: 'plan.png', alt: 'A plan.', markers: [] } } };
    const liveStored = { venue: { map: { image: 'plan.png', alt: 'A plan.', markers: [], caption: 'Added by a teammate' } } };
    const edited = { venue: { map: { image: 'other.png', alt: 'A plan.', markers: [] } } };
    expect(keepEditedStored(liveStored, oldStored, edited).venue.map).toEqual(oldStored.venue.map);
  });

  it('keeps the whole stored map when the map is cleared and a marker arrives live', () => {
    const oldStored = { venue: { name: 'Hall', map: { image: 'plan.png', alt: 'A plan.', markers: [] } } };
    const liveStored = { venue: { name: 'Hall', map: { image: 'plan.png', alt: 'A plan.', markers: [{ placeId: 'a', x: 1, y: 2 }] } } };
    // The payload clears the map; the raw form names nested map fields.
    const edited = unionChanges({ venue: { map: null } }, { venue: { map: { image: '', alt: '' } } });
    expect(edited).toEqual({ venue: { map: null } });
    const expected = keepEditedStored(liveStored, oldStored, edited);
    expect(expected.venue.map).toEqual(oldStored.venue.map);
  });
});

it('says at the closing date that public ticket sales stop too, only where the site sells tickets', () => {
  tier = 'operator'; source = 'live'; features = {}; eventConfig = storedEvent();
  const line = 'Public ticket sales also stop at this date. An operator can still issue complimentary tickets.';
  ticketing.provider = 'stripe';
  const view = render(page());
  expect(screen.getByLabelText('Registration closes')).toHaveAccessibleDescription(line);
  view.unmount();
  ticketing.provider = 'manual';
  render(page());
  expect(screen.queryByText(line)).toBeNull();
});

describe('AdminEventSettings: the register button link on a site that sells with Stripe', () => {
  beforeEach(() => {
    tier = 'operator'; source = 'live'; features = {}; ticketing.provider = 'stripe';
    callMock.mockReset().mockResolvedValue({});
  });
  afterEach(() => { ticketing.provider = 'manual'; });
  const field = () => screen.getByLabelText(/^Register button link/);
  const sent = () => callMock.mock.calls.find(([name]) => name === 'updateEventConfig')[1].event.changes.registration;

  it('is the choice itself, also after the site used another place before', async () => {
    const link = 'https://register.example.test/event';
    for (const [stored, shown, typed, changes] of [
      [{ registerAt: 'site' }, '', link, { registerAt: 'link', externalUrl: link }],
      [{ registerAt: 'none', externalUrl: 'https://old.example.test/' }, '', link, { registerAt: 'link', externalUrl: link }],
      [{ externalUrl: link }, link, '', { registerAt: 'none', externalUrl: null }],
    ]) {
      callMock.mockClear();
      eventConfig = storedEvent({ registration: stored });
      const { unmount } = render(page());
      expect(screen.queryByLabelText('Where people register')).toBeNull();
      expect(field()).toHaveValue(shown);
      fireEvent.change(field(), { target: { value: typed } });
      expect(field()).toHaveValue(typed);
      fireEvent.click(within(saveBar()).getByRole('button', { name: /Save/ }));
      await waitFor(() => expect(sent()).toEqual(changes));
      unmount();
    }
  });
});

describe('AdminEventSettings: an event day with day tickets moves', () => {
  beforeEach(() => {
    tier = 'operator'; source = 'live'; features = {}; ticketing.provider = 'stripe';
    eventConfig = storedEvent();
    callMock.mockReset().mockImplementation(async (name) => (name === 'ticketingCommerceAdmin' ? { count: 12 } : {}));
  });
  afterEach(() => { ticketing.provider = 'manual'; });
  const move = (date) => fireEvent.change(screen.getByLabelText('Day 1 date'), { target: { value: date } });

  it('names the tickets before the save, and offers an email to their holders after it', async () => {
    render(page());
    expect(callMock).not.toHaveBeenCalled();
    move('2027-06-04');
    await screen.findByText(/^12 day tickets for this day will move to Friday, June 4, 2027 when you save\./);
    expect(callMock).toHaveBeenCalledWith('ticketingCommerceAdmin', { action: 'dayTickets', dayId: 'day-1' });
    expect(screen.queryByRole('link', { name: 'Write to these ticket holders' })).toBeNull();
    fireEvent.click(within(saveBar()).getByRole('button', { name: /Save/ }));
    await screen.findByText(/^12 day tickets for this day moved from Thursday, May 13, 2027 to Friday, June 4, 2027\./);
    expect(screen.getByRole('link', { name: 'Write to these ticket holders' }).getAttribute('href')).toBe('/admin/announcements');
  });

  it('moves a day past another in one save; the count follows the day when the saved order comes back', async () => {
    const thursday = { id: 'day-1', label: 'Thursday', date: '2027-05-13', startTime: '09:00', endTime: '17:00' };
    const friday = { id: 'day-2', label: 'Friday', date: '2027-05-14', startTime: '09:00', endTime: '17:00' };
    eventConfig = storedEvent({ days: [thursday, friday], updatedAt: new Date('2026-12-05T20:00:00.000Z') });
    callMock.mockImplementation(async (name) => {
      if (name === 'ticketingCommerceAdmin') return { count: 12 };
      return name === 'updateEventConfig' ? { updatedAt: '2026-12-05T20:00:01.000Z' } : {};
    });
    const view = render(page());
    move('2027-05-15');
    await screen.findByText(/^12 day tickets for this day will move to Saturday, May 15, 2027 when you save\./);
    fireEvent.click(within(saveBar()).getByRole('button', { name: /Save/ }));
    await screen.findByText(/^12 day tickets for this day moved from Thursday, May 13, 2027 to Saturday, May 15, 2027\./);
    // The page sends the days in date order, as the server stores them: the moved day is now Day 2.
    expect(callMock.mock.calls.find(([name]) => name === 'updateEventConfig')[1].event.changes.days.map((day) => day.id)).toEqual(['day-2', 'day-1']);
    expect(screen.getByLabelText('Day 1 date')).toHaveValue('2027-05-14');
    expect(screen.getByLabelText('Day 2 date')).toHaveValue('2027-05-15');
    eventConfig = storedEvent({ days: [friday, { ...thursday, date: '2027-05-15' }], updatedAt: new Date('2026-12-05T20:00:01.000Z') });
    view.rerender(page());
    expect(screen.getByLabelText('Day 1 date')).toHaveValue('2027-05-14');
    expect(screen.getAllByText(/^12 day tickets for this day moved from Thursday, May 13, 2027 to Saturday, May 15, 2027\./)).toHaveLength(1);
    expect(saveBar()).toBeNull();
  });

  it('shows the rows in the order it sent, so a refusal names the row it means', async () => {
    // An evening listed first, the day before a main day that runs to 19:00.
    const evening = { id: 'day-1', label: 'Evening', date: '2027-05-12', startTime: '18:00', endTime: '21:00' };
    const main = { id: 'day-2', label: 'Main day', date: '2027-05-13', startTime: '09:00', endTime: '19:00' };
    eventConfig = storedEvent({ days: [evening, main] });
    const refusal = 'Day 2 starts before Day 1 ends on the same date. Start it at 7:00 PM or later, or give it a later date.';
    callMock.mockImplementation(async (name) => {
      if (name !== 'updateEventConfig') return { count: 0 };
      throw new AdminApiError({ code: 'bad-request', status: 400, message: `Invalid event: days[1].startTime: ${refusal}` });
    });
    render(page());
    // The evening moves to the main day's date: in date order it comes second, and it overlaps.
    move('2027-05-13');
    fireEvent.click(within(saveBar()).getByRole('button', { name: /Save/ }));
    expect(callMock.mock.calls.find(([name]) => name === 'updateEventConfig')[1].event.changes.days.map((day) => day.id)).toEqual(['day-2', 'day-1']);
    await waitFor(() => expect(screen.getByLabelText('Day 2 start')).toHaveAccessibleDescription(expect.stringContaining(refusal)));
    // Day 2 is the evening the refusal names.
    expect(screen.getByLabelText('Day 2 start')).toHaveValue('18:00');
    expect(screen.getByLabelText('Day 1 start')).not.toHaveAccessibleDescription(expect.stringContaining(refusal));
  });

  it('keeps the saved order and the next save clean when the listener answers before the save', async () => {
    const thursday = { id: 'day-1', label: 'Thursday', date: '2027-05-13', startTime: '09:00', endTime: '17:00' };
    const friday = { id: 'day-2', label: 'Friday', date: '2027-05-14', startTime: '09:00', endTime: '17:00' };
    eventConfig = storedEvent({ days: [thursday, friday], updatedAt: new Date('2026-12-05T20:00:00.000Z') });
    let reply;
    callMock.mockImplementation((name) => (name === 'updateEventConfig'
      ? new Promise((resolve) => { reply = resolve; })
      : Promise.resolve(name === 'ticketingCommerceAdmin' ? { count: 0 } : {})));
    const view = render(page());
    move('2027-05-15');
    fireEvent.click(within(saveBar()).getByRole('button', { name: /Save/ }));
    const moved = { ...thursday, date: '2027-05-15' };
    eventConfig = storedEvent({ days: [friday, moved], updatedAt: new Date('2026-12-05T20:00:01.000Z') });
    view.rerender(page());
    await act(async () => reply({ updatedAt: '2026-12-05T20:00:01.000Z' }));
    expect(screen.getByLabelText('Day 1 date')).toHaveValue('2027-05-14');
    expect(saveBar()).toBeNull();
    // The next day edit expects the stored order, so the server finds no conflict.
    fireEvent.change(screen.getByLabelText('Day 2 date'), { target: { value: '2027-05-16' } });
    fireEvent.click(within(saveBar()).getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(callMock.mock.calls.filter(([name]) => name === 'updateEventConfig')).toHaveLength(2));
    const second = callMock.mock.calls.filter(([name]) => name === 'updateEventConfig')[1][1].event;
    expect(second.expected.days.map((day) => [day.id, day.date])).toEqual([['day-2', '2027-05-14'], ['day-1', '2027-05-15']]);
    expect(second.changes.days.map((day) => [day.id, day.date])).toEqual([['day-2', '2027-05-14'], ['day-1', '2027-05-16']]);
  });

  it('says nothing for a day without day tickets, or on a site that does not sell with Stripe', async () => {
    callMock.mockResolvedValue({ count: 0 });
    const view = render(page());
    move('2027-06-04');
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/will move to/)).toBeNull();
    view.unmount();
    ticketing.provider = 'manual';
    render(page());
    move('2027-06-04');
    expect(callMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the page and its edits when a year has five digits', () => {
    render(page());
    move('20277-06-04');
    expect(screen.getByLabelText('Day 1 date').value).toBe('20277-06-04');
    expect(callMock).not.toHaveBeenCalled();
  });

  it('still warns when the tickets cannot be counted', async () => {
    callMock.mockRejectedValue(new Error('offline'));
    render(page());
    move('2027-06-04');
    expect(await screen.findByText(/^Every day ticket for this day will move/)).toBeTruthy();
  });
});

describe('languages', () => {
  const offer = () => screen.getByRole('checkbox', { name: 'Offer the site in Spanish too' });
  const newVisitor = () => screen.queryByLabelText('Language for a new visitor');
  const sent = () => callMock.mock.calls.find(([name]) => name === 'updateEventConfig')?.[1].event;
  const both = (language) => ({ default: language, available: ['en', 'es'] });

  beforeEach(() => {
    vi.useRealTimers();
    features = {};
    tier = 'admin';
    source = 'live';
    eventConfig = storedEvent();
    callMock.mockReset().mockResolvedValue({});
  });
  afterEach(() => { features = {}; });

  it('is off on a site with no setting, and an unrelated save leaves it out', async () => {
    render(page());
    expect(offer()).not.toBeChecked();
    expect(newVisitor()).toBeNull();
    fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'New name' } });
    save();
    await waitFor(() => expect(sent()).toEqual({ changes: { name: 'New name' }, expected: { name: 'Example Summit' } }));
  });

  it('turns Spanish on with the whole setting, on a conference and on an organization site', async () => {
    for (const events of [false, true]) {
      features = { events };
      callMock.mockClear();
      const view = render(page());
      fireEvent.click(offer());
      expect(newVisitor()).toHaveValue('en');
      expect(within(saveBar()).getByText('1 unsaved change')).toBeInTheDocument();
      save();
      await waitFor(() => expect(sent()).toEqual({ changes: { contentLanguages: both('en') }, expected: { contentLanguages: null } }));
      view.unmount();
    }
  });

  it('sends both parts, and expects both, when only the first language changes', async () => {
    eventConfig = storedEvent({ contentLanguages: both('en') });
    render(page());
    fireEvent.change(newVisitor(), { target: { value: 'es' } });
    save();
    await waitFor(() => expect(sent()).toEqual({
      changes: { contentLanguages: both('es') },
      expected: { contentLanguages: { ...both('en'), $present: true } },
    }));
  });

  it('goes back to English when Spanish is turned off, and changes nothing else', async () => {
    eventConfig = storedEvent({ contentLanguages: both('es') });
    render(page());
    fireEvent.click(offer());
    expect(newVisitor()).toBeNull();
    save();
    await waitFor(() => expect(sent().changes).toEqual({ contentLanguages: { default: 'en', available: ['en'] } }));
  });

  it('ties a refused language setting to its checkbox', async () => {
    callMock.mockRejectedValue(new AdminApiError({
      code: 'settings-conflict', status: 409,
      message: 'contentLanguages.available: changed since you opened these settings.',
    }));
    render(page());
    fireEvent.click(offer());
    save();
    await waitFor(() => expect(offer()).toHaveAccessibleDescription(/changed since you opened these settings/));
    expect(offer()).toHaveAttribute('aria-invalid', 'true');
  });

  it('marks the checkbox when a change to the first language stops turning Spanish off', async () => {
    eventConfig = storedEvent({ contentLanguages: both('en') });
    callMock.mockRejectedValue(new AdminApiError({
      code: 'settings-conflict', status: 409,
      message: 'contentLanguages.default: changed since you opened these settings.',
    }));
    render(page());
    fireEvent.click(offer());
    save();
    await waitFor(() => expect(offer()).toHaveAccessibleDescription(/Language for a new visitor: changed since you opened these settings/));
    expect(screen.queryByText(/^Default:/)).toBeNull();
    // With Spanish on again, the error is at its own field, once.
    fireEvent.click(offer());
    expect(offer()).not.toHaveAttribute('aria-invalid');
    expect(newVisitor()).toHaveAccessibleDescription(/Language for a new visitor: changed since/);
  });

  it('takes a live change to the setting whole when it is not edited here', () => {
    const view = render(page());
    eventConfig = storedEvent({ contentLanguages: both('es') });
    view.rerender(page());
    expect(offer()).toBeChecked();
    expect(newVisitor()).toHaveValue('es');
    expect(saveBar()).toBeNull();
  });
});
