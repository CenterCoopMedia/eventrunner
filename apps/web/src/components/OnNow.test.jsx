// On now and next on the home page (issue #2379). The clock, the time zone
// choice and the schedule rules are real; only the providers are stubbed.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const state = vi.hoisted(() => ({ content: null, language: 'en' }));
const eventConfig = {
  timezone: 'America/New_York', days: [{ id: 'one', date: '2026-10-15', startTime: '09:00', endTime: '17:00' }],
  venue: { places: [{ id: 'hall', name: 'Main hall' }] },
};
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig, features: { schedule: true } }) }));
vi.mock('../contexts/PublicLanguageProvider.jsx', () => ({ usePublicContent: () => state.content }));
vi.mock('../lib/eventTime.js', async (original) => ({ ...await original(), readerZone: () => 'America/Los_Angeles' }));

import OnNow, { rowsFor } from './OnNow.jsx';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import { choiceKey } from '../lib/eventBrowserState.js';

const session = (id, startTime, endTime, more) => ({ id, title: `Session ${id}`, dayId: 'one', startTime, endTime, ...more });
const SESSIONS = [
  session('a', '10:00', '11:00', { placeId: 'hall' }),
  ...['b', 'c', 'd', 'e'].map((id) => session(id, '11:15', '12:00')),
];
const language = () => (state.language === 'es' ? { ...englishLanguage, language: 'es', text: (_en, es) => es } : englishLanguage);
const draw = () => render(<LanguageContext.Provider value={language()}><MemoryRouter><OnNow /></MemoryRouter></LanguageContext.Provider>);
const cell = (name) => within(screen.getByRole('region', { name }));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-10-15T14:30:00Z') });
  localStorage.clear();
  state.language = 'en';
  state.content = { scheduleData: SESSIONS, getPublicPage: () => ({ id: 'schedule' }) };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('lists the running session with its time and room, and the first three that start next', () => {
  draw();
  expect(cell('On now').getByRole('link', { name: 'Session a' })).toHaveAttribute('href', '/schedule/a');
  expect(cell('On now').getByText(/Main hall/)).toHaveTextContent('10:00–11:00 AM EDT · Main hall');
  expect(cell('Next').getAllByRole('listitem')).toHaveLength(3);
  expect(cell('Next').getByText('3 of 4')).toBeInTheDocument();
});

it('moves on with the clock and leaves when the day has no session left', () => {
  draw();
  act(() => { vi.advanceTimersByTime(31 * 60_000); });
  expect(cell('On now').getByText('No session is on right now.')).toBeInTheDocument();
  act(() => { vi.advanceTimersByTime(15 * 60_000); });
  expect(cell('On now').getAllByRole('listitem')).toHaveLength(3);
  expect(cell('Next').getByText('No more sessions start today.')).toBeInTheDocument();
  act(() => { vi.advanceTimersByTime(45 * 60_000); });
  expect(screen.queryByRole('region')).toBeNull();
});

it('prints the times in the zone the reader chose on the schedule page', () => {
  localStorage.setItem(choiceKey('schedule-time'), 'yours');
  draw();
  expect(cell('On now').getByText(/Main hall/)).toHaveTextContent('7:00–8:00 AM PDT · Main hall');
});

it('speaks Spanish on a Spanish page', () => {
  state.language = 'es';
  draw();
  expect(cell('En curso').getByText(/Main hall/)).toHaveTextContent('10:00–11:00');
  expect(cell('A continuación').getByText('3 de 4')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Ver el programa completo' })).toBeInTheDocument();
});

it('keeps an editor in the draft preview', () => {
  render(<MemoryRouter initialEntries={['/?preview=1']}><OnNow /></MemoryRouter>);
  expect(screen.getByRole('link', { name: 'Session a' })).toHaveAttribute('href', '/schedule/a?preview=1');
  expect(screen.getByRole('link', { name: 'See the full schedule' })).toHaveAttribute('href', '/schedule?preview=1');
});

it('draws nothing while the schedule page is not public', () => {
  state.content.getPublicPage = () => null;
  expect(draw().container).toBeEmptyDOMElement();
});

it('shows every running session when the live schedule has more at one time than the built one', () => {
  state.content = { ...state.content, scheduleData: [SESSIONS[0]] };
  const { rerender } = draw();
  state.content = { ...state.content, scheduleData: [session('a', '10:00', '11:00'), session('x', '09:30', '10:45')] };
  rerender(<LanguageContext.Provider value={language()}><MemoryRouter><OnNow /></MemoryRouter></LanguageContext.Provider>);
  expect(cell('On now').getAllByRole('listitem')).toHaveLength(2);
});

it('holds one to three rows, for the most sessions that run at one time', () => {
  expect(rowsFor(eventConfig, [])).toBe(3);
  expect(rowsFor(eventConfig, [session('a', '09:00', '10:00'), session('b', '10:00', '11:00')])).toBe(1);
  expect(rowsFor(eventConfig, [session('a', '09:00', '11:00'), session('b', '09:30', '10:30')])).toBe(2);
  expect(rowsFor(eventConfig, [session('a', '09:00', '11:00'), session('b', '09:30', '10:30', { cancelled: true })])).toBe(1);
  expect(rowsFor(eventConfig, [session('a', '9:00 AM', ''), session('b', '09:00', '')])).toBe(2);
  expect(rowsFor(eventConfig, SESSIONS)).toBe(3);
  const twoDays = { ...eventConfig, days: [...eventConfig.days, { id: 'two', date: '2026-10-16' }] };
  expect(rowsFor(twoDays, [session('a', '23:30', '00:30'), session('b', '00:00', '01:00', { dayId: 'two' })])).toBe(2);
});
