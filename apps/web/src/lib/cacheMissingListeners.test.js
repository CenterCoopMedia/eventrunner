import { beforeEach, describe, expect, it, vi } from 'vitest';

const listeners = [];
vi.mock('../firebase.js', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  doc: (db, ...path) => path.join('/'),
  collection: (db, path) => path,
  onSnapshot: (ref, options, next) => {
    listeners.push({ ref, options, next });
    return () => {};
  },
}));

const { subscribeAnnouncements } = await import('./announcementsSource.js');
const { subscribeSessionReactions, subscribeMySessionReaction } = await import('./reactionsSource.js');
const { subscribeMyBookmarks } = await import('./bookmarksSource.js');
const { subscribeSessionNote } = await import('./sessionNotesSource.js');

const missing = (fromCache) => ({ exists: () => false, docs: [], metadata: { fromCache } });

beforeEach(() => { listeners.length = 0; });

// Each listener: subscribe, then the answer a server gives when nothing is stored.
const CASES = [
  ['announcements', 'announcements_public/current', (onNext) => subscribeAnnouncements(onNext), []],
  ['reaction counts', 'sessionReactions/s1', (onNext) => subscribeSessionReactions('s1', onNext),
    { '👍': 0, '❤️': 0, '🎉': 0, '💡': 0, '👏': 0 }],
  ['own reaction', 'sessionReactions/s1/users/u1', (onNext) => subscribeMySessionReaction('s1', 'u1', onNext), null],
  ['bookmarks', 'users/u1/bookmarks', (onNext) => subscribeMyBookmarks('u1', (ids) => onNext(ids)), new Set()],
  ['session note', 'users/u1/sessionNotes/s1', (onNext) => subscribeSessionNote('u1', 's1', onNext), ''],
];

describe('listeners wait for the server on a cache-only "missing", issue 2058', () => {
  it.each(CASES)('%s', async (_name, ref, subscribe, none) => {
    const onNext = vi.fn();
    subscribe(onNext);
    await vi.waitFor(() => expect(listeners).toHaveLength(1));
    const [listener] = listeners;
    expect(listener.ref).toBe(ref);
    // Metadata changes, so a server answer that only confirms the cache still arrives.
    expect(listener.options).toEqual({ includeMetadataChanges: true });

    listener.next(missing(true));
    expect(onNext).not.toHaveBeenCalled();

    listener.next(missing(false));
    expect(onNext).toHaveBeenCalledWith(none);
  });

  // A note written offline exists in the cache, so it passes at once.
  it('passes a note that exists only in the cache', async () => {
    const onNext = vi.fn();
    subscribeSessionNote('u1', 's1', onNext);
    await vi.waitFor(() => expect(listeners).toHaveLength(1));
    listeners[0].next({ exists: () => true, data: () => ({ text: 'written offline' }), metadata: { fromCache: true, hasPendingWrites: true } });
    expect(onNext).toHaveBeenCalledWith('written offline');
  });
});
