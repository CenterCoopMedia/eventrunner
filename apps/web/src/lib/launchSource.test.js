import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useLaunchState } from './launchSource.js';

const listener = vi.hoisted(() => ({}));
vi.mock('./configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext, onStatus, onSettled) => {
    Object.assign(listener, { onNext, onStatus, onSettled });
    return () => {};
  },
}));
vi.mock('@generated/eventConfig.js', () => ({ launch: { comingSoon: false } }));

describe('useLaunchState confirmed', () => {
  it('is true only while the value shown came from the server', () => {
    const { result } = renderHook(() => useLaunchState());
    expect(result.current).toMatchObject({ comingSoon: false, answered: false, confirmed: false });

    // A failed read settles and keeps the snapshot, but the server has not said anything.
    act(() => { listener.onStatus('gone'); listener.onSettled(); });
    expect(result.current).toMatchObject({ comingSoon: false, answered: true, confirmed: false });

    act(() => { listener.onNext({ comingSoon: false }); listener.onStatus('confirmed'); listener.onSettled(); });
    expect(result.current).toMatchObject({ comingSoon: false, confirmed: true });

    act(() => { listener.onNext({ comingSoon: true }); listener.onStatus('cached'); });
    expect(result.current).toMatchObject({ comingSoon: true, confirmed: false });
  });
});
