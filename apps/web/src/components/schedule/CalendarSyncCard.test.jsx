import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import AuthContext from '../../contexts/AuthContext.jsx';
import { englishLanguage, LanguageContext } from '../../contexts/PublicLanguageContext.jsx';
import CalendarSyncCard from './CalendarSyncCard.jsx';
import { readCalendarId, saveCalendarId } from '../../lib/calendarSync.js';
import { calendarEvent, calendarSession, calendarUser, calendarProvider, calendarResponse } from '../../test/calendarProvider.mjs';

// Only the Firebase popup and Calendar HTTP boundary are substituted. The
// card, sync, time conversion and account-scoped browser storage are real.
const auth = vi.hoisted(() => ({ grant: vi.fn(), credential: vi.fn() }));
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {
    addScope() {}
    static credentialFromResult(result) { return auth.credential(result); }
  },
  linkWithPopup: auth.grant, reauthenticateWithPopup: auth.grant,
}));
let provider;
beforeEach(() => {
  localStorage.clear();
  auth.grant.mockReset().mockResolvedValue({});
  auth.credential.mockReset().mockReturnValue({ accessToken: 'synthetic-access' });
  provider = calendarProvider();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', provider.fetchImpl);
  saveCalendarId(calendarUser, 'c1');
});
afterEach(() => vi.unstubAllGlobals());
function card(sessions = [calendarSession], user = calendarUser, eventConfig = calendarEvent) {
  return <AuthContext.Provider value={{ user }}>
    <CalendarSyncCard key={user.uid} sessions={sessions} eventConfig={eventConfig} />
  </AuthContext.Provider>;
}
function start() { fireEvent.click(screen.getByRole('button', { name: /sync my sessions/i })); }

it('serializes content edits during a pass, removes the final bookmark and retains only the calendar ID', async () => {
  let release;
  let started;
  const pending = new Promise((resolve) => { release = resolve; });
  const writing = new Promise((resolve) => { started = resolve; });
  vi.stubGlobal('fetch', async (url, init) => {
    if (init.method === 'POST') { started(); await pending; }
    return provider.fetchImpl(url, init);
  });
  const { rerender } = render(card());
  const button = screen.getByRole('button', { name: /sync my sessions/i });
  button.focus();
  expect(button).toHaveFocus();
  expect(button).toHaveClass('public-action'); // shared :focus-visible styling
  start();
  await act(async () => writing);
  expect(screen.getByRole('button', { name: 'Syncing your sessions…' })).toBeDisabled();
  const edited = { ...calendarSession, title: 'Changed title', startTime: '10:00', endTime: '10:40' };
  rerender(card([edited]));
  expect(provider.calls.some((call) => call.method === 'PUT')).toBe(false);
  await act(async () => release());
  await screen.findByText(/Your calendar is up to date/);
  await waitFor(() => expect(provider.live()[0].summary).toBe('Changed title'));
  await screen.findByText(/ 1 event written, 0 removed\./);
  expect(provider.live()[0].start.dateTime).toBe('2026-10-15T15:00:00.000Z');
  rerender(card([]));
  await waitFor(() => expect(provider.live()).toHaveLength(0));
  await screen.findByText(/ 0 events written, 1 removed\./);
  expect(localStorage.length).toBe(1);
  expect(localStorage.getItem(localStorage.key(0))).toBe('c1');
});

it('reports partial failures and repairs them on a manual retry without another grant', async () => {
  const network = async (url, init) => init.method === 'POST' ? calendarResponse(429) : provider.fetchImpl(url, init);
  vi.stubGlobal('fetch', network);
  render(card());
  start();
  await screen.findByText(/Some events could not be updated/);
  expect(screen.queryByText(/Your calendar is up to date/)).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('.ics download');
  vi.stubGlobal('fetch', provider.fetchImpl);
  start();
  await screen.findByText(/Your calendar is up to date/);
  expect(provider.live()).toHaveLength(1);
  expect(auth.grant).toHaveBeenCalledTimes(1);
});

it('reports a stored event whose response was lost and reconciles it on retry', async () => {
  vi.stubGlobal('fetch', async (url, init) => {
    const answer = await provider.fetchImpl(url, init);
    if (init.method === 'POST') throw new TypeError('Connection lost');
    return answer;
  });
  render(card());
  start();
  await screen.findByText(/calendar changes could not be confirmed/);
  expect(screen.getByRole('status')).toHaveTextContent('Check your Google Calendar');
  expect(provider.live()).toHaveLength(1);
  vi.stubGlobal('fetch', provider.fetchImpl);
  start();
  await screen.findByText(/Your calendar is up to date/);
  expect(provider.live()).toHaveLength(1);
});

it.each([
  [403, 'accessNotConfigured', /has not finished its calendar setup/, false],
  [403, 'insufficientPermissions', /access wasn’t granted/, true],
  [403, 'rateLimitExceeded', /could not be updated just now/, true],
  [401, 'authError', /access expired or was revoked/, true],
])('renders the provider refusal (%i, %s) safely', async (status, reason, message, retry) => {
  vi.stubGlobal('fetch', async () => calendarResponse(status, {
    error: { message: 'synthetic private response', errors: [{ reason }] },
  }));
  render(card());
  start();
  await screen.findByText(message);
  expect(screen.getByRole('status')).toHaveTextContent('.ics');
  expect(screen.queryByText(/synthetic private/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /sync my sessions/i }) !== null).toBe(retry);
  expect(provider.calls).toHaveLength(0);
  if (status === 401 || reason === 'insufficientPermissions') {
    vi.stubGlobal('fetch', provider.fetchImpl);
    start();
    await screen.findByText(/Your calendar is up to date/);
    expect(auth.grant).toHaveBeenCalledTimes(2);
  }
});

it('leaves a refused popup grant unwritten', async () => {
  auth.grant.mockRejectedValueOnce({ code: 'auth/popup-closed-by-user' });
  render(card());
  start();
  await screen.findByText(/access wasn’t granted/);
  expect(provider.calls).toHaveLength(0);
});

it('says when the browser blocked the Google window, and syncs on the next tap', async () => {
  auth.grant.mockRejectedValueOnce({ code: 'auth/popup-blocked' });
  render(card());
  start();
  await screen.findByText(/browser blocked the Google window/);
  expect(provider.calls).toHaveLength(0);
  start();
  await screen.findByText(/calendar is up to date/);
});

it('clears a missing calendar before a failed replacement and reuses the next successful creation', async () => {
  vi.stubGlobal('fetch', async (url, init) => calendarResponse(init.method === 'GET' ? 404 : 400));
  render(card());
  start();
  await screen.findByText(/could not be updated just now/);
  expect(readCalendarId(calendarUser)).toBeNull();
  vi.stubGlobal('fetch', provider.fetchImpl);
  start();
  await screen.findByText(/Your calendar is up to date/);
  expect(readCalendarId(calendarUser)).toBe('c1');
  expect(provider.calls.filter((call) => call.url.endsWith('/calendars'))).toHaveLength(1);
});

it('syncs again when the event renames the room of a saved session', async () => {
  const named = (name) => ({ ...calendarEvent, venue: { places: [{ id: 'river-room', name }] } });
  const inRoom = [{ ...calendarSession, location: '', placeId: 'river-room' }];
  const { rerender } = render(card(inRoom, calendarUser, named('River room')));
  start();
  await screen.findByText(/Your calendar is up to date/);
  expect(provider.live()[0].location).toBe('River room');
  rerender(card(inRoom, calendarUser, named('Lake room')));
  await waitFor(() => expect(provider.live()[0].location).toBe('Lake room'));
});

it('aborts pending work on account change and obtains a separate grant and calendar', async () => {
  let release;
  let signal;
  vi.stubGlobal('fetch', (_url, init) => {
    signal = init.signal;
    return new Promise((resolve) => { release = resolve; });
  });
  const { rerender, unmount } = render(card());
  start();
  await waitFor(() => expect(signal).toBeDefined());
  const other = { ...calendarUser, uid: 'u2' };
  rerender(card([calendarSession], other));
  expect(signal.aborted).toBe(true);
  await act(async () => release(calendarResponse(200, { items: [] })));
  expect(screen.queryByText(/Your calendar is up to date/)).not.toBeInTheDocument();
  vi.stubGlobal('fetch', provider.fetchImpl);
  start();
  await screen.findByText(/Your calendar is up to date/);
  expect(auth.grant).toHaveBeenLastCalledWith(other, expect.anything());
  expect(readCalendarId(other)).toBe('c1');
  expect(localStorage.length).toBe(2);
  unmount();
});

describe('disconnect', () => {
  const REVOKE = 'https://oauth2.googleapis.com/revoke';
  const own = { id: 'mine', summary: 'Dinner with friends', status: 'confirmed' };
  let revoked;
  let revokeFails;
  // The revocation endpoint answers no-cors: opaque, or a network failure.
  const network = async (url, init) => {
    if (url !== REVOKE) return provider.fetchImpl(url, init);
    if (revokeFails) throw new TypeError('Failed to fetch');
    revoked.push({ mode: init.mode, token: init.body.get('token'), left: provider.live().map((event) => event.id) });
    return Response.error();
  };
  beforeEach(() => {
    revoked = [];
    revokeFails = false;
    provider = calendarProvider([own]);
    vi.stubGlobal('fetch', network);
  });
  const button = () => screen.getByRole('button', { name: 'Disconnect Google Calendar' });
  const ask = async () => { fireEvent.click(button()); await screen.findByRole('button', { name: 'Stay connected' }); };
  const confirm = (name) => fireEvent.click(screen.getByRole('button', { name }));
  const REMOVE_ONE = 'Remove 1 session from your Google Calendar and disconnect';
  const synced = async (sessions) => {
    const view = render(card(sessions));
    start();
    await screen.findByText(/Your calendar is up to date/);
    return view;
  };

  it('states the count, removes only the synced sessions, then ends access, and stays disconnected when bookmarks change', async () => {
    const { rerender } = await synced([calendarSession, { ...calendarSession, id: 's2' }]);
    await ask();
    expect(screen.getByRole('status')).toHaveTextContent('This removes 2 sessions from your Google Calendar');
    expect(screen.getByRole('status')).toHaveFocus();
    expect(provider.live()).toHaveLength(3);
    confirm('Remove 2 sessions from your Google Calendar and disconnect');
    await screen.findByText(/We asked Google to end access/);
    expect(revoked).toEqual([{ mode: 'no-cors', token: 'synthetic-access', left: ['mine'] }]);
    expect(provider.live()).toEqual([own]);
    expect(localStorage.length).toBe(0);
    expect(screen.queryByRole('button', { name: /disconnect/i })).toBeNull();
    expect(screen.getByRole('status')).toHaveFocus();
    expect(screen.getByRole('link', { name: /your Google account/ })).toHaveAttribute('href', 'https://myaccount.google.com/connections');
    const calls = provider.calls.length;
    rerender(card([{ ...calendarSession, title: 'Changed title' }]));
    await act(async () => {});
    expect(provider.calls).toHaveLength(calls);
    expect(auth.grant).toHaveBeenCalledTimes(1);
  });

  it('is offered after a reload, counts older events without the owner marker, and is absent once disconnected', async () => {
    provider = calendarProvider([own, { id: 'old', status: 'confirmed', extendedProperties: { private: { 'eventrunner/sessionId': 's9' } } }]);
    const first = render(card());
    await ask();
    confirm(REMOVE_ONE);
    await screen.findByText(/We asked Google to end access/);
    expect(provider.live()).toEqual([own]);
    expect(auth.grant).toHaveBeenCalledTimes(1);
    first.unmount();
    render(card());
    expect(screen.queryByRole('button', { name: /disconnect/i })).toBeNull();
  });

  it('holds a bookmark change while asking, and catches up when the attendee stays connected', async () => {
    const { rerender } = await synced();
    await ask();
    rerender(card([{ ...calendarSession, title: 'Changed title' }]));
    await act(async () => {});
    expect(provider.live().some((event) => event.summary === 'Changed title')).toBe(false);
    confirm('Stay connected');
    expect(button()).toHaveFocus();
    await waitFor(() => expect(provider.live().some((event) => event.summary === 'Changed title')).toBe(true));
    expect(revoked).toHaveLength(0);
    expect(auth.grant).toHaveBeenCalledTimes(1);
  });

  it('keeps syncing bookmark changes when the count could not be read', async () => {
    const { rerender } = await synced();
    vi.stubGlobal('fetch', async () => calendarResponse(503));
    fireEvent.click(button());
    await screen.findByText(/could not be disconnected/);
    vi.stubGlobal('fetch', network);
    rerender(card([{ ...calendarSession, title: 'Changed title' }]));
    await screen.findByText(/Your calendar is up to date/);
    expect(provider.live().some((event) => event.summary === 'Changed title')).toBe(true);
    expect(auth.grant).toHaveBeenCalledTimes(1);
  });

  it('syncs a bookmark change that arrived while a failed count was pending', async () => {
    const { rerender } = await synced();
    let fail;
    vi.stubGlobal('fetch', () => new Promise((resolve) => { fail = () => resolve(calendarResponse(503)); }));
    fireEvent.click(button());
    await waitFor(() => expect(fail).toBeDefined());
    rerender(card([{ ...calendarSession, title: 'Changed title' }]));
    vi.stubGlobal('fetch', network);
    await act(async () => fail());
    await waitFor(() => expect(provider.live().some((event) => event.summary === 'Changed title')).toBe(true));
  });

  it('removes a session that another open tab adds during the removal, before access ends', async () => {
    await synced();
    await ask();
    vi.stubGlobal('fetch', async (url, init) => {
      const answer = await network(url, init);
      if (init.method === 'DELETE' && !provider.events.has('late')) {
        provider.events.set('late', { id: 'late', status: 'confirmed', extendedProperties: { private: {
          'eventrunner/owner': 'saved-session', 'eventrunner/sessionId': 's2' } } });
      }
      return answer;
    });
    confirm(REMOVE_ONE);
    await screen.findByText(/We asked Google to end access/);
    expect(revoked).toEqual([{ mode: 'no-cors', token: 'synthetic-access', left: ['mine'] }]);
  });

  it('keeps the connection when the grant is refused', async () => {
    auth.grant.mockRejectedValueOnce({ code: 'auth/popup-closed-by-user' });
    render(card());
    fireEvent.click(button());
    await screen.findByText(/nothing was disconnected/);
    expect(button()).toBeInTheDocument();
    expect(readCalendarId(calendarUser)).toBe('c1');
    expect(provider.calls).toHaveLength(0);
    expect(revoked).toHaveLength(0);
  });

  it('says how many sessions could not be removed, keeps access, and finishes on a retry', async () => {
    await synced([calendarSession, { ...calendarSession, id: 's2' }]);
    const stuck = provider.live().find((event) => event.id !== 'mine').id;
    provider.failures.set(`DELETE /calendar/v3/calendars/c1/events/${stuck}`, 500);
    await ask();
    confirm(/^Remove 2 sessions/);
    await screen.findByText(/1 session could not be removed/);
    expect(screen.getByRole('status')).toHaveFocus();
    expect(revoked).toHaveLength(0);
    expect(readCalendarId(calendarUser)).toBe('c1');
    provider.failures.clear();
    await ask();
    confirm(REMOVE_ONE);
    await screen.findByText(/We asked Google to end access/);
    expect(revoked).toHaveLength(1);
    expect(provider.live()).toEqual([own]);
    expect(auth.grant).toHaveBeenCalledTimes(1);
  });

  it('keeps the control when Google cannot be reached to end access', async () => {
    revokeFails = true;
    render(card());
    await ask();
    expect(screen.getByRole('status')).toHaveTextContent('There are no sessions to remove');
    confirm('Disconnect');
    await screen.findByText(/could not be disconnected/);
    expect(button()).toBeInTheDocument();
    expect(readCalendarId(calendarUser)).toBe('c1');
  });

  it('ends access without creating a calendar when the attendee already deleted it at Google', async () => {
    vi.stubGlobal('fetch', async (url, init) => (url === REVOKE ? network(url, init)
      : init.method === 'GET' ? calendarResponse(404) : provider.fetchImpl(url, init)));
    render(card());
    await ask();
    confirm('Disconnect');
    await screen.findByText(/We asked Google to end access/);
    expect(revoked).toHaveLength(1);
    expect(provider.calls).toHaveLength(0);
  });

  it('runs one pass for a repeated click', async () => {
    await synced();
    await ask();
    const remove = screen.getByRole('button', { name: REMOVE_ONE });
    fireEvent.click(remove);
    fireEvent.click(remove);
    await screen.findByText(/We asked Google to end access/);
    expect(revoked).toHaveLength(1);
    expect(provider.calls.filter((call) => call.method === 'DELETE')).toHaveLength(1);
  });
});

const SPANISH = { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish };

it('syncs, counts and disconnects in Spanish', async () => {
  render(<LanguageContext.Provider value={SPANISH}>{card()}</LanguageContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Sincronizar mis sesiones con Google Calendar' }));
  expect(await screen.findByText(/Tu calendario está al día\./)).toHaveTextContent('Eventos escritos: 1. Eventos quitados: 0.');
  fireEvent.click(screen.getByRole('button', { name: 'Desconectar Google Calendar' }));
  expect(await screen.findByRole('button', { name: 'Quitar 1 sesión de tu Google Calendar y desconectar' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Seguir con la conexión' }));
  expect(screen.getByRole('button', { name: 'Desconectar Google Calendar' })).toBeInTheDocument();
});

it('says in Spanish that calendar access was not granted', async () => {
  auth.grant.mockRejectedValueOnce(Object.assign(new Error('closed'), { code: 'auth/popup-closed-by-user' }));
  render(<LanguageContext.Provider value={SPANISH}>{card()}</LanguageContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Sincronizar mis sesiones con Google Calendar' }));
  expect(await screen.findByText(/No se dio acceso al calendario\./)).toBeInTheDocument();
});
