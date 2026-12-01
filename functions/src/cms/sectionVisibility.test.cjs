'use strict';

// Issue #1496: a switched-off page section keeps its saved content in the
// admin, and the public read path gets none of it.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createCmsPublishHandler } = require('./publish.cjs');
const { createGetSiteContentHandler } = require('./content.cjs');
const { makeFakeDb } = require('./firestoreFake.cjs');
const { writeDraft } = require('./store.cjs');
const { visitorSectionStates, holdsBlock } = require('./sectionVisibility.cjs');
const { publicContentDoc } = require('shared/seed');

const NOW = 1_750_000_000_000;
const now = () => NOW;
const ADMIN = { uid: 'admin1', email: 'admin@example.org', email_verified: true };
const deps = (db) => ({
  db,
  auth: { async verifyIdToken() { return ADMIN; } },
  getConfig: async () => ({ bootstrap: { adminEmails: [ADMIN.email] } }),
  now,
  log: { warn() {}, error() {} },
});

function page(sectionVisible) {
  return {
    id: 'info', label: 'Info', path: '/info', order: 1, visible: true, systemPage: false,
    sections: [
      { id: 'intro', label: 'Welcome', description: null, allowedBlocks: [], maxBlocks: 6, reorderable: true, slot: 'main', defaultBlocks: [] },
      {
        id: 'keynote', label: 'Keynote reveal', description: 'Secret until announced', allowedBlocks: [], maxBlocks: 6,
        reorderable: true, slot: 'main', defaultBlocks: [{ field: 'body', blockType: 'text', description: 'Speaker name' }],
        translations: { es: { label: 'Revelación' } },
        ...(sectionVisible ? {} : { visible: false }),
      },
    ],
  };
}

async function publish(db, collection, docIds) {
  const res = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, set() { return this; } };
  await createCmsPublishHandler(deps(db))({ method: 'POST', headers: { authorization: 'Bearer t' }, body: { collection, docIds } }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
}

async function publicContent(db) {
  const res = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, set() { return this; } };
  await createGetSiteContentHandler({ db })({ method: 'GET', headers: {} }, res);
  return res.body.content.map((doc) => doc.id).sort();
}

const save = (db, collection, docId, fields, visible = true) => writeDraft({ db, collection, docId, fields, visible, actor: ADMIN, now });

test('an off section stays editable in the admin and is left out of every public read', async () => {
  const db = makeFakeDb({ 'config/bootstrap': { adminEmails: [ADMIN.email] } });
  await save(db, 'cmsPages', 'info', page(true));
  await save(db, 'cmsContent', 'intro__body', { section: 'intro', field: 'body', blockType: 'text', value: 'Hello' });
  await save(db, 'cmsContent', 'keynote__body', { section: 'keynote', field: 'body', blockType: 'text', value: 'Jane Doe' });
  await save(db, 'cmsContent', 'keynote__note', { section: 'keynote', field: 'note', blockType: 'text', value: 'Own hide' }, false);
  await publish(db, 'cmsPages', ['info']);
  await publish(db, 'cmsContent', ['intro__body', 'keynote__body', 'keynote__note']);
  assert.deepEqual(await publicContent(db), ['intro__body', 'keynote__body']);

  // Switching the section off is a draft change: nothing moves until publish.
  await save(db, 'cmsPages', 'info', page(false));
  assert.deepEqual(await publicContent(db), ['intro__body', 'keynote__body']);
  await publish(db, 'cmsPages', ['info']);

  assert.deepEqual(await publicContent(db), ['intro__body']);
  // The live page keeps the section whole and marked off; the public
  // shape of the page leaves it out.
  const livePage = db.read('cmsPages', 'info');
  assert.equal(livePage.sections[1].visible, false);
  assert.deepEqual(publicContentDoc(livePage).sections.map((section) => section.id), ['intro']);
  // The admin's copies are untouched.
  assert.equal(db.read('cmsPages_drafts', 'info').sections[1].label, 'Keynote reveal');
  assert.equal(db.read('cmsContent_drafts', 'keynote__body').visible, true);
  assert.equal(db.read('cmsContent_drafts', 'keynote__note').visible, false);

  // A block added and published while the section is off stays off the site.
  await save(db, 'cmsContent', 'keynote__extra', { section: 'keynote', field: 'extra', blockType: 'text', value: 'More' });
  await publish(db, 'cmsContent', ['keynote__extra']);
  assert.deepEqual(await publicContent(db), ['intro__body']);
  // An edit forked from a held live block keeps the block's own choice.
  await db.collection('cmsContent_drafts').doc('keynote__body').delete();
  await writeDraft({ db, collection: 'cmsContent', docId: 'keynote__body', fields: { value: 'Jane Q. Doe' }, actor: ADMIN, now });
  assert.equal(db.read('cmsContent_drafts', 'keynote__body').visible, true);

  // On again: every block returns to its own choice.
  await save(db, 'cmsPages', 'info', page(true));
  await publish(db, 'cmsPages', ['info']);
  assert.deepEqual(await publicContent(db), ['intro__body', 'keynote__body', 'keynote__extra']);
  assert.equal(db.read('cmsPages', 'info').sections[1].label, 'Keynote reveal');
});

test('removing an off section keeps its blocks off; a section another page shows stays on', async () => {
  const db = makeFakeDb({ 'config/bootstrap': { adminEmails: [ADMIN.email] } });
  const other = { ...page(true), id: 'more', label: 'More', path: '/more', order: 2, sections: [page(true).sections[0]] };
  await save(db, 'cmsPages', 'info', page(true));
  await save(db, 'cmsPages', 'more', other);
  await save(db, 'cmsContent', 'intro__body', { section: 'intro', field: 'body', blockType: 'text', value: 'Hello' });
  await save(db, 'cmsContent', 'keynote__body', { section: 'keynote', field: 'body', blockType: 'text', value: 'Jane Doe' });
  await publish(db, 'cmsPages', ['info', 'more']);
  await publish(db, 'cmsContent', ['intro__body', 'keynote__body']);

  // Both sections off on Info. Intro is still shown on More, so its block stays.
  const off = page(false);
  off.sections[0] = { ...off.sections[0], visible: false };
  await save(db, 'cmsPages', 'info', off);
  await publish(db, 'cmsPages', ['info']);
  assert.deepEqual(await publicContent(db), ['intro__body']);

  // The off section is removed, not switched on: its block was never made ready.
  await save(db, 'cmsPages', 'info', { ...off, sections: [off.sections[0]] });
  await publish(db, 'cmsPages', ['info']);
  assert.deepEqual(await publicContent(db), ['intro__body']);
  await save(db, 'cmsContent', 'keynote__body', { section: 'keynote', field: 'body', blockType: 'text', value: 'Edited' });
  await publish(db, 'cmsContent', ['keynote__body']);
  assert.deepEqual(await publicContent(db), ['intro__body']);
});

test('a block saved but never published in a removed off section stays off', async () => {
  const db = makeFakeDb({ 'config/bootstrap': { adminEmails: [ADMIN.email] } });
  await save(db, 'cmsPages', 'info', page(false));
  await publish(db, 'cmsPages', ['info']);
  await save(db, 'cmsContent', 'keynote__body', { section: 'keynote', field: 'body', blockType: 'text', value: 'Jane Doe' });

  // The off section is removed before its new block is ever published. A
  // hidden page that names the section with its switch on does not show it.
  const removed = page(false);
  await save(db, 'cmsPages', 'info', { ...removed, sections: removed.sections.filter((s) => s.id !== 'keynote') });
  await save(db, 'cmsPages', 'draft', { ...page(true), id: 'draft', path: '/draft', order: 3 }, false);
  await publish(db, 'cmsPages', ['info', 'draft']);
  await publish(db, 'cmsContent', ['keynote__body']);
  assert.deepEqual(await publicContent(db), []);

  // A visible page that shows the section again releases it.
  await save(db, 'cmsPages', 'info', page(true));
  await publish(db, 'cmsPages', ['info']);
  assert.deepEqual(await publicContent(db), ['keynote__body']);
  assert.deepEqual(db.read('cmsMeta', 'sections').offSections, []);
});

test('a page commits with the holds of the sections it switches off', async () => {
  const { publishDocs } = require('./store.cjs');
  const db = makeFakeDb({ 'config/bootstrap': { adminEmails: [ADMIN.email] } });
  await save(db, 'cmsPages', 'info', page(true));
  await save(db, 'cmsContent', 'keynote__body', { section: 'keynote', field: 'body', blockType: 'text', value: 'Jane Doe' });
  await publish(db, 'cmsPages', ['info']);
  await publish(db, 'cmsContent', ['keynote__body']);

  // The store alone, with no sync after it: the hold is part of the page's batch.
  await save(db, 'cmsPages', 'info', page(false));
  await publishDocs({ db, collection: 'cmsPages', docIds: ['info'], actor: ADMIN, now });
  assert.equal(db.read('cmsPages', 'info').sections[1].visible, false);
  assert.deepEqual(await publicContent(db), []);
});

test('hiding Home holds its implicit hero in the same batch when another page has hero off', async () => {
  const { publishDocs } = require('./store.cjs');
  const db = makeFakeDb({ 'config/bootstrap': { adminEmails: [ADMIN.email] } });
  const home = { id: 'home', label: 'Home', path: '/', order: 0, visible: true, systemPage: true, sections: [] };
  const hero = { ...page(true).sections[0], id: 'hero', visible: false };
  await save(db, 'cmsPages', 'home', home);
  await save(db, 'cmsPages', 'more', { ...page(true), id: 'more', path: '/more', sections: [hero] });
  await save(db, 'cmsContent', 'hero__title', { section: 'hero', field: 'title', blockType: 'text', value: 'Welcome' });
  await publish(db, 'cmsPages', ['home', 'more']);
  await publish(db, 'cmsContent', ['hero__title']);
  assert.deepEqual(await publicContent(db), ['hero__title']);

  // The store alone, with no sync after it.
  await save(db, 'cmsPages', 'home', home, false);
  await publishDocs({ db, collection: 'cmsPages', docIds: ['home'], actor: ADMIN, now });
  assert.deepEqual(await publicContent(db), []);
});

test('a hidden page does not keep a shared section on', async () => {
  const db = makeFakeDb({ 'config/bootstrap': { adminEmails: [ADMIN.email] } });
  const hidden = { ...page(true), id: 'draft-page', label: 'Later', path: '/later', order: 3, visible: false };
  await save(db, 'cmsPages', 'info', page(false));
  await save(db, 'cmsPages', 'draft-page', hidden, false);
  await save(db, 'cmsContent', 'keynote__body', { section: 'keynote', field: 'body', blockType: 'text', value: 'Jane Doe' });
  await publish(db, 'cmsPages', ['info', 'draft-page']);
  await publish(db, 'cmsContent', ['keynote__body']);
  assert.deepEqual(await publicContent(db), []);
});

test('a block publish that read the page before it switched off commits held', async () => {
  const { publishDocs } = require('./store.cjs');
  const db = makeFakeDb({ 'config/bootstrap': { adminEmails: [ADMIN.email] } });
  await save(db, 'cmsPages', 'info', page(true));
  await publish(db, 'cmsPages', ['info']);
  await save(db, 'cmsContent', 'keynote__body', { section: 'keynote', field: 'body', blockType: 'text', value: 'Jane Doe' });
  await save(db, 'cmsPages', 'info', page(false));

  // The page publish lands after the block publish read the pages (as on)
  // and before it commits. Its hold cannot see the unpublished block.
  const collection = db.collection.bind(db);
  let interleaved = false;
  db.collection = (name) => {
    const ref = collection(name);
    if (name !== 'cmsPages' || interleaved) return ref;
    return { ...ref, get: async () => {
      const snap = await ref.get();
      interleaved = true;
      db.collection = collection;
      await publishDocs({ db, collection: 'cmsPages', docIds: ['info'], actor: ADMIN, now });
      return snap;
    } };
  };
  await publishDocs({ db, collection: 'cmsContent', docIds: ['keynote__body'], actor: ADMIN, now });
  assert.equal(interleaved, true);
  assert.equal(db.read('cmsPages', 'info').sections[1].visible, false);
  assert.deepEqual(await publicContent(db), []);
  assert.equal(db.read('cmsContent', 'keynote__body').blockVisible, true);
});

test('the last visible page that drops or deletes a shared section takes its blocks off', async () => {
  const { createDeletePageHandler } = require('./pages.cjs');
  const store = require('./store.cjs');
  for (const how of ['remove', 'delete']) {
    const db = makeFakeDb({ 'config/bootstrap': { adminEmails: [ADMIN.email] } });
    const shows = { ...page(true), id: 'shows', label: 'Shows', path: '/shows', order: 2, sections: [page(true).sections[1]] };
    await save(db, 'cmsPages', 'info', page(false));
    await save(db, 'cmsPages', 'shows', shows);
    await save(db, 'cmsContent', 'keynote__body', { section: 'keynote', field: 'body', blockType: 'text', value: 'Jane Doe' });
    await publish(db, 'cmsPages', ['info', 'shows']);
    await publish(db, 'cmsContent', ['keynote__body']);
    assert.deepEqual(await publicContent(db), ['keynote__body'], how);

    if (how === 'remove') {
      await save(db, 'cmsPages', 'shows', { ...shows, sections: [] });
      await store.publishDocs({ db, collection: 'cmsPages', docIds: ['shows'], actor: ADMIN, now });
    } else {
      const res = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, set() { return this; } };
      await createDeletePageHandler({ ...deps(db), store })({ method: 'POST', headers: { authorization: 'Bearer t' }, body: { id: 'shows' } }, res);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    }
    assert.deepEqual(await publicContent(db), [], how);
  }
});

test('a visible Home page shows its hero without a hero section record', () => {
  const token = { data: () => ({ offSections: ['keynote'] }) };
  const visible = visitorSectionStates(new Map([['home', { visible: true, sections: [] }]]), token);
  assert.equal(visible.shown.has('hero'), true);
  assert.equal(visible.off.has('keynote'), true);
  assert.equal(holdsBlock(visible, 'hero', { visible: false, blockVisible: true }), false);
  const hidden = visitorSectionStates(new Map([['home', { visible: false, sections: [] }]]), token);
  assert.equal(hidden.shown.has('hero'), false);
  const off = visitorSectionStates(new Map([['home', { visible: true, sections: [{ id: 'hero', visible: false }] }]]), null);
  assert.equal(holdsBlock(off, 'hero'), true);
  // Another page that switches its own "hero" off does not hide Home's.
  const other = visitorSectionStates(new Map([
    ['home', { visible: true, sections: [] }],
    ['more', { visible: true, sections: [{ id: 'hero', visible: false }] }],
  ]), null);
  assert.equal(holdsBlock(other, 'hero'), false);
});
