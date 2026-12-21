import { afterEach, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { readsUnconfirmed, resetServerReadsForTest, trackServerRead, useReadsUnconfirmed } from './serverReads.js';

afterEach(() => resetServerReadsForTest());

it('flags a read the server answered once it falls back to the cache or fails, until the server answers again', () => {
  const first = trackServerRead();
  const second = trackServerRead();
  first.note({ fromCache: false });
  second.note({ fromCache: false });
  expect(readsUnconfirmed()).toBe(false);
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

it('counts cached deliveries and failures before the first server answer as still loading', () => {
  // A slow network: the SDK gives up waiting and answers from the empty
  // cache, or delivers the server's documents before its answer is complete.
  const read = trackServerRead();
  read.note({ fromCache: true });
  read.note(undefined);
  read.fail();
  expect(readsUnconfirmed()).toBe(false);
});

it('re-renders a reader when the state changes', () => {
  const read = trackServerRead();
  read.note({ fromCache: false });
  const { result } = renderHook(() => useReadsUnconfirmed());
  expect(result.current).toBe(false);
  act(() => read.note({ fromCache: true }));
  expect(result.current).toBe(true);
  act(() => read.until(() => {})());
  expect(result.current).toBe(false);
});
