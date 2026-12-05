import { beforeEach, describe, expect, it, vi } from 'vitest';

// One hold document in memory, behind the transaction calls the source makes.
let stored;
vi.mock('firebase/firestore', () => ({
  doc: vi.fn((db, collection, id) => ({ path: `${collection}/${id}` })),
  deleteField: vi.fn(() => ({ deleted: true })),
  serverTimestamp: vi.fn(() => ({ server: true })),
  onSnapshot: vi.fn(),
  updateDoc: vi.fn(),
  runTransaction: vi.fn(async (db, body) => body({
    get: async () => ({ exists: () => stored !== null, data: () => stored }),
    set: (ref, data) => { stored = data; },
    update: (ref, data) => { stored = { ...stored, ...data }; },
    delete: () => { stored = null; },
  })),
}));
vi.mock('../firebase.js', () => ({
  db: {},
  auth: { currentUser: { uid: 'rowan', getIdTokenResult: async () => ({ claims: { name: 'Rowan Field' } }) } },
}));

const { askHold, claimHold, leaveHold, openInstance } = await vi.importActual('./editHoldSource.js');

beforeEach(() => {
  stored = null;
});

describe('edit hold claims in one tab', () => {
  it('keeps the reopened editor\'s hold when the closed editor\'s claim lands after it', async () => {
    const closeFirst = openInstance('first');
    closeFirst();
    const closeSecond = openInstance('second');
    expect(await claimHold('cmsUpdates/u1', 'second')).toBe(true);
    expect(await claimHold('cmsUpdates/u1', 'first')).toBe(false);
    expect(stored).toMatchObject({ uid: 'rowan', instance: 'second', name: 'Rowan Field' });
    await leaveHold('cmsUpdates/u1', 'first');
    expect(stored).toMatchObject({ instance: 'second' });
    closeSecond();
  });

  it('adopts a hold a closed editor in this tab left, and not one an open editor holds', async () => {
    const closeFirst = openInstance('first');
    await claimHold('cmsUpdates/u1', 'first');
    const closeSecond = openInstance('second');
    expect(await claimHold('cmsUpdates/u1', 'second')).toBe(false);
    expect(stored.instance).toBe('first');
    closeFirst();
    expect(await claimHold('cmsUpdates/u1', 'second')).toBe(true);
    expect(stored).toMatchObject({ instance: 'second', takenFromUid: 'rowan' });
    closeSecond();
  });

  it('adopts the same person\'s hold from another tab or an earlier page load, and not someone else\'s', async () => {
    const close = openInstance('here');
    stored = { uid: 'rowan', tab: 'earlier-load', instance: 'gone', since: 1 };
    expect(await claimHold('cmsUpdates/u1', 'here')).toBe(true);
    expect(stored).toMatchObject({ uid: 'rowan', instance: 'here', name: 'Rowan Field', takenFromUid: 'rowan' });
    stored = { uid: 'quinn', tab: 'other-tab', instance: 'theirs', since: 1 };
    expect(await claimHold('cmsUpdates/u1', 'here')).toBe(false);
    expect(stored.uid).toBe('quinn');
    close();
  });

  it('writes nothing from an editor that has closed, and leaving withdraws only its own ask', async () => {
    stored = { uid: 'quinn', tab: 'other-tab', instance: 'theirs', since: 1 };
    const closeReader = openInstance('reader');
    closeReader();
    expect(await askHold('cmsUpdates/u1', 'reader')).toBe(false);
    expect(await claimHold('cmsUpdates/u1', 'reader', { takeOver: true })).toBe(false);
    expect(stored).not.toHaveProperty('ask');

    const closeAsker = openInstance('asker');
    expect(await askHold('cmsUpdates/u1', 'asker')).toBe(true);
    await leaveHold('cmsUpdates/u1', 'reader');
    expect(stored.ask).toMatchObject({ uid: 'rowan', instance: 'asker' });
    closeAsker();
    await leaveHold('cmsUpdates/u1', 'asker');
    expect(stored).toEqual({ uid: 'quinn', tab: 'other-tab', instance: 'theirs', since: 1, answer: { deleted: true }, ask: { deleted: true } });
  });
});
