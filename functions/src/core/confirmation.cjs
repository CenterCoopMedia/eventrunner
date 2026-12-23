'use strict';

const { createHash } = require('node:crypto');

function canonical(value) {
  if (value instanceof Date) {
    const seconds = Math.floor(value.getTime() / 1000);
    return ['time', seconds, (value.getTime() - seconds * 1000) * 1_000_000];
  }
  if (typeof value?.toMillis === 'function' && Number.isInteger(value.seconds)) {
    return ['time', value.seconds, value.nanoseconds];
  }
  if (Array.isArray(value)) return ['array', value.map(canonical)];
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return ['map', keys.map((key) => [key, canonical(value[key])])];
  }
  return value;
}

/** Fingerprint the saved values, independent of Firestore map key order. */
function confirmationVersion(...values) {
  const json = JSON.stringify(values.map(canonical));
  return createHash('sha256').update(json).digest('hex');
}

/**
 * True when the caller confirmed exactly these values. A missing version is
 * no confirmation (#1790): a press from a view that never had the version
 * is refused like a stale one, so it reloads and confirms what is there now.
 */
function matchesConfirmation(expectedVersion, ...values) {
  return typeof expectedVersion === 'string' && expectedVersion === confirmationVersion(...values);
}

const STALE_CONFIRMATION = 'This record changed after you reviewed it. Reload it and confirm again.';

class ConfirmationConflict extends Error {
  constructor() {
    super(STALE_CONFIRMATION);
    this.status = 409;
    this.code = 'stale-confirmation';
  }
}

function requireConfirmation(expectedVersion, ...values) {
  if (!matchesConfirmation(expectedVersion, ...values)) throw new ConfirmationConflict();
}

function sameValue(a, b) {
  return confirmationVersion(a) === confirmationVersion(b);
}

function storedTime(value) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value?.toDate === 'function') return value.toDate().toISOString();
  return null;
}

/** Another editor saved a field this editor also changed. */
class EditConflict extends ConfirmationConflict {
  constructor(fields, stored, { deleted = false } = {}) {
    super();
    const by = typeof stored?.updatedBy === 'string' ? stored.updatedBy : null;
    // updatedBy names the last save of the record, which may not be the
    // save that changed these fields.
    // Plain words only; the editor maps details.fields to its own labels.
    this.message = deleted
      ? 'Someone deleted this after you opened it, so your changes were not saved. Your changes are still on this screen.'
      : `Someone else changed this after you opened it, so your changes were not saved.${by ? ` ${by} saved it last.` : ''} ` +
        'Your changes are still on this screen. Look at their version, then save again.';
    this.code = 'edit-conflict';
    this.details = { fields, updatedBy: by, updatedAt: storedTime(stored?.updatedAt), ...(deleted ? { deleted } : {}) };
  }
}

/**
 * Check a save against the values its editor opened. `expected` undefined
 * keeps the old last-save-wins behavior: the live admin client does not send
 * it yet, and the redesigned editors add it (#1645), so it stays optional.
 * A sent key whose value is undefined stands for a field the editor left
 * empty; it is checked like the others and never written as undefined.
 * Each sent field is compared three ways: unchanged in storage since the
 * editor opened it, it is written; changed in storage but left alone by this
 * editor, the stored value is kept; changed by both to different values, the
 * save is refused with EditConflict. Returns the fields to write.
 * `view(record)` gives a stored record as its editor shows it (defaults
 * filled, derived values left out). It is applied to the opened record and
 * to the stored one alike, so both sides compare in the editor's terms.
 * A record that no longer exists was deleted after the editor opened it, so
 * the save is refused with EditConflict rather than writing it back. A
 * caller whose record may not exist yet (a first save, a restore) passes
 * `missing: 'create'`, and then the sent fields are written as they are.
 * `comparable(value, key)` maps two encodings of one value to the same value
 * before each comparison (a deletion marker and an absent field, say); the
 * value written is the one sent or stored. A save that stores a field in
 * another form than typed gives the stored form here: an open editor holds
 * the typed form as opened after its own save (#2443).
 * `replace` is for a save that writes the whole record: `ignore` lists the
 * stored keys the save owns itself (stamps, derived values).
 */
function mergeOpenedFields({
  sent, expected, stored, view = (record) => record, comparable = (value) => value, replace = false, ignore = [], missing = 'refuse',
}) {
  if (expected === undefined) return { ...sent };
  if (stored == null) {
    if (missing !== 'create') throw new EditConflict(Object.keys(sent), null, { deleted: true });
    return Object.fromEntries(Object.entries(sent).filter(([, value]) => value !== undefined));
  }
  const opened = view(expected);
  const current = view(stored);
  // A save that replaces the whole record writes every key, sent or not, so
  // each key the editor opened or the record holds is checked too.
  const keys = new Set(Object.keys(sent));
  if (replace) {
    for (const key of [...Object.keys(opened), ...Object.keys(current)]) {
      if (!ignore.includes(key)) keys.add(key);
    }
  }
  const fields = {};
  const conflicts = [];
  for (const key of keys) {
    const same = (a, b) => sameValue(comparable(a, key), comparable(b, key));
    const value = sent[key];
    let next;
    if (same(opened[key], current[key]) || same(value, current[key])) next = value;
    else if (same(opened[key], value)) next = current[key];
    else conflicts.push(key);
    if (next !== undefined) fields[key] = next;
  }
  if (conflicts.length > 0) throw new EditConflict(conflicts, stored);
  return fields;
}

/**
 * Refuse a delete or an Undo when any field of the record no longer holds
 * the value the caller saw. An Undo is all or nothing: a field-by-field merge
 * could widen the audience of text someone else wrote later (#1815).
 * `expected` undefined skips the check. `sent` is what an Undo writes; a
 * record that holds it already was undone by an earlier press. `view` is as
 * in mergeOpenedFields.
 */
function requireOpened({ expected, stored, sent, view = (record) => record }) {
  if (expected === undefined || stored == null) return;
  if (sent && Object.keys(sent).every((key) => sameValue(sent[key], view(stored)[key]))) return;
  const opened = view(expected);
  const current = view(stored);
  const fields = Object.keys(opened).filter((key) => !sameValue(opened[key], current[key]));
  if (fields.length === 0) return;
  const conflict = new EditConflict(fields, stored);
  conflict.message = 'Someone else changed this after you opened it, so nothing was changed. Look at their version, then try again.';
  throw conflict;
}

const OUT_OF_DATE_SCREEN = 'This page is out of date, so nothing was changed. Refresh it, then try again.';

/**
 * The one check for an action that sets a state instead of saving a form:
 * pausing sales, giving access, opening the site (#2265). `seen` is what the
 * person's screen showed, `current` the same value as stored now, and `now`
 * returns that stored value in plain words. Call it in the transaction that writes.
 * An action whose result is already stored answers success first, without
 * this check, so a second press of the same button is not refused.
 * `seen` undefined comes only from a tab older than this check, so it is
 * refused too.
 */
function requireSeen({ seen, current, now }) {
  if (seen !== undefined && sameValue(seen, current)) return;
  const conflict = new ConfirmationConflict();
  conflict.message = seen === undefined
    ? OUT_OF_DATE_SCREEN
    : `Someone changed this since you opened it, so nothing was changed. ${now()}`;
  throw conflict;
}

/** A refused save as the `{ ok: false }` result some handlers return. */
function editConflictResult(err) {
  return { ok: false, status: err.status, code: err.code, message: err.message, details: err.details };
}

module.exports = {
  editConflictResult,
  confirmationVersion,
  matchesConfirmation,
  requireConfirmation,
  mergeOpenedFields,
  requireOpened,
  requireSeen,
  ConfirmationConflict,
  EditConflict,
};
