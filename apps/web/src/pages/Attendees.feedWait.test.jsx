// An attendee feed above the directory is drawn together with it (#2385), and
// neither one waits for long when the other does not answer. A directory that
// comes first never waits (#2745).
import { useLayoutEffect } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';

const calls = vi.hoisted(() => ({ people: null, waiting: null, theme: {} }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features: { attendeeDirectory: true, socialFeed: true }, badges: { categories: [] }, eventConfig: {}, theme: calls.theme }),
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

const open = (theme = {}) => {
  calls.theme = theme;
  render(<MemoryRouter><Attendees /></MemoryRouter>);
};
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

it('draws the people at once where they come first, and the feed when it answers', () => {
  open({ attendeesPage: 'people-first' });
  expect(screen.getByText('The feed')).not.toBeVisible();
  peopleArrive();
  expect(directory()).toBeVisible();
  expect(screen.getByText('The feed')).not.toBeVisible();
  feedArrives();
  expect(screen.getByText('The feed')).toBeVisible();
  expect(directory().compareDocumentPosition(screen.getByText('The feed'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it('holds a feed that answers first out of the page on a phone until the people above it are here', () => {
  open({ attendeesPage: 'people-first' });
  const held = () => screen.getByText('The feed').closest('.max-lg\\:hidden');
  feedArrives();
  expect(held()).not.toBeNull();
  peopleArrive();
  expect(held()).toBeNull();
});

it('draws both once both are here, and a later wait hides neither', () => {
  open();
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
  open();
  peopleArrive();
  wait(2_999);
  expect(directory()).toBeNull();
  wait(1);
  expect(directory()).toBeVisible();
});

it('shows the feed after three seconds when the directory does not answer', () => {
  open();
  feedArrives();
  wait(2_999);
  expect(screen.getByText('The feed')).not.toBeVisible();
  wait(1);
  expect(screen.getByText('The feed')).toBeVisible();
  peopleArrive();
  expect(directory()).toBeVisible();
});
