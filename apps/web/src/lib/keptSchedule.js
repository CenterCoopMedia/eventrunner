// The saved session ids of a signed-in reader, kept on this device after they
// said yes, so My schedule opens with no signal (ADR 0009). The browser's
// storage holds the reader's choice, their session ids and the time of the
// server's answer; the account is there only as a hash, to refuse the list of
// another account. No name, email, ticket or code goes in here.
import { eventStorageKey } from './eventBrowserState.js';
import { signedInHinted } from './signedInHint.js';

// The answer and the list have a key each, so that a tab that stores a list
// can never write over a "no" of another tab.
export const KEPT_SCHEDULE_KEY = eventStorageKey('eventrunner:kept-schedule');
export const KEPT_LIST_KEY = eventStorageKey('eventrunner:kept-schedule-list');
// Written and removed at once: the storage event tells the other open tabs
// that the saved copy is off.
export const KEPT_STOP_KEY = eventStorageKey('eventrunner:kept-schedule-stop');

let raw = '';
let record = null;
let copyOff = false;
let full = false;
// An answer that the browser had no room for: it counts in this tab only.
let refused = null;
// The last confirmed list of this tab: { uid, ids, at }.
let latest = null;
const listeners = new Set();

/** FNV-1a. Synchronous, so a list is gone before another account is shown. */
export function accountHash(uid) {
  let hash = 0x811c9dc5;
  for (const char of uid) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return (hash >>> 0).toString(36);
}

function parse(text) {
  try { return JSON.parse(text) ?? {}; } catch { return {}; }
}

/**
 * `full` says that this browser had no room for the list, or for a yes.
 * @returns {{ account: string, keep: boolean, full: boolean, list: { ids: string[], at: number }|null }|null}
 */
export function getKeptSchedule() {
  let choice = null;
  let list = null;
  try {
    choice = localStorage.getItem(KEPT_SCHEDULE_KEY);
    list = localStorage.getItem(KEPT_LIST_KEY);
  } catch { /* Nothing is kept. */ }
  const next = `${choice}\n${list}\n${full}\n${JSON.stringify(refused)}`;
  if (next !== raw) {
    raw = next;
    const { account, keep } = parse(choice);
    const { account: owner, ids, at } = parse(list);
    record = typeof account !== 'string' || typeof keep !== 'boolean'
      ? refused && { account: refused.account, keep: false, full: refused.keep, list: null }
      : {
      account, keep, full,
      list: keep && owner === account && Array.isArray(ids) && Number.isFinite(at)
        ? { ids: ids.filter((id) => typeof id === 'string'), at } : null,
    };
  }
  return record;
}

/** Whether the browser stored the value. */
function write(key, next) {
  try {
    if (next && !copyOff) localStorage.setItem(key, JSON.stringify(next));
    else localStorage.removeItem(key);
    return true;
  } catch {
    // A full storage refuses a write, but never a removal: no old value stays.
    try { localStorage.removeItem(key); } catch { /* Nothing is kept. */ }
    return false;
  }
}

function tell() {
  for (const listener of listeners) listener();
}

export function subscribeKeptSchedule(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Other tabs. This listens from the first load, so that a page opened later in
// this tab knows as well.
globalThis.addEventListener?.('storage', ({ key, newValue }) => {
  if (key === KEPT_STOP_KEY && newValue) {
    copyOff = true;
    dropKeptSchedule();
  } else if ([KEPT_SCHEDULE_KEY, KEPT_LIST_KEY, null].includes(key)) {
    // Two tabs can store at the same moment, and the older list can land last.
    if (key === KEPT_LIST_KEY && latest && parse(newValue).at < latest.at) keepSchedule(latest.uid, latest.ids, latest.at);
    tell();
  }
});

/** The reader's answer. A "no" takes the list with it. */
export function chooseKeptSchedule(account, keep) {
  full = false;
  refused = write(KEPT_SCHEDULE_KEY, { account, keep }) ? null : { account, keep };
  if (!keep) write(KEPT_LIST_KEY, null);
  tell();
}

// The hint goes false in every tab at a sign-out, so a late answer in another
// tab cannot put the list back.
const mayKeep = (account) => {
  const kept = getKeptSchedule();
  return kept?.keep && kept.account === account && signedInHinted();
};

/** Keep a list that the server confirmed, where this account said yes. */
export function keepSchedule(uid, ids, at) {
  const account = accountHash(uid);
  // Another tab can have stored a later answer.
  if (!mayKeep(account) || getKeptSchedule().list?.at > at) return;
  latest = { uid, ids, at };
  full = !write(KEPT_LIST_KEY, { account, ids: [...ids], at });
  // A "no" or a sign-out in another tab can land just before the write.
  if (!mayKeep(account)) write(KEPT_LIST_KEY, null);
  tell();
}

/** Sign-out: the list goes, the answer stays for this account. */
export function forgetKeptList() {
  write(KEPT_LIST_KEY, null);
  tell();
}

/**
 * Another account, or the access of this one ended. The answer goes too, so a
 * tab that has not heard of it yet stores no list.
 */
export function dropKeptSchedule() {
  refused = null;
  latest = null;
  write(KEPT_SCHEDULE_KEY, null);
  forgetKeptList();
}

/** The saved copy of the site is off: nothing stays, and no open page stores anything more. */
export function stopKeptSchedule() {
  copyOff = true;
  dropKeptSchedule();
  try {
    localStorage.setItem(KEPT_STOP_KEY, '1');
    localStorage.removeItem(KEPT_STOP_KEY);
  } catch { /* No room for this is no room for a list. */ }
}

export const keptScheduleStopped = () => copyOff;

/** Runs with every answer of Firebase about who is signed in. */
export function settleKeptSchedule(uid) {
  if (!uid) forgetKeptList();
  else if (getKeptSchedule()?.account !== accountHash(uid)) dropKeptSchedule();
}
