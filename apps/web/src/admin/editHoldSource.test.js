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

const { claimHold, openInstance, releaseHold } = await vi.importActual('./editHoldSource.js');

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
    await releaseHold('cmsUpdates/u1', 'first');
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
});
