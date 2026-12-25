import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const adminSubscriptions = new Map();
const adminErrors = new Map();
let reportAdminCollectionsAtOnce = true;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    adminSubscriptions.set(name, onNext);
    adminErrors.set(name, onError);
    if (reportAdminCollectionsAtOnce) onNext([]);
    return () => adminSubscriptions.delete(name);
  },
}));
const configSubscriptions = new Map();
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext) => {
    configSubscriptions.set(docId, onNext);
    return () => configSubscriptions.delete(docId);
  },
}));
// The public bookmark counts (issue #182). Mocked for every test: the
// firebase/firestore mock below has no onSnapshot, and the Sessions list
// mounts the Most saved panel whenever it has sessions.
const bookmarkCounts = { onNext: null, onError: null };
vi.mock('../../lib/bookmarkCountsSource.js', () => ({
  subscribeBookmarkCounts: (onNext, onError) => {
    bookmarkCounts.onNext = onNext;
    bookmarkCounts.onError = onError;
    return () => {};
  },
}));
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));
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
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn(() => Promise.resolve({ docs: [], metadata: { fromCache: false } })),
}));

import App from '../../App.jsx';
import { NEW_TAB_NOTE } from '../../components/ExternalLink.jsx';
import { waitForListener } from '../testListeners.js';

function response(body) {
  return { ok: true, status: 200, json: async () => body };
}

async function renderAt(path) {
  render(
    <MemoryRouter
      initialEntries={[path]}
    >
      <App />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
  }, { timeout: 10_000 });
}

async function pushSessions(live, drafts) {
  await waitFor(() => {
    expect(adminSubscriptions.get('cmsSchedule')).toBeTypeOf('function');
    expect(adminSubscriptions.get('cmsSchedule_drafts')).toBeTypeOf('function');
  });
  await waitForListener(adminSubscriptions, 'cmsSchedule', 'cmsSchedule_drafts');
  act(() => {
    adminSubscriptions.get('cmsSchedule')(live);
    adminSubscriptions.get('cmsSchedule_drafts')(drafts);
  });
}

function bodyOf(index) {
  return JSON.parse(fetch.mock.calls[index][1].body);
}

beforeEach(() => {
  adminSubscriptions.clear();
  adminErrors.clear();
  reportAdminCollectionsAtOnce = true;
  configSubscriptions.clear();
  bookmarkCounts.onNext = null;
  bookmarkCounts.onError = null;
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('admin Sessions workspace', () => {
  it.each(['live', 'drafts'])('ignores cached revisions until both server answers arrive (%s first)', async (first) => {
    reportAdminCollectionsAtOnce = false;
    await renderAt('/admin/sessions/keynote');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    const live = {
      id: 'keynote', dayId: 'day-1', startTime: '09:00', endTime: '10:00',
      title: 'Published title', description: 'Published description.', visible: true,
    };
    const draft = { ...live, title: 'Saved draft title', description: 'Saved draft description.', status: 'dirty' };
    await waitForListener(adminSubscriptions, 'cmsSchedule');
    const nextLive = adminSubscriptions.get('cmsSchedule');
    await waitForListener(adminSubscriptions, 'cmsSchedule_drafts');
    const nextDrafts = adminSubscriptions.get('cmsSchedule_drafts');
    act(() => {
      nextLive([live], { fromCache: true });
      nextDrafts([], { fromCache: true });
    });
    expect(screen.queryByLabelText('Public title')).toBeNull();
    act(() => {
      if (first === 'live') nextLive([live], { fromCache: false });
      else nextDrafts([draft], { fromCache: false });
    });
    expect(screen.queryByLabelText('Public title')).toBeNull();
    act(() => {
      if (first === 'live') nextDrafts([draft], { fromCache: false });
      else nextLive([live], { fromCache: false });
    });
    expect(await screen.findByLabelText('Public title')).toHaveValue(draft.title);
    act(() => nextDrafts([], { fromCache: true }));
    expect(screen.getByLabelText('Public title')).toHaveValue(draft.title);

    fetch.mockResolvedValueOnce(response({ docId: 'keynote', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields).toMatchObject({ title: draft.title, description: draft.description });
  });

  it('opens a new session in a side panel over the list, with every field in one column', async () => {
    await renderAt('/admin/sessions/new/session');
    const panel = await screen.findByRole('dialog', { name: 'New session' });
    await within(panel).findByLabelText('Speaker to add');
    expect(screen.getByRole('heading', { level: 1, name: 'Sessions' })).toBeInTheDocument();
    const form = within(panel).getByLabelText('Public title').closest('form');
    expect([...form.querySelectorAll('label')].map((label) => label.textContent.trim())).toEqual([
      'Public title', 'Public description', 'Spanish public title', 'Spanish public description',
      'Day', 'Start time', 'End time', 'Room', 'Track',
      'Location shown to attendees optional', 'Part of optional', 'Speaker to add',
      'Recording link optional', 'Request speaker materials', 'This session is cancelled', 'Show on the schedule',
    ]);
    expect(within(panel).getByRole('button', { name: 'Save draft' })).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Publish' })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves every saved scheduling and publishing value across the new cards', async () => {
    await renderAt('/admin/sessions/panel');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    act(() => configSubscriptions.get('event')({
      days: [{ id: 'day-1', label: 'Day one', date: '2026-03-27', startTime: '08:00', endTime: '16:30' }],
      tracks: [{ letter: 'A', name: 'Main stage' }],
      venue: { places: [{ id: 'hall', name: 'Hall' }] },
    }));
    const saved = {
      title: 'Panel', description: 'Panel description.', dayId: 'day-1',
      startTime: '09:15', endTime: '10:00', track: 'A', placeId: 'hall',
      location: 'Main hall, level 1', parentId: 'opening',
      recordingUrl: 'https://example.org/recording',
      materialsNotNeeded: true,
      cancelled: true,
    };
    await pushSessions([], [
      { id: 'opening', dayId: 'day-1', title: 'Opening', status: 'dirty' },
      { id: 'panel', ...saved, visible: false, status: 'dirty' },
    ]);
    expect(await screen.findByLabelText('Public title')).toHaveValue('Panel');
    expect(screen.getByLabelText(/^Part of/)).toHaveValue('opening');
    expect(screen.getByLabelText('Room')).toHaveValue('hall');
    expect(screen.getByLabelText('Show on the schedule')).not.toBeChecked();
    expect(screen.getByLabelText('Request speaker materials')).not.toBeChecked();
    fetch.mockResolvedValueOnce(response({ docId: 'panel', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toEqual({
      collection: 'cmsSchedule', docId: 'panel', fields: saved, visible: false, expected: saved,
    });
  });

  it('names the clashes of this session’s published version by version, room, day and times', async () => {
    await renderAt('/admin/sessions/panel');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    act(() => configSubscriptions.get('event')({
      days: [{ id: 'day-1', label: 'Day one', date: '2026-03-27' }],
      venue: { places: [{ id: 'hall', name: 'Hall' }, { id: 'loft', name: 'Loft' }] },
    }));
    await waitFor(() => expect(configSubscriptions.has('features')).toBe(true));
    act(() => configSubscriptions.get('features')({ schedule: true }));
    const published = { title: 'Panel', dayId: 'day-1', startTime: '16:00', endTime: '17:00', placeId: 'hall', visible: true };
    await pushSessions([
      { id: 'panel', ...published },
      { id: 'keynote', title: 'Keynote', dayId: 'day-1', startTime: '16:00', endTime: '16:30', placeId: 'hall', visible: true },
    ], [
      { id: 'panel', ...published, placeId: 'loft', status: 'dirty' },
      { id: 'workshop', title: 'Workshop', dayId: 'day-1', startTime: '16:30', endTime: '17:00', placeId: 'hall', status: 'dirty' },
    ]);
    // The note states the facts of both versions and makes no claim about
    // what the public site shows.
    const room = await screen.findByText(/This session’s published version and “Keynote” \(published version\) are both in Hall on Day one: this session from 4:00 to 5:00 PM, “Keynote” from 4:00 to 4:30 PM\./);
    expect(room).toHaveTextContent(/This session’s published version and “Workshop” \(unpublished draft\) are both in Hall on Day one: this session from 4:00 to 5:00 PM, “Workshop” from 4:30 to 5:00 PM\./);
    expect(room).not.toHaveTextContent(/on the site|public schedule/);
    act(() => configSubscriptions.get('features')({ schedule: false }));
    expect(room).toHaveTextContent('The public schedule is turned off. The site shows no sessions.');
    // Sessions left on one removed place share it whatever location text each shows.
    await pushSessions([
      { id: 'panel', ...published, placeId: 'gone', location: 'North wing' },
      { id: 'keynote', title: 'Keynote', dayId: 'day-1', startTime: '16:00', endTime: '16:30', placeId: 'gone', location: 'South wing' },
    ], [{ id: 'panel', ...published, placeId: 'loft', status: 'dirty' }]);
    expect(await screen.findByText(/This session’s published version and “Keynote” \(published version\) are both in a room the venue no longer lists on Day one: this session from 4:00 to 5:00 PM, “Keynote” from 4:00 to 4:30 PM\./)).toBeInTheDocument();
    // A day removed from event settings is named as such, with stored times.
    await pushSessions([
      { id: 'panel', ...published, dayId: 'day-removed' },
      { id: 'keynote', title: 'Keynote', dayId: 'day-removed', startTime: '16:00', endTime: '16:30', placeId: 'hall', visible: true },
    ], [{ id: 'panel', ...published, placeId: 'loft', status: 'dirty' }]);
    expect(await screen.findByText(/This session’s published version and “Keynote” \(published version\) are both in Hall on a day the event no longer lists: this session from 16:00 to 17:00, “Keynote” from 16:00 to 16:30\./)).toBeInTheDocument();
  });

  it('lists a speaker clash once when the form only changes speaker order', async () => {
    await renderAt('/admin/sessions/panel');
    const panel = { id: 'panel', title: 'Panel', dayId: 'day-1', startTime: '16:00', endTime: '17:00', visible: true, speakerIds: ['pat', 'rae'] };
    await pushSessions([
      panel,
      { ...panel, id: 'keynote', title: 'Keynote' },
    ], [{ ...panel, speakerIds: ['rae', 'pat'], status: 'dirty' }]);
    await waitForListener(adminSubscriptions, 'speakers');
    act(() => adminSubscriptions.get('speakers')([
      { id: 'pat', firstName: 'Pat', lastName: 'Lee', status: 'approved' },
      { id: 'rae', firstName: 'Rae', lastName: 'Okonkwo', status: 'approved' },
    ]));
    const speakers = await screen.findByText(/Rae Okonkwo and Pat Lee are also in “Keynote”/);
    expect(speakers).not.toHaveTextContent('This session’s published version');
  });

  it('names the day of a session that meets this one across midnight', async () => {
    await renderAt('/admin/sessions/late');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    act(() => configSubscriptions.get('event')({
      days: [{ id: 'day-1', label: 'Day one', date: '2026-03-27' }, { id: 'day-2', label: 'Day two', date: '2026-03-28' }],
      venue: { places: [{ id: 'hall', name: 'Hall' }] },
    }));
    await pushSessions([], [
      { id: 'late', title: 'Late', dayId: 'day-1', startTime: '23:30', endTime: '00:15', placeId: 'hall', status: 'dirty' },
      { id: 'early', title: 'Early', dayId: 'day-2', startTime: '00:00', endTime: '00:30', placeId: 'hall', status: 'dirty' },
    ]);
    expect(await screen.findByText(/“Early” is in this room on Day two from 12:00 to 12:30 AM\./)).toBeInTheDocument();
  });

  it('names the other day of a published-version clash across midnight', async () => {
    await renderAt('/admin/sessions/late');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    act(() => configSubscriptions.get('event')({
      days: [{ id: 'day-1', label: 'Day one', date: '2026-03-27' }, { id: 'day-2', label: 'Day two', date: '2026-03-28' }],
      venue: { places: [{ id: 'hall', name: 'Hall' }, { id: 'loft', name: 'Loft' }] },
    }));
    const late = { title: 'Late', dayId: 'day-1', startTime: '23:30', endTime: '00:15', placeId: 'hall', visible: true };
    await pushSessions([
      { id: 'late', ...late },
      { id: 'early', title: 'Early', dayId: 'day-2', startTime: '00:00', endTime: '00:30', placeId: 'hall', visible: true },
    ], [{ id: 'late', ...late, placeId: 'loft', status: 'dirty' }]);
    expect(await screen.findByText(/This session’s published version and “Early” \(published version\) are both in Hall on Day one: this session from 11:30 PM to 12:15 AM, “Early” on Day two from 12:00 to 12:30 AM\./)).toBeInTheDocument();
  });

  it('warns about a room clash and a session past the day end, and still saves', async () => {
    await renderAt('/admin/sessions/panel');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    act(() => configSubscriptions.get('event')({
      days: [{ id: 'day-1', label: 'Day one', date: '2026-03-27', startTime: '08:00', endTime: '16:30' }],
      venue: { places: [{ id: 'hall', name: 'Hall' }] },
    }));
    const panel = { title: 'Panel', description: 'Panel description.', dayId: 'day-1', startTime: '16:00', endTime: '17:15', placeId: 'hall' };
    await pushSessions([], [
      { id: 'keynote', title: 'Keynote', dayId: 'day-1', startTime: '16:00', endTime: '16:30', placeId: 'hall', status: 'dirty' },
      { id: 'panel', ...panel, visible: true, status: 'dirty' },
    ]);
    await screen.findByText(/“Keynote” is in this room from 4:00 to 4:30 PM\./);
    expect(screen.getByLabelText('Room')).toHaveAccessibleDescription(/“Keynote” is in this room from 4:00 to 4:30 PM\./);
    expect(screen.getByLabelText('End time')).toHaveAccessibleDescription(/This session ends at 5:15 PM, after the event day ends at 4:30 PM\./);
    fetch.mockResolvedValueOnce(response({ docId: 'panel', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  });

  it('opens a session that holds older 12-hour times with both times shown and no error', async () => {
    await renderAt('/admin/sessions/panel');
    await pushSessions([], [{
      id: 'panel', title: 'Panel', description: 'Panel description.', dayId: 'day-1', startTime: '9:00 AM', endTime: '1:00 PM', visible: true, status: 'dirty',
    }]);
    expect(await screen.findByLabelText('Start time')).toHaveValue('09:00');
    expect(screen.getByLabelText('End time')).toHaveValue('13:00');
    expect(screen.queryByText('End time must be after start time.')).not.toBeInTheDocument();
  });

  it('names the room clash of a draft parent that publishing this session also publishes', async () => {
    await renderAt('/admin/sessions/talk');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    act(() => configSubscriptions.get('event')({
      days: [{ id: 'day-1', label: 'Day one', date: '2026-03-27' }],
      venue: { places: [{ id: 'hall', name: 'Hall' }, { id: 'lab', name: 'Lab' }] },
    }));
    await pushSessions([
      { id: 'keynote', title: 'Keynote', description: 'About it.', dayId: 'day-1', startTime: '14:00', endTime: '15:00', placeId: 'hall', visible: true },
    ], [
      { id: 'block', title: 'Block', dayId: 'day-1', startTime: '13:00', endTime: '17:00', placeId: 'hall', status: 'dirty' },
      { id: 'talk', title: 'Talk', description: 'About it.', dayId: 'day-1', startTime: '14:00', endTime: '15:00', placeId: 'lab', parentId: 'block', status: 'dirty' },
    ]);
    const note = /Publishing this session also publishes “Block”, the unpublished session it is part of\. “Keynote” is in that session’s room from 2:00 to 3:00 PM\./;
    expect(await screen.findByText(note)).toBeInTheDocument();
    expect(screen.getByLabelText('Room')).toHaveAccessibleDescription(note);
    expect(screen.getByRole('link', { name: 'Open “Keynote”' })).toBeInTheDocument();
  });

  it('checks a stored legacy 12-hour time for room clashes by the clock, not as text', async () => {
    await renderAt('/admin/sessions/legacy');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    act(() => configSubscriptions.get('event')({
      days: [{ id: 'day-1', label: 'Day one', date: '2026-03-27' }],
      venue: { places: [{ id: 'hall', name: 'Hall' }] },
    }));
    await pushSessions([
      { id: 'legacy', title: 'Legacy', description: 'About it.', dayId: 'day-1', startTime: '9:00 AM', endTime: '10:00 AM', placeId: 'hall', visible: true },
      { id: 'other', title: 'Other', description: 'About it.', dayId: 'day-1', startTime: '09:30', endTime: '10:30', placeId: 'hall', visible: true },
    ], []);
    expect(await screen.findByText(/“Other” is in this room/)).toBeInTheDocument();
  });

  it('sends Spanish session fields only when the editor changes or removes the translation', async () => {
    await renderAt('/admin/sessions/panel');
    const panel = {
      id: 'panel', title: 'Panel', description: 'Panel description.', dayId: 'day-1',
      startTime: '09:15', endTime: '10:00', visible: true, status: 'dirty',
      translations: { es: { title: 'Título anterior' } },
    };
    await pushSessions([], [panel]);
    fireEvent.click(await screen.findByRole('button', { name: 'Spanish translation', exact: true }));
    const spanishTitle = screen.getByLabelText('Spanish public title');
    expect(spanishTitle).toHaveValue('Título anterior');

    await pushSessions([], [{ ...panel, translations: { es: { title: 'Título nuevo' } } }]);
    fireEvent.change(screen.getByLabelText('Public title'), { target: { value: 'Updated panel' } });
    fetch.mockResolvedValue(response({ docId: 'panel', status: 'dirty' }));
    const save = screen.getByRole('button', { name: 'Save draft', exact: true });
    fireEvent.click(save);
    expect(await screen.findByText('Draft saved. It is not live until you publish it.')).toBeInTheDocument();
    expect(bodyOf(0).fields.title).toBe('Updated panel');
    expect(bodyOf(0).fields).not.toHaveProperty('translations');

    fireEvent.change(spanishTitle, { target: { value: 'Título definitivo' } });
    fireEvent.click(save);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).fields.translations).toEqual({ es: { title: 'Título definitivo' } });
    await waitFor(() => expect(save).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: 'Remove Spanish translation' }));
    fireEvent.click(save);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(bodyOf(2).fields.translations).toBe('__cms_delete_field__');
  });

  it('edits the draft speaker references and can clear the last one on publish', async () => {
    await renderAt('/admin/sessions/panel');
    const panel = {
      id: 'panel', title: 'Panel', description: 'Panel description.', dayId: 'day-1',
      startTime: '09:15', endTime: '10:00', visible: true,
    };
    await pushSessions([{ ...panel, speakerIds: ['pat'] }], [
      { ...panel, speakerIds: ['rae'], status: 'dirty' },
    ]);
    await waitForListener(adminSubscriptions, 'speakers');
    act(() => adminSubscriptions.get('speakers')([
      { id: 'pat', firstName: 'Pat', lastName: 'Lee', status: 'draft' },
      { id: 'rae', firstName: 'Rae', lastName: 'Okonkwo', status: 'approved' },
      { id: 'removed', firstName: 'Former', lastName: 'Speaker', status: 'removed' },
    ]));
    const picker = await screen.findByRole('combobox', { name: 'Speaker to add' });
    const selected = screen.getByRole('list', { name: 'Session speakers' });
    expect(selected).toHaveTextContent('Rae Okonkwo');
    expect(selected).not.toHaveTextContent('Pat Lee');
    expect(within(picker).queryByRole('option', { name: 'Rae Okonkwo' })).toBeNull();
    expect(within(picker).queryByRole('option', { name: 'Former Speaker' })).toBeNull();

    fireEvent.change(picker, { target: { value: 'pat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add speaker' }));
    fireEvent.click(within(selected).getByRole('button', { name: 'Remove Rae Okonkwo' }));
    expect(picker).toHaveFocus();
    fetch.mockResolvedValueOnce(response({ docId: 'panel', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Draft saved. It is not live until you publish it.')).toBeInTheDocument();
    expect(bodyOf(0).fields.speakerIds).toEqual(['pat']);

    fireEvent.click(within(selected).getByRole('button', { name: 'Remove Pat Lee' }));
    fetch.mockResolvedValueOnce(response({ docId: 'panel', status: 'dirty', savedAt: 1790000000000 }))
      .mockResolvedValueOnce(response({ results: { cmsSchedule: { published: ['panel'], skipped: [] } } }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(bodyOf(1).fields.speakerIds).toEqual([]);
    expect(bodyOf(2)).toEqual({ collection: 'cmsSchedule', docIds: ['panel'], reviewedAt: { cmsSchedule: { panel: 1790000000000 } } });
  });

  it('waits for both revisions before it fills the form and saves the draft values', async () => {
    reportAdminCollectionsAtOnce = false;
    await renderAt('/admin/sessions/keynote');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    const live = {
      id: 'keynote', dayId: 'day-1', startTime: '09:00', endTime: '10:00',
      title: 'Old live title', description: 'Old live description.', visible: true,
    };
    const draft = {
      ...live, title: 'Unpublished title', description: 'Unpublished description.', status: 'dirty',
    };

    await waitForListener(adminSubscriptions, 'cmsSchedule');
    act(() => adminSubscriptions.get('cmsSchedule')([live]));
    expect(screen.getByText('Loading session…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Public title')).toBeNull();

    await waitForListener(adminSubscriptions, 'cmsSchedule_drafts');
    act(() => adminSubscriptions.get('cmsSchedule_drafts')([draft]));
    expect(await screen.findByLabelText('Public title')).toHaveValue('Unpublished title');

    fetch.mockResolvedValueOnce(response({ docId: 'keynote', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields).toMatchObject({
      title: 'Unpublished title',
      description: 'Unpublished description.',
    });
  });

  it('sends the session as opened, and keeps the typing on an edit conflict until theirs is loaded', async () => {
    await renderAt('/admin/sessions/keynote');
    const opened = { id: 'keynote', dayId: 'day-1', startTime: '09:00', endTime: '10:00', title: 'Opened title', description: 'About.', visible: true };
    await pushSessions([opened], []);
    fireEvent.change(await screen.findByLabelText('Public title'), { target: { value: 'Typed title' } });
    await pushSessions([{ ...opened, title: 'Their title' }], []);

    fetch.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code: 'edit-conflict', message: 'title: changed.', fields: ['title'] } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(bodyOf(0).expected).toMatchObject({ title: 'Opened title', dayId: 'day-1', startTime: '09:00' });
    expect(screen.getByLabelText('Public title')).toHaveValue('Typed title');

    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Public title')).toHaveValue('Their title');
    expect(screen.queryByText('Someone else changed this while you were editing')).toBeNull();
  });

  it('marks and links the field that stops a publish (issue 2622)', async () => {
    await renderAt('/admin/sessions/keynote');
    await pushSessions([{ id: 'keynote', dayId: 'day-1', startTime: '09:00', endTime: '10:00', title: 'Keynote', description: 'About.', visible: true }], []);
    fireEvent.change(await screen.findByLabelText('Public title'), { target: { value: 'New title' } });
    // checkSchedulePublishSet's words (functions/src/schedule/sessions.cjs).
    fetch.mockResolvedValueOnce(response({ docId: 'keynote', status: 'dirty' }))
      .mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: { code: 'bad-request',
        message: 'dayId: “Clinic A” is part of this session and is published on another day. Publish its change too, or keep this session on its day.' } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Day: “Clinic A” is part of this session/ }));
    expect(screen.getByLabelText('Day')).toHaveFocus();
  });

  it('keeps the form closed when the drafts listener fails before it reports', async () => {
    reportAdminCollectionsAtOnce = false;
    await renderAt('/admin/sessions/keynote');
    await waitFor(() => expect(adminErrors.has('cmsSchedule_drafts')).toBe(true));
    await waitForListener(adminSubscriptions, 'cmsSchedule');
    act(() => adminSubscriptions.get('cmsSchedule')([{
      id: 'keynote', dayId: 'day-1', title: 'Live title', description: 'Live description.',
    }]));
    act(() => adminErrors.get('cmsSchedule_drafts')(new Error('permission denied')));

    expect(await screen.findByText(/The session did not load/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Public title')).toBeNull();
  });

  it('closes an adopted editor when another admin deletes the live session', async () => {
    reportAdminCollectionsAtOnce = false;
    await renderAt('/admin/sessions/keynote');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    await pushSessions([{
      id: 'keynote', dayId: 'day-1', startTime: '09:00', endTime: '10:00',
      title: 'Keynote', description: 'Opening remarks.', visible: true,
    }], []);
    expect(await screen.findByLabelText('Public title')).toHaveValue('Keynote');

    await waitForListener(adminSubscriptions, 'cmsSchedule');
    act(() => adminSubscriptions.get('cmsSchedule')([]));

    expect(await screen.findByRole('heading', { name: 'No such session' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Public title')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('lists sessions in schedule order and keeps a child directly below its parent', async () => {
    await renderAt('/admin/sessions');
    await screen.findByRole('heading', { name: 'Sessions' });
    await pushSessions(
      [{ id: 'later', dayId: 'day-1', startTime: '10:00', title: 'Later', visible: true }],
      [
        { id: 'parent', dayId: 'day-1', startTime: '09:00', title: 'Parent', status: 'dirty' },
        { id: 'child', dayId: 'day-1', startTime: '11:00', title: 'Child', parentId: 'parent', status: 'dirty' },
      ],
    );
    const table = screen.getByRole('table');
    const titles = within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[1].querySelector('b').textContent);
    expect(titles).toEqual(['Parent', 'Child', 'Later']);
    expect(within(table).getByText('Part of Parent')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add session' })).toBeInTheDocument();
  });

  it('sorts When by time, names the zone on each event date, and marks a session stored without visibility hidden', async () => {
    await renderAt('/admin/sessions');
    await screen.findByRole('heading', { name: 'Sessions' });
    await waitFor(() => expect(configSubscriptions.get('event')).toBeTypeOf('function'));
    act(() => configSubscriptions.get('event')({
      timezone: 'America/New_York',
      days: [{ id: 'day-1', date: '2026-07-14' }],
    }));
    await pushSessions(
      [{ id: 'later', dayId: 'day-1', startTime: '10:00', title: 'Later' }],
      [
        { id: 'parent', dayId: 'day-1', startTime: '09:00', title: 'Parent', status: 'dirty', visible: true },
        { id: 'child', dayId: 'day-1', startTime: '11:00', title: 'Child', parentId: 'parent', status: 'dirty', visible: true },
      ],
    );
    expect(await screen.findByText('Times are in EDT.')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Sessions' });
    const titles = () => within(table).getAllByRole('row').slice(1)
      .map((row) => within(row).getAllByRole('cell')[1].querySelector('b').textContent);
    fireEvent.click(within(table).getByRole('button', { name: 'When' }));
    expect(titles()).toEqual(['Parent', 'Later', 'Child']);
    const later = within(table).getAllByRole('row').find((row) => within(row).queryByText('Later'));
    expect(within(later).getByText('Hidden from site')).toBeInTheDocument();
    // A draft that turns it on changes nothing on the site until it is published.
    await pushSessions(
      [{ id: 'later', dayId: 'day-1', startTime: '10:00', title: 'Later' }],
      [{ id: 'later', dayId: 'day-1', startTime: '10:00', title: 'Later', status: 'dirty', visible: true }],
    );
    const stillHidden = within(screen.getByRole('table', { name: 'Sessions' })).getAllByRole('row').find((row) => within(row).queryByText('Later'));
    expect(within(stillHidden).getByText('Hidden from site with unpublished changes')).toBeInTheDocument();

    // Across a clock change each time names its own zone.
    act(() => configSubscriptions.get('event')({
      timezone: 'America/New_York',
      days: [{ id: 'day-1', date: '2026-10-31' }, { id: 'day-2', date: '2026-11-02' }],
    }));
    await pushSessions([{ id: 'later', dayId: 'day-2', startTime: '10:00', title: 'Later' }], [
      { id: 'parent', dayId: 'day-1', startTime: '09:00', title: 'Parent', status: 'dirty', visible: true },
    ]);
    expect(await screen.findByText('Times are in EDT or EST.')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Sessions' })).toHaveTextContent('10:00 AM EST');

    // One session that runs across the change names the zone of each end.
    act(() => configSubscriptions.get('event')({
      timezone: 'America/New_York',
      days: [{ id: 'day-1', date: '2026-11-01' }],
    }));
    await pushSessions([{ id: 'late', dayId: 'day-1', startTime: '00:30', endTime: '02:30', title: 'Late', visible: true }], []);
    expect(await screen.findByText('Times are in EDT or EST.')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Sessions' })).toHaveTextContent('12:30 AM EDT–2:30 AM EST');
  });

  it('creates a draft through the generic schedule endpoint', async () => {
    await renderAt('/admin/sessions/new/session');
    await screen.findByRole('heading', { name: 'New session' });
    await waitFor(() => expect(adminSubscriptions.has('speakers')).toBe(true));
    act(() => adminSubscriptions.get('speakers')([
      { id: 'pat', firstName: 'Pat', lastName: 'Lee' },
    ]));
    fireEvent.change(screen.getByRole('combobox', { name: 'Speaker to add' }), { target: { value: 'pat' } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fetch.mockResolvedValueOnce(response({ docId: 'opening-session', status: 'dirty' }));
    fireEvent.change(screen.getByLabelText('Public title'), { target: { value: 'Opening session' } });
    expect(screen.queryByLabelText('Session id')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Public description'), { target: { value: 'Welcome everyone.' } });
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: 'day-1' } });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '09:00' } });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/cmsCreateContent$/);
    expect(bodyOf(0)).toMatchObject({
      collection: 'cmsSchedule',
      docId: 'opening-session',
      fields: { title: 'Opening session', dayId: 'day-1', startTime: '09:00', endTime: '10:00', speakerIds: ['pat'] },
    });
  });

  it('keeps an empty new session quiet until a save is attempted, then names every missing field', async () => {
    await renderAt('/admin/sessions/new/session');
    await screen.findByRole('heading', { name: 'New session' });
    expect(screen.queryByText(/Enter a public title\./)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Public title')).not.toHaveAttribute('aria-invalid');

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByText(/Enter a public title\./, { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText(/Select an event day\./, { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByLabelText('Public title')).toHaveFocus();
    const summary = screen.getByText(/^Fix \d+ things before saving\.$/).closest('[role="alert"]');
    fireEvent.click(within(summary).getByRole('button', { name: 'Select an event day.' }));
    expect(screen.getByLabelText('Day')).toHaveFocus();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('names a wrong time span after a save attempt, not while someone types', async () => {
    await renderAt('/admin/sessions/new/session');
    await screen.findByRole('heading', { name: 'New session' });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '10:00' } });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '09:00' } });
    expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
    expect(screen.queryByText(/End time must be after start time\./)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByText(/End time must be after start time\./, { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText(/Enter a public title\./, { selector: 'p' })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reuses the first session id when a save fails and the title changes', async () => {
    await renderAt('/admin/sessions/new/session');
    await screen.findByRole('heading', { name: 'New session' });
    fetch.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({ error: { code: 'unavailable', message: 'The draft service is down.' } }),
    });
    fireEvent.change(screen.getByLabelText('Public title'), { target: { value: 'Opening session' } });
    fireEvent.change(screen.getByLabelText('Public description'), { target: { value: 'Welcome everyone.' } });
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: 'day-1' } });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '09:00' } });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('The draft service is down.')).toBeInTheDocument();
    expect(bodyOf(0).docId).toBe('opening-session');

    fetch.mockResolvedValueOnce(response({ docId: 'opening-session', status: 'dirty' }));
    fireEvent.change(screen.getByLabelText('Public title'), { target: { value: 'Welcome remarks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).docId).toBe('opening-session');
    expect(bodyOf(1).fields.title).toBe('Welcome remarks');
  });

  it('saves a new session again under the same id after a lost answer, over what it sent before', async () => {
    await renderAt('/admin/sessions/new/session');
    await screen.findByRole('heading', { name: 'New session' });
    fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => ({}) });
    fireEvent.change(screen.getByLabelText('Public title'), { target: { value: 'Opening session' } });
    fireEvent.change(screen.getByLabelText('Public description'), { target: { value: 'Welcome everyone.' } });
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: 'day-1' } });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '09:00' } });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText(/could not tell if this was saved/i);

    fetch.mockResolvedValueOnce(response({ docId: 'opening-session', status: 'dirty' }));
    fireEvent.change(screen.getByLabelText('Public title'), { target: { value: 'Welcome remarks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(String(fetch.mock.calls[1][0])).toMatch(/\/cmsUpdateContent$/);
    expect(bodyOf(1)).toMatchObject({ docId: 'opening-session', fields: { title: 'Welcome remarks' }, expected: { title: 'Opening session' } });
  });

  it('updates the already-created draft after its first publish fails', async () => {
    await renderAt('/admin/sessions/new/session');
    await screen.findByRole('heading', { name: 'New session' });
    for (const [label, value] of [['Public title', 'Opening session'], ['Public description', 'Welcome.'], ['Day', 'day-1'], ['Start time', '09:00'], ['End time', '10:00']]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    fetch.mockResolvedValueOnce(response({ docId: 'opening-session', status: 'dirty' }))
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ error: { code: 'unavailable', message: 'Publishing is unavailable.' } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The draft is saved, and it is not published');
    expect(alert).toHaveTextContent('Publishing is unavailable.');
    await pushSessions([], [{ id: 'opening-session', dayId: 'day-1', title: 'Opening session', status: 'dirty' }]);
    expect(within(screen.getByLabelText(/^Part of/)).queryByRole('option', { name: 'Opening session' })).not.toBeInTheDocument();
    fetch.mockResolvedValueOnce(response({ docId: 'opening-session', status: 'dirty' }));
    fireEvent.change(screen.getByLabelText('Public title'), { target: { value: 'Welcome remarks' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(String(fetch.mock.calls[2][0])).toMatch(/\/cmsUpdateContent$/);
    expect(bodyOf(2)).toMatchObject({ docId: 'opening-session', fields: { title: 'Welcome remarks' } });
  });

  it('sends the no-materials mark the staff member sets', async () => {
    await renderAt('/admin/sessions/new/session');
    await screen.findByRole('heading', { name: 'New session' });
    fireEvent.change(screen.getByLabelText('Public title'), { target: { value: 'Fireside chat' } });
    fireEvent.change(screen.getByLabelText('Public description'), { target: { value: 'A conversation.' } });
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: 'day-1' } });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '09:00' } });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '10:00' } });
    const mark = screen.getByLabelText('Request speaker materials');
    expect(mark).toBeChecked();
    expect(screen.getByText(/Turn off for sessions that do not need slides or other files/)).toBeInTheDocument();

    fireEvent.click(mark);
    fetch.mockResolvedValueOnce(response({ docId: 'fireside-chat', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields.materialsNotNeeded).toBe(true);
  });

  it('marks a session as cancelled and back, names its talks that are still on, and offers a draft email once the site shows it', async () => {
    await renderAt('/admin/sessions/block');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    act(() => configSubscriptions.get('event')({ days: [{ id: 'day-1', label: 'Day one', date: '2026-03-27' }] }));
    const block = { id: 'block', title: 'Lightning block', description: 'Talks.', dayId: 'day-1', startTime: '09:00', endTime: '10:00', visible: true };
    const talks = [
      { ...block, id: 'talk-on', title: 'Talk on', parentId: 'block' },
      { ...block, id: 'talk-off', title: 'Talk off', parentId: 'block', cancelled: true },
    ];
    await pushSessions([block, ...talks], []);
    const mark = await screen.findByLabelText('This session is cancelled');
    expect(mark).not.toBeChecked();
    expect(screen.queryByRole('link', { name: 'Open a draft email' })).toBeNull();
    fireEvent.click(mark);
    expect(screen.getByText(/not cancelled yet: “Talk on”\./)).toBeInTheDocument();
    fetch.mockResolvedValueOnce(response({ docId: 'block', status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields.cancelled).toBe(true);
    // A cancellation or a move saved on a talk is not on the site either.
    const talkOn = talks.find((talk) => talk.title === 'Talk on');
    await pushSessions([block, ...talks], [{ ...talkOn, cancelled: true, status: 'dirty' }]);
    expect(screen.getByText(/not cancelled yet: “Talk on”\./)).toBeInTheDocument();
    await pushSessions([block, ...talks], [{ ...talkOn, parentId: null, status: 'dirty' }]);
    expect(screen.getByText(/not cancelled yet: “Talk on”\./)).toBeInTheDocument();
    // A saved draft is not on the site yet, so there is nothing to tell people.
    await pushSessions([block, ...talks], [{ ...block, cancelled: true, status: 'dirty' }]);
    expect(screen.queryByRole('link', { name: 'Open a draft email' })).toBeNull();
    await pushSessions([{ ...block, cancelled: true }, ...talks], []);
    expect(await screen.findByRole('link', { name: 'Open a draft email' })).toHaveAttribute('href', '/admin/announcements');
    fetch.mockResolvedValueOnce(response({ docId: 'block', status: 'dirty' }));
    fireEvent.click(screen.getByLabelText('This session is cancelled'));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).fields.cancelled).toBeNull();
  });

  it('sends the recording link, and refuses an unsafe one before it reaches the server', async () => {
    await renderAt('/admin/sessions/new/session');
    await screen.findByRole('heading', { name: 'New session' });
    fireEvent.change(screen.getByLabelText('Public title'), { target: { value: 'Opening session' } });
    fireEvent.change(screen.getByLabelText('Public description'), { target: { value: 'Welcome everyone.' } });
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: 'day-1' } });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '09:00' } });
    fireEvent.change(screen.getByLabelText('End time'), { target: { value: '10:00' } });

    const field = screen.getByLabelText(/^Recording link/);
    // A scheme with no slashes is the typo an operator cannot see, and it
    // is the one the old protocol-only check let through: stored, it
    // resolves as a path on the event's own site rather than reaching the
    // video host at all. The editor refuses it for the same reason the
    // server does, and with the same wording.
    for (const bad of ['javascript:alert(1)', 'https:video.example.org/watch', '//video.example.org/x']) {
      fireEvent.change(field, { target: { value: bad } });
      fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
      expect(
        await screen.findByText('Enter a link that starts with http:// or https://.', { selector: 'p' }),
        `accepted ${bad}`,
      ).toBeInTheDocument();
      expect(field).toHaveAttribute('aria-invalid', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
      expect(fetch).not.toHaveBeenCalled();
    }

    fetch.mockResolvedValueOnce(response({ docId: 'opening-session', status: 'dirty' }));
    fireEvent.change(field, { target: { value: 'https://video.example.org/watch?v=abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields.recordingUrl).toBe('https://video.example.org/watch?v=abc');
  });

  it('answers an invalid save instead of going quiet', async () => {
    // A disabled control announces nothing. An operator who presses Save
    // with a bad field used to get silence; the control now stays enabled,
    // sends nothing, and puts the operator on the field that stopped it.
    await renderAt('/admin/sessions/new/session');
    await screen.findByRole('heading', { name: 'New session' });

    for (const name of ['Save draft', 'Publish']) {
      expect(screen.getByRole('button', { name })).toBeEnabled();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(fetch).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement).toHaveAttribute('aria-invalid', 'true');
    });
    // The field that has focus is the first invalid one in the form.
    const marked = document.querySelectorAll('[aria-invalid="true"]');
    expect(marked[0]).toBe(document.activeElement);
  });

  it('keeps creation separate from a session named new and encodes edit links', async () => {
    await renderAt('/admin/sessions');
    await screen.findByRole('heading', { name: 'Sessions' });
    await pushSessions([], [
      { id: 'new', dayId: 'day-1', title: 'Named new', status: 'dirty' },
      { id: 'panel?day2#room', dayId: 'day-1', title: 'Panel', status: 'dirty' },
    ]);

    expect(screen.getByRole('link', { name: 'Add session' }))
      .toHaveAttribute('href', '/admin/sessions/new/session');
    fireEvent.click(screen.getByRole('button', { name: 'Named new' }));
    expect(await screen.findByRole('dialog', { name: 'Named new' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The id is encoded on the way into the address, so the panel finds it.
    fireEvent.click(screen.getByRole('button', { name: 'Panel' }));
    expect(await screen.findByRole('dialog', { name: 'Panel' })).toBeInTheDocument();
  });

  it('resumes a part-way bulk publish with the queue id', async () => {
    await renderAt('/admin/sessions');
    await screen.findByRole('heading', { name: 'Sessions' });
    await pushSessions([], [
      { id: 'opening', dayId: 'day-1', title: 'Opening', status: 'dirty' },
    ]);
    fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({
          error: { code: 'publish-failed', message: 'Publish failed part-way.' },
          queueId: 'queue-42',
        }),
      })
      .mockResolvedValueOnce(response({
        results: { cmsSchedule: { published: ['opening'], skipped: [] } },
      }));

    fireEvent.click(screen.getByRole('button', { name: 'Publish all (1)' }));
    const resume = await screen.findByRole('button', { name: 'Resume publish' });
    await pushSessions([{ id: 'opening', dayId: 'day-1', title: 'Opening' }], [
      { id: 'later', dayId: 'day-1', title: 'Later draft', status: 'dirty' },
    ]);
    fireEvent.click(resume);

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toEqual({ queueId: 'queue-42' });
    expect(await screen.findByText('Published. The public site picks it up live.', { selector: 'p[role="status"]' })).toBeInTheDocument();
  });

  // The panel's address is a sibling of the list under the admin layout, so
  // a plain navigate('..') went to the admin index. Close names the list.
  it('returns to the sessions list on Close', async () => {
    await renderAt('/admin/sessions/child');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    await pushSessions([], [
      {
        id: 'child', dayId: 'day-1', startTime: '09:30', endTime: '10:00',
        title: 'Child', description: 'Child session.', status: 'dirty',
      },
    ]);
    expect(await screen.findByDisplayValue('Child')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('heading', { level: 1, name: 'Sessions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Child' })).toBeInTheDocument();
  });

  it('publishes a draft-only parent with its child', async () => {
    await renderAt('/admin/sessions/child');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    await pushSessions([], [
      {
        id: 'parent', dayId: 'day-1', startTime: '09:00', endTime: '11:00',
        title: 'Parent', description: 'Parent session.', status: 'dirty',
      },
      {
        id: 'child', dayId: 'day-1', startTime: '09:30', endTime: '10:00',
        title: 'Child', description: 'Child session.', parentId: 'parent', status: 'dirty',
      },
    ]);
    expect(await screen.findByDisplayValue('Child')).toBeInTheDocument();
    fetch
      .mockResolvedValueOnce(response({ docId: 'child', status: 'dirty' }))
      .mockResolvedValueOnce(response({
        results: { cmsSchedule: { published: ['parent', 'child'], skipped: [] } },
      }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(String(fetch.mock.calls[1][0])).toMatch(/\/cmsPublish$/);
    expect(bodyOf(1).docIds).toEqual(['parent', 'child']);
  });

  it('publishes the parent chosen in the form, not the parent stored before the edit', async () => {
    await renderAt('/admin/sessions/child');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    await pushSessions([], [
      {
        id: 'old-parent', dayId: 'day-1', startTime: '09:00', endTime: '11:00',
        title: 'Old parent', description: 'The stored parent.', status: 'dirty',
      },
      {
        id: 'new-parent', dayId: 'day-1', startTime: '11:00', endTime: '12:00',
        title: 'New parent', description: 'The chosen parent.', status: 'dirty',
      },
      {
        id: 'child', dayId: 'day-1', startTime: '09:30', endTime: '10:00',
        title: 'Child', description: 'Child session.', parentId: 'old-parent', status: 'dirty',
      },
    ]);
    expect(await screen.findByDisplayValue('Child')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Part of/), { target: { value: 'new-parent' } });
    fetch
      .mockResolvedValueOnce(response({ docId: 'child', status: 'dirty' }))
      .mockResolvedValueOnce(response({
        results: { cmsSchedule: { published: ['new-parent', 'child'], skipped: [] } },
      }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1).docIds).toEqual(['new-parent', 'child']);
  });

  it('names each day with its date and the event time zone at the times (issue 2005)', async () => {
    await renderAt('/admin/sessions/new/session');
    await waitFor(() => expect(configSubscriptions.get('event')).toBeTypeOf('function'));
    act(() => configSubscriptions.get('event')({
      timezone: 'America/New_York',
      days: [{ id: 'day-1', label: 'Day 1', date: '2026-03-27' }, { id: 'day-2', label: 'Reception' }],
    }));
    expect(await screen.findByRole('option', { name: 'Day 1 · Friday, March 27' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Reception · no date set yet' })).toBeInTheDocument();
    const zone = 'Start and end times are in the event time zone, Eastern Time (America/New_York).';
    expect(screen.getByLabelText('Start time')).toHaveAccessibleDescription(zone);
    expect(screen.getByLabelText('End time')).toHaveAccessibleDescription(zone);

    act(() => configSubscriptions.get('event')({ timezone: '', days: [{ id: 'day-1', label: 'Day 1', date: '2026-03-27' }] }));
    expect(await screen.findByText('The event has no time zone set. Set it in Event settings.')).toBeInTheDocument();
  });

  it('names a saved day that no longer exists, rather than showing "no day chosen" (issue 248)', async () => {
    // A <select> whose value matches none of its <option>s falls back to
    // showing the first option — "Select a day" — even though the stored
    // value is still 'day-9'. That reads as an empty field to an operator
    // who never touched it, so the actual stored value needs its own
    // option, named plainly, never the bare id standing in as if it were a
    // real day's name.
    await renderAt('/admin/sessions/orphan');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    await pushSessions([], [
      { id: 'orphan', dayId: 'day-9', title: 'Orphan', description: 'On a removed day.', status: 'dirty' },
    ]);
    const select = await screen.findByLabelText('Day');
    expect(select).toHaveValue('day-9');
    expect(screen.getByRole('option', { name: 'Choose a different event day' })).toBeInTheDocument();
  });

  it('flags room and speaker clashes in the list and links each one to the other session', async () => {
    await renderAt('/admin/sessions/panel');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    act(() => configSubscriptions.get('event')({
      days: [{ id: 'day-1', label: 'Day one', date: '2026-03-27', startTime: '08:00', endTime: '16:30' }],
      venue: { places: [{ id: 'hall', name: 'Hall' }, { id: 'loft', name: 'Loft' }] },
    }));
    const base = { dayId: 'day-1', description: 'About it.', visible: true };
    await pushSessions([
      { ...base, id: 'panel', title: 'Panel', startTime: '10:00', endTime: '11:00', placeId: 'hall', speakerIds: ['pat'] },
      { ...base, id: 'keynote', title: 'Keynote', startTime: '10:30', endTime: '11:30', placeId: 'hall' },
      { ...base, id: 'workshop', title: 'Workshop', startTime: '10:15', endTime: '10:45', placeId: 'loft', speakerIds: ['pat', 'rae'] },
      { ...base, id: 'lunch', title: 'Lunch', startTime: '12:00', endTime: '13:00', placeId: 'hall', speakerIds: ['pat'] },
    ], []);
    await waitForListener(adminSubscriptions, 'speakers');
    act(() => adminSubscriptions.get('speakers')([
      { id: 'pat', firstName: 'Pat', lastName: 'Lee', status: 'approved' },
      { id: 'rae', firstName: 'Rae', lastName: 'Okonkwo', status: 'approved' },
    ]));
    const panel = await screen.findByRole('dialog', { name: 'Panel' });
    expect(within(panel).getByLabelText('Room')).toHaveAccessibleDescription(/“Keynote” is in this room/);
    expect(within(panel).getByLabelText('Speaker to add')).toHaveAccessibleDescription(/Pat Lee is also in “Workshop” from 10:15 to 10:45 AM\. You can still save\./);
    // A speaker picked but not yet added counts, since Save adds them.
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Speaker to add' }), { target: { value: 'rae' } });
    expect(within(panel).getByLabelText('Speaker to add')).toHaveAccessibleDescription(/Pat Lee and Rae Okonkwo are also in “Workshop”/);
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Speaker to add' }), { target: { value: '' } });
    // Each clash links to the other session, and the panel moves to it.
    fireEvent.click(within(panel).getByRole('link', { name: 'Open “Workshop”' }));
    const workshop = await screen.findByRole('dialog', { name: 'Workshop' });
    expect(within(workshop).getByLabelText('Public title')).toHaveValue('Workshop');
    fireEvent.click(within(workshop).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const rowOf = (title) => screen.getByRole('button', { name: title }).closest('tr');
    expect(within(rowOf('Panel')).getByText('Room clash')).toBeInTheDocument();
    expect(within(rowOf('Panel')).getByText('Speaker clash')).toBeInTheDocument();
    expect(within(rowOf('Keynote')).queryByText('Speaker clash')).toBeNull();
    expect(within(rowOf('Lunch')).queryByText(/clash/)).toBeNull();
    fireEvent.click(within(screen.getByRole('group', { name: 'Show sessions' })).getByRole('button', { name: /Clashes/ }));
    expect(screen.getByText('3 of 4 sessions share a room or a speaker with another session at the same time')).toBeInTheDocument();
  });

  it('publishes the selected sessions with any draft parent they need', async () => {
    await renderAt('/admin/sessions');
    await screen.findByRole('heading', { name: 'Sessions' });
    await pushSessions([{ id: 'live', dayId: 'day-1', startTime: '08:00', title: 'Live one', visible: true }], [
      { id: 'parent', dayId: 'day-1', startTime: '09:00', endTime: '12:00', title: 'Parent', status: 'dirty' },
      { id: 'child', dayId: 'day-1', startTime: '10:00', endTime: '11:00', title: 'Child', parentId: 'parent', status: 'dirty' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Publish selected' }));
    expect(await screen.findByText('Select the sessions to publish first.')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    const table = screen.getByRole('table');
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Select Child' }));
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Select Live one' }));
    fetch.mockResolvedValueOnce(response({ results: { cmsSchedule: { published: ['child', 'parent'], skipped: [] } } }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish selected' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).collection).toBe('cmsSchedule');
    expect([...bodyOf(0).docIds].sort()).toEqual(['child', 'parent']);
  });

  it('says what the site shows now apart from what a publish will change', async () => {
    await renderAt('/admin/sessions/talk');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    const talk = { id: 'talk', dayId: 'day-1', title: 'Talk', description: 'About it.', startTime: '09:00', endTime: '10:00' };
    await pushSessions([{ ...talk, visible: true }], []);
    const panel = await screen.findByRole('dialog', { name: 'Talk' });
    fireEvent.click(within(panel).getByRole('switch', { name: 'Show on the schedule' }));
    expect(within(panel).getByText('On the site until you publish; then hidden from it.')).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('switch', { name: 'Show on the schedule' }));
    expect(within(panel).getByText('The schedule')).toBeInTheDocument();
    await pushSessions([{ ...talk, visible: false }], []);
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }));
    const hidden = await screen.findByRole('dialog', { name: 'Talk' });
    expect(within(hidden).getByText('Hidden from the site. Turn on Show on the schedule and publish to list it.')).toBeInTheDocument();
    fireEvent.click(within(hidden).getByRole('switch', { name: 'Show on the schedule' }));
    expect(within(hidden).getByText('Hidden from the site now. It shows in these places once you publish.')).toBeInTheDocument();

    // A stored session with no visibility field is not on the public schedule either.
    fireEvent.click(within(hidden).getByRole('switch', { name: 'Show on the schedule' }));
    fireEvent.click(within(hidden).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await pushSessions([talk], []);
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }));
    const legacy = await screen.findByRole('dialog', { name: 'Talk' });
    expect(within(legacy).getByText('Hidden from the site now. It shows in these places once you publish.')).toBeInTheDocument();
  });

  it('says the site shows no session while the schedule feature is off', async () => {
    await renderAt('/admin/sessions/talk');
    await waitFor(() => expect(configSubscriptions.has('features')).toBe(true));
    act(() => configSubscriptions.get('features')({ schedule: false }));
    const talk = { id: 'talk', dayId: 'day-1', title: 'Talk', description: 'About it.', startTime: '09:00', endTime: '10:00' };
    await pushSessions([{ ...talk, visible: true }], []);
    const panel = await screen.findByRole('dialog', { name: 'Talk' });
    expect(within(panel).getByText('Nowhere on the site: the schedule is turned off for this event, so the site shows no sessions.')).toBeInTheDocument();
    expect(within(panel).getByText('Once the schedule is on, a published session shows in these places:')).toBeInTheDocument();
    expect(within(panel).queryByText('A change shows in each of these places once you publish it.')).toBeNull();
  });

  it('says speaker names are unavailable when the speakers listener fails, not that a session has none', async () => {
    await renderAt('/admin/sessions');
    await waitFor(() => expect(adminErrors.has('speakers')).toBe(true));
    act(() => adminErrors.get('speakers')(new Error('denied')));
    const base = { dayId: 'day-1', description: 'About it.', startTime: '09:00', endTime: '10:00', visible: true };
    await pushSessions([
      { ...base, id: 'panel', title: 'Panel', speakerIds: ['ada'] },
      { ...base, id: 'solo', title: 'Solo', startTime: '11:00', endTime: '12:00' },
    ], []);
    const panelRow = (await screen.findByRole('button', { name: 'Panel' })).closest('tr');
    expect(within(panelRow).getByText('Speaker names unavailable')).toBeInTheDocument();
    const soloRow = screen.getByRole('button', { name: 'Solo' }).closest('tr');
    expect(within(soloRow).getByText('No speakers')).toBeInTheDocument();
    // A search by speaker hides the row, so the notice above the list says names are missing.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Ada' } });
    expect(screen.queryByRole('button', { name: 'Panel' })).toBeNull();
    expect(screen.getByText('Speaker names did not load, so a search by speaker can miss sessions.')).toBeInTheDocument();
  });

  it('lists speaker pages only while the speaker directory is on', async () => {
    await renderAt('/admin/sessions/talk');
    await waitFor(() => expect(configSubscriptions.has('features')).toBe(true));
    act(() => configSubscriptions.get('features')({ schedule: true, speakers: false }));
    await waitFor(() => expect(adminSubscriptions.has('speakers')).toBe(true));
    act(() => adminSubscriptions.get('speakers')([{ id: 'ada', firstName: 'Ada', lastName: 'Lovelace', status: 'approved', slug: 'ada' }]));
    const talk = { id: 'talk', dayId: 'day-1', title: 'Talk', description: 'About it.', startTime: '09:00', endTime: '10:00', speakerIds: ['ada'] };
    await pushSessions([{ ...talk, visible: true }], []);
    const panel = await screen.findByRole('dialog', { name: 'Talk' });
    expect(within(panel).getByText('The schedule')).toBeInTheDocument();
    expect(within(panel).queryByText(/Ada Lovelace’s page/)).toBeNull();
    act(() => configSubscriptions.get('features')({ schedule: true, speakers: true }));
    expect(within(panel).getByText(/Ada Lovelace’s page/)).toBeInTheDocument();
  });

  it('shows a day-by-room grid, and a session opened from it closes back to the grid', async () => {
    await renderAt('/admin/sessions');
    await screen.findByRole('heading', { name: 'Sessions' });
    act(() => configSubscriptions.get('event')({
      days: [
        { id: 'day-1', label: 'Day one', date: '2026-03-27' },
        { id: 'day-2', label: 'Day two', date: '2026-03-28' },
      ],
      venue: { places: [{ id: 'hall', name: 'Hall' }, { id: 'loft', name: 'Loft' }] },
    }));
    const base = { description: 'About it.', visible: true };
    await pushSessions([
      { ...base, id: 'opening', dayId: 'day-1', title: 'Opening', startTime: '09:00', endTime: '10:00', placeId: 'hall' },
      { ...base, id: 'clash', dayId: 'day-1', title: 'Clash', startTime: '09:30', endTime: '10:30', placeId: 'hall' },
      { ...base, id: 'loft-talk', dayId: 'day-1', title: 'Loft talk', startTime: '09:00', endTime: '10:00', placeId: 'loft' },
      { ...base, id: 'close', dayId: 'day-2', title: 'Closing', startTime: '16:05', endTime: '17:00' },
    ], []);
    // A search made in the list is still there after a look at the grid.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Loft' } });
    fireEvent.click(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: 'Schedule' }));
    const grid = await screen.findByRole('list', { name: 'Day one, by room' });
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('3 sessions on Day one, 2 with a clash')).toBeInTheDocument();
    const opening = within(grid).getByRole('button', { name: /Opening/ });
    expect(opening).toHaveTextContent('9:00–10:00 AM');
    expect(opening).toHaveTextContent('Room clash');
    expect(within(grid).getByRole('button', { name: /Loft talk/ })).not.toHaveTextContent('clash');
    fireEvent.click(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: 'List' }));
    expect(screen.getByRole('searchbox')).toHaveValue('Loft');
    fireEvent.click(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: 'Schedule' }));

    fireEvent.click(within(screen.getByRole('group', { name: 'Day' })).getByRole('button', { name: /Day two/ }));
    expect(await screen.findByRole('list', { name: 'Day two, by room' })).toHaveTextContent('Closing');
    // A start between quarter hours sits on a whole grid line.
    expect(screen.getByRole('button', { name: /Closing/ }).closest('li').style.gridRow).toBe('2 / 6');
    fireEvent.click(within(screen.getByRole('list', { name: 'Day two, by room' })).getByRole('button', { name: /Closing/ }));
    expect(await screen.findByRole('dialog', { name: 'Closing' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Schedule', pressed: true })).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows a stored time the formatter cannot place in the grid with its end', async () => {
    await renderAt('/admin/sessions?view=schedule');
    await screen.findByRole('heading', { name: 'Sessions' });
    await pushSessions([
      { id: 'legacy', dayId: 'day-9', title: 'Legacy', startTime: '9:00 AM', endTime: '10:00 AM', visible: true },
      { id: 'unread', dayId: 'day-9', title: 'Unread', startTime: 'nine', location: 'Annex', visible: true },
    ], []);
    const block = await screen.findByRole('button', { name: /Legacy/ });
    expect(block).toHaveTextContent('9:00 AM–10:00 AM');
    // A start the grid cannot read is listed under it with what is stored.
    const unread = screen.getByRole('button', { name: /Unread/ });
    expect(unread).toHaveTextContent('nine, a start time the grid cannot read');
    expect(unread).toHaveTextContent('Annex');
  });

  it('says that the preview opens a new tab, inside the link name (issue 236)', async () => {
    // A new tab is a change of context. A reader who can see the page reads
    // it off the tab strip; a reader using a screen reader gets no signal
    // at all unless the sentence is part of the link's own name.
    await renderAt('/admin/sessions/child');
    await waitFor(() => expect(adminSubscriptions.has('cmsSchedule_drafts')).toBe(true));
    await pushSessions([], [
      {
        id: 'child', dayId: 'day-1', startTime: '09:30', endTime: '10:00',
        title: 'Child', description: 'Child session.', status: 'dirty',
      },
    ]);
    expect(await screen.findByDisplayValue('Child')).toBeInTheDocument();
    const preview = screen.getByRole('link', { name: /Preview draft/ });
    expect(preview).toHaveAttribute('target', '_blank');
    expect(preview).toHaveAccessibleName(`Preview draft (${NEW_TAB_NOTE})`);
  });

  // SESSION POPULARITY (issue #182): the Most saved panel above the day
  // groups, from the public sessionBookmarks counts.
  describe('the Most saved panel', () => {
    const LIVE = [
      { id: 'keynote', dayId: 'day-1', startTime: '09:00', title: 'Keynote', visible: true },
      { id: 'audience', dayId: 'day-1', startTime: '10:00', title: 'Audience research', visible: true },
      { id: 'lunch', dayId: 'day-1', startTime: '12:00', title: 'Lunch', visible: true },
      { id: 'data', dayId: 'day-2', startTime: '09:00', title: 'Data desk', visible: true },
      { id: 'lost', dayId: 'day-9', startTime: '09:00', title: 'Lost day', visible: true },
    ];
    const DRAFTS = [
      { id: 'fresh', dayId: 'day-1', startTime: '15:00', title: 'Fresh draft', status: 'dirty' },
    ];

    async function openSessions(features = { sessionBookmarks: true }) {
      await renderAt('/admin/sessions');
      await screen.findByRole('heading', { name: 'Sessions' });
      // These synthetic sessions span two client days. The historical
      // NC Local demo has one Friday, so configure this test's own days.
      await waitFor(() => expect(configSubscriptions.has('event')).toBe(true));
      act(() => configSubscriptions.get('event')({ days: [
        { id: 'day-1', label: 'Day one', date: '2026-03-27', startTime: '08:00', endTime: '16:30' },
        { id: 'day-2', label: 'Day two', date: '2026-03-28', startTime: '08:00', endTime: '16:30' },
      ] }));
      if (features) {
        await waitFor(() => expect(configSubscriptions.has('features')).toBe(true));
        act(() => configSubscriptions.get('features')(features));
      }
      await pushSessions(LIVE, DRAFTS);
      return (await screen.findByRole('heading', { name: 'Most saved' })).closest('section');
    }

    it('orders the sessions by saves, most first, with the day each is on', async () => {
      const panel = await openSessions();
      act(() => bookmarkCounts.onNext(new Map([['keynote', 3], ['data', 12], ['lost', 7], ['gone', 40]])));

      const table = within(panel).getByRole('table', { name: 'Sessions by saves, most first.' });
      const rows = within(table).getAllByRole('row').slice(1)
        .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent));
      // Neither title order nor schedule order: count order. A count for a
      // session that no longer exists is left out.
      expect(rows).toEqual([
        ['Data desk', 'Day two', '12'],
        ['Lost day', 'Not on a configured day', '7'],
        ['Keynote', 'Day one', '3'],
      ]);
      expect(within(table).getByRole('columnheader', { name: 'Saved' })).toHaveAttribute('aria-sort', 'descending');
      expect(within(table).getByRole('link', { name: 'Data desk' })).toHaveAttribute('href', '/admin/sessions/data');
      // The region scrolls on its own, and a keyboard can reach it.
      const region = within(panel).getByRole('region', { name: 'Sessions by saves, most first.' });
      expect(region).toHaveAttribute('tabindex', '0');
      expect(region.className).toMatch(/max-h-\[20rem\]/);
      // Audience research and Lunch are on the site with no saves; the draft
      // cannot have been saved, so it is not counted.
      expect(panel.textContent).toContain('2 sessions on the site have no saves yet.');
      expect(panel.textContent).not.toContain('Saving sessions is off');
    });

    it('states when no session has been saved', async () => {
      const panel = await openSessions();
      act(() => bookmarkCounts.onNext(new Map()));
      expect(within(panel).getByText('No session has been saved yet.')).toBeInTheDocument();
      expect(within(panel).queryByRole('table')).toBeNull();
      expect(panel.textContent).toContain('5 sessions on the site have no saves yet.');
    });

    it('says the counts cannot change while saving sessions is off', async () => {
      const panel = await openSessions({ sessionBookmarks: false });
      act(() => bookmarkCounts.onNext(new Map([['keynote', 1]])));
      expect(panel.textContent).toContain('Saving sessions is off for this event, so these counts do not change.');
      expect(within(panel).getByRole('table')).toBeInTheDocument();
    });

    it('says it is loading until the first counts arrive, and keeps the last counts when the listener fails', async () => {
      const panel = await openSessions();
      expect(within(panel).getByText('Loading saves…', { selector: '.loading-status__label' })).toBeInTheDocument();

      act(() => bookmarkCounts.onNext(new Map([['audience', 2]])));
      expect(within(panel).queryByText('Loading saves…', { selector: '.loading-status__label' })).toBeNull();
      act(() => bookmarkCounts.onError(new Error('unavailable')));
      expect(within(panel).queryByText(/lost the connection/)).toBeNull();
      expect(within(panel).getByRole('link', { name: 'Audience research' })).toBeInTheDocument();

      act(() => bookmarkCounts.onNext(new Map([['audience', 3]])));
      expect(within(panel).getAllByRole('cell').map((cell) => cell.textContent)).toContain('3');
    });

    it('says so when the counts fail before any arrive', async () => {
      const panel = await openSessions();
      act(() => bookmarkCounts.onError(new Error('unavailable')));
      expect(within(panel).getByText('We could not load the saves. We keep trying.')).toBeInTheDocument();
      expect(within(panel).queryByText('Loading saves…', { selector: '.loading-status__label' })).toBeNull();
    });

    it('puts the panel after the list, so its own load never moves the rows', async () => {
      const panel = await openSessions();
      act(() => bookmarkCounts.onNext(new Map([['keynote', 3]])));
      expect(screen.getAllByRole('table')[0].compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(panel).getByRole('link', { name: 'Keynote' })).toBeInTheDocument();
    });

    it('draws no panel while there are no sessions', async () => {
      await renderAt('/admin/sessions');
      await screen.findByRole('heading', { name: 'Sessions' });
      await pushSessions([], []);
      expect(await screen.findByRole('heading', { name: 'No sessions yet' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Most saved' })).toBeNull();
    });
  });
});
