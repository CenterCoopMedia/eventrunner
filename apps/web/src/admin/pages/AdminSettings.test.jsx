// Settings surfaces (issue #14 done-when: "admin settings surfaces round-trip
// config edits"). Each form reads current values from the runtime config
// contexts, posts to its own endpoint, surfaces per-field server validation
// errors, and reflects the saved state when the config listener reports it
// back — no reload, nothing optimistic.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { KNOWN_FEATURE_KEYS } from 'shared/config';

// This file mounts the full settings surfaces — the admin chunk pulls in
// the whole public app for the branding preview, and the config, session,
// and speaker editors each render their own real forms on top of it. On an
// idle machine that first render clears the stock 5s budgets comfortably;
// under a loaded parallel run (#230) it can outrun both vitest's per-test
// timeout and Testing Library's default wait timeout before the gate even
// finishes checking access, failing the file's first test for load, not for
// a defect. Both budgets are widened for this file only — no editor
// behavior changes; a fast run still finishes in well under the new budget.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });
configure({ asyncUtilTimeout: 20_000 });

// EventConfigProvider's one seam to Firestore: capture each config doc's
// callback so a test can push a live doc the way onSnapshot would.
const configSubscriptions = new Map();
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext) => {
    configSubscriptions.set(docId, onNext);
    return () => configSubscriptions.delete(docId);
  },
}));
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));
const adminSubscriptions = new Map();
const adminSubscriptionErrors = new Map();
// A test that needs the session lists still loading turns this off; the
// first snapshot then arrives only when the test pushes it.
let deliverFirstAdminSnapshot = true;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    adminSubscriptions.set(name, onNext);
    adminSubscriptionErrors.set(name, onError);
    if (deliverFirstAdminSnapshot) onNext([]);
    return () => adminSubscriptions.delete(name);
  },
  // A one-document read, as the collection it lives in.
  subscribeAdminDoc: (path, onNext, onError) => {
    const [name, id] = path.split('/');
    adminSubscriptions.set(name, (docs) => onNext(docs.find((doc) => doc.id === id) ?? null));
    adminSubscriptionErrors.set(name, onError);
    if (deliverFirstAdminSnapshot) onNext(null);
    return () => adminSubscriptions.delete(name);
  },
}));
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {},
  onAuthStateChanged: (_auth, next) => {
    next({ uid: 'admin-1', email: 'admin@example.org', getIdToken: async () => 'id-token' });
    return () => {};
  },
  signInWithCustomToken: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
}));
// The tier probe (issue #186): the admin_logs read succeeds for an operator
// and is refused for staff; the drafts probe succeeds for both.
let operatorProbeShouldSucceed = true;
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ name })),
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn((ref) => ref),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn((ref) => (ref?.name === 'admin_logs' && !operatorProbeShouldSucceed
    ? Promise.reject(new Error('permission denied'))
    : Promise.resolve({ docs: [], metadata: { fromCache: false } }))),
}));
afterEach(() => {
  operatorProbeShouldSucceed = true;
  deliverFirstAdminSnapshot = true;
});

import App from '../../App.jsx';
import { waitForListener } from '../testListeners.js';
import { getByLabelText, queryByLabelText } from '../../test/labelQueries.js';

const LIVE_EVENT = {
  name: 'Community Media Summit',
  shortName: 'CMS26',
  tagline: 'Two days of practical craft.',
  timezone: 'America/New_York',
  days: [
    { id: 'day-1', label: 'Day one', date: '2026-10-15', startTime: '09:00', endTime: '17:00' },
  ],
  venue: { name: 'Riverside Hall', city: 'Springfield' },
  sender: { email: 'summit@example.org', name: 'Summit', domainVerified: true, domainVerifiedDomain: 'example.org' },
};

function okResponse(body = {}) {
  return { ok: true, status: 200, json: async () => body };
}
function errorResponse(status, code, message) {
  return { ok: false, status, json: async () => ({ error: { code, message } }) };
}
function bodyOf(callIndex) {
  return JSON.parse(fetch.mock.calls[callIndex][1].body);
}

/**
 * A save refused for a marked field puts the focus on the linked summary at
 * the top; its first link (document order) puts the keyboard on the field.
 */
async function expectRefusalLeadsTo(control) {
  await waitFor(() => expect(document.activeElement).toHaveClass('admin-form-errors'));
  fireEvent.click(within(document.activeElement).getAllByRole('button')[0]);
  expect(document.activeElement).toBe(control);
}

/** Let an add control's focus move (after React draws the new row) land. */
async function settleFocus() {
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
}

/** An edit, so the save bar shows and a stored value can go to the server. */
function editEventName() {
  fireEvent.change(getByLabelText('Event name'), { target: { value: 'Edited name' } });
}

/** Save changes, in the bar an edit raises on a settings page. */
function saveEventSettings() {
  fireEvent.click(within(screen.getByRole('region', { name: 'Unsaved changes' })).getByRole('button', { name: 'Save changes' }));
}

async function renderAt(path) {
  const result = render(
    <MemoryRouter
      initialEntries={[path]}
    >
      <App />
    </MemoryRouter>,
  );
  // Three waits, not one: the lazy admin chunk, the admin probe the gate
  // holds on (AdminGate renders "Checking your access…" until it answers),
  // and the route's own chunk — /admin/settings is deferred too, so the
  // form itself arrives after the area around it. Waiting only for the
  // chunk lets an assertion run while the gate is still checking, which is
  // a flake under load, not a bug.
  //
  // This explicit timeout OVERRIDES the file's configured asyncUtilTimeout
  // (#230) — an explicit `waitFor` timeout always wins over the configured
  // default in Testing Library — so it has to carry the same widened
  // budget itself rather than lean on the file-level config.
  await waitFor(
    () => {
      expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Loading event settings…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Loading badges…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    },
    // The admin chunk now pulls the whole public app in with it (the theme
    // editor's frame renders real pages), so the first mount in a file can
    // outrun the default budget on a loaded machine.
    { timeout: 20_000 },
  );
  if (path === '/admin/features') await screen.findByRole('heading', { name: 'Features' });
  return result;
}

/** Push a runtime config doc through the provider's listener. */
async function pushConfig(docId, data) {
  await waitFor(() => expect(configSubscriptions.has(docId)).toBe(true));
  act(() => configSubscriptions.get(docId)(data));

  if (docId === 'event' && queryByLabelText('Event name')) {
    await waitFor(() => expect(getByLabelText('Event name')).toHaveValue(data.name ?? ''));
    return;
  }
  if (docId === 'features') {
    const visibleFlag = Object.keys(data).find((flag) => document.querySelector(`input[name="${flag}"]`));
    if (visibleFlag) {
      await waitFor(() =>
        data[visibleFlag]
          ? expect(document.querySelector(`input[name="${visibleFlag}"]`)).toBeChecked()
          : expect(document.querySelector(`input[name="${visibleFlag}"]`)).not.toBeChecked(),
      );
    }
    return;
  }
  if (docId === 'badges' && queryByLabelText('Category 1 label')) {
    await waitFor(() =>
      expect(getByLabelText('Category 1 label')).toHaveValue(
        data.categories?.[0]?.label ?? '',
      ),
    );
  }
}

beforeEach(() => {
  configSubscriptions.clear();
  adminSubscriptions.clear();
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('event settings', () => {
  it('keeps edits made during saving without calling the newer values saved', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    let finish;
    fetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.change(getByLabelText('Event name'), { target: { value: 'Submitted name' } });
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fireEvent.change(getByLabelText('Event name'), { target: { value: 'New unsaved name' } });
    await act(async () => finish(okResponse({ docPath: 'config/event' })));
    expect(getByLabelText('Event name')).toHaveValue('New unsaved name');
    expect(screen.queryByText('Saved. The site picks the change up live.')).not.toBeInTheDocument();
    expect(bodyOf(0).event.changes.name).toBe('Submitted name');
  });
  it('organizes the settings into named groups without moving fields out of their save form', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);

    const section = (name) => screen.getByRole('region', { name });
    expect(within(section('Basics')).getByLabelText('Event name')).toHaveValue(LIVE_EVENT.name);
    expect(within(section('Days and tracks')).getByLabelText('Day 1 date')).toHaveValue('2026-10-15');
    expect(within(section('Days and tracks')).getByRole('button', { name: 'Add track' })).toBeInTheDocument();
    expect(within(section('Venue and rooms')).getByLabelText('Venue name')).toHaveValue('Riverside Hall');
    expect(within(section('Registration')).getByLabelText('Registration goal')).toBeInTheDocument();
    expect(within(section('Going public')).getByRole('button', { name: 'Add milestone' })).toBeInTheDocument();
    expect(within(section('Email and contacts')).getByLabelText('Help email')).toBeInTheDocument();
    for (const label of ['Search description', 'Social hashtag']) {
      expect(within(section('Search and sharing')).getByLabelText(label)).toBeInTheDocument();
    }
    expect(within(section('Speaker resources')).getByLabelText('Slide template link')).toBeInTheDocument();
    // The index names every section, in page order.
    const index = screen.getByRole('navigation', { name: 'Event settings sections' });
    expect(within(index).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Basics', 'Languages', 'Days and tracks', 'Venue and rooms', 'Registration', 'Going public',
      'Home page', 'Email and contacts', 'Search and sharing', 'Speaker resources',
    ]);
    const form = getByLabelText('Event name').form;
    for (const input of document.querySelectorAll('input, select, textarea')) {
      if (input.closest('.admin-settings-work')) expect(input.form).toBe(form);
    }
  });

  it('renders the live config and round-trips an edit through updateEventConfig', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);

    // Current values come from the runtime config, not the build snapshot.
    expect(getByLabelText('Event name')).toHaveValue('Community Media Summit');
    expect(getByLabelText('Day 1 date')).toHaveValue('2026-10-15');
    expect(getByLabelText('Venue name')).toHaveValue('Riverside Hall');

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.change(getByLabelText('Event name'), {
      target: { value: 'Community Media Summit 2027' },
    });
    saveEventSettings();

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/updateEventConfig$/);
    expect(bodyOf(0).event).toEqual({
      changes: { name: 'Community Media Summit 2027' },
      expected: { name: LIVE_EVENT.name },
    });

    expect(await screen.findByText(/picks the change up live/i)).toBeInTheDocument();
    // The whole settings page — three forms, every panel — renders twice
    // here, and this one asserts against all of it. It runs close to the
    // 5s default on a loaded machine, so it states its own budget rather
    // than failing as a flake somebody has to re-run to understand.
  }, 20000);

  it('round-trips and clears the optional speaker slide template without replacing other config', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      speakerResources: {
        slideTemplate: {
          label: 'Presentation template',
          url: 'https://slides.example.org/old',
        },
      },
    });

    expect(getByLabelText('Link text')).toHaveValue('Presentation template');
    expect(getByLabelText('Slide template link')).toHaveValue('https://slides.example.org/old');

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.change(getByLabelText('Slide template link'), {
      target: { value: 'https://slides.example.org/current' },
    });
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.speakerResources).toEqual({
      slideTemplate: {
        url: 'https://slides.example.org/current',
      },
    });

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.change(getByLabelText('Link text'), { target: { value: '' } });
    fireEvent.change(getByLabelText('Slide template link'), { target: { value: '' } });
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).event.changes.speakerResources).toEqual({ slideTemplate: null });
  }, 20000);

  it('lets a staff admin save the content and leaves the sender out, shown read-only (issue 186)', async () => {
    operatorProbeShouldSucceed = false;
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);

    // Staff can read the sender details. The from address is text for every role.
    for (const label of ['Sender name', 'Replies go to']) {
      expect(getByLabelText(label)).toHaveAttribute('readonly');
    }
    expect(screen.getByText('summit@example.org')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Sender email' })).toBeNull();
    expect(screen.getByText(/To send from a different address, contact us\./)).toBeInTheDocument();

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.change(getByLabelText('Event name'), {
      target: { value: 'Community Media Summit 2027' },
    });
    saveEventSettings();

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const payload = bodyOf(0).event.changes;
    expect(payload.name).toBe('Community Media Summit 2027');
    expect(payload).toEqual({ name: 'Community Media Summit 2027' });
    expect(await screen.findByText(/picks the change up live/i)).toBeInTheDocument();
  }, 20000);

  it('shows the from address as text and lets an operator edit only the sender name and reply-to', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    expect(screen.getByText('summit@example.org')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Sender email' })).toBeNull();
    expect(screen.getByText(/To send from a different address, contact us\./)).toBeInTheDocument();
    expect(getByLabelText('Sender name')).not.toHaveAttribute('readonly');
    expect(getByLabelText('Replies go to')).not.toHaveAttribute('readonly');
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.change(getByLabelText('Sender name'), { target: { value: 'The Summit desk' } });
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.sender).toEqual({ name: 'The Summit desk' });
  }, 20000);

  // The event's concurrent tracks (design brief §4.6): a letter and a name,
  // set here once, so a session names a line by its letter alone.
  it('edits the track list and sends it with the event', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', { ...LIVE_EVENT, tracks: [{ letter: 'A', name: 'Practice' }] });

    expect(getByLabelText('Track 1 letter')).toHaveValue('A');
    expect(getByLabelText('Track 1 name')).toHaveValue('Practice');

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add track' }));
    // A letter is sent as a capital, whatever case it was typed in.
    fireEvent.change(getByLabelText('Track 2 letter'), { target: { value: 'b' } });
    fireEvent.change(getByLabelText('Track 2 name'), {
      target: { value: 'Sustainability' },
    });
    saveEventSettings();

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.tracks).toEqual([
      { letter: 'A', name: 'Practice' },
      { letter: 'B', name: 'Sustainability' },
    ]);
  });

  // Issue #475: the time zone is chosen from a searchable list, and the
  // save still sends the IANA name.
  it('chooses the time zone from the list by keyboard and saves the IANA name', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    const zone = screen.getByRole('combobox', { name: 'Time zone' });
    expect(zone.value).toMatch(/^New York \(Eastern Time, UTC−0[45]:00\)$/);
    expect(queryByLabelText('Timezone')).toBeNull();

    fireEvent.focus(zone);
    fireEvent.change(zone, { target: { value: 'los angeles' } });
    fireEvent.keyDown(zone, { key: 'Enter' });
    // Enter answered the list; nothing was sent.
    expect(fetch).not.toHaveBeenCalled();
    expect(zone.value).toMatch(/^Los Angeles \(Pacific Time, UTC−0[78]:00\)$/);

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.timezone).toBe('America/Los_Angeles');
  });

  // Issue #475: a new day gets its id from the form, the saved day keeps
  // its own, and a refused save tried again sends the same ids.
  it('gives a new day an id, keeps the saved one, and resends the same id after a refusal', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    expect(queryByLabelText('Day 1 id')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add day' }));
    fireEvent.change(getByLabelText('Day 2 label'), { target: { value: 'Day two' } });
    fireEvent.change(getByLabelText('Day 2 date'), { target: { value: '2026-10-16' } });
    fireEvent.change(getByLabelText('Day 2 start'), { target: { value: '09:00' } });
    fireEvent.change(getByLabelText('Day 2 end'), { target: { value: '16:00' } });

    fetch.mockResolvedValueOnce(errorResponse(400, 'bad-request', 'name: must be a nonempty string'));
    saveEventSettings();
    await screen.findByRole('alert');
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

    const expected = [
      LIVE_EVENT.days[0],
      { id: 'day-2', label: 'Day two', date: '2026-10-16', startTime: '09:00', endTime: '16:00' },
    ];
    expect(bodyOf(0).event.changes.days).toEqual(expected);
    expect(bodyOf(1).event.changes.days).toEqual(expected);
  });

  it('states what removing a day does to the sessions on it before it goes', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    await waitForListener(adminSubscriptions, 'cmsSchedule');
    act(() => adminSubscriptions.get('cmsSchedule')([{ id: 's1', title: 'Opening plenary', dayId: 'day-1' }]));
    await waitForListener(adminSubscriptions, 'cmsSchedule_drafts');
    act(() => adminSubscriptions.get('cmsSchedule_drafts')([{ id: 's2', title: 'Draft workshop', dayId: 'day-1' }]));

    const day = screen.getByRole('listitem', { name: /Day 1/ });
    expect(within(day).getByText('Used by 2 sessions: Opening plenary and Draft workshop.')).toBeInTheDocument();
    fireEvent.click(within(day).getByRole('button', { name: 'Remove day 1, Day one' }));
    const warning = within(day).getByRole('group', { name: 'Remove day 1?' });
    expect(warning).toHaveTextContent('2 sessions use this day.');
    fireEvent.click(within(warning).getByRole('button', { name: 'Keep day 1' }));
    expect(getByLabelText('Day 1 date')).toHaveValue('2026-10-15');
    // Kept, so nothing is waiting to be saved.
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
  });

  // Codex review on #527: a new day id and a removal are judged against the
  // sessions, so both wait until both session lists have arrived, and wait
  // again while a listener is failing and retrying.
  it('holds add and remove until both session lists have arrived, and again after a listener error', async () => {
    deliverFirstAdminSnapshot = false;
    await renderAt('/admin/settings');
    await pushConfig('event', { ...LIVE_EVENT, tracks: [{ letter: 'A', name: 'Practice' }] });
    const addDay = () => screen.getByRole('button', { name: 'Add day' });
    const addTrack = () => screen.getByRole('button', { name: 'Add track' });
    expect(addDay()).toHaveAttribute('aria-disabled', 'true');
    expect(addTrack()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(addDay());
    expect(queryByLabelText('Day 2 label')).toBeNull();

    // The live list alone is not enough: a draft may still name day-2.
    await waitForListener(adminSubscriptions, 'cmsSchedule');
    act(() => adminSubscriptions.get('cmsSchedule')([]));
    expect(addDay()).toHaveAttribute('aria-disabled', 'true');
    await waitForListener(adminSubscriptions, 'cmsSchedule_drafts');
    act(() => adminSubscriptions.get('cmsSchedule_drafts')([{ id: 'd1', title: 'Draft talk', dayId: 'day-2' }]));
    expect(addDay()).not.toHaveAttribute('aria-disabled');

    // A failing listener is retrying, so its last list may be stale.
    act(() => adminSubscriptionErrors.get('cmsSchedule_drafts')(new Error('unavailable')));
    expect(addDay()).toHaveAttribute('aria-disabled', 'true');
    await waitForListener(adminSubscriptions, 'cmsSchedule_drafts');
    act(() => adminSubscriptions.get('cmsSchedule_drafts')([{ id: 'd1', title: 'Draft talk', dayId: 'day-2' }]));
    fireEvent.click(addDay());
    // day-2 is still named by the draft, so the new day skips it.
    fireEvent.change(getByLabelText('Day 2 date'), { target: { value: '2026-10-16' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.days.map((day) => day.id)).toEqual(['day-1', 'day-3']);
  });

  // Codex review on #527: a letter typed while a save is running is not
  // what the save stored, so it must not become the letter sessions point at.
  it('keeps the saved letter as the one sent when the letter changes during the save', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', { ...LIVE_EVENT, tracks: [{ letter: 'A', name: 'Practice' }] });
    await waitForListener(adminSubscriptions, 'cmsSchedule');
    act(() => adminSubscriptions.get('cmsSchedule')([{ id: 's1', title: 'Data desk', track: 'A' }]));

    let finish;
    fetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.change(getByLabelText('Track 1 name'), { target: { value: 'Practice room' } });
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fireEvent.change(getByLabelText('Track 1 letter'), { target: { value: 'Z' } });
    await act(async () => { finish(okResponse({ docPath: 'config/event' })); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).not.toHaveAttribute('aria-disabled'));
    expect(screen.queryByText(/picks the change up live/i)).not.toBeInTheDocument();

    // The save stored A, and the session still uses A, so the field still
    // warns that changing the letter leaves the session without a track.
    expect(getByLabelText('Track 1 letter')).toHaveAccessibleDescription(
      expect.stringContaining('1 session uses letter A.'),
    );
  });

  it('edits venue places and one-way movements', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      venue: {
        ...LIVE_EVENT.venue,
        places: [
          { id: 'main-hall', name: 'Main hall' },
          { id: 'studio', name: 'Studio', floor: '2' },
        ],
        movements: [{ from: 'main-hall', to: 'studio', walkingMinutes: 0 }],
      },
    });
    expect(getByLabelText('Place 1 id')).toHaveValue('main-hall');
    expect(getByLabelText('Movement 1 walking minutes')).toHaveValue(0);

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.change(getByLabelText('Place 2 name'), {
      target: { value: 'Editing studio' },
    });
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const venue = bodyOf(0).event.changes.venue;
    expect(venue.places[1]).toEqual({ id: 'studio', name: 'Editing studio', floor: '2' });
    expect(venue).not.toHaveProperty('movements');

    // The save ended the check: a new empty row waits for the next save.
    await screen.findByText('Saved. The site picks the change up live.');
    fireEvent.click(screen.getByRole('button', { name: 'Add place' }));
    expect(getByLabelText('Place 3 name')).not.toHaveAttribute('aria-invalid', 'true');
    saveEventSettings();
    await waitFor(() => expect(getByLabelText('Place 3 name')).toHaveAttribute('aria-invalid', 'true'));
  });

  it('sends the venue map, its alt text, and a marker as numbers', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      venue: {
        ...LIVE_EVENT.venue,
        places: [{ id: 'main-hall', name: 'Main hall' }],
        movements: [],
        map: { image: 'cms-images/a/plan.png', alt: 'A plan.', markers: [] },
      },
    });
    expect(getByLabelText('Map alt text')).toHaveValue('A plan.');

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add marker' }));
    fireEvent.change(getByLabelText('Marker 1 room'), {
      target: { value: 'main-hall' },
    });
    fireEvent.change(getByLabelText('Marker 1 across (%)'), { target: { value: '25' } });
    fireEvent.change(getByLabelText('Marker 1 down (%)'), { target: { value: '75' } });
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // Percentages go over the wire as numbers, which is what the shared
    // validator and the public renderer both expect.
    // A map edit goes whole, with the whole stored map expected.
    expect(bodyOf(0).event.changes.venue.map).toMatchObject({
      image: 'cms-images/a/plan.png',
      alt: 'A plan.',
      markers: [{ placeId: 'main-hall', x: 25, y: 75 }],
    });
    expect(bodyOf(0).event.expected.venue.map).toMatchObject({
      image: 'cms-images/a/plan.png',
      alt: 'A plan.',
      markers: [],
      $present: true,
    });
  });

  it('refuses a map save at submit without ever disabling the button', async () => {
    // Issue #219: the map's fields do NOT join the set that disables "Save
    // event settings". A save is attempted, refused, and the person is put
    // in front of the field that refused it — from the keyboard, which is
    // the only way some people reach that button at all.
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      venue: {
        ...LIVE_EVENT.venue,
        places: [{ id: 'main-hall', name: 'Main hall' }],
        movements: [],
        map: { image: 'cms-images/a/plan.png', alt: 'A plan.', markers: [] },
      },
    });

    fireEvent.change(getByLabelText('Map alt text'), { target: { value: '  ' } });
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeEnabled();
    save.focus();
    fireEvent.click(save);

    const alt = getByLabelText('Map alt text');
    await expectRefusalLeadsTo(alt);
    expect(alt).toHaveAttribute('aria-invalid', 'true');
    expect(alt).toHaveAccessibleDescription(/alt text saying what the map shows/i);
    // Nothing was sent.
    expect(fetch).not.toHaveBeenCalled();

    // A blank coordinate is refused the same way rather than becoming 0.
    fireEvent.change(alt, { target: { value: 'A plan.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add marker' }));
    fireEvent.change(getByLabelText('Marker 1 room'), {
      target: { value: 'main-hall' },
    });
    fireEvent.change(getByLabelText('Marker 1 across (%)'), { target: { value: '' } });
    saveEventSettings();
    const across = getByLabelText('Marker 1 across (%)');
    await waitFor(() => expect(across).toHaveAttribute('aria-invalid', 'true'));
    expect(fetch).not.toHaveBeenCalled();

    // Fixed, and the same button now saves.
    fireEvent.change(across, { target: { value: '40' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.venue.map.markers[0]).toEqual({
      placeId: 'main-hall',
      x: 40,
      y: 50,
    });
    // Three save attempts against the whole settings page, so it states its
    // own budget rather than failing as a flake on a busy machine.
  }, 20000);

  it('marks a blank place name only at submit and puts the keyboard on it', async () => {
    // A field says nothing while it is typed in. Save stays live and refuses here,
    // so the wrong payload never reaches the server.
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      venue: {
        ...LIVE_EVENT.venue,
        places: [{ id: 'main-hall', name: 'Main hall' }],
        movements: [],
      },
    });

    fireEvent.change(getByLabelText('Place 1 name'), { target: { value: '  ' } });
    expect(getByLabelText('Place 1 name')).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText(/Enter a place name/)).not.toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeEnabled();
    save.focus();
    fireEvent.click(save);

    const name = getByLabelText('Place 1 name');
    await expectRefusalLeadsTo(name);
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription(expect.stringContaining('Enter a place name.'));
    expect(fetch).not.toHaveBeenCalled();

    // Fixed, and the same control saves.
    fireEvent.change(name, { target: { value: 'Main hall stage' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.venue.places[0].name).toBe('Main hall stage');
  });

  it('refuses a stored movement whose endpoint names no place', async () => {
    // A document written before the place was renamed carries a route to a
    // room that no longer exists. Sending it back unchanged makes the server
    // refuse it; the form has to refuse it first and say which end is wrong.
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      venue: {
        ...LIVE_EVENT.venue,
        places: [
          { id: 'main-hall', name: 'Main hall' },
          { id: 'studio', name: 'Studio' },
        ],
        movements: [{ from: 'annexe', to: 'studio', walkingMinutes: 4 }],
      },
    });

    editEventName();
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeEnabled();
    save.focus();
    fireEvent.click(save);

    const from = getByLabelText('Movement 1 from');
    await expectRefusalLeadsTo(from);
    expect(from).toHaveAttribute('aria-invalid', 'true');
    expect(from).toHaveAccessibleDescription(expect.stringContaining('Select a defined place.'));
    expect(fetch).not.toHaveBeenCalled();

    fireEvent.change(from, { target: { value: 'main-hall' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.venue.movements[0].from).toBe('main-hall');
  });

  it('drops the server\u2019s rejection before the map\u2019s own refusal takes focus', async () => {
    // A save the SERVER refused leaves a summary and marks its fields. The
    // next save is refused LOCALLY, by the map, and returns before anything
    // is sent \u2014 so the old rejection has to go with it. It used to survive:
    // the summary went on stating a problem the person had already fixed,
    // and focus, which lands on the first marked field in the form, landed
    // on the corrected one rather than on the map field doing the refusing.
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      venue: {
        ...LIVE_EVENT.venue,
        places: [{ id: 'main-hall', name: 'Main hall' }],
        movements: [],
        map: { image: 'cms-images/a/plan.png', alt: 'A plan.', markers: [] },
      },
    });

    fetch.mockResolvedValueOnce(errorResponse(400, 'bad-request', 'name: must be a nonempty string'));
    fireEvent.change(getByLabelText('Event name'), { target: { value: '   ' } });
    saveEventSettings();
    await screen.findByRole('alert');
    expect(getByLabelText('Event name')).toHaveAttribute('aria-invalid', 'true');

    // Fix the name the server named, then break the map instead.
    fireEvent.change(getByLabelText('Event name'), { target: { value: 'Renamed summit' } });
    fireEvent.change(getByLabelText('Map alt text'), { target: { value: '  ' } });
    saveEventSettings();

    const alt = getByLabelText('Map alt text');
    await expectRefusalLeadsTo(alt);
    // The only alert left is the summary of the map's own refusal.
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByText('This was not saved')).not.toBeInTheDocument();
    expect(getByLabelText('Event name')).not.toHaveAttribute('aria-invalid');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('blocks removal when a live or draft revision uses a place', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      venue: {
        ...LIVE_EVENT.venue,
        places: [
          { id: 'main-hall', name: 'Main hall' },
          { id: 'studio', name: 'Studio' },
        ],
        movements: [],
      },
    });
    await waitForListener(adminSubscriptions, 'cmsSchedule', 'cmsSchedule_drafts');
    act(() => {
      adminSubscriptions.get('cmsSchedule')([
        { id: 'keynote', title: 'Opening keynote', placeId: 'main-hall' },
      ]);
      adminSubscriptions.get('cmsSchedule_drafts')([
        { id: 'keynote', title: 'Opening keynote', placeId: 'studio' },
      ]);
    });
    expect(screen.getByRole('button', { name: 'Remove Main hall' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove Studio' })).toBeDisabled();
    expect(screen.getAllByText(/Used by Opening keynote/)).toHaveLength(2);
  });

  it('removes dependent unsaved routes and moves focus to a surviving control', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      venue: {
        ...LIVE_EVENT.venue,
        places: [
          { id: 'main-hall', name: 'Main hall' },
          { id: 'studio', name: 'Studio' },
        ],
        movements: [{ from: 'main-hall', to: 'studio', walkingMinutes: 4 }],
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Main hall' }));
    // The page has other status regions (each date field has one), so find
    // this one by its words.
    expect((await screen.findByText(/1 unsaved route/)).closest('[role="status"]')).not.toBeNull();
    expect(queryByLabelText('Movement 1 from')).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Remove Studio' })).toHaveFocus(),
    );
  });

  it('says plainly that an event with one room needs no tracks', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', { ...LIVE_EVENT, tracks: [] });
    expect(screen.getByText('No tracks configured yet.')).toBeInTheDocument();
  });

  it('marks the offending track when the server rejects a letter', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', { ...LIVE_EVENT, tracks: [{ letter: 'A', name: 'Practice' }] });
    fetch.mockResolvedValueOnce(
      errorResponse(
        400,
        'bad-request',
        'tracks[0].letter: must be a single capital letter A-Z, got "AA"',
      ),
    );
    editEventName();
    saveEventSettings();

    await screen.findByRole('alert');
    expect(getByLabelText('Track 1 letter')).toHaveAttribute('aria-invalid', 'true');
  });

  it('reflects a saved change from the config listener without a reload', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    // The listener echo of a save landing from another surface updates the
    // rendered config (here: the job mark's short name in the docket).
    await pushConfig('event', { ...LIVE_EVENT, shortName: 'SUMMIT27' });
    expect(screen.getByText('SUMMIT27')).toBeInTheDocument();
  });

  it('shows the sender-domain verification state without offering to edit it', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    expect(screen.getByText('Sender domain verified')).toBeInTheDocument();
    expect(queryByLabelText(/domain verified/i)).toBeNull();
  });

  it('shows not verified when the recorded domain is missing or different', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    expect(screen.getByText('Sender domain verified')).toBeInTheDocument();
    await pushConfig('event', {
      ...LIVE_EVENT,
      sender: { email: 'summit@example.org', name: 'Summit', domainVerified: true },
    });
    expect(screen.getByText('Sender domain not verified')).toBeInTheDocument();
    await pushConfig('event', LIVE_EVENT);
    expect(screen.getByText('Sender domain verified')).toBeInTheDocument();
    await pushConfig('event', {
      ...LIVE_EVENT,
      sender: { ...LIVE_EVENT.sender, domainVerifiedDomain: 'other.example' },
    });
    expect(screen.getByText('Sender domain not verified')).toBeInTheDocument();
  });

  it('surfaces per-field server validation errors verbatim', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);

    fetch.mockResolvedValueOnce(
      errorResponse(
        400,
        'bad-request',
        'timezone: must be a valid IANA timezone (got "Mars/Olympus"); sender.replyTo: must be null or an email address',
      ),
    );
    editEventName();
    saveEventSettings();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Timezone: must be a valid IANA timezone (got "Mars/Olympus")');
    expect(alert).toHaveTextContent('Reply to: must be null or an email address');
    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveAttribute('aria-invalid', 'true');
    expect(getByLabelText('Replies go to')).toHaveAttribute('aria-invalid', 'true');
  });

  // THE REGISTRATION ACTION (M7 issue 8). Two fields drive one control the
  // site draws on the home lead and in the header, so both have to reach
  // the save, and both have to be able to say why the server refused them —
  // the URL field had no error binding at all before this issue.
  it('round-trips the registration action, and clears the label when it is emptied', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      registration: {
        opensAt: null,
        closesAt: null,
        externalUrl: 'https://register.example.org/summit',
        actionLabel: 'Get a ticket',
      },
    });

    expect(getByLabelText(/^Register button link/)).toHaveValue(
      'https://register.example.org/summit',
    );
    expect(getByLabelText(/^Register button says/)).toHaveValue('Get a ticket');

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.change(getByLabelText(/^Register button says/), { target: { value: '  ' } });
    saveEventSettings();

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const registration = bodyOf(0).event.changes.registration;
    expect(registration).not.toHaveProperty('externalUrl');
    // Emptied means "clear this", which is null — never a stored blank that
    // would draw a control with no words on it.
    expect(registration.actionLabel).toBeNull();
  });

  it('shows the place that an older site has, and sends a new choice alone', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    const place = getByLabelText('Where people register');
    expect(place).toHaveValue('none');
    expect(screen.queryByLabelText(/^Register button/)).toBeNull();

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.change(place, { target: { value: 'site' } });
    expect(screen.queryByLabelText(/^Register button link/)).toBeNull();
    expect(getByLabelText(/^Register button says/)).toBeInTheDocument();
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes).toEqual({ registration: { registerAt: 'site' } });
  });

  it('leaves the Owners\' email about requests off on an older site, and sends it when staff turn it on', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', { ...LIVE_EVENT, registration: { registerAt: 'site' } });
    const emails = getByLabelText('Email the Owners about new requests');
    expect(emails).not.toBeChecked();

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    fireEvent.click(emails);
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes).toEqual({ registration: { requestEmails: true } });
    fireEvent.change(getByLabelText('Where people register'), { target: { value: 'none' } });
    expect(screen.queryByLabelText('Email the Owners about new requests')).toBeNull();
  });

  it('marks the registration fields the server refused, each against its own control', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);

    fetch.mockResolvedValueOnce(
      errorResponse(
        400,
        'bad-request',
        'registration.externalUrl: must be null or an https:// URL, got "http://register.example.org"; ' +
          'registration.actionLabel: must be null or a nonempty string',
      ),
    );
    fireEvent.change(getByLabelText('Where people register'), { target: { value: 'link' } });
    fireEvent.change(getByLabelText(/^Register button link/), {
      target: { value: 'http://register.example.org' },
    });
    saveEventSettings();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('External url: must be null or an https:// URL');
    expect(getByLabelText(/^Register button link/)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(getByLabelText(/^Register button says/)).toHaveAttribute('aria-invalid', 'true');
    // A rejected save keeps what the operator typed, so they can correct it
    // rather than retype it.
    expect(getByLabelText(/^Register button link/)).toHaveValue(
      'http://register.example.org',
    );
  });

  it('refuses to lose a rejected save: the edited value stays in the form', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    fetch.mockResolvedValueOnce(errorResponse(400, 'bad-request', 'name: must be a nonempty string'));

    fireEvent.change(getByLabelText('Event name'), { target: { value: '   ' } });
    saveEventSettings();

    await screen.findByRole('alert');
    expect(getByLabelText('Event name')).toHaveValue('   ');
  });

  // THE SOCIAL ACCOUNTS (#231). The site footer and the email footer both
  // list config/event.social.handles, and this panel is the one place an
  // operator edits it.
  it('adds, edits, and removes social accounts, and sends them with the event', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      social: {
        hashtag: '#EventName',
        handles: [{ platform: 'Mastodon', url: 'https://example.org/@eventname' }],
      },
    });
    expect(getByLabelText('Social hashtag')).toHaveValue('#EventName');
    expect(getByLabelText('Account 1 service')).toHaveValue('Mastodon');
    expect(getByLabelText('Account 1 link')).toHaveValue('https://example.org/@eventname');

    fireEvent.change(getByLabelText('Account 1 handle'), { target: { value: '@eventname' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
    await settleFocus();
    fireEvent.change(getByLabelText('Account 2 service'), { target: { value: 'Video' } });
    fireEvent.change(getByLabelText('Account 2 link'), {
      target: { value: 'https://example.org/channel' },
    });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.social).toEqual({
      handles: [
        { platform: 'Mastodon', handle: '@eventname', url: 'https://example.org/@eventname' },
        { platform: 'Video', url: 'https://example.org/channel' },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove account 1' }));
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).event.changes.social.handles).toEqual([
      { platform: 'Video', url: 'https://example.org/channel' },
    ]);
  }, 20000);

  it('refuses a malformed social account at submit and puts the keyboard on it', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);

    fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
    await settleFocus();
    // A just-added row says nothing until a save is attempted.
    expect(getByLabelText('Account 1 service')).not.toHaveAttribute('aria-invalid');
    fireEvent.change(getByLabelText('Account 1 link'), {
      target: { value: 'javascript:alert(1)' },
    });
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeEnabled();
    save.focus();
    fireEvent.click(save);

    // Document order: the service field comes first, so it takes the focus.
    const service = getByLabelText('Account 1 service');
    await expectRefusalLeadsTo(service);
    expect(service).toHaveAttribute('aria-invalid', 'true');
    const link = getByLabelText('Account 1 link');
    expect(link).toHaveAttribute('aria-invalid', 'true');
    expect(link).toHaveAccessibleDescription(/Enter the full link, starting with https:\/\//);
    expect(fetch).not.toHaveBeenCalled();

    // The service is fixed; the link still refuses, and now takes the focus.
    fireEvent.change(service, { target: { value: 'Mastodon' } });
    expect(service).not.toHaveAttribute('aria-invalid');
    saveEventSettings();
    await expectRefusalLeadsTo(link);
    expect(fetch).not.toHaveBeenCalled();

    // Fixed, and the same control saves.
    fireEvent.change(link, { target: { value: 'https://example.org/@eventname' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.social.handles).toEqual([
      { platform: 'Mastodon', url: 'https://example.org/@eventname' },
    ]);
  }, 20000);

  // A link with no scheme is one the BROWSER calls invalid for a url field.
  // Without noValidate the browser answered it with its own bubble and fired
  // no submit, so the form's own check never ran and nothing was marked —
  // including other fields that were wrong beside it.
  it('marks a link with no scheme itself, because the browser does not answer first', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    const form = getByLabelText('Event name').closest('form');
    expect(form).toHaveAttribute('novalidate');

    fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
    await settleFocus();
    fireEvent.change(getByLabelText('Account 1 service'), { target: { value: 'Mastodon' } });
    const link = getByLabelText('Account 1 link');
    fireEvent.change(link, { target: { value: 'example.org/@eventname' } });
    // The field keeps its url type for the keyboard it brings up.
    expect(link).toHaveAttribute('type', 'url');
    saveEventSettings();

    await expectRefusalLeadsTo(link);
    expect(link).toHaveAttribute('aria-invalid', 'true');
    expect(link).toHaveAccessibleDescription(/Enter the full link/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends a malformed email address to the server, and marks the field it refuses', async () => {
    // The email fields have no check of their own in the form. With the
    // browser's check off, the server's refusal is the one that names them.
    await renderAt('/admin/settings');
    await pushConfig('event', { ...LIVE_EVENT, legal: { supportEmail: 'help@example.org' } });
    fireEvent.change(getByLabelText('Help email'), { target: { value: 'not an address' } });
    fetch.mockResolvedValueOnce(
      errorResponse(
        400,
        'bad-request',
        'legal.supportEmail: must be null or an email address, got "not an address"',
      ),
    );
    saveEventSettings();

    await screen.findByRole('alert');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(bodyOf(0).event.changes.legal.supportEmail).toBe('not an address');
    expect(getByLabelText('Help email')).toHaveAttribute('aria-invalid', 'true');
  });

  it('marks the social and legal fields the server refused, each against its own control', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', {
      ...LIVE_EVENT,
      legal: { operatorName: 'Example Trust', supportEmail: 'help@example.org' },
      social: { handles: [{ platform: 'Mastodon', url: 'https://example.org/@eventname' }] },
    });
    fetch.mockResolvedValueOnce(
      errorResponse(
        400,
        'bad-request',
        'social.handles[0].url: this Mastodon account is already listed; '
          + 'social.hashtag: must be null or one word with no spaces, got "a b"; '
          + 'legal.supportEmail: must be null or an email address, got "x"',
      ),
    );
    editEventName();
    saveEventSettings();

    await screen.findByRole('alert');
    expect(getByLabelText('Account 1 link')).toHaveAttribute('aria-invalid', 'true');
    expect(getByLabelText('Social hashtag')).toHaveAttribute('aria-invalid', 'true');
    expect(getByLabelText('Help email')).toHaveAttribute('aria-invalid', 'true');
    expect(getByLabelText('Account 1 service')).not.toHaveAttribute('aria-invalid');
  });
});

// Each form adopts the live values from its own document.
describe('per-document adoption', () => {
  it('features: a config/event doc arriving first does not freeze the form on snapshot flags', async () => {
    await renderAt('/admin/features');
    // config/event lands first — the aggregate source is now 'live' while
    // config/features has not been seen at all.
    await pushConfig('event', LIVE_EVENT);
    await pushConfig('features', { schedule: false, speakers: true });

    expect(screen.getByRole('switch', { name: 'Public schedule' })).not.toBeChecked();
    // The form took the live flags, so nothing is waiting to be saved.
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
  });

  it('event: a config/features doc arriving first does not freeze the form on snapshot values', async () => {
    await renderAt('/admin/settings');
    await pushConfig('features', { schedule: true });
    await pushConfig('event', LIVE_EVENT);
    expect(getByLabelText('Event name')).toHaveValue('Community Media Summit');
  });

  it('badges: a config/event doc arriving first does not freeze the form on an empty set', async () => {
    await renderAt('/admin/badges');
    await pushConfig('event', LIVE_EVENT);
    await pushConfig('badges', {
      categories: [{ id: 'role', label: 'Role', maxPicks: 1, badges: [] }],
    });
    expect(getByLabelText('Category 1 label')).toHaveValue('Role');
  });
});

describe('feature flags', () => {
  // The status line. A toast says the same words for five seconds, so a query
  // for the words alone finds two and waits until the toast has gone.
  const savedLine = () => screen.findByText(/Features saved\./, { selector: '.admin-settings-status' });

  it('clears the saved claim when a feature is changed again', async () => {
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: true });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/features' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Public schedule' }));
    saveEventSettings();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Turn it off' }));
    expect(await savedLine()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Public schedule' }));
    expect(document.querySelector('.admin-settings-status')).toHaveTextContent('Changes take effect after you save.');
  });

  it('asks before a save that turns features off, and saves nothing on Go back', async () => {
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: true, speakers: true });
    fireEvent.click(screen.getByRole('switch', { name: 'Public schedule' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Speaker directory' }));
    saveEventSettings();
    expect(screen.getByRole('heading', { name: 'Turn off 2 features?' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(
      expect.arrayContaining(['Public schedule', 'Speaker directory']),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/features' }));
    saveEventSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Turn them off' }));
    expect(await savedLine()).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('closes the turn-off confirmation without saving when another organizer takes the edit hold, on any page', async () => {
    const { default: FeatureOffConfirmation } = await import('../components/FeatureOffConfirmation.jsx');
    const { EditHoldSaveContext } = await import('../editHoldContext.js');
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const view = (canSave) => (
      <EditHoldSaveContext.Provider value={canSave}>
        <FeatureOffConfirmation labels={['Public schedule']} onConfirm={onConfirm} onClose={onClose} />
      </EditHoldSaveContext.Provider>
    );
    const { rerender } = render(view(true));
    expect(screen.getByRole('button', { name: 'Turn it off' })).toBeInTheDocument();
    rerender(view(false));
    expect(screen.queryByRole('button', { name: 'Turn it off' })).toBeNull();
    expect(onClose).toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('lets a conference site turn small events on and off again, and gives a site with no event days no such switch', async () => {
    const sent = () => fetch.mock.calls.map(([, request]) => JSON.parse(request.body).features.changes);
    fetch.mockImplementation(async () => okResponse({ docPath: 'config/features' }));
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: true });
    await pushConfig('event', { days: [{ id: 'day-1', date: '2027-05-13' }] });
    fireEvent.click(screen.getByRole('switch', { name: 'Small events' }));
    saveEventSettings();
    await waitFor(() => expect(sent()).toEqual([{ events: true }]));
    await pushConfig('features', { schedule: true, events: true });
    expect(screen.queryByRole('switch', { name: 'Public schedule' })).toBeNull();
    expect(screen.getByRole('switch', { name: 'Small events' })).toBeChecked();
    fireEvent.click(screen.getByRole('switch', { name: 'Small events' }));
    saveEventSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Turn it off' }));
    await waitFor(() => expect(sent()).toEqual([{ events: true }, { events: false }]));
    await pushConfig('features', { schedule: true, events: false });
    expect(screen.getByRole('switch', { name: 'Public schedule' })).toBeInTheDocument();
    await pushConfig('event', { days: [] });
    await pushConfig('features', { schedule: true, events: true });
    expect(screen.queryByRole('switch', { name: 'Small events' })).toBeNull();
  });

  it('keeps future schema keys visible in a fallback group without duplicating known features', async () => {
    const { featureGroupsFor } = await import('./AdminFeatureSettings.jsx');
    const keys = [...KNOWN_FEATURE_KEYS, 'futureFeature'];
    const groups = featureGroupsFor(keys);
    const renderedKeys = groups.flatMap((group) => group.keys);
    expect(renderedKeys.sort()).toEqual([...keys].sort());
    expect(new Set(renderedKeys).size).toBe(keys.length);
    expect(groups.find((group) => group.title === 'Other features').keys).toEqual(['futureFeature']);
    // A removed schema flag must not survive in an authored category.
    expect(featureGroupsFor(['schedule']).flatMap((group) => group.keys)).toEqual(['schedule']);
  });

  it('shows every feature as a described choice card with an explicit state', async () => {
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: true });

    for (const key of KNOWN_FEATURE_KEYS) {
      const inputs = document.querySelectorAll(`input[name="${key}"]`);
      // Event emails does nothing on a conference site.
      expect(inputs).toHaveLength(key === 'eventEmails' ? 0 : 1);
      if (key === 'eventEmails') continue;
      expect(inputs[0]).toHaveAccessibleName();
      expect(inputs[0]).toHaveAccessibleDescription();
      const card = inputs[0].closest('.admin-feature-card');
      const enabled = key === 'schedule' || key === 'coreWebVitals';
      expect(card).toHaveAttribute('data-enabled', enabled ? 'true' : 'false');
      expect(within(card).getByText(enabled ? 'On' : 'Off')).toBeInTheDocument();
    }
    for (const heading of ['Public content', 'Attendees and access', 'Session tools', 'Feedback and browser tools']) {
      expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    }
    expect(screen.getByRole('switch', { name: 'Field performance monitoring' })).toBeChecked();
    expect(screen.getByText('2 of 25 features on. Changes take effect after you save.')).toBeInTheDocument();

    const schedule = screen.getByRole('switch', { name: 'Public schedule' });
    fireEvent.click(screen.getByText('Show the public schedule.'));
    expect(schedule).not.toBeChecked();
    expect(schedule.closest('.admin-feature-card')).toHaveAttribute('data-enabled', 'false');
    fireEvent.click(screen.getByText('Show the public schedule.'));
    expect(schedule).toBeChecked();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends the edited flag and its loaded value', async () => {
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: true, speakers: false });

    expect(screen.getByRole('switch', { name: 'Public schedule' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Speaker directory' })).not.toBeChecked();

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/features' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Speaker directory' }));
    saveEventSettings();

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/updateFeatures$/);
    expect(bodyOf(0).features).toEqual({ changes: { speakers: true }, expected: { speakers: false } });
  });

  it('keeps the edited switch and names the next step after a conflict', async () => {
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: true, speakers: false });
    const speakers = screen.getByRole('switch', { name: 'Speaker directory' });
    fireEvent.click(speakers);
    fetch.mockResolvedValueOnce(errorResponse(409, 'settings-conflict',
      'features.speakers: changed since you opened these settings.; Open this page in a new tab to review the latest settings. Reapply your edits there and save.'));
    saveEventSettings();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Speaker directory changed');
    expect(alert).toHaveTextContent('Open this page in a new tab');
    expect(speakers).toBeChecked();
    expect(bodyOf(0).features).toEqual({ changes: { speakers: true }, expected: { speakers: false } });
  });

  // Joe, Dec. 21, 2026: every event offers the Attendee feed switch, off
  // until an operator turns it on.
  it('offers the Attendee feed switch under Attendees and access, off when unset, and sends only an edit', async () => {
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: true, attendeeDirectory: true });

    const feed = screen.getByRole('switch', { name: 'Attendee feed' });
    expect(feed).not.toBeChecked();
    const group = screen.getByRole('heading', { name: 'Attendees and access' }).closest('.admin-feature-group');
    expect(group).toContainElement(feed);

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/features' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Speaker directory' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).features).toEqual({ changes: { speakers: true }, expected: { speakers: null } });

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/features' }));
    fireEvent.click(feed);
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).features.changes).toEqual({ socialFeed: true });
  });

  // ADR 0011 section 6: badge reports need a run-time contact address.
  it('warns while custom badges are on and Event settings holds no conduct or support email', async () => {
    const warning = /Custom badges are on, but Event settings has no code of conduct email or support email/;
    await renderAt('/admin/features');
    await pushConfig('event', { ...LIVE_EVENT, legal: { conductEmail: null, supportEmail: '  ' } });
    await pushConfig('features', { schedule: true, customBadges: true });
    expect(await screen.findByText(warning)).toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: 'Custom badges' });
    fireEvent.click(toggle);
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.getByText(warning)).toBeInTheDocument();
    await pushConfig('event', { ...LIVE_EVENT, legal: { conductEmail: null, supportEmail: 'help@example.test' } });
    await waitFor(() => expect(screen.queryByText(warning)).not.toBeInTheDocument());
    expect(fetch).not.toHaveBeenCalled();
  });

  it('names missing calendar prerequisites before saving and allows correction', async () => {
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: true, sessionBookmarks: true, calendarSync: true, icsExport: false });
    fireEvent.click(screen.getByRole('switch', { name: 'Speaker directory' }));
    saveEventSettings();
    expect(await screen.findByRole('alert')).toHaveTextContent('enable Calendar export or turn off Calendar sync');
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole('switch', { name: 'Calendar sync' })).toHaveAttribute('aria-invalid', 'true');
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/features' }));
    fireEvent.click(document.querySelector('input[name="icsExport"]'));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).features).toEqual({ changes: { speakers: true, icsExport: true }, expected: { speakers: null, icsExport: false } });
  });

  it('names the offending flag when the server rejects one', async () => {
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: true });
    fetch.mockResolvedValueOnce(
      errorResponse(400, 'bad-request', 'features.schedule: must be a boolean, got "yes"'),
    );
    fireEvent.click(screen.getByRole('switch', { name: 'Speaker directory' }));
    saveEventSettings();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Public schedule: must be a boolean',
    );
    const schedule = screen.getByRole('switch', { name: 'Public schedule' });
    expect(schedule).toBeChecked();
    expect(schedule).toHaveAttribute('aria-invalid', 'true');
    expect(schedule).toHaveAccessibleDescription(/Show the public schedule\..*Public schedule: must be a boolean/);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: /^Public schedule: must be a boolean/ }));
    expect(schedule).toHaveFocus();
  });
});

describe('feature settings: the save bar and the group index', () => {
  it('shows what the site has on Discard after a lost answer, and follows it when it changes', async () => {
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: false });
    fireEvent.click(screen.getByRole('switch', { name: 'Public schedule' }));
    fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => ({}) });
    saveEventSettings();
    await screen.findByText(/could not tell if this was saved/i);
    fireEvent.click(within(screen.getByRole('region', { name: 'Unsaved changes' })).getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    // The lost save was stored, and the listener brings it only now.
    await pushConfig('features', { schedule: true });
    expect(screen.getByRole('switch', { name: 'Public schedule' })).toBeChecked();
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
  });

  it('counts each changed switch, marks its group, and puts the switches back on Discard', async () => {
    await renderAt('/admin/features');
    await pushConfig('features', { schedule: true });
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    const index = screen.getByRole('navigation', { name: 'Feature groups' });
    expect(within(index).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Public content', 'Attendees and access', 'Session tools', 'Feedback and browser tools',
    ]);
    fireEvent.click(screen.getByRole('switch', { name: 'Public schedule' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Calendar sync' }));
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(within(bar).getByText('2 unsaved changes')).toBeInTheDocument();
    expect(within(within(index).getByRole('link', { name: /Public content/ })).getByText('Unsaved')).toBeInTheDocument();
    expect(within(within(index).getByRole('link', { name: /Attendees and access/ })).queryByText('Unsaved')).toBeNull();
    fireEvent.click(within(bar).getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('switch', { name: 'Public schedule' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Calendar sync' })).not.toBeChecked();
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('badges', () => {
  it('round-trips the configured badge set through updateBadges', async () => {
    await renderAt('/admin/badges');
    await pushConfig('badges', {
      customBadgeBlockList: ['Restricted'],
      categories: [
        { id: 'role', label: 'Role', maxPicks: 2, badges: [{ id: 'editor', label: 'Editor' }] },
      ],
    });

    expect(getByLabelText('Category 1 label')).toHaveValue('Role');
    expect(getByLabelText('Badge 1 label — category 1')).toHaveValue('Editor');

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/badges' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add badge to category 1' }));
    fireEvent.change(getByLabelText('Badge 2 id — category 1'), {
      target: { value: 'producer' },
    });
    saveEventSettings();

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/updateBadges$/);
    expect(bodyOf(0).badges.categories[0].badges.map((b) => b.id)).toEqual([
      'editor',
      'producer',
    ]);
    expect(bodyOf(0).badges.categories[0].maxPicks).toBe(2);
    expect(bodyOf(0).badges.customBadgeBlockList).toEqual(['Restricted']);
  });

  it('surfaces a duplicate-id rejection against the offending category', async () => {
    await renderAt('/admin/badges');
    await pushConfig('badges', {
      categories: [
        { id: 'role', label: 'Role', maxPicks: 1, badges: [] },
        { id: 'role', label: 'Role again', maxPicks: 1, badges: [] },
      ],
    });
    fetch.mockResolvedValueOnce(
      errorResponse(400, 'bad-request', 'badges.categories[1].id: duplicate category id "role"'),
    );
    fireEvent.change(getByLabelText('Category 2 label'), { target: { value: 'Role, again' } });
    saveEventSettings();

    await screen.findByRole('alert');
    expect(getByLabelText('Category 2 id')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('badges: the save bar', () => {
  it('follows the saved set after a save, including an edit made while it ran', async () => {
    await renderAt('/admin/badges');
    await pushConfig('badges', { categories: [{ id: 'role', label: 'A', maxPicks: 1, badges: [] }] });
    let finish;
    fetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.change(getByLabelText('Category 1 label'), { target: { value: 'B' } });
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // Back to A while B is being saved: A is now the unsaved change.
    fireEvent.change(getByLabelText('Category 1 label'), { target: { value: 'A' } });
    // The save in flight keeps the bar up, though the form matches the old set.
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeInTheDocument();
    await act(async () => { finish(okResponse({ docPath: 'config/badges' })); });
    const bar = await screen.findByRole('region', { name: 'Unsaved changes' });
    expect(within(bar).getByText('1 unsaved change')).toBeInTheDocument();
  });

  it('shows no save bar after a save that nothing changed since', async () => {
    await renderAt('/admin/badges');
    await pushConfig('badges', { categories: [{ id: 'role', label: 'A', maxPicks: 1, badges: [] }] });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/badges' }));
    fireEvent.change(getByLabelText('Category 1 label'), { target: { value: 'B' } });
    saveEventSettings();
    await screen.findByText('Saved. Attendees see the new set immediately.');
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
  });

  it('puts the earlier set back with Undo, checked against the saved one', async () => {
    await renderAt('/admin/badges');
    await pushConfig('badges', { categories: [{ id: 'role', label: 'A', maxPicks: 1, badges: [] }], customBadgeBlockList: ['x'] });
    fetch.mockResolvedValue(okResponse({ docPath: 'config/badges' }));
    fireEvent.change(getByLabelText('Category 1 label'), { target: { value: 'B' } });
    saveEventSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await screen.findByText('Undone. Attendees see the earlier set again.');
    const [saved, undone] = [0, 1].map((index) => JSON.parse(fetch.mock.calls[index][1].body));
    expect(undone.expected).toEqual(saved.badges);
    expect(undone.badges).toEqual({ ...saved.badges, categories: [{ id: 'role', label: 'A', maxPicks: 1, badges: [] }] });
    expect(getByLabelText('Category 1 label')).toHaveValue('A');
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
  });

  it('says a badge Undo was refused, also when the set was edited while it ran', async () => {
    await renderAt('/admin/badges');
    await pushConfig('badges', { categories: [{ id: 'role', label: 'A', maxPicks: 1, badges: [] }] });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/badges' }));
    fireEvent.change(getByLabelText('Category 1 label'), { target: { value: 'B' } });
    saveEventSettings();
    const undo = await screen.findByRole('button', { name: 'Undo' });
    let refuse;
    fetch.mockReturnValueOnce(new Promise((resolve) => {
      refuse = () => resolve({ ok: false, status: 409, json: async () => ({ error: { code: 'edit-conflict', message: 'Someone else changed this.' } }) });
    }));
    fireEvent.click(undo);
    fireEvent.change(getByLabelText('Category 1 label'), { target: { value: 'C' } });
    await act(async () => refuse());
    expect(await screen.findByText('Someone else changed this after your save, so Undo changed nothing.')).toBeInTheDocument();
    expect(getByLabelText('Category 1 label')).toHaveValue('C');
  });

  it('moves focus to the remove control now in the removed category\'s place', async () => {
    await renderAt('/admin/badges');
    await pushConfig('badges', { categories: [
      { id: 'role', label: 'Role', maxPicks: 1, badges: [] },
      { id: 'pronouns', label: 'Pronouns', maxPicks: 1, badges: [] },
    ] });
    fireEvent.click(screen.getByRole('button', { name: 'Remove category 1, Role' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove category 1, Pronouns' })));
  });

  it('shows the set the site has on Discard after a lost answer, and follows it when it changes', async () => {
    const stored = { categories: [{ id: 'role', label: 'Role', maxPicks: 1, badges: [{ id: 'editor', label: 'Editor' }] }] };
    await renderAt('/admin/badges');
    await pushConfig('badges', stored);
    fireEvent.change(getByLabelText('Category 1 label'), { target: { value: 'Your role' } });
    fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => ({}) });
    saveEventSettings();
    await screen.findByText(/could not tell if this was saved/i);
    fireEvent.click(within(screen.getByRole('region', { name: 'Unsaved changes' })).getByRole('button', { name: 'Discard' }));
    expect(getByLabelText('Category 1 label')).toHaveValue('Role');
    // The lost save was stored, and the listener brings it only now.
    await pushConfig('badges', { categories: [{ ...stored.categories[0], label: 'Your role' }] });
    expect(getByLabelText('Category 1 label')).toHaveValue('Your role');
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
  });

  it('counts edits, puts the set back on Discard, and moves focus into a new row', async () => {
    await renderAt('/admin/badges');
    await pushConfig('badges', {
      categories: [{ id: 'role', label: 'Role', maxPicks: 1, badges: [{ id: 'editor', label: 'Editor' }] }],
    });
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    fireEvent.change(getByLabelText('Category 1 label'), { target: { value: 'Your role' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add badge to category 1' }));
    await waitFor(() => expect(document.activeElement).toBe(getByLabelText('Badge 2 label — category 1')));
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(within(bar).getByText('2 unsaved changes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove badge 1, Editor, from category 1' }));
    await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^Remove badge 1/));
    fireEvent.click(within(bar).getByRole('button', { name: 'Discard' }));
    expect(getByLabelText('Category 1 label')).toHaveValue('Role');
    expect(getByLabelText('Badge 1 label — category 1')).toHaveValue('Editor');
    expect(queryByLabelText('Badge 2 label — category 1')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

// THE MILESTONES AND THE REGISTRATION GOAL (issue #180): stored on
// config/event, listed on the overview.
describe('during and after the event', () => {
  it('lets staff name a countdown deadline, holds half a date, and clears both parts', async () => {
    operatorProbeShouldSucceed = false;
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    const deadline = within(screen.getByRole('group', { name: 'Deadline' }));
    fireEvent.change(getByLabelText('Deadline name'), { target: { value: 'Early-bird price ends' } });
    fireEvent.change(deadline.getByLabelText('Date'), { target: { value: '2026-09-01' } });
    saveEventSettings();
    expect(await deadline.findByText('Enter a time.')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(deadline.getByLabelText('Time'), { target: { value: '23:59' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes).toEqual({
      homePage: { deadline: { label: 'Early-bird price ends', labelEs: null, at: '2026-09-02T03:59:00.000Z' } },
    });

    fireEvent.change(getByLabelText('Deadline name'), { target: { value: '' } });
    fireEvent.change(deadline.getByLabelText('Date'), { target: { value: '' } });
    fireEvent.change(deadline.getByLabelText('Time'), { target: { value: '' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).event.changes).toEqual({ homePage: { deadline: null } });
  }, 20000);

  it('asks for the Spanish texts after the event only on a site that offers Spanish, and clears one alone (issue 2710)', async () => {
    operatorProbeShouldSucceed = false;
    await renderAt('/admin/settings');
    const homePage = { recapUrl: '/recap', recapLabel: 'Watch the recordings', nextDates: 'October 13–15, 2027' };
    await pushConfig('event', { ...LIVE_EVENT, homePage });
    expect(screen.queryByLabelText(/Recap button text in Spanish/)).toBeNull();
    expect(screen.queryByLabelText(/Next event dates in Spanish/)).toBeNull();
    await pushConfig('event', { ...LIVE_EVENT, homePage, contentLanguages: { default: 'en', available: ['en', 'es'] } });
    const send = async (index, changes) => {
      fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
      saveEventSettings();
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(index + 1));
      expect(bodyOf(index).event.changes).toEqual({ homePage: changes });
    };
    fireEvent.change(screen.getByLabelText(/Recap button text in Spanish/), { target: { value: 'Ver las grabaciones' } });
    fireEvent.change(screen.getByLabelText(/Next event dates in Spanish/), { target: { value: '13–15 de octubre de 2027' } });
    await send(0, { recapLabelEs: 'Ver las grabaciones', nextDatesEs: '13–15 de octubre de 2027' });
    fireEvent.change(screen.getByLabelText(/Next event dates in Spanish/), { target: { value: '' } });
    await send(1, { nextDatesEs: null });
  }, 20000);

  it('asks for a Spanish deadline name only on a site that offers Spanish, and clears it alone', async () => {
    operatorProbeShouldSucceed = false;
    await renderAt('/admin/settings');
    const homePage = { deadline: { label: 'Early-bird price ends', at: '2026-09-02T03:59:00.000Z' } };
    await pushConfig('event', { ...LIVE_EVENT, homePage });
    expect(screen.queryByLabelText(/Deadline name in Spanish/)).toBeNull();
    await pushConfig('event', { ...LIVE_EVENT, homePage, contentLanguages: { default: 'en', available: ['en', 'es'] } });
    const spanish = () => screen.getByLabelText(/Deadline name in Spanish/);
    for (const [index, typed, sent] of [[0, 'Termina el precio anticipado', 'Termina el precio anticipado'], [1, '', null]]) {
      fireEvent.change(spanish(), { target: { value: typed } });
      fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
      saveEventSettings();
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(index + 1));
      expect(bodyOf(index).event.changes).toEqual({ homePage: { deadline: { labelEs: sent } } });
    }
  }, 20000);

  it('sends only the changed field and clears it with null', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    fireEvent.change(getByLabelText('Recap or recordings link'), { target: { value: ' /recap ' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes).toEqual({ homePage: { recapUrl: '/recap' } });

    fireEvent.change(getByLabelText('Recap or recordings link'), { target: { value: '' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).event.changes).toEqual({ homePage: { recapUrl: null } });
  }, 20000);
});

describe('milestones and the registration goal', () => {
  const SAVED = [
    { label: 'Proposals close', date: '2026-08-01' },
    { label: 'Programme announced', date: '2026-09-01' },
  ];

  it('adds, edits, and removes milestones, moving focus to a field that still exists', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', { ...LIVE_EVENT, milestones: SAVED });
    expect(getByLabelText('Milestone 1 name')).toHaveValue('Proposals close');
    expect(getByLabelText('Milestone 2 date')).toHaveValue('2026-09-01');
    expect(screen.getByText(/Anyone can read these dates and names/)).toBeInTheDocument();
    // The goal is stored beside them on the public config/event, so its field says so too.
    expect(getByLabelText('Registration goal')).toHaveAccessibleDescription(/Anyone can read it\./);

    // Add moves focus into the new row's name field.
    fireEvent.click(screen.getByRole('button', { name: 'Add milestone' }));
    await settleFocus();
    await waitFor(() => expect(document.activeElement).toBe(getByLabelText('Milestone 3 name')));
    fireEvent.change(getByLabelText('Milestone 3 name'), { target: { value: '  Doors open ' } });
    fireEvent.change(getByLabelText('Milestone 3 date'), { target: { value: '2026-10-15' } });

    // Remove moves focus to the row that takes its place…
    fireEvent.click(screen.getByRole('button', { name: 'Remove milestone 1' }));
    await waitFor(() => expect(document.activeElement).toBe(getByLabelText('Milestone 1 name')));
    expect(getByLabelText('Milestone 1 name')).toHaveValue('Programme announced');
    // …to the row above when the last row goes…
    fireEvent.click(screen.getByRole('button', { name: 'Remove milestone 2' }));
    await waitFor(() => expect(document.activeElement).toBe(getByLabelText('Milestone 1 name')));
    expect(queryByLabelText('Milestone 2 name')).toBeNull();

    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.milestones).toEqual([{ label: 'Programme announced', date: '2026-09-01' }]);

    // …and to "Add milestone" when none is left. An empty list is sent, and clears.
    fireEvent.click(screen.getByRole('button', { name: 'Remove milestone 1' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add milestone' })));
    expect(screen.getByText('No milestones yet.')).toBeInTheDocument();
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).event.changes.milestones).toEqual([]);
  }, 20000);

  it('sends only the new milestone with its label trimmed', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    expect(screen.getByText('No milestones yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add milestone' }));
    await settleFocus();
    fireEvent.change(getByLabelText('Milestone 1 name'), { target: { value: '  Doors open ' } });
    fireEvent.change(getByLabelText('Milestone 1 date'), { target: { value: '2026-10-15' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const payload = bodyOf(0).event.changes;
    expect(payload).toEqual({ milestones: [{ label: 'Doors open', date: '2026-10-15' }] });
  });

  it('stops adding at twenty milestones and says why, without ever disabling the control', async () => {
    await renderAt('/admin/settings');
    const twenty = Array.from({ length: 20 }, (_, i) => ({
      label: `Milestone ${i + 1}`,
      date: `2026-09-${String(i + 1).padStart(2, '0')}`,
    }));
    await pushConfig('event', { ...LIVE_EVENT, milestones: twenty });

    const add = screen.getByRole('button', { name: 'Add milestone' });
    expect(add).toHaveAttribute('aria-disabled', 'true');
    expect(add).not.toBeDisabled();
    expect(add).toHaveAccessibleDescription('An event can list 20 milestones. Remove one to add another.');
    // Drawn as unavailable too: the disabled ink on the alternate ground, and
    // no hover tint (interface guidelines, Interaction states, Disabled).
    expect(add).toHaveClass('aria-disabled:bg-admin-ground-soft', 'aria-disabled:text-admin-ink-disabled');
    add.focus();
    fireEvent.click(add);
    expect(queryByLabelText('Milestone 21 name')).toBeNull();
    expect(document.activeElement).toBe(add);

    // One fewer, and the control works again.
    fireEvent.click(screen.getByRole('button', { name: 'Remove milestone 20' }));
    expect(add).not.toHaveAttribute('aria-disabled');
    fireEvent.click(add);
    expect(getByLabelText('Milestone 20 name')).toHaveValue('');
  }, 20000);

  it('refuses a milestone with no date at submit, marks the field, and puts the keyboard on it', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    fireEvent.click(screen.getByRole('button', { name: 'Add milestone' }));
    await settleFocus();
    // A just-added row says nothing until a save is attempted.
    expect(getByLabelText('Milestone 1 date')).not.toHaveAttribute('aria-invalid');
    fireEvent.change(getByLabelText('Milestone 1 name'), { target: { value: 'Doors open' } });
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    const date = getByLabelText('Milestone 1 date');
    await expectRefusalLeadsTo(date);
    expect(date).toHaveAttribute('aria-invalid', 'true');
    expect(date).toHaveAccessibleDescription('Enter the date of this milestone.');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('marks the milestone field the server refused, by its path', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', { ...LIVE_EVENT, milestones: SAVED });
    fetch.mockResolvedValueOnce(
      errorResponse(
        400,
        'bad-request',
        'milestones[0].date: must match YYYY-MM-DD and name a real calendar date; '
          + 'milestones[1].label: must be at most 80 characters',
      ),
    );
    editEventName();
    saveEventSettings();

    // The rejection takes focus, as every server rejection on this page does,
    // and names the field; the field itself is marked.
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(alert).toHaveTextContent('Date: must match YYYY-MM-DD');
    expect(getByLabelText('Milestone 1 date')).toHaveAttribute('aria-invalid', 'true');
    expect(getByLabelText('Milestone 1 date')).toHaveAccessibleDescription(/Date: must match/);
    expect(getByLabelText('Milestone 2 name')).toHaveAttribute('aria-invalid', 'true');
    expect(getByLabelText('Milestone 1 name')).not.toHaveAttribute('aria-invalid');
  });

  it('sends the goal as a number, blank as null, and anything else as typed for the server to name', async () => {
    await renderAt('/admin/settings');
    await pushConfig('event', { ...LIVE_EVENT, registration: { goal: 500 } });
    const goal = getByLabelText('Registration goal');
    expect(goal).toHaveValue('500');
    expect(goal).toHaveAttribute('inputmode', 'numeric');

    fireEvent.change(goal, { target: { value: ' 750 ' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).event.changes.registration.goal).toBe(750);

    fireEvent.change(goal, { target: { value: '' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).event.changes.registration.goal).toBeNull();

    // Not a number: sent as typed, never as NaN (which JSON would turn into
    // null and so clear the goal), and the server's refusal marks the field.
    fireEvent.change(goal, { target: { value: 'many' } });
    fetch.mockResolvedValueOnce(
      errorResponse(400, 'bad-request', 'registration.goal: must be null or a whole number from 1 to 1000000, got "many"'),
    );
    saveEventSettings();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(fetch.mock.calls[2][1].body).toContain('"goal":"many"');
    await screen.findByRole('alert');
    expect(goal).toHaveAttribute('aria-invalid', 'true');
    expect(goal).toHaveValue('many');
  }, 20000);

  it('lets a staff admin save milestones and the goal, with the sender left out', async () => {
    operatorProbeShouldSucceed = false;
    await renderAt('/admin/settings');
    await pushConfig('event', LIVE_EVENT);
    fireEvent.click(screen.getByRole('button', { name: 'Add milestone' }));
    await settleFocus();
    fireEvent.change(getByLabelText('Milestone 1 name'), { target: { value: 'Doors open' } });
    fireEvent.change(getByLabelText('Milestone 1 date'), { target: { value: '2026-10-15' } });
    fireEvent.change(getByLabelText('Registration goal'), { target: { value: '300' } });
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/event' }));
    saveEventSettings();

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const payload = bodyOf(0).event.changes;
    expect(payload.milestones).toEqual([{ label: 'Doors open', date: '2026-10-15' }]);
    expect(payload.registration.goal).toBe(300);
    expect(payload).not.toHaveProperty('sender');
    expect(await screen.findByText(/picks the change up live/i)).toBeInTheDocument();
  }, 20000);
});


describe('feature switches on the pages that use them', () => {
  it.each([
    ['/admin/badges', 'badges', 'Attendee badges'],
    ['/admin/badges', 'customBadges', 'Custom badges'],
    ['/admin/live-updates', 'liveUpdates', 'Live updates'],
    ['/admin/change-requests', 'changeRequests', 'Change requests'],
    ['/admin/updates', 'updates', 'Written updates'],
    ['/admin/updates/new/update', 'updates', 'Written updates'],
  ])('saves %s through the Features endpoint in both directions', async (path, key, label) => {
    await renderAt(path);
    const toggle = await screen.findByRole('switch', { name: label });
    expect(toggle).toBeDisabled();
    await pushConfig('features', { schedule: true, speakers: false, [key]: false });
    expect(toggle).toBeEnabled();
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/features' }));
    fireEvent.click(toggle);
    await screen.findByText(`${label} setting saved.`);
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/updateFeatures$/);
    expect(bodyOf(0).features).toEqual({ changes: { [key]: true }, expected: { [key]: false } });
    expect(toggle).not.toBeChecked();
    await pushConfig('features', { schedule: true, speakers: false, [key]: true });
    expect(toggle).toBeChecked();
    fetch.mockResolvedValueOnce(okResponse({ docPath: 'config/features' }));
    fireEvent.click(toggle);
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Turn it off' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).features).toEqual({ changes: { [key]: false }, expected: { [key]: true } });
  });

  it.each([
    ['/admin/badges', 'Attendee badges'],
    ['/admin/live-updates', 'Live updates'],
    ['/admin/change-requests', 'Change requests'],
    ['/admin/updates', 'Written updates'],
    ['/admin/updates/new/update', 'Written updates'],
  ])('shows a read-only feature state to staff on %s', async (path, label) => {
    operatorProbeShouldSucceed = false;
    await renderAt(path);
    await pushConfig('features', {});
    expect(screen.queryByRole('switch', { name: label })).toBeNull();
    expect(screen.getByText(`${label}: Off. Only an operator can change this setting.`)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
