'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb } = require('../functions/src/cms/firestoreFake.cjs');
const { trackContentVersions } = require('./track-content-versions.cjs');

test('tracking starts on a new record and keeps the versions of an old one', async () => {
  for (const stored of [undefined, { cmsPages: 'p1' }]) {
    const db = makeFakeDb(stored ? { 'config/content_versions': stored } : {});
    await trackContentVersions({ db });
    await trackContentVersions({ db });
    assert.deepEqual(db.read('config', 'content_versions'), { ...stored, tracked: true });
  }
});
