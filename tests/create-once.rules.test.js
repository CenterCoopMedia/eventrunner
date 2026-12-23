// One new record per form (#1790): a second press after a lost answer, and
// two sends at the same time, against real Firestore transactions and real
// Storage objects. Authentication is the only fake.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

const require = createRequire(import.meta.url);
const { createSaveAnnouncementHandler } = require('../functions/src/admin/announcements.cjs');
const { createCmsCreateContentHandler } = require('../functions/src/cms/content.cjs');
const { createSaveUpdateHandler } = require('../functions/src/cms/updates.cjs');
const store = require('../functions/src/cms/store.cjs');
const { createSaveLiveUpdateHandler } = require('../functions/src/admin/liveUpdates.cjs');
const { createSaveSessionPitchNoteHandler } = require('../functions/src/sessions/pitchNotes.cjs');
const { addSessionMaterialLink, uploadSessionMaterialBytes } = require('../functions/src/materials/store.cjs');
const { MAX_MATERIALS_PER_SESSION } = require('../functions/src/materials/store.cjs').internals ?? {};

const PROJECT = 'demo-create-once';
const ID = 'a'.repeat(32);
const QUIET = { error() {}, warn() {}, info() {} };
const SPEAKER = { uid: 'speaker-account', email: null, isAdmin: false, speakerId: 'ada' };
const OTHER = { uid: 'other-account', email: null, isAdmin: false, speakerId: 'bo' };
const ALREADY = { code: 'already-created', status: 409 };

let testEnv;
let app;
let db;
let bucket;
let deps;

const auth = { async verifyIdToken(token) { return { uid: token, email: `${token}@example.test`, email_verified: true }; } };

async function press(handler, body, token = 'desk') {
  const res = {
    statusCode: 0, body: null,
    set() { return res; }, status(code) { res.statusCode = code; return res; }, json(value) { res.body = value; return res; },
  };
  await handler({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body }, res);
  return res;
}
const rows = async (name) => (await db.collection(name).get()).docs;
const count = async () => (await db.doc('cmsSchedule/s1').get()).data().materialCount;
const objects = async () => (await bucket.getFiles({ prefix: 'session-materials/' }))[0];

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
    storage: { rules: readFileSync('storage.rules', 'utf8') },
  });
  app = initializeApp({ projectId: PROJECT, storageBucket: `${PROJECT}.appspot.com` }, `create-once-${process.pid}`);
  db = getFirestore(app);
  bucket = getStorage(app).bucket();
});
beforeEach(async () => {
  await testEnv.clearFirestore();
  await bucket.deleteFiles({ prefix: 'session-materials/' });
  await db.doc('config/bootstrap').set({ adminEmails: [], staffEmails: ['desk@example.test', 'second@example.test'] });
  await db.doc('cmsSchedule/s1').set({ title: 'Opening', visible: true, speakerIds: ['ada', 'bo'], materialCount: 0 });
  await db.doc('session_pitches/p1').set({ title: 'Pitch' });
  deps = { db, auth, log: QUIET, getConfig: async () => ({ bootstrap: (await db.doc('config/bootstrap').get()).data() }) };
});
afterAll(async () => {
  await deleteApp(app);
  await testEnv.cleanup();
});

describe('a live update', () => {
  const update = { message: 'Doors open at 9am.', pinned: false, category: null, audience: 'everyone' };

  it('is posted once by a second press and answers with the first post', async () => {
    const save = createSaveLiveUpdateHandler(deps);
    const first = await press(save, { createId: ID, update });
    const posted = (await rows('live_updates'))[0].data();
    const second = await press(save, { createId: ID, update });
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(second.body).toEqual(first.body);
    const after = await rows('live_updates');
    expect(after.map((doc) => doc.data())).toEqual([posted]);
    expect(await rows('admin_logs')).toHaveLength(1);
  });

  it('is posted once by five sends at the same time', async () => {
    const save = createSaveLiveUpdateHandler(deps);
    const answers = await Promise.all(Array.from({ length: 5 }, () => press(save, { createId: ID, update })));
    expect(answers.map((res) => res.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(answers.map((res) => res.body.id))).toEqual(new Set([ID]));
    expect(await rows('live_updates')).toHaveLength(1);
    expect(await rows('admin_logs')).toHaveLength(1);
  });

  it('refuses changed text under the same id and keeps the post', async () => {
    const save = createSaveLiveUpdateHandler(deps);
    await press(save, { createId: ID, update });
    const changed = await press(save, { createId: ID, update: { ...update, message: 'Doors open at 10am.' } });
    expect([changed.statusCode, changed.body.error.code]).toEqual([409, 'already-created']);
    expect((await rows('live_updates')).map((doc) => doc.data().message)).toEqual(['Doors open at 9am.']);
  });

  it('refuses an id the form did not make, and one sent with an edit', async () => {
    const save = createSaveLiveUpdateHandler(deps);
    expect((await press(save, { createId: 'short', update })).statusCode).toBe(400);
    expect((await press(save, { createId: ID, id: 'x', update })).statusCode).toBe(400);
    expect(await rows('live_updates')).toHaveLength(0);
  });
});

describe('the same words from two forms', () => {
  const HOUR = 60 * 60 * 1000;
  const NOW = Date.parse('2026-10-20T12:00:00Z');
  const at = (ms) => new Date(NOW + ms).toISOString();

  /** Two people press at once, then one reloads and presses again: one record. */
  async function expectOne(run, name) {
    const answers = [...await Promise.all([run('desk', 'a'), run('second', 'b')]), await run('desk', 'c')];
    expect(answers.slice(0, 2).map((res) => res.statusCode).sort(), JSON.stringify(answers.map((res) => res.body))).toEqual([200, 409]);
    expect(answers[2].statusCode).toBe(409);
    for (const { statusCode, body } of answers) {
      if (statusCode === 409) expect(body.error).toMatchObject({ code: 'already-posted', message: expect.stringMatching(/Nothing was added\./) });
    }
    expect(await rows(name)).toHaveLength(1);
    expect(await rows('admin_logs')).toHaveLength(1);
  }

  it('post one live update, and the same words again after an hour', async () => {
    let now = NOW;
    const save = createSaveLiveUpdateHandler({ ...deps, now: () => now });
    const post = (token, letter, more = {}) => press(save, {
      createId: letter.repeat(32), update: { message: 'Lunch is served.', pinned: false, category: null, audience: 'everyone', ...more },
    }, token);
    await expectOne(post, 'live_updates');
    expect((await post('desk', 'd', { audience: 'attendees', message: ' Lunch is served. ' })).statusCode).toBe(409);
    expect((await post('desk', 'e', { message: 'Coffee is served.' })).statusCode).toBe(200);
    now += HOUR;
    expect((await post('desk', 'f')).statusCode).toBe(200);
    expect(await rows('live_updates')).toHaveLength(3);
  });

  it('show one banner, and the same words again after it ends', async () => {
    const save = createSaveAnnouncementHandler({ ...deps, now: () => NOW });
    const post = (token, _letter, more = {}) => press(save, {
      announcement: { message: 'The entrance moved.', level: 'info', startsAt: at(-HOUR), endsAt: at(HOUR), link: null, ...more },
    }, token);
    await expectOne(post, 'announcements');
    expect((await db.doc('announcements_public/current').get()).data().announcements).toHaveLength(1);
    expect((await post('desk', '', { level: 'urgent', startsAt: at(0), endsAt: at(3 * HOUR) })).statusCode).toBe(409);
    expect((await post('desk', '', { link: { url: 'https://example.org/map', label: 'Map' } })).statusCode).toBe(200);
    expect((await post('desk', '', { startsAt: at(HOUR), endsAt: at(2 * HOUR) })).statusCode).toBe(200);
    // One that ended is off the site, so its words are free, whatever start is typed.
    await db.doc('announcements/ended').set({
      message: 'Parking is full.', level: 'info', link: null, startsAt: new Date(NOW - 2 * HOUR), endsAt: new Date(NOW - HOUR),
    });
    expect((await post('desk', '', { message: 'Parking is full.', startsAt: at(-2 * HOUR) })).statusCode).toBe(200);
    // An edit of the banner itself is not a repeat.
    const [first] = (await rows('announcements')).filter((doc) => doc.data().message === 'The entrance moved.' && doc.data().link === null);
    expect((await press(save, { id: first.id, announcement: {
      message: 'The entrance moved.', level: 'urgent', startsAt: at(-HOUR), endsAt: at(HOUR), link: null,
    } })).statusCode).toBe(200);
  });
});

describe('an update for the Updates page', () => {
  const update = { title: 'Rooms are open', body: 'Book by Friday.', publishAt: null, pinned: false, category: null, featured: false };
  const write = (token, id, more = {}) => press(createSaveUpdateHandler({ ...deps, store }), { id, update: { ...update, ...more } }, token);

  it('is written once when two people save the same one at once, and refused after a reload', async () => {
    const answers = await Promise.all([write('desk', 'one'), write('second', 'two')]);
    expect(answers.map((res) => res.statusCode).sort(), JSON.stringify(answers.map((res) => res.body))).toEqual([200, 409]);
    const again = await write('desk', 'three');
    expect(again.body.error).toMatchObject({ code: 'already-posted', message: expect.stringMatching(/^An update with this title and text already exists\. Nothing was saved\./) });
    expect(await rows('cmsUpdates_drafts')).toHaveLength(1);
    // The first form's own repeat, and another text, are saved.
    const id = answers.find((res) => res.statusCode === 200).body.id;
    expect((await write('desk', id)).statusCode).toBe(200);
    expect((await write('desk', 'four', { body: 'Book by Monday.' })).statusCode).toBe(200);
  });

  it('is refused while the first one is on the site, and free again after a delete', async () => {
    await db.doc('cmsUpdates/live').set({ ...update, visible: true, status: 'published', revision: 1 });
    expect((await write('desk', 'again')).statusCode).toBe(409);
    await db.doc('cmsUpdates/live').delete();
    expect((await write('desk', 'again')).statusCode).toBe(200);
  });
});

describe('a session, an event and a timeline entry', () => {
  const session = { title: 'Lunch', description: 'Food for all.', dayId: 'day-1', startTime: '12:00', endTime: '13:00', location: 'Hall A', parentId: null };
  const event = { title: 'Records clinic', startsAt: '2099-01-12T18:00:00.000Z' };
  const entry = { year: 2020, title: 'First summit' };
  const add = (token, collection, docId, fields, more = {}) => press(createCmsCreateContentHandler(deps), { collection, docId, fields, ...more }, token);

  it.each([
    ['cmsSchedule', session, { startTime: '12:30' }, /^A session with this title, day, time and place already exists\. Nothing was saved\./],
    ['cmsSchedule', session, { location: 'Hall B' }, /^A session /],
    ['cmsEvents', event, { startsAt: '2099-02-12T18:00:00.000Z' }, /^An event with this title and start already exists\. Nothing was saved\./],
    ['cmsTimeline', entry, { title: 'Second summit' }, /^A timeline entry with this year and title already exists\. Nothing was saved\./],
  ])('in %s is saved once by two people at once, and refused after a reload', async (collection, fields, other, words) => {
    const answers = await Promise.all([add('desk', collection, 'one', fields), add('second', collection, 'two', fields)]);
    expect(answers.map((res) => res.statusCode).sort(), JSON.stringify(answers.map((res) => res.body))).toEqual([200, 409]);
    const again = await add('desk', collection, 'three', fields);
    expect(again.body.error).toMatchObject({ code: 'already-posted', message: expect.stringMatching(words) });
    expect(await rows(`${collection}_drafts`)).toHaveLength(1);
    expect((await add('desk', collection, 'four', { ...fields, ...other })).statusCode).toBe(200);
  });

  it('is refused while the first one is on the site, and a deleted one can always come back', async () => {
    await db.doc('cmsTimeline/live').set({ ...entry, visible: true, status: 'published', revision: 1 });
    expect((await add('desk', 'cmsTimeline', 'again', entry)).statusCode).toBe(409);
    expect((await add('desk', 'cmsTimeline', 'again', entry, { restore: true })).statusCode).toBe(200);
  });

  it('may wait for a date beside another copy of the same event', async () => {
    expect((await add('desk', 'cmsEvents', 'one', { title: 'Records clinic' })).statusCode).toBe(200);
    expect((await add('desk', 'cmsEvents', 'two', { title: 'Records clinic' })).statusCode).toBe(200);
  });
});

describe('a pitch note', () => {
  const note = { id: 'p1', action: 'add', text: 'Strong fit.', createId: ID };
  const notes = async () => (await db.doc('session_pitches/p1').get()).data().reviewNotes;

  it('is added once by repeated and concurrent sends', async () => {
    const save = createSaveSessionPitchNoteHandler(deps);
    const answers = await Promise.all([1, 2, 3].map(() => press(save, note)));
    answers.push(await press(save, note));
    expect(answers.map((res) => res.statusCode)).toEqual([200, 200, 200, 200]);
    expect(new Set(answers.map((res) => JSON.stringify(res.body)))).toHaveProperty('size', 1);
    expect(await notes()).toHaveLength(1);
    expect(await rows('admin_logs')).toHaveLength(1);
    // The author can still edit a note whose id came from the form.
    const edited = await press(save, { id: 'p1', action: 'edit', noteId: ID, text: 'Strong fit for day 2.', baseText: note.text });
    expect(edited.statusCode).toBe(200);
  });

  it('refuses changed text and another person under the same id', async () => {
    const save = createSaveSessionPitchNoteHandler(deps);
    await press(save, note);
    expect((await press(save, { ...note, text: 'Weak fit.' })).body.error.code).toBe('already-created');
    expect((await press(save, note, 'second')).body.error.code).toBe('already-created');
    expect((await notes()).map((each) => each.text)).toEqual(['Strong fit.']);
  });
});

describe('a material link', () => {
  const link = { sessionId: 's1', url: 'https://example.org/slides', label: 'Slides', createId: ID, actor: SPEAKER };

  it('is added and counted once by repeated and concurrent sends', async () => {
    const answers = await Promise.all([1, 2, 3].map(() => addSessionMaterialLink({ db, ...link })));
    answers.push(await addSessionMaterialLink({ db, ...link }));
    expect(new Set(answers.map((answer) => answer.id))).toEqual(new Set([ID]));
    expect(await rows('session_materials')).toHaveLength(1);
    expect(await count()).toBe(1);
  });

  it('still answers a repeat when the first one filled the session', async () => {
    await db.doc('cmsSchedule/s1').update({ materialCount: MAX_MATERIALS_PER_SESSION - 1 });
    await addSessionMaterialLink({ db, ...link });
    expect((await addSessionMaterialLink({ db, ...link })).id).toBe(ID);
    await expect(addSessionMaterialLink({ db, ...link, createId: 'b'.repeat(32) })).rejects.toThrow(/maximum/);
  });

  it('refuses a changed address and another speaker under the same id', async () => {
    await addSessionMaterialLink({ db, ...link });
    await expect(addSessionMaterialLink({ db, ...link, url: 'https://example.org/other' })).rejects.toMatchObject(ALREADY);
    await expect(addSessionMaterialLink({ db, ...link, actor: OTHER })).rejects.toMatchObject(ALREADY);
    expect(await count()).toBe(1);
  });
});

describe('a material file', () => {
  const upload = (extra = {}) => uploadSessionMaterialBytes({
    db, bucket, log: QUIET, sessionId: 's1', contentType: 'text/plain', filename: 'handout.txt',
    data: Buffer.from('synthetic handout').toString('base64'), createId: ID, actor: SPEAKER, ...extra,
  });

  it('is stored, registered and counted once by repeated and concurrent sends', async () => {
    const answers = await Promise.all([1, 2, 3].map(() => upload()));
    answers.push(await upload());
    expect(new Set(answers.map((answer) => answer.material.storagePath)).size).toBe(1);
    const [stored, ...rest] = await rows('session_materials');
    expect(rest).toEqual([]);
    expect((await objects()).map((file) => file.name)).toEqual([stored.data().storagePath]);
    expect(await count()).toBe(1);
  });

  it('refuses other bytes under the same id and stores none of them', async () => {
    await upload();
    await expect(upload({ data: Buffer.from('another handout').toString('base64') })).rejects.toMatchObject(ALREADY);
    expect(await objects()).toHaveLength(1);
    expect(await count()).toBe(1);
  });
});
