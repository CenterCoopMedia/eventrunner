import { beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
const getDocs = vi.fn();
const onSnapshot = vi.fn();
vi.mock('../firebase.js', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: (_db, name) => ({ name }),
  doc: vi.fn(), onSnapshot: (...args) => onSnapshot(...args),
  where: (...args) => ({ kind: 'where', args }),
  orderBy: (...args) => ({ kind: 'orderBy', args }),
  startAfter: (cursor) => ({ kind: 'cursor', cursor }),
  limit: (count) => ({ kind: 'limit', count }),
  query: (source, ...constraints) => ({ source, constraints }),
  getDocs: (...args) => getDocs(...args),
}));
import { readAdminVersions, subscribeAdminCollection, subscribeAdminDoc } from './adminSource.js';
import { readsUnconfirmed, resetServerReadsForTest } from '../lib/serverReads.js';
import { useAdminContent } from './useAdminContent.js';

beforeEach(() => {
  getDocs.mockReset();
  onSnapshot.mockReset();
  resetServerReadsForTest();
});

it('keeps cache delivery for other readers while content waits for both server revisions', () => {
  const listeners = new Map();
  onSnapshot.mockImplementation((source, options, next) => {
    expect(options).toEqual({ includeMetadataChanges: true });
    listeners.set(source.name, next);
    return vi.fn();
  });
  const pages = vi.fn();
  const stopPages = subscribeAdminCollection('cmsPages', pages);
  const { result, unmount } = renderHook(() => useAdminContent());
  const deliver = (collection, rows, fromCache) => listeners.get(collection)({
    docs: rows.map(({ id, ...data }) => ({ id, data: () => data })),
    metadata: { fromCache },
  });
  const live = { id: 'hero__title', section: 'hero', field: 'title', value: 'Published' };
  const draft = { ...live, value: 'Unpublished', status: 'dirty' };
  act(() => {
    deliver('cmsPages', [{ id: 'home' }], true);
    deliver('cmsContent', [live], true);
    deliver('cmsContent_drafts', [], true);
  });
  expect(pages).toHaveBeenCalledWith([{ id: 'home' }], { fromCache: true });
  expect(result.current.ready).toBe(false);
  act(() => deliver('cmsContent', [live], false));
  expect(result.current.ready).toBe(false);
  act(() => deliver('cmsContent_drafts', [draft], false));
  expect(result.current.ready).toBe(true);
  expect(result.current.rows[0].current).toEqual(draft);
  act(() => deliver('cmsContent_drafts', [], true));
  expect(result.current.rows[0].current).toEqual(draft);
  unmount();
  stopPages();
});

it('bounds a collection history read and carries the record cursor into the next query', async () => {
  const cursor = 'cmsPages/previous';
  getDocs.mockResolvedValue({ docs: [{ data: () => ({ docPath: 'cmsPages/one', revision: 1 }) }] });
  const page = await readAdminVersions('cmsPages', cursor);
  const request = getDocs.mock.calls[0][0];
  expect(request.source.name).toBe('cmsVersionHistory');
  const bound = request.constraints.find((item) => item.kind === 'limit');
  // The existing history endpoint permits at most 100 versions plus one
  // lookahead. A collection listing must never become an unbounded read.
  expect(bound.count).toBeGreaterThan(0);
  expect(bound.count).toBeLessThanOrEqual(101);
  expect(request.constraints).toContainEqual({ kind: 'cursor', cursor });
  expect(page).toEqual({ entries: [{ docPath: 'cmsPages/one', revision: 1 }], nextCursor: null });
});

it('reports a collection that falls back to the cache after the server answered, and forgets it on unsubscribe', () => {
  let next;
  onSnapshot.mockImplementation((_source, _options, onNext) => { next = onNext; return vi.fn(); });
  const stop = subscribeAdminCollection('cmsPages', vi.fn());
  const rows = [{ id: 'home', data: () => ({}) }];
  // Before the server's first answer, a cached delivery is still loading.
  next({ docs: rows, metadata: { fromCache: true } });
  expect(readsUnconfirmed()).toBe(false);
  next({ docs: rows, metadata: { fromCache: false } });
  expect(readsUnconfirmed()).toBe(false);
  next({ docs: rows, metadata: { fromCache: true } });
  expect(readsUnconfirmed()).toBe(true);
  stop();
  expect(readsUnconfirmed()).toBe(false);
});

it('watches a document listener for server confirmation without changing what the caller gets', () => {
  vi.useFakeTimers();
  try {
    const attached = [];
    onSnapshot.mockImplementation((ref, ...rest) => {
      const detach = vi.fn();
      attached.push({ ref, rest, detach });
      return detach;
    });
    const onNext = vi.fn();
    const stop = subscribeAdminDoc('speaker_logistics/rae', onNext, vi.fn());
    const [watch, main] = attached;
    // The caller's own listener asks for no metadata changes; the watcher does.
    expect(watch.rest[0]).toEqual({ includeMetadataChanges: true });
    expect(typeof main.rest[0]).toBe('function');
    const snapshot = (fromCache) => ({ exists: () => true, data: () => ({ arrival: 'noon' }), metadata: { fromCache } });
    main.rest[0](snapshot(false));
    watch.rest[1](snapshot(false));
    expect(readsUnconfirmed()).toBe(false);
    // The connection drops: only the watcher hears that the answer is now cached.
    watch.rest[1](snapshot(true));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(readsUnconfirmed()).toBe(true);
    // The server confirms the cached answer without changing it.
    watch.rest[1](snapshot(false));
    expect(readsUnconfirmed()).toBe(false);
    expect(onNext).toHaveBeenCalledTimes(1);
    // A failure detaches the watcher, keeps the read unconfirmed, and the
    // retry attaches both listeners again.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    main.rest[1](new Error('unavailable'));
    expect(watch.detach).toHaveBeenCalled();
    expect(readsUnconfirmed()).toBe(true);
    vi.runOnlyPendingTimers();
    expect(attached).toHaveLength(4);
    attached[2].rest[1](snapshot(false));
    expect(readsUnconfirmed()).toBe(false);
    stop();
    expect(attached[2].detach).toHaveBeenCalled();
    expect(attached[3].detach).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
