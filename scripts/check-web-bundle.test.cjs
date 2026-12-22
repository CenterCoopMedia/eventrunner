'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { bundleProblems, envProblem } = require('./check-web-bundle.cjs');

test('a deploy build refuses the e2e emulator flag, set to any value', () => {
  assert.equal(envProblem({}), null);
  assert.match(envProblem({ VITE_E2E_EMULATOR_BUILD: 'true' }), /e2e suite only/);
  assert.match(envProblem({ VITE_E2E_EMULATOR_BUILD: '' }), /is set/);
});

test('a page with the emulator build tag is refused, and organizer text naming 127.0.0.1 is not', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-web-bundle-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<head><title>Learn networking with 127.0.0.1</title></head>');
  fs.writeFileSync(path.join(dir, 'assets', 'eventConfig.js'), 'export const tagline = "Learn networking with 127.0.0.1";');
  assert.deepEqual(bundleProblems(dir), []);
  fs.writeFileSync(path.join(dir, 'index.html'), '<head><meta name="eventrunner-build" content="e2e-emulators"></head>');
  assert.deepEqual(bundleProblems(dir), ['index.html is the e2e emulator build.']);
});
