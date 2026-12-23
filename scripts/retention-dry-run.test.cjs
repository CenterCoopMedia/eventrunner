'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { main } = require('./retention-dry-run.cjs');

async function run(argv, collections = ['config']) {
  const out = [];
  const err = [];
  const query = { count: () => ({ get: async () => ({ data: () => ({ count: 2 }) }) }) };
  const event = { timezone: 'America/New_York', days: [{ date: '2026-10-20' }] };
  const code = await main(argv, {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    now: () => new Date('2026-12-21T12:00:00Z'),
    init: () => ({
      projectId: 'demo-site',
      mode: 'emulator',
      db: {
        listCollections: async () => collections.map((id) => ({ id })),
        collection: () => ({ ...query, select: () => ({ get: async () => ({ docs: [] }) }), where: () => ({ orderBy: () => ({ select: () => ({ get: async () => ({ docs: [] }) }) }) }), doc: () => ({ get: async () => ({ data: () => event }) }) }),
        collectionGroup: () => query,
      },
    }),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('the dry run prints the project, the window and the counts', async () => {
  const { code, out, err } = await run([]);
  assert.equal(code, 0);
  assert.equal(err, '');
  assert.match(out, /Reading project demo-site \(emulator\)/);
  assert.match(out, /Nothing is deleted or changed/);
  assert.match(out, /would be reached on 2027-10-20/);
  assert.match(out, / {2}tickets: 2\./);
  assert.match(out, /Accounts: 0 would go/);
});

test('a collection the list does not name fails the run', async () => {
  const { code, err } = await run([], ['config', 'not_a_collection']);
  assert.equal(code, 1);
  assert.match(err, /not_a_collection/);
});

test('a wrong flag is a usage error', async () => {
  const { code, err } = await run(['--days', '180']);
  assert.equal(code, 2);
  assert.match(err, /--days/);
});
