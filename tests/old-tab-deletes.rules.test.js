// Deletes and moves pressed from an old tab, by two people at once and twice
// (#2265), against real Firestore transactions. Authentication is the only
// fake; no provider, email or live project.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const require = createRequire(import.meta.url);
const store = require('../functions/src/cms/store.cjs');
const {
  createCmsDeleteContentHandler, createCmsMoveContentHandler,
} = require('../functions/src/cms/content.cjs');
const { createDeletePageHandler } = require('../functions/src/cms/pages.cjs');
const { createDeleteUpdateHandler } = require('../functions/src/cms/updates.cjs');
const { shownRecord } = require('../functions/src/cms/shownRecordFake.cjs');
const { createDeleteSpeakerHandler } = require('../functions/src/speakers/lifecycle.cjs');
const { createDeleteAttendeeHandler } = require('../functions/src/users/records.cjs');
const { deleteSessionMaterial } = require('../functions/src/materials/store.cjs');

const PROJECT = 'demo-old-tab-deletes';
const QUIET = { error() {}, warn() {}, info() {} };
const STALE = /^Someone changed this since you opened it, so nothing was changed\. /;
const OUT_OF_DATE = 'This page is out of date, so nothing was changed. Refresh it, then try again.';
const T0 = new Date('2026-10-01T12:00:00.123Z');
const T1 = new Date('2026-10-01T12:05:00.456Z');

let testEnv;
let app;
let db;
let deps;

const auth = {
  async verifyIdToken(token) { return { uid: token, email: `${token}@example.test`, email_verified: true }; },
  async getUser() { throw Object.assign(new Error('no account'), { code: 'auth/user-not-found' }); },
  async deleteUser() {},
  async revokeRefreshTokens() {},
};
const bucket = { getFiles: async () => [[]], deleteFiles: async () => {}, file: () => ({ delete: async () => {} }) };

async function press(handler, body, token = 'operator') {
  const res = {
    statusCode: 0, body: null,
    set() { return res; }, status(code) { res.statusCode = code; return res; }, json(value) { res.body = value; return res; },
  };
  await handler({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body }, res);
  return res;
}
const exists = async (path) => (await db.doc(path).get()).exists;
const logs = async (action) => (await db.collection('admin_logs').where('action', '==', action).get()).size;

function expectRefused(result, now) {
  expect(result.statusCode, JSON.stringify(result.body)).toBe(409);
  expect(result.body.error.message).toMatch(STALE);
  expect(result.body.error.message).toContain(now);
}
function expectOutOfDate(result) {
  expect(result.statusCode).toBe(409);
  expect(result.body.error.message).toBe(OUT_OF_DATE);
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
  app = initializeApp({ projectId: PROJECT }, `old-tab-deletes-${process.pid}`);
  db = getFirestore(app);
});
beforeEach(async () => {
  await testEnv.clearFirestore();
  await db.doc('config/bootstrap').set({ adminEmails: ['operator@example.test', 'second@example.test'], staffEmails: [] });
  deps = {
    db, auth, store, log: QUIET, env: {}, getBucket: () => bucket,
    getConfig: async () => ({ bootstrap: (await db.doc('config/bootstrap').get()).data() }),
  };
});
afterAll(async () => {
  await testEnv?.cleanup();
  if (app) await deleteApp(app);
});

describe.each([
  ['a session', 'cmsSchedule', createCmsDeleteContentHandler, (id) => ({ collection: 'cmsSchedule', docId: id }), 'cms-delete-content'],
  ['an organization', 'cmsOrganizations', createCmsDeleteContentHandler, (id) => ({ collection: 'cmsOrganizations', docId: id }), 'cms-delete-content'],
  ['an event', 'cmsEvents', createCmsDeleteContentHandler, (id) => ({ collection: 'cmsEvents', docId: id }), 'cms-delete-content'],
  ['a timeline entry', 'cmsTimeline', createCmsDeleteContentHandler, (id) => ({ collection: 'cmsTimeline', docId: id }), 'cms-delete-content'],
  ['a page', 'cmsPages', createDeletePageHandler, (id) => ({ id }), 'cmsDeletePage'],
  ['an update', 'cmsUpdates', createDeleteUpdateHandler, (id) => ({ id }), 'cmsDeleteUpdate'],
])('deleting %s', (_name, collection, create, target, action) => {
  const live = { title: 'Opening panel', visible: true, revision: 1, publishedAt: T0 };
  const draft = { title: 'Opening panel', visible: true, status: 'clean', basedOnRevision: 1, updatedAt: T0, updatedBy: 'operator@example.test' };
  const remove = (expected, token) => press(create(deps), { ...target('opening'), expected }, token);
  beforeEach(async () => {
    await db.doc(`${collection}/opening`).set(live);
    await db.doc(`${collection}_drafts/opening`).set(draft);
  });

  it('is refused from an old tab after someone edited or published it', async () => {
    const opened = await shownRecord(db, collection, 'opening');
    await db.doc(`${collection}_drafts/opening`).update({ title: 'Closing panel', status: 'dirty', updatedAt: T1, updatedBy: 'second@example.test' });
    const edited = await shownRecord(db, collection, 'opening');
    expectRefused(await remove(opened), '“Opening panel” is published now and has changes that are not published yet, last saved by second@example.test.');
    await db.doc(`${collection}/opening`).update({ revision: 2 });
    expectRefused(await remove(edited), 'Check it, then try again.');
    expectOutOfDate(await remove(undefined));
    expect(await exists(`${collection}/opening`)).toBe(true);
    expect(await exists(`${collection}_drafts/opening`)).toBe(true);
    expect(await logs(action)).toBe(0);
  });

  it('runs once for a double press and two people, and stays a success once it is gone', async () => {
    const shown = await shownRecord(db, collection, 'opening');
    const results = await Promise.all([remove(shown), remove(shown), remove(shown, 'second')]);
    expect(results.map((result) => result.statusCode)).toEqual([200, 200, 200]);
    expect(await exists(`${collection}/opening`)).toBe(false);
    expect(await exists(`${collection}_drafts/opening`)).toBe(false);
    expect(await logs(action)).toBe(1);
    expect((await remove(undefined)).statusCode).toBe(200);
  });
});

describe('moving a block no page holds', () => {
  it('is refused from an old tab, and happens once for a double press', async () => {
    const section = { id: 'info', allowedBlocks: ['text'], maxBlocks: 10 };
    await db.doc('cmsPages/about').set({ id: 'about', label: 'About', path: 'about', visible: true, revision: 1, sections: [section] });
    await db.doc('cmsContent/old__note').set({
      section: 'old', field: 'note', blockType: 'text', value: 'A note', order: 1, visible: true, revision: 1, publishedAt: T0,
    });
    const move = (expected) => press(createCmsMoveContentHandler({ ...deps, asDraft: true }), {
      docId: 'old__note', pageId: 'about', section: 'info', expected,
    });
    const opened = await shownRecord(db, 'cmsContent', 'old__note');
    await db.doc('cmsContent/old__note').update({ value: 'A newer note', revision: 2 });
    expectRefused(await move(opened), 'It is published now. Check it, then try again.');
    expectOutOfDate(await move(undefined));
    expect(await exists('cmsContent/old__note')).toBe(true);
    const shown = await shownRecord(db, 'cmsContent', 'old__note');
    const twice = await Promise.all([move(shown), move(shown)]);
    expect(twice.map((result) => result.statusCode).sort()).toEqual([200, 404]);
    expect((await db.collection('cmsContent_drafts').get()).docs.map((doc) => doc.id)).toEqual(['info__note']);
  });
});

describe('deleting a speaker', () => {
  const remove = (updatedAt, soft = false) => press(createDeleteSpeakerHandler(deps), {
    speakerId: 's1', soft, ...(updatedAt === undefined ? {} : { expected: { updatedAt } }),
  });
  beforeEach(() => db.doc('speakers/s1').set({
    firstName: 'Rae', lastName: 'Example', status: 'draft', uid: null, updatedAt: T0, updatedBy: 'operator@example.test',
  }));

  it.each([false, true])('is refused from an old tab after someone published them (hide only: %s)', async (soft) => {
    await db.doc('speakers/s1').update({ status: 'approved', updatedAt: T1, updatedBy: 'second@example.test' });
    expectRefused(await remove(T0.getTime(), soft), 'Rae Example is published now, last saved by second@example.test.');
    expectOutOfDate(await remove(undefined, soft));
    expect((await db.doc('speakers/s1').get()).data().status).toBe('approved');
  });

  it('runs once for a double press', async () => {
    const twice = await Promise.all([remove(T0.getTime()), remove(T0.getTime())]);
    expect(twice.map((result) => result.statusCode)).toEqual([200, 200]);
    expect(await exists('speakers/s1')).toBe(false);
    expect(await logs('deleteSpeaker')).toBe(1);
  });
});

describe('deleting an attendee', () => {
  const PENDING = { registrationStatus: 'pending', approvalSource: null };
  const remove = (expected) => press(createDeleteAttendeeHandler({ ...deps, now: () => new Date() }), { uid: 'ada', expected });
  beforeEach(() => db.doc('users/ada').set({ uid: 'ada', email: 'ada@example.test', ...PENDING }));

  it('is refused from an old list after they got a ticket', async () => {
    await db.doc('users/ada').update({ registrationStatus: 'approved', approvalSource: 'ticket' });
    expectRefused(await remove(PENDING), 'This person is approved through a ticket now.');
    expectOutOfDate(await remove(undefined));
    expect(await exists('users/ada')).toBe(true);
  });

  it('answers a double press with the same success', async () => {
    const twice = await Promise.all([remove(PENDING), remove(PENDING)]);
    expect(twice.map((result) => result.statusCode), JSON.stringify(twice.map((result) => result.body))).toEqual([200, 200]);
    expect(await exists('users/ada')).toBe(false);
  });
});

describe('deleting a session material', () => {
  it('is refused from an old list after its link changed, and counts once for a double press', async () => {
    const seen = { filename: 'Deck', url: 'https://example.org/old', reviewStatus: 'pending' };
    await db.doc('cmsSchedule/s1').set({ title: 'Opening', materialCount: 1 });
    await db.doc('session_materials/m1').set({ type: 'link', ...seen, url: 'https://example.org/new', sessionId: 's1' });
    const remove = (url) => deleteSessionMaterial({
      db, materialId: 'm1', seen: { ...seen, url }, actor: { uid: 'operator', email: 'operator@example.test', isAdmin: true, speakerId: null },
    });
    await expect(remove('https://example.org/old')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(STALE) });
    expect(await exists('session_materials/m1')).toBe(true);
    await Promise.all([remove('https://example.org/new'), remove('https://example.org/new')]);
    expect(await exists('session_materials/m1')).toBe(false);
    expect((await db.doc('cmsSchedule/s1').get()).data().materialCount).toBe(0);
  });
});
