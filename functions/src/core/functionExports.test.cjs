'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { loadFunctionExports, internals: { buildMap, loadedBarrel, MAP_PATH } } = require('./functionExports.cjs');

test('the committed function map matches the barrel', () => {
  const { modules, load } = loadedBarrel();
  const committed = JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
  assert.deepEqual(committed, buildMap(modules, load),
    'functionModules.json is stale. Run: node functions/src/core/functionExports.cjs');
});

function fakeModules() {
  const loaded = [];
  const sources = {
    './a.cjs': { one: 'a-one', shared: 'a-shared' },
    './b.cjs': { two: 'b-two', shared: 'b-shared' },
  };
  const load = (modulePath) => { loaded.push(modulePath); return { handlers: sources[modulePath] }; };
  return { modules: Object.keys(sources), load, loaded };
}

test('a deployed function loads only the module that defines it', () => {
  const { modules, load, loaded } = fakeModules();
  const map = { one: './a.cjs', two: './b.cjs', shared: './b.cjs' };
  assert.deepEqual(loadFunctionExports(modules, load, { target: 'two', map }), { two: 'b-two' });
  assert.deepEqual(loaded, ['./b.cjs']);
});

test('without a usable map entry every module loads and later modules win', () => {
  const all = { one: 'a-one', two: 'b-two', shared: 'b-shared' };
  for (const [target, map] of [
    [undefined, { one: './a.cjs' }],
    ['missing', { one: './a.cjs' }],
    ['one', { one: './b.cjs' }],
    ['one', { one: './gone.cjs' }],
  ]) {
    const { modules, load, loaded } = fakeModules();
    assert.deepEqual(loadFunctionExports(modules, load, { target, map }), all);
    assert.deepEqual(loaded.slice(-2), ['./a.cjs', './b.cjs']);
  }
});
