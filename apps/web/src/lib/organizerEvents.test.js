import { expect, it, vi } from 'vitest';
import { RETRY_DELAY_MS } from './retrySubscription.js';
import { REQUEST_LIMIT_MS } from './timeLimit.js';
import { fetchEventList, subscribeSmallEvent, subscribeSmallEventDraft } from './organizerEvents.js';

const attach = vi.hoisted(() => vi.fn());
vi.mock('./firebaseLoader.js', () => ({ subscribeToFirebase: (...args) => attach(...args) }));

it('tries again when the SDK does not load, and stops when the page closes', () => {
  vi.useFakeTimers();
  try {
    const onNext = vi.fn();
    const onError = vi.fn();
    const detach = vi.fn();
    const sdk = { db: {}, doc: vi.fn(), onSnapshot: (_ref, _options, next) => { next({ exists: () => true, data: () => ({ title: 'Clinic' }) }); return detach; } };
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

it('previews a saved draft whose live event only the server can rule out', () => {
  const listeners = {};
  const sdk = { db: {}, doc: (_db, name) => name, onSnapshot: (name, _options, next) => { listeners[name] = next; return () => {}; } };
  attach.mockImplementation((run) => run(sdk));
  const onNext = vi.fn();
  subscribeSmallEventDraft('clinic', onNext, vi.fn());
  listeners.cmsEvents_drafts({ exists: () => true, data: () => ({ title: 'Draft' }), metadata: { fromCache: true } });
  listeners.cmsEvents({ exists: () => false, metadata: { fromCache: true } });
  expect(onNext).toHaveBeenCalledWith({ title: 'Draft' });
});

it('previews the saved draft, and the live event when no draft waits, once both have answered', () => {
  const listeners = {};
  const sdk = { db: {}, doc: (_db, name) => name, onSnapshot: (name, _options, next) => { listeners[name] = next; return () => { delete listeners[name]; }; } };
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
    const sdk = { db: {}, doc: (_db, name) => name, onSnapshot: (name, _options, next, error) => {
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

it('says an event does not exist only when the server says so', () => {
  let next;
  const sdk = { db: {}, doc: vi.fn(), onSnapshot: (_ref, _options, onNext) => { next = onNext; return () => {}; } };
  attach.mockImplementation((run) => run(sdk));
  const onNext = vi.fn();
  const onError = vi.fn();
  subscribeSmallEvent('clinic', onNext, onError);
  next({ exists: () => false, metadata: { fromCache: true } });
  expect([onNext.mock.calls.length, onError.mock.calls.length]).toEqual([0, 1]);
  next({ exists: () => true, data: () => ({ title: 'Clinic' }), metadata: { fromCache: false } });
  expect(onNext).toHaveBeenLastCalledWith({ title: 'Clinic' });
  next({ exists: () => false, metadata: { fromCache: false } });
  expect(onNext).toHaveBeenLastCalledWith(null);
});

it('ends an event list request that gets no answer', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  })));
  try {
    const settled = vi.fn();
    fetchEventList().catch(settled);
    await vi.advanceTimersByTimeAsync(REQUEST_LIMIT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
