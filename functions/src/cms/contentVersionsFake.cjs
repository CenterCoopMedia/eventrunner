'use strict';

/**
 * TEST-ONLY. The Firestore fakes pass every transaction and batch here before
 * they commit it, so each test of a writer also proves that the writer raises
 * the version of the public content it changes (contentVersions.cjs).
 */

const assert = require('node:assert/strict');
const { COPIED_COLLECTIONS } = require('./contentVersions.cjs');

/** @param {Array<{ type: string, col: string, id: string, data?: object }>} ops one commit
 * @param {(col: string, id: string) => boolean} exists whether a document is stored now */
function requireRaisedVersions(ops, exists) {
  const raised = new Set(ops.filter(({ col, id }) => col === 'config' && id === 'content_versions')
    .flatMap(({ data }) => Object.keys(data)));
  for (const { type, col, id, data } of ops) {
    if (!COPIED_COLLECTIONS.includes(col) || raised.has(col)) continue;
    if (type === 'delete' && !exists(col, id)) continue;
    if (type === 'update' && Object.keys(data).every((field) => field === 'materialCount')) continue;
    assert.fail(`${type} ${col}/${id} did not raise the version of ${col} in the same commit`);
  }
}

module.exports = { requireRaisedVersions };
