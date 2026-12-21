import { afterEach, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { readsUnconfirmed, resetServerReadsForTest, trackServerRead, useReadsUnconfirmed } from './serverReads.js';

afterEach(() => resetServerReadsForTest());

it('names a read unconfirmed from its first cached delivery until the server answers', () => {
  const first = trackServerRead();
  const second = trackServerRead();
  // Nothing delivered yet: the page shows its own loading state.
  expect(readsUnconfirmed()).toBe(false);
  first.note({ fromCache: false });
  second.note({ fromCache: true });
  expect(readsUnconfirmed()).toBe(true);
  second.note({ fromCache: false });
  expect(readsUnconfirmed()).toBe(false);
  first.fail();
  expect(readsUnconfirmed()).toBe(true);
  first.stop();
  expect(readsUnconfirmed()).toBe(false);
  // A detached read cannot report again.
  first.note({ fromCache: true });
  expect(readsUnconfirmed()).toBe(false);
});

it('treats a delivery without metadata as unconfirmed', () => {
  trackServerRead().note(undefined);
  expect(readsUnconfirmed()).toBe(true);
});

it('re-renders a reader when the state changes', () => {
  const read = trackServerRead();
  const { result } = renderHook(() => useReadsUnconfirmed());
  expect(result.current).toBe(false);
  act(() => read.note({ fromCache: true }));
  expect(result.current).toBe(true);
  act(() => read.stop());
  expect(result.current).toBe(false);
});
