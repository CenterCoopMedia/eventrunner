// Unsaved text in the signed-in steppers (ADR 0008 §1): registration
// answers and the speaker profile. Each Next saves its step to the server;
// this keeps what the reader typed since then in the tab's session storage,
// so a reload or an iOS discard of a backgrounded tab does not lose it.
//
// A draft belongs to one account. Each entry records the value the server
// had when the reader started changing it (`baseline`), and is restored only
// while the server still has that value, so a newer save from another tab or
// device is never overwritten. AuthContext clears every other account's
// drafts on each auth change, and all of them when the reader is signed out.
import { eventStorageKey } from './eventBrowserState.js';

const PREFIX = eventStorageKey('stepper-draft:');

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const accountPrefix = (uid) => `${PREFIX}${encodeURIComponent(uid)}:`;
const keyFor = (flow, uid) => `${accountPrefix(uid)}${encodeURIComponent(flow)}`;

/** The entries saved for this flow and account, or an empty object. */
export function readStepperDraft(flow, uid) {
  if (!uid) return {};
  try {
    const entries = JSON.parse(sessionStorage.getItem(keyFor(flow, uid)));
    if (entries && typeof entries === 'object' && !Array.isArray(entries)) return entries;
  } catch { /* Storage may be blocked or the copy unreadable; start from the server. */ }
  return {};
}

/** Saves the entries; an empty set removes the draft. */
export function writeStepperDraft(flow, uid, entries) {
  if (!uid) return;
  try {
    if (Object.keys(entries).length) sessionStorage.setItem(keyFor(flow, uid), JSON.stringify(entries));
    else sessionStorage.removeItem(keyFor(flow, uid));
  } catch { /* The form still works without storage. */ }
}

/** Removes every draft except the given account's; with no account, all. */
export function clearStepperDrafts(keepUid = null) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(PREFIX) && !(keepUid && key.startsWith(accountPrefix(keepUid)))) sessionStorage.removeItem(key);
    }
  } catch { /* Storage being unavailable must not block sign-in or sign-out. */ }
}

/**
 * One entry per key whose current value differs from the saved one.
 * `asSaved(key, value)` gives the value as the server would store it, so
 * text that differs only in what a save drops (spaces, empty rows) is clean.
 */
export function draftEntries(current, saved, asSaved = (_key, value) => value) {
  const entries = {};
  for (const [key, value] of Object.entries(current)) {
    if (!same(asSaved(key, value), saved[key])) entries[key] = { value, baseline: saved[key] ?? null };
  }
  return entries;
}

/**
 * The saved values with each restorable entry applied: the server still has
 * the entry's baseline and `accepts(key, value)` allows its shape.
 */
export function applyDraft(saved, entries, accepts) {
  const merged = { ...saved };
  for (const [key, entry] of Object.entries(entries)) {
    if (!entry || typeof entry !== 'object' || !Object.hasOwn(entry, 'value')) continue;
    if (same(entry.baseline, saved[key]) && accepts(key, entry.value)) merged[key] = entry.value;
  }
  return merged;
}
