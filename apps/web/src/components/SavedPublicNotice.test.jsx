import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SavedPublicNotice from './SavedPublicNotice.jsx';
import { getKeptSchedule, KEPT_SCHEDULE_KEY } from '../lib/keptSchedule.js';
import { confirmations, recordPublicRead } from '../lib/savedPublicBuild.js';

const BASE = new URL('/', location.origin).href;
const DATASETS = ['config/event', 'config/features', 'config/theme', 'cmsContent', 'cmsPages', 'cmsSchedule', 'speakers_public'];
let registration;
let service;

const setOnline = (value) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);
const pass = (ms) => act(() => vi.advanceTimersByTimeAsync(ms));
const answer = () => DATASETS.forEach((name) => recordPublicRead(name, 'server'));

async function show(saved = true, route = '/schedule') {
  if (saved) {
    document.head.insertAdjacentHTML('beforeend',
      `<meta name="eventrunner-saved-build" content="${'a'.repeat(64)}|2027-05-13T13:30:00Z|2027-05-13T12:05:00Z">`);
  }
  render(<MemoryRouter initialEntries={[route]}><SavedPublicNotice /></MemoryRouter>);
  await pass(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  setOnline(true);
  registration = Object.assign(new EventTarget(), { scope: BASE, active: { postMessage: vi.fn() }, waiting: null });
  service = Object.assign(new EventTarget(), {
    controller: null, getRegistration: vi.fn(async () => registration), register: vi.fn(async () => registration),
  });
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), {}));
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: service });
  Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: false } });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ enabled: true, routes: ['/', '/schedule'] })));
});

afterEach(() => {
  document.querySelector('meta[name="eventrunner-saved-build"]')?.remove();
  document.documentElement.lang = 'en';
  confirmations.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('SavedPublicNotice', () => {
  it('says nothing on a saved page that heard from the server', async () => {
    await show();
    await pass(5000);
    act(answer);
    await pass(60_000);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each([['plain', 0], ['centered', 1]])('follows the schedule on a %s home page only for its figures', async (look, notices) => {
    if (look !== 'plain') document.body.insertAdjacentHTML('beforeend', `<article data-home-look="${look}"></article>`);
    await show(true, '/');
    act(() => ['config/event', 'config/features', 'config/theme', 'cmsContent', 'cmsPages', 'cmsOrganizations', 'cmsTimeline']
      .forEach((name) => recordPublicRead(name, 'server')));
    await pass(400_000);
    await pass(20_000);
    // The schedule is off, so nothing reads it.
    expect(screen.queryAllByRole('status')).toHaveLength(0);
    act(() => { recordPublicRead('cmsSchedule', 'server'); recordPublicRead('cmsSchedule', 'interrupted'); });
    await pass(400_000);
    await pass(20_000);
    expect(screen.queryAllByRole('status')).toHaveLength(notices);
    document.querySelector('article[data-home-look]')?.remove();
  });

  it('gives the time of the information when there is no signal, and goes when the signal is back', async () => {
    await show();
    act(answer);
    setOnline(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(screen.getByRole('status')).toHaveTextContent(/^Saved copy from May 13, .+\. Check times and places with event staff\.$/);
    expect(screen.queryByRole('button')).toBeNull();
    setOnline(true);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('uses the language of the page', async () => {
    document.documentElement.lang = 'es';
    setOnline(false);
    await show();
    expect(screen.getByRole('status')).toHaveTextContent(/^Copia guardada del 13 may, .+ Confirme horas y lugares con el personal\.$/);
    expect(screen.getByRole('status')).toHaveAttribute('lang', 'es');
  });

  it('waits fifteen seconds for the first server answer before it calls the data old', async () => {
    await show();
    await pass(14_000);
    expect(screen.queryByRole('status')).toBeNull();
    await pass(2000);
    expect(screen.getByRole('status')).toHaveTextContent('Saved copy from');
    act(answer);
    await pass(1000);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers a new copy that waits', async () => {
    registration.waiting = { postMessage: vi.fn() };
    await show();
    act(answer);
    expect(screen.getByRole('status')).toHaveTextContent('There is a new version of this page.');
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(registration.waiting.postMessage).toHaveBeenCalledWith({ type: 'public-offline-use-update' }, expect.anything());
    await pass(10_000);
    expect(screen.getByRole('status')).toHaveTextContent('The new version did not open. Try again.');
    setOnline(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });

  it('starts a saved copy on a public page, and never with Save-Data', async () => {
    service.getRegistration.mockResolvedValue(undefined);
    await show(false);
    expect(service.register).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();
    service.register.mockClear();
    navigator.connection.saveData = true;
    await show(false);
    expect(service.register).not.toHaveBeenCalled();
  });

  it('takes the kept schedule off this device when the saved copy is off', async () => {
    localStorage.setItem(KEPT_SCHEDULE_KEY, '{"account":"a","keep":true}');
    await show();
    expect(getKeptSchedule()).not.toBeNull();
    document.body.innerHTML = '';
    fetch.mockImplementation(async () => Response.json({ enabled: false, routes: [] }));
    await show();
    expect(getKeptSchedule()).toBeNull();
  });

  it('reads the policy again when the signal is back, for a page opened with no signal', async () => {
    localStorage.setItem(KEPT_SCHEDULE_KEY, '{"account":"a","keep":true}');
    fetch.mockImplementation(async () => { throw new TypeError('offline'); });
    await show();
    expect(getKeptSchedule()).not.toBeNull();
    fetch.mockImplementation(async () => Response.json({ enabled: false, routes: [] }));
    act(() => { window.dispatchEvent(new Event('online')); });
    await pass(0);
    expect(getKeptSchedule()).toBeNull();
  });

  it('takes the kept schedule off a device with Save-Data on at once, with no signal too', async () => {
    localStorage.setItem(KEPT_SCHEDULE_KEY, '{"account":"a","keep":true}');
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
    fetch.mockImplementation(async () => { throw new TypeError('offline'); });
    await show();
    expect(getKeptSchedule()).toBeNull();
  });
});
