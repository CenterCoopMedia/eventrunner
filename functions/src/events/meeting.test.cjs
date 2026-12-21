'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSaveEventMeetingHandler } = require('./meeting.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const bootstrap = { adminEmails: ['operator@example.test'], staffEmails: ['staff@example.test'] };
const auth = { async verifyIdToken(token) {
  return { uid: token, email: `${token}@example.test`, email_verified: true };
} };
const LINK = 'https://meet.example.org/a?pwd=secret';
const eventDb = (extra = {}) => makeFakeDb({
  'config/bootstrap': bootstrap, 'cmsEvents_drafts/webinar': { title: 'Webinar' }, ...extra,
});

async function save(db, body, token = 'staff') {
  const res = { statusCode: null, body: null,
    set() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await createSaveEventMeetingHandler({
    db, auth, getConfig: async () => ({ bootstrap }), now: () => 1_800_000_000_000, log: { error() {} },
  })({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { eventId: 'webinar', expectedRevision: 0, ...body } }, res);
  return res;
}
const logs = async (db) => (await db.collection('admin_logs').get()).docs.map((doc) => doc.data());

test('staff save the link and notes, and the audit row does not hold them', async () => {
  const db = eventDb();
  const res = await save(db, { joinUrl: ` ${LINK} `, joinNotes: 'Passcode\r\n1234' });
  assert.deepEqual([res.statusCode, res.body], [200, { joinUrl: LINK, joinNotes: 'Passcode\n1234', revision: 1 }]);
  assert.equal(db.read('event_private', 'webinar').joinUrl, LINK);
  const rows = await logs(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].docPath, 'event_private/webinar');
  assert.doesNotMatch(JSON.stringify(rows), /secret|1234/);
});

test('the same save sent twice, in turn or at once, writes once', async () => {
  const db = eventDb();
  const both = await Promise.all([save(db, { joinUrl: LINK }), save(db, { joinUrl: LINK })]);
  const again = await save(db, { joinUrl: LINK });
  assert.deepEqual([...both, again].map((res) => [res.statusCode, res.body.revision]), [[200, 1], [200, 1], [200, 1]]);
  assert.equal((await logs(db)).length, 1);
});

test('an editor with an older revision cannot replace a newer link', async () => {
  const db = eventDb();
  await save(db, { joinUrl: LINK });
  const stale = await save(db, { joinUrl: 'https://meet.example.org/old' });
  assert.deepEqual([stale.statusCode, stale.body.error.code], [409, 'meeting-changed']);
  assert.equal(db.read('event_private', 'webinar').joinUrl, LINK);
  const cleared = await save(db, { joinUrl: '', expectedRevision: 1 });
  assert.deepEqual([cleared.statusCode, cleared.body.joinUrl, cleared.body.revision], [200, null, 2]);
});

test('a save needs staff, an event that exists and a safe link', async () => {
  const db = eventDb();
  assert.equal((await save(db, { joinUrl: LINK }, 'stranger')).statusCode, 403);
  assert.equal((await save(db, { joinUrl: LINK, eventId: 'gone' })).statusCode, 404);
  for (const body of [
    { joinUrl: 'javascript:alert(1)' }, { joinUrl: 7 }, { joinNotes: 'x'.repeat(1001) }, { eventId: 'a/b' }, { expectedRevision: -1 },
  ]) assert.equal((await save(db, body)).statusCode, 400, JSON.stringify(body));
  assert.equal(db.read('event_private', 'webinar'), undefined);
});
