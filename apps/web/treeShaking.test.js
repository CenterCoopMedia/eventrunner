import { createRequire } from 'node:module';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pureRouterComponents, sharedModuleAsEsm } from './treeShaking.js';

const require = createRequire(import.meta.url);
const shared = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/shared/src');
const files = globSync('**/*.cjs', { cwd: shared }).filter((file) => !file.endsWith('.test.cjs'));

describe('sharedModuleAsEsm', () => {
  it('turns requires and exports into imports and exports, with their new names', () => {
    expect(sharedModuleAsEsm(`'use strict';
const { a, b: c } = require('./one.cjs');
const {
  d, // why
} = require('./two.cjs');
const all = require('./three.cjs');
const own = 1;
module.exports = { a, own, renamed: c, all, d };
`)).toBe(`'use strict';
import { a, b as c } from './one.cjs';
import { d } from './two.cjs';
import all from './three.cjs';
const own = 1;
export { a, own, c as renamed, all, d };
export default { a, own, renamed: c, all, d };
`);
  });

  it('leaves a module with any other form as it is', () => {
    expect(sharedModuleAsEsm("module.exports = { ...require('./one.cjs') };\n")).toBeNull();
    expect(sharedModuleAsEsm("const x = require('./one.cjs').x;\nmodule.exports = { x };\n")).toBeNull();
    expect(sharedModuleAsEsm('module.exports = { internals: { a } };\n')).toBeNull();
  });

  it('keeps every export of every shared module', () => {
    const kept = [];
    for (const file of files) {
      const esm = sharedModuleAsEsm(readFileSync(path.join(shared, file), 'utf8'));
      if (!esm) { kept.push(file); continue; }
      const names = esm.match(/^export \{ (.*) \};$/m)[1].split(', ').map((name) => name.split(' as ').at(-1));
      expect(names.sort(), file).toEqual(Object.keys(require(path.join(shared, file))).sort());
    }
    // The two index files spread other modules, and answers.cjs has a nested object.
    expect(kept.sort()).toEqual(['answers.cjs', 'config/index.cjs', 'index.cjs']);
  });
});

describe('pureRouterComponents', () => {
  it('matches the installed React Router, so an upgrade cannot undo it unseen', () => {
    const dist = path.join(path.dirname(require.resolve('react-router/package.json')), 'dist/production');
    const source = globSync('*.mjs', { cwd: dist }).map((file) => readFileSync(path.join(dist, file), 'utf8')).find((code) => code.includes('var Form = '));
    const code = pureRouterComponents(source);
    expect(code).toMatch(/^var Form = \/\* @__PURE__ \*\/ React\d*\.forwardRef\($/m);
    expect(code).not.toMatch(/^Form\.displayName/m);
    expect(code).toContain('function useNavigate()');
  });
});
