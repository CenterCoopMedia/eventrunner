'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { execFileSync } = require('node:child_process');

const { SHARD_COUNT, assignShards, shardFiles, specFiles } = require('./e2e-shards.cjs');

const E2E = path.resolve(__dirname, '..', '..', 'e2e');

test('the shards together run every spec file exactly once', () => {
  const all = specFiles(E2E);
  assert.ok(all.length > 0);
  for (const count of [1, 3, 4, SHARD_COUNT]) {
    const runs = Array.from({ length: count }, (_, index) => shardFiles(`${index + 1}/${count}`, E2E));
    assert.deepEqual(runs.flat().sort(), all, `${count} shards`);
    for (const files of runs) assert.ok(files.length > 0, `${count} shards`);
  }
});

test('the longest file goes first to the shard with the least work', () => {
  const durations = { specSeconds: { 'a.spec.js': 50, 'b.spec.js': 40, 'c.spec.js': 30, 'd.spec.js': 20 }, shardOneExtraSeconds: 35 };
  // Shard 1 starts at 35: a → 2, b → 1, c → 2, d → 1.
  assert.deepEqual(assignShards(['a.spec.js', 'b.spec.js', 'c.spec.js', 'd.spec.js'], 2, durations), [
    ['b.spec.js', 'd.spec.js'],
    ['a.spec.js', 'c.spec.js'],
  ]);
});

test('a file with no measurement counts as the median measured file', () => {
  const durations = { specSeconds: { 'a.spec.js': 10, 'b.spec.js': 60, 'c.spec.js': 100 }, shardOneExtraSeconds: 0 };
  // new counts 60, after b by name: c → 1, b → 2, new → 2, a → 1.
  assert.deepEqual(assignShards(['a.spec.js', 'b.spec.js', 'c.spec.js', 'new.spec.js'], 2, durations), [
    ['c.spec.js', 'a.spec.js'],
    ['b.spec.js', 'new.spec.js'],
  ]);
});

test('CI reads the shard count and the shard numbers from here', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, 'e2e-shards.cjs'), '--matrix'], { encoding: 'utf8' });
  const list = Array.from({ length: SHARD_COUNT }, (_, index) => index + 1);
  assert.equal(out, `count=${SHARD_COUNT}\nlist=${JSON.stringify(list)}\n`);
});

test('a malformed shard value is refused', () => {
  for (const shard of ['0/4', '5/4', '2', 'two/four', '']) {
    assert.throws(() => shardFiles(shard, E2E), /PLAYWRIGHT_SHARD must be/, shard);
  }
});
