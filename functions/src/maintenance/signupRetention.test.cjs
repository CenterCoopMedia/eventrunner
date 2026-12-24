'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { runSignupRetention, readWaiting } = require('./signupRetention.cjs');
const { createEmailCore } = require('../email/send.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const DAY = 86_400_000;
const ENDED = '2027-01-14T20:00:00.000Z';
const END = Date.parse(ENDED);
const due = (days) => END + (365 + days) * DAY;
const signup = (eventId, over = {}) => ({ eventId, name: 'Ada', email: 'ada@example.org', status: 'registered', submissions: ['k'], ...over });

function setup({ setting = { since: '2027-01-01T00:00:00.000Z' }, docs = {}, bootstrap = { adminEmails: ['Owner@example.org', 'help@example.net'], supportAdminEmails: ['help@example.net'] }, accept = () => true } = {}) {
  const db = makeFakeDb({
    ...(setting ? { 'config/retention': setting } : {}),
    'config/event': { name: 'Example site' },
    'cmsEvents/clinic': { title: 'Records clinic', endsAt: ENDED, timezone: 'America/New_York' },
    'event_signups/a': signup('clinic'),
    'event_signups/b': signup('clinic', { status: 'cancelled' }),
    'event_signups/other': signup('later'),
    'event_signup_totals/clinic': { registered: 1 },
    ...docs,
  });
  const sent = [];
  const config = {
    tierA: { publicUrl: 'https://events.example.org' }, bootstrap,
    event: { name: 'Example site', sender: { email: 'hello@example.org', name: 'Example' } },
  };
  const provider = { capabilities: {}, async send(message) {
    sent.push(message);
    return await accept(message) ? { status: 'sent', providerMessageId: 'm' } : { status: 'failed', providerStatus: 422, error: 'refused', providerMessageId: null };
  } };
  const log = { error() {}, warn() {}, info() {} };
  const { send } = createEmailCore({ db, provider, getConfig: async () => config, sleep: async () => {}, log });
  return {
    db, sent,
    run: (ms, over = {}) => runSignupRetention({ db, getConfig: async () => config, sendEmail: send, now: () => ms, deadlineMs: Infinity, log, ...over }),
    people: () => ['a', 'b'].filter((id) => db.read('event_signups', id)),
    record: () => db.read('retention_notices', 'clinic'),
  };
}

test('nothing happens on a site without the setting, or with one that is not whole', async () => {
  for (const setting of [null, {}, { since: null }, { since: 'soon' }]) {
    const site = setup({ setting });
    assert.deepEqual(await site.run(due(400)), { outcome: 'off' });
    assert.deepEqual([site.people(), site.sent.length, site.record()], [['a', 'b'], 0, undefined]);
  }
});

test('the Owners get two emails, then the sign-ups go and the count stays', async () => {
  const site = setup();
  await site.run(due(-31));
  assert.equal(site.sent.length, 0);
  await site.run(due(-30));
  await site.run(due(-30) + 3_600_000);
  assert.deepEqual(site.sent.map((message) => message.to?.email ?? message.to), ['owner@example.org'], 'an Owner and not the support address, once');
  assert.match(site.sent[0].subject, /^Sign-ups for Records clinic will be deleted on January 14, 2028$/);
  assert.match(site.sent[0].text, /https:\/\/events\.example\.org\/admin\/events\/clinic\/signups/);
  await site.run(due(-8));
  assert.equal(site.sent.length, 1);
  await site.run(due(-7));
  await site.run(due(0) - 1);
  assert.deepEqual([site.sent.length, site.people()], [2, ['a', 'b']]);
  await Promise.all([site.run(due(0)), site.run(due(0))]);
  await site.run(due(1));
  assert.deepEqual([site.sent.length, site.people()], [2, []]);
  assert.ok(site.db.read('event_signups', 'other'));
  assert.deepEqual([site.record().people, site.record().deletedAt], [1, new Date(due(0)).toISOString()]);
  assert.deepEqual(site.db.read('event_signup_totals', 'clinic'), { registered: 0 }, 'an event with a new date starts with every place free');
  const rows = (await site.db.collection('admin_logs').get()).docs.map((doc) => doc.data());
  assert.deepEqual(rows.map(({ action, details }) => [action, details]), [['delete-old-event-signups', { deleted: 2, people: 1 }]]);
});

test('an Owner who came after the emails gets one before the sign-ups go', async () => {
  const bootstrap = { adminEmails: ['owner@example.org'] };
  const site = setup({ bootstrap, docs: { 'config/bootstrap': bootstrap } });
  for (const day of [-30, -7]) await site.run(due(day));
  bootstrap.adminEmails.push('new@example.org');
  await site.db.collection('config').doc('bootstrap').set(bootstrap);
  await site.run(due(0));
  assert.deepEqual([site.sent.length, site.sent.at(-1).to?.email ?? site.sent.at(-1).to, site.people()], [3, 'new@example.org', ['a', 'b']]);
  await site.run(due(7));
  assert.deepEqual([site.sent.length, site.people()], [3, []]);
});

test('a late email moves the date and keeps the full notice of 30 and 7 days', async () => {
  const site = setup();
  await site.run(due(50));
  assert.match(site.sent[0].subject, /April 3, 2028$/);
  await site.run(due(72));
  assert.equal(site.sent.length, 1);
  await site.run(due(75));
  assert.match(site.sent[1].subject, /April 5, 2028$/);
  await site.run(due(81));
  assert.equal(site.people().length, 2);
  await site.run(due(82));
  assert.equal(site.people().length, 0);
});

test('no accepted email, no delete', async () => {
  let works = false;
  const refused = setup({ accept: () => works });
  await refused.run(due(0));
  await refused.run(due(0));
  assert.deepEqual([refused.sent.length, refused.record().firstNoticeAt], [1, undefined], 'one try a day');
  works = true;
  await refused.run(due(1));
  assert.ok(refused.record().firstNoticeAt);
  assert.equal(refused.people().length, 2);

  const nobody = setup({ bootstrap: { adminEmails: ['help@example.net'], supportAdminEmails: ['help@example.net'] } });
  for (const day of [0, 10, 20, 400]) await nobody.run(due(day));
  assert.deepEqual([nobody.sent.length, nobody.people()], [0, ['a', 'b']]);
});

test('a deletion that waits says so on the page and raises one alert, and both clear', async () => {
  let works = false;
  const bootstrap = { adminEmails: ['owner@example.org', 'second@example.org'] };
  const site = setup({ bootstrap, accept: (message) => works || (message.to?.email ?? message.to) !== 'second@example.org' });
  const waiting = () => readWaiting({ db: site.db, eventId: 'clinic', bootstrap });
  const alerts = async () => (await site.db.collection('system_errors').get()).docs.map((doc) => doc.data());
  assert.equal(await waiting(), null);
  for (const day of [-30, -29, -10]) await site.run(due(day));
  assert.deepEqual(await waiting(), { since: new Date(due(-30)).toISOString(), owners: ['second@example.org'] });
  const [alert, ...more] = await alerts();
  assert.deepEqual([more, alert.resolved, alert.alertedAt], [[], false, null]);
  assert.match(alert.message, /event clinic waits: the email to an Owner was not accepted/);
  assert.doesNotMatch(JSON.stringify(alert), /example\.org/);
  works = true;
  await site.run(due(-9));
  assert.equal(await waiting(), null);
  assert.deepEqual((await alerts()).map(({ resolved }) => resolved), [true]);

  const nobody = setup({ bootstrap: { adminEmails: [] } });
  await nobody.run(due(-30));
  assert.deepEqual(await readWaiting({ db: nobody.db, eventId: 'clinic', bootstrap: {} }), { since: new Date(due(-30)).toISOString(), owners: [] });
});

test('an alert closes when a failed pass works again, when staff empty the list, and when the switch goes off', async () => {
  const alerts = async ({ db }) => (await db.collection('system_errors').get()).docs.map((doc) => [doc.data().step, doc.data().resolved]);
  const site = setup();
  const unavailable = { getConfig: async () => { throw new Error('unavailable'); } };
  await site.run(due(-30), unavailable);
  assert.deepEqual(await alerts(site), [['failed', false]]);
  await site.run(due(-29));
  assert.deepEqual(await alerts(site), [['failed', true]]);
  await site.run(due(-6), unavailable);
  assert.deepEqual(await alerts(site), [['failed', false]], 'a later failure is open again');

  const emptied = setup({ accept: () => false });
  await emptied.run(due(-30));
  assert.deepEqual(await alerts(emptied), [['first', false]]);
  for (const id of emptied.db.ids('event_signups')) await emptied.db.collection('event_signups').doc(id).delete();
  await emptied.run(due(-29));
  assert.deepEqual([await alerts(emptied), emptied.record().waiting], [[['first', true]], undefined]);

  const off = setup({ accept: () => false });
  await off.run(due(-30));
  await off.db.collection('config').doc('retention').set({ since: null });
  await off.run(due(-29));
  assert.deepEqual(await alerts(off), [['first', true]]);
});

test('an event with a new date keeps one open alert, for that date', async () => {
  const site = setup({ accept: () => false });
  const alerts = async () => (await site.db.collection('system_errors').get()).docs.map((doc) => [doc.data().endsAt, doc.data().resolved]).sort();
  await site.run(due(-30));
  const event = site.db.read('cmsEvents', 'clinic');
  const moved = new Date(Date.parse(event.endsAt) - DAY).toISOString();
  await site.db.collection('cmsEvents').doc('clinic').set({ ...event, endsAt: moved });
  await site.run(due(-29));
  assert.deepEqual(await alerts(), [[moved, false], [event.endsAt, true]]);
});

test('a site closed as read-only still gets its emails and its deletion', async () => {
  const site = setup({ docs: { 'config/event': { name: 'Example site', historicalDemo: true } } });
  for (const day of [-30, -7, 0]) await site.run(due(day));
  assert.deepEqual([site.sent.length, site.people()], [2, []]);
});

test('a run that was cut off before it sent an email is not silent', async () => {
  const site = setup();
  const cutOff = { sendEmail: async (message) => {
    await site.db.collection('email_claims').doc(createHash('sha256').update(message.onceKey).digest('hex')).create({ onceKey: message.onceKey, createdAt: new Date(due(-30)) });
    throw new Error('cut off');
  } };
  await site.run(due(-30), cutOff);
  await site.run(due(-30) + 60_000);
  assert.equal(site.record(), undefined, 'the first run can still be sending');
  await site.run(due(-30) + 3_600_000);
  assert.deepEqual([site.sent.length, site.record().waiting], [0, { since: new Date(due(-30) + 3_600_000).toISOString() }]);
  await site.run(due(-29));
  assert.deepEqual([site.sent.length, Boolean(site.record().firstNoticeAt), site.record().waiting], [1, true, undefined]);
});

test('turning it off and on leaves an event that ended before alone, and nothing says that it waits', async () => {
  const bootstrap = { adminEmails: ['owner@example.org'] };
  const site = setup({ bootstrap, accept: () => false });
  await site.run(due(-30));
  const waiting = () => readWaiting({ db: site.db, eventId: 'clinic', bootstrap });
  assert.ok(await waiting());
  await site.db.collection('config').doc('retention').set({ since: new Date(due(-29)).toISOString() });
  assert.equal(await waiting(), null);
  await site.run(due(-29));
  assert.deepEqual((await site.db.collection('system_errors').get()).docs.map((doc) => doc.data().resolved), [true]);
});

test('two passes that each reached one Owner record both', async () => {
  const site = setup({
    bootstrap: { adminEmails: ['owner@example.org', 'second@example.org'] },
    // While the first pass waits for the provider, a second one starts and reaches the other Owner.
    accept: async (message) => {
      if ((message.to?.email ?? message.to) === 'owner@example.org') {
        await site.run(due(-30));
      }
      return true;
    },
  });
  await site.run(due(-30));
  assert.equal(site.sent.length, 2);
  assert.ok(site.record().firstNoticeAt);
  assert.deepEqual(site.record().told, []);
});

test('one Owner without an accepted email holds the delete, and the others are not emailed again', async () => {
  let works = false;
  const site = setup({
    bootstrap: { adminEmails: ['owner@example.org', 'second@example.org'] },
    accept: (message) => works || (message.to?.email ?? message.to) !== 'second@example.org',
  });
  const emails = () => site.sent.map((message) => message.to?.email ?? message.to);
  await site.run(due(-30));
  await site.run(due(-29));
  assert.deepEqual(emails(), ['owner@example.org', 'second@example.org', 'second@example.org']);
  await site.run(due(0));
  assert.deepEqual([site.record().firstNoticeAt, site.people().length], [undefined, 2]);
  works = true;
  await site.run(due(1));
  assert.ok(site.record().firstNoticeAt);
  works = false;
  await site.run(due(24));
  await site.run(due(400));
  assert.deepEqual([site.record().secondNoticeAt, site.people().length], [undefined, 2]);
  assert.equal(emails().filter((to) => to === 'owner@example.org').length, 2, 'one for each step');
  works = true;
  await site.run(due(401));
  await site.run(due(408));
  assert.equal(site.people().length, 0);
});

test('an event that ended before the setting is left alone, and one whose end moved starts again', async () => {
  const old = setup({ setting: { since: '2027-01-15T00:00:00.000Z' } });
  await old.run(due(400));
  assert.deepEqual([old.sent.length, old.people().length], [0, 2]);

  const moved = setup();
  await moved.run(due(-30));
  await moved.run(due(-7));
  await moved.db.collection('cmsEvents').doc('clinic').update({ endsAt: new Date(END + 90 * DAY).toISOString() });
  await moved.run(due(0));
  assert.deepEqual([moved.sent.length, moved.people().length], [2, 2]);
  await moved.run(due(60));
  assert.equal(moved.sent.length, 3);
});

test('turning it off stops a delete between two batches', async () => {
  const docs = Object.fromEntries(Array.from({ length: 450 }, (_, n) => [`event_signups/p${n}`, signup('clinic')]));
  const site = setup({ docs: { ...docs, 'event_signup_totals/clinic': { registered: 451 } } });
  await site.run(due(-30));
  await site.run(due(-7));
  const left = async () => (await site.db.collection('event_signups').where('eventId', '==', 'clinic').get()).size;
  const logged = async () => (await site.db.collection('admin_logs').get()).docs.map((doc) => doc.data().details.deleted).sort((a, b) => b - a);
  const { runTransaction } = site.db;
  let batches = 0;
  site.db.runTransaction = async (...args) => {
    const result = await runTransaction.apply(site.db, args);
    batches += 1;
    if (batches === 1) await site.db.collection('config').doc('retention').delete();
    return result;
  };
  await site.run(due(0));
  assert.deepEqual([await left(), site.record().deletedAt, await logged()], [252, undefined, [200]]);
  const total = () => site.db.read('event_signup_totals', 'clinic').registered;
  assert.equal(total() + site.record().people, 451);
  await site.db.collection('config').doc('retention').set({ since: '2027-01-01T00:00:00.000Z' });
  await site.run(due(1));
  assert.deepEqual([await left(), await logged()], [0, [200, 200, 52]]);
  assert.deepEqual([total(), site.record().people], [0, 451]);
});

test('an event nobody signed up for sends nothing', async () => {
  const site = setup({ docs: { 'cmsEvents/quiet': { title: 'Quiet', endsAt: ENDED, timezone: 'America/New_York' }, 'cmsEvents/clinic': { title: 'Ahead', endsAt: '2030-01-01T00:00:00.000Z' } } });
  await site.run(due(0));
  assert.deepEqual([site.sent.length, site.db.read('retention_notices', 'quiet')], [0, undefined]);
});

test('records left by a delete and old request limits go too', async () => {
  const at = due(0);
  const site = setup({ docs: {
    'event_signups/gone': { status: 'deleted', submissions: ['k'], deletedAt: new Date(at - 366 * DAY) },
    'event_signups/recent': { status: 'deleted', submissions: ['k'], deletedAt: new Date(at - 364 * DAY) },
    'event_signup_rate_limits/old': { requests: [1], updatedAt: new Date(at - 3 * DAY) },
    'event_signup_rate_limits/now': { requests: [1], updatedAt: new Date(at - DAY) },
  } });
  await site.run(at);
  const has = (path) => Boolean(site.db.read(...path.split('/')));
  assert.deepEqual(['event_signups/gone', 'event_signups/recent', 'event_signup_rate_limits/old', 'event_signup_rate_limits/now'].map(has), [false, true, false, true]);
});

test('a person who signs up again while the old records go is kept', async () => {
  const at = due(0);
  const site = setup({ docs: { 'event_signups/gone': { status: 'deleted', submissions: ['k'], deletedAt: new Date(at - 366 * DAY) } } });
  const { runTransaction } = site.db;
  site.db.runTransaction = (fn) => runTransaction.call(site.db, async (tx) => fn({
    ...tx,
    get: async (target) => {
      const found = await tx.get(target);
      // The new sign-up lands after the sweep read the old record.
      if (found.docs?.some(({ id }) => id === 'gone') && site.db.read('event_signups', 'gone').status === 'deleted') {
        await site.db.collection('event_signups').doc('gone').set(signup('later'));
      }
      return found;
    },
  }));
  await site.run(at);
  assert.equal(site.db.read('event_signups', 'gone')?.status, 'registered');
});
