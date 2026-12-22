import { expect, it, vi } from 'vitest';
import { RETRY_DELAY_MS } from './retrySubscription.js';
import { subscribeSmallEvent, subscribeSmallEventDraft } from './organizerEvents.js';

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

it('previews the saved draft, and the live event when no draft waits, once both have answered', () => {
  const listeners = {};
  const sdk = { db: {}, doc: (_db, name) => name, onSnapshot: (name, next) => { listeners[name] = next; return () => { delete listeners[name]; }; } };
  attach.mockImplementation((run) => run(sdk));
  const give = (name, data) => listeners[name]({ exists: () => data !== null, data: () => data });
  const onNext = vi.fn();
  const stop = subscribeSmallEventDraft('clinic', onNext, vi.fn());
  give('cmsEvents', { title: 'Live' });
  expect(onNext).not.toHaveBeenCalled();
  give('cmsEvents_drafts', { title: 'Draft' });
  expect(onNext).toHaveBeenLastCalledWith({ title: 'Draft' });
  give('cmsEvents_drafts', null);
  expect(onNext).toHaveBeenLastCalledWith({ title: 'Live' });
  stop();
  expect(listeners).toEqual({});
});

it('ends both listeners of a preview when one fails, so the retry shows no old draft', () => {
  vi.useFakeTimers();
  try {
    const running = [];
    const sdk = { db: {}, doc: (_db, name) => name, onSnapshot: (name, next, error) => {
      const listener = { name, next, error };
      running.push(listener);
      return () => running.splice(running.indexOf(listener), 1);
    } };
    attach.mockImplementation((run) => run(sdk));
    const stop = subscribeSmallEventDraft('clinic', vi.fn(), vi.fn());
    expect(running).toHaveLength(2);
    running[0].error(new Error('offline'));
    expect(running).toHaveLength(0);
    vi.advanceTimersByTime(RETRY_DELAY_MS);
    expect(running.map(({ name }) => name)).toEqual(['cmsEvents_drafts', 'cmsEvents']);
    stop();
    expect(running).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});
