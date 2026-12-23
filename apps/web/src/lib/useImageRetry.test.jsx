// One retry for a public image before its fallback (#1617).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { IMAGE_RETRY_DELAY_MS, useImageRetry } from './useImageRetry.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const LOGO = 'https://storage.example/logo.png?token=abc';

describe('useImageRetry', () => {
  it('remounts once after the delay on the first error', () => {
    const { result } = renderHook(() => useImageRetry(LOGO));
    expect(result.current).toMatchObject({ attempt: 0, failed: false });
    act(() => result.current.onError());
    expect(vi.getTimerCount()).toBe(1);
    // A repeat error during the wait schedules nothing more.
    act(() => result.current.onError());
    expect(vi.getTimerCount()).toBe(1);
    act(() => vi.advanceTimersByTime(IMAGE_RETRY_DELAY_MS - 1));
    expect(result.current).toMatchObject({ attempt: 0, failed: false });
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toMatchObject({ attempt: 1, failed: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fails on the second error without another retry', () => {
    const { result } = renderHook(() => useImageRetry(LOGO));
    act(() => result.current.onError());
    act(() => vi.advanceTimersByTime(IMAGE_RETRY_DELAY_MS));
    act(() => result.current.onError());
    expect(result.current).toMatchObject({ attempt: 1, failed: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives a new address its own try and drops the old pending retry', () => {
    const { result, rerender } = renderHook(({ src }) => useImageRetry(src), { initialProps: { src: LOGO } });
    act(() => result.current.onError());
    act(() => vi.advanceTimersByTime(IMAGE_RETRY_DELAY_MS));
    act(() => result.current.onError());
    expect(result.current.failed).toBe(true);

    rerender({ src: 'https://storage.example/new-logo.png' });
    expect(result.current).toMatchObject({ attempt: 0, failed: false });
    act(() => result.current.onError());
    rerender({ src: 'https://storage.example/third-logo.png' });
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(IMAGE_RETRY_DELAY_MS));
    expect(result.current).toMatchObject({ attempt: 0, failed: false });

    // Back to the first address, which had failed: it starts fresh.
    rerender({ src: LOGO });
    expect(result.current).toMatchObject({ attempt: 0, failed: false });
  });

  it('clears the pending retry on unmount', () => {
    const { result, unmount } = renderHook(() => useImageRetry(LOGO));
    act(() => result.current.onError());
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('holds the image with no connection and tries again when it is back', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { result } = renderHook(() => useImageRetry(LOGO, { holdOffline: true }));
    act(() => result.current.onError());
    expect(vi.getTimerCount()).toBe(0);
    expect(result.current).toMatchObject({ attempt: 0, failed: false, held: true });

    online.mockReturnValue(true);
    act(() => globalThis.dispatchEvent(new Event('online')));
    expect(result.current).toMatchObject({ attempt: 1, failed: false, held: false });
    act(() => result.current.onError());
    expect(result.current).toMatchObject({ failed: true, held: false });
    online.mockRestore();
  });
});
