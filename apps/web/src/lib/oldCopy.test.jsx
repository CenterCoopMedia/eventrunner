// The hold on a page whose built-in copy is older than the site (#2253).
import { Suspense } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { endOldCopyWait, OLD_COPY_WAIT_MS, OldCopyWait, resetOldCopyForTest, WHOLE_SITE } from './oldCopy.js';
import { startFirebaseNow } from './firebaseLoader.js';

vi.mock('./firebaseLoader.js', () => ({ startFirebaseNow: vi.fn() }));

const online = vi.spyOn(navigator, 'onLine', 'get');

function mark(value) {
  const meta = document.createElement('meta');
  meta.name = 'eventrunner-old-copy';
  meta.content = value;
  document.head.append(meta);
}
const show = (page) => render(<Suspense fallback={<p>Loading</p>}><OldCopyWait page={page} /><h1>Page {page}</h1></Suspense>);
const held = () => screen.queryByText('Loading') !== null;

beforeEach(() => {
  vi.useFakeTimers();
  online.mockReturnValue(true);
  startFirebaseNow.mockClear();
});
afterEach(() => {
  document.head.querySelector('meta[name="eventrunner-old-copy"]')?.remove();
  resetOldCopyForTest();
  vi.useRealTimers();
});

it('draws a page at once when the copy is current', () => {
  show('/schedule');
  expect(held()).toBe(false);
  expect(startFirebaseNow).not.toHaveBeenCalled();
});

it('holds a page until its live documents answer, and starts them at once', async () => {
  mark('content');
  show('/schedule');
  expect(held()).toBe(true);
  expect(startFirebaseNow).toHaveBeenCalledTimes(1);
  await act(async () => { endOldCopyWait('/speakers'); await vi.advanceTimersByTimeAsync(600); });
  expect(held()).toBe(true);
  await act(async () => { endOldCopyWait('/schedule'); await vi.advanceTimersByTimeAsync(600); });
  expect(held()).toBe(false);
});

it('shows the old copy when no answer comes in time, and does not wait again', async () => {
  mark('content');
  show('/schedule');
  await act(async () => { await vi.advanceTimersByTimeAsync(OLD_COPY_WAIT_MS - 1); });
  expect(held()).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(600); });
  expect(held()).toBe(false);
  show('/speakers');
  expect(held()).toBe(false);
});

it('shows the old copy at once with no connection', () => {
  mark('settings');
  online.mockReturnValue(false);
  show('/schedule');
  expect(held()).toBe(false);
});

it('holds the whole site only after a settings change', () => {
  mark('content');
  show(WHOLE_SITE);
  expect(held()).toBe(false);
  document.head.querySelector('meta[name="eventrunner-old-copy"]').content = 'settings';
  show(WHOLE_SITE);
  expect(held()).toBe(true);
});
