'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createReleaseEditHoldHandler } = require('./editHolds.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const HOLD = { uid: 'staff1', tab: 't1', instance: 'i1', since: 'then' };
const ASK = { uid: 'staff1', tab: 't2', instance: 'i2', at: 'now' };

function fakeAuth() {
  return {
    async verifyIdToken(token) {
      if (token === 'staff-token') return { uid: 'staff1', email: 'staff@example.org', email_verified: true };
      if (token === 'user-token') return { uid: 'user1', email: 'user@example.org', email_verified: true };
      throw new Error('bad token');
    },
  };
}

const req = ({ method = 'POST', token = 'staff-token', body = {} } = {}) => (
  { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body });

function res() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function setup(hold) {
  const db = makeFakeDb({
    'config/bootstrap': { adminEmails: [], staffEmails: ['staff@example.org'] },
    ...(hold ? { 'edit_holds/cmsContent__hero': hold } : {}),
  });
  const handler = createReleaseEditHoldHandler({ db, auth: fakeAuth(), getConfig: async () => ({}), log: { error() {} } });
  const send = async (body, options) => {
    const response = res();
    await handler(req({ ...options, body: { key: 'cmsContent/hero', tab: 't1', instance: 'i1', ...body } }), response);
    return response;
  };
  return { db, send, hold: () => db.read('edit_holds', 'cmsContent__hero') };
}

test('release ends only the hold that names the calling editor, and a repeat changes nothing', async () => {
  const other = setup({ ...HOLD, instance: 'other' });
  assert.deepEqual((await other.send({ action: 'release' })).body, { ok: true, result: 'none' });
  assert.equal(other.hold().instance, 'other');

  const { send, hold } = setup(HOLD);
  assert.deepEqual((await send({ action: 'release' })).body, { ok: true, result: 'released' });
  assert.equal(hold(), undefined);
  assert.deepEqual((await send({ action: 'release' })).body, { ok: true, result: 'none' });
});

test('release from an editor that only asked withdraws the ask and keeps the hold', async () => {
  const { send, hold } = setup({ ...HOLD, uid: 'staff2', ask: ASK, answer: 'keep' });
  const response = await send({ action: 'release', tab: 't2', instance: 'i2' });
  assert.deepEqual(response.body, { ok: true, result: 'withdrawn' });
  assert.deepEqual(hold(), { ...HOLD, uid: 'staff2' });
});

test('away and back mark and clear the holder, once each, and only for the holder', async () => {
  const { send, hold } = setup(HOLD);
  assert.equal((await send({ action: 'away', instance: 'i9' })).body.result, 'none');
  assert.equal((await send({ action: 'away' })).body.result, 'away');
  assert.deepEqual(hold(), { ...HOLD, away: true });
  assert.equal((await send({ action: 'away' })).body.result, 'none');
  assert.equal((await send({ action: 'back' })).body.result, 'back');
  assert.deepEqual(hold(), HOLD);
  assert.equal((await send({ action: 'back' })).body.result, 'none');
});

test('releaseEditHold refuses non-admins, other methods and malformed requests', async () => {
  const { send, hold } = setup(HOLD);
  assert.equal((await send({ action: 'release' }, { token: 'user-token' })).statusCode, 403);
  assert.equal((await send({ action: 'release' }, { token: null })).statusCode, 401);
  assert.equal((await send({ action: 'release' }, { method: 'GET' })).statusCode, 405);
  for (const bad of [{ key: 'hero' }, { key: 'a/b/c' }, { tab: '' }, { instance: 'x'.repeat(65) }, { action: 'take' }]) {
    assert.equal((await send({ action: 'release', ...bad })).statusCode, 400, JSON.stringify(bad));
  }
  assert.deepEqual(hold(), HOLD);
});
