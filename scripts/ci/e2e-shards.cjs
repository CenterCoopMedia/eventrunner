'use strict';

// Splits the e2e spec files across CI shards by measured duration (#2186).
// Playwright's --shard splits by file order, which put most of the slow
// admin specs on one shard. Here each file, longest first, goes to the shard
// with the least work so far. Every spec file goes to exactly one shard.
//
// e2e-durations.json holds each file's median wall seconds from three CI runs
// on December 22, 2026, with the slow-network specs on the built bundle (list
// reporter timestamps), and the seconds shard 1 spends on its extra steps
// (the small-events site, WebKit, browser text settings, demo evidence). A file
// with no measurement counts as the median file. Refresh the table when the
// shards drift apart.

const fs = require('node:fs');
const path = require('node:path');
const measured = require('./e2e-durations.json');

// How many runners the full e2e run uses. CI reads it here, for the matrix
// and the job names, so it stands in one place. CONTRIBUTING.md names it in
// the local command that repeats a shard. Six cut the merge-group path
// from about 25 to about 18 minutes (Dec. 24, 2026, five green runs).
const SHARD_COUNT = 6;

function assignShards(files, count, { specSeconds, shardOneExtraSeconds }) {
  const known = files.filter((file) => Object.hasOwn(specSeconds, file)).map((file) => specSeconds[file]).sort((a, b) => a - b);
  const fallback = known.length ? known[Math.floor(known.length / 2)] : 1;
  const seconds = (file) => (Object.hasOwn(specSeconds, file) ? specSeconds[file] : fallback);
  const load = Array.from({ length: count }, (_, index) => (index === 0 ? shardOneExtraSeconds : 0));
  const shards = Array.from({ length: count }, () => []);
  const order = [...files].sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const file of order) {
    const lightest = load.indexOf(Math.min(...load));
    load[lightest] += seconds(file);
    shards[lightest].push(file);
  }
  return shards;
}

// Spec paths under dir, relative and with forward slashes.
function specFiles(dir) {
  return fs.readdirSync(dir, { recursive: true })
    .map((file) => String(file).split(path.sep).join('/'))
    .filter((file) => file.endsWith('.spec.js') && !file.split('/').includes('node_modules'))
    .sort();
}

// "2/4" → the spec files shard 2 of 4 runs.
function shardFiles(shard, dir) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard);
  if (!match || Number(match[1]) > Number(match[2])) {
    throw new Error(`PLAYWRIGHT_SHARD must be <index>/<count>, for example 2/4. Received "${shard}".`);
  }
  return assignShards(specFiles(dir), Number(match[2]), measured)[Number(match[1]) - 1];
}

// `node scripts/ci/e2e-shards.cjs --matrix` prints the GitHub outputs
// `count` and `list` (the shard numbers as JSON).
if (require.main === module && process.argv[2] === '--matrix') {
  console.log(`count=${SHARD_COUNT}`);
  console.log(`list=${JSON.stringify(Array.from({ length: SHARD_COUNT }, (_, index) => index + 1))}`);
}

module.exports = { SHARD_COUNT, assignShards, shardFiles, specFiles };
