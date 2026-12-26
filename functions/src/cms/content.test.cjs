'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createCmsCreateContentHandler,
  createCmsUpdateContentHandler,
  createCmsDeleteContentHandler: createDeleteContent,
  createCmsMoveContentHandler: createMoveContent,
  DELETE_FIELD_SENTINEL,
  internals,
} = require('./content.cjs');
const { makeFakeDb: makeBareFakeDb } = require('./firestoreFake.cjs');
const { createStampedPublishHandler } = require('./publishStampsFake.cjs');
const { withShownRecord } = require('./shownRecordFake.cjs');
const { publishDocs } = require('./store.cjs');
const { BLOCK_TYPES } = require('shared/blockTypes');

const createCmsDeleteContentHandler = withShownRecord(createDeleteContent, (body) => (
  body.collection ? [body.collection, body.docId] : ['cmsContent', body.section && `${body.section}__${body.field}`]));
const createCmsMoveContentHandler = withShownRecord(createMoveContent, (body) => ['cmsContent', body.docId]);

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the document the file's getConfig describes.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.org'], staffEmails: ['staff@example.org'] };
const TEST_PAGE = {
  id: 'test-page',
  sections: ['hero', 'faq', 'info', 'sponsor_packages', 'stats'].map((id) => ({
    id,
    allowedBlocks: Object.keys(BLOCK_TYPES),
    maxBlocks: 100,
  })),
};
const makeFakeDb = (seed = {}) => makeBareFakeDb({
  'config/bootstrap': BOOTSTRAP_DOC,
  'cmsPages/test-page': TEST_PAGE,
  ...seed,
});

const NOW = 1_750_000_000_000;
const now = () => NOW;
const ADMIN = { uid: 'admin1', email: 'admin@example.org', email_verified: true };
const USER = { uid: 'user1', email: 'user@example.org', email_verified: true };

function fakeAuth() {
  return {
    async verifyIdToken(t) {
      if (t === 'admin-token') return ADMIN;
      if (t === 'user-token') return USER;
      throw new Error('auth/argument-error');
    },
  };
}

const getConfig = async () => ({ bootstrap: { adminEmails: ['admin@example.org'] } });

const VALID_SESSION_FIELDS = Object.freeze({
  title: 'Test session',
  description: 'Test description',
  dayId: 'day-2',
  startTime: '09:00',
  endTime: '10:00',
});

function req({ method = 'POST', token = 'admin-token', body = {}, rawBody = false } = {}) {
  let requestBody = body;
  if (!rawBody) {
    const collection = body.collection ?? 'cmsContent';
    requestBody = {
      ...body,
      ...(collection === 'cmsContent' && body.section && body.fields && !body.pageId
        ? { pageId: 'test-page' }
        : {}),
      ...(collection === 'cmsSchedule' && body.fields
        ? { fields: { ...VALID_SESSION_FIELDS, ...body.fields } }
        : {}),
    };
  }
  return {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: requestBody,
  };
}

/** Response fake capturing status + JSON body. */
function fakeRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    set(name, value) {
      res.headers[name] = value;
      return res;
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

function deps(db, overrides = {}) {
  return { db, auth: fakeAuth(), getConfig, now, log: { warn() {}, error() {} }, ...overrides };
}

// --- admin gate + method ----------------------------------------------------

test('mutation handlers: no token → 401, non-admin → 403, non-POST → 405', async () => {
  const db = makeFakeDb();
  for (const create of [
    createCmsCreateContentHandler,
    createCmsUpdateContentHandler,
    createCmsDeleteContentHandler,
    createCmsMoveContentHandler,
  ]) {
    const handler = create(deps(db));

    let res = fakeRes();
    await handler(req({ token: null }), res);
    assert.equal(res.statusCode, 401);

    res = fakeRes();
    await handler(req({ token: 'user-token' }), res);
    assert.equal(res.statusCode, 403);

    res = fakeRes();
    await handler(req({ method: 'GET' }), res);
    assert.equal(res.statusCode, 405);
  }
  // Nothing was written by any rejected call.
  assert.equal(db.writes.length, 0);
});

// --- resolveTarget / validateFields -----------------------------------------

test('resolveTarget keys cmsContent by section+field and rejects bad keys', () => {
  const ok = internals.resolveTarget({ collection: 'cmsContent', section: 'hero', field: 'title' });
  assert.deepEqual(ok, { ok: true, collection: 'cmsContent', docId: 'hero__title', extraFields: { section: 'hero', field: 'title' } });
  assert.equal(internals.resolveTarget({ section: 'hero' }).ok, false); // field missing, default collection
  assert.equal(internals.resolveTarget({ collection: 'cmsContent', section: 'he ro', field: 'x' }).ok, false);
  assert.equal(internals.resolveTarget({ collection: 'users', docId: 'x' }).ok, false);
  assert.equal(internals.resolveTarget({ collection: 'cmsSchedule' }).ok, false); // docId missing
  assert.equal(internals.resolveTarget({ collection: 'cmsSchedule', docId: 'a/b' }).ok, false);
  assert.equal(internals.resolveTarget({ collection: 'cmsSchedule', docId: 'sess-1' }).ok, true);
});

test('validateFields rejects non-objects and reserved keys', () => {
  assert.equal(internals.validateFields(undefined).ok, true);
  assert.equal(internals.validateFields({ value: 'x' }).ok, true);
  assert.equal(internals.validateFields('nope').ok, false);
  assert.equal(internals.validateFields([1]).ok, false);
  assert.equal(internals.validateFields({ revision: 3 }).ok, false);
  assert.equal(internals.validateFields({ publishedBy: 'x' }).ok, false);
});

// --- cmsCreateContent ---------------------------------------------------------

test('cmsCreateContent writes a dirty draft only — never the live collection', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'title', fields: { blockType: 'text', value: 'Welcome' }, visible: true } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  // savedAt is the draft's new stamp, which a Save and publish sends back (#1790).
  assert.deepEqual(res.body, { docPath: 'cmsContent_drafts/hero__title', docId: 'hero__title', status: 'dirty', savedAt: now() });

  const draft = db.read('cmsContent_drafts', 'hero__title');
  assert.equal(draft.value, 'Welcome');
  assert.equal(draft.section, 'hero');
  assert.equal(draft.field, 'title');
  assert.equal(draft.status, 'dirty');
  assert.equal(draft.basedOnRevision, null);
  assert.equal(db.read('cmsContent', 'hero__title'), undefined);
  assert.equal(db.writes.some((w) => w.path.startsWith('cmsContent/')), false);

  // Admin audit entry with the fixed shape.
  const logIds = db.ids('admin_logs');
  assert.equal(logIds.length, 1);
  const entry = db.read('admin_logs', logIds[0]);
  assert.deepEqual(entry, {
    action: 'cms-create-content',
    docPath: 'cmsContent_drafts/hero__title',
    uid: ADMIN.uid,
    email: ADMIN.email,
    at: new Date(NOW),
  });
});

test('cmsCreateContent sanitizes rich text before validation and storage', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({
      body: {
        section: 'info',
        field: 'body',
        fields: {
          blockType: 'richtext',
          value: '<p onclick="bad()"><strong>Kept</strong> <a href="javascript:bad()">link</a></p>' +
            '<img src="data:image/png;base64,abc"><iframe class="ql-video">gone</iframe>' +
            '<span class="ql-formula" data-value="x"></span>',
        },
      },
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(
    db.read('cmsContent_drafts', 'info__body').value,
    '<p><strong>Kept</strong> <a>link</a></p>',
  );
});

test('cmsCreateContent rejects required rich text emptied by sanitization', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({
      body: {
        section: 'info',
        field: 'body',
        fields: { blockType: 'richtext', value: '<img src="x"><video>gone</video>' },
      },
    }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^value: this cannot be empty/);
  assert.equal(db.read('cmsContent_drafts', 'info__body'), undefined);
});

test('cmsCreateContent → 409 when a draft or live doc already exists', async () => {
  const db = makeFakeDb({ 'cmsContent_drafts/hero__title': { value: 'x', status: 'dirty', visible: true } });
  let res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'title', fields: { blockType: 'text', value: 'y' } } }),
    res,
  );
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'already-exists');

  const db2 = makeFakeDb({ 'cmsContent/hero__title': { value: 'live', visible: true, revision: 1 } });
  res = fakeRes();
  await createCmsCreateContentHandler(deps(db2))(
    req({ body: { section: 'hero', field: 'title', fields: { blockType: 'text', value: 'y' } } }),
    res,
  );
  assert.equal(res.statusCode, 409);
});

test('cmsCreateContent: two racing creates → one 200, one 409, first draft intact', async () => {
  // Both requests pass the pre-write existence check (the second one's
  // reads happen before the first one's write lands); only the create()
  // precondition in writeDraft separates them.
  const db = makeFakeDb();
  const realCollection = db.collection.bind(db);
  let winnerLanded = false;
  db.collection = (name) => {
    const col = realCollection(name);
    if (name !== 'cmsContent_drafts' && name !== 'cmsContent') return col;
    return {
      ...col,
      doc: (id) => {
        const ref = col.doc(id);
        return {
          ...ref,
          get: async () => (winnerLanded
            ? { exists: false, data: () => undefined } // the loser's stale pre-check
            : ref.get()),
        };
      },
    };
  };
  const handler = createCmsCreateContentHandler(deps(db));
  const body = { section: 'hero', field: 'title', fields: { blockType: 'text', value: 'first' } };

  const res1 = fakeRes();
  await handler(req({ body }), res1);
  assert.equal(res1.statusCode, 200);

  winnerLanded = true; // second request read "no doc" before the first wrote
  const res2 = fakeRes();
  await handler(req({ body: { ...body, fields: { blockType: 'text', value: 'second' } } }), res2);
  assert.equal(res2.statusCode, 409);
  assert.equal(res2.body.error.code, 'already-exists');
  assert.equal(db.read('cmsContent_drafts', 'hero__title').value, 'first');
});

test('cmsCreateContent refuses a missing page, a removed section, and a disallowed block type by rule', async () => {
  for (const [body, rule] of [
    [{ section: 'hero', field: 'missing-page', fields: { blockType: 'text', value: 'x' } }, /^pageId:/],
    [{ pageId: 'test-page', section: 'removed', field: 'x', fields: { blockType: 'text', value: 'x' } }, /^section:/],
    [{
      pageId: 'home',
      section: 'sponsors',
      field: 'image',
      fields: { blockType: 'image', url: 'https://example.org/image.jpg', alt: 'Example' },
    }, /^blockType: this section cannot show that type/],
  ]) {
    const db = makeFakeDb({
      'cmsPages/home': {
        id: 'home', systemPage: true,
        sections: [{ id: 'sponsors', allowedBlocks: ['text'], maxBlocks: 2 }],
      },
    });
    const res = fakeRes();
    await createCmsCreateContentHandler(deps(db))(req({ body, rawBody: true }), res);
    assert.equal(res.statusCode, 400, JSON.stringify(res.body));
    assert.match(res.body.error.message, rule);
    assert.equal(db.ids('cmsContent_drafts').length, 0);
  }
});

test('cmsCreateContent uses the current page draft block limit', async () => {
  const db = makeFakeDb({
    'cmsPages/home': {
      id: 'home', systemPage: true,
      sections: [{ id: 'sponsors', allowedBlocks: ['text'], maxBlocks: 2 }],
    },
    'cmsContent/sponsors__lede': { section: 'sponsors', field: 'lede', blockType: 'text', value: 'Existing sponsor line', visible: true },
    'cmsPages_drafts/home': {
      id: 'home', systemPage: true,
      sections: [{ id: 'sponsors', allowedBlocks: ['text'], maxBlocks: 1 }],
      status: 'dirty',
    },
  });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({
      body: {
        pageId: 'home',
        section: 'sponsors',
        field: 'extra',
        fields: { blockType: 'text', value: 'Another sponsor line' },
      },
      rawBody: true,
    }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^blockType: this section already has its maximum of \d blocks/);
});

test('cmsCreateContent places the home hero lead image beside a full hero, and refuses a second image', async () => {
  const hero = { id: 'hero', allowedBlocks: ['text', 'cta', 'image'], maxBlocks: 2 };
  const image = { pageId: 'home', section: 'hero', fields: { blockType: 'image', url: 'https://example.org/hero.jpg', alt: 'The hall' } };
  const db = makeFakeDb({
    'cmsPages/home': { id: 'home', systemPage: true, sections: [hero] },
    'cmsContent/hero__title': { section: 'hero', field: 'title', blockType: 'text', value: 'Title', visible: true },
    'cmsContent/hero__subtitle': { section: 'hero', field: 'subtitle', blockType: 'text', value: 'Line', visible: true },
  });
  const first = fakeRes();
  await createCmsCreateContentHandler(deps(db))(req({ body: { ...image, field: 'image' }, rawBody: true }), first);
  assert.equal(first.statusCode, 200, JSON.stringify(first.body));
  const second = fakeRes();
  await createCmsCreateContentHandler(deps(db))(req({ body: { ...image, field: 'image2' }, rawBody: true }), second);
  assert.equal(second.statusCode, 400);
  assert.match(second.body.error.message, /^blockType: the home hero shows one picture/);
});

test('cmsCreateContent keeps the hero picture place for a published image whose draft changes type', async () => {
  const db = makeFakeDb({
    'cmsPages/home': { id: 'home', systemPage: true, sections: [{ id: 'hero', allowedBlocks: ['text', 'cta', 'image'], maxBlocks: 2 }] },
    'cmsContent/hero__title': { section: 'hero', field: 'title', blockType: 'text', value: 'Title', visible: true },
    'cmsContent/hero__photo': { section: 'hero', field: 'photo', blockType: 'image', url: 'https://example.org/a.jpg', alt: 'A', visible: true },
    'cmsContent_drafts/hero__photo': { section: 'hero', field: 'photo', blockType: 'cta', label: 'Go', url: '/schedule', status: 'dirty' },
  });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(req({
    body: { pageId: 'home', section: 'hero', field: 'image2', fields: { blockType: 'image', url: 'https://example.org/b.jpg', alt: 'B' } },
    rawBody: true,
  }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^blockType: the home hero shows one picture/);
});

test('cmsCreateContent serializes concurrent creates at maxBlocks', async () => {
  const db = makeFakeDb({
    'cmsPages_drafts/test-page': {
      id: 'test-page',
      sections: [{ id: 'hero', allowedBlocks: ['text'], maxBlocks: 1 }],
      status: 'dirty',
    },
  });
  const handler = createCmsCreateContentHandler(deps(db));
  const first = fakeRes();
  const second = fakeRes();
  db.beforeCommit = async () => {
    await handler(req({ body: {
      pageId: 'test-page', section: 'hero', field: 'second',
      fields: { blockType: 'text', value: 'Second' },
    }, rawBody: true }), second);
  };

  await handler(req({ body: {
    pageId: 'test-page', section: 'hero', field: 'first',
    fields: { blockType: 'text', value: 'First' },
  }, rawBody: true }), first);

  assert.equal(second.statusCode, 200);
  assert.equal(first.statusCode, 400);
  assert.match(first.body.error.message, /^blockType: this section already has its maximum of \d blocks/);
  assert.deepEqual(db.ids('cmsContent_drafts'), ['hero__second']);
});

test('cmsCreateContent serializes one section namespace across different pages', async () => {
  const section = { id: 'hero', allowedBlocks: ['text'], maxBlocks: 1 };
  const db = makeFakeDb({
    'cmsPages/page-a': { id: 'page-a', sections: [section] },
    'cmsPages/page-b': { id: 'page-b', sections: [section] },
  });
  const handler = createCmsCreateContentHandler(deps(db));
  const first = fakeRes();
  const second = fakeRes();
  db.beforeCommit = async () => {
    await handler(req({ body: {
      pageId: 'page-b', section: 'hero', field: 'second',
      fields: { blockType: 'text', value: 'Second' },
    }, rawBody: true }), second);
  };

  await handler(req({ body: {
    pageId: 'page-a', section: 'hero', field: 'first',
    fields: { blockType: 'text', value: 'First' },
  }, rawBody: true }), first);

  assert.equal(second.statusCode, 200);
  assert.equal(first.statusCode, 400);
  assert.match(first.body.error.message, /^blockType: this section already has its maximum of \d blocks/);
  assert.deepEqual(db.ids('cmsContent_drafts'), ['hero__second']);
});

test('content create and update enforce required block fields on the server', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/hero__image': {
      section: 'hero', field: 'image', blockType: 'image',
      url: 'https://example.org/image.jpg', alt: 'Example', status: 'clean',
    },
  });
  let res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: {
      pageId: 'test-page', section: 'hero', field: 'new-image',
      fields: { blockType: 'image', url: 'https://example.org/image.jpg', alt: '' },
    }, rawBody: true }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^alt: this cannot be empty/);

  res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: {
      section: 'hero', field: 'image', fields: { alt: DELETE_FIELD_SENTINEL },
    }, rawBody: true }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^alt: this cannot be empty/);
  assert.equal(db.read('cmsContent_drafts', 'hero__image').alt, 'Example');
});

test('a direct session create is refused when its end is not after its start', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: {
      collection: 'cmsSchedule',
      docId: 'backwards',
      fields: {
        title: 'Backwards', description: 'Invalid time order.', dayId: 'day-1',
        startTime: '12:00', endTime: '11:00',
      },
    }, rawBody: true }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^endTime: must be after startTime/);
  assert.equal(db.read('cmsSchedule_drafts', 'backwards'), undefined);
});

test('a save that names the draft it saw is refused when that draft changed', async () => {
  const at = new Date('2027-01-10T12:00:00.000Z');
  const event = { title: 'Clinic', flagship: false, status: 'dirty', basedOnRevision: 3, updatedAt: at };
  const save = async (docs, reviewedAt) => {
    const db = makeFakeDb(docs);
    const res = fakeRes();
    await createCmsUpdateContentHandler(deps(db))(req({
      body: { collection: 'cmsEvents', docId: 'clinic', fields: { flagship: true }, reviewedAt }, rawBody: true,
    }), res);
    return [res.statusCode, res.body.error?.code, db.read('cmsEvents_drafts', 'clinic')?.flagship];
  };
  const live = { 'cmsEvents/clinic': { title: 'Clinic', flagship: false, visible: true, revision: 3 } };
  const unseen = { ...live, 'cmsEvents_drafts/clinic': event };
  assert.deepEqual(await save(unseen, null), [409, 'stale-confirmation', false]);
  assert.deepEqual(await save(unseen, at.getTime() - 1), [409, 'stale-confirmation', false]);
  assert.deepEqual(await save(unseen, at.getTime()), [200, undefined, true]);
  assert.deepEqual(await save(live, null), [200, undefined, true]);
  assert.deepEqual(await save({ ...live, 'cmsEvents_drafts/clinic': { ...event, status: 'clean' } }, null), [200, undefined, true]);
  assert.equal((await save(unseen, 'now'))[0], 400);
});

test('leaving out starter text never hides words a colleague published meanwhile', async () => {
  const leaveOut = async (value) => {
    const db = makeFakeDb({
      'cmsContent/faq__wifi': { section: 'faq', field: 'wifi', blockType: 'text', value, visible: true, revision: 2 },
      'cmsContent_drafts/faq__wifi': { section: 'faq', field: 'wifi', blockType: 'text', value, visible: true, status: 'clean', basedOnRevision: 2 },
    });
    const res = fakeRes();
    await createCmsUpdateContentHandler(deps(db))(req({
      body: { collection: 'cmsContent', section: 'faq', field: 'wifi', fields: {}, visible: false, starterOnly: true, reviewedAt: null }, rawBody: true,
    }), res);
    return [res.statusCode, db.read('cmsContent_drafts', 'faq__wifi').visible];
  };
  assert.deepEqual(await leaveOut('[Replace] Is there wifi?'), [200, false]);
  assert.deepEqual(await leaveOut('Ask at the desk.'), [409, true]);
});

test('co-organizers are added to an event from before the field, after another save of it', async () => {
  const db = makeFakeDb({ 'cmsEvents/clinic': { title: 'Clinic', visible: true, revision: 1 } });
  const save = async (fields, expected) => {
    const res = fakeRes();
    await createCmsUpdateContentHandler(deps(db))(req({ body: { collection: 'cmsEvents', docId: 'clinic', fields, expected }, rawBody: true }), res);
    return res.statusCode;
  };
  const list = (name) => [{ name, website: null, logo: null }];
  // Both editors opened the event before either one saved.
  assert.equal(await save({ title: 'Clinic day' }, { title: 'Clinic' }), 200);
  assert.equal(await save({ coOrganizers: list('Example Library') }, {}), 200);
  assert.deepEqual(db.read('cmsEvents_drafts', 'clinic').coOrganizers, list('Example Library'));
  assert.equal(db.read('cmsEvents_drafts', 'clinic').title, 'Clinic day');
  // A third editor who still saw no list does not overwrite it.
  assert.equal(await save({ coOrganizers: list('Example College') }, {}), 409);
  assert.equal(await save({ coOrganizers: null }, { coOrganizers: list('Example Library') }), 200);
  assert.equal(db.read('cmsEvents_drafts', 'clinic').coOrganizers, null);
});

test('an event that was never published moves to a new address once', async () => {
  const draft = { title: 'Clinic', description: null, visible: false, status: 'dirty', basedOnRevision: null, updatedAt: new Date(1) };
  const move = async (db, body = {}) => {
    const res = fakeRes();
    await createCmsUpdateContentHandler(deps(db))(req({
      body: { collection: 'cmsEvents', docId: 'clinic', fields: { title: ' Clinic day ' }, expected: { title: 'Clinic' }, moveTo: 'clinic-day', ...body }, rawBody: true,
    }), res);
    return res;
  };
  const meeting = { joinUrl: 'https://meet.example.org/a', joinNotes: null, revision: '0123456789abcdef' };
  const db = makeFakeDb({ 'event_private/clinic': meeting, 'cmsEvents_drafts/clinic': draft, 'cmsEvents_drafts/taken': { ...draft, title: 'Other' } });
  const both = await Promise.all([move(db), move(db)]);
  const again = await move(db);
  assert.deepEqual([...both, again].map((res) => [res.statusCode, res.body.docId, res.body.savedAt]), Array(3).fill([200, 'clinic-day', both[0].body.savedAt]));
  assert.equal(db.read('cmsEvents_drafts', 'clinic'), undefined);
  assert.deepEqual([db.read('event_private', 'clinic'), db.read('event_private', 'clinic-day')], [undefined, meeting]);
  assert.deepEqual([db.read('cmsEvents_drafts', 'clinic-day').title, db.read('cmsEvents_drafts', 'clinic-day').visible], ['Clinic day', false]);
  assert.equal(db.ids('admin_logs').length, 1);
  assert.deepEqual(db.read('admin_logs', db.ids('admin_logs')[0]).details, { from: 'cmsEvents_drafts/clinic' });

  const taken = await move(db, { docId: 'clinic-day', fields: { title: 'Clinic day' }, expected: undefined, moveTo: 'taken' });
  assert.deepEqual([taken.statusCode, taken.body.error.message], [409, 'slug: another event already uses "taken"']);
  assert.equal(db.read('cmsEvents_drafts', 'taken').title, 'Other');
  assert.equal((await move(db, { docId: 'clinic-day', moveTo: 'Not An Address' })).statusCode, 400);
  assert.equal((await move(db, { collection: 'cmsTimeline', docId: 'entry' })).statusCode, 400);
});

test('a published event keeps its address', async () => {
  const db = makeFakeDb({ 'cmsEvents/clinic': { title: 'Clinic', visible: true, revision: 1 } });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(req({
    body: { collection: 'cmsEvents', docId: 'clinic', fields: { title: 'Clinic' }, moveTo: 'clinic-day' }, rawBody: true,
  }), res);
  assert.deepEqual([res.statusCode, res.body.error.code], [409, 'address-locked']);
  assert.equal(db.read('cmsEvents_drafts', 'clinic-day'), undefined);
});

test('an unrelated session edit preserves valid legacy 12-hour clocks', async () => {
  const db = makeFakeDb({
    'cmsSchedule_drafts/legacy': {
      title: 'Legacy session',
      description: 'Before the edit.',
      dayId: 'day-1',
      startTime: '9:00 AM',
      endTime: '10:00 AM',
      status: 'dirty',
    },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: {
      collection: 'cmsSchedule',
      docId: 'legacy',
      fields: { description: 'After the edit.' },
    }, rawBody: true }),
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsSchedule_drafts', 'legacy').startTime, '9:00 AM');
  assert.equal(db.read('cmsSchedule_drafts', 'legacy').endTime, '10:00 AM');
  assert.equal(db.read('cmsSchedule_drafts', 'legacy').description, 'After the edit.');
});

test('cmsCreateContent → 400 on unknown collection, bad keys, reserved fields', async () => {
  const db = makeFakeDb();
  const handler = createCmsCreateContentHandler(deps(db));
  for (const body of [
    { collection: 'admin_logs', docId: 'x' },
    { collection: 'cmsContent', section: 'hero' },
    { collection: 'cmsContent', section: 'hero', field: 'bad key' },
    { collection: 'cmsContent', section: 'hero', field: 'title', fields: { status: 'clean' } },
    { collection: 'cmsSchedule', docIds: ['no-docId'] },
  ]) {
    const res = fakeRes();
    await handler(req({ body }), res);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assert.equal(db.writes.length, 0);
});

test('cmsCreateContent handles non-cmsContent collections by explicit docId', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsOrganizations', docId: 'org-1', fields: { name: 'Acme' }, visible: false } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const draft = db.read('cmsOrganizations_drafts', 'org-1');
  assert.equal(draft.name, 'Acme');
  assert.equal(draft.visible, false);
});

// --- cmsUpdateContent ---------------------------------------------------------

test('cmsUpdateContent merges fields onto the existing draft; live stays untouched', async () => {
  const db = makeFakeDb({
    'cmsContent/hero__title': { value: 'live', section: 'hero', field: 'title', visible: true, revision: 2 },
    'cmsContent_drafts/hero__title': {
      value: 'draft', subtitle: 'keep-me', section: 'hero', field: 'title',
      visible: true, status: 'clean', basedOnRevision: 2,
    },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'title', fields: { blockType: 'text', value: 'edited' } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const draft = db.read('cmsContent_drafts', 'hero__title');
  assert.equal(draft.value, 'edited');
  assert.equal(draft.subtitle, 'keep-me'); // unspecified fields survive
  assert.equal(draft.status, 'dirty');
  assert.equal(draft.basedOnRevision, 2);
  assert.equal(db.read('cmsContent', 'hero__title').value, 'live');
  assert.equal(db.writes.some((w) => w.path.startsWith('cmsContent/')), false);
});

test('cmsUpdateContent sanitizes a merged legacy rich-text value even when another field changes', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/faq__answer': {
      section: 'faq',
      field: 'answer',
      blockType: 'faq_item',
      question: 'What changed?',
      answer: '<p onclick="bad()">The answer.</p><script>bad()</script>',
      status: 'dirty',
    },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { section: 'faq', field: 'answer', fields: { question: 'What is new?' } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const draft = db.read('cmsContent_drafts', 'faq__answer');
  assert.equal(draft.question, 'What is new?');
  assert.equal(draft.answer, '<p>The answer.</p>');
});

test('cmsUpdateContent applies rich-text deletion before required validation and keeps the prior draft on refusal', async () => {
  const original = {
    section: 'faq',
    field: 'answer',
    blockType: 'faq_item',
    question: 'What changed?',
    answer: '<p>The answer.</p>',
    status: 'dirty',
  };
  const db = makeFakeDb({ 'cmsContent_drafts/faq__answer': original });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { section: 'faq', field: 'answer', fields: { answer: DELETE_FIELD_SENTINEL } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^answer: this cannot be empty/);
  assert.deepEqual(db.read('cmsContent_drafts', 'faq__answer'), original);
});

test('cmsUpdateContent drops a field explicitly marked with DELETE_FIELD_SENTINEL', async () => {
  // A cmsContent block switching type (apps/web/src/admin) needs to clear
  // the OLD type's now-irrelevant fields, which the merge-onto-the-prior-
  // draft semantics above would otherwise strand on the doc forever.
  const db = makeFakeDb({
    'cmsContent_drafts/faq__q1': {
      question: 'keep', answer: 'stale-answer', section: 'faq', field: 'q1',
      visible: true, status: 'clean', basedOnRevision: 2,
    },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({
      body: {
        section: 'faq',
        field: 'q1',
        fields: { blockType: 'text', value: 'now text', answer: DELETE_FIELD_SENTINEL },
      },
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const draft = db.read('cmsContent_drafts', 'faq__q1');
  assert.equal(draft.value, 'now text');
  assert.equal(draft.question, 'keep'); // unspecified fields still survive
  assert.equal('answer' in draft, false); // explicitly cleared, not merely nulled
});

test('cmsCreateContent also honors DELETE_FIELD_SENTINEL (defensive; no base to strand)', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({
      body: {
        section: 'hero',
        field: 'title',
        fields: { blockType: 'text', value: 'Welcome', extra: DELETE_FIELD_SENTINEL },
      },
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const draft = db.read('cmsContent_drafts', 'hero__title');
  assert.equal(draft.value, 'Welcome');
  assert.equal('extra' in draft, false);
});

test('cmsUpdateContent forks a draft from the live doc when only the live doc exists', async () => {
  const db = makeFakeDb({
    'cmsContent/hero__title': { value: 'live', extra: 'field', section: 'hero', field: 'title', visible: true, revision: 6 },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'title', fields: { blockType: 'text', value: 'edited' } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const draft = db.read('cmsContent_drafts', 'hero__title');
  assert.equal(draft.value, 'edited');
  assert.equal(draft.extra, 'field');
  assert.equal(draft.basedOnRevision, 6);
  assert.equal(draft.status, 'dirty');
});

test('moving a seeded block that reads the settings saves the words visitors see', async () => {
  const db = makeFakeDb({ 'cmsContent/info__where': {
    section: 'info', field: 'where', blockType: 'fact', label: 'Where', value: 'Old hall', note: 'Old street', order: 1, visible: true, seeded: true,
  } });
  const event = { venue: { name: 'New hall' } };
  const handler = createCmsUpdateContentHandler(deps(db, { getConfig: async () => ({ ...await getConfig(), event }) }));
  const res = fakeRes();
  await handler(req({ body: { section: 'info', field: 'where', fields: { order: 3 } } }), res);
  assert.equal(res.statusCode, 200);
  const draft = db.read('cmsContent_drafts', 'info__where');
  assert.deepEqual([draft.value, 'note' in draft, draft.order, 'seeded' in draft], ['New hall', false, 3, false]);
});

test('cmsUpdateContent → 404 when neither draft nor live doc exists', async () => {
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(makeFakeDb()))(
    req({ body: { section: 'hero', field: 'title', fields: { value: 'x' } } }),
    res,
  );
  assert.equal(res.statusCode, 404);
});

// --- cmsMoveContent -----------------------------------------------------------

const ORPHAN = {
  section: 'removed', field: 'answer', blockType: 'faq_item',
  question: 'When do doors open?', answer: 'At nine.', order: 1, visible: true,
};
const MOVE_REQUEST = { docId: 'removed__answer', pageId: 'test-page', section: 'faq' };
const PUBLISHER_ENV = { EVENT_SITE_PUBLISHER_JOB: 'publisher-fixture', EVENT_FIREBASE_PROJECT_ID: 'project-fixture' };

test('draft recovery preserves the public page until the ordinary Publish flow runs', async () => {
  const db = makeFakeDb({
    'cmsContent/faq__existing': { ...ORPHAN, section: 'faq', field: 'existing', answer: 'Use the east entrance.' },
    'cmsContent/removed__answer': { ...ORPHAN, revision: 4 },
    'cmsContent_drafts/removed__answer': { ...ORPHAN, answer: 'At ten.', status: 'dirty', basedOnRevision: 4 },
    'cmsContent/removed__parking': { ...ORPHAN, field: 'parking', question: 'Where is parking?', answer: 'Lot B.' },
    'cmsVersionHistory/source': { docPath: 'cmsContent/removed__answer', revision: 4 },
    'config/launch': { comingSoon: true },
  });
  // The public site reads the visible live docs (generate-content and the
  // live listener), so the page holds what that read returns.
  async function publicPageBlocks() {
    const snap = await db.collection('cmsContent').where('visible', '==', true).get();
    const { sections } = db.read('cmsPages', 'test-page');
    return snap.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((block) => sections.some(({ id }) => id === block.section));
  }
  const before = await publicPageBlocks();
  let publisherCalls = 0;
  const move = createCmsMoveContentHandler(deps(db, {
    asDraft: true, env: PUBLISHER_ENV, fetchImpl: async () => { publisherCalls += 1; },
  }));
  const edited = fakeRes();
  await move(req({ body: MOVE_REQUEST }), edited);
  assert.equal(edited.statusCode, 200);
  assert.deepEqual(edited.body, { docId: 'faq__answer', status: 'dirty' });
  assert.equal(db.read('cmsMeta', 'pending').counts.cmsContent, 1);
  const moved = db.read('cmsContent_drafts', 'faq__answer');
  assert.equal(moved.answer, 'At ten.');
  assert.equal(moved.status, 'dirty');
  assert.equal(moved.basedOnRevision, null);
  assert.equal(moved.order, 2);
  assert.equal(db.read('cmsContent', 'removed__answer'), undefined);
  assert.equal(db.read('cmsContent_drafts', 'removed__answer'), undefined);
  assert.equal(db.read('cmsContent', 'faq__answer'), undefined);

  const publishedOnly = fakeRes();
  await move(req({ body: { ...MOVE_REQUEST, docId: 'removed__parking' } }), publishedOnly);
  assert.equal(publishedOnly.statusCode, 200);
  assert.equal(db.read('cmsMeta', 'pending').counts.cmsContent, 2);
  assert.deepEqual(await publicPageBlocks(), before);
  assert.deepEqual(db.ids('cmsPublishQueue'), []);
  assert.deepEqual(db.ids('cmsVersionHistory'), ['source']);
  assert.equal(db.read('config', 'launch').comingSoon, true);
  assert.equal(publisherCalls, 0);

  const published = fakeRes();
  await createStampedPublishHandler(deps(db, { env: {} }))(req({ body: { all: true } }), published);
  assert.equal(published.statusCode, 200);
  assert.deepEqual(published.body.results.cmsContent.published, ['faq__answer', 'faq__parking']);
  assert.equal(db.read('cmsMeta', 'pending').counts.cmsContent, 0);
  assert.equal(db.read('cmsContent_drafts', 'faq__answer').status, 'clean');
  assert.deepEqual((await publicPageBlocks()).map(({ id, answer }) => [id, answer]), [
    ['faq__existing', 'Use the east entrance.'], ['faq__answer', 'At ten.'], ['faq__parking', 'Lot B.'],
  ]);
});

test('cmsMoveContent moves a seeded block that reads the settings with the words the list shows', async () => {
  const db = makeFakeDb({
    'cmsContent/travel_venue__venue_name': {
      section: 'travel_venue', field: 'venue_name', blockType: 'text', value: 'Old hall', visible: true, order: 1, seeded: true, revision: 1,
    },
    'cmsPages/about': { path: '/about', visible: true, sections: [{ id: 'about_main', label: 'Main', maxBlocks: 20 }] },
  });
  const event = { venue: { name: 'New hall' } };
  const res = fakeRes();
  await createCmsMoveContentHandler(deps(db, { getConfig: async () => ({ ...await getConfig(), event }), asDraft: true }))(
    req({ body: { docId: 'travel_venue__venue_name', pageId: 'about', section: 'about_main' } }), res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read('cmsContent_drafts', 'about_main__venue_name').value, 'New hall');
});

test('cmsMoveContent publishes to the next available destination key and keeps edits private', async () => {
  const db = makeFakeDb({
    'cmsContent/removed__answer': { ...ORPHAN, revision: 4 },
    'cmsContent_drafts/removed__answer': { ...ORPHAN, answer: 'At ten.', status: 'dirty', basedOnRevision: 4 },
    'cmsContent/faq__answer': { ...ORPHAN, section: 'faq', order: 7, revision: 2 },
    'cmsVersionHistory/previous-destination': { docPath: 'cmsContent/faq__answer-2', revision: 3 },
    'cmsVersionHistory/source': { docPath: 'cmsContent/removed__answer', revision: 4 },
    'config/launch': { comingSoon: true },
  });
  let publisherInvocations = 0;
  const move = createCmsMoveContentHandler(deps(db, {
    env: PUBLISHER_ENV,
    fetchImpl: async (url, request) => {
      if (url.includes('metadata.google.internal')) {
        return { ok: true, json: async () => ({ access_token: 'fixture-token' }) };
      }
      publisherInvocations += 1;
      const [queueId] = db.ids('cmsPublishQueue');
      assert.equal(db.read('cmsPublishQueue', queueId).status, 'done');
      assert.equal(db.read('cmsContent', 'faq__answer-2').answer, 'At nine.');
      assert.equal(db.read('config', 'launch').comingSoon, true, 'a publish leaves the coming-soon page up');
      assert.deepEqual(JSON.parse(request.body).overrides.containerOverrides[0].env,
        [{ name: 'PUBLISH_QUEUE_ID', value: queueId }]);
      return { ok: true, json: async () => ({}) };
    },
  }));
  const res = fakeRes();
  await move(req({ body: MOVE_REQUEST }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.docId, 'faq__answer-2');
  assert.equal(res.body.publisher.status, 'invoked');
  assert.deepEqual(db.read('cmsPublishQueue', res.body.queueId).progress.cmsContent.published, ['faq__answer-2']);
  assert.equal(db.read('cmsContent', 'removed__answer'), undefined);
  assert.equal(db.read('cmsContent_drafts', 'removed__answer'), undefined);
  const published = db.read('cmsContent', 'faq__answer-2');
  assert.equal(published.answer, 'At nine.');
  assert.equal(published.section, 'faq');
  assert.equal(published.field, 'answer-2');
  assert.equal(published.order, 8);
  assert.equal(published.revision, 4);
  assert.equal(db.read('cmsContent', 'faq__answer').order, 7);
  const draft = db.read('cmsContent_drafts', 'faq__answer-2');
  assert.equal(draft.answer, 'At ten.');
  assert.equal(draft.status, 'dirty');
  assert.equal(draft.basedOnRevision, 4);
  assert.equal(db.read('cmsVersionHistory', 'source').revision, 4);
  const versions = db.ids('cmsVersionHistory').map((id) => db.read('cmsVersionHistory', id));
  assert.equal(versions.find((version) => version.docPath === 'cmsContent/faq__answer-2' && version.revision === 4).fields.answer, 'At nine.');

  const repeated = fakeRes();
  await move(req({ body: MOVE_REQUEST }), repeated);
  assert.equal(repeated.statusCode, 404);
  assert.equal(db.ids('cmsContent').length, 2);
  assert.equal(publisherInvocations, 1);
});

test('cmsMoveContent keeps a draft-only publication committed when the snapshot refresh fails', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/removed__answer': { ...ORPHAN, status: 'dirty', visible: false },
  });
  const res = fakeRes();
  const notifications = [];
  await createCmsMoveContentHandler(deps(db, {
    env: PUBLISHER_ENV,
    fetchImpl: async () => ({ ok: false, status: 503 }),
    notifyOperator: async (event) => { notifications.push(event); },
  }))(req({ body: MOVE_REQUEST }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsContent', 'faq__answer').visible, false);
  assert.equal(db.read('cmsContent_drafts', 'faq__answer').status, 'clean');
  assert.equal(db.read('cmsMeta', 'pending').counts.cmsContent, 0);
  assert.equal(res.body.publisher.status, 'failed');
  assert.equal(db.read('cmsPublishQueue', res.body.queueId).publisher.invoke.status, 'failed');
  assert.equal(notifications.length, 1);
});

test('cmsMoveContent uses open Home positions and leaves blocks intact when no position can display them', async () => {
  const text = { section: 'removed', blockType: 'text', value: 'Recover this', visible: true };
  const image = { section: 'removed', field: 'art', blockType: 'image', visible: true };
  const db = makeFakeDb({
    'cmsPages/home': { systemPage: true, sections: [{ id: 'hero', maxBlocks: 10 }, { id: 'sponsors', maxBlocks: 10 }] },
    'cmsContent/hero__title': { ...text, section: 'hero', field: 'title' },
    'cmsContent_drafts/hero__other-art': { ...image, section: 'hero', field: 'other-art' },
    'cmsContent/sponsors__lede': { ...text, section: 'sponsors', field: 'lede' },
    'cmsContent/removed__body': { ...text, field: 'body' },
    'cmsContent/removed__title': { ...text, field: 'title' },
    'cmsContent/removed__subtitle': { ...text, field: 'subtitle' },
    'cmsContent/removed__art': image,
  });
  const move = createCmsMoveContentHandler(deps(db, { env: {} }));
  for (const [docId, section] of [
    ['removed__body', 'hero'], ['removed__title', 'hero'],
    ['removed__art', 'hero'], ['removed__body', 'sponsors'],
  ]) {
    const res = fakeRes();
    await move(req({ body: { docId, pageId: 'home', section } }), res);
    assert.equal(res.statusCode, 400);
    assert.ok(db.read('cmsContent', docId));
  }
  assert.equal(db.ids('cmsPublishQueue').length, 0);
  const res = fakeRes();
  await move(req({ body: { docId: 'removed__subtitle', pageId: 'home', section: 'hero' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.docId, 'hero__subtitle');
});

test('cmsMoveContent protects assigned and Home hero blocks and rechecks capacity after a concurrent write', async () => {
  const owned = makeFakeDb({
    'cmsContent/removed__answer': ORPHAN,
    'cmsContent/hero__title': { section: 'hero', field: 'title', blockType: 'text', value: 'Our event heading' },
    'cmsPages/test-page': { sections: [{ id: 'faq', maxBlocks: 1 }] },
    'cmsPages/removed-page': { sections: [{ id: 'removed' }] },
    'cmsPages_drafts/removed-page': { sections: [] },
  });
  const move = createCmsMoveContentHandler(deps(owned));
  const denied = fakeRes();
  await move(req({ body: MOVE_REQUEST }), denied);
  assert.equal(denied.statusCode, 409);
  const hero = fakeRes();
  await move(req({ body: { ...MOVE_REQUEST, docId: 'hero__title' } }), hero);
  assert.equal(hero.statusCode, 409);
  assert.deepEqual(owned.ids('cmsContent'), ['removed__answer', 'hero__title']);

  const capped = makeFakeDb({
    'cmsContent/removed__answer': ORPHAN,
    'cmsPages/test-page': { sections: [{ id: 'faq', maxBlocks: 1 }] },
  });
  capped.beforeCommit = () => capped.collection('cmsContent_drafts').doc('faq__other').set({ ...ORPHAN, section: 'faq' });
  const full = fakeRes();
  await createCmsMoveContentHandler(deps(capped))(req({ body: MOVE_REQUEST }), full);
  assert.equal(full.statusCode, 400);
  assert.match(full.body.error.message, /maximum of 1 blocks/);
  assert.deepEqual(capped.ids('cmsContent'), ['removed__answer']);
  assert.deepEqual(capped.ids('cmsContent_drafts'), ['faq__other']);
});

// --- cmsDeleteContent ---------------------------------------------------------

test('cmsDeleteContent removes live and draft in one transaction and logs the action', async () => {
  const db = makeFakeDb({
    'cmsContent/hero__title': { value: 'live', visible: true, revision: 1 },
    'cmsContent_drafts/hero__title': { value: 'draft', visible: true, status: 'clean', basedOnRevision: 1 },
    'cmsVersionHistory/hero-title-v1': { docPath: 'cmsContent/hero__title', revision: 1, fields: { value: 'live' } },
  });
  const res = fakeRes();
  await createCmsDeleteContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'title' } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.deleted, ['cmsContent/hero__title', 'cmsContent_drafts/hero__title']);
  assert.equal(res.body.publishedRevision, 1);
  assert.equal(db.read('cmsContent', 'hero__title'), undefined);
  assert.equal(db.read('cmsContent_drafts', 'hero__title'), undefined);
  assert.equal(db.commitCount, 0, 'deleteBoth owns one transaction, not a write batch');
  assert.equal(db.ids('admin_logs').length, 1);
});

// Issue #1790: a second click, or a second tab, on a block that is already
// deleted gets the same success with no revision, so the browser offers no
// Undo for it. Only the delete that removed the block writes an audit row.
test('cmsDeleteContent repeated answers the same success with no revision and one audit row', async () => {
  const db = makeFakeDb({
    'cmsContent/hero__title': { value: 'live', visible: true, revision: 1 },
    'cmsContent_drafts/hero__title': { value: 'draft', visible: true, status: 'clean', basedOnRevision: 1 },
  });
  const handler = createCmsDeleteContentHandler(deps(db));
  const first = fakeRes();
  await handler(req({ body: { section: 'hero', field: 'title' } }), first);
  const again = fakeRes();
  await handler(req({ body: { section: 'hero', field: 'title' } }), again);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.publishedRevision, 1);
  assert.equal(again.statusCode, 200);
  assert.deepEqual(again.body.deleted, first.body.deleted);
  assert.equal(again.body.publishedRevision, null);
  assert.equal(db.ids('admin_logs').length, 1);
});

// Issue #2060: "Not on any page" says that visitors see no change. An old tab
// can press Delete after someone put the block's section back.
for (const [where, pages] of [
  ['live', { 'cmsPages/faq': { sections: [{ id: 'removed' }] } }],
  ['draft', { 'cmsPages/faq': { sections: [] }, 'cmsPages_drafts/faq': { sections: [{ id: 'removed' }] } }],
]) {
  test(`cmsDeleteContent refuses an unplaced delete while a ${where} page has the section`, async () => {
    const db = makeFakeDb({
      'cmsContent/removed__people': { section: 'removed', field: 'people', value: '1', visible: true, revision: 1 },
      ...pages,
    });
    const res = fakeRes();
    await createCmsDeleteContentHandler(deps(db))(req({ body: { section: 'removed', field: 'people', unplaced: true } }), res);
    assert.equal(res.statusCode, 409);
    assert.match(res.body.error.message, /is on a page again, so it was not deleted/);
    assert.ok(db.read('cmsContent', 'removed__people'));
    assert.equal(db.ids('admin_logs').length, 0);
  });
}

test('cmsDeleteContent deletes an unplaced block once, also when it is sent twice at once', async () => {
  const db = makeFakeDb({
    'cmsContent/removed__people': { section: 'removed', field: 'people', value: '1', visible: true, revision: 1 },
    'cmsPages/faq': { sections: [{ id: 'intro' }] },
  });
  const handler = createCmsDeleteContentHandler(deps(db));
  const [a, b] = [fakeRes(), fakeRes()];
  const body = { section: 'removed', field: 'people', unplaced: true };
  await Promise.all([handler(req({ body }), a), handler(req({ body }), b)]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.equal(db.read('cmsContent', 'removed__people'), undefined);
  assert.equal(db.ids('admin_logs').length, 1);
});

test('cmsDeleteContent sent twice at once deletes once, both succeed, one audit row', async () => {
  const db = makeFakeDb({
    'cmsContent/hero__title': { value: 'live', visible: true, revision: 1 },
    'cmsContent_drafts/hero__title': { value: 'draft', visible: true, status: 'clean', basedOnRevision: 1 },
  });
  const handler = createCmsDeleteContentHandler(deps(db));
  const a = fakeRes();
  const b = fakeRes();
  await Promise.all([
    handler(req({ body: { section: 'hero', field: 'title' } }), a),
    handler(req({ body: { section: 'hero', field: 'title' } }), b),
  ]);
  assert.deepEqual([a.statusCode, b.statusCode], [200, 200]);
  assert.deepEqual([a.body.publishedRevision, b.body.publishedRevision].sort(), [1, null]);
  assert.equal(db.read('cmsContent', 'hero__title'), undefined);
  assert.equal(db.ids('admin_logs').length, 1);
});

// Issue #334: a representative's access belongs to one organization. A
// delete takes every grant and the queued edit with it, so an organization
// added later at the same address does not inherit them.
test('cmsDeleteContent on an organization removes its representatives and its queued edit, with audit rows', async () => {
  const db = makeFakeDb({
    'cmsOrganizations/beacon-fund': { name: 'Beacon Fund', visible: true, revision: 1 },
    'organization_representatives/uid-ada': { uid: 'uid-ada', organizationId: 'beacon-fund' },
    'organization_representatives/uid-cy': { uid: 'uid-cy', organizationId: 'beacon-fund' },
    'organization_representatives/uid-bo': { uid: 'uid-bo', organizationId: 'tide-media' },
    'organization_edit_requests/beacon-fund': { organizationId: 'beacon-fund', fields: { bio: 'x' }, submittedByUid: 'uid-ada' },
    'organization_edit_requests/tide-media': { organizationId: 'tide-media', fields: { bio: 'y' }, submittedByUid: 'uid-bo' },
  });
  const res = fakeRes();
  await createCmsDeleteContentHandler(deps(db))(
    req({ body: { collection: 'cmsOrganizations', docId: 'beacon-fund' } }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read('cmsOrganizations', 'beacon-fund'), undefined);
  assert.deepEqual(db.ids('organization_representatives'), ['uid-bo']);
  assert.deepEqual(db.ids('organization_edit_requests'), ['tide-media']);
  assert.equal(res.body.removedRepresentatives, 2);
  assert.equal(res.body.removedQueuedEdit, true);
  const rows = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  const revoked = rows.filter((row) => row.action === 'revokeOrganizationRepresentative').map((row) => row.docPath).sort();
  assert.deepEqual(revoked, ['organization_representatives/uid-ada', 'organization_representatives/uid-cy']);
  assert.ok(rows.some((row) => row.action === 'cms-delete-content'));
});

// A converted pitch stays accepted while its draft session exists. Deleting
// that session is how staff undo the conversion, so the pitch's decision
// can change again.
test('cmsDeleteContent on a session made from a pitch clears the pitch\'s conversion', async () => {
  const conversion = { sessionId: 'pitch-p1', speakerId: 'pitch-p1', speakerIds: ['pitch-p1', 'known'], createdSpeakerIds: ['pitch-p1'], revision: 3 };
  const db = makeFakeDb({
    'cmsSchedule_drafts/pitch-p1': { title: 'Session', visible: false, status: 'dirty', basedOnRevision: null },
    'session_pitches/p1': { title: 'Session', status: 'accepted', reviewRevision: 3, conversion },
    'session_pitches/p2': { title: 'Other', status: 'accepted', reviewRevision: 1, conversion: { ...conversion, sessionId: 'pitch-p2' } },
    'speakers/known': { firstName: 'Rae' },
    'speakers/pitch-p1': { firstName: 'Sam' },
  });
  const res = fakeRes();
  await createCmsDeleteContentHandler(deps(db))(req({ body: { collection: 'cmsSchedule', docId: 'pitch-p1' } }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const pitch = db.read('session_pitches', 'p1');
  assert.equal(pitch.conversion, null);
  assert.equal(pitch.status, 'accepted');
  assert.equal(pitch.reviewRevision, 4, 'an open review page sees the change');
  assert.ok(db.read('session_pitches', 'p2').conversion, 'another pitch keeps its conversion');

  // Undo puts the session back, so the pitch leads to it again.
  const restore = { collection: 'cmsSchedule', docId: 'pitch-p1', fields: { title: 'Session' }, restore: true };
  const back = fakeRes();
  await createCmsCreateContentHandler(deps(db))(req({ body: restore }), back);
  assert.equal(back.statusCode, 200, JSON.stringify(back.body));
  assert.deepEqual(db.read('session_pitches', 'p1').conversion, conversion);
  assert.equal(db.read('session_pitches', 'p1').reviewRevision, 5);

  // A speaker deleted in between has no draft to review.
  await createCmsDeleteContentHandler(deps(db))(req({ body: { collection: 'cmsSchedule', docId: 'pitch-p1' } }), fakeRes());
  await db.collection('speakers').doc('pitch-p1').delete();
  await createCmsCreateContentHandler(deps(db))(req({ body: restore }), fakeRes());
  assert.deepEqual(db.read('session_pitches', 'p1').conversion, { ...conversion, speakerId: 'known', speakerIds: ['known'], createdSpeakerIds: [] });

  // A new review invalidates the deleted conversion even if staff accept the pitch again.
  await createCmsDeleteContentHandler(deps(db))(req({ body: { collection: 'cmsSchedule', docId: 'pitch-p1' } }), fakeRes());
  const deletedRevision = db.read('session_pitches', 'p1').reviewRevision;
  await db.collection('session_pitches').doc('p1').update({ status: 'declined', reviewRevision: deletedRevision + 1 });
  await db.collection('session_pitches').doc('p1').update({ status: 'accepted', reviewRevision: deletedRevision + 2 });
  await createCmsCreateContentHandler(deps(db))(req({ body: restore }), fakeRes());
  assert.equal(db.read('session_pitches', 'p1').conversion, null);
});

test('cmsDeleteContent rolls back a session and its pitch when a material delete fails', async () => {
  const seed = {
    'cmsSchedule/s1': { title: 'Session', visible: true, revision: 1, materialCount: 2 },
    'cmsSchedule_drafts/s1': { title: 'Session draft', visible: true, status: 'dirty', basedOnRevision: 1 },
    'session_pitches/p1': { status: 'accepted', reviewRevision: 3, conversion: { sessionId: 's1' } },
    'session_materials/m1': { sessionId: 's1', type: 'link', url: 'https://a.org', filename: 'A', reviewStatus: 'approved' },
    'session_materials/m2': { sessionId: 's1', type: 'link', url: 'https://b.org', filename: 'B', reviewStatus: 'approved' },
    'session_materials_public/m1': { sessionId: 's1', type: 'link', filename: 'A', reviewStatus: 'approved' },
    'session_materials_public/m2': { sessionId: 's1', type: 'link', filename: 'B', reviewStatus: 'approved' },
    'session_materials/other': { sessionId: 's2', type: 'link', url: 'https://c.org', filename: 'C', reviewStatus: 'approved' },
    'session_materials_public/other': { sessionId: 's2', type: 'link', filename: 'C', reviewStatus: 'approved' },
  };
  const db = makeFakeDb(seed);
  const { batch, runTransaction } = db;
  let fail = true;
  const withFailingMaterialDelete = (writer) => ({
    ...writer,
    delete(ref) {
      if (fail && ref.path === 'session_materials_public/m2') {
        fail = false;
        throw new Error('injected material delete failure');
      }
      return writer.delete(ref);
    },
  });
  // Fail the same staged write whether it is in a batch or a transaction.
  db.batch = () => withFailingMaterialDelete(batch());
  db.runTransaction = (fn) => runTransaction((tx) => fn(withFailingMaterialDelete(tx)));
  const remove = createCmsDeleteContentHandler(deps(db));
  const request = req({ body: { collection: 'cmsSchedule', docId: 's1' } });

  await assert.rejects(remove(request, fakeRes()), /injected material delete failure/);
  for (const [path, record] of Object.entries(seed)) {
    assert.deepEqual(db.read(...path.split('/')), record, path);
  }
  assert.equal(db.read('cmsMeta', 'pending'), undefined);

  const res = fakeRes();
  await remove(request, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.publishedRevision, 1);
  assert.equal(res.body.removedMaterials, 2);
  assert.equal(db.read('cmsSchedule', 's1'), undefined);
  assert.equal(db.read('cmsSchedule_drafts', 's1'), undefined);
  assert.equal(db.read('cmsMeta', 'pending').counts.cmsSchedule, 0);
  assert.deepEqual(db.read('session_pitches', 'p1'), {
    status: 'accepted', reviewRevision: 4, conversion: null,
    deletedConversion: { sessionId: 's1', deletedAtReviewRevision: 4 },
  });
  assert.deepEqual(db.ids('session_materials'), ['other']);
  assert.deepEqual(db.ids('session_materials_public'), ['other']);

  const replay = fakeRes();
  await remove(request, replay);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.removedMaterials, 0);
  assert.equal(db.read('session_pitches', 'p1').reviewRevision, 4);

  await db.collection('cmsSchedule').doc('s1').set({ title: 'Replacement', visible: true, revision: 2 });
  const materials = await db.collection('session_materials').where('sessionId', '==', 's1').get();
  const projections = await db.collection('session_materials_public').where('sessionId', '==', 's1').get();
  assert.equal(materials.size, 0);
  assert.equal(projections.size, 0);
});

test('cmsDeleteContent refuses to orphan a session’s children, naming them', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-parent': { title: 'Workshop', dayId: 'day-2', visible: true, revision: 1 },
    'cmsSchedule/session-clinic': { title: 'Clinic', dayId: 'day-2', parentId: 'session-parent', visible: true, revision: 1 },
    // An unpublished child is a child too.
    'cmsSchedule_drafts/session-lab': { title: 'Lab', dayId: 'day-2', parentId: 'session-parent', status: 'dirty' },
  });
  const res = fakeRes();
  await createCmsDeleteContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'session-parent' } }),
    res,
  );
  assert.equal(res.statusCode, 409);
  assert.match(res.body.error.message, /are part of this session\. Take those sessions out of it, or delete them first\.$/);
  assert.match(res.body.error.message, /“Clinic”/);
  assert.match(res.body.error.message, /“Lab”/);
  // Nothing was deleted, and no materials cascade ran on a refused delete.
  assert.notEqual(db.read('cmsSchedule', 'session-parent'), undefined);
  assert.notEqual(db.read('cmsSchedule', 'session-clinic'), undefined);
  assert.equal(db.ids('admin_logs').length, 0);
});

test('cmsDeleteContent deletes a session once its children are gone', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-parent': { title: 'Workshop', dayId: 'day-2', visible: true, revision: 1 },
    'cmsSchedule_drafts/session-parent': { title: 'Workshop', status: 'clean', basedOnRevision: 1 },
    // A child of a DIFFERENT session must not hold this one hostage.
    'cmsSchedule/session-clinic': { title: 'Clinic', dayId: 'day-2', parentId: 'session-other', visible: true, revision: 1 },
  });
  const res = fakeRes();
  await createCmsDeleteContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'session-parent' } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.deleted, ['cmsSchedule/session-parent', 'cmsSchedule_drafts/session-parent']);
  assert.equal(db.read('cmsSchedule', 'session-parent'), undefined);
  assert.equal(db.read('cmsSchedule_drafts', 'session-parent'), undefined);
});

test('cmsDeleteContent on a non-cmsSchedule collection never queries session_materials', async () => {
  const db = makeFakeDb({
    'cmsContent/hero__title': { value: 'live', visible: true, revision: 1 },
    'cmsContent_drafts/hero__title': { value: 'draft', visible: true, status: 'clean', basedOnRevision: 1 },
  });
  const res = fakeRes();
  await createCmsDeleteContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'title' } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  // No session_materials collection was ever created in the fake store —
  // asserting on the id list is a cheap proxy for "never touched".
  assert.deepEqual(db.ids('session_materials'), []);
});

// --- audit is best-effort -----------------------------------------------------

test('a failed admin_logs write never fails the mutation', async () => {
  const db = makeFakeDb();
  const realCollection = db.collection.bind(db);
  db.collection = (name) => {
    if (name === 'admin_logs') {
      return { doc: () => ({ set: async () => { throw new Error('audit down'); } }) };
    }
    return realCollection(name);
  };
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'title', fields: { blockType: 'text', value: 'v' } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsContent_drafts', 'hero__title').value, 'v');
});

test('resolveTarget routes cmsPages/cmsUpdates to their validated writers (never generic)', () => {
  // §5.2: page and update drafts must pass BLOCK_TYPES / shape validation,
  // which only cmsSavePage / cmsSaveUpdate run — the generic endpoints
  // would let an unvalidated draft reach publish verbatim.
  const pages = internals.resolveTarget({ collection: 'cmsPages', docId: 'home' });
  assert.equal(pages.ok, false);
  assert.match(pages.message, /cmsSavePage/);
  const updates = internals.resolveTarget({ collection: 'cmsUpdates', docId: 'u1' });
  assert.equal(updates.ok, false);
  assert.match(updates.message, /cmsSaveUpdate/);
  assert.deepEqual(internals.GENERIC_COLLECTIONS, ['cmsContent', 'cmsSchedule', 'cmsOrganizations', 'cmsTimeline', 'cmsEvents']);
});

// --- speakerIds referential integrity (ADR 0001, decision 8) -------------------

const SPEAKERS = {
  'speakers/s1': { firstName: 'Rae', lastName: 'Okonkwo', slug: 'rae-okonkwo', status: 'approved' },
  'speakers/s2': { firstName: 'Sam', lastName: 'Example', slug: 'sam-example', status: 'draft' },
};

test('creating a session with a dangling speakerId is REJECTED, naming the id', async () => {
  const db = makeFakeDb({ ...SPEAKERS });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-1', fields: { title: 'Panel', speakerIds: ['s1', 'ghost'] } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'speakerIds: no speaker exists with id "ghost"');
  // Rejected, not silently dropped: nothing was written at all.
  assert.equal(db.read('cmsSchedule_drafts', 'sess-1'), undefined);
});

// A version names records by id, and staff cannot make a deleted one again.
for (const [what, handler, stored] of [
  ['a deleted session', createCmsCreateContentHandler, {}],
  ['an older version', createCmsUpdateContentHandler, { 'cmsSchedule/sess-1': { title: 'Now', visible: true, revision: 2 } }],
]) {
  test(`restoring ${what} leaves out the speakers, room, track and parent that are gone, and names them`, async () => {
    const db = makeFakeDb({
      ...SPEAKERS,
      ...stored,
      'config/event': { tracks: [{ letter: 'A', name: 'Practice' }], venue: { places: [{ id: 'hall-1', name: 'Hall 1' }] } },
      'cmsSchedule/block': { title: 'Block', dayId: 'day-2', track: 'A', visible: true, revision: 1 },
    });
    const save = async (fields, restore) => {
      const res = fakeRes();
      await handler(deps(db))(req({ body: { collection: 'cmsSchedule', docId: 'sess-1', fields, restore } }), res);
      return res;
    };
    const version = { title: 'Panel', speakerIds: ['ghost', 's1'], placeId: 'hall-9', location: ' Hall 9 ', track: 'B', parentId: 'gone' };
    assert.equal((await save(version)).statusCode, 400, 'an ordinary save is still refused');
    assert.equal(db.read('cmsSchedule_drafts', 'sess-1'), undefined);

    const res = await save(version, true);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.leftOut, { speakers: 1, place: true, location: 'Hall 9', track: true, parent: true });
    const { title, speakerIds, placeId, track, parentId } = db.read('cmsSchedule_drafts', 'sess-1');
    assert.deepEqual({ title, speakerIds, placeId, track, parentId }, { title: 'Panel', speakerIds: ['s1'], placeId: null, track: null, parentId: null });

    await db.collection('cmsSchedule_drafts').doc('sess-1').delete();
    const whole = { title: 'Panel', speakerIds: ['s2', 's1'], placeId: 'hall-1', track: 'A', parentId: 'block' };
    const kept = await save(whole, true);
    assert.equal(kept.statusCode, 200, JSON.stringify(kept.body));
    assert.equal('leftOut' in kept.body, false);
    assert.deepEqual(db.read('cmsSchedule_drafts', 'sess-1').speakerIds, ['s2', 's1']);
    assert.equal(db.read('cmsSchedule_drafts', 'sess-1').parentId, 'block');
  });
}

test('creating a session whose speakerIds all resolve is accepted verbatim', async () => {
  const db = makeFakeDb({ ...SPEAKERS });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-1', fields: { title: 'Panel', speakerIds: ['s1', 's2'] } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('cmsSchedule_drafts', 'sess-1').speakerIds, ['s1', 's2']);
});

test('a speaker in any pipeline status satisfies the reference — existence is the test', async () => {
  // The seam asks "does speakers/{id} exist", not "is it published": an
  // unapproved speaker is a legitimate session assignment, and it is the
  // projection that decides what the public sees.
  const db = makeFakeDb({ ...SPEAKERS });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-2', fields: { speakerIds: ['s2'] } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
});

test('updating a session validates the MERGED speakerIds, not just the payload', async () => {
  const db = makeFakeDb({
    ...SPEAKERS,
    'cmsSchedule_drafts/sess-1': { title: 'Panel', speakerIds: ['ghost'], status: 'dirty' },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-1', fields: { title: 'Renamed' } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /no speaker exists with id "ghost"/);
  assert.equal(db.read('cmsSchedule_drafts', 'sess-1').title, 'Panel', 'nothing was written');
});

test('an update that FIXES the dangling reference is accepted', async () => {
  const db = makeFakeDb({
    ...SPEAKERS,
    'cmsSchedule_drafts/sess-1': { title: 'Panel', speakerIds: ['ghost'], status: 'dirty' },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-1', fields: { speakerIds: ['s1'] } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('cmsSchedule_drafts', 'sess-1').speakerIds, ['s1']);
});

test('a malformed speakerIds value is rejected before any speaker read', async () => {
  const db = makeFakeDb({ ...SPEAKERS });
  for (const speakerIds of ['s1', [42], ['s1', 's1']]) {
    const res = fakeRes();
    await createCmsCreateContentHandler(deps(db))(
      req({ body: { collection: 'cmsSchedule', docId: 'sess-x', fields: { speakerIds } } }),
      res,
    );
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error.message, /^speakerIds: /);
  }
});

test('a concurrent deleteSpeaker aborts the save instead of leaving a dangling id', async () => {
  // The seam is only real if the reference read and the draft write are the
  // SAME transaction. As a pre-check it was advisory: deleteSpeaker queries
  // the sessions and drafts that exist at its moment, so a draft written a
  // heartbeat later still named the deleted speaker — with no reconciler
  // left in the system to notice.
  const db = makeFakeDb({ ...SPEAKERS });
  // The speaker vanishes between the transaction body and its commit.
  db.beforeCommit = () => {
    db.collection('speakers').doc('s1').delete();
  };

  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-1', fields: { speakerIds: ['s1'] } } }),
    res,
  );

  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /no speaker exists with id "s1"/);
  assert.equal(db.read('cmsSchedule_drafts', 'sess-1'), undefined, 'no dangling draft was written');
});

test('the same interleaving on an update leaves the stored draft untouched', async () => {
  const db = makeFakeDb({
    ...SPEAKERS,
    'cmsSchedule_drafts/sess-1': { title: 'Panel', speakerIds: [], status: 'dirty' },
  });
  db.beforeCommit = () => {
    db.collection('speakers').doc('s2').delete();
  };

  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-1', fields: { speakerIds: ['s2'] } } }),
    res,
  );

  assert.equal(res.statusCode, 400);
  assert.deepEqual(db.read('cmsSchedule_drafts', 'sess-1').speakerIds, []);
});

test('a save that races nothing still commits on the retry path', async () => {
  // The conflict machinery must not turn an unrelated concurrent write
  // into a failed save: the body re-runs and succeeds.
  const db = makeFakeDb({ ...SPEAKERS });
  db.beforeCommit = () => {
    db.collection('speakers').doc('s1').set({ ...SPEAKERS['speakers/s1'], bio: 'edited' });
  };

  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-1', fields: { speakerIds: ['s1'] } } }),
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('cmsSchedule_drafts', 'sess-1').speakerIds, ['s1']);
});

test('speakerIds is stored as an array even when the payload sends null', async () => {
  // `null` validates as "no references" — it must not be PERSISTED as
  // null, or the stored shape stops being string[] and every reader has to
  // defend against it.
  const db = makeFakeDb({ ...SPEAKERS });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-1', fields: { title: 'Panel', speakerIds: null } } }),
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('cmsSchedule_drafts', 'sess-1').speakerIds, []);
});

test('an update that clears speakerIds with null stores an empty array', async () => {
  const db = makeFakeDb({
    ...SPEAKERS,
    'cmsSchedule_drafts/sess-1': { title: 'Panel', speakerIds: ['s1'], status: 'dirty' },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-1', fields: { speakerIds: null } } }),
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(db.read('cmsSchedule_drafts', 'sess-1').speakerIds, []);
});

test('collections without speaker references are untouched by the seam', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  // cmsContent has no speakers; a stray speakerIds field is ordinary content.
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'blurb', fields: { blockType: 'text', value: 'x', speakerIds: ['ghost'] } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
});

// --- the stat contract (design brief §2.1.1) --------------------------------

const FULL_STAT = Object.freeze({
  blockType: 'stat',
  value: '420',
  label: 'attendees expected',
  takeaway: 'Registration is close to filling the hall',
  description: 'Confirmed registrations across all three days.',
  source: 'Registration list, read 1 September 2026.',
  alt: 'Confirmed registrations stand at 420 of 450 seats.',
});

test('a stat block with evidence but no figure is rejected, naming the figure and its caption', async () => {
  // The registry has always marked value and label required; the write
  // contract now enforces them, so "all the evidence, no number" — a
  // caption with a hole where the figure goes — cannot be written.
  const db = makeFakeDb();
  const { value, label, ...evidenceOnly } = FULL_STAT;
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'stats', field: 'attendees', fields: evidenceOnly } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  for (const part of ['value:', 'label:']) {
    assert.ok(res.body.error.message.includes(part), `names ${part}`);
  }
  assert.equal(db.read('cmsContent_drafts', 'stats__attendees'), undefined);
});

test('creating a stat block without its four parts is rejected, naming each one', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'stats', field: 'attendees', fields: { blockType: 'stat', value: '420', label: 'attendees' } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  for (const part of ['takeaway:', 'description:', 'source:', 'alt:']) {
    assert.ok(res.body.error.message.includes(part), `names ${part}`);
  }
  // Nothing was written: the refusal aborts the transaction.
  assert.equal(db.read('cmsContent_drafts', 'stats__attendees'), undefined);
});

test('a stat block carrying all four parts is written', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'stats', field: 'attendees', fields: { ...FULL_STAT } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsContent_drafts', 'stats__attendees').takeaway, FULL_STAT.takeaway);
});

test('a blank part is as missing as an absent one', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'stats', field: 'attendees', fields: { ...FULL_STAT, source: '   ' } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^source: /);
});

test('a legacy stat block keeps publishing and rendering; only WRITING it that way stops', async () => {
  // The stored shape is untouched — nothing sweeps the corpus, and the
  // live doc a reader sees is exactly what it was.
  const db = makeFakeDb({
    'cmsContent/stats__attendees': {
      blockType: 'stat', value: '420', label: 'Attendees expected', visible: true, revision: 2,
    },
  });
  assert.equal(db.read('cmsContent', 'stats__attendees').value, '420');

  // An edit of that legacy block has to bring it up to contract.
  const update = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { section: 'stats', field: 'attendees', fields: { value: '450' } } }),
    update,
  );
  assert.equal(update.statusCode, 400);
  assert.match(update.body.error.message, /takeaway: /);
  assert.equal(db.read('cmsContent', 'stats__attendees').value, '420');
});

test('the contract is checked on the MERGED result, not just the payload', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/stats__attendees': { ...FULL_STAT, section: 'stats', field: 'attendees' },
  });
  const res = fakeRes();
  // The payload names only the figure; the stored draft supplies the parts.
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { section: 'stats', field: 'attendees', fields: { value: '450' } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsContent_drafts', 'stats__attendees').value, '450');

  // And clearing a part is a rejection, not a silent drop.
  const cleared = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { section: 'stats', field: 'attendees', fields: { alt: DELETE_FIELD_SENTINEL } } }),
    cleared,
  );
  assert.equal(cleared.statusCode, 400);
  assert.match(cleared.body.error.message, /^alt: /);
});

test('the contract binds stat blocks only, and cmsContent only', async () => {
  const db = makeFakeDb();
  const text = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'title', fields: { blockType: 'text', value: 'Welcome' } } }),
    text,
  );
  assert.equal(text.statusCode, 200);

  // A session is not a block: `stat` means nothing in cmsSchedule.
  const session = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'session-1', fields: { blockType: 'stat', title: 'Welcome' } } }),
    session,
  );
  assert.equal(session.statusCode, 200);
});

// --- the session structure seam (design brief §4.6) -------------------------

test('a session save validates its track letter, naming the field', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'session-1', fields: { dayId: 'day-1', track: 'Line A' } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^track: /);
  assert.equal(db.read('cmsSchedule_drafts', 'session-1'), undefined);
});

test('a session save rejects a parent that does not exist, naming the id', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'session-1', fields: { dayId: 'day-1', parentId: 'session-ghost' } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^parentId: the session that this one is part of no longer exists/);
});

test('a session save rejects a track the event does not define, naming the ones it does', async () => {
  const db = makeFakeDb({
    'config/event': { tracks: [{ letter: 'A', name: 'Practice' }] },
  });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'session-1', fields: { dayId: 'day-1', track: 'B' } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^track: "B" is not one of this event's tracks \(A\)/);
  assert.equal(db.read('cmsSchedule_drafts', 'session-1'), undefined);
});

test('a session save accepts a track and a parent on the same day', async () => {
  const db = makeFakeDb({
    'config/event': { tracks: [{ letter: 'A', name: 'Practice' }, { letter: 'B', name: 'Sustainability' }] },
    'cmsSchedule/session-parent': { dayId: 'day-2', title: 'Workshop', track: 'B' },
  });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({
      body: {
        collection: 'cmsSchedule',
        docId: 'session-child',
        fields: { dayId: 'day-2', title: 'Clinic', track: 'B', parentId: 'session-parent' },
      },
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  const draft = db.read('cmsSchedule_drafts', 'session-child');
  assert.equal(draft.track, 'B');
  assert.equal(draft.parentId, 'session-parent');
});

test('a session save rejects a child on a different line from its parent', async () => {
  const db = makeFakeDb({
    'config/event': { tracks: [{ letter: 'A', name: 'Practice' }, { letter: 'B', name: 'Sustainability' }] },
    'cmsSchedule/session-parent': { dayId: 'day-2', title: 'Workshop', track: 'B' },
  });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({
      body: {
        collection: 'cmsSchedule',
        docId: 'session-child',
        fields: { dayId: 'day-2', title: 'Clinic', track: 'A', parentId: 'session-parent' },
      },
    }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^track: “Workshop”, which this session is part of, is in track B/);
  assert.equal(db.read('cmsSchedule_drafts', 'session-child'), undefined);
});

test('a child with no track of its own is written as it was sent — it inherits', async () => {
  const db = makeFakeDb({
    'config/event': { tracks: [{ letter: 'B', name: 'Sustainability' }] },
    'cmsSchedule/session-parent': { dayId: 'day-2', title: 'Workshop', track: 'B' },
  });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({
      body: {
        collection: 'cmsSchedule',
        docId: 'session-child',
        fields: { dayId: 'day-2', title: 'Clinic', parentId: 'session-parent' },
      },
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  // Absence stays absence: nothing writes the parent's letter onto the child.
  assert.equal('track' in db.read('cmsSchedule_drafts', 'session-child'), false);
});

test('an update is judged on the MERGED session, not the payload alone', async () => {
  // The stored draft already names the parent; this edit only moves the day.
  const db = makeFakeDb({
    'cmsSchedule/session-parent': { dayId: 'day-2' },
    'cmsSchedule_drafts/session-child': { dayId: 'day-2', parentId: 'session-parent' },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'session-child', fields: { dayId: 'day-3' } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^parentId: .* is on another day/);
  assert.equal(db.read('cmsSchedule_drafts', 'session-child').dayId, 'day-2');
});

test('moving a parent session strands nothing: the edit is rejected, naming the children', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-parent': { dayId: 'day-2', title: 'Workshop', visible: true, revision: 1 },
    'cmsSchedule/session-clinic': { dayId: 'day-2', title: 'Clinic', parentId: 'session-parent', visible: true, revision: 1 },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'session-parent', fields: { dayId: 'day-3' } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^dayId: “Clinic” is part of this session and on another day/);
  assert.equal(db.read('cmsSchedule_drafts', 'session-parent'), undefined);
});

test('a parent may still be edited in every way that does not strand a child', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-parent': { dayId: 'day-2', title: 'Workshop', visible: true, revision: 1 },
    'cmsSchedule/session-clinic': { dayId: 'day-2', title: 'Clinic', parentId: 'session-parent', visible: true, revision: 1 },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'session-parent', fields: { title: 'Workshop, renamed' } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(db.read('cmsSchedule_drafts', 'session-parent').title, 'Workshop, renamed');
});

test('the session seam leaves every other collection alone', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  // `track` and `parentId` are ordinary content anywhere but a session.
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'blurb', fields: { blockType: 'text', value: 'x', track: 'Line A', parentId: 'nope' } } }),
    res,
  );
  assert.equal(res.statusCode, 200);
});

// ------------------------------------------------------- the two tiers (#186)

test('mutation handlers admit a staff admin — content is staff work', async () => {
  const STAFF = { uid: 'staff-1', email: 'staff@example.org', email_verified: true };
  const staffDeps = (db) => deps(db, {
    auth: { async verifyIdToken(t) { if (t === 'staff-token') return STAFF; throw new Error('bad'); } },
    getConfig: async () => ({ bootstrap: { adminEmails: ['admin@example.org'], staffEmails: ['staff@example.org'] } }),
  });
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(staffDeps(db))(
    req({ token: 'staff-token', body: { collection: 'cmsContent', section: 'hero', field: 'title', fields: { blockType: 'text', value: 'Set by staff' } } }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read('cmsContent_drafts', 'hero__title').updatedBy, 'staff@example.org');
});

// --- the seed flag (adversarial review 2026-09-24) -----------

test('an admin edit clears the seed flag, and the publish carries the cleared flag live', async () => {
  // The merge base is the stored document, flag included; an edit that kept
  // the flag left every edited block reading as the seed's, so init
  // overwrote it and the home page replaced the operator's When fact.
  const db = makeFakeDb({
    'cmsContent/info__when': {
      section: 'info', field: 'when', blockType: 'fact', label: 'When', value: 'October 14–16, 2026',
      visible: true, order: 0, seeded: true, seededAt: '1970-01-01T00:00:00.000Z',
      revision: 1, publishedBy: 'init-event-script',
    },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { section: 'info', field: 'when', fields: { value: 'October 13–16, 2026' } } }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const draft = db.read('cmsContent_drafts', 'info__when');
  assert.equal(draft.value, 'October 13–16, 2026');
  assert.equal('seeded' in draft, false, 'the edit clears the flag');
  assert.equal('seededAt' in draft, false, 'and the seed stamp with it');
  assert.equal(draft.label, 'When', 'the other fields still merge');

  await publishDocs({ db, collection: 'cmsContent', docIds: ['info__when'], actor: ADMIN, now });
  const live = db.read('cmsContent', 'info__when');
  assert.equal('seeded' in live, false, 'the publish carries the cleared flag');
  assert.equal(live.publishedBy, ADMIN.uid);
});

test('an admin create never seeds, whatever the payload claims', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'note', fields: { blockType: 'text', value: 'x', seeded: true, seededAt: 'T' } } }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const draft = db.read('cmsContent_drafts', 'hero__note');
  assert.equal('seeded' in draft, false);
  assert.equal('seededAt' in draft, false);
});

// --- organization fields at the seam (issue #192) ---------------------------

const ORG = Object.freeze({
  name: 'Example Fund',
  tier: 'presenting',
  order: 0,
  logoPath: 'cms-images/example-fund.webp',
  url: 'https://example.org/',
  description: 'Funds the travel grants.',
});

function createOrganization(db, docId, fields, extra = {}) {
  const res = fakeRes();
  return createCmsCreateContentHandler(deps(db, extra))(
    req({ ...extra.request, body: { collection: 'cmsOrganizations', docId, fields, visible: true } }),
    res,
  ).then(() => res);
}

function updateOrganization(db, docId, fields) {
  const res = fakeRes();
  return createCmsUpdateContentHandler(deps(db))(
    req({ body: { collection: 'cmsOrganizations', docId, fields } }),
    res,
  ).then(() => res);
}

test('an organization whose name is not text is refused at save, naming the field, and nothing is written', async () => {
  const db = makeFakeDb();
  const res = await createOrganization(db, 'example-fund', { ...ORG, name: 42 });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'name: must be text');
  assert.equal(db.read('cmsOrganizations_drafts', 'example-fund'), undefined);
  assert.equal(db.ids('admin_logs').length, 0, 'a refused save writes no admin log row');
});

test('an organization update is judged on the merged record', async () => {
  const db = makeFakeDb({ 'cmsOrganizations_drafts/example-fund': { ...ORG, status: 'dirty' } });
  let res = await updateOrganization(db, 'example-fund', { tier: { level: 1 } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'tier: must be text');

  // A stored value the request did not send still decides the verdict.
  const broken = makeFakeDb({ 'cmsOrganizations_drafts/example-fund': { ...ORG, name: { x: 1 }, status: 'dirty' } });
  res = await updateOrganization(broken, 'example-fund', { description: 'New words.' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'name: must be text');
  assert.equal(broken.read('cmsOrganizations_drafts', 'example-fund').description, ORG.description);
});

test('an organization tier update keeps the latest draft description and visibility', async () => {
  const db = makeFakeDb({
    'cmsOrganizations/example-fund': { ...ORG, visible: true, revision: 1 },
    'cmsOrganizations_drafts/example-fund': {
      ...ORG, description: 'Supports the travel and access grants.', visible: false, status: 'dirty',
    },
  });
  const res = await updateOrganization(db, 'example-fund', { tier: 'supporting' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const draft = db.read('cmsOrganizations_drafts', 'example-fund');
  assert.equal(draft.tier, 'supporting');
  assert.equal(draft.description, 'Supports the travel and access grants.');
  assert.equal(draft.visible, false);
  assert.equal(db.read('cmsOrganizations', 'example-fund').tier, ORG.tier);
});

test('an organization order sent as a string, or a website that is not http(s), is refused', async () => {
  const db = makeFakeDb();
  let res = await createOrganization(db, 'example-fund', { ...ORG, order: '3' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'order: must be a number');

  res = await createOrganization(db, 'example-fund', { ...ORG, url: 'javascript:alert(1)' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'url: must start with http:// or https://');

  res = await createOrganization(db, 'example-fund', { ...ORG, name: 7, order: 'first' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'name: must be text; order: must be a number');
  assert.equal(db.read('cmsOrganizations_drafts', 'example-fund'), undefined);
});

test('a valid organization is stored trimmed, with its website in canonical form', async () => {
  const db = makeFakeDb();
  const res = await createOrganization(db, 'example-fund', {
    ...ORG,
    name: '  Example Fund ',
    tier: ' presenting ',
    url: ' HTTPS://Example.ORG ',
    description: '',
  });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const draft = db.read('cmsOrganizations_drafts', 'example-fund');
  assert.equal(draft.name, 'Example Fund');
  assert.equal(draft.tier, 'presenting');
  assert.equal(draft.url, 'https://example.org/');
  assert.equal(draft.description, null);
  assert.equal(draft.status, 'dirty');
  assert.equal(draft.visible, true);
  assert.equal(db.ids('admin_logs').length, 1);
});

test('an editor save over a record whose profile fields a script stored badly is accepted', async () => {
  const db = makeFakeDb({
    'cmsOrganizations/example-fund': { ...ORG, bio: {}, supportDescription: 3, visible: true, revision: 1 },
  });
  const res = await updateOrganization(db, 'example-fund', { name: 'Example Fund Two' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const draft = db.read('cmsOrganizations_drafts', 'example-fund');
  assert.equal(draft.name, 'Example Fund Two');
  assert.deepEqual(draft.bio, {}, 'the stored value is kept, not rewritten');
  // Sending the malformed field is what gets it judged.
  const again = await updateOrganization(db, 'example-fund', { bio: {} });
  assert.equal(again.statusCode, 400);
  assert.equal(again.body.error.message, 'bio: must be text');
});

test('a staff admin creates an organization', async () => {
  const STAFF = { uid: 'staff-1', email: 'staff@example.org', email_verified: true };
  const db = makeFakeDb();
  const res = await createOrganization(db, 'example-fund', { ...ORG }, {
    auth: { async verifyIdToken(t) { if (t === 'staff-token') return STAFF; throw new Error('bad'); } },
    request: { token: 'staff-token' },
  });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read('cmsOrganizations_drafts', 'example-fund').updatedBy, 'staff@example.org');
});

test('the organization seam leaves content blocks and sessions alone', async () => {
  const db = makeFakeDb();
  const res = fakeRes();
  // A cmsContent block may carry a `name` of any shape; the seam is not its rule.
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'blurb', fields: { blockType: 'text', value: 'x', name: 42, order: '1' } } }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(
    internals.checkOrganizationFields({ collection: 'cmsSchedule', fields: { name: 42 }, sent: {} }),
    { ok: true, fields: { name: 42 } },
  );
});

// --- the page address is the document key (issue #193) ----------------------

test('an organization address that is not slug-shaped is refused at save, for organizations only', async () => {
  const db = makeFakeDb();
  let res = await createOrganization(db, 'Bad Slug', { ...ORG });
  assert.equal(res.statusCode, 400);
  assert.equal(
    res.body.error.message,
    'slug: use lowercase letters, digits, and single hyphens, up to 80 characters',
  );
  res = await createOrganization(db, 'a'.repeat(81), { ...ORG });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^slug: /);
  assert.deepEqual(db.ids('cmsOrganizations_drafts'), []);
  assert.equal(db.ids('admin_logs').length, 0);

  // Other collections keep their own id rules.
  res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'Bad Slug', fields: {} } }),
    res,
  );
  assert.notEqual(res.statusCode, 400, JSON.stringify(res.body));
  assert.equal(db.read('cmsSchedule_drafts', 'Bad Slug') !== undefined, true);
});

test('a second organization claiming a published address is refused at save, naming the slug', async () => {
  const db = makeFakeDb({
    'cmsOrganizations/example-fund': { ...ORG, visible: true, revision: 1 },
  });
  const res = await createOrganization(db, 'example-fund', { ...ORG, name: 'Another Fund' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.message, 'slug: another organization already uses "example-fund"');
  assert.equal(db.read('cmsOrganizations_drafts', 'example-fund'), undefined);
  assert.equal(db.read('cmsOrganizations', 'example-fund').name, ORG.name);
});

test('a second organization claiming an address held only by a draft is refused, and the first draft is unchanged', async () => {
  const db = makeFakeDb();
  const first = await createOrganization(db, 'example-fund', { ...ORG });
  assert.equal(first.statusCode, 200, JSON.stringify(first.body));
  const before = db.read('cmsOrganizations_drafts', 'example-fund');

  const second = await createOrganization(db, 'example-fund', { ...ORG, name: 'Another Fund', tier: 'partner' });
  assert.equal(second.statusCode, 409);
  assert.equal(second.body.error.message, 'slug: another organization already uses "example-fund"');
  assert.deepEqual(db.read('cmsOrganizations_drafts', 'example-fund'), before);
  assert.equal(db.ids('admin_logs').length, 1, 'only the first create is logged');
});

test('an organization stored under an id that is not a slug stays editable', async () => {
  const db = makeFakeDb({ 'cmsOrganizations/Legacy_Org': { ...ORG, visible: true, revision: 1 } });
  const res = await updateOrganization(db, 'Legacy_Org', { description: 'Edited.' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read('cmsOrganizations_drafts', 'Legacy_Org').description, 'Edited.');
});

test('every other collection keeps its own already-exists words', async () => {
  const db = makeFakeDb({ 'cmsSchedule/s1': { title: 'x', revision: 1 } });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 's1', fields: {} } }),
    res,
  );
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.message, 'That document already exists; use cmsUpdateContent.');
});

// --- review round (c2, finding 1) ---------------------------------------------

test('a sponsor package limit sent as the deletion sentinel leaves the stored draft without one', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/sponsor_packages__supporting': {
      section: 'sponsor_packages', field: 'supporting', blockType: 'sponsor_package',
      name: 'Supporting', limit: 3, benefits: '<p>Materials.</p>', status: 'dirty',
    },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { section: 'sponsor_packages', field: 'supporting', fields: { name: 'Supporting', limit: DELETE_FIELD_SENTINEL } } }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const draft = db.read('cmsContent_drafts', 'sponsor_packages__supporting');
  assert.equal('limit' in draft, false);
  assert.equal(draft.benefits, '<p>Materials.</p>');
});

// --- Codex review on #281 ------------------------------------------------------

// The page draws "Open to N sponsors" only for a whole number of 1 or more,
// so any other limit would be saved, published, and then silently not shown.
test('a sponsor package limit that is not a whole number of 1 or more is refused at save, and nothing is written', async () => {
  for (const limit of [-1, 0, 2.5, '3', true, Number.MAX_SAFE_INTEGER + 1]) {
    const db = makeFakeDb();
    const res = fakeRes();
    await createCmsCreateContentHandler(deps(db))(
      req({ body: { section: 'sponsor_packages', field: 'presenting', fields: { blockType: 'sponsor_package', name: 'Presenting', benefits: '<p>x</p>', limit } } }),
      res,
    );
    assert.equal(res.statusCode, 400, `limit ${String(limit)}`);
    assert.match(res.body.error.message, /^limit: must be a whole number of 1 or more/);
    assert.equal(db.read('cmsContent_drafts', 'sponsor_packages__presenting'), undefined);
  }
  for (const limit of [1, 3, undefined, null]) {
    const db = makeFakeDb();
    const res = fakeRes();
    const fields = { blockType: 'sponsor_package', name: 'Presenting', benefits: '<p>x</p>' };
    if (limit !== undefined) fields.limit = limit;
    await createCmsCreateContentHandler(deps(db))(
      req({ body: { section: 'sponsor_packages', field: 'presenting', fields } }),
      res,
    );
    assert.equal(res.statusCode, 200, `limit ${String(limit)}: ${JSON.stringify(res.body)}`);
  }
});

test('an update that sets a bad sponsor package limit is refused, and the stored draft keeps its limit', async () => {
  const db = makeFakeDb({
    'cmsContent_drafts/sponsor_packages__supporting': {
      section: 'sponsor_packages', field: 'supporting', blockType: 'sponsor_package',
      name: 'Supporting', limit: 3, benefits: '<p>Materials.</p>', status: 'dirty',
    },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { section: 'sponsor_packages', field: 'supporting', fields: { limit: -2 } } }),
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.equal(db.read('cmsContent_drafts', 'sponsor_packages__supporting').limit, 3);
});

// --- timeline entries (issue #194) ------------------------------------------

const ENTRY = Object.freeze({
  year: 2024,
  title: 'The first meeting',
  description: 'Teams compared shared reporting projects.',
});

function createEntry(db, docId, fields, extra = {}) {
  const res = fakeRes();
  return createCmsCreateContentHandler(deps(db, extra))(
    req({ ...extra.request, body: { collection: 'cmsTimeline', docId, fields, visible: true } }),
    res,
  ).then(() => res);
}

function updateEntry(db, docId, fields) {
  const res = fakeRes();
  return createCmsUpdateContentHandler(deps(db))(
    req({ body: { collection: 'cmsTimeline', docId, fields } }),
    res,
  ).then(() => res);
}

test('a timeline entry whose year is not a number is refused at save, naming the field, and nothing is written', async () => {
  const db = makeFakeDb();
  const res = await createEntry(db, 'edition-2024', { ...ENTRY, year: '2024' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'year: enter a year from 1900 to 2100 as four digits');
  assert.equal(db.read('cmsTimeline_drafts', 'edition-2024'), undefined);
  assert.equal(db.ids('admin_logs').length, 0, 'a refused save writes no admin log row');
});

test('a timeline entry refuses a key it does not store, by name', async () => {
  const db = makeFakeDb();
  const res = await createEntry(db, 'edition-2024', { ...ENTRY, colour: 'x' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'colour: unknown field');
  assert.equal(db.read('cmsTimeline_drafts', 'edition-2024'), undefined);
});

test('a timeline update is judged on the merged entry', async () => {
  const db = makeFakeDb({
    'cmsTimeline_drafts/edition-2024': { ...ENTRY, title: { text: 'x' }, status: 'dirty' },
  });
  const res = await updateEntry(db, 'edition-2024', { description: 'New words.' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'title: must be text');
  assert.equal(db.read('cmsTimeline_drafts', 'edition-2024').description, ENTRY.description);
});

test('a partial timeline save keeps other edits in the newer draft', async () => {
  const db = makeFakeDb({
    'cmsTimeline/edition-2024': { ...ENTRY, visible: true },
    'cmsTimeline_drafts/edition-2024': {
      ...ENTRY, description: 'The organizers added a workshop.', url: '/schedule',
      image: 'cms-images/edition/meeting.webp', alt: 'Attendees at a table', visible: false, status: 'dirty',
    },
  });
  const res = await updateEntry(db, 'edition-2024', { title: 'The opening meeting' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const draft = db.read('cmsTimeline_drafts', 'edition-2024');
  assert.equal(draft.title, 'The opening meeting');
  assert.equal(draft.year, ENTRY.year);
  assert.equal(draft.description, 'The organizers added a workshop.');
  assert.equal(draft.url, '/schedule');
  assert.equal(draft.image, 'cms-images/edition/meeting.webp');
  assert.equal(draft.alt, 'Attendees at a table');
  assert.equal(draft.visible, false);
});

test('a timeline update over a stored stray key saves, and the stray key is gone', async () => {
  const db = makeFakeDb({
    'cmsTimeline_drafts/edition-2024': { ...ENTRY, location: 'Hall A', status: 'dirty', visible: true },
  });
  const res = await updateEntry(db, 'edition-2024', { title: 'The first meeting, again' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const draft = db.read('cmsTimeline_drafts', 'edition-2024');
  assert.equal(draft.title, 'The first meeting, again');
  assert.equal(Object.prototype.hasOwnProperty.call(draft, 'location'), false);
});

test('a valid timeline entry is stored trimmed, with a blank description as null', async () => {
  const db = makeFakeDb();
  const res = await createEntry(db, 'edition-2024', { year: 2024, title: '  The first meeting ', description: '  ' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { docPath: 'cmsTimeline_drafts/edition-2024', docId: 'edition-2024', status: 'dirty', savedAt: now() });
  const draft = db.read('cmsTimeline_drafts', 'edition-2024');
  assert.equal(draft.year, 2024);
  assert.equal(draft.title, 'The first meeting');
  assert.equal(draft.description, null);
  assert.equal(draft.status, 'dirty');
  assert.equal(draft.visible, true);
  assert.equal(db.ids('admin_logs').length, 1);
});

test('a staff admin creates a timeline entry', async () => {
  const STAFF = { uid: 'staff-1', email: 'staff@example.org', email_verified: true };
  const db = makeFakeDb();
  const res = await createEntry(db, 'edition-2024', { ...ENTRY }, {
    auth: { async verifyIdToken(t) { if (t === 'staff-token') return STAFF; throw new Error('bad'); } },
    request: { token: 'staff-token' },
  });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read('cmsTimeline_drafts', 'edition-2024').updatedBy, 'staff@example.org');
});

test('the timeline seam leaves content blocks and sessions alone', async () => {
  const db = makeFakeDb();
  // A block or a session may carry a `year` of any shape and keys the entry
  // does not know; the seam is not their rule.
  let res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { section: 'hero', field: 'era', fields: { blockType: 'text', value: 'x', year: 'then', colour: 'x' } } }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read('cmsContent_drafts', 'hero__era').colour, 'x');
  res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 'sess-era', fields: { title: 'x', year: 'then' } } }),
    res,
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read('cmsSchedule_drafts', 'sess-era').year, 'then');
});

test('a timeline entry created, edited and published is live with its three fields', async () => {
  const db = makeFakeDb();
  let res = await createEntry(db, 'edition-2024', { ...ENTRY });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  res = await updateEntry(db, 'edition-2024', { title: 'The first meeting ', description: null });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  await publishDocs({ db, collection: 'cmsTimeline', docIds: ['edition-2024'], actor: ADMIN, now });
  const live = db.read('cmsTimeline', 'edition-2024');
  assert.equal(live.year, 2024);
  assert.equal(live.title, 'The first meeting');
  assert.equal(live.description, null);
  assert.equal(live.visible, true);
  assert.equal(db.read('cmsTimeline_drafts', 'edition-2024').status, 'clean');
});


test('cmsCreateContent accepts a block for a custom section with empty allowedBlocks', async () => {
  const db = makeFakeDb({ 'cmsPages/custom': { id: 'custom', sections: [{ id: 'body', allowedBlocks: [], maxBlocks: 2 }] } });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(req({ body: { pageId: 'custom', section: 'body', field: 'image', fields: { blockType: 'image', url: 'https://example.org/image.jpg', alt: 'Example' } }, rawBody: true }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read('cmsContent_drafts', 'body__image').blockType, 'image');
});

test('cmsCreateContent keeps built-in restrictions even when stored allowedBlocks is empty', async () => {
  const db = makeFakeDb({ 'cmsPages/home': { id: 'home', systemPage: true, sections: [{ id: 'hero', allowedBlocks: [], maxBlocks: 4 }] } });
  const res = fakeRes();
  await createCmsCreateContentHandler(deps(db))(req({ body: { pageId: 'home', section: 'hero', field: 'body', fields: { blockType: 'richtext', value: '<p>Body</p>' } }, rawBody: true }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^blockType: this section cannot show that type/);
});


test('cmsUpdateContent refuses a hero block turning into a second picture, and lets the only one through', async () => {
  const hero = { id: 'hero', allowedBlocks: ['text', 'cta', 'image'], maxBlocks: 4 };
  const toImage = (field) => req({ body: { section: 'hero', field, fields: { blockType: 'image', url: 'https://example.org/b.jpg', alt: 'B' } } });
  const db = makeFakeDb({
    'cmsPages/home': { id: 'home', systemPage: true, sections: [hero] },
    'cmsContent/hero__title': { section: 'hero', field: 'title', blockType: 'text', value: 'Title', visible: true },
    'cmsContent/hero__photo': { section: 'hero', field: 'photo', blockType: 'image', url: 'https://example.org/a.jpg', alt: 'A', visible: true },
  });
  const refused = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(toImage('title'), refused);
  assert.equal(refused.statusCode, 400);
  assert.match(refused.body.error.message, /^blockType: the home hero shows one picture/);
  assert.equal(db.ids('cmsContent_drafts').length, 0);

  const edited = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(toImage('photo'), edited);
  assert.equal(edited.statusCode, 200, JSON.stringify(edited.body));

  const first = makeFakeDb({
    'cmsPages/home': { id: 'home', systemPage: true, sections: [hero] },
    'cmsContent/hero__title': { section: 'hero', field: 'title', blockType: 'text', value: 'Title', visible: true },
  });
  const converted = fakeRes();
  await createCmsUpdateContentHandler(deps(first))(toImage('title'), converted);
  assert.equal(converted.statusCode, 200, JSON.stringify(converted.body));
  assert.equal(first.ids('cmsContentSectionLocks').length, 1);
});

test('cmsUpdateContent refuses a second hero picture when the page draft lists no hero section', async () => {
  const toImage = req({ body: { section: 'hero', field: 'title', fields: { blockType: 'image', url: 'https://example.org/b.jpg', alt: 'B' } } });
  const db = makeFakeDb({
    'cmsPages/home': { id: 'home', systemPage: true, sections: [{ id: 'hero', allowedBlocks: ['text', 'cta', 'image'], maxBlocks: 4 }] },
    'cmsPages_drafts/home': { id: 'home', systemPage: true, sections: [] },
    'cmsContent/hero__title': { section: 'hero', field: 'title', blockType: 'text', value: 'Title', visible: true },
    'cmsContent/hero__photo': { section: 'hero', field: 'photo', blockType: 'image', url: 'https://example.org/a.jpg', alt: 'A', visible: true },
  });
  const refused = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(toImage, refused);
  assert.equal(refused.statusCode, 400);
  assert.match(refused.body.error.message, /^blockType: the home hero shows one picture/);
  assert.equal(db.ids('cmsContent_drafts').length, 0);
});

test('cmsUpdateContent refuses turning the hero picture into a fifth counted block', async () => {
  const db = makeFakeDb({
    'cmsPages/home': { id: 'home', systemPage: true, sections: [{ id: 'hero', allowedBlocks: ['text', 'cta', 'image'], maxBlocks: 4 }] },
    'cmsContent/hero__title': { section: 'hero', field: 'title', blockType: 'text', value: 'Title', visible: true },
    'cmsContent/hero__subtitle': { section: 'hero', field: 'subtitle', blockType: 'text', value: 'Line', visible: true },
    'cmsContent/hero__cta1': { section: 'hero', field: 'cta1', blockType: 'cta', label: 'Go', url: '/schedule', visible: true },
    'cmsContent/hero__cta2': { section: 'hero', field: 'cta2', blockType: 'cta', label: 'Register', url: '/register', visible: true },
    'cmsContent/hero__photo': { section: 'hero', field: 'photo', blockType: 'image', url: 'https://example.org/a.jpg', alt: 'A', visible: true },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(req({ body: { section: 'hero', field: 'photo', fields: { blockType: 'cta', label: 'More', url: '/about' } } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^blockType: the hero already has its maximum of 4 blocks/);
  assert.equal(db.ids('cmsContent_drafts').length, 0);
});

test('cmsUpdateContent rejects a type change the built-in renderer cannot show', async () => {
  const db = makeFakeDb({
    'cmsPages/home': { id: 'home', systemPage: true, sections: [{ id: 'hero', allowedBlocks: ['text', 'cta', 'image'], maxBlocks: 4 }] },
    'cmsContent/hero__title': { section: 'hero', field: 'title', blockType: 'text', value: 'Title', visible: true },
  });
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(req({ body: { section: 'hero', field: 'title', fields: { blockType: 'richtext', value: '<p>Title</p>' } } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /^blockType:/);
  assert.equal(db.ids('cmsContent_drafts').length, 0);
});

// --- stale saves: each editor sends the values it opened --------------------

function openedSession() {
  return makeFakeDb({
    'cmsSchedule_drafts/s1': {
      ...VALID_SESSION_FIELDS,
      status: 'dirty',
      updatedBy: 'admin@example.org',
      updatedAt: new Date(NOW),
    },
  });
}

async function saveSession(db, fields, opened) {
  const res = fakeRes();
  await createCmsUpdateContentHandler(deps(db))(
    req({ body: { collection: 'cmsSchedule', docId: 's1', fields, ...(opened ? { expected: opened } : {}) }, rawBody: true }),
    res,
  );
  return res;
}

test('two editors who change different fields of one session both keep their change', async () => {
  const db = openedSession();
  const opened = { ...VALID_SESSION_FIELDS };
  assert.equal((await saveSession(db, { ...opened, title: 'Title from A' }, opened)).statusCode, 200);
  // B opened the same version and sends the whole form, with A's title still old.
  assert.equal((await saveSession(db, { ...opened, description: 'Description from B' }, opened)).statusCode, 200);
  const saved = db.read('cmsSchedule_drafts', 's1');
  assert.equal(saved.title, 'Title from A');
  assert.equal(saved.description, 'Description from B');
});

test('a second editor who changes the same field is refused, with who changed it', async () => {
  const db = openedSession();
  const opened = { ...VALID_SESSION_FIELDS };
  assert.equal((await saveSession(db, { title: 'Title from A' }, opened)).statusCode, 200);
  const res = await saveSession(db, { title: 'Title from B', description: 'Description from B' }, opened);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'edit-conflict');
  assert.deepEqual(res.body.error.fields, ['title']);
  assert.equal(res.body.error.updatedBy, 'admin@example.org');
  assert.equal(res.body.error.updatedAt, new Date(NOW).toISOString());
  assert.equal(res.body.error.message, 'Someone else changed this after you opened it, so your changes were not saved. admin@example.org saved it last. Your changes are still on this screen. Look at their version, then save again.');
  assert.doesNotMatch(res.body.error.message, /title/);
  const saved = db.read('cmsSchedule_drafts', 's1');
  assert.equal(saved.title, 'Title from A');
  assert.equal(saved.description, VALID_SESSION_FIELDS.description);
});

test('an open editor changes the same field twice, whatever form the first save stored', async () => {
  const actor = { updatedBy: 'admin@example.org', updatedAt: new Date(NOW), status: 'dirty' };
  const image = { image: 'cms-images/a1/room.png', alt: 'Room' };
  const event = { title: 'Clinic', ...image };
  const entry = { year: 2026, title: 'Founded', ...image };
  const person = (url) => [{ name: 'Rae Okonkwo', role: null, organization: null, bio: null, photo: null, links: [{ label: 'Site', url }] }];
  // Each row: the record, then a field as typed, as stored, and as another person changes it.
  const rows = [
    ['cmsSchedule', VALID_SESSION_FIELDS, 'recordingUrl', 'https://video.example.org', 'https://video.example.org/', 'https://other.example.org/'],
    ['cmsEvents', event, 'linkUrl', 'https://tickets.example.org', 'https://tickets.example.org/', 'https://other.example.org/'],
    ['cmsEvents', event, 'color', '#AA3300', '#aa3300', '#112233'], // eslint-disable-line no-restricted-syntax
    ['cmsEvents', event, 'alt', 'Main room ', 'Main room', 'Small room'],
    ['cmsEvents', event, 'venueAddress', '1 Main St,\nMontclair', '1 Main St, Montclair', '2 Main St'],
    ['cmsEvents', event, 'people', person('https://rae.example.org'), person('https://rae.example.org/'), person('https://other.example.org/')],
    ['cmsOrganizations', { name: 'Example Library' }, 'url', 'https://library.example.org', 'https://library.example.org/', 'https://other.example.org/'],
    ['cmsOrganizations', { name: 'Example Library' }, 'description', ' Books. ', 'Books.', 'Maps.'],
    ['cmsTimeline', entry, 'url', 'https://history.example.org', 'https://history.example.org/', 'https://other.example.org/'],
    ['cmsTimeline', entry, 'description', 'One\r\nTwo ', 'One\nTwo', 'Three'],
    ['cmsTimeline', entry, 'alt', ' First room', 'First room', 'Small room'],
    ['cmsContent', { section: 'about', field: 'intro', blockType: 'richtext', value: '<p>Old</p>' }, 'value', '<p onclick="x">Text<br /></p>', '<p>Text<br></p>', '<p>Theirs</p>'],
  ];
  for (const [collection, record, key, typed, stored, theirs] of rows) {
    const id = collection === 'cmsContent' ? 'about__intro' : 'one';
    const db = makeFakeDb({ [`${collection}_drafts/${id}`]: { ...record, ...actor } });
    const save = async (value, opened) => {
      const res = fakeRes();
      const target = collection === 'cmsContent' ? { section: 'about', field: 'intro' } : { collection, docId: id };
      await createCmsUpdateContentHandler(deps(db))(req({ body: { ...target, fields: { [key]: value }, expected: { [key]: opened } }, rawBody: true }), res);
      return res.statusCode;
    };
    const read = () => db.read(`${collection}_drafts`, id)[key];
    const label = `${collection}.${key}`;
    const before = record[key];
    assert.equal(await save(typed, before), 200, label);
    assert.deepEqual(read(), stored, label);
    // The form still holds the typed text as the value it opened.
    assert.equal(await save(theirs, typed), 200, `${label}: second change`);
    assert.deepEqual(read(), theirs, label);
    // The field really moved on, so the form that opened the typed text is refused.
    assert.equal(await save(before ?? null, typed), 409, `${label}: outdated`);
    assert.deepEqual(read(), theirs, label);
  }
});

test('a save without the opened values still writes as before', async () => {
  const db = openedSession();
  assert.equal((await saveSession(db, { title: 'Title from A' }, VALID_SESSION_FIELDS)).statusCode, 200);
  assert.equal((await saveSession(db, { title: 'Title from B' })).statusCode, 200);
  assert.equal(db.read('cmsSchedule_drafts', 's1').title, 'Title from B');
  assert.equal((await saveSession(db, { title: 'x' }, 'not an object')).statusCode, 400);
});

test('a visibility change can accompany expected content fields', async () => {
  const db = openedSession();
  const save = async (visible, expected) => {
    const res = fakeRes();
    await createCmsUpdateContentHandler(deps(db))(req({
      body: { collection: 'cmsSchedule', docId: 's1', visible, fields: {}, expected },
    }), res);
    return res.statusCode;
  };
  assert.equal(await save(false, { title: VALID_SESSION_FIELDS.title }), 200);
  assert.equal(db.read('cmsSchedule_drafts', 's1').visible, false);
  // An editor that supplied the visibility it opened preserves the newer value.
  assert.equal(await save(true, { visible: true }), 200);
  assert.equal(db.read('cmsSchedule_drafts', 's1').visible, false);
  assert.equal(await save(true, { visible: false }), 200);
  assert.equal(db.read('cmsSchedule_drafts', 's1').visible, true);
});

test('a deletion marker for a field the editor left empty keeps what another editor added', async () => {
  const db = openedSession();
  const opened = { ...VALID_SESSION_FIELDS };
  const translations = { es: { title: 'Sesión' } };
  assert.equal((await saveSession(db, { translations }, opened)).statusCode, 200);
  const res = await saveSession(db, { title: 'Title from B', translations: '__cms_delete_field__' }, opened);
  assert.equal(res.statusCode, 200);
  const saved = db.read('cmsSchedule_drafts', 's1');
  assert.equal(saved.title, 'Title from B');
  assert.deepEqual(saved.translations, translations);
});

// --- small events --------------------------------------------------

const WEBINAR = Object.freeze({
  title: 'Records requests that get answers',
  startsAt: '2027-01-12T18:00:00.000Z',
  endsAt: '2027-01-12T19:00:00.000Z',
  timezone: 'America/New_York',
  format: 'online',
});

function saveEvent(create, db, docId, fields) {
  const res = fakeRes();
  return create(deps(db))(req({ body: { collection: 'cmsEvents', docId, fields } }), res).then(() => res);
}

test('a small event is saved as a draft with a title alone, and its description is sanitized', async () => {
  const db = makeFakeDb();
  const created = await saveEvent(createCmsCreateContentHandler, db, 'records-requests', { title: '  Records requests ' });
  assert.equal(created.statusCode, 200, JSON.stringify(created.body));
  const updated = await saveEvent(createCmsUpdateContentHandler, db, 'records-requests', {
    description: '<p onclick="x()">Bring a request.</p><script>x()</script>',
  });
  assert.equal(updated.statusCode, 200, JSON.stringify(updated.body));
  const draft = db.read('cmsEvents_drafts', 'records-requests');
  assert.equal(draft.title, 'Records requests');
  assert.equal(draft.description, '<p>Bring a request.</p>');
  assert.equal(db.read('cmsEvents', 'records-requests'), undefined, 'a save publishes nothing');
  await saveEvent(createCmsUpdateContentHandler, db, 'records-requests', { description: '<p><br></p>' });
  assert.equal(db.read('cmsEvents_drafts', 'records-requests').description, null);
});

test('a small event refuses the meeting link and any other field outside its set', async () => {
  const db = makeFakeDb();
  const res = await saveEvent(createCmsCreateContentHandler, db, 'records-requests', {
    ...WEBINAR, meetingUrl: 'https://example.org/meet/1',
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.message, 'meetingUrl: unknown field');
  assert.equal(db.read('cmsEvents_drafts', 'records-requests'), undefined);
});

test('a small event address is checked and used once', async () => {
  const db = makeFakeDb();
  const bad = await saveEvent(createCmsCreateContentHandler, db, 'Records Requests', WEBINAR);
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body.error.message, /^slug: /);
  assert.equal((await saveEvent(createCmsCreateContentHandler, db, 'records-requests', WEBINAR)).statusCode, 200);
  const again = await saveEvent(createCmsCreateContentHandler, db, 'records-requests', WEBINAR);
  assert.equal(again.statusCode, 409);
  assert.equal(again.body.error.message, 'slug: another event already uses "records-requests"');
});

test('deleting a small event deletes its meeting link in the same transaction', async () => {
  const db = makeFakeDb({
    'cmsEvents/records-requests': { ...WEBINAR, visible: true },
    'event_private/records-requests': { joinUrl: 'https://example.org/meet', joinNotes: null, revision: 1 },
    'event_private/other': { joinUrl: 'https://example.org/other', joinNotes: null, revision: 1 },
  });
  const res = await saveEvent(createCmsDeleteContentHandler, db, 'records-requests');
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(db.read('cmsEvents', 'records-requests'), undefined);
  assert.equal(db.read('event_private', 'records-requests'), undefined);
  assert.ok(db.read('event_private', 'other'));
  assert.equal(db.commitCount, 0, 'one transaction, not a write batch');
});

test('an event that people signed up for is not deletable', async () => {
  const db = makeFakeDb({
    'cmsEvents/records-requests': { ...WEBINAR, visible: true },
    'event_signups/s1': { eventId: 'records-requests', status: 'cancelled' },
  });
  const res = await saveEvent(createCmsDeleteContentHandler, db, 'records-requests');
  assert.deepEqual([res.statusCode, res.body.error.code], [409, 'has-signups']);
  assert.ok(db.read('cmsEvents', 'records-requests'));
});
