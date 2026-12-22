// The attendee feed and the directory below it are drawn together (#2385), and
// neither one waits for long when the other does not answer.
import { useLayoutEffect } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';

const calls = vi.hoisted(() => ({ people: null, waiting: null }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features: { attendeeDirectory: true, socialFeed: true }, badges: { categories: [] }, eventConfig: {} }),
}));
vi.mock('../contexts/AuthContext.jsx', async () => ({ default: (await import('react')).createContext(null) }));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ uid: 'me', status: 'ready', attendeeAccess: true }) }));
vi.mock('../contexts/ContentContext.jsx', () => ({ useContent: () => ({ getPage: () => null, getSectionBlocks: () => [] }) }));
vi.mock('../components/ProfileSidebar.jsx', () => ({ default: () => null }));
vi.mock('../lib/profileSource.js', () => ({ subscribeDirectory: (_query, next) => { calls.people = next; return () => {}; } }));
vi.mock('../components/AttendeeFeed.jsx', () => ({
  default: function AttendeeFeed({ onWaitingChange }) {
    useLayoutEffect(() => { calls.waiting = onWaitingChange; onWaitingChange(true); }, [onWaitingChange]);
    return <p>The feed</p>;
  },
}));
const { default: Attendees } = await import('./Attendees.jsx');

const peopleArrive = () => act(() => calls.people([{ id: 'ana', displayName: 'Ana Prueba' }]));
const feedArrives = () => act(() => calls.waiting(false));
const wait = (ms) => act(() => vi.advanceTimersByTime(ms));
const directory = () => screen.queryByRole('link', { name: 'Ana Prueba' });

beforeEach(() => {
  vi.useFakeTimers();
  render(<MemoryRouter><Attendees /></MemoryRouter>);
});
afterEach(() => vi.useRealTimers());

it('draws both once both are here, and a later wait hides neither', () => {
  peopleArrive();
  expect(directory()).toBeNull();
  expect(screen.getByText('The feed')).not.toBeVisible();
  feedArrives();
  expect(directory()).toBeVisible();
  expect(screen.getByText('The feed')).toBeVisible();
  act(() => calls.waiting(true));
  expect(directory()).toBeVisible();
  expect(screen.getByText('The feed')).toBeVisible();
});

it('shows the directory after three seconds when the feed does not answer', () => {
  peopleArrive();
  wait(2_999);
  expect(directory()).toBeNull();
  wait(1);
  expect(directory()).toBeVisible();
});

it('shows the feed after three seconds when the directory does not answer', () => {
  feedArrives();
  wait(2_999);
  expect(screen.getByText('The feed')).not.toBeVisible();
  wait(1);
  expect(screen.getByText('The feed')).toBeVisible();
  peopleArrive();
  expect(directory()).toBeVisible();
});
