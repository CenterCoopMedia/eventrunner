import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onSnapshot } from 'firebase/firestore';
import PublishRunProgress from './components/PublishRunProgress.jsx';
import usePublishRun from './usePublishRun.js';

vi.unmock('./publishRunsSource.js');

function documentSnapshot(data, fromCache = false) {
  return { metadata: { fromCache }, exists: () => data !== null, data: () => data };
}

afterEach(() => vi.useRealTimers());

it('keeps confirmed counts on failure and starts a resume from the same row', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const detach = vi.fn();
  vi.mocked(onSnapshot).mockReturnValue(detach);
  const pending = Promise.withResolvers();
  const resumed = Promise.withResolvers();
  const call = vi.fn().mockReturnValueOnce(pending.promise).mockReturnValueOnce(resumed.promise);
  const { result } = renderHook(() => usePublishRun(call));
  let first;
  act(() => { first = result.current.publish({ all: true }).catch((error) => error); });
  const { requestId } = call.mock.calls[0][1];
  const [ref, , deliver] = vi.mocked(onSnapshot).mock.calls.at(-1);
  expect(ref.path).toEqual(['cmsPublishQueue', requestId]);
  const row = {
    plannedChunks: 2, request: { cmsContent: ['a', 'b'], cmsPages: ['home'] },
    progress: { cmsContent: { published: ['a'], skipped: [{ docId: 'b', reason: 'conflict' }] } },
  };
  act(() => deliver(documentSnapshot(row)));
  const progress = render(<PublishRunProgress run={result.current.run} />);
  expect(screen.queryByText('1 of 3 changes published. 1 skipped.')).toBeNull();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText('1 of 3 changes published. 1 skipped.')).toBeInTheDocument();

  const failure = Object.assign(new Error('Publish stopped.'), { queueId: requestId });
  await act(async () => {
    pending.reject(failure);
    expect(await first).toBe(failure);
  });
  progress.rerender(<PublishRunProgress run={result.current.run} />);
  expect(screen.getByText('1 of 3 changes published before the run stopped. 1 skipped.')).toBeInTheDocument();
  expect(detach).toHaveBeenCalledTimes(1);

  act(() => { void result.current.publish({ queueId: requestId }); });
  expect(call).toHaveBeenLastCalledWith('cmsPublish', { queueId: requestId });
  expect(result.current.run.counts).toEqual({ requested: 3, published: 1, skipped: 1, measured: true });
  expect(vi.mocked(onSnapshot).mock.calls.at(-1)[0].path).toEqual(['cmsPublishQueue', requestId]);
  act(() => deliver(documentSnapshot({ ...row, progress: {} })));
  expect(result.current.run.counts.published).toBe(1);
  await act(async () => { resumed.resolve({ queueId: requestId }); });
  expect(result.current.run).toBeNull();
});

it('keeps two tabs publishing as the same staff member on separate queue documents', async () => {
  const listeners = new Map();
  vi.mocked(onSnapshot).mockImplementation((ref, options, onNext) => {
    expect(options).toEqual({ includeMetadataChanges: true });
    const [collection, id] = ref.path;
    expect(collection).toBe('cmsPublishQueue');
    listeners.set(id, onNext);
    return () => listeners.delete(id);
  });
  const pending = new Map();
  const call = vi.fn((_name, { requestId }) => {
    const response = Promise.withResolvers();
    pending.set(requestId, response);
    return response.promise;
  });
  const first = renderHook(() => usePublishRun(call));
  const second = renderHook(() => usePublishRun(call));
  const body = { all: true };
  let secondResult;
  await act(async () => {
    void first.result.current.publish(body);
    secondResult = second.result.current.publish(body).catch((error) => error);
  });

  const [firstId, secondId] = call.mock.calls.map(([name, input]) => {
    expect(name).toBe('cmsPublish');
    expect(input).toEqual({ ...body, requestId: expect.any(String) });
    return input.requestId;
  });
  expect(firstId).not.toBe(secondId);
  expect([...listeners.keys()]).toEqual([firstId, secondId]);

  const row = {
    requestedBy: 'organizer@example.test',
    plannedChunks: 2,
    request: { cmsContent: ['title'], cmsPages: ['home'] },
    progress: { cmsContent: { published: ['title'], skipped: [] } },
  };
  act(() => listeners.get(firstId)(documentSnapshot(row, true)));
  expect(first.result.current.run.counts).toBeNull();
  act(() => listeners.get(firstId)(documentSnapshot(null)));
  expect(first.result.current.run.counts).toBeNull();
  act(() => listeners.get(firstId)(documentSnapshot(row)));
  expect(first.result.current.run.counts).toEqual({ requested: 2, published: 1, skipped: 0, measured: true });
  expect(second.result.current.run.counts).toBeNull();
  act(() => listeners.get(secondId)(documentSnapshot({ ...row, progress: {} })));
  expect(second.result.current.run.counts.published).toBe(0);

  await act(async () => { pending.get(firstId).resolve({ queueId: firstId }); });
  // Answered: no progress shows, and the row is read until it turns done,
  // which brings the count the run ends on (#1866).
  expect(first.result.current.run).toBeNull();
  expect(first.result.current.settled).toBeNull();
  expect([...listeners.keys()]).toEqual([firstId, secondId]);
  act(() => listeners.get(firstId)(documentSnapshot({ ...row, status: 'done' })));
  expect(first.result.current.settled).toEqual({ attempt: expect.any(Object), outcome: 'final', remaining: false });
  expect([...listeners.keys()]).toEqual([secondId]);
  const unrelatedFailure = Object.assign(new Error('Different publish failed.'), { queueId: firstId });
  await act(async () => {
    pending.get(secondId).reject(unrelatedFailure);
    expect(await secondResult).toBe(unrelatedFailure);
  });
  expect(second.result.current.run).toBeNull();
  expect(listeners.size).toBe(0);
});

describe('a run listener that has not reached the server when the call answers (issue 1866)', () => {
  function startRun(body = { all: true }) {
    const listeners = [];
    vi.mocked(onSnapshot).mockImplementation((ref, options, onNext) => {
      listeners.push(onNext);
      return () => {};
    });
    const answer = Promise.withResolvers();
    const call = vi.fn().mockReturnValue(answer.promise);
    const { result } = renderHook(() => usePublishRun(call));
    act(() => { void result.current.publish(body); });
    const id = body.queueId ?? call.mock.calls[0][1].requestId;
    return {
      result,
      deliver: (data, fromCache) => act(() => listeners.at(-1)(documentSnapshot(data, fromCache))),
      answer: () => act(async () => { answer.resolve({ queueId: id }); }),
    };
  }
  const running = { status: 'running', plannedChunks: 1, request: { cmsPages: ['home'] }, progress: {} };
  const done = { ...running, status: 'done', progress: { cmsPages: { published: ['home'], skipped: [] } } };

  it('ends as lost when the cache snapshot came before the answer', async () => {
    const run = startRun();
    run.deliver(null, true);
    expect(run.result.current.settled).toBeNull();
    await run.answer();
    expect(run.result.current.settled).toEqual({ attempt: expect.any(Object), outcome: 'lost', remaining: false });
    expect(run.result.current.holding).toBe(false);
  });

  it('ends as lost when the cache snapshot comes after the answer', async () => {
    const run = startRun();
    await run.answer();
    expect(run.result.current.settled).toBeNull();
    expect(run.result.current.holding).toBe(true);
    run.deliver(null, true);
    expect(run.result.current.settled?.outcome).toBe('lost');
  });

  it('keeps waiting for the done row when a server snapshot followed the cache one', async () => {
    const run = startRun();
    run.deliver(null, true);
    run.deliver(running, false);
    await run.answer();
    expect(run.result.current.settled).toBeNull();
    expect(run.result.current.holding).toBe(true);
    run.deliver(done, false);
    expect(run.result.current.settled?.outcome).toBe('final');
  });

  it('keeps waiting on a resumed run whose cached row came first, once the server confirms it', async () => {
    const run = startRun({ queueId: 'q-resume' });
    run.deliver({ ...running, status: 'failed' }, true);
    run.deliver(running, false);
    await run.answer();
    expect(run.result.current.settled).toBeNull();
    run.deliver(done, false);
    expect(run.result.current.settled?.outcome).toBe('final');
  });
});
