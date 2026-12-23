// useSessionMaterials — a session switch must not keep rendering the
// PREVIOUS session's rows until the new session's first snapshot arrives
// (issue #23 follow-up, same class of bug as the reactions hook fix). No
// Firebase, no network; mocks lib/materialsSource.js directly.
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useMaterialsSettled, useSessionMaterials, useSessionMaterialsCount } from './useSessionMaterials.js';

vi.mock('@generated/scheduleData.js', () => ({ materialCounts: { published: 2 } }));
const capturedBySessionId = new Map();
const subscribeSessionMaterialsMock = vi.fn((sessionId, onNext, onError) => {
  capturedBySessionId.set(sessionId, { onNext, onError });
  return () => {};
});
vi.mock('../lib/materialsSource.js', () => ({
  subscribeSessionMaterials: (...args) => subscribeSessionMaterialsMock(...args),
}));

describe('useSessionMaterials', () => {
  it('starts loading and clears once the first snapshot arrives', () => {
    const { result } = renderHook(({ sessionId }) => useSessionMaterials(sessionId), {
      initialProps: { sessionId: 's1' },
    });
    expect(result.current.loading).toBe(true);
    act(() => capturedBySessionId.get('s1').onNext([{ id: 'm1' }]));
    expect(result.current.loading).toBe(false);
    expect(result.current.materials).toEqual([{ id: 'm1' }]);
  });

  it('clears the previous session\'s rows immediately on a sessionId change, before the new snapshot arrives', () => {
    const { result, rerender } = renderHook(({ sessionId }) => useSessionMaterials(sessionId), {
      initialProps: { sessionId: 's1' },
    });
    act(() => capturedBySessionId.get('s1').onNext([{ id: 'm1', sessionId: 's1' }]));
    expect(result.current.materials).toEqual([{ id: 'm1', sessionId: 's1' }]);

    rerender({ sessionId: 's2' });
    // Cleared synchronously by the effect, BEFORE s2's subscription callback
    // has fired at all — this is the stale-data window the fix closes.
    expect(result.current.materials).toEqual([]);
    expect(result.current.loading).toBe(true);

    act(() => capturedBySessionId.get('s2').onNext([{ id: 'm2', sessionId: 's2' }]));
    expect(result.current.materials).toEqual([{ id: 'm2', sessionId: 's2' }]);
  });

  it('fail-soft retention on a listener error only ever applies within the SAME session', () => {
    const { result, rerender } = renderHook(({ sessionId }) => useSessionMaterials(sessionId), {
      initialProps: { sessionId: 's1' },
    });
    act(() => capturedBySessionId.get('s1').onNext([{ id: 'm1', sessionId: 's1' }]));

    rerender({ sessionId: 's2' });
    expect(result.current.materials).toEqual([]);
    // s2's listener fails before ever succeeding — fail-soft keeps the
    // (already-cleared) empty list, never s1's stale rows.
    act(() => capturedBySessionId.get('s2').onError(new Error('permission denied')));
    expect(result.current.loading).toBe(false);
    expect(result.current.materials).toEqual([]);
  });
});

describe('useMaterialsSettled', () => {
  const start = (on = true) => renderHook(() => useMaterialsSettled(on));

  it.each(['onNext', 'onError'])('waits for the read and settles with %s', (answer) => {
    const { result } = start();
    expect(result.current).toBe(false);
    act(() => capturedBySessionId.get('page')[answer]([]));
    expect(result.current).toBe(true);
  });

  it('does not hold the rows longer than one second', () => {
    vi.useFakeTimers();
    try {
      const { result } = start();
      act(() => vi.advanceTimersByTime(999));
      expect(result.current).toBe(false);
      act(() => vi.advanceTimersByTime(1));
      expect(result.current).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits again when staff turn materials off and on', () => {
    const { result, rerender } = renderHook(({ on }) => useMaterialsSettled(on), { initialProps: { on: true } });
    act(() => capturedBySessionId.get('page').onNext([]));
    rerender({ on: false });
    expect(result.current).toBe(true);
    rerender({ on: true });
    expect(result.current).toBe(false);
  });

  it('reads nothing and waits for nothing where materials are off', () => {
    subscribeSessionMaterialsMock.mockClear();
    expect(start(false).result.current).toBe(true);
    expect(subscribeSessionMaterialsMock).not.toHaveBeenCalled();
  });
});

describe('useSessionMaterialsCount', () => {
  it('is null when there are no materials, and the row count once rows arrive', () => {
    const { result } = renderHook(({ session }) => useSessionMaterialsCount(session), {
      initialProps: { session: { id: 's1' } },
    });
    expect(result.current).toBeNull();
    act(() => capturedBySessionId.get('s1').onNext([{ id: 'm1' }, { id: 'm2' }]));
    expect(result.current).toBe(2);
  });

  it('draws the published count until the live one answers, and keeps it when the read fails (issue 2368)', () => {
    const { result } = renderHook(() => useSessionMaterialsCount({ id: 'published' }));
    expect(result.current).toBe(2);
    act(() => capturedBySessionId.get('published').onError(new Error('offline')));
    expect(result.current).toBe(2);
    act(() => capturedBySessionId.get('published').onNext([{ id: 'm1' }]));
    expect(result.current).toBe(1);
    act(() => capturedBySessionId.get('published').onNext([]));
    expect(result.current).toBeNull();
  });
});
