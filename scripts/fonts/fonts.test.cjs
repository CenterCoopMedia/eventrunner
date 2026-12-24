'use strict';

// scripts/fonts/fonts.json is the one record of where each bundled font came from
// (#1877). build-fonts.py checks the bytes; this keeps the record complete.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const fonts = path.join(root, 'apps', 'web', 'public', 'fonts');
const { fonts: rows } = JSON.parse(fs.readFileSync(path.join(__dirname, 'fonts.json'), 'utf8'));

test('every bundled font has exactly one source row, and every row a bundled file', () => {
  const bundled = fs.readdirSync(fonts).filter((name) => name.endsWith('.woff2')).map((name) => name.slice(0, -6)).sort();
  assert.deepEqual(rows.map((row) => row.file).sort(), bundled);
  assert.equal(new Set(rows.map((row) => row.file)).size, rows.length);
});

test('every source is pinned by its SHA-256 and names its upstream and version', () => {
  for (const row of rows) {
    assert.match(row.source.sha256, /^[0-9a-f]{64}$/, row.file);
    assert.ok(/^[0-9a-f]{40}$/.test(row.source.blob ?? '') || /^https:\/\//.test(row.source.url ?? ''), `${row.file} has a blob or URL source`);
    assert.ok(row.upstream && row.version, `${row.file} names its upstream and version`);
    assert.equal(typeof row.hinting, 'boolean', `${row.file} says whether hinting stays`);
  }
});

test('a family with a Reserved Font Name is renamed to a name without it', () => {
  for (const row of rows.filter((entry) => entry.rfn)) {
    assert.ok(row.rename?.from && row.rename?.to, `${row.file} has a rename`);
    assert.ok(!row.rename.to.replace(/ /g, '').includes(row.rfn.replace(/ /g, '')), `${row.file}: ${row.rename.to} avoids ${row.rfn}`);
  }
});

test('every licence the build writes is bundled', () => {
  for (const row of rows.filter((entry) => entry.licence)) {
    const text = fs.readFileSync(path.join(fonts, 'licenses', row.licence), 'utf8');
    assert.match(text, /SIL OPEN FONT LICENSE Version 1\.1/, row.licence);
    assert.match(text.split('\n')[0], /Copyright|©/, `${row.licence} starts with the source's copyright line`);
  }
});
