'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { createEmailCore } = require('../email/send.cjs');
const {
  countConference, formatConference, runConferenceRetention, createGetConferenceDeletionHandler,
} = require('./conferenceRetention.cjs');

const SITE = {
  'config/bootstrap': { adminEmails: ['owner@example.test'], staffEmails: ['Desk@example.test'] },
  'users/a': { email: 'ada@example.test', displayName: 'Ada Lin' },
  'users/b': { email: 'bo@example.test', displayName: 'Bo Reyes', speakerId: '' },
  'users/s': { email: 'cy@example.test', displayName: 'Cy Park', speakerId: 'cy-park' },
  'users/o': { email: 'Owner@example.test', displayName: 'Dee Osei' },
  'users/d': { email: 'desk@example.test', displayName: 'Eli Novak' },
  'ticket_orders/paid': { status: 'paid', purchaserEmail: 'ada@example.test', refunds: [], disputes: [{ status: 'lost' }] },
  'ticket_orders/refunding': { status: 'paid', purchaserEmail: 'bo@example.test', refunds: [{ status: 'pending' }] },
  'ticket_orders/disputed': { status: 'paid', purchaserEmail: 'cy@example.test', disputes: [{ status: 'under_review' }] },
  'ticket_orders/done': { status: 'paid', namesDeletedAt: '2027-10-21T00:00:00.000Z' },
  'tickets/1': { ticketClass: 'Student', status: 'valid', quantity: 1, firstName: 'Ada', lastName: 'Lin', email: 'ada@example.test' },
  'tickets/2': { ticketClass: 'General', status: 'valid', quantity: 3, firstName: 'Bo', email: 'bo@example.test' },
  'tickets/3': { ticketClass: 'General', status: 'refunded', quantity: 1, email: 'cy@example.test' },
  'tickets/4': { ticketClass: null, status: 'valid', quantity: 1, email: 'dee@example.test' },
};

test('the count says what goes, what stays and what waits, and changes nothing', async () => {
  const db = makeFakeDb(SITE);
  const counts = await countConference({ db });
  assert.deepEqual(counts, {
    accounts: { go: 2, staff: 2, speakers: 1 },
    orders: { go: 1, wait: 2, done: 1 },
    admissions: [
      { type: 'General', status: 'refunded', count: 1 },
      { type: 'General', status: 'valid', count: 3 },
      { type: 'No ticket type', status: 'valid', count: 1 },
      { type: 'Student', status: 'valid', count: 1 },
    ],
  });
  assert.deepEqual(db.writes, []);
});

test('the printed count holds no name and no address', async () => {
  const text = formatConference(await countConference({ db: makeFakeDb(SITE) })).join('\n');
  assert.match(text, /Accounts: 2 would go\. 2 would stay for people who run the site, and 1 for speakers\./);
  assert.match(text, /goes by the address on each profile/);
  assert.match(text, /Admissions: 6 would go/);
  assert.doesNotMatch(text, /@|Ada|Lin|Reyes|Park|Osei|Novak/);
});

const DAY = 86_400_000;
// The midnight after the last event day, in New York.
const END = Date.parse('2027-03-13T05:00:00.000Z');
const due = (days) => END + (365 + days) * DAY;
const EVENT = {
  name: 'Example summit', timezone: 'America/New_York', days: [{ date: '2027-03-12' }, { date: '2027-03-11' }],
  sender: { email: 'hello@example.org', name: 'Example' }, conferenceDeletionSince: '2027-01-01T00:00:00.000Z',
};

function conference({ event = {}, accept = () => true, adminEmails = ['owner@example.org', 'second@example.org'] } = {}) {
  const bootstrap = { adminEmails };
  const stored = { ...EVENT, ...event };
  const db = makeFakeDb({ ...SITE, 'config/event': stored, 'config/bootstrap': bootstrap });
  const sent = [];
  const config = { tierA: { publicUrl: 'https://summit.example.org' }, bootstrap, event: stored };
  const provider = { capabilities: {}, async send(message) {
    sent.push(message);
    return accept(message) ? { status: 'sent', providerMessageId: 'm' } : { status: 'failed', providerStatus: 422, error: 'refused', providerMessageId: null };
  } };
  const log = { error() {}, warn() {}, info() {} };
  const { send } = createEmailCore({ db, provider, getConfig: async () => config, sleep: async () => {}, log });
  const auth = { verifyIdToken: async (email) => ({ uid: 'u', email, email_verified: true }) };
  const status = createGetConferenceDeletionHandler({ db, auth, getConfig: async () => config, log });
  return {
    db, sent,
    run: (ms) => runConferenceRetention({ db, getConfig: async () => config, sendEmail: send, now: () => ms, log }),
    record: () => db.read('retention_notices', '_conference'),
    alerts: async () => (await db.collection('system_errors').get()).docs.map((doc) => doc.data()),
    async status(email = 'owner@example.org') {
      const res = { set() { return res; }, status(code) { res.code = code; return res; }, json(body) { res.body = body; return res; } };
      await status({ method: 'POST', headers: { authorization: `Bearer ${email}` }, body: {} }, res);
      return res.code === 200 ? res.body : res.code;
    },
  };
}

test('a conference is off until its setting is there, and one that ended before stays alone', async () => {
  for (const event of [{ conferenceDeletionSince: undefined }, { conferenceDeletionSince: 'soon' }, { conferenceDeletionSince: '2027-03-14T00:00:00.000Z' }, { days: [] }]) {
    const site = conference({ event });
    await site.run(due(-30));
    await site.run(due(400));
    assert.deepEqual([site.sent.length, site.record(), await site.status()], [0, undefined, { deleteAfter: null, waiting: null, deleted: null }]);
  }
});

test('every Owner gets two emails with the date that the job uses, and nothing goes before it', async () => {
  const site = conference({ event: { historicalDemo: true } });
  await site.run(due(-31));
  assert.equal(site.sent.length, 0);
  assert.deepEqual(await site.status(), { deleteAfter: new Date(due(0)).toISOString(), waiting: null, deleted: null });
  await site.run(due(-30));
  await site.run(due(-30) + 3_600_000);
  assert.deepEqual(site.sent.map((message) => message.to?.email ?? message.to), ['owner@example.org', 'second@example.org']);
  assert.equal(site.sent[0].subject, 'Attendee and order data for Example summit will be deleted on March 12, 2028');
  assert.match(site.sent[0].text, /https:\/\/summit\.example\.org\/admin\/data-export/);
  await site.run(due(-3));
  assert.equal(site.sent.length, 4);
  assert.match(site.sent[2].subject, /March 16, 2028$/, 'four days late, so the date moves and the notice stays seven days');
  assert.equal((await site.status()).deleteAfter, new Date(due(4)).toISOString());
  await site.run(due(4) - 1);
  assert.deepEqual([site.sent.length, site.db.ids('users').length, site.db.ids('ticket_orders').length], [4, 5, 4]);
});

test('an Owner whose email is refused is named on the page and raises one alert, and both clear', async () => {
  let works = false;
  const site = conference({ accept: (message) => works || (message.to?.email ?? message.to) !== 'second@example.org' });
  for (const day of [-30, -29]) await site.run(due(day));
  assert.deepEqual((await site.status()).waiting, { since: new Date(due(-30)).toISOString(), owners: ['second@example.org'] });
  const [alert, ...more] = await site.alerts();
  assert.deepEqual([more, alert.resolved, alert.alertedAt], [[], false, null]);
  assert.match(alert.message, /^The deletion of the attendee and order data waits: the email to an Owner was not accepted/);
  assert.doesNotMatch(JSON.stringify(alert), /example\.org/);
  works = true;
  await site.run(due(-28));
  assert.deepEqual([(await site.status()).waiting, (await site.alerts()).map(({ resolved }) => resolved)], [null, [true]]);
});

test('a last day that moves before the event ended starts again', async () => {
  const site = conference();
  await site.run(END - DAY);
  await site.db.collection('config').doc('event').set({ ...EVENT, days: [{ date: '2028-03-10' }] });
  await site.run(END + DAY);
  assert.deepEqual([await site.alerts(), (await site.status()).deleteAfter.slice(0, 10)], [[], '2029-03-11']);
});

test('a site that held two events emails nobody, deletes nothing and raises one alert', async () => {
  const site = conference({ accept: () => false, event: { conferenceDeletionSince: undefined } });
  // The first event ends with the switch off, and the days of the second one come later.
  await site.run(END);
  const second = { ...EVENT, days: [{ date: '2028-03-10' }] };
  await site.db.collection('config').doc('event').set(second);
  for (const day of [1, 2, 700, 800]) await site.run(due(day));
  assert.deepEqual([site.sent.length, site.record()], [0, undefined]);
  assert.deepEqual((await site.alerts()).map(({ step, resolved }) => [step, resolved]), [['two-events', false]]);
  assert.match((await site.alerts())[0].message, /held two events/);
  assert.deepEqual(await site.status(), { deleteAfter: null, waiting: { earlierEvent: true }, deleted: null });
  // The decision: scripts/set-data-retention.cjs --both-events takes the note away.
  await site.db.collection('retention_notices').doc('_ended').delete();
  await site.run(due(801));
  assert.equal(site.sent.length, 2);
  assert.deepEqual((await site.alerts()).filter(({ resolved }) => !resolved).map(({ step }) => step), ['first']);
});

test('a second event after a finished deletion is not in doubt', async () => {
  const site = conference();
  await site.run(END);
  await site.db.collection('retention_notices').doc('_ended').delete();
  await site.db.collection('retention_notices').doc('_conference').set({ endsAt: new Date(END).toISOString(), deletedAt: new Date(due(0)).toISOString() });
  await site.run(due(1));
  await site.db.collection('config').doc('event').set({ ...EVENT, days: [{ date: '2029-03-09' }] });
  await site.run(due(2));
  assert.deepEqual([await site.alerts(), (await site.status()).deleteAfter.slice(0, 10)], [[], '2030-03-10']);
});

test('an Owner who came after the emails gets one, and the date moves', async () => {
  const adminEmails = ['owner@example.org', 'second@example.org'];
  let works = false;
  const site = conference({ adminEmails, accept: (message) => works || (message.to?.email ?? message.to) !== 'third@example.org' });
  for (const day of [-30, -7]) await site.run(due(day));
  assert.equal(site.sent.length, 4);
  // `adminEmails` is the list that the emails use, and the record is the one the job reads.
  adminEmails.push('third@example.org');
  await site.db.collection('config').doc('bootstrap').set({ adminEmails });
  await site.run(due(-1));
  assert.deepEqual((await site.status()).waiting, { since: new Date(due(-1)).toISOString(), owners: ['third@example.org'] });
  assert.deepEqual((await site.alerts()).map(({ step, resolved }) => [step, resolved]), [['second', false]]);
  works = true;
  await site.run(due(0));
  assert.deepEqual(site.sent.slice(4).map((message) => message.to?.email ?? message.to), ['third@example.org', 'third@example.org']);
  assert.match(site.sent.at(-1).subject, /March 19, 2028$/);
  assert.deepEqual(await site.status(), { deleteAfter: new Date(due(7)).toISOString(), waiting: null, deleted: null });
  await site.run(due(7) - 1);
  assert.deepEqual([site.sent.length, site.record().startedAt, (await site.alerts()).map(({ resolved }) => resolved)], [6, undefined, [true]]);
});

test('only staff read the date', async () => {
  assert.equal(await conference().status('visitor@example.org'), 403);
});

test('after the deletion began, staff read its numbers, also with the switch off', async () => {
  const site = conference();
  const counts = { accounts: { go: 2, staff: 2, speakers: 1 }, orders: { go: 1, wait: 2, done: 0 }, admissions: [] };
  const waiting = { since: '2028-03-12T05:00:00.000Z', orders: 2 };
  const record = site.db.collection('retention_notices').doc('_conference');
  await record.set({ endsAt: new Date(END).toISOString(), startedAt: waiting.since, counts, waiting });
  const deleted = { startedAt: waiting.since, finishedAt: null, counts };
  assert.deepEqual(await site.status(), { deleteAfter: new Date(due(0)).toISOString(), waiting, deleted });
  const { conferenceDeletionSince: _off, ...event } = EVENT;
  await site.db.collection('config').doc('event').set(event);
  assert.deepEqual(await site.status(), { deleteAfter: null, waiting: null, deleted });
});
