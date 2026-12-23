// The checklist and the sessions below it are drawn together (#2396).
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';

const SPEAKER = { speakerId: 'rae', firstName: 'Rae', lastName: 'Okonkwo', status: 'approved' };
const list = vi.hoisted(() => vi.fn());
const hub = vi.hoisted(() => ({ changed: null }));
vi.mock('../contexts/AuthContext.jsx', () => { const user = { uid: 'me' }; return { useAuth: () => ({ user }) }; });
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ profile: { speakerId: 'rae' }, status: 'ready' }) }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: {}, features: {} }) }));
vi.mock('../contexts/ContentContext.jsx', () => {
  const scheduleData = [{ id: 'one', title: 'Opening', visible: true, speakerIds: ['rae'] }];
  return { useContent: () => ({ scheduleData }) };
});
vi.mock('../lib/speakerProfileApi.js', () => ({ getOwnSpeakerProfile: async () => SPEAKER }));
vi.mock('../lib/speakerMaterialsApi.js', () => ({ listSpeakerSessionMaterials: list }));
vi.mock('../components/SignInPanel.jsx', () => ({ default: () => null }));
vi.mock('../components/speaker/SpeakerStatusHeader.jsx', () => ({ default: () => null }));
vi.mock('../components/speaker/SpeakerResourceCard.jsx', () => ({ default: () => null }));
vi.mock('../components/speaker/SpeakerSessionHub.jsx', () => ({
  default: ({ onMaterialsChanged }) => { hub.changed = onMaterialsChanged; return <p>The sessions</p>; },
}));
const { default: SpeakerDashboard } = await import('./SpeakerDashboard.jsx');

let answer;
let refuse;
const nextCheck = () => list.mockReturnValueOnce(new Promise((resolve, reject) => { answer = resolve; refuse = reject; }));
const settle = (run) => act(async () => { run(); });
const wait = (ms) => act(() => vi.advanceTimersByTime(ms));
const sessions = () => screen.getByText('The sessions');
const row = () => screen.queryByText('Send materials for Opening');

const open = (address = '/speaker/dashboard') => act(async () => {
  render(<MemoryRouter initialEntries={[address]}><SpeakerDashboard /></MemoryRouter>);
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  list.mockReset();
  nextCheck();
});
afterEach(() => vi.useRealTimers());

it('draws the sessions with the answer of the checklist', async () => {
  await open();
  expect(sessions()).not.toBeVisible();
  // The footer stays back meanwhile (index.css).
  expect(document.querySelector('[data-page-load]')).not.toBeNull();
  await settle(() => answer([]));
  expect(row()).toBeVisible();
  expect(sessions()).toBeVisible();
  expect(document.querySelector('[data-page-load]')).toBeNull();
});

it('draws the sessions when the check fails', async () => {
  await open();
  await settle(() => refuse(new Error('offline')));
  expect(screen.getByText('Your materials could not be checked.')).toBeVisible();
  expect(sessions()).toBeVisible();
});

it('draws the sessions after three seconds without an answer', async () => {
  await open();
  wait(2_999);
  expect(sessions()).not.toBeVisible();
  wait(1);
  expect(sessions()).toBeVisible();
  expect(document.querySelector('[data-page-load]')).toBeNull();
  // A later answer is still announced.
  await settle(() => answer([]));
  expect(screen.getByText('Your next steps are ready.')).toBeInTheDocument();
});

it('keeps the rows and the sessions while a sent material is checked', async () => {
  await open();
  await settle(() => answer([]));
  nextCheck();
  await settle(() => hub.changed());
  expect(list).toHaveBeenCalledTimes(2);
  expect(row()).toBeVisible();
  expect(sessions()).toBeVisible();
  expect(screen.queryByText('Checking your next steps…')).toBeNull();
  expect(screen.getByRole('region', { name: 'Speaker checklist' })).toHaveAttribute('aria-busy', 'true');
  await settle(() => answer([{ reviewStatus: 'pending' }]));
  expect(row()).toBeNull();
  expect(screen.getByRole('region', { name: 'Speaker checklist' })).toHaveAttribute('aria-busy', 'false');
});

it('draws the sessions at once for a link that names them', async () => {
  await open('/speaker/dashboard#speaker-sessions-heading');
  expect(sessions()).toBeVisible();
});
