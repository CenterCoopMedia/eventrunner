'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createSubmitSessionPitchHandler } = require('./pitches.cjs');

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function handlerWith(auth) {
  // The sign-in check runs before any read, so these tests need no store.
  return createSubmitSessionPitchHandler({ db: {}, auth, getConfig: async () => ({}), sendEmail: async () => ({}) });
}

test('a pitch with no bearer token is refused before any token check', async () => {
  const calls = [];
  const res = fakeRes();
  await handlerWith({ verifyIdToken: async (...args) => { calls.push(args); } })(
    { method: 'POST', headers: {}, body: {} },
    res,
  );
  assert.equal(res.statusCode, 401);
  assert.deepEqual(calls, []);
});

test('pitch intake checks revocation and refuses a token that fails it', async () => {
  const calls = [];
  const res = fakeRes();
  const auth = {
    verifyIdToken: async (...args) => {
      calls.push(args);
      throw new Error('auth/id-token-revoked');
    },
  };
  await handlerWith(auth)({ method: 'POST', headers: { authorization: 'Bearer t-1' }, body: {} }, res);
  assert.equal(res.statusCode, 401);
  assert.deepEqual(calls, [['t-1', true]]);
});

test('a verified sign-in without a verified email is refused', async () => {
  const res = fakeRes();
  const auth = { verifyIdToken: async () => ({ uid: 'u1', email: 'a@example.org', email_verified: false }) };
  await handlerWith(auth)({ method: 'POST', headers: { authorization: 'Bearer t-1' }, body: {} }, res);
  assert.equal(res.statusCode, 403);
});

// --- pitch call and form options: the values the editor opened ---------------

const { createUpdatePitchCallHandler, createUpdatePitchFormOptionsHandler } = require('./pitches.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

function operatorCall(factory, db) {
  const auth = { verifyIdToken: async () => ({ uid: 'op', email: 'operator@example.org', email_verified: true }) };
  const handler = factory({ db, auth, getConfig: async () => ({}), now: () => Date.parse('2026-12-01T12:00:00Z'), log: { error() {} } });
  return async (body) => {
    const res = fakeRes();
    await handler({ method: 'POST', headers: { authorization: 'Bearer op' }, body }, res);
    return res;
  };
}

function pitchDb(call) {
  return makeFakeDb({
    'config/bootstrap': { adminEmails: ['operator@example.org'], staffEmails: [] },
    'config/event': { historicalDemo: false },
    'config/pitch_call': call,
  });
}

test('two operators who edit the pitch call: different fields both saved, the same field refused, no expected as before', async () => {
  const opened = { enabled: false, closesAt: null, externalFormUrl: null };
  const db = pitchDb({ ...opened });
  const save = operatorCall(createUpdatePitchCallHandler, db);
  assert.equal((await save({ ...opened, enabled: true, expected: opened })).statusCode, 200);
  const saved = await save({ ...opened, externalFormUrl: 'https://forms.example.org/pitch', expected: opened });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.callUpdatedAt, db.read('config', 'pitch_call').callUpdatedAt.toISOString());
  assert.equal(db.read('config', 'pitch_call').enabled, true);
  assert.equal(db.read('config', 'pitch_call').externalFormUrl, 'https://forms.example.org/pitch');

  const refused = await save({ ...opened, externalFormUrl: 'https://other.example.org/pitch', expected: opened });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'edit-conflict');
  assert.deepEqual(refused.body.error.fields, ['externalFormUrl']);
  assert.equal(db.read('config', 'pitch_call').externalFormUrl, 'https://forms.example.org/pitch');

  assert.equal((await save({ ...opened })).statusCode, 200);
  assert.equal(db.read('config', 'pitch_call').enabled, false);
});

test('two operators who edit the pitch form options: different lists both saved, the same list refused', async () => {
  const opened = { formats: ['Panel'], lengths: [30], tracks: ['News'], maxCoPresenters: 3 };
  const db = pitchDb({ enabled: true, closesAt: null, formOptions: { ...opened } });
  const save = operatorCall(createUpdatePitchFormOptionsHandler, db);
  assert.equal((await save({ formOptions: { ...opened, formats: ['Panel', 'Workshop'] }, expected: opened })).statusCode, 200);
  const saved = await save({ formOptions: { ...opened, tracks: ['News', 'Data'] }, expected: opened });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.formOptionsUpdatedAt, db.read('config', 'pitch_call').formOptionsUpdatedAt.toISOString());
  assert.deepEqual(db.read('config', 'pitch_call').formOptions.formats, ['Panel', 'Workshop']);
  assert.deepEqual(db.read('config', 'pitch_call').formOptions.tracks, ['News', 'Data']);

  const refused = await save({ formOptions: { ...opened, formats: ['Talk'] }, expected: opened });
  assert.equal(refused.statusCode, 409);
  assert.deepEqual(refused.body.error.fields, ['formats']);
  // The refusal dates the lists' last save, which the editor's listener also
  // reads: the test clock's time, as stored.
  assert.equal(refused.body.error.updatedAt, '2026-12-01T12:00:00.000Z');
  assert.equal(db.read('config', 'pitch_call').formOptionsUpdatedAt.toISOString(), '2026-12-01T12:00:00.000Z');
  assert.deepEqual(db.read('config', 'pitch_call').formOptions.formats, ['Panel', 'Workshop']);

  const invalid = await save({ formOptions: { ...opened, tracks: ['News', 'news'], maxCoPresenters: 99 } });
  assert.equal(invalid.statusCode, 400);
  assert.match(invalid.body.error.message, /^tracks: "news" is listed twice\.; maxCoPresenters: a whole number /);

  assert.equal((await save({ formOptions: { ...opened, formats: ['Talk'] } })).statusCode, 200);
  assert.deepEqual(db.read('config', 'pitch_call').formOptions.formats, ['Talk']);
});

/** Run the first transaction attempt, change the stored call, then retry. */
function retryOnce(db, between) {
  const run = db.runTransaction.bind(db);
  const abort = new Error('retry');
  let first = true;
  db.runTransaction = async (fn) => {
    if (first) {
      first = false;
      await run(async (tx) => { await fn(tx); throw abort; }).catch((err) => { if (err !== abort) throw err; });
      await between();
    }
    return run(fn);
  };
}

test('a retried pitch save merges the request again, not the first attempt', async () => {
  const opened = { formats: ['Panel'], lengths: [30], tracks: ['News'], maxCoPresenters: 3 };
  const db = pitchDb({ enabled: true, closesAt: null, formOptions: { ...opened, formats: ['Workshop'] } });
  retryOnce(db, () => db.collection('config').doc('pitch_call').set({ formOptions: { ...opened, formats: ['Talk'] } }, { merge: true }));
  const save = operatorCall(createUpdatePitchFormOptionsHandler, db);
  const res = await save({ formOptions: { ...opened, tracks: ['Data'] }, expected: opened });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('config', 'pitch_call').formOptions.formats, ['Talk']);
  assert.deepEqual(db.read('config', 'pitch_call').formOptions.tracks, ['Data']);

  const callOpened = { enabled: false, closesAt: null, externalFormUrl: null };
  const callDb = pitchDb({ ...callOpened, enabled: true });
  retryOnce(callDb, () => callDb.collection('config').doc('pitch_call').set({ enabled: false }, { merge: true }));
  const saveCall = operatorCall(createUpdatePitchCallHandler, callDb);
  const answer = await saveCall({ ...callOpened, externalFormUrl: 'https://forms.example.org/pitch', expected: callOpened });
  assert.equal(answer.statusCode, 200);
  assert.equal(callDb.read('config', 'pitch_call').enabled, false);
});

test('a first pitch call save, opened with no stored call, writes enabled true instead of a conflict', async () => {
  const opened = { enabled: false, closesAt: null, externalFormUrl: null };
  const db = makeFakeDb({
    'config/bootstrap': { adminEmails: ['operator@example.org'], staffEmails: [] },
    'config/event': { historicalDemo: false },
  });
  const res = await operatorCall(createUpdatePitchCallHandler, db)({ ...opened, enabled: true, expected: opened });
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('config', 'pitch_call').enabled, true);
});

test('a pitch call save after the option lists created the document opens the call instead of a conflict', async () => {
  const db = makeFakeDb({
    'config/bootstrap': { adminEmails: ['operator@example.org'], staffEmails: [] },
    'config/event': { historicalDemo: false },
  });
  const formOptions = { formats: ['Panel'], lengths: [30], tracks: ['News'], maxCoPresenters: 3 };
  assert.equal((await operatorCall(createUpdatePitchFormOptionsHandler, db)({ formOptions })).statusCode, 200);
  assert.equal(db.read('config', 'pitch_call').enabled, undefined);

  const opened = { enabled: false, closesAt: null, externalFormUrl: null };
  const res = await operatorCall(createUpdatePitchCallHandler, db)({ ...opened, enabled: true, expected: opened });
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('config', 'pitch_call').enabled, true);
  assert.deepEqual(db.read('config', 'pitch_call').formOptions.formats, ['Panel']);
});

test('a Spanish pitch keeps the Spanish consent words when the site languages cannot be read (issue 2216)', async () => {
  const { createSubmitSessionPitchHandler } = require('./pitches.cjs');
  const { pitchConsentRecord } = require('shared/pitch');
  const at = Date.parse('2026-11-01T12:00:00Z');
  const send = async (getConfig, lang, submissionKey) => {
    const db = pitchDb({ enabled: true, closesAt: '2026-11-15T22:00:00.000Z', externalFormUrl: null });
    const auth = { verifyIdToken: async () => ({ uid: 'uid-ada', email: 'ada@example.org', email_verified: true }) };
    const handler = createSubmitSessionPitchHandler({ db, auth, getConfig, sendEmail: async () => ({}), now: () => at, log: { error() {}, warn() {} } });
    const res = fakeRes();
    await handler({ method: 'POST', headers: { authorization: 'Bearer ada' }, body: {
      title: 'Local reporting beyond the breaking news cycle',
      description: 'A practical session about durable local reporting partnerships.',
      leadName: 'Ada Quill', consent: true, submissionKey, lang,
    } }, res);
    return { res, consent: db.read('session_pitches', db.ids('session_pitches')[0])?.consent };
  };
  const failing = async () => { throw new Error('config unavailable'); };
  const spanish = await send(failing, 'es', 'key-es-0001');
  assert.equal(spanish.res.statusCode, 201);
  assert.deepEqual(spanish.consent, pitchConsentRecord('es', new Date(at)));
  // A site that offers only English stores English, whatever the request says.
  assert.equal((await send(async () => ({ event: { contentLanguages: { default: 'en', available: ['en'] } } }), 'es', 'key-es-0002')).consent.language, 'en');
  assert.equal((await send(async () => ({ event: { contentLanguages: { default: 'en', available: ['en', 'es'] } } }), 'es', 'key-es-0003')).consent.language, 'es');
});

test('the automatic receipt of a pitch from the Spanish form is in Spanish', async () => {
  const { createSubmitSessionPitchHandler } = require('./pitches.cjs');
  const at = Date.parse('2026-11-01T12:00:00Z');
  const receipt = async (lang, submissionKey) => {
    const db = pitchDb({ enabled: true, closesAt: '2026-11-15T22:00:00.000Z', externalFormUrl: null });
    const auth = { verifyIdToken: async () => ({ uid: 'uid-ada', email: 'ada@example.org', email_verified: true }) };
    const sent = [];
    const getConfig = async () => ({ event: { name: 'Example Summit', contentLanguages: { default: 'en', available: ['en', 'es'] } } });
    const sendEmail = async (message) => { sent.push(message); return { status: 'sent' }; };
    const handler = createSubmitSessionPitchHandler({ db, auth, getConfig, sendEmail, now: () => at, log: { error() {}, warn() {} } });
    await handler({ method: 'POST', headers: { authorization: 'Bearer ada' }, body: {
      title: 'Mapas', description: 'A practical session about durable local reporting partnerships.',
      leadName: 'Ada Quill', consent: true, submissionKey, lang,
    } }, fakeRes());
    return sent[0];
  };
  assert.equal((await receipt('es', 'key-rx-0001'))?.subject, 'Recibimos tu propuesta de sesión para Example Summit');
  assert.equal((await receipt('en', 'key-rx-0002'))?.subject, 'We received your session pitch for Example Summit');
});
