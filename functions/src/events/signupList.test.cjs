'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createGetEventSignupsHandler, createExportEventSignupsHandler, createDeleteEventSignupHandler, createResendEventNoticeHandler,
} = require('./signupList.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const bootstrap = { adminEmails: ['operator@example.test'], staffEmails: ['staff@example.test'] };
const auth = { async verifyIdToken(token) {
  return { uid: token, email: `${token}@example.test`, email_verified: true };
} };
const [ADA, BO, CY] = ['a', 'b', 'c'].map((letter) => letter.repeat(64));
const person = (fields) => ({
  eventId: 'clinic', name: 'Ada', email: 'ada@example.org', status: 'registered', submissions: ['key-00000001'],
  cancelToken: 'secret-token', registeredAt: new Date('2027-01-02T10:00:00.000Z'), cancelledAt: null, noticeKey: 'n', told: 't', noticeTries: 0, ...fields,
});
const ALL = [createGetEventSignupsHandler, createExportEventSignupsHandler, createDeleteEventSignupHandler, createResendEventNoticeHandler];

function setup({ site } = {}) {
  const db = makeFakeDb({
    'config/bootstrap': bootstrap,
    [`event_signups/${ADA}`]: person(),
    [`event_signups/${BO}`]: person({
      name: '=HYPERLINK("x")', email: 'bo@example.org', status: 'cancelled',
      registeredAt: new Date('2027-01-01T10:00:00.000Z'), cancelledAt: new Date('2027-01-03T10:00:00.000Z'),
    }),
    [`event_signups/${CY}`]: person({ eventId: 'other', email: 'cy@example.org' }),
    'event_signup_totals/clinic': { registered: 1 }, 'event_signup_totals/other': { registered: 1 },
  });
  const call = async (create, body = {}, { token = 'staff', method = 'POST', from = db } = {}) => {
    const res = { statusCode: null, body: null, headers: {},
      set(name, value) { this.headers[name] = value; return this; },
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; return this; },
    };
    await create({ db: from, auth, getConfig: async () => ({ bootstrap, event: { timezone: site } }), now: () => Date.parse('2027-01-04T10:00:00.000Z'), log: { error() {} } })(
      { method, headers: { authorization: `Bearer ${token}` }, body: { eventId: 'clinic', signupId: ADA, ...body } }, res,
    );
    return res;
  };
  return { db, call, total: () => db.read('event_signup_totals', 'clinic').registered, logs: async () => (await db.collection('admin_logs').get()).docs.map((doc) => doc.data()) };
}

test('staff read one event’s sign-ups, oldest first, with no token or request key', async () => {
  const site = setup();
  const res = await site.call(createGetEventSignupsHandler);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.deepEqual(res.body, { cannotEmail: false, deletedAt: null, deletedPeople: null, waiting: null, signups: [
    { id: BO, name: '=HYPERLINK("x")', email: 'bo@example.org', status: 'cancelled', registeredAt: '2027-01-01T10:00:00.000Z', cancelledAt: '2027-01-03T10:00:00.000Z', notice: null },
    { id: ADA, name: 'Ada', email: 'ada@example.org', status: 'registered', registeredAt: '2027-01-02T10:00:00.000Z', cancelledAt: null, notice: null },
  ] });
});

test('nobody below staff can read, export or delete, and bad ids are refused', async () => {
  const site = setup();
  for (const create of ALL) {
    assert.equal((await site.call(create, {}, { token: 'visitor' })).statusCode, 403);
    assert.equal((await site.call(create, {}, { method: 'GET' })).statusCode, 405);
    assert.equal((await site.call(create, { eventId: 'A/b' })).statusCode, 400);
  }
  for (const signupId of [undefined, 'x', [ADA], `${ADA}/x`]) {
    for (const create of [createDeleteEventSignupHandler, createResendEventNoticeHandler]) assert.equal((await site.call(create, { signupId })).statusCode, 400);
  }
  assert.deepEqual([site.total(), (await site.logs()).length], [1, 0]);
});

test('the file has one line for each person, and a name cannot be a formula', async () => {
  const site = setup();
  const res = await site.call(createExportEventSignupsHandler);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.deepEqual([res.body.filename, res.body.rowCount], ['signups-clinic-2027-01-04.csv', 2]);
  assert.equal(res.body.csv, `\uFEFF${[
    '"Name","Email","Status","Signed up at (UTC)","Cancelled at (UTC)"',
    '"\'=HYPERLINK(""x"")","bo@example.org","Cancelled","2027-01-01 10:00:00","2027-01-03 10:00:00"',
    '"Ada","ada@example.org","Signed up","2027-01-02 10:00:00",""', '',
  ].join('\r\n')}`);
  const rows = await site.logs();
  assert.deepEqual([rows.length, rows[0].docPath, rows[0].details], [1, 'cmsEvents/clinic', { rowCount: 2 }]);
});

test('the file’s times are on the clock the page shows: the live event’s, the draft’s, then the site’s', async () => {
  const site = setup({ site: 'America/Chicago' });
  const header = async () => (await site.call(createExportEventSignupsHandler)).body.csv.split('\r\n')[0];
  assert.match(await header(), /"Signed up at \(America\/Chicago\)","Cancelled at \(America\/Chicago\)"/);
  await site.db.collection('cmsEvents_drafts').doc('clinic').set({ timezone: 'Europe/Paris' });
  assert.match(await header(), /\(Europe\/Paris\)/);
  await site.db.collection('cmsEvents').doc('clinic').set({ timezone: 'Pacific/Auckland' });
  const { csv } = (await site.call(createExportEventSignupsHandler)).body;
  assert.match(csv, /"Signed up at \(Pacific\/Auckland\)","Cancelled at \(Pacific\/Auckland\)"/);
  assert.match(csv, /"Cancelled","2027-01-01 23:00:00","2027-01-03 23:00:00"/);
});

test('no file leaves when its audit row cannot be written', async () => {
  const site = setup();
  const from = { ...site.db, collection: (name) => (name === 'admin_logs' ? { doc: () => ({ set: async () => { throw new Error('down'); } }) } : site.db.collection(name)) };
  const res = await site.call(createExportEventSignupsHandler, {}, { from });
  assert.equal(res.statusCode, 500);
  assert.doesNotMatch(JSON.stringify(res.body), /ada@/);
});

test('deleting a person gives the place back once, however often it is sent', async () => {
  const site = setup();
  const sent = await Promise.all([site.call(createDeleteEventSignupHandler), site.call(createDeleteEventSignupHandler)]);
  for (const res of [...sent, await site.call(createDeleteEventSignupHandler)]) assert.deepEqual([res.statusCode, res.body], [200, { ok: true }]);
  assert.equal(site.total(), 0);
  assert.deepEqual(site.db.read('event_signups', ADA), { status: 'deleted', submissions: ['key-00000001'], deletedAt: new Date('2027-01-04T10:00:00.000Z') }, 'no name, address or event stays');
  assert.deepEqual((await site.call(createGetEventSignupsHandler)).body.signups.map(({ id }) => id), [BO]);
  const rows = await site.logs();
  assert.deepEqual([rows.length, rows[0].action], [1, 'delete-event-signup']);
  assert.doesNotMatch(JSON.stringify(rows), /Ada|ada@/);
});

test('deleting a cancelled person or a person of another event does not change this event’s count', async () => {
  const site = setup();
  assert.equal((await site.call(createDeleteEventSignupHandler, { signupId: BO })).statusCode, 200);
  assert.equal(site.db.read('event_signups', BO).email, undefined);
  assert.equal((await site.call(createDeleteEventSignupHandler, { signupId: CY })).statusCode, 200);
  assert.ok(site.db.read('event_signups', CY));
  assert.equal(site.total(), 1);
});
