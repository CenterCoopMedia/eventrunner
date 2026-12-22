'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { main, readArgs } = require('./set-data-retention.cjs');
const { makeFakeDb } = require('../functions/src/cms/firestoreFake.cjs');

const ACTOR = 'operator@example.org';

function setup() {
  const db = makeFakeDb({ 'config/event': { name: 'Example site' } });
  const out = [];
  return {
    db, out,
    run: (argv, now) => main([...argv, '--actor', ACTOR], {
      stdout: (line) => out.push(line), stderr: (line) => out.push(line), now: () => new Date(now), init: () => ({ db, projectId: 'demo-site', mode: 'emulator' }),
    }),
    stored: () => db.read('config', 'retention'),
    rows: async () => (await db.collection('admin_logs').get()).docs.map((doc) => doc.data()),
  };
}

test('the command needs an operator and one clear choice', () => {
  assert.deepEqual(readArgs(['--actor', ACTOR, '--days', '180']), { ok: true, actor: ACTOR, days: 180 });
  assert.deepEqual(readArgs(['--actor', ACTOR, '--off']), { ok: true, actor: ACTOR, days: null });
  for (const argv of [
    ['--days', '180'], ['--actor', ACTOR], ['--actor', ACTOR, '--days', '180', '--off'], ['--actor', ACTOR, '--days', '59'],
    ['--actor', ACTOR, '--days', '180.5'], ['--actor', ACTOR, '--days'], ['--actor', ACTOR, '--of'], ['--actor', ACTOR, '--off', 'now'],
  ]) assert.equal(readArgs(argv).ok, false, argv.join(' '));
});

test('turning it on stores the time, and a new number of days keeps it', async () => {
  const site = setup();
  assert.equal(await site.run(['--days', '180'], '2027-01-01T00:00:00.000Z'), 0);
  assert.deepEqual(site.stored(), { days: 180, since: '2027-01-01T00:00:00.000Z' });
  await site.run(['--days', '180'], '2027-02-01T00:00:00.000Z');
  await site.run(['--days', '365'], '2027-03-01T00:00:00.000Z');
  assert.deepEqual(site.stored(), { days: 365, since: '2027-01-01T00:00:00.000Z' });
  assert.match(site.out.at(-1), /deletes sign-ups 365 days after an event ends, for events that end after 2027-01-01/);
  await site.run(['--off'], '2027-04-01T00:00:00.000Z');
  assert.equal(site.stored(), undefined);
  await site.run(['--days', '180'], '2027-05-01T00:00:00.000Z');
  assert.equal(site.stored().since, '2027-05-01T00:00:00.000Z', 'on again starts from now');
  assert.deepEqual((await site.rows()).map(({ email, details }) => [email, details.days]).sort(), [180, 365, null, 180].map((days) => [ACTOR, days]).sort());
});
