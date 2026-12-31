'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ESLint } = require('eslint');

// The repository's own configuration, so a surface that loses the rule fails here.
const eslint = new ESLint({ cwd: path.join(__dirname, '..', '..') });
async function found(code, filePath) {
  const [{ messages }] = await eslint.lintText(code, { filePath });
  return messages.filter(({ ruleId }) => ruleId?.startsWith('timers/')).map(({ ruleId, line }) => `${ruleId.slice(7)}:${line}`);
}

test('each form of a raw timer is refused on every product surface', async () => {
  for (const file of ['functions/src/new.cjs', 'functions/src/email/templates/new.cjs', 'console/functions/src/new.cjs',
    'packages/shared/src/new.cjs', 'scripts/new.cjs', 'apps/web/src/new.jsx', 'console/web/src/new.js']) {
    assert.deepEqual(await found('setTimeout(() => {}, 5000);\n', file), ['no-raw-timer:1'], file);
  }
  const forms = [
    'setInterval(() => {}, 5000);',
    'globalThis.setTimeout(() => {}, 5000);',
    'const later = setTimeout; later(() => {}, 5000);',
    'exports.run = (deps) => deps.sleep(5000);',
    'exports.run = (delay) => delay(5000);',
    "require('node:timers/promises');",
  ];
  for (const code of forms) assert.deepEqual(await found(`${code}\n`, 'scripts/new.cjs'), ['no-raw-timer:1'], code);
  assert.deepEqual(await found("import { setTimeout as rest } from 'timers/promises';\nrest(5);\n", 'scripts/new.mjs'), ['no-raw-timer:1']);
});

test('a comment cannot allow a raw timer', async () => {
  const comments = [
    '/* eslint-disable */',
    '/* eslint-disable timers/no-raw-timer -- it is short */',
    '/* eslint-disable no-undef,\n   timers/no-raw-timer */',
    '/* eslint timers/no-raw-timer: "off" */',
    '// eslint-disable-next-line',
    '// eslint-disable-next-line timers/no-raw-timer',
  ];
  for (const comment of comments) {
    assert.ok((await found(`${comment}\nsetTimeout(() => {}, 5000);\n`, 'scripts/new.cjs')).includes('no-disable-comment:1'), comment);
  }
  assert.deepEqual(await found('// eslint-disable-next-line no-undef -- a global\nfoo();\n', 'scripts/new.cjs'), []);
});

test('a wait on a signal, a timer helper and a test pass', async () => {
  const wait = "const { waitForSignal } = require('shared/waitForSignal');\nexports.run = (check, opts) => waitForSignal(check, opts);\n";
  assert.deepEqual(await found(wait, 'scripts/new.cjs'), []);
  for (const file of ['packages/shared/src/waitForSignal.cjs', 'scripts/new.test.cjs', 'e2e/new.spec.js']) {
    assert.deepEqual(await found('setTimeout(() => {}, 5000);\n', file), [], file);
  }
});
