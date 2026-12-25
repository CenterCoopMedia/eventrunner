'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validatePageDoc,
  createSavePageHandler,
  createDeletePageHandler: createDeletePage,
  PAGE_LAYOUT_VALUES,
  SECTION_SLOTS,
  SECTION_LAYOUTS,
} = require('./pages.cjs');
const { withShownRecord } = require('./shownRecordFake.cjs');

const createDeletePageHandler = withShownRecord(createDeletePage, (body) => ['cmsPages', body.id]);
const { PAGE_TEMPLATES, PAGE_TEMPLATE_IDS } = require('shared/pageTemplates');
const { makeFakeDb } = require('./firestoreFake.cjs');
const { writeDraft } = require('./store.cjs');

// ---------------------------------------------------------------- fixtures

function validPage(overrides = {}) {
  return {
    id: 'scholarships',
    label: 'Scholarships',
    path: '/scholarships',
    icon: null,
    order: 5,
    visible: true,
    systemPage: false,
    sections: [
      {
        id: 'intro',
        label: 'Introduction',
        description: null,
        allowedBlocks: ['text', 'richtext'],
        maxBlocks: 4,
        reorderable: true,
        defaultBlocks: [
          { field: 'intro_heading', blockType: 'text', description: 'Heading' },
        ],
      },
    ],
    ...overrides,
  };
}

const navigationLink = { id: 'visitor-info', label: 'Visitor information', url: 'https://example.org/visit',
  order: 3, visible: true, systemPage: false };

test('navigation link drafts accept internal paths and HTTPS while keeping page identity separate', async () => {
  for (const url of ['/schedule', '/', 'https://example.org/visit']) {
    assert.equal(validatePageDoc({ ...navigationLink, url }).ok, true);
  }
  for (const url of ['//example.org', 'http://example.org', 'javascript:alert(1)', '/a/..', 'https://a:b@example.org']) {
    assert.equal(validatePageDoc({ ...navigationLink, url }).ok, false);
  }
  assert.equal(validatePageDoc({ ...navigationLink, id: 'home' }).ok, false);
  assert.equal(validatePageDoc({ ...navigationLink, path: '/visit' }).ok, false);

  const fixture = deps();
  const response = fakeRes();
  await createSavePageHandler(fixture)(adminReq({ page: navigationLink, create: true, expectedRevision: null }), response);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(fixture.store.writes[0].fields, navigationLink);
  assert.equal(fixture.store.writes[0].collection, 'cmsPages');
  assert.equal(fixture.store.writes[0].createOnly, true);

  const existing = deps({ db: fakeDb({ 'cmsPages/visitor-info': validPage({ id: navigationLink.id }) }) });
  const rejected = fakeRes();
  await createSavePageHandler(existing)(adminReq({ page: navigationLink, expectedRevision: 'live:0' }), rejected);
  assert.equal(rejected.statusCode, 403);
  assert.equal(existing.store.writes.length, 0);
  const collision = fakeRes();
  await createSavePageHandler(existing)(adminReq({ page: navigationLink, create: true, expectedRevision: null }), collision);
  assert.equal(collision.statusCode, 409);
  assert.equal(existing.store.writes.length, 0);
});

test('saving a navigation link label keeps the latest draft destination, visibility and order', async () => {
  const live = { ...navigationLink, revision: 2 };
  const draft = { ...navigationLink, url: '/schedule', visible: false, order: 8, status: 'dirty' };
  const d = deps({ db: fakeDb({ 'cmsPages/visitor-info': live, 'cmsPages_drafts/visitor-info': draft }) });
  d.store.writeDraft = writeDraft;
  const res = fakeRes();
  await createSavePageHandler(d)(adminReq({ navigationLink: { id: navigationLink.id, label: '  Getting here  ' } }), res);

  assert.equal(res.statusCode, 200);
  const saved = d.db.read('cmsPages_drafts', navigationLink.id);
  assert.equal(saved.label, 'Getting here');
  assert.equal(saved.url, draft.url);
  assert.equal(saved.visible, false);
  assert.equal(saved.order, 8);
  assert.deepEqual(d.db.read('cmsPages', navigationLink.id), live);
  assert.equal(d.store.logs[0].docPath, 'cmsPages_drafts/visitor-info');
});

test('two editors who change different navigation link fields both keep their work', async () => {
  const d = deps({ db: fakeDb({ 'cmsPages_drafts/visitor-info': { ...navigationLink, status: 'dirty' } }) });
  d.store.writeDraft = writeDraft;
  const expected = { label: navigationLink.label, url: navigationLink.url, visible: navigationLink.visible };
  const first = fakeRes();
  await createSavePageHandler(d)(adminReq({ navigationLink: { id: navigationLink.id, label: 'Getting here' }, expected }), first);
  const second = fakeRes();
  await createSavePageHandler(d)(adminReq({ navigationLink: { id: navigationLink.id, url: '/schedule' }, expected }), second);

  assert.equal(second.statusCode, 200);
  const saved = d.db.read('cmsPages_drafts', navigationLink.id);
  assert.equal(saved.label, 'Getting here');
  assert.equal(saved.url, '/schedule');
});

test('a stale navigation link edit of the same field is refused and nothing is written', async () => {
  const d = deps({ db: fakeDb({ 'cmsPages_drafts/visitor-info': { ...navigationLink, status: 'dirty' } }) });
  d.store.writeDraft = writeDraft;
  const expected = { label: navigationLink.label, url: navigationLink.url, visible: navigationLink.visible };
  await createSavePageHandler(d)(adminReq({ navigationLink: { id: navigationLink.id, label: 'Getting here' }, expected }), fakeRes());
  const before = d.db.read('cmsPages_drafts', navigationLink.id);
  const res = fakeRes();
  await createSavePageHandler(d)(adminReq({ navigationLink: { id: navigationLink.id, label: 'Directions' }, expected }), res);

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'edit-conflict');
  assert.deepEqual(res.body.error.fields, ['label']);
  assert.deepEqual(d.db.read('cmsPages_drafts', navigationLink.id), before);
});

test('a navigation link edit without expected overwrites as before', async () => {
  const d = deps({ db: fakeDb({ 'cmsPages_drafts/visitor-info': { ...navigationLink, status: 'dirty' } }) });
  d.store.writeDraft = writeDraft;
  await createSavePageHandler(d)(adminReq({ navigationLink: { id: navigationLink.id, label: 'Getting here' } }), fakeRes());
  const res = fakeRes();
  await createSavePageHandler(d)(adminReq({ navigationLink: { id: navigationLink.id, label: 'Directions' } }), res);

  assert.equal(res.statusCode, 200);
  assert.equal(d.db.read('cmsPages_drafts', navigationLink.id).label, 'Directions');
});

test('a partial navigation link edit refuses a bad destination, order edits and missing links', async () => {
  const d = deps({ db: fakeDb({ 'cmsPages/visitor-info': navigationLink, 'cmsPages/scholarships': validPage() }) });
  const handler = createSavePageHandler(d);
  const cases = [
    [{ id: 'visitor-info', url: 'http://example.org' }, 400],
    [{ id: 'visitor-info', order: 4 }, 400],
    [{ id: 'scholarships', label: 'Changed' }, 403],
    [{ id: 'missing', label: 'Changed' }, 404],
  ];
  for (const [edit, status] of cases) {
    const res = fakeRes();
    await handler(adminReq({ navigationLink: edit }), res);
    assert.equal(res.statusCode, status);
  }
  assert.equal(d.store.writes.length, 0);
  assert.equal(d.store.logs.length, 0);
});

/** In-memory Firestore fake (get/set/where/batch) seeded as 'collection/id'. */
function fakeDb(seed = {}) {
  // requireAdmin reads config/bootstrap live from this db (fails closed on
  // an absent document), so every fake carries the admin the tests use.
  return makeFakeDb({ 'config/bootstrap': { adminEmails: ['admin@example.org'] }, ...seed });
}

function fakeStore() {
  const writes = [];
  const deletes = [];
  const logs = [];
  return {
    writes,
    deletes,
    logs,
    async writeDraft(args) { writes.push(args); return { draftRevision: 'saved-revision' }; },
    async deleteBoth(args) { deletes.push(args); return { publishedRevision: null }; },
    async logAdminAction(args) { logs.push(args); },
  };
}

function fakeRes() {
  return {
    headers: {},
    statusCode: null,
    body: null,
    set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; },
  };
}

const ADMIN_TOKEN = 'admin-token';
const NON_ADMIN_TOKEN = 'user-token';

const fakeAuth = {
  async verifyIdToken(token) {
    if (token === ADMIN_TOKEN) {
      return { uid: 'admin1', email: 'Admin@example.org', email_verified: true };
    }
    if (token === NON_ADMIN_TOKEN) {
      return { uid: 'user1', email: 'user@example.org', email_verified: true };
    }
    throw new Error('bad token');
  },
};

const getConfig = async () => ({ bootstrap: { adminEmails: ['admin@example.org'] } });

function adminReq(body) {
  return { method: 'POST', headers: { authorization: `Bearer ${ADMIN_TOKEN}` }, body };
}

function deps(overrides = {}) {
  return {
    db: fakeDb(),
    auth: fakeAuth,
    getConfig,
    store: fakeStore(),
    now: () => 1700000000000,
    log: { warn() {}, error() {} },
    ...overrides,
  };
}

// ---------------------------------------------------------- validatePageDoc

test('validatePageDoc accepts a spec-shaped page', () => {
  assert.deepEqual(validatePageDoc(validPage()), { ok: true, errors: [] });
});

test('validatePageDoc takes hideLabel as an optional boolean (issue 1461)', () => {
  const hidden = validPage();
  hidden.sections[0].hideLabel = true;
  assert.deepEqual(validatePageDoc(hidden), { ok: true, errors: [] });
  const wrong = validPage();
  wrong.sections[0].hideLabel = 'yes';
  assert.deepEqual(validatePageDoc(wrong).errors, ['sections[0].hideLabel: must be a boolean']);
});

test('validatePageDoc takes hideDates as an optional boolean (issue 1574)', () => {
  const hidden = { ...validPage(), hideDates: true };
  assert.deepEqual(validatePageDoc(hidden), { ok: true, errors: [] });
  const wrong = { ...validPage(), hideDates: 'yes' };
  assert.deepEqual(validatePageDoc(wrong).errors, ['hideDates: must be a boolean']);
});

test('validatePageDoc takes showNow as an optional boolean (issue 2379)', () => {
  assert.deepEqual(validatePageDoc({ ...validPage(), showNow: true }), { ok: true, errors: [] });
  assert.deepEqual(validatePageDoc({ ...validPage(), showNow: 'yes' }).errors, ['showNow: must be a boolean']);
});

test('validatePageDoc rejects unknown block ids BY NAME in allowedBlocks', () => {
  const page = validPage();
  page.sections[0].allowedBlocks = ['text', 'carousel'];
  const { ok, errors } = validatePageDoc(page);
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.includes("unknown block type 'carousel'")), errors.join('; '));
  assert.ok(errors.some((e) => e.includes('sections[0].allowedBlocks[1]')));
});

test('validatePageDoc rejects unknown defaultBlocks[].blockType by name', () => {
  const page = validPage();
  page.sections[0].defaultBlocks[0].blockType = 'hero_banner';
  const { ok, errors } = validatePageDoc(page);
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.includes("unknown block type 'hero_banner'")));
});

test('validatePageDoc refuses prototype names as block types', () => {
  const page = validPage();
  page.sections[0].allowedBlocks = ['toString'];
  assert.equal(validatePageDoc(page).ok, false);
});

test('validatePageDoc rejects duplicate section ids, naming the id', () => {
  const page = validPage();
  page.sections.push({ ...page.sections[0] });
  const { ok, errors } = validatePageDoc(page);
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.includes("duplicate section id 'intro'")));
});

test('validatePageDoc requires path to start with a slash', () => {
  const { ok, errors } = validatePageDoc(validPage({ path: 'scholarships' }));
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('path:')));
});

// -------------------------------------------------- path routing (issue #52)

test('validatePageDoc rejects a reserved first segment on a generic page, naming it', () => {
  for (const segment of ['schedule', 'speakers', 'sponsors', 'signin', 'p', 'admin']) {
    const { ok, errors } = validatePageDoc(validPage({ path: `/${segment}` }));
    assert.equal(ok, false, segment);
    assert.ok(errors.some((e) => e.includes(`'${segment}' is a reserved route`)), `${segment}: ${errors.join('; ')}`);
  }
});

test('validatePageDoc allows a reserved segment on the systemPage that owns it', () => {
  const { ok } = validatePageDoc(validPage({ path: '/schedule', systemPage: true }));
  assert.equal(ok, true);
});

test('validatePageDoc rejects a reserved segment nested deeper in the path too', () => {
  const { ok, errors } = validatePageDoc(validPage({ path: '/p/old-faq' }));
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.includes("'p' is a reserved route")));
});

test('validatePageDoc rejects path "/" for a generic page but allows it for a system page', () => {
  const generic = validatePageDoc(validPage({ path: '/' }));
  assert.equal(generic.ok, false);
  assert.ok(generic.errors.some((e) => e.includes("'/' is reserved for the home page")));

  const system = validatePageDoc(validPage({ path: '/', systemPage: true, id: 'home' }));
  assert.equal(system.ok, true);
});

test('validatePageDoc rejects a trailing slash', () => {
  const { ok, errors } = validatePageDoc(validPage({ path: '/scholarships/' }));
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.includes('trailing slash')));
});

test('validatePageDoc rejects empty segments from a double slash', () => {
  const { ok, errors } = validatePageDoc(validPage({ path: '/scholarships//apply' }));
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.includes('empty segments')));
});

test('validatePageDoc rejects uppercase and non-slug characters in a segment', () => {
  for (const path of ['/Scholarships', '/scholarships_2026', '/scholar ships']) {
    const { ok, errors } = validatePageDoc(validPage({ path }));
    assert.equal(ok, false, path);
    assert.ok(errors.some((e) => e.startsWith('path: segment')), `${path}: ${errors.join('; ')}`);
  }
});

test('validatePageDoc rejects leading/trailing hyphens in a segment', () => {
  for (const path of ['/-scholarships', '/scholarships-']) {
    const { ok } = validatePageDoc(validPage({ path }));
    assert.equal(ok, false, path);
  }
});

test('validatePageDoc accepts a normalized multi-segment root-level path', () => {
  const { ok } = validatePageDoc(validPage({ path: '/get-involved/scholarships-2026' }));
  assert.equal(ok, true);
});

test('validatePageDoc accepts a page heading, absent, null, or written', () => {
  // `title` is the heading, and it is optional: a page that states none is
  // headed by its `label` (shared/page pageHeading). The editor sends null
  // for a blank field, so null has to be as acceptable as the key being
  // absent — otherwise clearing a heading is the one edit nobody can save.
  assert.equal(validatePageDoc(validPage()).ok, true);
  assert.equal(validatePageDoc(validPage({ title: null })).ok, true);
  assert.equal(validatePageDoc(validPage({ title: 'Frequently asked questions' })).ok, true);
});

test('validatePageDoc still accepts a heading on a system page', () => {
  // The editor no longer offers the heading field for a system page — that
  // page draws its own <h1> in its route's code, so the field could only
  // rename the tab. A document written while the field WAS offered still
  // carries a title, and the editor sends the document back whole: refusing
  // it here would make such a page the one page nobody could save again.
  const { ok } = validatePageDoc(
    validPage({ id: 'schedule', path: '/schedule', systemPage: true, title: 'The full programme' }),
  );
  assert.equal(ok, true);
});

test('validatePageDoc refuses a page heading that is not a heading', () => {
  for (const title of ['', '   ', 3, true, {}]) {
    const { ok, errors } = validatePageDoc(validPage({ title }));
    assert.equal(ok, false, JSON.stringify(title));
    assert.ok(errors.includes('title: must be a non-empty string or null'));
  }
});

test('validatePageDoc names unknown top-level and section fields', () => {
  const page = validPage({ published: true });
  page.sections[0].extra = 1;
  const { errors } = validatePageDoc(page);
  assert.ok(errors.some((e) => e === 'published: unknown field'));
  assert.ok(errors.some((e) => e === 'sections[0].extra: unknown field'));
});

test('validatePageDoc collects every field error, naming each field', () => {
  const { ok, errors } = validatePageDoc({
    id: '', label: 3, path: '/x', icon: null, order: 'first',
    visible: 'yes', systemPage: false, sections: [],
  });
  assert.equal(ok, false);
  for (const field of ['id:', 'label:', 'order:', 'visible:']) {
    assert.ok(errors.some((e) => e.startsWith(field)), `missing ${field} error`);
  }
});

// -------------------------------------------------- layout variants (§6.2)

test('validatePageDoc accepts a page with no layout at all', () => {
  const page = validPage();
  assert.equal('layout' in page, false);
  assert.equal(validatePageDoc(page).ok, true);
});

test('validatePageDoc accepts every value of every layout variant', () => {
  for (const [key, values] of Object.entries(PAGE_LAYOUT_VALUES)) {
    for (const value of values) {
      const { ok, errors } = validatePageDoc(validPage({ layout: { [key]: value } }));
      assert.equal(ok, true, `layout.${key} = ${value}: ${errors.join('; ')}`);
    }
  }
});

test('validatePageDoc rejects an unknown layout value, naming the field and the value', () => {
  const { ok, errors } = validatePageDoc(validPage({ layout: { arrangement: 'masonry' } }));
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('layout.arrangement:') && e.includes('"masonry"')));
});

test('validatePageDoc rejects header "none" — every public page keeps a nameplate', () => {
  const { ok, errors } = validatePageDoc(validPage({ layout: { header: 'none' } }));
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('layout.header:') && e.includes('"none"')));
  assert.equal(PAGE_LAYOUT_VALUES.header.includes('none'), false);
});

test('validatePageDoc names an unknown key inside layout', () => {
  const { ok, errors } = validatePageDoc(validPage({ layout: { columns: 3 } }));
  assert.equal(ok, false);
  assert.ok(errors.includes('layout.columns: unknown field'));
});

test('validatePageDoc rejects a layout that is not an object', () => {
  assert.equal(validatePageDoc(validPage({ layout: 'grid' })).ok, false);
  assert.equal(validatePageDoc(validPage({ layout: ['grid'] })).ok, false);
  assert.equal(validatePageDoc(validPage({ layout: null })).ok, false);
});

// ---------------------------------------------------------- page templates

test('validatePageDoc accepts a page with no template, and null for none', () => {
  const page = validPage();
  assert.equal('template' in page, false);
  assert.equal(validatePageDoc(page).ok, true);
  assert.equal(validatePageDoc(validPage({ template: null })).ok, true);
});

test('validatePageDoc accepts every template the catalogue names', () => {
  for (const id of PAGE_TEMPLATE_IDS) {
    const { ok, errors } = validatePageDoc(validPage({ template: id }));
    assert.equal(ok, true, `template ${id}: ${errors.join('; ')}`);
  }
});

test('validatePageDoc rejects an unknown template BY NAME', () => {
  const { ok, errors } = validatePageDoc(validPage({ template: 'poster' }));
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('template:') && e.includes('"poster"')));
});

test('validatePageDoc rejects a template that is not a string at all', () => {
  // A request body carries whatever the client sent. `null` is the stated
  // way to say "no template"; anything else that is not one of the six ids
  // is a value the renderer would have no answer for, and it is refused
  // here rather than stored and met later.
  for (const template of [7, true, ['standard'], { id: 'standard' }]) {
    const { ok, errors } = validatePageDoc(validPage({ template }));
    assert.equal(ok, false, `template ${JSON.stringify(template)} was accepted`);
    assert.ok(
      errors.some((e) => e.startsWith('template:')),
      `template ${JSON.stringify(template)}: ${errors.join('; ')}`,
    );
  }
});

test('every template bundle states every layout variant, in accepted values', () => {
  // A template's whole job is to answer the questions the operator would
  // otherwise have to. One left unstated leaves the page half-following the
  // preset, which is the state templates exist to prevent.
  for (const id of PAGE_TEMPLATE_IDS) {
    const bundle = PAGE_TEMPLATES[id].layout;
    assert.deepEqual(Object.keys(bundle).sort(), ['arrangement', 'density', 'header']);
    const { ok, errors } = validatePageDoc(validPage({ template: id, layout: { ...bundle } }));
    assert.equal(ok, true, `${id}: ${errors.join('; ')}`);
  }
});

test('navPlacement stays accepted on a page, so pages written before it moved still save', () => {
  // The page editor stopped offering it — where the navigation sits is a
  // site setting now. A validator that started rejecting a value it once
  // wrote would make untouched pages unsaveable.
  assert.equal(validatePageDoc(validPage({ layout: { navPlacement: 'side' } })).ok, true);
});

// ------------------------------------------------------ section slots (§6.2)

test('validatePageDoc accepts a section with no slot, and every named slot', () => {
  assert.equal(validatePageDoc(validPage()).ok, true);
  for (const slot of SECTION_SLOTS) {
    const page = validPage();
    page.sections[0].slot = slot;
    assert.equal(validatePageDoc(page).ok, true, `slot ${slot}`);
  }
});

test('validatePageDoc rejects an unknown slot by name, naming the section', () => {
  const page = validPage();
  page.sections[0].slot = 'beside';
  const { ok, errors } = validatePageDoc(page);
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('sections[0].slot:') && e.includes('"beside"')));
});

// --------------------------------------------- section layout (#1153)

test('validatePageDoc accepts a section with no layout, and every fixed layout', () => {
  assert.equal(validatePageDoc(validPage()).ok, true);
  for (const layout of SECTION_LAYOUTS) {
    const page = validPage();
    page.sections[0].layout = layout;
    assert.equal(validatePageDoc(page).ok, true, `layout ${layout}`);
  }
});

test('validatePageDoc rejects an unknown section layout by name', () => {
  const page = validPage();
  page.sections[0].layout = 'three-columns';
  const { ok, errors } = validatePageDoc(page);
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('sections[0].layout:') && e.includes('"three-columns"')));
});

test('validatePageDoc rejects non-objects without throwing', () => {
  assert.equal(validatePageDoc(null).ok, false);
  assert.equal(validatePageDoc([]).ok, false);
  assert.equal(validatePageDoc('page').ok, false);
});

// ------------------------------------------------------------- cmsSavePage

test('cmsSavePage writes the DRAFT collection only, never live', async () => {
  const d = deps({ db: fakeDb({ 'cmsPages/scholarships': validPage({ revision: 2 }) }) });
  const res = fakeRes();
  await createSavePageHandler(d)(adminReq({ page: validPage(), expectedRevision: 'live:2' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.revision, 'saved-revision');
  assert.equal(d.store.writes.length, 1);
  const write = d.store.writes[0];
  assert.equal(write.collection, 'cmsPages');
  assert.equal(write.docId, 'scholarships');
  assert.equal(write.visible, true);
  assert.deepEqual(write.actor, { uid: 'admin1', email: 'admin@example.org' });
  assert.equal(write.fields.id, 'scholarships');
  // No publish-model bookkeeping smuggled in by the handler.
  assert.ok(!('revision' in write.fields));
  assert.ok(!('status' in write.fields));
  assert.equal(d.store.deletes.length, 0);
});

test('cmsSavePage retries against a teammate’s newer draft and refuses without writing', async () => {
  const id = 'scholarships';
  const live = validPage({ revision: 2 });
  const draft = validPage({ status: 'dirty', basedOnRevision: 2 });
  const d = deps({ db: fakeDb({ [`cmsPages/${id}`]: live, [`cmsPages_drafts/${id}`]: draft }) });
  d.store.writeDraft = writeDraft;
  const save = createSavePageHandler(d);
  const expectedRevision = '["draft",null,2]';
  const newer = validPage();
  newer.sections[0].label = 'New eligibility details';
  const fresh = fakeRes();
  let freshWrites;
  d.db.beforeCommit = async () => {
    await save(adminReq({ page: newer, expectedRevision }), fresh);
    freshWrites = [...d.db.writes];
  };

  const stale = fakeRes();
  await save(adminReq({ page: validPage({ label: 'Older tab' }), expectedRevision }), stale);

  const savedDraft = d.db.read('cmsPages_drafts', id);
  assert.equal(fresh.statusCode, 200);
  assert.equal(savedDraft.draftRevision, fresh.body.revision);
  assert.notEqual(fresh.body.revision, expectedRevision);
  assert.deepEqual(savedDraft.sections, newer.sections);
  assert.equal(savedDraft.label, newer.label);
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.body.error.code, 'page-revision-conflict');
  assert.deepEqual(d.db.read('cmsPages', id), live);
  assert.deepEqual(d.db.writes, freshWrites);
  assert.equal(d.store.logs.length, 1);
});

test('cmsSavePage answers a page that is stored already with its revision, and refuses another page', async () => {
  const id = 'scholarships';
  const d = deps({ db: fakeDb({
    [`cmsPages/${id}`]: validPage({ revision: 2, order: 9 }),
    [`cmsPages_drafts/${id}`]: validPage({ status: 'dirty', basedOnRevision: 2, order: 9 }),
  }) });
  d.store.writeDraft = writeDraft;
  const save = createSavePageHandler(d);
  const send = async (page) => {
    const res = fakeRes();
    await save(adminReq({ page, expectedRevision: '["draft",null,2]' }), res);
    return res;
  };
  const first = await send(validPage({ label: 'New label' }));
  assert.equal(first.statusCode, 200, JSON.stringify(first.body));
  const stored = d.db.read('cmsPages_drafts', id);

  const again = await send(validPage({ label: 'New label' }));
  assert.equal(again.statusCode, 200, JSON.stringify(again.body));
  assert.equal(again.body.revision, first.body.revision);
  assert.equal(again.body.savedAt, first.body.savedAt);
  assert.deepEqual(d.db.read('cmsPages_drafts', id), stored);

  for (const page of [validPage({ label: 'Other label' }), validPage({ label: 'New label', visible: false })]) {
    const other = await send(page);
    assert.equal(other.statusCode, 409);
    assert.equal(other.body.error.code, 'page-revision-conflict');
  }
  assert.deepEqual(d.db.read('cmsPages_drafts', id), stored);
});

test('cmsSavePage rejects a full save with no revision from an older tab', async () => {
  const id = 'scholarships';
  const live = validPage({ revision: 2 });
  const draft = validPage({ status: 'dirty', draftRevision: 'newer-revision' });
  const d = deps({ db: fakeDb({ [`cmsPages/${id}`]: live, [`cmsPages_drafts/${id}`]: draft }) });
  d.store.writeDraft = writeDraft;
  const save = createSavePageHandler(d);
  for (const body of [{ page: validPage() }, { page: validPage({ id: 'new' }), create: true }]) {
    const res = fakeRes();
    await save(adminReq(body), res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error.code, 'page-revision-conflict');
  }
  assert.deepEqual(d.db.read('cmsPages_drafts', id), draft);
  assert.deepEqual(d.db.read('cmsPages', id), live);
  assert.deepEqual(d.db.writes, []);
  assert.deepEqual(d.store.logs, []);
});

test('a page save can carry no seed flag: the validator refuses it, and a save writes the page whole', async () => {
  // Content blocks merge an edit onto the stored document, which is how an
  // edited block once kept `seeded: true` (adversarial review, 2026-09-24).
  // A page does not merge: the admin sends the whole page, the validator
  // names `seeded` and `seededAt` as unknown fields, and the draft is
  // written as sent — so a saved page is the operator's by construction.
  const d = deps();
  const refused = fakeRes();
  await createSavePageHandler(d)(adminReq({ page: { ...validPage(), seeded: true, seededAt: 'T0' } }), refused);
  assert.equal(refused.statusCode, 400);
  assert.match(refused.body.error.message, /seeded: unknown field/);
  assert.equal(d.store.writes.length, 0);

  const saved = fakeRes();
  await createSavePageHandler(d)(adminReq({ page: validPage(), create: true, expectedRevision: null }), saved);
  assert.equal(saved.statusCode, 200);
  assert.ok(!('seeded' in d.store.writes[0].fields));
});

test('cmsSavePage create asks for a create-only write and maps an existing id to 409', async () => {
  const created = deps();
  const createdRes = fakeRes();
  await createSavePageHandler(created)(adminReq({ create: true, page: validPage(), expectedRevision: null }), createdRes);
  assert.equal(createdRes.statusCode, 200);
  assert.equal(created.store.writes[0].createOnly, true);
  assert.equal(created.store.writes[0].rejectLive, true);

  const taken = deps();
  taken.store.writeDraft = async () => {
    throw new Error('ALREADY_EXISTS: cmsPages/scholarships');
  };
  const takenRes = fakeRes();
  await createSavePageHandler(taken)(adminReq({ create: true, page: validPage(), expectedRevision: null }), takenRes);
  assert.equal(takenRes.statusCode, 409);
  assert.match(takenRes.body.error.message, /already belongs to a page/);

  const edit = deps({ db: fakeDb({ 'cmsPages/scholarships': validPage({ revision: 4 }) }) });
  const editRes = fakeRes();
  await createSavePageHandler(edit)(adminReq({ page: validPage(), expectedRevision: 'live:4' }), editRes);
  assert.equal(editRes.statusCode, 200);
  assert.equal(edit.store.writes[0].createOnly, false);
  assert.equal(edit.store.writes[0].rejectLive, false);
});

test('cmsSavePage rejects an invalid page with 400 naming the block', async () => {
  const d = deps();
  const res = fakeRes();
  const page = validPage();
  page.sections[0].allowedBlocks = ['nope'];
  await createSavePageHandler(d)(adminReq({ page }), res);
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.error.message.includes("unknown block type 'nope'"));
  assert.equal(d.store.writes.length, 0);
});

test('cmsSavePage requires a token (401) and admin membership (403)', async () => {
  const d = deps();
  let res = fakeRes();
  await createSavePageHandler(d)({ method: 'POST', headers: {}, body: { page: validPage() } }, res);
  assert.equal(res.statusCode, 401);
  res = fakeRes();
  await createSavePageHandler(d)(
    { method: 'POST', headers: { authorization: `Bearer ${NON_ADMIN_TOKEN}` }, body: { page: validPage() } },
    res,
  );
  assert.equal(res.statusCode, 403);
  assert.equal(d.store.writes.length, 0);
});

test('cmsSavePage rejects non-POST', async () => {
  const res = fakeRes();
  await createSavePageHandler(deps())({ method: 'GET', headers: {} }, res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.Allow, 'POST');
});

test('cmsSavePage refuses to flip systemPage true -> false (live doc)', async () => {
  const db = fakeDb({ 'cmsPages/home': { id: 'home', systemPage: true } });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(
    adminReq({ page: validPage({ id: 'home', path: '/home', systemPage: false }), expectedRevision: 'live:0' }),
    res,
  );
  assert.equal(res.statusCode, 403);
  assert.ok(res.body.error.message.includes('systemPage'));
  assert.equal(d.store.writes.length, 0);
});

test('cmsSavePage refuses the flip when only the DRAFT says systemPage', async () => {
  const db = fakeDb({ 'cmsPages_drafts/home': { id: 'home', systemPage: true } });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(
    adminReq({ page: validPage({ id: 'home', path: '/home', systemPage: false }), expectedRevision: '["draft",null,null]' }),
    res,
  );
  assert.equal(res.statusCode, 403);
  assert.equal(d.store.writes.length, 0);
});

test('cmsSavePage still allows editing a system page that stays systemPage', async () => {
  const db = fakeDb({ 'cmsPages/home': { id: 'home', systemPage: true } });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(
    adminReq({ page: validPage({ id: 'home', path: '/home', systemPage: true }), expectedRevision: 'live:0' }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(d.store.writes.length, 1);
});

// ------------------------------------- cmsSavePage system page path drift

test('cmsSavePage refuses to move a system page off its mounted route', async () => {
  const db = fakeDb({ 'cmsPages/schedule': { id: 'schedule', path: '/schedule', systemPage: true } });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(
    adminReq({ page: validPage({ id: 'schedule', path: '/agenda', systemPage: true }), expectedRevision: 'live:0' }),
    res,
  );
  assert.equal(res.statusCode, 403);
  assert.ok(res.body.error.message.includes('/schedule'), res.body.error.message);
  assert.equal(d.store.writes.length, 0);
});

test('cmsSavePage refuses the move when only the DRAFT stores the path', async () => {
  const db = fakeDb({
    'cmsPages_drafts/schedule': { id: 'schedule', path: '/schedule', systemPage: true },
  });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(
    adminReq({ page: validPage({ id: 'schedule', path: '/agenda', systemPage: true }), expectedRevision: '["draft",null,null]' }),
    res,
  );
  assert.equal(res.statusCode, 403);
  assert.equal(d.store.writes.length, 0);
});

test('cmsSavePage still saves a system page edited at the path it already has', async () => {
  // Everything else about a system page stays editable — the label the
  // navigation renders most of all.
  const db = fakeDb({ 'cmsPages/schedule': { id: 'schedule', path: '/schedule', systemPage: true } });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(
    adminReq({
      page: validPage({ id: 'schedule', path: '/schedule', label: 'Programme', systemPage: true }),
      expectedRevision: 'live:0',
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(d.store.writes.length, 1);
});

test('cmsSavePage leaves a generic page free to change its path', async () => {
  const db = fakeDb({ 'cmsPages/scholarships': { id: 'scholarships', path: '/scholarships', systemPage: false } });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(adminReq({ page: validPage({ path: '/bursaries' }), expectedRevision: 'live:0' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(d.store.writes.length, 1);
});

test('cmsSavePage allows systemPage:false on brand-new and non-system pages', async () => {
  const db = fakeDb({ 'cmsPages/extra': { id: 'extra', systemPage: false } });
  const d = deps({ db });
  let res = fakeRes();
  await createSavePageHandler(d)(adminReq({ page: validPage({ id: 'extra', path: '/extra' }), expectedRevision: 'live:0' }), res);
  assert.equal(res.statusCode, 200);
  res = fakeRes();
  await createSavePageHandler(d)(adminReq({ page: validPage(), create: true, expectedRevision: null }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(d.store.writes.length, 2);
});

// --------------------------------------------- cmsSavePage path uniqueness

test('cmsSavePage rejects a path already used by another LIVE page', async () => {
  const db = fakeDb({ 'cmsPages/faq': { id: 'faq', path: '/scholarships', systemPage: false } });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(adminReq({ page: validPage(), create: true, expectedRevision: null }), res);
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.error.message.includes("already used by page 'faq'"));
  assert.equal(d.store.writes.length, 0);
});

test('cmsSavePage rejects a path already used by another DRAFT page', async () => {
  const db = fakeDb({ 'cmsPages_drafts/faq': { id: 'faq', path: '/scholarships', systemPage: false } });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(adminReq({ page: validPage(), create: true, expectedRevision: null }), res);
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.error.message.includes("already used by page 'faq'"));
  assert.equal(d.store.writes.length, 0);
});

test('cmsSavePage allows re-saving a page under its own unchanged path', async () => {
  const db = fakeDb({
    'cmsPages/scholarships': { id: 'scholarships', path: '/scholarships', systemPage: false },
    'cmsPages_drafts/scholarships': { id: 'scholarships', path: '/scholarships', systemPage: false, status: 'clean' },
  });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(adminReq({ page: validPage(), expectedRevision: '["draft",null,null]' }), res);
  assert.equal(res.statusCode, 200);
});

test('cmsSavePage allows two different pages with different paths', async () => {
  const db = fakeDb({ 'cmsPages/faq': { id: 'faq', path: '/faq', systemPage: false } });
  const d = deps({ db });
  const res = fakeRes();
  await createSavePageHandler(d)(adminReq({ page: validPage(), create: true, expectedRevision: null }), res);
  assert.equal(res.statusCode, 200);
});

test('cmsSavePage records an admin_logs entry via the store', async () => {
  const d = deps();
  await createSavePageHandler(d)(adminReq({ page: validPage(), create: true, expectedRevision: null }), fakeRes());
  assert.equal(d.store.logs.length, 1);
  const entry = d.store.logs[0];
  assert.equal(entry.action, 'cmsSavePage');
  assert.equal(entry.docPath, 'cmsPages_drafts/scholarships');
  assert.deepEqual(entry.actor, { uid: 'admin1', email: 'admin@example.org' });
});

test('cmsSavePage succeeds even when the admin log throws', async () => {
  const store = fakeStore();
  store.logAdminAction = async () => { throw new Error('down'); };
  const res = fakeRes();
  await createSavePageHandler(deps({ store }))(adminReq({ page: validPage(), create: true, expectedRevision: null }), res);
  assert.equal(res.statusCode, 200);
});

test('cmsSavePage maps a store failure to 500 without a stack leak', async () => {
  const store = { async writeDraft() { throw new Error('firestore exploded at /internal/path'); } };
  const res = fakeRes();
  await createSavePageHandler(deps({ store }))(adminReq({ page: validPage(), create: true, expectedRevision: null }), res);
  assert.equal(res.statusCode, 500);
  assert.ok(!res.body.error.message.includes('exploded'));
});

// ----------------------------------------------------------- cmsDeletePage

test('cmsDeletePage refuses to delete a systemPage (live doc)', async () => {
  const db = fakeDb({ 'cmsPages/home': { id: 'home', systemPage: true } });
  const d = deps({ db });
  const res = fakeRes();
  await createDeletePageHandler(d)(adminReq({ id: 'home' }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(d.store.deletes.length, 0);
});

test('cmsDeletePage refuses when only the DRAFT is a systemPage', async () => {
  const db = fakeDb({ 'cmsPages_drafts/home': { id: 'home', systemPage: true } });
  const d = deps({ db });
  const res = fakeRes();
  await createDeletePageHandler(d)(adminReq({ id: 'home' }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(d.store.deletes.length, 0);
});

test('cmsDeletePage deletes both revisions of a non-system page and logs', async () => {
  const db = fakeDb({
    'cmsPages/extra': { id: 'extra', systemPage: false },
    'cmsPages_drafts/extra': { id: 'extra', systemPage: false, status: 'clean' },
  });
  const d = deps({ db });
  const res = fakeRes();
  await createDeletePageHandler(d)(adminReq({ id: 'extra' }), res);
  assert.equal(res.statusCode, 200);
  const { tx, verify, now: _now, actor, ...target } = d.store.deletes[0];
  assert.deepEqual(target, { db, collection: 'cmsPages', docId: 'extra' });
  assert.equal(actor.email, 'admin@example.org');
  assert.equal(typeof tx.get, 'function');
  assert.equal(typeof verify, 'function');
  assert.equal(d.store.logs[0].action, 'cmsDeletePage');
  assert.equal(d.store.logs[0].docPath, 'cmsPages/extra');
});

test('cmsDeletePage answers a page that is already gone with the same success and no revision', async () => {
  const res = fakeRes();
  await createDeletePageHandler(deps())(adminReq({ id: 'ghost' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { id: 'ghost', deleted: true, publishedRevision: null });
});

// Issue #1790: a repeat or a concurrent second delete gets the same success
// with no revision; only the delete that removed the page logs.
test('cmsDeletePage repeated or sent twice at once deletes once with one audit row', async () => {
  const seed = {
    'cmsPages/extra': { id: 'extra', systemPage: false, revision: 2 },
    'cmsPages_drafts/extra': { id: 'extra', systemPage: false, status: 'clean' },
  };
  const db = fakeDb(seed);
  const handler = createDeletePageHandler(deps({ db, store: require('./store.cjs') }));
  const first = fakeRes();
  await handler(adminReq({ id: 'extra' }), first);
  const again = fakeRes();
  await handler(adminReq({ id: 'extra' }), again);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.publishedRevision, 2);
  assert.deepEqual(again.body, { id: 'extra', deleted: true, publishedRevision: null });
  assert.equal(db.ids('admin_logs').length, 1);

  const raced = fakeDb(seed);
  const racing = createDeletePageHandler(deps({ db: raced, store: require('./store.cjs') }));
  const a = fakeRes();
  const b = fakeRes();
  await Promise.all([racing(adminReq({ id: 'extra' }), a), racing(adminReq({ id: 'extra' }), b)]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.deepEqual([a.body.publishedRevision, b.body.publishedRevision].sort(), [2, null]);
  assert.equal(raced.read('cmsPages', 'extra'), undefined);
  assert.equal(raced.ids('admin_logs').length, 1);
});

test('cmsDeletePage gates on admin', async () => {
  const d = deps({ db: fakeDb({ 'cmsPages/extra': { systemPage: false } }) });
  const res = fakeRes();
  await createDeletePageHandler(d)({ method: 'POST', headers: {}, body: { id: 'extra' } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(d.store.deletes.length, 0);
});

test('cmsDeletePage rejects a malformed id before touching the db', async () => {
  const res = fakeRes();
  await createDeletePageHandler(deps())(adminReq({ id: '../config' }), res);
  assert.equal(res.statusCode, 400);
});


test('validatePageDoc accepts empty allowedBlocks on custom sections', () => {
  const page = validPage();
  page.sections[0].allowedBlocks = [];
  assert.deepEqual(validatePageDoc(page), { ok: true, errors: [] });
});

test('validatePageDoc retains built-in block restrictions in data and default blocks', () => {
  const page = validPage({ id: 'home', path: '/', systemPage: true });
  page.sections[0].id = 'hero';
  page.sections[0].allowedBlocks = ['text', 'cta', 'image'];
  assert.equal(validatePageDoc(page).ok, true);
  page.sections[0].allowedBlocks = [];
  assert.equal(validatePageDoc(page).ok, false);
  page.sections[0].allowedBlocks = ['richtext'];
  assert.ok(validatePageDoc(page).errors.some((error) => error.startsWith('sections[0].allowedBlocks[0]:')));
  page.sections[0].allowedBlocks = ['text', 'cta', 'image'];
  page.sections[0].defaultBlocks[0].blockType = 'richtext';
  assert.ok(validatePageDoc(page).errors.some((error) => error.startsWith('sections[0].defaultBlocks[0].blockType:')));
});
