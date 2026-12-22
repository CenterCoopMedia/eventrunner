import { expect, it, vi } from 'vitest';
import { RETRY_DELAY_MS } from './retrySubscription.js';
import { subscribeSmallEvent } from './organizerEvents.js';

const attach = vi.hoisted(() => vi.fn());
vi.mock('./firebaseLoader.js', () => ({ subscribeToFirebase: (...args) => attach(...args) }));

it('tries again when the SDK does not load, and stops when the page closes', () => {
  vi.useFakeTimers();
  try {
    const onNext = vi.fn();
    const onError = vi.fn();
    const detach = vi.fn();
    const sdk = { db: {}, doc: vi.fn(), onSnapshot: (_ref, next) => { next({ exists: () => true, data: () => ({ title: 'Clinic' }) }); return detach; } };
    attach.mockImplementationOnce((_run, failed) => { failed(new Error('offline')); return () => {}; });
    attach.mockImplementation((run) => run(sdk));
    const stop = subscribeSmallEvent('clinic', onNext, onError);
    expect([onError.mock.calls.length, onNext.mock.calls.length]).toEqual([1, 0]);
    vi.advanceTimersByTime(RETRY_DELAY_MS);
    expect(onNext).toHaveBeenCalledWith({ title: 'Clinic' });
    stop();
    expect(detach).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
