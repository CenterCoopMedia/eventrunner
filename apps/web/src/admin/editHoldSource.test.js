import { runTransaction } from 'firebase/firestore';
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
const signIn = vi.hoisted(() => ({
  user: { uid: 'rowan', getIdToken: async () => 'token-1', getIdTokenResult: async () => ({ claims: { name: 'Rowan Field' } }) },
  listener: null,
}));
vi.mock('../firebase.js', () => ({
  db: {},
  auth: { currentUser: signIn.user },
}));
vi.mock('firebase/auth', () => ({
  onIdTokenChanged: vi.fn((auth, callback) => { signIn.listener = callback; return () => {}; }),
}));

const { askHold, claimAdopts, claimHold, leaveHold, openInstance, predatesClaim, sendHoldExit } = await vi.importActual('./editHoldSource.js');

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
    expect(claimAdopts(stored)).toBe(false);
    expect(predatesClaim(stored)).toBe(false);
    expect(await claimHold('cmsUpdates/u1', 'second')).toBe(false);
    expect(stored.instance).toBe('first');
    closeFirst();
    expect(claimAdopts(stored)).toBe(true);
    expect(predatesClaim(stored)).toBe(true);
    expect(predatesClaim({ ...stored, tab: 'another-tab' })).toBe(false);
    expect(await claimHold('cmsUpdates/u1', 'second')).toBe(true);
    expect(stored).toMatchObject({ instance: 'second', takenFromUid: 'rowan' });
    closeSecond();
  });

  it('adopts the same person\'s hold from another tab or an earlier page load, and not someone else\'s', async () => {
    const close = openInstance('here');
    stored = { uid: 'rowan', tab: 'earlier-load', instance: 'gone', since: 1 };
    expect(claimAdopts(stored)).toBe(true);
    expect(await claimHold('cmsUpdates/u1', 'here')).toBe(true);
    expect(stored).toMatchObject({ uid: 'rowan', instance: 'here', name: 'Rowan Field', takenFromUid: 'rowan' });
    stored = { uid: 'quinn', tab: 'other-tab', instance: 'theirs', since: 1 };
    expect(claimAdopts(stored)).toBe(false);
    expect(await claimHold('cmsUpdates/u1', 'here')).toBe(false);
    expect(stored.uid).toBe('quinn');
    close();
  });

  it('knows the hold a claim wrote over, and not another tab\'s hold it never found', async () => {
    const close = openInstance('knows');
    stored = { uid: 'rowan', tab: 'earlier-load', instance: 'before', since: 1 };
    const moment = (value) => ({ value, isEqual: (other) => other?.value === value });
    stored.since = moment(1);
    const before = stored;
    expect(predatesClaim(before)).toBe(false);
    await claimHold('cmsUpdates/u1', 'knows');
    expect(predatesClaim({ ...before, since: moment(1), away: true })).toBe(true);
    // That editor took the record again after this claim.
    expect(predatesClaim({ ...before, since: moment(2) })).toBe(false);
    expect(predatesClaim({ ...before, instance: 'opened-later' })).toBe(false);
    expect(predatesClaim({ ...before, uid: 'quinn' })).toBe(false);
    expect(predatesClaim(null)).toBe(false);
    close();
  });

  // The rules refuse a new hold that names an earlier holder, which is what
  // the write becomes when the found hold ends first.
  const refuse = (ends) => vi.mocked(runTransaction).mockImplementationOnce(async (db, body) => {
    const found = stored;
    await body({ get: async () => ({ exists: () => found !== null, data: () => found }), set: () => {} });
    if (ends) stored = null;
    throw Object.assign(new Error('refused'), { code: 'permission-denied' });
  });

  it('claims again when the hold it found ended before its write landed', async () => {
    const close = openInstance('again');
    stored = { uid: 'rowan', tab: 'earlier-load', instance: 'ending', since: 1 };
    refuse(true);
    expect(await claimHold('cmsUpdates/u1', 'again')).toBe(true);
    expect(stored).toMatchObject({ uid: 'rowan', instance: 'again' });
    expect(stored).not.toHaveProperty('takenFromUid');
    close();
  });

  it('reports a refusal when the hold it found is still there, or there was none', async () => {
    const close = openInstance('refused');
    stored = { uid: 'rowan', tab: 'earlier-load', instance: 'staying', since: 1 };
    refuse(false);
    refuse(false);
    await expect(claimHold('cmsUpdates/u1', 'refused')).rejects.toMatchObject({ code: 'permission-denied' });
    expect(stored.instance).toBe('staying');
    stored = null;
    refuse(false);
    await expect(claimHold('cmsUpdates/u1', 'refused')).rejects.toMatchObject({ code: 'permission-denied' });
    expect(stored).toBeNull();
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

describe('hold changes sent as the page goes', () => {
  it('sends one keepalive request with the last token the sign-in issued, and none signed out', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    try {
      signIn.listener(null);
      sendHoldExit('cmsUpdates/u1', 'editor-1', 'release');
      expect(fetch).not.toHaveBeenCalled();

      signIn.listener(signIn.user);
      await vi.waitFor(() => {
        sendHoldExit('cmsUpdates/u1', 'editor-1', 'away');
        expect(fetch).toHaveBeenCalled();
      });
      const [url, init] = fetch.mock.calls[0];
      expect(url).toMatch(/\/releaseEditHold$/);
      expect(init).toMatchObject({ method: 'POST', keepalive: true });
      expect(init.headers.Authorization).toBe('Bearer token-1');
      expect(JSON.parse(init.body)).toMatchObject({ key: 'cmsUpdates/u1', instance: 'editor-1', action: 'away' });
      expect(JSON.parse(init.body).tab).toEqual(expect.any(String));
    } finally {
      fetch.mockRestore();
    }
  });
});
