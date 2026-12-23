import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { englishLanguage, LanguageContext } from '../../contexts/PublicLanguageContext.jsx';
import DeviceScheduleMerge from './DeviceScheduleMerge.jsx';
import { DEVICE_BOOKMARK_KEY, getDeviceBookmarks } from '../../lib/deviceBookmarks.js';
import { removeDeviceBookmarks, setDeviceBookmarked, setDeviceMergePending } from '../../lib/deviceBookmarkChanges.js';

const state = vi.hoisted(() => ({
  user: { uid: 'account-one' }, access: true, confirmed: true, status: 'ready',
  features: { schedule: true, sessionBookmarks: true },
  read: vi.fn(), write: vi.fn(),
}));
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock('../../contexts/ProfileContext.jsx', () => ({
  useProfile: () => ({ attendeeAccess: state.access, profileConfirmed: state.confirmed, status: state.status }),
}));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ features: state.features }) }));
vi.mock('../../lib/bookmarksSource.js', () => ({
  readBookmarkImportVisibility: (...args) => state.read(...args),
  setSessionBookmarked: (...args) => state.write(...args),
}));

function view(language = englishLanguage) { return <LanguageContext.Provider value={language}><MemoryRouter><DeviceScheduleMerge /></MemoryRouter></LanguageContext.Provider>; }
function saved() { return JSON.parse(localStorage.getItem(DEVICE_BOOKMARK_KEY)); }

beforeEach(() => {
  removeDeviceBookmarks(getDeviceBookmarks().ids);
  setDeviceMergePending([]);
  state.user = { uid: 'account-one' };
  state.access = true;
  state.confirmed = true;
  state.status = 'ready';
  state.features = { schedule: true, sessionBookmarks: true };
  state.read.mockReset().mockResolvedValue('private');
  state.write.mockReset().mockResolvedValue({ bookmarked: true, count: 1 });
});

describe('browser save import consent', () => {
  it.each(['public', 'attendees_only'])('persists %s saves without a write until the reader agrees', async (visibility) => {
    state.read.mockResolvedValue(visibility);
    setDeviceBookmarked('one', true);
    setDeviceBookmarked('two', true);
    render(view());
    const agree = await screen.findByRole('button', { name: 'Add and share these sessions' });
    expect(screen.getByRole('region', { name: 'Browser-saved sessions' })).toHaveTextContent('Adding 2 sessions');
    expect(state.write).not.toHaveBeenCalled();
    expect(saved()).toEqual(['one', 'two']);
    fireEvent.click(screen.getByRole('button', { name: 'Keep in this browser' }));
    expect(saved()).toEqual(['one', 'two']);
    expect(state.write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Review adding to my account' }));
    await screen.findByRole('button', { name: 'Add and share these sessions' });
    // The earlier button's DOM was removed by Keep; use the reviewed choice.
    expect(agree.isConnected).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Add and share these sessions' }));
    await waitFor(() => expect(saved()).toEqual([]));
    expect(state.write.mock.calls.map(([request]) => request)).toEqual([
      { user: state.user, sessionId: 'one', bookmarked: true, expectedScheduleVisibility: visibility },
      { user: state.user, sessionId: 'two', bookmarked: true, expectedScheduleVisibility: visibility },
    ]);
  });

  it('waits for confirmed eligibility and for each private import before clearing browser saves', async () => {
    state.confirmed = false;
    state.status = 'pending-account';
    setDeviceBookmarked('one', true);
    setDeviceBookmarked('two', true);
    let finish;
    state.write.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const { rerender } = render(view());
    expect(state.read).not.toHaveBeenCalled();
    state.confirmed = true;
    rerender(view());
    expect(state.read).not.toHaveBeenCalled();
    state.status = 'ready';
    rerender(view());
    await waitFor(() => expect(state.write).toHaveBeenCalledTimes(1));
    expect(saved()).toEqual(['one', 'two']);
    expect(getDeviceBookmarks().merging).toEqual(['one', 'two']);
    await act(async () => { finish({ bookmarked: true, count: 1 }); });
    await waitFor(() => expect(saved()).toEqual([]));
    expect(state.write).toHaveBeenCalledTimes(2);
    expect(getDeviceBookmarks().merging).toEqual([]);
  });

  it('retains failed saves, drops unavailable sessions and does not treat feature-off 404 as a missing session', async () => {
    for (const id of ['one', 'gone', 'retry']) setDeviceBookmarked(id, true);
    state.write.mockResolvedValueOnce({ bookmarked: true }).mockRejectedValueOnce({ code: 'session-unavailable', status: 404 })
      .mockRejectedValue({ code: 'not-found', status: 404, message: 'Session bookmarking is not enabled for this event.' });
    render(view());
    await waitFor(() => expect(saved()).toEqual(['retry']));
    expect(await screen.findByRole('alert')).toHaveTextContent('not enabled');
    await screen.findByRole('button', { name: 'Add to my account' });
    expect(state.write).toHaveBeenCalledTimes(3);
  });

  it('keeps sessions the ticket does not include and still imports covered ones', async () => {
    for (const id of ['saturday', 'friday']) setDeviceBookmarked(id, true);
    state.write.mockRejectedValueOnce({ code: 'ticket-resource', status: 403, message: 'Your ticket does not include this session.' })
      .mockResolvedValueOnce({ bookmarked: true });
    render(view());
    await waitFor(() => expect(saved()).toEqual(['saturday']));
    expect(await screen.findByRole('alert')).toHaveTextContent('does not include some sessions');
    expect(state.write).toHaveBeenCalledTimes(2);
    expect(state.write.mock.calls[1][0].sessionId).toBe('friday');
  });

  it('keeps a cancelled session in the browser, imports the rest and does not try again by itself', async () => {
    for (const id of ['cancelled', 'friday']) setDeviceBookmarked(id, true);
    state.write.mockRejectedValueOnce({ code: 'session-cancelled', status: 409, message: 'This session is cancelled, so it cannot be saved.' })
      .mockResolvedValueOnce({ bookmarked: true });
    render(view());
    await waitFor(() => expect(saved()).toEqual(['cancelled']));
    expect(await screen.findByRole('alert')).toHaveTextContent('are cancelled');
    expect(state.write).toHaveBeenCalledTimes(2);
  });

  it('asks again if private visibility changed, retaining the browser copy until the new choice', async () => {
    setDeviceBookmarked('one', true);
    state.read.mockResolvedValueOnce('private').mockResolvedValue('public');
    state.write.mockRejectedValueOnce({ status: 409, message: 'Your schedule visibility changed.' });
    render(view());
    await screen.findByRole('button', { name: 'Add and share these sessions' });
    expect(state.write).toHaveBeenCalledTimes(1);
    expect(saved()).toEqual(['one']);
    fireEvent.click(screen.getByRole('button', { name: 'Add and share these sessions' }));
    await waitFor(() => expect(saved()).toEqual([]));
    expect(state.write.mock.calls[1][0].expectedScheduleVisibility).toBe('public');
  });

  it('keeps ineligible and feature-off device lists without reading or writing account data', () => {
    setDeviceBookmarked('one', true);
    state.access = false;
    const { rerender } = render(view());
    expect(state.read).not.toHaveBeenCalled();
    expect(state.write).not.toHaveBeenCalled();
    state.access = true;
    state.features.sessionBookmarks = false;
    rerender(view());
    expect(state.read).not.toHaveBeenCalled();
    expect(state.write).not.toHaveBeenCalled();
    expect(saved()).toEqual(['one']);
  });

  it('stops the old account’s remaining writes after identity changes', async () => {
    setDeviceBookmarked('one', true);
    setDeviceBookmarked('two', true);
    let finish;
    state.write.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const { rerender } = render(view());
    await waitFor(() => expect(state.write).toHaveBeenCalledTimes(1));
    state.user = { uid: 'account-two' };
    state.confirmed = false;
    rerender(view());
    await act(async () => { finish({ bookmarked: true, count: 1 }); });
    await waitFor(() => expect(saved()).toEqual(['two']));
    expect(state.write).toHaveBeenCalledTimes(1);
    expect(getDeviceBookmarks().merging).toEqual([]);
  });
});

const SPANISH = { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish };

describe('browser save import in Spanish', () => {
  it.each([
    ['public', ['one'], 'Si agregas 1 sesión a tu cuenta, cualquier persona con el enlace de tu programa podrá verla.'],
    ['attendees_only', ['one', 'two'], 'Si agregas 2 sesiones a tu cuenta, quienes asisten al evento y tienen acceso podrán verlas después de iniciar sesión.'],
  ])('says who can see the sessions before a %s import', async (visibility, ids, words) => {
    state.read.mockResolvedValue(visibility);
    for (const id of ids) setDeviceBookmarked(id, true);
    render(view(SPANISH));
    await screen.findByRole('button', { name: 'Agregar y compartir estas sesiones' });
    expect(screen.getByRole('region', { name: 'Sesiones guardadas en el navegador' })).toHaveTextContent(words);
    fireEvent.click(screen.getByRole('button', { name: 'Dejar en este navegador' }));
    expect(screen.getByRole('button', { name: 'Revisar si agregarlas a mi cuenta' })).toBeInTheDocument();
    expect(state.write).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: 'ticket-resource', status: 403 }, 'Tu entrada no incluye algunas sesiones guardadas en este navegador. Siguen aquí.'],
    [{ code: 'session-cancelled', status: 409 }, 'están canceladas, así que no se agregaron a tu cuenta. Siguen aquí.'],
    [{ code: 'unconfirmed' }, 'Es posible que alguna ya esté en tu cuenta. Tu programa muestra lo que está guardado.'],
    [{ code: 'forbidden', status: 403 }, 'Tu cuenta no tiene acceso de asistente.'],
    [{ code: 'not-found', status: 404 }, 'No se pudieron agregar las sesiones guardadas en este navegador. Siguen aquí. Inténtalo de nuevo.'],
  ])('keeps the sessions and says why in Spanish: %o', async (refusal, words) => {
    setDeviceBookmarked('one', true);
    state.write.mockRejectedValue({ ...refusal, message: 'English from the server.' });
    render(view(SPANISH));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.getByRole('alert')).not.toHaveTextContent('English');
    expect(saved()).toEqual(['one']);
  });

  it('says that some sessions were added when the signal goes in the middle', async () => {
    setDeviceBookmarked('one', true);
    setDeviceBookmarked('two', true);
    state.write.mockResolvedValueOnce({ bookmarked: true, count: 1 }).mockRejectedValue({ code: 'offline', message: 'x' });
    render(view(SPANISH));
    expect(await screen.findByRole('alert')).toHaveTextContent('Algunas sesiones ya están en tu cuenta. Las demás siguen aquí.');
    expect(saved()).toEqual(['two']);
  });
});
