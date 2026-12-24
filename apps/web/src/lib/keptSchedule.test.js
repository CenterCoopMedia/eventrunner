import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accountHash, chooseKeptSchedule, forgetKeptList, getKeptSchedule, keepSchedule,
  KEPT_LIST_KEY, KEPT_SCHEDULE_KEY, KEPT_STOP_KEY, settleKeptSchedule, stopKeptSchedule, subscribeKeptSchedule,
} from './keptSchedule.js';
import { rememberSignedIn } from './signedInHint.js';

const stored = () => [KEPT_SCHEDULE_KEY, KEPT_LIST_KEY].map((key) => JSON.parse(localStorage.getItem(key)));
const ana = accountHash('ana');

beforeEach(() => {
  localStorage.clear();
  rememberSignedIn(true);
});

function keptByAna() {
  chooseKeptSchedule(ana, true);
  keepSchedule('ana', new Set(['s1', 's2']), 1000);
}

describe('the schedule that this device keeps', () => {
  it('stores nothing before a yes', () => {
    keepSchedule('ana', new Set(['s1']), 1000);
    expect(stored()).toEqual([null, null]);
  });

  it('stores the answer, the session ids, the time and a hash of the account, and nothing else', () => {
    keptByAna();
    expect(stored()).toEqual([{ account: ana, keep: true }, { account: ana, ids: ['s1', 's2'], at: 1000 }]);
    expect(JSON.stringify(stored())).not.toContain('"ana"');
  });

  it('removes the list with a no, and stores no later one', () => {
    keptByAna();
    chooseKeptSchedule(ana, false);
    keepSchedule('ana', new Set(['s1']), 2000);
    expect(stored()).toEqual([{ account: ana, keep: false }, null]);
  });

  it('removes the list at a sign-out, and a late answer of another tab does not bring it back', () => {
    keptByAna();
    rememberSignedIn(false);
    settleKeptSchedule(null);
    keepSchedule('ana', new Set(['s1']), 2000);
    expect(stored()).toEqual([{ account: ana, keep: true }, null]);
  });

  it('removes everything when another account signs in, and stores nothing for it', () => {
    keptByAna();
    keepSchedule('ben', new Set(['s9']), 2000);
    expect(stored()[1].ids).toEqual(['s1', 's2']);
    settleKeptSchedule('ben');
    expect(stored()).toEqual([null, null]);
  });

  it('stays for the same account', () => {
    keptByAna();
    settleKeptSchedule('ana');
    expect(getKeptSchedule().list).toEqual({ ids: ['s1', 's2'], at: 1000 });
  });

  it('keeps a later answer that another tab stored', () => {
    keptByAna();
    keepSchedule('ana', new Set(['s1']), 500);
    expect(getKeptSchedule().list).toEqual({ ids: ['s1', 's2'], at: 1000 });
  });

  it('removes the list and leaves the answer', () => {
    keptByAna();
    forgetKeptList();
    expect(stored()).toEqual([{ account: ana, keep: true }, null]);
  });

  it.each([
    ['a no', () => localStorage.setItem(KEPT_SCHEDULE_KEY, JSON.stringify({ account: ana, keep: false }))],
    ['a sign-out', () => rememberSignedIn(false)],
  ])('stores no list when %s of another tab lands in the middle of the write', (_name, land) => {
    keptByAna();
    const { setItem } = Storage.prototype;
    const race = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(function put(...args) {
      race.mockRestore();
      land();
      setItem.apply(this, args);
    });
    keepSchedule('ana', new Set(['s3']), 2000);
    expect(stored()[1]).toBeNull();
    expect(getKeptSchedule()?.list ?? null).toBeNull();
  });

  it('leaves no old list when the storage refuses a write', () => {
    keptByAna();
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    keepSchedule('ana', new Set(['s3']), 2000);
    refuse.mockRestore();
    expect(stored()).toEqual([{ account: ana, keep: true }, null]);
    expect(getKeptSchedule().full).toBe(true);
    keepSchedule('ana', new Set(['s3']), 3000);
    expect(getKeptSchedule()).toMatchObject({ full: false, list: { ids: ['s3'] } });
  });

  it.each(['nonsense', '{"account":"a"}', '{"account":1,"keep":true}', 'null'])('reads %s as nothing', (value) => {
    localStorage.setItem(KEPT_SCHEDULE_KEY, value);
    expect(getKeptSchedule()).toBeNull();
  });

  it('tells this tab and the other tabs about a change', () => {
    const heard = vi.fn();
    const stop = subscribeKeptSchedule(heard);
    keptByAna();
    expect(heard).toHaveBeenCalledTimes(2);
    globalThis.dispatchEvent(new StorageEvent('storage', { key: KEPT_SCHEDULE_KEY }));
    globalThis.dispatchEvent(new StorageEvent('storage', { key: 'another' }));
    expect(heard).toHaveBeenCalledTimes(3);
    stop();
  });

  it('puts its newer list back when another tab stores an older one last', () => {
    keptByAna();
    keepSchedule('ana', new Set(['s3']), 3000);
    const older = JSON.stringify({ account: ana, ids: ['s1'], at: 2000 });
    localStorage.setItem(KEPT_LIST_KEY, older);
    globalThis.dispatchEvent(new StorageEvent('storage', { key: KEPT_LIST_KEY, newValue: older }));
    expect(getKeptSchedule().list).toEqual({ ids: ['s3'], at: 3000 });
  });

  it('puts no list back after another tab removed it', () => {
    keptByAna();
    localStorage.removeItem(KEPT_LIST_KEY);
    globalThis.dispatchEvent(new StorageEvent('storage', { key: KEPT_LIST_KEY, newValue: null }));
    expect(getKeptSchedule().list).toBeNull();
  });

  it.each([[true, true], [false, false]])('remembers the answer %s in this tab when the storage refuses it', (keep, full) => {
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    chooseKeptSchedule(ana, keep);
    refuse.mockRestore();
    expect(getKeptSchedule()).toEqual({ account: ana, keep: false, full, list: null });
    keepSchedule('ana', new Set(['s1']), 1000);
    expect(stored()).toEqual([null, null]);
    settleKeptSchedule('ben');
    expect(getKeptSchedule()).toBeNull();
  });

  // The last two: the switch holds until the page is opened again.
  it('removes everything when the saved copy is off, and a yes on the open page stores nothing', () => {
    keptByAna();
    stopKeptSchedule();
    keptByAna();
    expect(stored()).toEqual([null, null]);
  });

  it('stops in the other open tabs when the saved copy is off, and leaves nothing behind', async () => {
    vi.resetModules();
    const tab = await import('./keptSchedule.js');
    vi.resetModules();
    const other = await import('./keptSchedule.js');
    const yes = () => {
      tab.chooseKeptSchedule(ana, true);
      tab.keepSchedule('ana', new Set(['s1']), 1000);
    };
    yes();
    expect(stored()[1].ids).toEqual(['s1']);
    const { setItem } = Storage.prototype;
    const said = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function put(...args) { setItem.apply(this, args); });
    other.stopKeptSchedule();
    expect(said.mock.calls).toEqual([[KEPT_STOP_KEY, '1']]);
    said.mockRestore();
    expect(localStorage.getItem(KEPT_STOP_KEY)).toBeNull();
    expect(tab.keptScheduleStopped()).toBe(false);
    globalThis.dispatchEvent(new StorageEvent('storage', { key: KEPT_STOP_KEY, newValue: '1' }));
    expect(tab.keptScheduleStopped()).toBe(true);
    yes();
    expect(stored()).toEqual([null, null]);
  });
});
