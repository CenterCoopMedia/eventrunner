'use strict';

const { createHash } = require('node:crypto');
const { ConsoleError } = require('./http.cjs');

function confirmationVersion(...snapshots) {
  const versions = snapshots.map(({ ref, updateTime }) => [
    ref.path, updateTime?.seconds ?? null, updateTime?.nanoseconds ?? null,
  ]).sort(([left], [right]) => left.localeCompare(right));
  return createHash('sha256').update(JSON.stringify(versions)).digest('hex');
}

/**
 * The caller confirmed exactly these records (#1790). A missing version is
 * no confirmation: a press from a view that never had one is refused like a
 * stale one, so it reloads and confirms what is there now.
 */
function requireConfirmation(expectedVersion, ...snapshots) {
  if (typeof expectedVersion !== 'string' || expectedVersion !== confirmationVersion(...snapshots)) {
    throw new ConsoleError(409, 'stale-confirmation', 'This record changed after you reviewed it. Reload it and confirm again.');
  }
}

module.exports = { confirmationVersion, requireConfirmation };
