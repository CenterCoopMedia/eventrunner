'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ESLint } = require('eslint');

// The repository's own configuration, so a surface that loses a rule fails here.
const eslint = new ESLint({ cwd: path.join(__dirname, '..', '..') });
async function found(code, filePath = 'scripts/new.cjs') {
  const [{ messages }] = await eslint.lintText(code, { filePath });
  return messages.filter(({ ruleId }) => /^(?:comments|counted)\//.test(ruleId)).map(({ ruleId, line, message }) => (
    ruleId === 'comments/no-history' ? `${line} ${/"(.*?)"/.exec(message)[1]}` : `${line} ${/turns off (\S+)\./.exec(message)[1]}`));
}

test('a comment with the history of a decision is refused, once for each part', async () => {
  const cases = [
    ['// Keep the old order (#17).', ['1 #17']],
    ['// Keep the old order (issue 2935).', ['1 issue 2935']],
    ['// Owner decision: keep the old order.', ['1 Owner decision']],
    ['// Keep "" as the fallback (#17). The other choice is "yes".', ['1 #17']],
    ['/*\n * Keep the old order\n * (owner\n * decision, Dec. 2, 2026).\n */', ['3 owner decision', '4 Dec. 2, 2026']],
    ['// The coordinator approved this on review: a review\n// finding, 2026-12-02.', ['1 coordinator approved', '1 review finding', '2 2026-12-02']],
  ];
  for (const [comment, expected] of cases) assert.deepEqual(await found(`${comment}\n`), expected, comment);
  for (const file of ['functions/src/email/templates/new.cjs', 'console/web/src/new.jsx', 'packages/shared/src/new.mjs']) {
    assert.deepEqual(await found('// See #17.\n', file), ['1 #17'], file);
  }
  assert.deepEqual(await found('export const A = () => <p>{/* See #17. */}</p>;\n', 'apps/web/src/new.jsx'), ['1 #17']);
});

test('a fact, a quoted example, a string and a test pass', async () => {
  const facts = [
    '// Google can report a finished deploy a moment later.',
    '// The label reads "May 13, 2027" or `2027-05-13`.',
    `// The email says "${'Your seat is held. '.repeat(6)}Pay before May 13, 2027."`,
    '// The plan is in docs/plans/2026-08-27-admin-story.md and ADR 0006.',
    '// Works around https://github.com/firebase/firebase-tools/issues/2935 and nodejs/node#17.',
    "exports.a = 'See issue 2935, May 13, 2027';",
  ];
  for (const fact of facts) assert.deepEqual(await found(`${fact}\n`), [], fact);
  assert.deepEqual(await found('// See #17.\n', 'scripts/new.test.cjs'), []);
});

test('a comment cannot turn off a counted rule', async () => {
  const cases = [
    ['/* eslint-disable */', '1 timers/no-raw-timer'],
    ['// eslint-disable-next-line', '1 timers/no-raw-timer'],
    ['/* eslint-disable timers/no-raw-timer -- it is short */', '1 timers/no-raw-timer'],
    ['/* eslint-disable no-undef,\n   comments/no-history */', '1 comments/no-history'],
    ['/* eslint comments/no-history: "off" */', '1 comments/no-history'],
  ];
  for (const [comment, expected] of cases) assert.deepEqual(await found(`${comment}\nsetTimeout(() => {}, 5000); // See #17.\n`).then((all) => all.filter((one) => one === expected)), [expected], comment);
  assert.deepEqual(await found('// eslint-disable-next-line no-undef -- a global\nfoo();\n'), []);
});
