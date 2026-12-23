// The sessions do not wait for the checklist's answer, and only an answer that
// adds rows above them holds the page (#2396).
import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';

const SPEAKER = { speakerId: 'rae', firstName: 'Rae', lastName: 'Okonkwo', status: 'approved' };
const list = vi.hoisted(() => vi.fn());
const hub = vi.hoisted(() => ({ changed: null }));
const content = vi.hoisted(() => ({ value: null }));
vi.mock('../contexts/AuthContext.jsx', () => { const user = { uid: 'me' }; return { useAuth: () => ({ user }) }; });
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ profile: { speakerId: 'rae' }, status: 'ready' }) }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: {}, features: {} }) }));
vi.mock('../contexts/ContentContext.jsx', () => ({ useContent: () => content.value }));
vi.mock('../lib/speakerProfileApi.js', () => ({ getOwnSpeakerProfile: async () => SPEAKER }));
vi.mock('../lib/speakerMaterialsApi.js', () => ({ listSpeakerSessionMaterials: list }));
vi.mock('../components/SignInPanel.jsx', () => ({ default: () => null }));
vi.mock('../components/speaker/SpeakerStatusHeader.jsx', () => ({ default: () => null }));
vi.mock('../components/speaker/SpeakerResourceCard.jsx', () => ({ default: () => null }));
vi.mock('../components/speaker/SpeakerSessionHub.jsx', () => ({
  default: ({ onMaterialsChanged }) => { hub.changed = onMaterialsChanged; return <p>The sessions</p>; },
}));
const { RouteWaitContext } = await import('../lib/routeLoading.jsx');
const { default: SpeakerDashboard } = await import('./SpeakerDashboard.jsx');

let answer;
let refuse;
const nextCheck = () => list.mockReturnValueOnce(new Promise((resolve, reject) => { answer = resolve; refuse = reject; }));
const settle = (run) => act(async () => { run(); });
const PROGRAMME = [{ id: 'one', title: 'Opening', visible: true, speakerIds: ['rae'] }];
const materialsRow = () => screen.queryByText('Send materials for Opening')?.closest('li');
const page = (address = '/speaker/dashboard') => (
  <RouteWaitContext.Provider value={() => null}>
    <MemoryRouter initialEntries={[address]}><SpeakerDashboard /></MemoryRouter>
  </RouteWaitContext.Provider>
);
const open = (address) => act(async () => { content.view = render(page(address)); });

beforeEach(() => {
  list.mockReset();
  nextCheck();
  content.value = { scheduleData: PROGRAMME, isPending: () => false, retry: vi.fn() };
});

it('draws the sessions and every row before the answer, and the answer adds no row', async () => {
  await open();
  expect(screen.getByText('The sessions')).toBeVisible();
  const rows = screen.getAllByRole('listitem');
  expect(rows).toHaveLength(3);
  await settle(() => answer([{ reviewStatus: 'pending' }]));
  expect(screen.getAllByRole('listitem')).toEqual(rows);
  expect(materialsRow()).toHaveTextContent('(done)');
});

it('keeps the rows and the sessions when the check fails', async () => {
  await open();
  await settle(() => refuse(new Error('offline')));
  expect(screen.getByRole('alert')).toHaveTextContent('Your materials could not be checked.');
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByText('The sessions')).toBeVisible();
});

it('keeps the marks while a sent material is checked', async () => {
  await open();
  await settle(() => answer([{ reviewStatus: 'pending' }]));
  nextCheck();
  await settle(() => hub.changed());
  expect(list).toHaveBeenCalledTimes(2);
  expect(materialsRow()).toHaveTextContent('(done)');
  expect(screen.getByRole('region', { name: 'Speaker checklist' })).toHaveAttribute('aria-busy', 'true');
  await settle(() => answer([]));
  expect(materialsRow()).not.toHaveTextContent('(done)');
  expect(screen.getByRole('region', { name: 'Speaker checklist' })).toHaveAttribute('aria-busy', 'false');
});

it('waits for the live programme only when the saved one has no session of the speaker', async () => {
  content.value = { scheduleData: [], isPending: (stream) => stream === 'cmsSchedule', retry: vi.fn() };
  await open();
  expect(screen.queryByText('The sessions')).toBeNull();
  expect(list).not.toHaveBeenCalled();
  content.value = { ...content.value, scheduleData: PROGRAMME };
  await act(async () => { content.view.rerender(page()); });
  expect(screen.getByText('The sessions')).toBeVisible();
  expect(materialsRow()).not.toBeNull();
});

it('does not wait for the live programme when a link names the sessions', async () => {
  content.value = { scheduleData: [], isPending: () => true, retry: vi.fn() };
  await open('/speaker/dashboard#speaker-sessions-heading');
  expect(screen.getByText('The sessions')).toBeVisible();
});
