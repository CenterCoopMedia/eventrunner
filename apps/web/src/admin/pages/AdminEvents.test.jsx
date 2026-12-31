// The event list, editor and organizer profile (#685), rendered through the
// whole app at their real admin routes, with the endpoints behind fetch.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';

const adminSubscriptions = new Map();
const adminErrors = new Map();
// When true, the admin listeners attach but deliver nothing yet: the window
// in which a page is still loading.
let holdAdminCollections = false;
let organizer = null;
// event_private/{id}, as the admin listener gives it; `meeting.push` delivers a newer one.
const meeting = { stored: null, push: null };
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    adminSubscriptions.set(name, onNext);
    adminErrors.set(name, onError);
    if (!holdAdminCollections) onNext([]);
    return () => adminSubscriptions.delete(name);
  },
  subscribeAdminDoc: (path, onNext) => {
    if (path.startsWith('event_private/')) meeting.push = onNext;
    onNext(path.startsWith('event_private/') ? meeting.stored : organizer);
    return () => {};
  },
}));
vi.mock('../../lib/errorReporting.js', async (importOriginal) => ({ ...(await importOriginal()), isClientErrorReportingEnabled: () => true }));
vi.mock('../../lib/clientErrorReport.js', async (importOriginal) => ({ ...(await importOriginal()), reportClientError: vi.fn(async () => true) }));
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: (id, onNext) => {
    if (id === 'features') onNext({ events: true });
    return () => {};
  },
}));
const contentSubscriptions = new Map();
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: (name, _readSource, onNext, onConfirmed) => {
    contentSubscriptions.set(name, { onNext, onConfirmed });
    return () => contentSubscriptions.delete(name);
  },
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
import { markTourDone } from '../tourState.js';
import { waitForListener } from '../testListeners.js';
import { reportClientError } from '../../lib/clientErrorReport.js';

let currentPath = '';
let go = null;
function PathProbe() {
  currentPath = useLocation().pathname;
  go = useNavigate();
  return null;
}

function response(body) {
  return { ok: true, status: 200, json: async () => body };
}

function refused(status, error) {
  return { ok: false, status, json: async () => ({ error }) };
}

const askAboutEmail = (count, more) => refused(409, { code: 'signup-email-choice', message: 'Choose.', signups: [{ eventId: 'Clinic', count, ...more }] });

function published(ids) {
  return response({ results: { cmsEvents: { published: ids, skipped: [] } } });
}

async function renderAt(path) {
  render(
    <MemoryRouter
      initialEntries={[path]}
    >
      <App />
      <PathProbe />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
  }, { timeout: 10_000 });
}

async function pushEvents(live, drafts) {
  await waitForListener(adminSubscriptions, 'cmsEvents', 'cmsEvents_drafts');
  act(() => {
    adminSubscriptions.get('cmsEvents')(live);
    adminSubscriptions.get('cmsEvents_drafts')(drafts);
  });
}

const endpointOf = (index) => String(fetch.mock.calls[index][0]).split('/').at(-1);
const bodyOf = (index) => JSON.parse(fetch.mock.calls[index][1].body);

const NEXT_YEAR = new Date().getUTCFullYear() + 1;
const event = (id, more) => ({
  id, title: id, startsAt: `${NEXT_YEAR}-03-01T18:00:00.000Z`, endsAt: `${NEXT_YEAR}-03-01T19:00:00.000Z`, timezone: 'America/New_York',
  format: 'online', people: [], cancelled: false, flagship: false, visible: true, ...more,
});

beforeEach(() => {
  markTourDone('admin-1');
  adminSubscriptions.clear();
  adminErrors.clear();
  contentSubscriptions.clear();
  holdAdminCollections = false;
  organizer = null;
  meeting.stored = null;
  currentPath = '';
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the event list', () => {
  it('marks a live event as the flagship and publishes it, in one press', async () => {
    await renderAt('/admin/events');
    await pushEvents([event('Clinic'), event('Old', { startsAt: '2020-03-01T18:00:00.000Z', endsAt: '2020-03-01T19:00:00.000Z' })], []);
    expect(await screen.findByRole('link', { name: 'Events' })).toHaveAttribute('aria-current', 'page');
    // A past event cannot be the flagship.
    expect(screen.queryAllByRole('button', { name: 'Flagship: Old' })).toHaveLength(0);
    fetch.mockResolvedValueOnce(response({ status: 'dirty' })).mockResolvedValueOnce(published(['Clinic']));
    const button = screen.getAllByRole('button', { name: 'Flagship: Clinic' })[0];
    expect(button).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText('Clinic is a flagship event.', { selector: '.admin-action-feedback' })).toBeInTheDocument();
    expect([endpointOf(0), endpointOf(1), fetch.mock.calls.length]).toEqual(['cmsUpdateContent', 'cmsPublish', 2]);
    expect(bodyOf(0)).toEqual({ collection: 'cmsEvents', docId: 'Clinic', fields: { flagship: true }, expected: { flagship: false }, reviewedAt: null });
  });

  it('keeps the mark in the draft of an event with unpublished edits', async () => {
    await renderAt('/admin/events');
    await pushEvents([event('Clinic')], [event('Clinic', { title: 'Clinic, edited', status: 'dirty' })]);
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Flagship: Clinic, edited' }))[0]);
    expect(await screen.findByText('Saved to the draft. Publish the event to change the site.', { selector: '.admin-action-feedback' })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('an online event with no meeting link', () => {
  it('is marked in the list and in its panel until a link is saved', async () => {
    await renderAt('/admin/events');
    await pushEvents([
      event('Clinic', { signup: true }), event('Linked', { signup: true }), event('No sign-up'), event('Hidden', { signup: true, visible: false }),
      event('Room', { signup: true, format: 'in_person' }),
      event('Old', { signup: true, startsAt: '2020-03-01T18:00:00.000Z', endsAt: '2020-03-01T19:00:00.000Z' }),
    ], []);
    act(() => adminSubscriptions.get('event_private')([{ id: 'Linked', joinUrl: 'https://meet.example.org/a' }, { id: 'Clinic', joinUrl: null, joinNotes: 'Bring a pen' }]));
    // The list draws a row once for a table and once for a phone.
    const marked = () => [...new Set(screen.queryAllByText('No meeting link')
      .map((mark) => (mark.closest('tr, li') ?? mark.parentElement.parentElement).querySelector('b').textContent))];
    await waitFor(() => expect(marked()).toEqual(['Clinic']));
    act(() => go('/admin/events/Clinic'));
    const section = await screen.findByRole('region', { name: 'Meeting link' });
    expect(within(section).getByText('No meeting link is stored. People who sign up get an email without one.')).toBeInTheDocument();
    act(() => adminSubscriptions.get('event_private')([{ id: 'Linked', joinUrl: 'https://meet.example.org/a' }, { id: 'Clinic', joinUrl: 'https://meet.example.org/b' }]));
    expect(within(section).queryByText(/^No meeting link/)).toBeNull();
    expect(marked()).toEqual([]);
  });

  it.each([
    ['sign-up off', { signup: false }], ['in person', { format: 'in_person' }],
    ['cancelled', { cancelled: true }], ['a site of its own', { linkUrl: 'https://clinic.example.org/' }],
  ])('stays marked while the site still takes sign-ups and only the draft says %s', async (_words, draft) => {
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic', { signup: true })], [event('Clinic', { signup: true, status: 'dirty', ...draft })]);
    const section = await screen.findByRole('region', { name: 'Meeting link' });
    expect(within(section).getByText(/^No meeting link is stored/)).toBeInTheDocument();
    expect(screen.getAllByText('No meeting link').length).toBeGreaterThan(0);
    // Published, the draft's setting ends the sign-ups and the mark.
    await pushEvents([event('Clinic', { signup: true, ...draft })], []);
    expect(screen.queryByText(/^No meeting link/)).toBeNull();
  });

  it('is not marked when the links could not be read, and the list still opens', async () => {
    holdAdminCollections = true;
    await renderAt('/admin/events');
    await waitForListener(adminSubscriptions, 'event_private');
    await pushEvents([event('Clinic', { signup: true })], []);
    // The rows wait for the links, so no mark moves them later.
    expect(screen.queryByRole('button', { name: 'Flagship: Clinic' })).toBeNull();
    act(() => adminErrors.get('event_private')(new Error('offline')));
    act(() => adminSubscriptions.get('event_signup_totals')([]));
    expect((await screen.findAllByRole('button', { name: 'Flagship: Clinic' })).length).toBeGreaterThan(0);
    expect(screen.queryByText('No meeting link')).toBeNull();
  });
});

describe('the sign-up count in the list', () => {
  const rowText = (title) => [...new Set(screen.getAllByText(title, { selector: 'b' }).map((name) => (name.closest('tr') ? name.closest('tr').cells[3].textContent : null)))].find((text) => text !== null);
  const events = [
    event('Clinic', { signup: true, capacity: 1200 }), event('Open', { signup: true }), event('New', { signup: true }),
    event('Closed', { signup: false }), event('No sign-up'),
  ];

  it('shows the people signed up, with the places, and nothing for an event that takes none', async () => {
    await renderAt('/admin/events');
    await pushEvents(events, []);
    act(() => adminSubscriptions.get('event_signup_totals')([{ id: 'Clinic', registered: 1012 }, { id: 'Open', registered: 7 }, { id: 'Closed', registered: 4 }]));
    await screen.findAllByText('1,012 of 1,200');
    expect(['Clinic', 'Open', 'New', 'Closed', 'No sign-up'].map(rowText)).toEqual(['1,012 of 1,200', '7', '0', '4', '']);
    // The phone's card says the same in words.
    expect(screen.getByText(/ · 7 signed up$/)).toBeInTheDocument();
  });

  it('shows no number when the counts could not be read, and the list still opens', async () => {
    holdAdminCollections = true;
    await renderAt('/admin/events');
    await waitForListener(adminSubscriptions, 'event_signup_totals');
    await pushEvents(events, []);
    act(() => adminSubscriptions.get('event_private')([]));
    expect(screen.queryByText('Clinic', { selector: 'b' })).toBeNull();
    act(() => adminErrors.get('event_signup_totals')(new Error('offline')));
    expect((await screen.findAllByText('Clinic', { selector: 'b' })).length).toBeGreaterThan(0);
    expect(rowText('Clinic')).toBe('');
    // The organizer sees nothing, so a second failure in a row is reported.
    act(() => adminErrors.get('event_signup_totals')(new Error('offline')));
    expect(reportClientError).toHaveBeenCalledWith(expect.objectContaining({ context: { source: 'event-signup-totals-listener', code: null } }));
  });
});

describe('the event editor', () => {
  it('sends a venue address typed on two lines as one', async () => {
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic', { format: 'in_person', venueName: 'Library' })], []);
    fireEvent.change(await screen.findByLabelText('Venue address'), { target: { value: '1 Normal Avenue\nMontclair, NJ' } });
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields).toEqual({ venueAddress: '1 Normal Avenue, Montclair, NJ' });
  });

  it('creates a draft at the address from its title, once', async () => {
    await renderAt('/admin/events/new/event');
    await screen.findByRole('heading', { level: 2, name: 'New event' });
    await pushEvents([], []);
    // No field is marked while someone types, only after a refused save.
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Records' } });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: '' } });
    expect(screen.getByLabelText('Title')).not.toHaveAttribute('aria-invalid');
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveAttribute('aria-invalid', 'true'));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Records Clinic: Ask Us' } });
    expect(screen.getByLabelText('Page address')).toHaveValue('records-clinic-ask-us');
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    const save = screen.getByRole('button', { name: 'Save', exact: true });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(currentPath).toBe('/admin/events/records-clinic-ask-us'));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(endpointOf(0)).toBe('cmsCreateContent');
    expect(bodyOf(0)).toMatchObject({ collection: 'cmsEvents', docId: 'records-clinic-ask-us', visible: true, fields: { title: 'Records Clinic: Ask Us', format: 'online', startsAt: null } });
    expect(screen.queryByText('No such event')).toBeNull();
  });

  it('starts a new event from a copy, at a free address and with no date, and creates it once', async () => {
    const stored = event('clinic', { title: 'Clinic', signup: true, capacity: 12, cancelled: true, flagship: true, people: [{ name: 'Ada', role: null, organization: null, bio: null, photo: null, links: [] }] });
    const other = event('clinic-2', { title: 'Clinic' });
    await renderAt('/admin/events');
    await pushEvents([stored, other], []);
    fireEvent.click(screen.getAllByRole('link', { name: 'Duplicate: Clinic' })[0]);
    const panel = await screen.findByRole('dialog', { name: 'New event' });
    expect(within(panel).getByText(/This is a copy of “Clinic”/)).toBeInTheDocument();
    expect(within(panel).getByLabelText('Page address')).toHaveValue('clinic-3');
    expect(fetch).not.toHaveBeenCalled();
    let answer;
    fetch.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const save = within(panel).getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // The listener can show the new draft before the save answers.
    await pushEvents([stored, other], [event('clinic-3', { title: 'Clinic' })]);
    fireEvent.click(save);
    expect(within(panel).getByLabelText('Page address')).toHaveValue('clinic-3');
    await act(async () => answer(response({ savedAt: 1 })));
    await waitFor(() => expect(currentPath).toBe('/admin/events/clinic-3'));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(endpointOf(0)).toBe('cmsCreateContent');
    expect(bodyOf(0)).toMatchObject({ docId: 'clinic-3', visible: true, fields: { title: 'Clinic', startsAt: null, endsAt: null, cancelled: false, signup: true, capacity: 12, people: [{ name: 'Ada' }] } });
    expect(bodyOf(0).fields).not.toHaveProperty('flagship');
  });

  it('says when the event to copy is gone', async () => {
    await renderAt('/admin/events/new/event?from=gone');
    await pushEvents([], []);
    expect(await screen.findByText('No such event')).toBeInTheDocument();
  });

  it('links the preview of a saved event that has a page here', async () => {
    await renderAt('/admin/events/clinic');
    await pushEvents([], [event('clinic')]);
    expect(await screen.findByRole('link', { name: /Preview draft/ })).toHaveAttribute('href', '/events/clinic?preview=1');
    await pushEvents([], [event('clinic', { linkUrl: 'https://clinic.example.org/' })]);
    expect(screen.queryByRole('link', { name: /Preview draft/ })).toBeNull();
  });

  it('moves an unpublished event to a new address, and keeps a published one where it is', async () => {
    const draft = event('clinic', { title: 'Clinic', eventType: 'Brown bag', status: 'dirty', updatedAt: { toMillis: () => 1_800_000_000_000 } });
    await renderAt('/admin/events/clinic');
    await pushEvents([], [draft, event('taken', { status: 'dirty' })]);
    const address = await screen.findByLabelText('Page address');
    expect(address).toHaveValue('clinic');
    const types = [...document.getElementById(screen.getByLabelText('Type').getAttribute('list')).children].map((option) => option.value);
    expect(types).toEqual(['Webinar', 'Workshop', 'Press briefing', 'Conference', 'Brown bag']);
    const save = screen.getByRole('button', { name: 'Save', exact: true });
    fireEvent.change(address, { target: { value: 'taken' } });
    fireEvent.click(save);
    expect(await screen.findByText('Another event already uses this address.', { selector: 'p' })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(address, { target: { value: 'clinic-day' } });
    let answer;
    fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toEqual({ collection: 'cmsEvents', docId: 'clinic', fields: { title: 'Clinic' }, expected: { title: 'Clinic' }, moveTo: 'clinic-day' });
    // The list hears about the move before the save answers.
    await pushEvents([], [{ ...draft, id: 'clinic-day' }]);
    expect(screen.queryByText('No such event')).toBeNull();
    await act(async () => answer(response({ docId: 'clinic-day', savedAt: 1_800_000_000_500 })));
    await waitFor(() => expect(currentPath).toBe('/admin/events/clinic-day'));
    expect(screen.getByLabelText('Page address')).toHaveValue('clinic-day');
    expect(screen.getByText('Draft saved. It is not live until you publish it.')).toBeInTheDocument();
    await pushEvents([event('clinic-day')], []);
    expect(screen.queryByLabelText('Page address')).toBeNull();
  });

  it('keeps an address typed while a save runs', async () => {
    await renderAt('/admin/events/new/event');
    await screen.findByRole('heading', { level: 2, name: 'New event' });
    await pushEvents([], []);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Clinic' } });
    let answer;
    fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Page address'), { target: { value: 'clinic-day' } });
    const draft = event('clinic', { title: 'Clinic', status: 'dirty' });
    await pushEvents([], [draft]);
    await act(async () => answer(response({ status: 'dirty' })));
    await waitFor(() => expect(currentPath).toBe('/admin/events/clinic'));
    expect(screen.getByLabelText('Page address')).toHaveValue('clinic-day');
    fetch.mockResolvedValueOnce(response({ docId: 'clinic-day' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toMatchObject({ docId: 'clinic', moveTo: 'clinic-day' });
    await waitFor(() => expect(currentPath).toBe('/admin/events/clinic-day'));
  });

  it('does not send a new event twice after a lost answer, because its id follows the title', async () => {
    await renderAt('/admin/events/new/event');
    await screen.findByRole('heading', { level: 2, name: 'New event' });
    await pushEvents([], []);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Clinic' } });
    fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    expect(await screen.findByText(/copy your text, then reload this page and start again/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Clinic day' } });
    expect(screen.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the form after a lost answer to a new address, and goes on at the address the list shows', async () => {
    await renderAt('/admin/events/clinic');
    const draft = event('clinic', { title: 'Clinic', status: 'dirty' });
    await pushEvents([], [draft]);
    fireEvent.change(await screen.findByLabelText('Page address'), { target: { value: 'clinic-day' } });
    fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await screen.findByText(/could not tell if this was saved/i);
    await pushEvents([], [{ ...draft, id: 'clinic-day' }]);
    expect(screen.getByLabelText('Page address')).toHaveValue('clinic-day');

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Clinic day' } });
    fetch.mockResolvedValueOnce(response({ docId: 'clinic-day' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(currentPath).toBe('/admin/events/clinic-day'));
    expect(bodyOf(1)).toEqual({ collection: 'cmsEvents', docId: 'clinic-day', fields: { title: 'Clinic day' }, expected: { title: 'Clinic' } });
  });

  it('keeps typed text when a save after a lost address change is refused before the list shows the new address', async () => {
    await renderAt('/admin/events/clinic');
    const draft = event('clinic', { title: 'Clinic', status: 'dirty' });
    await pushEvents([], [draft]);
    fireEvent.change(await screen.findByLabelText('Page address'), { target: { value: 'clinic-day' } });
    fetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await screen.findByText(/could not tell if this was saved/i);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Clinic day' } });
    fetch.mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({ error: { code: 'not-found', message: 'No such document; use cmsCreateContent.' } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await pushEvents([], [{ ...draft, id: 'clinic-day' }]);
    expect(screen.queryByText('No such event')).toBeNull();
    expect(screen.getByLabelText('Title')).toHaveValue('Clinic day');

    fetch.mockResolvedValueOnce(response({ docId: 'clinic-day' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(currentPath).toBe('/admin/events/clinic-day'));
    expect(bodyOf(2)).toMatchObject({ docId: 'clinic-day', fields: { title: 'Clinic day' } });
  });

  it('makes one link for a repeated clock time with no choice made', async () => {
    await renderAt('/admin/events/new/event');
    await screen.findByRole('heading', { level: 2, name: 'New event' });
    await pushEvents([], []);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Clinic' } });
    const starts = screen.getByRole('group', { name: 'Start' });
    fireEvent.change(within(starts).getByLabelText(/Date$/), { target: { value: '2027-11-07' } });
    fireEvent.change(within(starts).getByLabelText(/Time$/), { target: { value: '01:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    const summary = (await screen.findByText('Fix 1 thing before saving.')).closest('[role="alert"]');
    expect(within(starts).getAllByRole('radio')).toHaveLength(2);
    expect(within(summary).getByRole('button')).toHaveTextContent(/Choose which one you mean/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses to publish without a date, and still saves the draft', async () => {
    await renderAt('/admin/events/new/event');
    await screen.findByRole('heading', { level: 2, name: 'New event' });
    await pushEvents([], []);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Clinic' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    expect(await screen.findByText('Enter when the event starts.', { selector: 'p' })).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toHaveAttribute('type', 'date'));
    // The date and the time share one message, so each pair has one link.
    const summary = screen.getByText('Fix 2 things before saving.').closest('[role="alert"]');
    expect(within(summary).getAllByRole('button').map((link) => link.textContent)).toEqual(['Enter when the event starts.', 'Enter when the event ends.']);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(endpointOf(0)).toBe('cmsCreateContent');
  });

  it('names the draft it shows when a publish follows the save', async () => {
    const draft = event('Clinic', { status: 'dirty', updatedAt: { toMillis: () => 1_800_000_000_000 } });
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], [draft]);
    fetch.mockResolvedValueOnce(response({ savedAt: 1_800_000_000_500 })).mockResolvedValueOnce(published(['Clinic']));
    fireEvent.click(await screen.findByRole('button', { name: 'Publish', exact: true }));
    expect(await screen.findByText('Published.')).toBeInTheDocument();
    expect(bodyOf(0).reviewedAt).toBe(1_800_000_000_000);
    expect(bodyOf(1).reviewedAt).toEqual({ cmsEvents: { Clinic: 1_800_000_000_500 } });
  });

  it('sends only the edited field, and adds a person with the focus on the name', async () => {
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], []);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a person' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Name')));
    expect(screen.getByLabelText('Role')).toHaveAccessibleDescription(/For example, Instructor or Data editor/);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada Lin' } });
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields).toEqual({ people: [{ name: 'Ada Lin', role: null, organization: null, bio: null, photo: null, links: [] }] });
    expect(bodyOf(0).expected).toEqual({ people: [] });
  });

  it('marks a row added after a refused save only once a person typed in it or the next save is refused', async () => {
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], []);
    const press = (name) => fireEvent.click(screen.getByRole('button', { name, exact: true }));
    await screen.findByRole('button', { name: 'Add a person' });
    press('Add a person');
    press('Save');
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true'));
    press('Add a person');
    press('Add a co-organizer');
    const [first, second] = screen.getAllByLabelText('Name');
    const organization = screen.getByLabelText('Organization name');
    expect(first).toHaveAttribute('aria-invalid', 'true');
    expect(second).not.toHaveAttribute('aria-invalid', 'true');
    expect(organization).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(screen.getAllByLabelText('Role')[1], { target: { value: 'Editor' } });
    expect(second).toHaveAttribute('aria-invalid', 'true');
    press('Save');
    await waitFor(() => expect(organization).toHaveAttribute('aria-invalid', 'true'));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('adds a co-organizer with the focus on the name, and gives the focus back when it is removed', async () => {
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], []);
    const add = await screen.findByRole('button', { name: 'Add a co-organizer' });
    fireEvent.click(add);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Organization name')));
    fireEvent.change(screen.getByLabelText('Organization name'), { target: { value: 'Example Library' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Example Library' }));
    await waitFor(() => expect(document.activeElement).toBe(add));
    fireEvent.click(add);
    fireEvent.change(screen.getByLabelText('Organization name'), { target: { value: 'Example College' } });
    fireEvent.change(screen.getByLabelText('Website'), { target: { value: 'https://college.example.org/' } });
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields).toEqual({ coOrganizers: [{ name: 'Example College', website: 'https://college.example.org/', logo: null }] });
  });
});

describe('sign-ups in the admin', () => {
  it('saves sign-up and places, and names a number that is not whole', async () => {
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], []);
    const signup = await screen.findByLabelText('People can sign up on the event’s page');
    expect(screen.queryByLabelText('Places')).toBeNull();
    fireEvent.click(signup);
    fireEvent.change(screen.getByLabelText('Places'), { target: { value: 'ten' } });
    const save = screen.getByRole('button', { name: 'Save', exact: true });
    fireEvent.click(save);
    expect(await screen.findByText(/Enter a whole number of 1 or more/, { selector: 'p' })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Places'), { target: { value: '30' } });
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click(save);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields).toEqual({ signup: true, capacity: 30 });
  });

  it('asks before a publish emails people, and sends the answer', async () => {
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], [event('Clinic', { status: 'dirty', cancelled: true })]);
    const publish = await screen.findByRole('button', { name: 'Publish', exact: true });
    fetch.mockResolvedValueOnce(response({ savedAt: 5 })).mockResolvedValueOnce(askAboutEmail(24));
    fireEvent.click(publish);
    let dialog = await screen.findByRole('alertdialog', { name: 'People have signed up' });
    expect(within(dialog).getByLabelText('Email the 24 people who signed up about this change')).toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
    expect((await screen.findAllByText(/Nothing was published\./)).length).toBeGreaterThan(0);
    expect(fetch).toHaveBeenCalledTimes(2);

    fetch.mockResolvedValueOnce(response({ savedAt: 6 })).mockResolvedValueOnce(askAboutEmail(1)).mockResolvedValueOnce(published(['Clinic']));
    fireEvent.click(publish);
    dialog = await screen.findByRole('alertdialog', { name: 'People have signed up' });
    fireEvent.click(within(dialog).getByLabelText('Email the person who signed up about this change'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Published.')).toBeInTheDocument();
    expect(endpointOf(4)).toBe('cmsPublish');
    expect(bodyOf(4)).toEqual({ ...bodyOf(3), emailSignups: false });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('saves the meeting link on its own, against the one it opened', async () => {
    meeting.stored = { joinUrl: 'https://meet.example.org/a', joinNotes: null, revision: 'aaaaaaaaaaaaaaaa' };
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], []);
    const section = await screen.findByRole('region', { name: 'Meeting link' });
    const link = within(section).getByLabelText('Link');
    // The field is there before the stored link arrives.
    await waitFor(() => expect(link).toHaveValue('https://meet.example.org/a'));
    const save = within(section).getByRole('button', { name: 'Save meeting details' });
    fireEvent.change(link, { target: { value: 'meet' } });
    fireEvent.click(save);
    expect(within(section).getByText('Start the link with http:// or https://.')).toBeInTheDocument();
    expect(link).toHaveFocus();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(link, { target: { value: 'https://meet.example.org/b' } });
    // Someone else saves: the typed link stays, and the server decides.
    act(() => meeting.push({ joinUrl: 'https://meet.example.org/c', joinNotes: null, revision: 'cccccccccccccccc' }));
    expect(link).toHaveValue('https://meet.example.org/b');
    let answer;
    fetch.mockResolvedValueOnce(askAboutEmail(2)).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    fireEvent.click(save);
    fireEvent.click(save);
    const dialog = await screen.findByRole('alertdialog', { name: 'People have signed up' });
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save meeting details' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    // Nobody can discard what the server is already saving, not even with the old link typed back.
    fireEvent.change(link, { target: { value: 'https://meet.example.org/a' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const hold = screen.getByRole('alertdialog');
    expect(within(hold).queryByRole('button', { name: /^Discard/ })).toBeNull();
    fireEvent.click(within(hold).getByRole('button'));
    fireEvent.change(link, { target: { value: 'https://meet.example.org/b' } });
    expect(currentPath).toBe('/admin/events/Clinic');
    await act(async () => answer(response({ joinUrl: 'https://meet.example.org/b', joinNotes: null, revision: 'bbbbbbbbbbbbbbbb' })));
    expect(await within(section).findByText('Meeting details saved.')).toBeInTheDocument();
    expect(endpointOf(1)).toBe('saveEventMeeting');
    expect(bodyOf(1)).toEqual({ eventId: 'Clinic', joinUrl: 'https://meet.example.org/b', joinNotes: '', expectedRevision: 'aaaaaaaaaaaaaaaa', emailSignups: true });
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('asks once when a publish changes the link and the event, and the publish carries the answer', async () => {
    meeting.stored = { joinUrl: 'https://meet.example.org/a', joinNotes: null, revision: 'aaaaaaaaaaaaaaaa' };
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], []);
    const link = within(await screen.findByRole('region', { name: 'Meeting link' })).getByLabelText('Link');
    await waitFor(() => expect(link).toHaveValue('https://meet.example.org/a'));
    fireEvent.change(link, { target: { value: 'https://meet.example.org/b' } });
    fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: `${NEXT_YEAR}-03-08` } });
    fetch.mockResolvedValueOnce(response({ joinUrl: 'https://meet.example.org/b', joinNotes: null, revision: 'bbbbbbbbbbbbbbbb', stagedRevision: 'bbbbbbbbbbbbbbbb' }))
      .mockResolvedValueOnce(response({ savedAt: 5 })).mockResolvedValueOnce(askAboutEmail(24)).mockResolvedValueOnce(published(['Clinic']));
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    const dialog = await screen.findByRole('alertdialog', { name: 'People have signed up' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Published.')).toBeInTheDocument();
    expect([0, 1, 2, 3].map(endpointOf)).toEqual(['saveEventMeeting', 'cmsUpdateContent', 'cmsPublish', 'cmsPublish']);
    expect(bodyOf(0)).toMatchObject({ joinUrl: 'https://meet.example.org/b', stageForPublish: true });
    expect(bodyOf(3)).toMatchObject({ emailSignups: true, meetingRevision: 'bbbbbbbbbbbbbbbb' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('offers no email first when only the joining notes changed, whether saving or publishing', async () => {
    meeting.stored = { joinUrl: 'https://meet.example.org/a', joinNotes: 'Passcode 1', revision: 'aaaaaaaaaaaaaaaa' };
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], []);
    const section = await screen.findByRole('region', { name: 'Meeting link' });
    const notes = within(section).getByLabelText('How to join');
    await waitFor(() => expect(notes).toHaveValue('Passcode 1'));
    const stored = (joinNotes, revision) => response({ joinUrl: 'https://meet.example.org/a', joinNotes, revision });
    fireEvent.change(notes, { target: { value: 'Passcode 2' } });
    fetch.mockResolvedValueOnce(askAboutEmail(24, { notesOnly: true })).mockResolvedValueOnce(stored('Passcode 2', 'bbbbbbbbbbbbbbbb'));
    fireEvent.click(within(section).getByRole('button', { name: 'Save meeting details' }));
    let dialog = await screen.findByRole('alertdialog', { name: 'People have signed up' });
    const email = within(dialog).getByLabelText('Email the 24 people who signed up about this change');
    expect(email).not.toBeChecked();
    expect(email).toHaveAccessibleDescription(/Tick this if people need the new text, such as a new passcode\./);
    fireEvent.click(email);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save meeting details' }));
    expect(await within(section).findByText('Meeting details saved.')).toBeInTheDocument();
    expect(bodyOf(1)).toMatchObject({ joinNotes: 'Passcode 2', emailSignups: true });

    fireEvent.change(notes, { target: { value: 'Passcode 2.' } });
    fetch.mockResolvedValueOnce(response({
      joinUrl: 'https://meet.example.org/a', joinNotes: 'Passcode 2.', revision: 'cccccccccccccccc', stagedRevision: 'cccccccccccccccc',
    })).mockResolvedValueOnce(response({ savedAt: 5 }))
      .mockResolvedValueOnce(askAboutEmail(24, { notesOnly: true })).mockResolvedValueOnce(published(['Clinic']));
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    dialog = await screen.findByRole('alertdialog', { name: 'People have signed up' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Published.')).toBeInTheDocument();
    expect(endpointOf(5)).toBe('cmsPublish');
    expect(bodyOf(5)).toMatchObject({ emailSignups: false, meetingRevision: 'cccccccccccccccc' });
  });

  it('marks and links the meeting field that the server refuses (issue 2622)', async () => {
    meeting.stored = { joinUrl: null, joinNotes: null, revision: null };
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], []);
    const section = await screen.findByRole('region', { name: 'Meeting link' });
    const notes = within(section).getByLabelText('How to join');
    await waitFor(() => expect(notes).toBeEnabled());
    fireEvent.change(notes, { target: { value: 'Passcode 1' } });
    // functions/src/events/meeting.cjs writes these words.
    fetch.mockResolvedValueOnce(refused(400, { code: 'bad-request', message: 'joinNotes: use 1,000 characters or fewer' }));
    fireEvent.click(within(section).getByRole('button', { name: 'Save meeting details' }));
    const alert = await within(section).findByRole('alert');
    await waitFor(() => expect(alert).toHaveFocus());
    expect(notes).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(within(alert).getByRole('button', { name: 'How to join: use 1,000 characters or fewer' }));
    expect(notes).toHaveFocus();
    fireEvent.change(notes, { target: { value: 'Passcode 2' } });
    expect(within(section).queryByRole('alert')).toBeNull();
  });

  it('marks and links the row of a person or organization that the server refuses (issue 2622)', async () => {
    const person = { name: 'Ada', role: null, organization: null, bio: null, photo: null, links: [] };
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic', { people: [person, { ...person, name: 'Bo' }] })], []);
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Clinic two' } });
    // readPeople's words (shared/smallEvent).
    fetch.mockResolvedValueOnce(refused(400, { code: 'bad-request', message: 'people[1].photo: choose an image from the media library; people[1].name: use plain text on one line' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Person 2: use plain text on one line' }));
    expect(screen.getAllByLabelText('Name')[1]).toHaveFocus();
    expect(screen.getAllByLabelText('Name')[0]).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('takes the meeting link of a new event before the first save, and stores it with the event', async () => {
    await renderAt('/admin/events/new/event');
    await screen.findByRole('heading', { level: 2, name: 'New event' });
    await pushEvents([], []);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Clinic' } });
    const section = screen.getByRole('region', { name: 'Meeting link' });
    expect(within(section).queryByRole('button')).toBeNull();
    const link = within(section).getByLabelText('Link');
    fireEvent.change(link, { target: { value: 'meet' } });
    const save = screen.getByRole('button', { name: 'Save', exact: true });
    fireEvent.click(save);
    expect(link).toHaveFocus();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(link, { target: { value: 'https://meet.example.org/a' } });
    // Sign-up is off, so the link would reach nobody.
    expect(within(section).getByText(/^Nobody gets this link/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('People can sign up on the event’s page'));
    expect(within(section).queryByText(/^Nobody gets this link/)).toBeNull();
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }))
      .mockResolvedValueOnce(response({ joinUrl: 'https://meet.example.org/a', joinNotes: null, revision: 'aaaaaaaaaaaaaaaa' }));
    fireEvent.click(save);
    await waitFor(() => expect(currentPath).toBe('/admin/events/clinic'));
    expect([endpointOf(0), endpointOf(1)]).toEqual(['cmsCreateContent', 'saveEventMeeting']);
    expect(JSON.stringify(bodyOf(0))).not.toContain('meet.example.org');
    expect(bodyOf(1)).toMatchObject({ eventId: 'clinic', joinUrl: 'https://meet.example.org/a', expectedRevision: null });
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does not publish a new event whose meeting link was not stored, and keeps the typed link', async () => {
    await renderAt('/admin/events/new/event');
    await screen.findByRole('heading', { level: 2, name: 'New event' });
    await pushEvents([], []);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Clinic' } });
    const dates = { 'Start Date': `${NEXT_YEAR}-03-01`, 'Start Time': '13:00' };
    for (const [label, value] of Object.entries(dates)) fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.change(within(screen.getByRole('region', { name: 'Meeting link' })).getByLabelText('Link'), { target: { value: 'https://meet.example.org/a' } });
    fetch.mockResolvedValueOnce(response({ status: 'dirty' })).mockResolvedValueOnce(refused(500, { code: 'internal', message: 'No.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    expect(await screen.findByText('The draft is saved, and it is not published')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(within(screen.getByRole('region', { name: 'Meeting link' })).getByLabelText('Link')).toHaveValue('https://meet.example.org/a');
    // The next press stores the link first, and only then publishes.
    fetch.mockResolvedValueOnce(response({ joinUrl: 'https://meet.example.org/a', joinNotes: null, revision: 'aaaaaaaaaaaaaaaa' }))
      .mockResolvedValueOnce(response({ status: 'dirty' })).mockResolvedValueOnce(published(['clinic']));
    fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
    expect([2, 3, 4].map(endpointOf)).toEqual(['saveEventMeeting', 'cmsUpdateContent', 'cmsPublish']);
  });

  it('warns about a meeting link in the public description, and moves it in one press', async () => {
    const zoom = 'https://us02web.zoom.us/j/123?pwd=ab';
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic', { signup: true, description: `<p>Bring a laptop.</p><p>${zoom}</p>` })], []);
    fireEvent.click(await screen.findByRole('button', { name: 'Move it to Meeting link' }));
    const section = screen.getByRole('region', { name: 'Meeting link' });
    await waitFor(() => expect(within(section).getByLabelText('Link')).toHaveValue(zoom));
    expect(screen.queryByText(/^The description is public/)).toBeNull();
    // A link that cannot be stored keeps the public text as it is.
    fetch.mockResolvedValueOnce(refused(500, { code: 'internal', message: 'No.' }));
    const save = screen.getByRole('button', { name: 'Save', exact: true });
    fireEvent.click(save);
    expect(await screen.findByText(/^The meeting details were not saved\. Read/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValueOnce(response({ joinUrl: zoom, joinNotes: null, revision: 'aaaaaaaaaaaaaaaa' })).mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click(save);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect([1, 2].map(endpointOf)).toEqual(['saveEventMeeting', 'cmsUpdateContent']);
    expect(bodyOf(2).fields).toEqual({ description: '<p>Bring a laptop.</p>' });
  });

  it('drops a wrong number of places when sign-up is turned off', async () => {
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic', { signup: true, capacity: 30 })], []);
    fireEvent.change(await screen.findByLabelText('Places'), { target: { value: '0' } });
    fireEvent.click(screen.getByLabelText('People can sign up on the event’s page'));
    fetch.mockResolvedValueOnce(response({ status: 'dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).fields).toEqual({ signup: false });
  });

  it('keeps the way to the sign-ups of an event that now links to its own site', async () => {
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic', { linkUrl: 'https://clinic.example.org/' })], []);
    expect(await screen.findByRole('link', { name: 'See who signed up' })).toHaveAttribute('href', '/admin/events/Clinic/signups');
  });

  it('says why an event with sign-ups cannot be deleted', async () => {
    await renderAt('/admin/events/Clinic');
    await pushEvents([event('Clinic')], []);
    // The open question reads the version history first.
    fetch.mockResolvedValueOnce(response({ entries: [] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete this event' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fetch.mockResolvedValueOnce(refused(409, { code: 'has-signups', message: 'People signed up for this event.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this event' }));
    expect(await screen.findByText('People signed up for this event.')).toBeInTheDocument();
  });

  it('shows who signed up, and deletes one person once', async () => {
    const person = (id, name, status = 'registered') => ({ id, name, email: `${id}@example.org`, status, registeredAt: '2026-12-01T15:00:00.000Z', cancelledAt: null });
    fetch.mockResolvedValueOnce(response({ signups: [person('a', 'Ada Lin'), person('b', 'Bo Reyes'), person('c', 'Cy Park', 'cancelled')] }));
    await renderAt('/admin/events/Clinic/signups');
    await pushEvents([event('Clinic', { capacity: 30 })], [event('Clinic', { capacity: 1, status: 'dirty' })]);
    expect(await screen.findByRole('heading', { name: 'Clinic: 2 of 30 places taken' })).toBeInTheDocument();
    expect([endpointOf(0), bodyOf(0)]).toEqual(['getEventSignups', { eventId: 'Clinic' }]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete Ada Lin' })[0]);
    fetch.mockResolvedValueOnce(response({ ok: true }));
    const confirm = screen.getByRole('button', { name: 'Delete this person' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText('Ada Lin was deleted from the list.')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(bodyOf(1)).toEqual({ eventId: 'Clinic', signupId: 'a' });
    expect(screen.getByRole('heading', { name: 'Clinic: 1 of 30 places taken' })).toBeInTheDocument();
    expect(document.activeElement).toContainElement(screen.getByText('Ada Lin was deleted from the list.'));
  });
});

describe('an email about an event that failed', () => {
  const person = (id, name, notice) => ({ id, name, email: `${id}@example.org`, status: 'registered', registeredAt: '2026-12-01T15:00:00.000Z', cancelledAt: null, notice });
  const missed = { state: 'missed', about: 'event.cancelled' };

  it('is marked in the list and sent again once', async () => {
    fetch.mockResolvedValueOnce(response({ signups: [person('a', 'Ada Lin', missed), person('b', 'Bo Reyes', null)] }));
    await renderAt('/admin/events/Clinic/signups');
    await pushEvents([event('Clinic')]);
    expect(await screen.findByText(/^1 person did not get the last email/)).toBeInTheDocument();
    expect(screen.getAllByText('Did not get the email about the cancellation').length).toBeGreaterThan(0);
    fetch.mockResolvedValueOnce(response({ outcome: 'sent' }))
      .mockResolvedValueOnce(response({ signups: [person('a', 'Ada Lin', null), person('b', 'Bo Reyes', null)] }));
    const send = screen.getAllByRole('button', { name: 'Send again to Ada Lin' })[0];
    fireEvent.click(send);
    fireEvent.click(send);
    expect(await screen.findByText('The email to Ada Lin was sent.')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect([endpointOf(1), bodyOf(1)]).toEqual(['resendEventNotice', { eventId: 'Clinic', signupId: 'a', confirmed: false }]);
    expect(screen.queryByText('Did not get the email about the cancellation')).toBeNull();
    expect(document.activeElement).toContainElement(screen.getByText('The email to Ada Lin was sent.'));
  });

  it('asks first when the email may have arrived, and says when it is refused again', async () => {
    const unknown = { state: 'unknown', about: 'event.changed' };
    fetch.mockResolvedValueOnce(response({ signups: [person('a', 'Ada Lin', unknown)], cannotEmail: true }));
    await renderAt('/admin/events/Clinic/signups');
    await pushEvents([event('Clinic')]);
    expect(await screen.findByText(/^This site cannot send email about its events yet/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Send again to Ada Lin' })[0]);
    expect(screen.getByText(/they can get it twice\.$/)).toHaveFocus();
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValueOnce(response({ outcome: 'refused' }))
      .mockResolvedValueOnce(response({ signups: [person('a', 'Ada Lin', missed)] }));
    fireEvent.click(screen.getByRole('button', { name: 'Send it again to Ada Lin' }));
    expect(await screen.findByText(/^The email to Ada Lin was refused again\./)).toBeInTheDocument();
    expect(bodyOf(1).confirmed).toBe(true);
  });
});

describe('the event email list', () => {
  it('shows who confirmed and that the switch is off, and deletes one person once', async () => {
    const person = (name) => ({ id: name, email: `${name}@example.org`, confirmedAt: '2026-12-01T15:00:00.000Z' });
    fetch.mockResolvedValueOnce(response({ subscribers: [person('ada'), person('bo')] }));
    await renderAt('/admin/event-emails');
    expect(await screen.findByRole('heading', { name: '2 people on the list' })).toBeInTheDocument();
    expect(endpointOf(0)).toBe('getEventEmailList');
    expect(screen.getByRole('link', { name: 'Event email list' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText(/^Event emails is off, so nobody can join/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete ada@example.org' })[0]);
    fetch.mockResolvedValueOnce(response({ ok: true }));
    const confirm = screen.getByRole('button', { name: 'Delete this person' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText('ada@example.org was deleted from the list.')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect([endpointOf(1), bodyOf(1)]).toEqual(['deleteEventEmailPerson', { subscriberId: 'ada' }]);
    expect(screen.getByRole('heading', { name: '1 person on the list' })).toBeInTheDocument();
  });
});

describe('a person whose emails may not arrive', () => {
  it('is marked on the event email list, with the reason below', async () => {
    const person = (name, emailBlock) => ({ id: name, email: `${name}@example.org`, confirmedAt: '2026-12-01T15:00:00.000Z', emailBlock });
    fetch.mockResolvedValueOnce(response({ subscribers: [person('ada', null), person('bo', 'refused')] }));
    await renderAt('/admin/event-emails');
    expect((await screen.findAllByText('Emails blocked')).length).toBeGreaterThan(0);
    expect(screen.getByText(/^Emails blocked: The email service blocks this address/)).toBeInTheDocument();
    expect(screen.queryByText(/Delivery not checked/)).toBeNull();
  });
});

describe('two sign-up lists', () => {
  it('says when the sign-ups of an old event were deleted', async () => {
    fetch.mockResolvedValueOnce(response({ signups: [], deletedAt: '2027-07-13T20:00:00.000Z', deletedPeople: 12 }));
    await renderAt('/admin/events/Clinic/signups');
    await pushEvents([event('Clinic', { timezone: 'America/New_York' })], []);
    expect(await screen.findByText('These sign-ups were deleted')).toBeInTheDocument();
    expect(screen.getByText(/It deleted these on Jul 13, 2027.*12 people had a place\.$/)).toBeInTheDocument();
    expect(screen.queryByText('Nobody has signed up yet')).toBeNull();
  });

  it('says why a deletion waits, and names the Owner the email did not reach', async () => {
    const signup = { id: 'a', name: 'Ada Lin', email: 'ada@example.org', status: 'registered', registeredAt: '2026-12-01T15:00:00.000Z', cancelledAt: null };
    fetch.mockResolvedValueOnce(response({ signups: [signup], deletedAt: null, deletedPeople: null, waiting: { since: '2027-06-13T20:00:00.000Z', owners: ['owner@example.org'] } }));
    await renderAt('/admin/events/Clinic/signups');
    await pushEvents([event('Clinic', { timezone: 'America/New_York' })], []);
    expect(await screen.findByText(/has waited since Jun 13, 2027.*did not reach owner@example\.org\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Access' })).toHaveAttribute('href', '/admin/access');
    expect(screen.getAllByText('Ada Lin').length).toBeGreaterThan(0);
  });

  it('shows nobody from the event before, however late its answer comes', async () => {
    let first;
    const signups = (name) => response({ signups: [{ id: name, name, email: 'x@example.org', status: 'registered', registeredAt: '2026-12-01T15:00:00.000Z', cancelledAt: null }] });
    fetch.mockReturnValueOnce(new Promise((resolve) => { first = resolve; })).mockResolvedValueOnce(signups('Bo Reyes'));
    await renderAt('/admin/events/Clinic/signups');
    await pushEvents([event('Clinic'), event('Other')], []);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    act(() => go('/admin/events/Other/signups'));
    await pushEvents([event('Clinic'), event('Other')], []);
    expect((await screen.findAllByText('Bo Reyes')).length).toBeGreaterThan(0);
    await act(async () => first(signups('Ada Lin')));
    expect(screen.queryByText('Ada Lin')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Other: 1 signed up' })).toBeInTheDocument();
  });
});

describe('the organizer profile', () => {
  it('saves the whole profile against the one it opened', async () => {
    organizer = { name: 'Press Club', summary: null, updatedBy: 'x' };
    await renderAt('/admin/events/organizer/profile');
    const panel = await screen.findByRole('dialog', { name: 'Organizer profile' });
    // The panel opens before its form: the profile arrives after the first render.
    fireEvent.change(await within(panel).findByLabelText('Name'), { target: { value: '' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save and publish' }));
    // The field says what is wrong, and the list at the top links to it (issue 2551).
    const link = await within(panel).findByRole('button', { name: 'Enter a name.' });
    expect(within(panel).getByLabelText('Name')).toHaveAccessibleDescription(/Enter a name\./);
    fireEvent.click(link);
    expect(within(panel).getByLabelText('Name')).toHaveFocus();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(within(panel).getByLabelText('Name'), { target: { value: 'Example Press Club' } });
    fetch.mockResolvedValueOnce(response({ docPath: 'config/organizer' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Save and publish' }));
    expect(await within(panel).findByText('Published. The site shows it within a minute.')).toBeInTheDocument();
    expect(endpointOf(0)).toBe('updateOrganizer');
    expect(bodyOf(0).organizer).toEqual({ name: 'Example Press Club', logo: null, summary: null, description: null, website: null, links: [], contactEmail: null });
    expect(bodyOf(0).expected.name).toBe('Press Club');
  });

  it('says that it opened no profile, so a first save cannot replace another one', async () => {
    await renderAt('/admin/events/organizer/profile');
    const panel = await screen.findByRole('dialog', { name: 'Organizer profile' });
    fireEvent.change(await within(panel).findByLabelText('Name'), { target: { value: 'Press Club' } });
    fetch.mockResolvedValueOnce(response({ docPath: 'config/organizer' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Save and publish' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // Empty: the server compares every stored field with nothing.
    expect(bodyOf(0).expected).toEqual({});
  });
});
