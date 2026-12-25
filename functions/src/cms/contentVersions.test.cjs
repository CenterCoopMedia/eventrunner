'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb } = require('./firestoreFake.cjs');
const { makeSpeakersDb } = require('../speakers/speakersFake.cjs');
const { COPIED_COLLECTIONS, raiseContentVersions } = require('./contentVersions.cjs');
const { writeDraft, publishDocs, deleteBoth } = require('./store.cjs');

const ACTOR = { uid: 'admin1', email: 'admin@example.org' };
const now = () => Date.parse('2026-12-20T12:00:00Z');
const versions = (db) => db.read('config', 'content_versions') ?? {};
const save = (db, collection, docId, fields) => writeDraft({ db, collection, docId, fields, visible: true, actor: ACTOR, now });
const publish = (db, collection, ...docIds) => publishDocs({ db, collection, docIds, actor: ACTOR, now });

// The shared write point: every test of a writer runs on one of these fakes, so
// a writer that forgets the version fails its own tests.
for (const [name, make] of [['cms', makeFakeDb], ['speakers', makeSpeakersDb]]) {
  test(`the ${name} fake refuses a commit that changes public content without its version`, async () => {
    for (const collection of COPIED_COLLECTIONS) {
      const db = make({ [`${collection}/one`]: { title: 'One' } });
      const ref = db.collection(collection).doc('one');
      for (const write of [(tx) => tx.set(ref, { title: 'Two' }), (tx) => tx.update(ref, { title: 'Two' }), (tx) => tx.delete(ref)]) {
        await assert.rejects(db.runTransaction(async (tx) => write(tx)), /did not raise the version/);
        await assert.rejects(db.runTransaction(async (tx) => {
          write(tx);
          raiseContentVersions(tx, db, COPIED_COLLECTIONS.find((other) => other !== collection));
        }), /did not raise the version/);
        assert.equal((await ref.get()).data().title, 'One');
      }
      await db.runTransaction(async (tx) => { tx.delete(ref); raiseContentVersions(tx, db, collection); });
      assert.equal((await ref.get()).exists, false);
    }
  });
}

test('a batch is checked too', async () => {
  const db = makeFakeDb();
  const batch = db.batch();
  batch.set(db.collection('cmsPages').doc('one'), { title: 'One' });
  await assert.rejects(batch.commit(), /did not raise the version/);
  assert.equal(db.read('cmsPages', 'one'), undefined);
});

test('a draft raises nothing; its publish and its delete raise only its collection', async () => {
  const db = makeFakeDb({ 'config/content_versions': { tracked: true, cmsPages: 'p' } });
  await save(db, 'cmsTimeline', 'one', { year: 2025, title: 'One' });
  assert.deepEqual(versions(db), { tracked: true, cmsPages: 'p' });
  await publish(db, 'cmsTimeline', 'one');
  const first = versions(db);
  assert.deepEqual({ ...first, cmsTimeline: typeof first.cmsTimeline }, { tracked: true, cmsPages: 'p', cmsTimeline: 'string' });
  // Already live: nothing changes, so no page reads anything.
  await publish(db, 'cmsTimeline', 'one');
  assert.deepEqual(versions(db), first);
  await deleteBoth({ db, collection: 'cmsTimeline', docId: 'one', actor: ACTOR, now });
  assert.notEqual(versions(db).cmsTimeline, first.cmsTimeline);
});

test('a page that switches a section off raises the blocks it takes down', async () => {
  const page = (visible) => ({ label: 'Faq', path: '/faq', sections: [{ id: 'faq', label: 'Faq', visible }] });
  const db = makeFakeDb({
    'cmsPages/faq': { ...page(true), visible: true, revision: 1 },
    'cmsContent/faq__one': { section: 'faq', field: 'one', blockType: 'text', value: 'One', visible: true, revision: 1 },
  });
  await save(db, 'cmsPages', 'faq', page(false));
  await publish(db, 'cmsPages', 'faq');
  assert.equal(db.read('cmsContent', 'faq__one').visible, false);
  assert.deepEqual(Object.keys(versions(db)).sort(), ['cmsContent', 'cmsPages']);
});

test('a collection the build does not carry raises nothing', async () => {
  const db = makeFakeDb();
  await db.runTransaction(async (tx) => raiseContentVersions(tx, db, 'cmsEvents'));
  assert.deepEqual(versions(db), {});
});
