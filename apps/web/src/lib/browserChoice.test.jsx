import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useBrowserChoice } from './browserChoice.js';

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

it('keeps a choice in this browser and ignores a value the page does not offer', () => {
  const { result, rerender } = renderHook(({ allowed }) => useBrowserChoice('test-view', allowed), {
    initialProps: { allowed: ['list', 'room'] },
  });
  expect(result.current[0]).toBeNull();
  act(() => result.current[1]('room'));
  expect(result.current[0]).toBe('room');
  rerender({ allowed: ['list'] });
  expect(result.current[0]).toBeNull();
  rerender({ allowed: ['list', 'room'] });
  expect(result.current[0]).toBe('room');
});

it('still works for this visit when the browser refuses the write', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('refused'); });
  const { result } = renderHook(() => useBrowserChoice('refused-view', ['list', 'room']));
  act(() => result.current[1]('room'));
  expect(result.current[0]).toBe('room');
});
