import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// subscribeConfigDoc's one seam to Firestore is onSnapshot(doc(db, ...)) —
// mock the SDK so tests drive success/error callbacks directly instead of
// hitting a real listener (matches the seam contract documented in
// configSource.js).
const onSnapshotMock = vi.fn();
vi.mock('firebase/firestore', () => ({
  doc: (...args) => ({ path: args.slice(1).join('/') }),
  onSnapshot: (...args) => onSnapshotMock(...args),
}));
vi.mock('../firebase.js', () => ({ db: {} }));

const { subscribeConfigDoc } = await import('./configSource.js');
const { readsUnconfirmed, resetServerReadsForTest } = await import('./serverReads.js');

describe('subscribeConfigDoc', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    onSnapshotMock.mockReset();
    resetServerReadsForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls onNext with the doc data when a snapshot exists', () => {
    let capturedSuccess;
    const detach = vi.fn();
    onSnapshotMock.mockImplementation((_ref, _options, onSuccess) => {
      capturedSuccess = onSuccess;
      return detach;
    });

    const onNext = vi.fn();
    subscribeConfigDoc('theme', onNext);
    capturedSuccess({ exists: () => true, data: () => ({ radius: 'round' }) });

    expect(onNext).toHaveBeenCalledWith({ radius: 'round' });
  });

  it('ignores a snapshot for a missing doc', () => {
    let capturedSuccess;
    onSnapshotMock.mockImplementation((_ref, _options, onSuccess) => {
      capturedSuccess = onSuccess;
      return vi.fn();
    });

    const onNext = vi.fn();
    subscribeConfigDoc('theme', onNext);
    capturedSuccess({ exists: () => false });

    expect(onNext).not.toHaveBeenCalled();
  });

  it('reports each delivery to the shared server-read state', () => {
    let capturedSuccess;
    let capturedOptions;
    onSnapshotMock.mockImplementation((_ref, options, onSuccess) => {
      capturedOptions = options;
      capturedSuccess = onSuccess;
      return vi.fn();
    });
    // Without onStatus too: the coming-soon reader (launchSource.js) passes none.
    const unsubscribe = subscribeConfigDoc('launch', vi.fn());
    expect(capturedOptions).toEqual({ includeMetadataChanges: true });
    // Before the server's first answer, a cached delivery is still loading.
    capturedSuccess({ exists: () => false, metadata: { fromCache: true } });
    expect(readsUnconfirmed()).toBe(false);
    capturedSuccess({ exists: () => true, data: () => ({ comingSoon: true }), metadata: { fromCache: false } });
    expect(readsUnconfirmed()).toBe(false);
    capturedSuccess({ exists: () => true, data: () => ({ comingSoon: true }), metadata: { fromCache: true } });
    expect(readsUnconfirmed()).toBe(true);
    unsubscribe();
    expect(readsUnconfirmed()).toBe(false);
  });

  it('reports confirmed, cached and gone to onStatus, listening for metadata changes', () => {
    let capturedOptions;
    let capturedSuccess;
    let capturedError;
    onSnapshotMock.mockImplementation((_ref, options, onSuccess, onError) => {
      capturedOptions = options;
      capturedSuccess = onSuccess;
      capturedError = onError;
      return vi.fn();
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const onNext = vi.fn();
    const onStatus = vi.fn();
    const onSettled = vi.fn();
    subscribeConfigDoc('features', onNext, onStatus, onSettled);
    expect(capturedOptions).toEqual({ includeMetadataChanges: true });
    capturedSuccess({ exists: () => true, data: () => ({ socialFeed: true }), metadata: { fromCache: true } });
    expect(onStatus).toHaveBeenLastCalledWith('cached');
    expect(onSettled).not.toHaveBeenCalled();
    capturedSuccess({ exists: () => true, data: () => ({ socialFeed: true }), metadata: { fromCache: false } });
    expect(onStatus).toHaveBeenLastCalledWith('confirmed');
    expect(onNext).toHaveBeenCalledTimes(2);
    capturedSuccess({ exists: () => false, metadata: { fromCache: false } });
    expect(onStatus).toHaveBeenLastCalledWith('gone');
    capturedError(new Error('offline'));
    expect(onStatus).toHaveBeenLastCalledWith('gone');
    expect(onStatus).toHaveBeenCalledTimes(4);
    expect(onSettled).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it('re-attaches a fresh listener after a delay when the listener errors', () => {
    let capturedError;
    let attachCount = 0;
    onSnapshotMock.mockImplementation((_ref, _options, _onSuccess, onError) => {
      attachCount += 1;
      capturedError = onError;
      return vi.fn();
    });

    subscribeConfigDoc('theme', vi.fn());
    expect(attachCount).toBe(1);

    capturedError(new Error('stream error'));
    expect(attachCount).toBe(1); // not yet retried

    vi.runOnlyPendingTimers();
    expect(attachCount).toBe(2); // re-attached after the retry delay
  });

  it('cancels a pending retry and detaches the live listener on unsubscribe', () => {
    let attachCount = 0;
    const detach = vi.fn();
    let capturedError;
    onSnapshotMock.mockImplementation((_ref, _options, _onSuccess, onError) => {
      attachCount += 1;
      capturedError = onError;
      return detach;
    });

    const unsubscribe = subscribeConfigDoc('theme', vi.fn());
    capturedError(new Error('stream error'));
    unsubscribe();

    vi.runOnlyPendingTimers();
    expect(attachCount).toBe(1); // retry was cancelled, no re-attach
    expect(detach).toHaveBeenCalledTimes(1);
  });
});
