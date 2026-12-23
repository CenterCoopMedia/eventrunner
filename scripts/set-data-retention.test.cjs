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
  assert.deepEqual(readArgs(['--actor', ACTOR, '--on']), { ok: true, actor: ACTOR, on: true });
  assert.deepEqual(readArgs(['--actor', ACTOR, '--off']), { ok: true, actor: ACTOR, on: false });
  for (const argv of [
    ['--on'], ['--actor', ACTOR], ['--actor', ACTOR, '--on', '--off'], ['--actor', ACTOR, '--days', '180'],
    ['--actor', ACTOR, '--of'], ['--actor', ACTOR, '--off', 'now'],
  ]) assert.equal(readArgs(argv).ok, false, argv.join(' '));
});

test('turning it on stores the time, and turning it on again keeps it', async () => {
  const site = setup();
  assert.equal(await site.run(['--on'], '2027-01-01T00:00:00.000Z'), 0);
  await site.run(['--on'], '2027-02-01T00:00:00.000Z');
  assert.deepEqual(site.stored(), { since: '2027-01-01T00:00:00.000Z' });
  assert.match(site.out.at(-1), /deletes sign-ups 365 days after an event ends, for events that end after 2027-01-01/);
  await site.run(['--off'], '2027-04-01T00:00:00.000Z');
  assert.equal(site.stored(), undefined);
  await site.run(['--on'], '2027-05-01T00:00:00.000Z');
  assert.equal(site.stored().since, '2027-05-01T00:00:00.000Z', 'on again starts from now');
  assert.deepEqual((await site.rows()).map(({ email, details }) => [email, details.on]).sort(), [true, false, true].map((on) => [ACTOR, on]).sort());
});
