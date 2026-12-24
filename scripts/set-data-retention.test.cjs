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
    stored: () => db.read('config', 'event').signupDeletionSince,
    rows: async () => (await db.collection('admin_logs').get()).docs.map((doc) => doc.data()),
  };
}

test('the command needs an operator and one clear choice', () => {
  assert.deepEqual(readArgs(['--actor', ACTOR, '--on']), { ok: true, actor: ACTOR, conference: false, on: true, bothEvents: false });
  assert.deepEqual(readArgs(['--actor', ACTOR, '--off']), { ok: true, actor: ACTOR, conference: false, on: false, bothEvents: false });
  for (const argv of [
    ['--on'], ['--actor', ACTOR], ['--actor', ACTOR, '--on', '--off'], ['--actor', ACTOR, '--days', '180'],
    ['--actor', ACTOR, '--of'], ['--actor', ACTOR, '--off', 'now'],
  ]) assert.equal(readArgs(argv).ok, false, argv.join(' '));
});

test('turning it on stores the time, and turning it on again keeps it', async () => {
  const site = setup();
  assert.equal(await site.run(['--on'], '2027-01-01T00:00:00.000Z'), 0);
  await site.run(['--on'], '2027-02-01T00:00:00.000Z');
  assert.deepEqual(site.db.read('config', 'event'), { name: 'Example site', signupDeletionSince: '2027-01-01T00:00:00.000Z' });
  assert.match(site.out.at(-1), /deletes sign-ups 365 days after an event ends, for events that end after 2027-01-01/);
  await site.run(['--off'], '2027-04-01T00:00:00.000Z');
  assert.deepEqual(site.db.read('config', 'event'), { name: 'Example site', signupDeletionSince: null }, 'a page still holds the time from its last deploy, and only a stored null replaces it');
  await site.run(['--on'], '2027-05-01T00:00:00.000Z');
  assert.equal(site.stored(), '2027-05-01T00:00:00.000Z', 'on again starts from now');
  assert.deepEqual((await site.rows()).map(({ email, details }) => [email, details.on]).sort(), [true, false, true].map((on) => [ACTOR, on]).sort());
});

test('the conference has its own switch, and neither turns on the other', async () => {
  const site = setup();
  await assert.rejects(site.run(['--conference', '--on'], '2027-01-01T00:00:00.000Z'), /no event days/);
  const event = { name: 'Example site', timezone: 'America/New_York', days: [{ date: '2027-03-11' }, { date: '2027-03-12' }] };
  await site.db.collection('config').doc('event').set(event);
  await site.run(['--conference', '--on'], '2027-01-01T00:00:00.000Z');
  await site.run(['--conference', '--on'], '2027-02-01T00:00:00.000Z');
  assert.deepEqual(site.db.read('config', 'event'), { ...event, conferenceDeletionSince: '2027-01-01T00:00:00.000Z' });
  assert.equal(site.stored(), undefined);
  assert.match(site.out.at(-1), /attendee and order data of this conference on 2028-03-12 at the earliest, after two emails to every Owner/);
  await site.run(['--conference', '--off'], '2027-02-02T00:00:00.000Z');
  assert.deepEqual(site.db.read('config', 'event'), { ...event, conferenceDeletionSince: null });
  assert.deepEqual((await site.rows()).map(({ action }) => action), ['set-conference-deletion', 'set-conference-deletion']);
  await site.run(['--conference', '--on'], '2027-06-01T00:00:00.000Z');
  assert.match(site.out.at(-1), /deletes nothing of this conference, because it ended on 2027-03-12/);
});

test('on goes on with a deletion that began, and only with that one', async () => {
  const site = setup();
  const end = '2027-03-13T05:00:00.000Z';
  await site.db.collection('config').doc('event').set({ timezone: 'America/New_York', days: [{ date: '2027-03-12' }], conferenceDeletionSince: '2027-01-01T00:00:00.000Z' });
  const record = site.db.collection('retention_notices').doc('_conference');
  await record.set({ endsAt: end, startedAt: '2028-03-12T05:00:00.000Z' });
  await site.run(['--conference', '--off'], '2028-03-12T06:00:00.000Z');
  assert.match(site.out.at(-1), /A deletion began and is not finished/);
  await site.run(['--conference', '--on'], '2028-03-12T07:00:00.000Z');
  assert.equal(site.db.read('config', 'event').conferenceDeletionSince, end);
  await site.run(['--conference', '--off'], '2028-03-12T08:00:00.000Z');
  await record.update({ deletedAt: '2028-03-12T09:00:00.000Z' });
  await site.run(['--conference', '--on'], '2028-03-12T10:00:00.000Z');
  assert.equal(site.db.read('config', 'event').conferenceDeletionSince, '2028-03-12T10:00:00.000Z');
});

test('a site that held two events deletes nothing until --both-events', async () => {
  const site = setup();
  const event = site.db.collection('config').doc('event');
  await assert.doesNotReject(event.set({ timezone: 'America/New_York', days: [{ date: '2027-03-12' }] }));
  // On after the end: the end is noted, so later days are seen as a second event.
  await site.run(['--conference', '--on'], '2027-06-01T00:00:00.000Z');
  assert.deepEqual(site.db.read('retention_notices', '_ended'), { endsAt: '2027-03-13T05:00:00.000Z' });
  await event.update({ days: [{ date: '2028-03-10' }] });
  await site.run(['--conference', '--on'], '2027-06-02T00:00:00.000Z');
  assert.match(site.out.at(-1), /deletes nothing by itself, because this site held two events/);
  await site.run(['--conference', '--on', '--both-events'], '2027-06-03T00:00:00.000Z');
  assert.match(site.out.at(-1), /on 2029-03-11 at the earliest/);
  assert.equal(site.db.read('retention_notices', '_ended'), undefined);
  assert.equal(site.db.read('config', 'event').conferenceDeletionSince, '2027-06-01T00:00:00.000Z');
  assert.equal((await site.rows()).filter(({ details }) => details.bothEvents).length, 1);
  assert.match(readArgs(['--actor', ACTOR, '--both-events', '--on']).message, /goes with --conference --on/);
});
