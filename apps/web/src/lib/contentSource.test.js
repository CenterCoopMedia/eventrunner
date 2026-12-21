import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// subscribeContentCollection's one seam to Firestore is
// onSnapshot(query(collection(db, ...), where(...))) for published reads and
// onSnapshot(collection(db, `${name}_drafts`)) for draft reads. The
// visible == true where-clause on published reads is load-bearing (rules
// only allow anonymous reads of provably-visible docs, per the comment in
// contentSource.js) — pin the exact collection name and query constraints
// passed to the SDK so deleting the clause, or swapping the two branches,
// fails a test instead of failing silently in production.
const onSnapshotMock = vi.fn();
const collectionMock = vi.fn((_db, name) => ({ __kind: 'collection', name }));
const whereMock = vi.fn((field, op, value) => ({ __kind: 'where', field, op, value }));
const queryMock = vi.fn((base, ...constraints) => ({ __kind: 'query', base, constraints }));

vi.mock('firebase/firestore', () => ({
  collection: (...args) => collectionMock(...args),
  onSnapshot: (...args) => onSnapshotMock(...args),
  query: (...args) => queryMock(...args),
  where: (...args) => whereMock(...args),
}));
vi.mock('../firebase.js', () => ({ db: {} }));

const { streamAnswers, subscribeContentCollection, subscribeSpeakersPublic } = await import('./contentSource.js');
const { hasStalePublicReads } = await import('./stalePublicReads.js');

describe('subscribeContentCollection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    onSnapshotMock.mockReset();
    collectionMock.mockClear();
    whereMock.mockClear();
    queryMock.mockClear();
    onSnapshotMock.mockImplementation(() => vi.fn());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('published: queries the bare collection name with a visible == true where clause', () => {
    subscribeContentCollection('cmsContent', 'published', vi.fn());

    expect(collectionMock).toHaveBeenCalledWith({}, 'cmsContent');
    expect(whereMock).toHaveBeenCalledWith('visible', '==', true);
    expect(queryMock).toHaveBeenCalledWith(
      { __kind: 'collection', name: 'cmsContent' },
      { __kind: 'where', field: 'visible', op: '==', value: true },
    );
    const [target] = onSnapshotMock.mock.calls[0];
    expect(target.__kind).toBe('query');
  });

  it('draft: queries the `<name>_drafts` collection with no where clause', () => {
    subscribeContentCollection('cmsContent', 'draft', vi.fn());

    expect(collectionMock).toHaveBeenCalledWith({}, 'cmsContent_drafts');
    expect(whereMock).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalled();
    const [target] = onSnapshotMock.mock.calls[0];
    expect(target).toEqual({ __kind: 'collection', name: 'cmsContent_drafts' });
  });

  it('maps snapshot docs to { id, ...data } and calls onNext', () => {
    let capturedSuccess;
    onSnapshotMock.mockImplementation((_target, _options, onSuccess) => {
      capturedSuccess = onSuccess;
      return vi.fn();
    });

    const onNext = vi.fn();
    subscribeContentCollection('cmsContent', 'published', onNext);
    capturedSuccess({
      docs: [
        { id: 'a', data: () => ({ title: 'A' }) },
        { id: 'b', data: () => ({ title: 'B' }) },
      ],
    });

    expect(onNext).toHaveBeenCalledWith([
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
    ]);
  });

  it('fails soft: a listener error does not throw and leaves onNext uncalled', () => {
    let capturedError;
    onSnapshotMock.mockImplementation((_target, _options, _onSuccess, onError) => {
      capturedError = onError;
      return vi.fn();
    });

    const onNext = vi.fn();
    const onSettled = vi.fn();
    subscribeContentCollection('cmsContent', 'published', onNext, undefined, onSettled);
    expect(() => capturedError(new Error('permission denied'))).not.toThrow();
    expect(onNext).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledOnce();
  });

  it('re-attaches a fresh listener after a delay when the listener errors, and data flows again', () => {
    let capturedSuccess;
    let capturedError;
    let attachCount = 0;
    onSnapshotMock.mockImplementation((_target, _options, onSuccess, onError) => {
      attachCount += 1;
      capturedSuccess = onSuccess;
      capturedError = onError;
      return vi.fn();
    });

    const onNext = vi.fn();
    subscribeContentCollection('cmsContent', 'published', onNext);
    expect(attachCount).toBe(1);

    // The SDK terminates the listener on error — last-known values (nothing
    // new from onNext) keep rendering until the retry re-attaches.
    capturedError(new Error('stream error'));
    expect(attachCount).toBe(1); // not yet retried
    expect(onNext).not.toHaveBeenCalled();

    vi.runOnlyPendingTimers();
    expect(attachCount).toBe(2); // re-attached after the retry delay

    capturedSuccess({ docs: [{ id: 'a', data: () => ({ title: 'A' }) }] });
    expect(onNext).toHaveBeenCalledWith([{ id: 'a', title: 'A' }]);
  });

  it('cancels a pending retry and detaches the live listener on unsubscribe', () => {
    let attachCount = 0;
    const detach = vi.fn();
    let capturedError;
    onSnapshotMock.mockImplementation((_target, _options, _onSuccess, onError) => {
      attachCount += 1;
      capturedError = onError;
      return detach;
    });

    const unsubscribe = subscribeContentCollection('cmsContent', 'published', vi.fn());
    capturedError(new Error('stream error'));
    unsubscribe();

    vi.runOnlyPendingTimers();
    expect(attachCount).toBe(1); // retry was cancelled, no re-attach
    expect(detach).toHaveBeenCalledTimes(1);
  });

  it('returns the unsubscribe function that detaches the live listener', () => {
    const detach = vi.fn();
    onSnapshotMock.mockImplementation(() => detach);

    const unsubscribe = subscribeContentCollection('cmsContent', 'published', vi.fn());
    unsubscribe();
    expect(detach).toHaveBeenCalledTimes(1);
  });
});

describe('subscribeSpeakersPublic', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    onSnapshotMock.mockReset();
    collectionMock.mockClear();
    whereMock.mockClear();
    queryMock.mockClear();
    onSnapshotMock.mockImplementation(() => vi.fn());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the whole speakers_public collection with no visibility clause', () => {
    // speakers_public is not under the publish model (ADR 0001, decision 8): there is
    // no `visible` field to filter on and no `_drafts` sibling. A speaker
    // who is not `approved` has no document here at all, so the collection
    // IS the published set.
    subscribeSpeakersPublic(vi.fn());

    expect(collectionMock).toHaveBeenCalledWith({}, 'speakers_public');
    expect(whereMock).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalled();
    expect(onSnapshotMock.mock.calls[0][0]).toEqual({
      __kind: 'collection',
      name: 'speakers_public',
    });
  });

  it('maps snapshot docs to { id, ...data }', () => {
    let onSuccess;
    onSnapshotMock.mockImplementation((_target, _options, success) => {
      onSuccess = success;
      return vi.fn();
    });
    const onNext = vi.fn();
    subscribeSpeakersPublic(onNext);

    onSuccess({ docs: [{ id: 'rae-okonkwo', data: () => ({ displayName: 'Rae Okonkwo' }) }] });
    expect(onNext).toHaveBeenCalledWith([{ id: 'rae-okonkwo', displayName: 'Rae Okonkwo' }]);
  });

  it('fails soft and retries on a listener error', () => {
    let attachCount = 0;
    let capturedError;
    onSnapshotMock.mockImplementation((_target, _options, _success, onError) => {
      attachCount += 1;
      capturedError = onError;
      return vi.fn();
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const onNext = vi.fn();
    subscribeSpeakersPublic(onNext);
    capturedError(new Error('permission denied'));

    // The caller keeps its last-known values — the error never blanks them.
    expect(onNext).not.toHaveBeenCalled();
    vi.runOnlyPendingTimers();
    expect(attachCount).toBeGreaterThan(1);
  });
});

// An offline client with an empty cache answers with an empty set from the
// cache (#1878). Built or last-known content stays until the server confirms.
describe('an empty answer from the cache', () => {
  beforeEach(() => {
    onSnapshotMock.mockReset();
  });

  const doc = (id) => ({ id, data: () => ({ title: id }) });
  const readers = [
    ...['cmsContent', 'cmsPages', 'cmsUpdates', 'cmsOrganizations', 'cmsTimeline', 'cmsSchedule']
      .map((name) => [name, (onNext) => subscribeContentCollection(name, 'published', onNext)]),
    ['speakers_public', (onNext) => subscribeSpeakersPublic(onNext)],
  ];

  it.each(readers)('%s replaces content only with a result the server confirms', (_name, subscribe) => {
    let options;
    let answer;
    onSnapshotMock.mockImplementation((_target, listenOptions, success) => {
      options = listenOptions;
      answer = success;
      return vi.fn();
    });
    const onNext = vi.fn();
    subscribe(onNext);

    // Metadata changes are what carry an empty server answer after an empty cache answer.
    expect(options).toEqual({ includeMetadataChanges: true });
    answer({ docs: [], metadata: { fromCache: true } });
    expect(onNext).not.toHaveBeenCalled();

    answer({ docs: [doc('a')], metadata: { fromCache: false } });
    expect(onNext).toHaveBeenLastCalledWith([{ id: 'a', title: 'a' }]);

    // Offline again: the last-known set stays.
    answer({ docs: [], metadata: { fromCache: true } });
    expect(onNext).toHaveBeenCalledTimes(1);

    // The server confirms everything was unpublished.
    answer({ docs: [], metadata: { fromCache: false } });
    expect(onNext).toHaveBeenLastCalledWith([]);
  });

  it.each(readers)('%s still reports a dropped cache answer to a saved page', (name, subscribe) => {
    const marker = document.createElement('meta');
    marker.name = 'eventrunner-saved-build';
    marker.content = 'revision|2026-12-12T15:00:00Z|2026-12-12T14:00:00Z';
    document.head.append(marker);
    try {
      let answer;
      onSnapshotMock.mockImplementation((_target, _options, success) => {
        answer = success;
        return vi.fn();
      });
      const onNext = vi.fn();
      subscribe(onNext);

      answer({ docs: [], metadata: { fromCache: false } });
      expect(hasStalePublicReads([name])).toBe(false);
      // A reattached listener answers from an empty cache: the content stays, the confirmation does not.
      answer({ docs: [], metadata: { fromCache: true } });
      expect(onNext).toHaveBeenCalledTimes(1);
      expect(hasStalePublicReads([name])).toBe(true);
    } finally {
      marker.remove();
    }
  });
});

describe('streamAnswers', () => {
  it('expects no live answer for a saved copy opened offline', () => {
    const marker = document.createElement('meta');
    marker.name = 'eventrunner-saved-build';
    marker.content = 'revision|2026-12-12T15:00:00Z|2026-12-12T14:00:00Z';
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      // Offline without a saved copy, Firestore still answers when it reconnects.
      expect(streamAnswers('cmsUpdates')).toBe(true);
      document.head.append(marker);
      expect(streamAnswers('cmsUpdates')).toBe(false);
      onLine.mockReturnValue(true);
      expect(streamAnswers('cmsUpdates')).toBe(true);
    } finally {
      marker.remove();
      onLine.mockRestore();
    }
  });
});
