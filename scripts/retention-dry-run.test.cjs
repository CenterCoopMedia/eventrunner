'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { main, readArgs } = require('./retention-dry-run.cjs');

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
        collection: () => ({ ...query, where: () => ({ orderBy: () => ({ select: () => ({ get: async () => ({ docs: [] }) }) }) }), doc: () => ({ get: async () => ({ data: () => event }) }) }),
        collectionGroup: () => query,
      },
    }),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('--days is required and is a whole number', () => {
  assert.deepEqual(readArgs(['--days', '180']), { ok: true, help: false, days: 180 });
  for (const argv of [[], ['--days'], ['--days', '0'], ['--days', '1.5'], ['--days', '-3'], ['--days', '180', '--apply'], ['180']]) {
    assert.equal(readArgs(argv).ok, false, argv.join(' '));
  }
});

test('the dry run prints the project, the window and the counts', async () => {
  const { code, out, err } = await run(['--days', '180']);
  assert.equal(code, 0);
  assert.equal(err, '');
  assert.match(out, /Reading project demo-site \(emulator\)/);
  assert.match(out, /Nothing is deleted or changed/);
  assert.match(out, /would be reached on 2027-04-18/);
  assert.match(out, / {2}tickets: 2\./);
});

test('a collection the list does not name fails the run', async () => {
  const { code, err } = await run(['--days', '180'], ['config', 'not_a_collection']);
  assert.equal(code, 1);
  assert.match(err, /not_a_collection/);
});

test('a wrong flag is a usage error', async () => {
  const { code, err } = await run(['--dyas', '180']);
  assert.equal(code, 2);
  assert.match(err, /--dyas/);
});
