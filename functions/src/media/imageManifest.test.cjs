'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadImageSize } = require('./imageManifest.cjs');

const LOGO = 'cms-images/a1/logo.png';
const bucket = (download) => () => ({ file: () => ({ download }) });

test('a size that is missing, unreadable or late is null', async () => {
  const stored = { status: 'ready', source: LOGO, sourceGeneration: '1', width: 800, height: 200, sizes: [] };
  const ready = async () => [Buffer.from(JSON.stringify(stored))];
  assert.deepEqual(await loadImageSize(LOGO, bucket(ready)), { width: 800, height: 200 });
  assert.equal(await loadImageSize(null, bucket(ready)), null);
  assert.equal(await loadImageSize(LOGO, bucket(async () => { throw new Error('No such object'); })), null);
  assert.equal(await loadImageSize(LOGO, bucket(() => new Promise(() => {})), 5), null);
});
