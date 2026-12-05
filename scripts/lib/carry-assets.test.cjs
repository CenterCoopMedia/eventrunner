'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { carryPreviousAssets, ASSET_LIST, GRACE_MS } = require('./carry-assets.cjs');

const NOW = Date.parse('2026-12-04T00:00:00Z');
const quiet = { log() {}, warn() {} };

function hostingDir(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'carry-assets-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'assets'));
  for (const file of files) fs.writeFileSync(path.join(dir, file), `new ${file}`);
  return dir;
}

// A live site: listed files answer with their bytes, anything else answers
// the way the routeMeta catch-all does, with the HTML shell.
function liveSite(files, requests = []) {
  return async (url) => {
    const { pathname } = new URL(url);
    requests.push(pathname);
    const body = files[pathname.slice(1)];
    if (body === undefined) {
      return new Response('<!doctype html>', { status: 404, headers: { 'content-type': 'text/html' } });
    }
    return new Response(body, { headers: { 'content-type': 'application/octet-stream' } });
  };
}

const readList = (dir) => JSON.parse(fs.readFileSync(path.join(dir, ASSET_LIST), 'utf8'));

test('a deploy ships the previous build\'s files and lists its own for the next one', async (t) => {
  const dir = hostingDir(t, ['assets/index-new.js', 'assets/shared.css']);
  const old = new Date(NOW - GRACE_MS + 60_000).toISOString();
  const expired = new Date(NOW - GRACE_MS).toISOString();
  const fetchImpl = liveSite({
    [ASSET_LIST]: JSON.stringify({
      current: ['assets/index-old.js', 'assets/GalleryBlock-old.js', 'assets/shared.css'],
      retired: { 'assets/older.js': old, 'assets/expired.js': expired, '../escape.js': old },
    }),
    'assets/index-old.js': 'old index',
    'assets/GalleryBlock-old.js': 'old gallery',
    'assets/older.js': 'older',
    'assets/expired.js': 'expired',
    'assets/shared.css': 'old shared',
  });

  const result = await carryPreviousAssets(dir, {
    publicUrl: 'https://event.example', now: NOW, fetchImpl, log: quiet,
  });

  assert.deepEqual(result, { carried: 3, failed: 0 });
  assert.equal(fs.readFileSync(path.join(dir, 'assets/GalleryBlock-old.js'), 'utf8'), 'old gallery');
  assert.equal(fs.readFileSync(path.join(dir, 'assets/older.js'), 'utf8'), 'older');
  // The new build's own copy of a shared file wins.
  assert.equal(fs.readFileSync(path.join(dir, 'assets/shared.css'), 'utf8'), 'new assets/shared.css');
  assert.equal(fs.existsSync(path.join(dir, 'assets/expired.js')), false);
  assert.deepEqual(readList(dir), {
    current: ['assets/index-new.js', 'assets/shared.css'],
    retired: {
      'assets/index-old.js': new Date(NOW).toISOString(),
      'assets/GalleryBlock-old.js': new Date(NOW).toISOString(),
      'assets/older.js': old,
    },
  });
});

test('a mounted event reads its list and files under its mount', async (t) => {
  const dir = hostingDir(t, ['assets/index-new.js']);
  const requests = [];
  const fetchImpl = liveSite({
    'summit/asset-files.json': JSON.stringify({ current: ['assets/index-old.js'], retired: {} }),
    'summit/assets/index-old.js': 'old',
  }, requests);
  await carryPreviousAssets(dir, { publicUrl: 'https://example.org/summit', now: NOW, fetchImpl, log: quiet });
  assert.deepEqual(requests, ['/summit/asset-files.json', '/summit/assets/index-old.js']);
  assert.equal(fs.readFileSync(path.join(dir, 'assets/index-old.js'), 'utf8'), 'old');
});

test('a file the live site no longer has is left out, not deployed as HTML', async (t) => {
  const dir = hostingDir(t, ['assets/index-new.js']);
  const fetchImpl = liveSite({
    [ASSET_LIST]: JSON.stringify({ current: ['assets/gone.js'], retired: {} }),
  });
  const result = await carryPreviousAssets(dir, {
    publicUrl: 'https://event.example', now: NOW, fetchImpl, log: quiet,
  });
  assert.deepEqual(result, { carried: 0, failed: 1 });
  assert.equal(fs.existsSync(path.join(dir, 'assets/gone.js')), false);
  assert.deepEqual(readList(dir).retired, {});
});

test('the first deploy, or one without a public URL, still writes its own list', async (t) => {
  for (const publicUrl of ['https://event.example', undefined]) {
    const dir = hostingDir(t, ['assets/index-new.js']);
    const result = await carryPreviousAssets(dir, {
      publicUrl, now: NOW, fetchImpl: liveSite({}), log: quiet,
    });
    assert.deepEqual(result, { carried: 0, failed: 0 });
    assert.deepEqual(readList(dir), { current: ['assets/index-new.js'], retired: {} });
  }
});
