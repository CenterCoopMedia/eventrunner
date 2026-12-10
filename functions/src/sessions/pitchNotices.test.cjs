'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSendSessionPitchNoticeHandler } = require('./pitchNotices.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const bootstrap = { adminEmails: ['operator@example.test'], staffEmails: ['staff@example.test'] };
const auth = { async verifyIdToken(token) {
  return { uid: token, email: `${token}@example.test`, email_verified: true };
} };

async function invoke(db, body, sent) {
  const res = { statusCode: null, body: null, headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await createSendSessionPitchNoticeHandler({
    db, auth, getConfig: async () => ({ bootstrap, event: { name: 'Run of Show' } }),
    sendEmail: async (message) => { sent.push(message); return { status: 'sent', providerMessageId: 'm1' }; },
    now: () => 1_800_000_000_000, log: { error() {}, warn() {}, info() {} },
  })({ method: 'POST', headers: { authorization: 'Bearer staff' }, body }, res);
  return res;
}

test('a decision email is sent only for the content its preview showed', async () => {
  const db = makeFakeDb({
    'config/bootstrap': bootstrap,
    'config/event': { name: 'Run of Show' },
    'session_pitches/p1': { status: 'accepted', reviewRevision: 2, email: 'pat@example.test', uid: 'u-pat', title: 'Local news at scale' },
  });
  const sent = [];
  const request = { id: 'p1', kind: 'decision', expectedStatus: 'accepted', expectedRevision: 2 };
  const preview = await invoke(db, { ...request, preview: true }, sent);
  assert.equal(preview.statusCode, 200, JSON.stringify(preview.body));
  const { settingsRevision, contentHash } = preview.body.preview;

  const unconfirmed = await invoke(db, { ...request, expectedSettingsRevision: settingsRevision }, sent);
  assert.equal(unconfirmed.statusCode, 409, JSON.stringify(unconfirmed.body));
  assert.equal(unconfirmed.body.error.code, 'stale-confirmation');
  const wrong = await invoke(db, { ...request, expectedSettingsRevision: settingsRevision, expectedContent: 'not-the-preview' }, sent);
  assert.equal(wrong.statusCode, 409);
  assert.equal(sent.length, 0);
  assert.equal((await db.collection('session_pitches').doc('p1').get()).data().notices?.accepted, undefined);

  const confirmed = await invoke(db, { ...request, expectedSettingsRevision: settingsRevision, expectedContent: contentHash }, sent);
  assert.notEqual(confirmed.statusCode, 409, JSON.stringify(confirmed.body));
  assert.equal(sent.length, 1);
});
