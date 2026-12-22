'use strict';

// Two rules every e2e spec file follows, so a new spec cannot miss them.
// - It imports `test` from ./fixtures.mjs, which removes the emulator state a
//   previous spec file left behind (#2118) and gives the `bundled` option.
// - A spec that slows the network down for the app runs on the built bundle
//   (`bundled: true`), because the dev server sends every module by itself and
//   the throttled load then takes minutes instead of seconds (#2186).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { specFiles } = require('./e2e-shards.cjs');

const E2E = path.resolve(__dirname, '..', '..', 'e2e');

// Specs that throttle a page the app does not serve.
const NOT_THE_APP = {
  'light-view.spec.js': 'it throttles the light view, a page the functions serve',
};

const sources = specFiles(E2E).map((file) => [file, fs.readFileSync(path.join(E2E, file), 'utf8')]);

test('every spec file imports test from ./fixtures.mjs', () => {
  const wrong = sources
    .filter(([, source]) => source.includes("from '@playwright/test'") || !source.includes("from './fixtures.mjs'"))
    .map(([file]) => `e2e/${file}: import { test, expect } from './fixtures.mjs' instead of '@playwright/test'.`);
  assert.deepEqual(wrong, []);
});

test('every spec file that throttles the app runs on the built bundle', () => {
  const wrong = sources
    .filter(([file, source]) => source.includes('emulateNetworkConditions') && !/bundled:\s*true/.test(source) && !Object.hasOwn(NOT_THE_APP, file))
    .map(([file]) => `e2e/${file}: add test.use({ bundled: true }) to the tests that throttle the network.`);
  assert.deepEqual(wrong, []);
});

test('each exemption still names a spec that throttles', () => {
  for (const file of Object.keys(NOT_THE_APP)) {
    const source = sources.find(([name]) => name === file)?.[1] ?? '';
    assert.ok(source.includes('emulateNetworkConditions'), `e2e/${file} no longer throttles; remove it from NOT_THE_APP.`);
  }
});
