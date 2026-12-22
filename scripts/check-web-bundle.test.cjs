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

test('built files that name the emulator host are refused', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-web-bundle-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<script src="/assets/app.js"></script>');
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'fetch("https://us-central1-x.cloudfunctions.net")');
  fs.writeFileSync(path.join(dir, 'assets', 'photo.png'), '127.0.0.1');
  assert.deepEqual(bundleProblems(dir), []);
  fs.writeFileSync(path.join(dir, 'assets', 'firebase.js'), 'connect("http://127.0.0.1:9099")');
  assert.deepEqual(bundleProblems(dir), [`${path.join('assets', 'firebase.js')} names the emulator host 127.0.0.1.`]);
});
