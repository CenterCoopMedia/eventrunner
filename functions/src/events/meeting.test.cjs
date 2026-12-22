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
  })({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { eventId: 'webinar', expectedRevision: null, ...body } }, res);
  return res;
}
const logs = async (db) => (await db.collection('admin_logs').get()).docs.map((doc) => doc.data());

test('staff save the link and notes, and the audit row does not hold them', async () => {
  const db = eventDb();
  const res = await save(db, { joinUrl: ` ${LINK} `, joinNotes: 'Passcode\r\n1234' });
  assert.deepEqual([res.statusCode, res.body], [200, { joinUrl: LINK, joinNotes: 'Passcode\n1234', revision: db.read('event_private', 'webinar').revision }]);
  assert.match(res.body.revision, /^[0-9a-f]{16}$/);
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
  const { revision } = db.read('event_private', 'webinar');
  assert.deepEqual([...both, again].map((res) => [res.statusCode, res.body.revision]), Array(3).fill([200, revision]));
  assert.equal((await logs(db)).length, 1);
});

test('an editor with an older revision cannot replace a newer link', async () => {
  const db = eventDb();
  const { revision } = (await save(db, { joinUrl: LINK })).body;
  const stale = await save(db, { joinUrl: 'https://meet.example.org/old' });
  assert.deepEqual([stale.statusCode, stale.body.error.code], [409, 'meeting-changed']);
  assert.equal(db.read('event_private', 'webinar').joinUrl, LINK);
  const cleared = await save(db, { joinUrl: '', expectedRevision: revision });
  assert.deepEqual([cleared.statusCode, cleared.body.joinUrl], [200, null]);
  assert.notEqual(cleared.body.revision, revision);
});

test('an editor left open on a deleted event cannot overwrite a new event at the same address', async () => {
  const db = eventDb();
  const { revision } = (await save(db, { joinUrl: LINK })).body;
  await db.collection('event_private').doc('webinar').delete();
  await save(db, { joinUrl: 'https://meet.example.org/new' });
  const stale = await save(db, { joinUrl: 'https://meet.example.org/old', expectedRevision: revision });
  assert.equal(stale.statusCode, 409);
  assert.equal(db.read('event_private', 'webinar').joinUrl, 'https://meet.example.org/new');
});

test('a save needs staff, an event that exists and a safe link', async () => {
  const db = eventDb();
  assert.equal((await save(db, { joinUrl: LINK }, 'stranger')).statusCode, 403);
  assert.equal((await save(db, { joinUrl: LINK, eventId: 'gone' })).statusCode, 404);
  for (const body of [
    { joinUrl: 'javascript:alert(1)' }, { joinUrl: 7 }, { joinNotes: 'x'.repeat(1001) }, { eventId: 'a/b' }, { expectedRevision: 1 }, { expectedRevision: { toString: null } },
  ]) assert.equal((await save(db, body)).statusCode, 400, JSON.stringify(body));
  assert.equal(db.read('event_private', 'webinar'), undefined);
});

test('a new link asks about the email when people are signed up, and stores the answer', async () => {
  const live = { title: 'Webinar', format: 'online', endsAt: '2028-01-01T00:00:00.000Z' };
  const db = eventDb({ 'cmsEvents/webinar': live, 'event_signup_totals/webinar': { registered: 24 } });
  const asked = await save(db, { joinUrl: LINK });
  assert.deepEqual([asked.statusCode, asked.body.error.code, asked.body.error.signups], [409, 'signup-email-choice', [{ eventId: 'webinar', count: 24 }]]);
  assert.match(asked.body.error.message, /^24 people signed up for Webinar\./);
  assert.equal(db.read('event_private', 'webinar'), undefined);
  assert.equal((await save(db, { joinUrl: LINK, emailSignups: 'no' })).statusCode, 400);

  const { revision } = (await save(db, { joinUrl: LINK, emailSignups: false })).body;
  assert.equal(db.read('event_private', 'webinar').quietLink, true);
  await db.collection('event_private').doc('webinar').update({ quietEvent: 'cancelled' });
  const notes = await save(db, { joinUrl: LINK, joinNotes: 'Passcode 9', expectedRevision: revision });
  assert.equal(notes.statusCode, 200, 'notes are text, so they send nothing and ask nothing');
  assert.deepEqual([db.read('event_private', 'webinar').quietLink, db.read('event_private', 'webinar').quietEvent], [true, 'cancelled']);
  await save(db, { joinUrl: `${LINK}2`, expectedRevision: notes.body.revision, emailSignups: true });
  assert.equal(db.read('event_private', 'webinar').quietLink, false);
});

test('a link that nobody gets an email about needs no answer', async () => {
  const live = { title: 'Webinar', format: 'online', endsAt: '2028-01-01T00:00:00.000Z' };
  for (const [event, registered] of [[live, 0], [{ ...live, cancelled: true }, 3], [{ ...live, format: 'in_person' }, 3], [{ ...live, endsAt: '2020-01-01T00:00:00.000Z' }, 3]]) {
    const db = eventDb({ 'cmsEvents/webinar': event, 'event_signup_totals/webinar': { registered } });
    assert.equal((await save(db, { joinUrl: LINK })).statusCode, 200);
  }
});
