// Session pitch API and rules boundaries against the real Firestore emulator.
// Authentication is the only mock: Firebase ID-token verification is an
// external boundary, while every transaction and rules decision is real.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { Timestamp, getFirestore } from 'firebase-admin/firestore';
import { doc, getDoc, setDoc } from 'firebase/firestore';

const require = createRequire(import.meta.url);
const {
  createSubmitSessionPitchHandler,
  createUpdatePitchCallHandler,
  createUpdatePitchFormOptionsHandler,
  createEditSessionPitchHandler,
  createReviewSessionPitchHandler,
  internals: {
    MAX_DESCRIPTION_LENGTH,
    RATE_LIMIT_MAX,
    RATE_LIMIT_WINDOW_MS,
  },
} = require('../functions/src/sessions/pitches.cjs');

const PROJECT_ID = 'demo-run-of-show';
const OPERATOR_EMAIL = 'pitch-operator@example.test';
const STAFF_EMAIL = 'pitch-staff@example.test';
const SUBMITTER_EMAIL = 'pitch-submitter@example.test';
const T0 = Date.parse('2026-10-05T16:00:00.000Z');
const CALL_UPDATED_AT = new Date(T0).toISOString();
const CLOSES_AT = '2026-11-15T22:00:00.000Z';
const KEY = 'pitch-key-000001';
const PITCH_ID = createHash('sha256').update(`submitter-1\0${KEY}`).digest('hex');
const RATE_LIMIT_ID = createHash('sha256').update('submitter-1').digest('hex');
const QUIET = { error() {}, warn() {}, info() {} };

const TOKENS = {
  operator: { uid: 'operator-1', email: OPERATOR_EMAIL, email_verified: true },
  staff: { uid: 'staff-1', email: STAFF_EMAIL, email_verified: true },
  submitter: { uid: 'submitter-1', email: ` ${SUBMITTER_EMAIL.toUpperCase()} `, email_verified: true },
  other: { uid: 'submitter-2', email: 'pitch-other@example.test', email_verified: true },
  unverified: { uid: 'submitter-3', email: 'pitch-unverified@example.test', email_verified: false },
};

const auth = {
  revocationChecks: [],
  async verifyIdToken(token, checkRevoked = false) {
    auth.revocationChecks.push(checkRevoked);
    if (token === 'deleted') throw new Error('deleted account');
    if (!TOKENS[token]) throw new Error('invalid token');
    return TOKENS[token];
  },
};

let testEnv;
let adminApp;
let db;

function makeRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    set(name, value) { res.headers[name] = value; return res; },
    status(code) { res.statusCode = code; return res; },
    json(payload) { res.body = payload; return res; },
  };
  return res;
}

function request(token, body, method = 'POST') {
  return {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body,
  };
}

function pitch(overrides = {}) {
  return {
    title: 'Local reporting beyond the breaking news cycle',
    description: 'A practical session about durable local reporting partnerships.',
    organization: 'Example newsroom',
    format: 'Panel',
    leadName: 'Pat Submitter',
    submissionKey: KEY,
    consent: true,
    ...overrides,
  };
}

async function call(create, token, body, options = {}) {
  const res = makeRes();
  await create({
    db,
    auth,
    getConfig: async () => { throw new Error('the live db path must be used'); },
    now: options.now ?? (() => T0),
    log: QUIET,
  })(request(token, body, options.method), res);
  return res;
}

async function submit(body = pitch(), token = 'submitter', now = () => T0) {
  return call(createSubmitSessionPitchHandler, token, body, { now });
}

async function updateCall(body, token = 'operator', now = () => T0) {
  return call(createUpdatePitchCallHandler, token, body, { now });
}

async function updateOptions(body, token = 'operator', now = () => T0) {
  return call(createUpdatePitchFormOptionsHandler, token, body, { now });
}

async function editPitch(body, token = 'staff', now = () => T0 + 2000) {
  return call(createEditSessionPitchHandler, token, body, { now });
}

async function review(body, token = 'staff', now = () => T0 + 1000) {
  return call(createReviewSessionPitchHandler, token, body, { now });
}

async function seedBase({ pitchCall = null } = {}) {
  await db.collection('config').doc('bootstrap').set({
    adminEmails: [OPERATOR_EMAIL],
    staffEmails: [STAFF_EMAIL],
  });
  if (pitchCall) await db.collection('config').doc('pitch_call').set(pitchCall);
}

function operatorClient() {
  return testEnv.authenticatedContext('operator-1', {
    email: OPERATOR_EMAIL,
    email_verified: true,
  }).firestore();
}

function staffClient() {
  return testEnv.authenticatedContext('staff-1', {
    email: STAFF_EMAIL,
    email_verified: true,
  }).firestore();
}

function submitterClient() {
  return testEnv.authenticatedContext('submitter-1', {
    email: SUBMITTER_EMAIL,
    email_verified: true,
  }).firestore();
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
  adminApp = initializeApp({ projectId: PROJECT_ID }, `session-pitches-${process.pid}`);
  db = getFirestore(adminApp);
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  auth.revocationChecks.length = 0;
  await seedBase();
});

afterAll(async () => {
  await testEnv?.cleanup();
  if (adminApp) await deleteApp(adminApp);
});

describe('pitch call configuration', () => {
  it('is closed by default and refuses a new pitch when the document is absent or malformed', async () => {
    expect((await submit()).statusCode).toBe(404);

    for (const value of [
      { enabled: false, closesAt: CLOSES_AT },
      { enabled: true, closesAt: 'not-a-date' },
      { enabled: true, closesAt: '2026-02-30T12:00:00Z' },
      { enabled: true, closesAt: new Date(T0 - 1).toISOString() },
    ]) {
      await db.collection('config').doc('pitch_call').set(value);
      expect((await submit()).statusCode).toBe(404);
    }
    expect((await db.collection('session_pitches').get()).empty).toBe(true);
  });

  it('lets only an operator update the public actor-free configuration and audits that write', async () => {
    expect((await updateCall({ enabled: true, closesAt: CLOSES_AT }, 'staff')).statusCode).toBe(403);
    expect((await updateCall({ enabled: true, closesAt: '2026-02-30T12:00:00Z' })).statusCode).toBe(400);

    const response = await updateCall({
      enabled: true,
      closesAt: '2026-11-15T17:00:00-05:00',
      updatedBy: 'forged@example.test',
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ enabled: true, closesAt: CLOSES_AT, externalFormUrl: null, callUpdatedAt: CALL_UPDATED_AT });

    const stored = (await db.collection('config').doc('pitch_call').get()).data();
    expect(stored).toEqual({ enabled: true, closesAt: CLOSES_AT, externalFormUrl: null, callUpdatedAt: Timestamp.fromMillis(T0) });
    expect(Object.keys(stored).sort()).toEqual(['callUpdatedAt', 'closesAt', 'enabled', 'externalFormUrl']);

    const logs = await db.collection('admin_logs').where('action', '==', 'updatePitchCall').get();
    expect(logs.size).toBe(1);
    expect(logs.docs[0].data().email).toBe(OPERATOR_EMAIL);

    await assertSucceeds(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'config/pitch_call')));
    await assertFails(setDoc(doc(operatorClient(), 'config/pitch_call'), { enabled: false, closesAt: CLOSES_AT }));
  });
});

describe('pitch call with no deadline', () => {
  it('saves and reads back "open until I close it" as a null deadline, and audits it', async () => {
    const response = await updateCall({ enabled: true, closesAt: null, externalFormUrl: null });
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ enabled: true, closesAt: null, externalFormUrl: null, callUpdatedAt: CALL_UPDATED_AT });
    const stored = (await db.collection('config').doc('pitch_call').get()).data();
    expect(stored).toEqual({ enabled: true, closesAt: null, externalFormUrl: null, callUpdatedAt: Timestamp.fromMillis(T0) });
    const logs = await db.collection('admin_logs').where('action', '==', 'updatePitchCall').get();
    expect(logs.size).toBe(1);
    expect(logs.docs[0].data().details).toEqual({ enabled: true, closesAt: null, externalFormUrl: null });
    await assertSucceeds(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'config/pitch_call')));
  });

  it('refuses a missing or blank deadline: only an explicit null means no deadline', async () => {
    for (const body of [{ enabled: true }, { enabled: true, closesAt: '' }, { enabled: true, closesAt: '  ' }, { enabled: true, closesAt: 0 }]) {
      const refused = await updateCall(body);
      expect(refused.statusCode).toBe(400);
      expect(refused.body.error.message).toMatch(/^closesAt:/);
    }
    expect((await db.collection('config').doc('pitch_call').get()).exists).toBe(false);
  });

  it('accepts pitches while open with no deadline and refuses them after staff close the call', async () => {
    await updateCall({ enabled: true, closesAt: null, externalFormUrl: null });
    // Years later, with no deadline, the call is still open.
    expect((await submit(pitch(), 'submitter', () => T0 + 10 * 365 * 24 * 60 * 60 * 1000)).statusCode).toBe(201);

    const closed = await updateCall({ enabled: false, closesAt: null, externalFormUrl: null });
    expect(closed.body).toEqual({ enabled: false, closesAt: null, externalFormUrl: null, callUpdatedAt: CALL_UPDATED_AT });
    const refused = await submit(pitch({ submissionKey: 'pitch-key-000002' }));
    expect(refused.statusCode).toBe(404);
    expect((await db.collection('session_pitches').get()).size).toBe(1);
  });

  it('treats an open call with no closesAt field at all as closed', async () => {
    await db.collection('config').doc('pitch_call').set({ enabled: true, externalFormUrl: null });
    expect((await submit()).statusCode).toBe(404);
  });

  it('keeps native intake closed when an external form takes pitches with no deadline', async () => {
    const saved = await updateCall({ enabled: true, closesAt: null, externalFormUrl: 'https://airtable.com/appExample/shrExample' });
    expect(saved.body).toEqual({
      enabled: true, closesAt: null, externalFormUrl: 'https://airtable.com/appExample/shrExample', callUpdatedAt: CALL_UPDATED_AT,
    });
    expect((await submit()).statusCode).toBe(404);
  });
});

describe('external pitch form', () => {
  const FORM = 'https://airtable.com/appExample/shrExample';

  it('stores only a canonical https form address and audits it', async () => {
    for (const externalFormUrl of ['http://airtable.com/shr', 'javascript:alert(1)', '/pitch', 7, `https://airtable.com/${'a'.repeat(2048)}`]) {
      const refused = await updateCall({ enabled: true, closesAt: CLOSES_AT, externalFormUrl });
      expect(refused.statusCode).toBe(400);
      expect(refused.body.error.message).toMatch(/^externalFormUrl:/);
    }
    expect((await db.collection('config').doc('pitch_call').get()).exists).toBe(false);

    const saved = await updateCall({ enabled: true, closesAt: CLOSES_AT, externalFormUrl: ` ${FORM} ` });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toEqual({ enabled: true, closesAt: CLOSES_AT, externalFormUrl: FORM, callUpdatedAt: CALL_UPDATED_AT });
    expect((await db.collection('config').doc('pitch_call').get()).data().externalFormUrl).toBe(FORM);
    const logs = await db.collection('admin_logs').where('action', '==', 'updatePitchCall').get();
    expect(logs.docs[0].data().details.externalFormUrl).toBe(FORM);

    // An update that leaves the field out (an older admin tab, a script) keeps the stored form.
    const kept = await updateCall({ enabled: false, closesAt: CLOSES_AT });
    expect(kept.body).toEqual({ enabled: false, closesAt: CLOSES_AT, externalFormUrl: FORM, callUpdatedAt: CALL_UPDATED_AT });
    expect((await db.collection('config').doc('pitch_call').get()).data().externalFormUrl).toBe(FORM);

    for (const externalFormUrl of ['', '  ', null]) {
      await updateCall({ enabled: true, closesAt: CLOSES_AT, externalFormUrl: FORM });
      const cleared = await updateCall({ enabled: true, closesAt: CLOSES_AT, externalFormUrl });
      expect(cleared.body.externalFormUrl).toBeNull();
      expect((await db.collection('config').doc('pitch_call').get()).data().externalFormUrl).toBeNull();
    }
  });

  it('keeps an invalid stored form out of a call updated without the field', async () => {
    await db.collection('config').doc('pitch_call').set({ enabled: true, closesAt: CLOSES_AT, externalFormUrl: 'http://airtable.com/shr' });
    const response = await updateCall({ enabled: true, closesAt: CLOSES_AT });
    expect(response.body.externalFormUrl).toBeNull();
  });

  it('acknowledges a retry of a pitch stored before the call moved to an external form', async () => {
    await db.collection('config').doc('pitch_call').set({ enabled: true, closesAt: CLOSES_AT, externalFormUrl: null });
    expect((await submit()).statusCode).toBe(201);
    await db.collection('config').doc('pitch_call').set({ enabled: true, closesAt: CLOSES_AT, externalFormUrl: FORM });
    expect((await submit()).statusCode).toBe(201);
    expect((await submit(pitch({ submissionKey: 'pitch-key-000002' }))).statusCode).toBe(404);
    expect((await db.collection('session_pitches').get()).size).toBe(1);
  });

  it('refuses a native pitch while the call sends people to an external form', async () => {
    await db.collection('config').doc('pitch_call').set({ enabled: true, closesAt: CLOSES_AT, externalFormUrl: FORM });
    const response = await submit();
    expect(response.statusCode).toBe(404);
    expect((await db.collection('session_pitches').get()).empty).toBe(true);

    await db.collection('config').doc('pitch_call').set({ enabled: true, closesAt: CLOSES_AT, externalFormUrl: null });
    expect((await submit()).statusCode).toBe(201);
  });
});

describe('pitch submission', () => {
  beforeEach(async () => {
    await db.collection('config').doc('pitch_call').set({ enabled: true, closesAt: CLOSES_AT });
  });

  it('requires a verified sign-in and bounded required input', async () => {
    expect((await submit(pitch(), null)).statusCode).toBe(401);
    expect((await submit(pitch(), 'invalid')).statusCode).toBe(401);
    expect((await submit(pitch(), 'deleted')).statusCode).toBe(401);
    expect((await submit(pitch(), 'unverified')).statusCode).toBe(403);
    expect(auth.revocationChecks.every((value) => value === true)).toBe(true);

    for (const body of [
      pitch({ title: '  ' }),
      pitch({ description: null }),
      pitch({ description: 'x'.repeat(MAX_DESCRIPTION_LENGTH + 1) }),
      pitch({ organization: { name: 'Example' } }),
      pitch({ format: ['Panel'] }),
      pitch({ submissionKey: 'short' }),
      pitch({ consent: undefined }),
      pitch({ consent: false }),
      pitch({ consent: 'true' }),
    ]) {
      expect((await submit(body)).statusCode).toBe(400);
    }
    expect((await db.collection('session_pitches').get()).empty).toBe(true);
    expect((await db.collection('session_pitch_rate_limits').get()).empty).toBe(true);
  });

  it('stores token identity without a ticket or user document and keeps the row private', async () => {
    expect((await db.collection('users').doc('submitter-1').get()).exists).toBe(false);
    expect((await db.collection('tickets').where('email', '==', SUBMITTER_EMAIL).get()).empty).toBe(true);

    const response = await submit(pitch({
      uid: 'forged-uid',
      email: 'forged@example.test',
      status: 'accepted',
      privateNotes: 'forged note',
    }));
    expect(response.statusCode).toBe(201);
    expect(response.body).toEqual({ id: PITCH_ID, ok: true });

    const stored = (await db.collection('session_pitches').doc(PITCH_ID).get()).data();
    expect(stored).toMatchObject({
      title: pitch().title,
      description: pitch().description,
      organization: 'Example newsroom',
      format: 'Panel',
      uid: 'submitter-1',
      email: SUBMITTER_EMAIL,
      status: 'new',
      reviewRevision: 0,
      privateNotes: null,
      reviewedAt: null,
      reviewedBy: null,
      consent: { version: 'session-pitch-review-v1' },
    });
    expect((await db.collection('session_pitch_rate_limits').doc(RATE_LIMIT_ID).get()).data().requests).toEqual([T0]);

    await assertFails(getDoc(doc(submitterClient(), `session_pitches/${PITCH_ID}`)));
    await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), `session_pitches/${PITCH_ID}`)));
    await assertSucceeds(getDoc(doc(staffClient(), `session_pitches/${PITCH_ID}`)));
    await assertSucceeds(getDoc(doc(operatorClient(), `session_pitches/${PITCH_ID}`)));
    await assertFails(setDoc(doc(staffClient(), `session_pitches/${PITCH_ID}`), { status: 'accepted' }));
    await assertFails(getDoc(doc(operatorClient(), `session_pitch_rate_limits/${RATE_LIMIT_ID}`)));
  });

  it('keeps a previously imported Airtable pitch private and reviewable', async () => {
    const address = 'session_pitches/imported-example';
    await db.doc(address).set({ title: 'Imported talk', source: 'airtable', uid: null,
      email: 'presenter@example.test', status: 'new', reviewRevision: 0 });
    await assertSucceeds(getDoc(doc(staffClient(), address)));
    await assertSucceeds(getDoc(doc(operatorClient(), address)));
    await assertFails(getDoc(doc(submitterClient(), address)));
    await assertFails(setDoc(doc(staffClient(), address), { status: 'accepted' }));
  });

  it('replays the same account key, conflicts on changed payload, and isolates another account using the same key', async () => {
    expect((await submit()).statusCode).toBe(201);
    expect((await submit(pitch({
      title: ` ${pitch().title} `,
      description: ` ${pitch().description} `,
      organization: ' Example newsroom ',
      format: ' Panel ',
    }), 'submitter', () => T0 + 1000)).statusCode).toBe(201);

    expect((await submit(pitch({ description: 'Changed on retry.' }))).statusCode).toBe(409);
    const other = await submit(pitch(), 'other');
    expect(other.statusCode).toBe(201);
    expect(other.body.id).not.toBe(PITCH_ID);
    expect((await db.collection('session_pitches').get()).size).toBe(2);
    expect((await db.collection('session_pitch_rate_limits').doc(RATE_LIMIT_ID).get()).data().requests).toEqual([T0]);
  });

  it('accepts maximum-length Unicode and escaped fields within the bounded payload', async () => {
    for (const [index, text] of ['界', '\u0000'].entries()) {
      const fill = (max) => 'x' + text.repeat(max - 2) + 'x';
      const body = pitch({ title: fill(160), description: fill(5000), organization: fill(200), format: fill(120), submissionKey: `unicode-pitch-${index}` });
      expect((await submit(body)).statusCode).toBe(201);
    }
    expect((await db.collection('session_pitches').get()).size).toBe(2);
    expect((await submit(pitch({ padding: 'x'.repeat(96 * 1024) }))).statusCode).toBe(413);
  });

  it('records newly supplied consent on a legacy replay without changing review or rate-limit state', async () => {
    const { submissionKey: _key, consent: _consent, ...content } = pitch();
    await db.collection('session_pitches').doc(PITCH_ID).set({ ...content, uid: 'submitter-1', email: SUBMITTER_EMAIL, status: 'accepted', reviewRevision: 3, createdAt: new Date(T0), privateNotes: 'Keep the review.' });
    expect((await submit(pitch({ consent: false }))).statusCode).toBe(400);
    expect((await submit(pitch({ title: 'Different' }))).statusCode).toBe(409);
    expect((await db.collection('session_pitches').doc(PITCH_ID).get()).data().consent).toBeUndefined();
    await db.collection('config').doc('pitch_call').set({ enabled: false, closesAt: CLOSES_AT });
    expect((await submit(pitch(), 'submitter', () => T0 + 1000)).statusCode).toBe(201);
    const saved = (await db.collection('session_pitches').doc(PITCH_ID).get()).data();
    expect(saved.consent.version).toBe('session-pitch-review-v1');
    expect(saved.consent.at.toMillis()).toBe(T0 + 1000);
    expect(saved.createdAt.toMillis()).toBe(T0);
    expect(saved.status).toBe('accepted');
    expect(saved.reviewRevision).toBe(3);
    expect(saved.privateNotes).toBe('Keep the review.');
    expect((await db.collection('session_pitch_rate_limits').get()).empty).toBe(true);
    expect((await submit(pitch(), 'submitter', () => T0 + 2000)).statusCode).toBe(201);
    expect((await db.collection('session_pitches').doc(PITCH_ID).get()).data().consent.at.toMillis()).toBe(T0 + 1000);
  });

  it('concurrent retries create one pitch and spend one rate-limit slot', async () => {
    const responses = await Promise.all([submit(), submit()]);
    expect(responses.map((response) => response.statusCode)).toEqual([201, 201]);
    expect(new Set(responses.map((response) => response.body.id))).toEqual(new Set([PITCH_ID]));
    expect((await db.collection('session_pitches').get()).size).toBe(1);
    expect((await db.collection('session_pitch_rate_limits').doc(RATE_LIMIT_ID).get()).data().requests).toEqual([T0]);
  });

  it('stores the pitch and rate slot atomically and enforces a per-user sliding window', async () => {
    for (let index = 0; index < RATE_LIMIT_MAX; index += 1) {
      const response = await submit(
        pitch({ submissionKey: `pitch-burst-000${index}` }),
        'submitter',
        () => T0 + index * 1000,
      );
      expect(response.statusCode).toBe(201);
    }
    const limited = await submit(
      pitch({ submissionKey: 'pitch-burst-0005' }),
      'submitter',
      () => T0 + 5000,
    );
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['Retry-After']).toBe(String((RATE_LIMIT_WINDOW_MS - 5000) / 1000));
    expect((await db.collection('session_pitches').get()).size).toBe(RATE_LIMIT_MAX);
    const limitedId = createHash('sha256').update('submitter-1\0pitch-burst-0005').digest('hex');
    expect((await db.collection('session_pitches').doc(limitedId).get()).exists).toBe(false);
    expect((await db.collection('session_pitch_rate_limits').doc(RATE_LIMIT_ID).get()).data().requests).toHaveLength(RATE_LIMIT_MAX);

    expect((await submit(pitch({ submissionKey: 'pitch-other-0001' }), 'other')).statusCode).toBe(201);
  });

  it('reads the live call state and deadline while preserving a completed retry', async () => {
    expect((await submit()).statusCode).toBe(201);
    expect((await updateCall({ enabled: false, closesAt: CLOSES_AT })).statusCode).toBe(200);
    expect((await submit(pitch({ submissionKey: 'pitch-after-close' }))).statusCode).toBe(404);
    expect((await submit()).statusCode).toBe(201);
    await db.collection('config').doc('pitch_call').set({ enabled: true, closesAt: CLOSES_AT });
    const afterDeadline = () => Date.parse(CLOSES_AT) + 1;
    expect((await submit(pitch({ submissionKey: 'pitch-after-deadline' }), 'submitter', afterDeadline)).statusCode).toBe(404);
    expect((await submit(pitch(), 'submitter', afterDeadline)).statusCode).toBe(201);
    expect((await db.collection('session_pitches').get()).size).toBe(1);
  });
});

describe('pitch stepper fields (ADR 0008 §2)', () => {
  const OPTIONS = { formats: ['Panel', 'Workshop'], lengths: [30, 60], tracks: ['Audience'], maxCoPresenters: 2 };
  const full = (overrides = {}) => pitch({
    summary: 'One line.',
    format: 'Workshop',
    lengthMinutes: 60,
    track: 'Audience',
    audienceLevel: 'beginner',
    leadRole: 'Editor',
    presenters: [{ name: 'Bo Writer', email: 'BO@example.test', organization: 'Partner', role: 'Reporter' }],
    accessNeeds: 'Step-free stage.',
    notes: 'Morning slot.',
    ...overrides,
  });

  beforeEach(async () => {
    await db.collection('config').doc('pitch_call').set({ enabled: true, closesAt: CLOSES_AT, formOptions: OPTIONS });
  });

  it('stores every step and the presenters, lead first, from the verified sign-in', async () => {
    const response = await submit(full());
    expect(response.statusCode).toBe(201);
    const stored = (await db.collection('session_pitches').doc(PITCH_ID).get()).data();
    expect(stored).toMatchObject({
      summary: 'One line.',
      format: 'Workshop',
      lengthMinutes: 60,
      track: 'Audience',
      audienceLevel: 'beginner',
      accessNeeds: 'Step-free stage.',
      notes: 'Morning slot.',
      presenters: [
        { name: 'Pat Submitter', email: SUBMITTER_EMAIL, organization: 'Example newsroom', role: 'Editor', lead: true },
        { name: 'Bo Writer', email: 'bo@example.test', organization: 'Partner', role: 'Reporter', lead: false },
      ],
    });
    // A replay with the same answers lands; a changed co-presenter conflicts.
    expect((await submit(full())).statusCode).toBe(201);
    expect((await submit(full({ presenters: [{ name: 'Someone else', email: 'bo@example.test' }] }))).statusCode).toBe(409);
  });

  it('replays a stored pitch whose presenter maps came back with their keys in another order', async () => {
    expect((await submit(full())).statusCode).toBe(201);
    const ref = db.collection('session_pitches').doc(PITCH_ID);
    const stored = (await ref.get()).data();
    const sorted = stored.presenters.map((p) => Object.fromEntries(Object.keys(p).sort().reverse().map((k) => [k, p[k]])));
    await ref.update({ presenters: sorted });
    expect((await submit(full())).statusCode).toBe(201);
  });

  it('refuses a choice the staff lists do not offer, a missing lead name, and too many co-presenters', async () => {
    for (const body of [
      full({ format: 'Keynote' }),
      full({ lengthMinutes: 45 }),
      full({ track: 'Revenue' }),
      full({ audienceLevel: 'expert' }),
      full({ leadName: ' ' }),
      full({ presenters: [{ name: 'A', email: 'a@example.test' }, { name: 'B', email: 'b@example.test' }, { name: 'C', email: 'c@example.test' }] }),
      full({ presenters: [{ name: 'Me', email: SUBMITTER_EMAIL }] }),
    ]) {
      const response = await submit(body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await db.collection('session_pitches').get()).empty).toBe(true);
  });

  it('refuses a pitch whose choice the operator removed while it was being sent', async () => {
    const original = db.runTransaction.bind(db);
    let changed = false;
    db.runTransaction = async (fn) => {
      if (!changed) {
        changed = true;
        await db.collection('config').doc('pitch_call').set({ formOptions: { ...OPTIONS, formats: ['Panel'] } }, { merge: true });
      }
      return original(fn);
    };
    try {
      const response = await submit(full());
      expect(response.statusCode).toBe(409);
      expect(response.body.error.code).toBe('form-changed');
    } finally {
      db.runTransaction = original;
    }
    expect((await db.collection('session_pitches').get()).empty).toBe(true);
  });

  it('still replays a stored pitch after staff remove its choice, and refuses that choice on a new pitch', async () => {
    expect((await submit(full())).statusCode).toBe(201);
    await db.collection('config').doc('pitch_call').set({ formOptions: { ...OPTIONS, formats: ['Panel'], maxCoPresenters: 0 } }, { merge: true });
    const replay = await submit(full());
    expect(replay.statusCode).toBe(201);
    expect(replay.body.id).toBe(PITCH_ID);
    expect((await submit(full({ submissionKey: 'pitch-key-000002' }))).statusCode).toBe(400);
    expect((await db.collection('session_pitches').get()).size).toBe(1);
  });

  it('lets only an operator save the option lists, audits it, and keeps them across a call update', async () => {
    const next = { formats: [' Talk '], lengths: [45, 15], tracks: [], maxCoPresenters: 1 };
    expect((await updateOptions({ formOptions: next }, 'staff')).statusCode).toBe(403);
    expect((await updateOptions({ formOptions: { ...next, lengths: [1] } })).statusCode).toBe(400);
    const saved = await updateOptions({ formOptions: next });
    expect(saved.statusCode).toBe(200);
    expect(saved.body.formOptions).toEqual({ formats: ['Talk'], lengths: [15, 45], tracks: [], maxCoPresenters: 1, wording: {} });
    expect((await db.collection('admin_logs').where('action', '==', 'updatePitchFormOptions').get()).size).toBe(1);

    expect((await updateCall({ enabled: false, closesAt: CLOSES_AT })).statusCode).toBe(200);
    const stored = (await db.collection('config').doc('pitch_call').get()).data();
    expect(stored.enabled).toBe(false);
    expect(stored.formOptions).toEqual({ formats: ['Talk'], lengths: [15, 45], tracks: [], maxCoPresenters: 1, wording: {} });
    // The list is public, like the rest of the call, and only the server writes it.
    await assertSucceeds(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'config/pitch_call')));
    await assertFails(setDoc(doc(operatorClient(), 'config/pitch_call'), { formOptions: {} }));
  });

  it('stores only the wording a site changed, and a text set back to the default leaves the stored map', async () => {
    const lists = { formats: [], lengths: [], tracks: [], maxCoPresenters: 1 };
    const first = await updateOptions({ formOptions: { ...lists, wording: { accessStep: 'Access and notes', notesHelp: 'Tell us your dates.' } } });
    expect(first.statusCode).toBe(200);
    expect((await db.collection('config').doc('pitch_call').get()).data().formOptions.wording)
      .toEqual({ accessStep: 'Access and notes', notesHelp: 'Tell us your dates.' });
    expect((await updateOptions({ formOptions: { ...lists, wording: { notesHelp: 'Tell us your dates.' } } })).statusCode).toBe(200);
    expect((await db.collection('config').doc('pitch_call').get()).data().formOptions.wording).toEqual({ notesHelp: 'Tell us your dates.' });
    expect((await updateOptions({ formOptions: { ...lists, wording: { consentLabel: 'Agree' } } })).statusCode).toBe(400);
  });

  it('takes a save that carries the longest allowed wording in 4-byte characters as sent and as opened', async () => {
    const { WORDING_DEFAULTS } = require('../packages/shared/src/pitchForm.cjs');
    const lists = { formats: [], lengths: [], tracks: [], maxCoPresenters: 1 };
    const wording = Object.fromEntries(Object.entries(WORDING_DEFAULTS).map(([key, { max }]) => [key, '😀'.repeat(max / 2)]));
    expect((await updateOptions({ formOptions: { ...lists, wording } })).statusCode).toBe(200);
    expect((await updateOptions({ formOptions: { ...lists, maxCoPresenters: 2, wording }, expected: { ...lists, wording } })).statusCode).toBe(200);
  });
});

describe('staff edits of a pitch', () => {
  const OPTIONS = { formats: ['Panel', 'Workshop'], lengths: [30, 60], tracks: [], maxCoPresenters: 1 };
  const edited = (overrides = {}) => ({
    title: 'Corrected title',
    summary: null,
    description: pitch().description,
    organization: 'Example newsroom',
    format: 'Panel',
    lengthMinutes: 30,
    track: null,
    audienceLevel: null,
    leadName: 'Pat Submitter',
    leadRole: null,
    presenters: [],
    accessNeeds: null,
    notes: null,
    ...overrides,
  });

  beforeEach(async () => {
    await db.collection('config').doc('pitch_call').set({ enabled: true, closesAt: CLOSES_AT, formOptions: OPTIONS });
    expect((await submit()).statusCode).toBe(201);
  });

  it('lets staff correct a pitch, keeps the submitted copy once, raises the revision, and audits the changed fields', async () => {
    const first = await editPitch({ id: PITCH_ID, expectedRevision: 0, pitch: edited() });
    expect(first.statusCode).toBe(200);
    expect(first.body).toEqual({ id: PITCH_ID, revision: 1, changed: ['title', 'lengthMinutes'] });
    const stored = (await db.collection('session_pitches').doc(PITCH_ID).get()).data();
    expect(stored).toMatchObject({ title: 'Corrected title', lengthMinutes: 30, reviewRevision: 1, editedBy: STAFF_EMAIL, status: 'new' });
    expect(stored.submitted).toMatchObject({ title: pitch().title, lengthMinutes: null });
    expect(stored.presenters[0]).toMatchObject({ email: SUBMITTER_EMAIL, lead: true });

    const second = await editPitch({ id: PITCH_ID, expectedRevision: 1, pitch: edited({ title: 'Second fix' }) });
    expect(second.statusCode).toBe(200);
    const again = (await db.collection('session_pitches').doc(PITCH_ID).get()).data();
    expect(again.submitted.title).toBe(pitch().title);
    const logs = await db.collection('admin_logs').where('action', '==', 'editSessionPitch').get();
    expect(logs.size).toBe(2);
    expect(logs.docs.map((d) => d.data().details.changed).sort()).toEqual([['title'], ['title', 'lengthMinutes']]);
  });

  it('refuses a stale revision, a wrong value, a non-admin and a missing pitch, without a write', async () => {
    expect((await editPitch({ id: PITCH_ID, expectedRevision: 3, pitch: edited() })).statusCode).toBe(409);
    expect((await editPitch({ id: PITCH_ID, expectedRevision: 0, pitch: edited({ format: 'Keynote' }) })).statusCode).toBe(400);
    expect((await editPitch({ id: PITCH_ID, expectedRevision: 0, pitch: edited({ title: '' }) })).statusCode).toBe(400);
    expect((await editPitch({ id: PITCH_ID, expectedRevision: 0, pitch: edited() }, 'other')).statusCode).toBe(403);
    expect((await editPitch({ id: 'missing-pitch', expectedRevision: 0, pitch: edited() })).statusCode).toBe(404);
    const stored = (await db.collection('session_pitches').doc(PITCH_ID).get()).data();
    expect(stored.reviewRevision).toBe(0);
    expect(stored.submitted).toBeUndefined();
  });

  it('keeps a value the pitch already holds after staff take it off the list, and saves nothing when nothing changed', async () => {
    await db.collection('session_pitches').doc(PITCH_ID).update({ format: 'Lightning talk' });
    const unchanged = await editPitch({ id: PITCH_ID, expectedRevision: 0, pitch: edited({ title: pitch().title, lengthMinutes: null, format: 'Lightning talk' }) });
    expect(unchanged.statusCode).toBe(200);
    expect(unchanged.body.changed).toEqual([]);
    expect((await db.collection('session_pitches').doc(PITCH_ID).get()).data().reviewRevision).toBe(0);
    expect((await editPitch({ id: PITCH_ID, expectedRevision: 0, pitch: edited({ format: 'Lightning talk' }) })).statusCode).toBe(200);
  });

  it('records the Airtable values before the first edit of an older Airtable pitch', async () => {
    await db.collection('session_pitches').doc('airtable-old').set({ ...pitch(), source: 'airtable', email: SUBMITTER_EMAIL, status: 'new', reviewRevision: 0 });
    expect((await editPitch({ id: 'airtable-old', expectedRevision: 0, pitch: edited() })).statusCode).toBe(200);
    const stored = (await db.collection('session_pitches').doc('airtable-old').get()).data();
    expect(stored.title).toBe('Corrected title');
    expect(stored.sourceValues).toMatchObject({ title: pitch().title, description: pitch().description, format: 'Panel' });
  });

  it('makes an open review of the old text conflict', async () => {
    expect((await editPitch({ id: PITCH_ID, expectedRevision: 0, pitch: edited() })).statusCode).toBe(200);
    const stale = await review({ id: PITCH_ID, status: 'accepted', expectedStatus: 'new', expectedRevision: 0 });
    expect(stale.statusCode).toBe(409);
  });
});

describe('pitch review', () => {
  beforeEach(async () => {
    await db.collection('config').doc('pitch_call').set({ enabled: true, closesAt: CLOSES_AT });
    expect((await submit()).statusCode).toBe(201);
  });

  it('admits staff, stores private notes, and commits each status change with its audit row', async () => {
    expect((await review({
      id: PITCH_ID,
      status: 'in_review',
      expectedStatus: 'new',
      expectedRevision: 0,
      privateNotes: 'Confirm the co-presenter before acceptance.',
    })).statusCode).toBe(200);

    let stored = (await db.collection('session_pitches').doc(PITCH_ID).get()).data();
    expect(stored).toMatchObject({
      status: 'in_review',
      reviewRevision: 1,
      privateNotes: 'Confirm the co-presenter before acceptance.',
      reviewedBy: STAFF_EMAIL,
    });
    let logs = await db.collection('admin_logs').where('action', '==', 'reviewSessionPitch').get();
    expect(logs.size).toBe(1);
    expect(logs.docs[0].data().details).toEqual({
      fromStatus: 'new',
      toStatus: 'in_review',
      fromRevision: 0,
      toRevision: 1,
    });

    const stale = await review({
      id: PITCH_ID,
      status: 'accepted',
      expectedStatus: 'new',
      expectedRevision: 0,
      privateNotes: 'This stale note must not replace the saved note.',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.error.code).toBe('status-conflict');
    logs = await db.collection('admin_logs').where('action', '==', 'reviewSessionPitch').get();
    expect(logs.size).toBe(1);

    expect((await review({
      id: PITCH_ID,
      status: 'accepted',
      expectedStatus: 'in_review',
      expectedRevision: 1,
    }, 'operator')).statusCode).toBe(200);
    stored = (await db.collection('session_pitches').doc(PITCH_ID).get()).data();
    expect(stored.status).toBe('accepted');
    expect(stored.reviewRevision).toBe(2);
    expect(stored.privateNotes).toBe('Confirm the co-presenter before acceptance.');
    expect(stored.reviewedBy).toBe(OPERATOR_EMAIL);
    logs = await db.collection('admin_logs').where('action', '==', 'reviewSessionPitch').get();
    expect(logs.size).toBe(2);
  });

  it('lets only one concurrent review with the same status and revision commit its private notes', async () => {
    const reviews = await Promise.all([
      review({
        id: PITCH_ID,
        status: 'new',
        expectedStatus: 'new',
        expectedRevision: 0,
        privateNotes: 'First reviewer note.',
      }),
      review({
        id: PITCH_ID,
        status: 'new',
        expectedStatus: 'new',
        expectedRevision: 0,
        privateNotes: 'Second reviewer note.',
      }, 'operator'),
    ]);
    expect(reviews.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    const winner = reviews.find((response) => response.statusCode === 200);
    const stored = (await db.collection('session_pitches').doc(PITCH_ID).get()).data();
    expect(stored.status).toBe(winner.body.status);
    expect(stored.reviewRevision).toBe(1);
    expect(stored.status).toBe('new');
    expect(['First reviewer note.', 'Second reviewer note.']).toContain(stored.privateNotes);
    expect((await db.collection('admin_logs').where('action', '==', 'reviewSessionPitch').get()).size).toBe(1);
  });

  it('refuses non-staff and invalid or missing review targets without side effects', async () => {
    expect((await review({ id: PITCH_ID, status: 'accepted', expectedStatus: 'new', expectedRevision: 0 }, 'submitter')).statusCode).toBe(403);
    expect((await review({ id: PITCH_ID, status: 'published', expectedStatus: 'new', expectedRevision: 0 })).statusCode).toBe(400);
    expect((await review({ id: PITCH_ID, status: 'accepted', expectedStatus: 'new' })).statusCode).toBe(400);
    expect((await review({ id: 'missing-pitch', status: 'declined', expectedStatus: 'new', expectedRevision: 0 })).statusCode).toBe(404);
    expect((await db.collection('admin_logs').where('action', '==', 'reviewSessionPitch').get()).empty).toBe(true);
    expect((await db.collection('session_pitches').doc(PITCH_ID).get()).data().status).toBe('new');
    expect((await db.collection('cmsSchedule').get()).empty).toBe(true);
    expect((await db.collection('sent_emails').get()).empty).toBe(true);
  });
});
