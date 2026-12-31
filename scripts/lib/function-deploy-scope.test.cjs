'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { functionScope } = require('./function-deploy-scope.cjs');

function fixture(t, override = {}) {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'function-scope-'));
  t.after(() => fs.rmSync(projectDir, { recursive: true }));
  const roots = path.join(projectDir, 'functions', 'src');
  fs.mkdirSync(roots, { recursive: true });
  const files = {
    'index.js': 'require("./src/startup.cjs"); loadFunctionExports(MODULES, require);',
    'src/startup.cjs': 'module.exports = {};',
    'src/one.cjs': 'require("./leaf.cjs");',
    'src/two.cjs': 'require("./one.cjs");',
    'src/leaf.cjs': 'module.exports = {};',
    'src/unrelated.cjs': 'module.exports = {};',
    ...override,
  };
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(projectDir, 'functions', name), content);
  const functionModules = { one: './src/one.cjs', two: './src/two.cjs', unrelated: './src/unrelated.cjs' };
  return (file, routes = { one: 'siteHttpExample', two: 'siteHttpExample' }) =>
    functionScope({ projectDir, functionModules, files: [file], routes });
}

test('map a transitive dependency to only the service that owns its two handlers', (t) => {
  const select = fixture(t);
  assert.deepEqual(select('functions/src/leaf.cjs'), new Set(['siteHttpExample']));
  assert.deepEqual(select('functions/src/leaf.cjs', {}), new Set(['one', 'two']));
});

test('use the full set for startup, shared dependencies and unmapped runtime files', (t) => {
  const select = fixture(t);
  assert.equal(select('functions/src/startup.cjs'), null);
  assert.equal(select('packages/shared/src/anything.cjs'), null);
  assert.equal(select('functions/src/removed.cjs'), null);
});

test('a computed import makes even an otherwise unrelated change uncertain', (t) => {
  const select = fixture(t, { 'src/unrelated.cjs': 'module.exports = require(process.env.ADAPTER);' });
  assert.equal(select('functions/src/leaf.cjs'), null);
});
