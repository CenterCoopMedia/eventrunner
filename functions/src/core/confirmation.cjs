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

function matchesConfirmation(expectedVersion, ...values) {
  return expectedVersion === undefined || expectedVersion === confirmationVersion(...values);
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
  constructor(fields, stored) {
    super();
    const by = typeof stored?.updatedBy === 'string' ? stored.updatedBy : null;
    this.message = `${fields.join(', ')}: ${by ? `${by} changed` : 'changed'} since you opened it. ` +
      'Your edits are not saved. Review the latest version, then save again.';
    this.code = 'edit-conflict';
    this.details = { fields, updatedBy: by, updatedAt: storedTime(stored?.updatedAt) };
  }
}

/**
 * Check a save against the values its editor opened. `expected` undefined
 * keeps the old last-save-wins behavior for clients that do not send it.
 * Each sent field is compared three ways: unchanged in storage since the
 * editor opened it, it is written; changed in storage but left alone by this
 * editor, the stored value is kept; changed by both to different values, the
 * save is refused with EditConflict. Returns the fields to write.
 */
function mergeOpenedFields({ sent, expected, stored }) {
  if (expected === undefined) return { ...sent };
  const fields = {};
  const conflicts = [];
  for (const [key, value] of Object.entries(sent)) {
    const opened = expected[key];
    const current = stored?.[key];
    if (sameValue(opened, current) || sameValue(value, current)) fields[key] = value;
    else if (sameValue(opened, value)) { if (current !== undefined) fields[key] = current; }
    else conflicts.push(key);
  }
  if (conflicts.length > 0) throw new EditConflict(conflicts, stored);
  return fields;
}

module.exports = {
  confirmationVersion,
  matchesConfirmation,
  requireConfirmation,
  mergeOpenedFields,
  ConfirmationConflict,
  EditConflict,
};
