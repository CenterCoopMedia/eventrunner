'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the document the file's getConfig describes.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.org'], staffEmails: ['staff@example.org'] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC, ...seed });
const {
  createMediaUpdateMetadataHandler,
  internals: { validateMetadata },
} = require('./metadata.cjs');

const ADMIN_EMAIL = 'admin@example.org';
const NOW = Date.UTC(2026, 7, 21, 12, 0, 0);
const ASSET_ID = 'aaaabbbbcccc';

function fakeRes() {
  return {
    statusCode: null,
    body: null,
    set() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

const seedRows = () => ({
    [`media_assets/${ASSET_ID}`]: {
      path: `cms-images/${ASSET_ID}/hero.png`,
      contentType: 'image/png',
      size: 5,
      alt: '',
      title: 'Hero',
      uploadedBy: ADMIN_EMAIL,
      createdAt: new Date(NOW),
    },
  });
const seeded = () => makeFakeDb(seedRows());

const deps = (db, overrides = {}) => ({
  db,
  auth: { verifyIdToken: async () => ({ uid: 'admin-1', email: ADMIN_EMAIL, email_verified: true }) },
  getConfig: async () => ({ bootstrap: { adminEmails: [ADMIN_EMAIL] } }),
  now: () => NOW,
  log: { warn() {}, error() {} },
  ...overrides,
});

const post = (body) => ({ method: 'POST', headers: { authorization: 'Bearer t' }, body });

test('validateMetadata accepts a partial patch and leaves absent fields alone', () => {
  const verdict = validateMetadata({ assetId: ASSET_ID, alt: ' A photo ' });
  assert.deepEqual(verdict, { ok: true, patch: { alt: 'A photo' } });
});

test('validateMetadata refuses fields that describe the object itself', () => {
  for (const field of ['path', 'contentType', 'size', 'uploadedBy', 'createdAt']) {
    const verdict = validateMetadata({ assetId: ASSET_ID, [field]: 'x' });
    assert.equal(verdict.ok, false, field);
    assert.match(verdict.message, new RegExp(field));
  }
});

test('validateMetadata rejects a non-string value and an empty patch', () => {
  assert.equal(validateMetadata({ assetId: ASSET_ID, alt: 12 }).ok, false);
  assert.equal(validateMetadata({ assetId: ASSET_ID }).ok, false);
});

test('mediaUpdateMetadata requires admin', async () => {
  const res = fakeRes();
  await createMediaUpdateMetadataHandler(
    deps(seeded(), { auth: { verifyIdToken: async () => ({ uid: 'x-1', email: 'nobody@example.org', email_verified: true }) } }),
  )(post({ assetId: ASSET_ID, alt: 'x' }), res);
  assert.equal(res.statusCode, 403);
});

test('mediaUpdateMetadata round-trips alt text and stamps the editor', async () => {
  const db = seeded();
  const res = fakeRes();
  await createMediaUpdateMetadataHandler(deps(db))(
    post({ assetId: ASSET_ID, alt: 'The venue at dusk' }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const row = db.read('media_assets', ASSET_ID);
  assert.equal(row.alt, 'The venue at dusk');
  assert.equal(row.title, 'Hero'); // untouched
  assert.equal(row.updatedBy, ADMIN_EMAIL);
  assert.deepEqual(row.updatedAt, new Date(NOW));
});

test('mediaUpdateMetadata answers 404 for an unknown asset', async () => {
  const res = fakeRes();
  await createMediaUpdateMetadataHandler(deps(seeded()))(
    post({ assetId: 'missing', alt: 'x' }),
    res,
  );
  assert.equal(res.statusCode, 404);
});

test('caption and credit updates publish only public text and preserve omitted fields', async () => {
  const db = seeded();
  const save = createMediaUpdateMetadataHandler(deps(db));
  const res = fakeRes();
  await save(post({ assetId: ASSET_ID, caption: ' In the courtyard ', credit: ' Dana Lee ' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('media_assets', ASSET_ID).caption, 'In the courtyard');
  assert.equal(db.read('media_assets', ASSET_ID).credit, 'Dana Lee');
  assert.deepEqual(db.read('media_captions', ASSET_ID), { caption: 'In the courtyard', credit: 'Dana Lee' });

  await save(post({ assetId: ASSET_ID, caption: '' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('media_assets', ASSET_ID).caption, '');
  assert.deepEqual(db.read('media_captions', ASSET_ID), { caption: '', credit: 'Dana Lee' });
});

test('a failed metadata commit changes neither the library row nor public text', async () => {
  const db = seeded();
  db.beforeCommit = () => { throw new Error('injected transaction commit failure'); };
  const res = fakeRes();
  await createMediaUpdateMetadataHandler(deps(db))(post({ assetId: ASSET_ID, credit: 'Dana Lee' }), res);
  assert.equal(res.statusCode, 500);
  assert.equal(db.read('media_assets', ASSET_ID).credit, undefined);
  assert.equal(db.read('media_captions', ASSET_ID), undefined);
});

test('mediaUpdateMetadata writes an admin_logs row', async () => {
  const db = seeded();
  await createMediaUpdateMetadataHandler(deps(db))(post({ assetId: ASSET_ID, alt: 'x' }), fakeRes());
  const logs = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.equal(logs[0].action, 'mediaUpdateMetadata');
});

test('mediaUpdateMetadata refuses non-POST', async () => {
  const res = fakeRes();
  await createMediaUpdateMetadataHandler(deps(seeded()))({ method: 'GET', headers: {} }, res);
  assert.equal(res.statusCode, 405);
});

// ------------------------------------------------ branding is the operator's (#186 review)

const STAFF_EMAIL = 'staff@example.org';
const BRANDING_ID = 'brand-asset-1';
const tiered = async () => ({ bootstrap: { adminEmails: [ADMIN_EMAIL], staffEmails: [STAFF_EMAIL] } });
const staffAuth = { verifyIdToken: async () => ({ uid: 'staff-1', email: STAFF_EMAIL, email_verified: true }) };
const brandingLibrary = () => makeFakeDb({
  [`media_assets/${BRANDING_ID}`]: {
    path: `branding/${BRANDING_ID}/logo.png`, folder: 'branding', contentType: 'image/png', size: 5,
    alt: '', title: 'Logo', uploadedBy: ADMIN_EMAIL, createdAt: new Date(NOW),
  },
  [`media_assets/${ASSET_ID}`]: {
    path: `cms-images/${ASSET_ID}/hero.png`, folder: 'cms-images', contentType: 'image/png', size: 5,
    alt: '', title: 'Hero', uploadedBy: ADMIN_EMAIL, createdAt: new Date(NOW),
  },
});

test('mediaUpdateMetadata on a branding asset is refused for staff and allowed for an operator', async () => {
  const db = brandingLibrary();
  const refused = fakeRes();
  await createMediaUpdateMetadataHandler(deps(db, { auth: staffAuth, getConfig: tiered }))(
    post({ assetId: BRANDING_ID, alt: 'The logo' }), refused,
  );
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.body.error.message, 'branding: operator access required');
  assert.equal(db.read('media_assets', BRANDING_ID).alt, '');

  const allowed = fakeRes();
  await createMediaUpdateMetadataHandler(deps(db, { getConfig: tiered }))(
    post({ assetId: BRANDING_ID, alt: 'The logo' }), allowed,
  );
  assert.equal(allowed.statusCode, 200);
  assert.equal(db.read('media_assets', BRANDING_ID).alt, 'The logo');
});

test('mediaUpdateMetadata on a cms-images asset stays staff work', async () => {
  const db = brandingLibrary();
  const res = fakeRes();
  await createMediaUpdateMetadataHandler(deps(db, { auth: staffAuth, getConfig: tiered }))(
    post({ assetId: ASSET_ID, alt: 'A hero' }), res,
  );
  assert.equal(res.statusCode, 200);
});

test('mediaUpdateMetadata on an asset a theme slot or the social card uses is refused for staff, allowed for an operator', async () => {
  for (const config of [
    { 'config/theme': { logos: { primary: `cms-images/${ASSET_ID}/hero.png` } } },
    { 'config/event': { seo: { defaultOgImagePath: `cms-images/${ASSET_ID}/hero.png` } } },
  ]) {
    const db = makeFakeDb({ ...seedRows(), ...config });
    const refused = fakeRes();
    await createMediaUpdateMetadataHandler(deps(db, { auth: staffAuth, getConfig: tiered }))(post({ assetId: ASSET_ID, alt: 'x' }), refused);
    assert.equal(refused.statusCode, 403, JSON.stringify(config));
    assert.equal(refused.body.error.message, 'branding: operator access required');
    assert.equal(db.read('media_assets', ASSET_ID).alt, '');

    const allowed = fakeRes();
    await createMediaUpdateMetadataHandler(deps(db, { getConfig: tiered }))(post({ assetId: ASSET_ID, alt: 'x' }), allowed);
    assert.equal(allowed.statusCode, 200);
  }
});

test('mediaUpdateMetadata reads only the two config documents for the staff branding check', async () => {
  // Only a theme slot or the social card makes an asset the operator's. A
  // scan of every CMS collection, live and draft, answers nothing more.
  const db = makeFakeDb(seedRows());
  const realCollection = db.collection.bind(db);
  const read = new Set();
  db.collection = (name) => { read.add(name); return realCollection(name); };
  const res = fakeRes();
  await createMediaUpdateMetadataHandler(deps(db, { auth: staffAuth, getConfig: tiered }))(post({ assetId: ASSET_ID, alt: 'x' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual([...read].filter((name) => name.startsWith('cms')), []);
});

test('mediaUpdateMetadata refuses staff when the usage scan fails, and lets an operator through', async () => {
  const broken = () => {
    const db = makeFakeDb(seedRows());
    const realCollection = db.collection.bind(db);
    db.collection = (name) => {
      const collection = realCollection(name);
      if (name !== 'config') return collection;
      return {
        doc(id) {
          if (id === 'theme') return { async get() { throw new Error('transport failed'); } };
          return collection.doc(id);
        },
      };
    };
    return db;
  };
  const refused = fakeRes();
  const staffDb = broken();
  await createMediaUpdateMetadataHandler(deps(staffDb, { auth: staffAuth, getConfig: tiered }))(post({ assetId: ASSET_ID, alt: 'x' }), refused);
  assert.equal(refused.statusCode, 500);
  assert.equal(refused.body.error.message, 'The asset could not be checked for usage. Keep this page open and contact support for help.');
  assert.equal(staffDb.read('media_assets', ASSET_ID).alt, '');

  const allowed = fakeRes();
  await createMediaUpdateMetadataHandler(deps(broken(), { getConfig: tiered }))(post({ assetId: ASSET_ID, alt: 'x' }), allowed);
  assert.equal(allowed.statusCode, 200);
});

test('two editors of one asset: different fields both saved, the same field refused, no expected as before', async () => {
  const db = seeded();
  const opened = { alt: '', title: 'Hero' };
  const save = async (fields, expected = opened) => {
    const res = fakeRes();
    await createMediaUpdateMetadataHandler(deps(db))(post({ assetId: ASSET_ID, ...fields, ...(expected ? { expected } : {}) }), res);
    return res;
  };
  assert.equal((await save({ alt: 'Alt from A', title: 'Hero' })).statusCode, 200);
  assert.equal((await save({ alt: '', title: 'Title from B' })).statusCode, 200);
  assert.equal(db.read('media_assets', ASSET_ID).alt, 'Alt from A');
  assert.equal(db.read('media_assets', ASSET_ID).title, 'Title from B');

  const refused = await save({ alt: 'Alt from C' });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.body.error.code, 'edit-conflict');
  assert.deepEqual(refused.body.error.fields, ['alt']);
  assert.equal(refused.body.error.updatedBy, ADMIN_EMAIL);
  assert.equal(db.read('media_assets', ASSET_ID).alt, 'Alt from A');

  assert.equal((await save({ alt: 'Last' }, null)).statusCode, 200);
  assert.equal(db.read('media_assets', ASSET_ID).alt, 'Last');
});

test('an asset uploaded without a caption: a caption added from the empty field is saved, not refused', async () => {
  const db = seeded();
  const res = fakeRes();
  await createMediaUpdateMetadataHandler(deps(db))(post({ assetId: ASSET_ID, caption: 'In the courtyard', expected: { caption: '', credit: '' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('media_assets', ASSET_ID).caption, 'In the courtyard');
});
