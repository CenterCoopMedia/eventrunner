'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { main, readDeployment } = require('./generate-content.cjs');
const { emitSiteContent } = require('./lib/emit.cjs');

const ROOT = path.resolve(__dirname, '..');

/**
 * Minimal Firestore read fake. The cms test fake deliberately exposes no
 * unfiltered `collection().get()` (nothing in functions/ does one);
 * readDeployment does, so it gets a fake shaped for reads only.
 *
 * @param {{ config?: Record<string, object|null>,
 *           collections?: Record<string, Array<object>>,
 *           failing?: string[] }} seed
 */
function readFake({ config = {}, collections = {}, failing = [] } = {}) {
  const list = (name) => {
    if (failing.includes(name)) throw new Error(`transient read failure reading ${name}`);
    // `__id` is the document id; everything else is the stored data,
    // which may itself contain a field named `id`.
    return (collections[name] || []).map(({ __id, ...data }) => ({ id: __id, data: () => data }));
  };
  return {
    collection(name) {
      return {
        doc: (id) => ({
          _col: name,
          id,
          async get() {
            const doc = list(name).find((entry) => entry.id === id);
            return { exists: Boolean(doc), data: () => doc?.data() };
          },
        }),
        async get() {
          const docs = list(name);
          return { docs, size: docs.length, empty: docs.length === 0 };
        },
        select(...fields) {
          return { async get() {
            return { docs: list(name).map((doc) => ({ data: () => Object.fromEntries(fields.filter((field) => Object.hasOwn(doc.data(), field)).map((field) => [field, doc.data()[field]])) })) };
          } };
        },
        // readVisibleCollection queries `visible == true` server-side
        // — filtered in-memory here, '==' only, which
        // is all generate-content.cjs issues.
        where(field, op, value) {
          if (op !== '==') throw new Error(`readFake: unsupported operator ${op}`);
          return {
            async get() {
              const docs = list(name).filter((d) => d.data()[field] === value);
              return { docs, size: docs.length, empty: docs.length === 0 };
            },
          };
        },
      };
    },
    async getAll(...refs) {
      return refs.map((ref) => {
        const data = config[ref.id] ?? null;
        return { exists: data !== null, data: () => data };
      });
    },
  };
}

const CONFIG = { event: { name: 'x' }, features: {}, theme: { colors: {} } };

test('deployment emits visible public Updates with their display date and generation time', async () => {
  const path = '/updates';
  const publicPage = { __id: 'updates', path, visible: true };
  const config = { ...CONFIG, features: { updates: true } };
  const publishAt = '2026-05-14T09:00:00.000Z';
  const collections = {
    cmsPages: [publicPage],
    cmsUpdates: [
      { __id: 'notice', title: 'Published notice', visible: true, publishedBy: 'INTERNAL_AUTHOR',
        publishAt: { toMillis: () => Date.parse(publishAt) } },
      { __id: 'hidden', title: 'HIDDEN_NOTICE', visible: false },
    ],
    cmsUpdates_drafts: [{ __id: 'notice', title: 'DRAFT_NOTICE', visible: true }],
  };
  const before = Date.now();
  const snapshot = await readDeployment({ db: readFake({ config, collections }) });
  const { emitAll } = require('./lib/emit.cjs');
  const source = emitAll(snapshot)['updatesData.js'];
  const { updatesData, snapshotGeneratedAt } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  assert.deepEqual(updatesData, [
    { id: 'notice', title: 'Published notice', publishAt, visible: true },
  ]);
  assert.ok(Date.parse(snapshotGeneratedAt) >= before && Date.parse(snapshotGeneratedAt) <= Date.now());

  for (const input of [
    { config: CONFIG, collections },
    { config: { ...config, launch: { comingSoon: true } }, collections },
    { config, collections: { ...collections, cmsPages: [{ ...publicPage, visible: false }] } },
  ]) {
    assert.deepEqual((await readDeployment({ db: readFake(input) })).updates, []);
  }
});

test('the copy carries the version of each collection it holds, only once versions are tracked', async () => {
  const { emitAll } = require('./lib/emit.cjs');
  const record = { tracked: true, cmsPages: 'p1', cmsUpdates: 'u1' };
  const read = async (stored, features = {}) => {
    const collections = {
      cmsPages: [{ __id: 'updates', path: '/updates', visible: true }],
      ...(stored ? { config: [{ __id: 'content_versions', ...stored }] } : {}),
    };
    const source = emitAll(await readDeployment({ db: readFake({ config: { ...CONFIG, features }, collections }) }))['contentVersions.js'];
    return (await import(`data:text/javascript,${encodeURIComponent(source)}`)).contentVersions;
  };
  assert.equal(await read(null), null);
  assert.equal(await read({ cmsPages: 'p1' }), null);
  const withoutUpdates = { cmsContent: '', cmsPages: 'p1', cmsSchedule: '', cmsOrganizations: '', cmsTimeline: '', speakers_public: '' };
  // This copy holds no updates, so it cannot vouch for them.
  assert.deepEqual(await read(record), withoutUpdates);
  assert.deepEqual(await read(record, { updates: true }), { ...withoutUpdates, cmsUpdates: 'u1' });
});

test('the snapshot names the deployed ticketing provider, or null when unset', async () => {
  const { emitAll } = require('./lib/emit.cjs');
  for (const [input, provider] of [[' stripe ', 'stripe'], ['', null], [undefined, null]]) {
    const snapshot = await readDeployment({ db: readFake({ config: CONFIG, collections: {} }), ticketingProvider: input });
    const source = emitAll(snapshot)['eventConfig.js'];
    const { ticketing } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
    // A Stripe site with no catalog document has none published.
    assert.deepEqual(ticketing, { provider, catalogPublished: provider === 'stripe' ? false : null, homePrice: null });
  }
});

test('the snapshot holds the home page ticket price only while the organizer shows it and it is on sale (issue 1739)', async () => {
  const catalog = {
    currency: 'usd', capacity: 100, taxTreatment: 'not_collected', published: true, commercialTermsConfirmed: true,
    refundPolicy: 'Refunds until sales close.', showHomePrice: true,
    ticketTypes: [
      { id: 'early', name: 'Early bird', unitAmount: 2000, regularAmount: 2500, capacity: 50 },
      { id: 'general', name: 'General', unitAmount: 2500, capacity: 50 },
      { id: 'staff', name: 'Staff', unitAmount: 100, capacity: 50, visibility: 'hidden' },
    ],
  };
  const read = async (patch) => {
    const db = readFake({ config: CONFIG, collections: {} });
    const collection = db.collection.bind(db);
    db.collection = (name) => (name === 'ticket_catalog'
      ? { doc: () => ({ get: async () => ({ exists: true, data: () => ({ ...catalog, ...patch }) }) }) } : collection(name));
    const snapshot = await readDeployment({ db, ticketingProvider: 'stripe' });
    assert.equal(snapshot.catalogPublished, true);
    return snapshot.homePrice;
  };
  assert.deepEqual(await read({}), { name: 'Early bird', unitAmount: 2000, regularAmount: 2500, currency: 'usd' });
  for (const patch of [{ showHomePrice: false }, { salesPaused: true }, { salesEndAt: '2020-01-01T00:00:00.000Z' }]) {
    assert.equal(await read(patch), null, JSON.stringify(patch));
  }
});

test('publishes saves per shipped session, aggregates only, and none when bookmarks are off (issue 1966)', async () => {
  const { emitAll } = require('./lib/emit.cjs');
  const collections = {
    cmsSchedule: [{ __id: 's1', visible: true }, { __id: 's2', visible: true }, { __id: 'hidden', visible: false }],
    sessionBookmarks: [{ __id: 's1', count: 3 }, { __id: 's2', count: 0 }, { __id: 'hidden', count: 9 }, { __id: 'gone', count: 2 }],
  };
  const read = (sessionBookmarks) => readDeployment({ db: readFake({ config: { ...CONFIG, features: { sessionBookmarks } }, collections }) });
  const on = await read(true);
  assert.deepEqual(on.savedCounts, { s1: 3 });
  assert.match(emitAll(on)['scheduleData.js'], /export const savedCounts = \{\s*s1: 3,?\s*\};/);
  assert.deepEqual((await read(false)).savedCounts, {});
});

test('publishes a count of approved materials per shipped session, and none when materials are off (issue 2368)', async () => {
  const { emitAll } = require('./lib/emit.cjs');
  const collections = {
    cmsSchedule: [{ __id: 's1', visible: true }, { __id: 's2', visible: true }, { __id: 'hidden', visible: false }],
    session_materials_public: [
      { __id: 'm1', sessionId: 's1', filename: 'Slides.pdf' }, { __id: 'm2', sessionId: 's1', filename: 'Notes.pdf' },
      { __id: 'm3', sessionId: 'hidden', filename: 'Draft.pdf' }, { __id: 'm4', sessionId: 'gone', filename: 'Old.pdf' },
    ],
  };
  const read = (sessionMaterials) => readDeployment({ db: readFake({ config: { ...CONFIG, features: { sessionMaterials } }, collections }) });
  const on = await read(true);
  assert.deepEqual(on.materialCounts, { s1: 2 });
  const file = emitAll(on)['scheduleData.js'];
  assert.match(file, /export const materialCounts = \{\s*s1: 2,?\s*\};/);
  assert.doesNotMatch(file, /\.pdf/);
  assert.deepEqual((await read(false)).materialCounts, {});
});

test('deployment reads include approved paired text and never private draft translations', async () => {
  const translations = { es: { label: 'Texto publicado' } };
  const unpublished = { es: { label: 'PRIVATE_UNPUBLISHED_TRANSLATION' } };
  const db = readFake({ config: CONFIG, collections: {
    cmsPages: [{ __id: 'visit', path: '/visit', visible: true, translations }],
    cmsPages_drafts: [{ __id: 'visit', path: '/visit', translations: unpublished }],
    cmsContent: [{ __id: 'hero__title', visible: true, translations }],
    cmsContent_drafts: [{ __id: 'hero__title', translations: unpublished }],
    cmsSchedule: [{ __id: 'talk', visible: true, translations }],
    cmsSchedule_drafts: [{ __id: 'talk', translations: unpublished }],
  } });
  const snapshot = await readDeployment({ db });
  for (const records of [snapshot.pages, snapshot.content, snapshot.sessions]) {
    assert.deepEqual(records[0].translations, translations);
  }
  assert.ok(!JSON.stringify(snapshot).includes('PRIVATE_UNPUBLISHED_TRANSLATION'));
});

function quietly(fn) {
  const log = console.log;
  const error = console.error;
  const output = [];
  console.log = (...a) => output.push(a.join(' '));
  console.error = (...a) => output.push(a.join(' '));
  return Promise.resolve()
    .then(fn)
    .then((value) => ({ value, output: output.join('\n') }))
    .finally(() => { console.log = log; console.error = error; });
}

test('--demo --check passes against the committed snapshot', async () => {
  const { value } = await quietly(() => main(['--demo', '--check']));
  assert.equal(value, 0);
});

test('reading a real project refuses ANY output path inside the repository', async () => {
  // Not just the committed directory: a client's real event config landing
  // anywhere in the checkout of a public repo is the §8.6 hazard, and it
  // is one `git add -A` from being committed.
  for (const out of ['apps/web/src/generated', 'apps/web/client-generated', '.', 'scripts/../tmp-out']) {
    const { value, output } = await quietly(() => main(['--out', out]));
    assert.equal(value, 2, `--out ${out} should have been refused`);
    assert.match(output, /Refusing to write a real deployment inside the repository/);
  }
});

test('a sibling directory whose name starts with the repo name is not "inside" it', async () => {
  // Prefix matching would reject /work/run-of-show-out; path containment
  // must not be a string test. Getting past the guard means reaching the
  // credential resolver, which has nothing to work with in a test.
  const sibling = `${ROOT}-out`;
  await quietly(() => assert.rejects(
    () => main(['--out', sibling]),
    /EVENT_FIREBASE_PROJECT_ID/,
  ));
});

test('--demo may write inside the repo: that is what the committed snapshot is', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-content-'));
  const { value } = await quietly(() => main(['--demo', '--out', tmp]));
  assert.equal(value, 0);
  assert.equal(fs.existsSync(path.join(tmp, 'eventConfig.js')), true);
});

test('a stored `id` field never overrides the document id', async () => {
  // cmsPages docs legitimately carry an `id` field (§5.2). Spreading it
  // after doc.id would key the emitted set by the stored field, so two
  // documents could collapse onto one entry.
  const db = readFake({
    config: CONFIG,
    collections: {
      // Both documents carry a stale stored `id` of 'home'.
      cmsPages: [
        { __id: 'faq', id: 'home', label: 'FAQ', path: '/faq', visible: true },
        { __id: 'travel', id: 'home', label: 'Travel', path: '/travel', visible: true },
      ],
    },
  });
  const snapshot = await readDeployment({ db });
  assert.deepEqual(snapshot.pages.map((p) => p.id).sort(), ['faq', 'travel']);
});

test('a failing collection read fails generation instead of shipping an empty section', async () => {
  const db = readFake({ config: CONFIG, failing: ['speakers_public'] });
  await assert.rejects(() => readDeployment({ db }), /transient read failure/);
});

test('a missing config document names itself rather than emitting a broken bundle', async () => {
  const db = readFake({ config: {} });
  await assert.rejects(() => readDeployment({ db }), /config\/event is missing/);
});

// Regression guard for the bug this section exists to catch: unpublish
// sets `visible: false` on the LIVE doc without
// deleting it — reading the live collection unfiltered would ship an
// explicitly-unpublished doc into the public JS bundle.
test('readDeployment filters every publishable collection to visible docs only', async () => {
  const db = readFake({
    config: CONFIG,
    collections: {
      cmsPages: [{ __id: 'home', path: '/', visible: true }, { __id: 'hidden', path: '/hidden', visible: false }],
      cmsContent: [{ __id: 'a', visible: true }, { __id: 'b', visible: false }],
      cmsSchedule: [{ __id: 's1', visible: true }, { __id: 's2', visible: false }],
      cmsOrganizations: [{ __id: 'o1', visible: true }, { __id: 'o2', visible: false }],
      cmsTimeline: [{ __id: 't1', visible: true }, { __id: 't2', visible: false }],
    },
  });

  const snapshot = await readDeployment({ db });

  assert.deepEqual(snapshot.pages.map((d) => d.id), ['home']);
  assert.deepEqual(snapshot.content.map((d) => d.id), ['a']);
  assert.deepEqual(snapshot.sessions.map((d) => d.id), ['s1']);
  assert.deepEqual(snapshot.organizations.map((d) => d.id), ['o1']);
  assert.deepEqual(snapshot.timeline.map((d) => d.id), ['t1']);
});

test('an unpublished (visible: false) live doc never reaches the snapshot', async () => {
  const db = readFake({
    config: CONFIG,
    collections: { cmsContent: [{ __id: 'secret', title: 'should never ship', visible: false }] },
  });

  const snapshot = await readDeployment({ db });

  assert.deepEqual(snapshot.content, []);
});

test('publishes organization logo dimensions so the sponsor page can hold the logo box', async () => {
  const logo = 'cms-images/partners/wide-logo.png';
  const db = readFake({ config: CONFIG, collections: {
    cmsOrganizations: [
      { __id: 'wide', name: 'Wide', visible: true, logoPath: logo },
      { __id: 'none', name: 'No logo', visible: true, logoPath: null },
      { __id: 'remote', name: 'Remote', visible: true, logoPath: 'https://example.org/logo.png' },
    ],
  } });
  const requested = [];
  const snapshot = await readDeployment({
    db,
    storageBucket: 'demo-bucket',
    async fetchImpl(url) {
      const object = decodeURIComponent(new URL(url).pathname.split('/').at(-1));
      requested.push(object);
      return { ok: true, json: async () => ({ status: 'ready', sourceGeneration: '3', width: 1200, height: 300, source: logo, sizes: [] }) };
    },
  });
  assert.deepEqual(requested, ['cms-images/partners/_sizes/manifest.json']);
  assert.deepEqual(snapshot.imageDimensions, { [logo]: { width: 1200, height: 300 } });
});

test('records whether a Stripe catalog is published, with the public catalog rule', async () => {
  const { publishedTicketCatalog } = require('shared/ticketCommerce');
  const valid = {
    currency: 'usd', capacity: 10, taxTreatment: 'not_collected', commercialTermsConfirmed: true, refundPolicy: 'No refunds.',
    ticketTypes: [{ id: 'general', name: 'General', unitAmount: 0, capacity: 10 }],
  };
  assert.ok(publishedTicketCatalog({ ...valid, published: true }), 'fixture is a valid published catalog');
  const read = (provider, catalog) => readDeployment({
    db: readFake({ config: CONFIG, collections: catalog ? { ticket_catalog: [{ __id: 'current', ...catalog }] } : {} }),
    ticketingProvider: provider,
  });
  assert.equal((await read('stripe', { ...valid, published: true })).catalogPublished, true);
  assert.equal((await read('stripe', { ...valid, published: false })).catalogPublished, false);
  assert.equal((await read('stripe', { published: true })).catalogPublished, false);
  assert.equal((await read('stripe', null)).catalogPublished, false);
  assert.equal((await read('eventbrite', { ...valid, published: true })).catalogPublished, null);
});

test('records the deployed call for sessions with the live open rule and its public form link, and nothing else', async () => {
  const read = async (call) => (await readDeployment({
    db: readFake({ config: call === undefined ? CONFIG : { ...CONFIG, pitch_call: call }, collections: {} }),
  })).pitchCall;
  const none = { externalFormUrl: null };
  assert.deepEqual(await read(undefined), { enabled: false, closesAt: null, ...none });
  assert.deepEqual(await read({ enabled: false, closesAt: null, externalFormUrl: 'https://example.org/f' }), { enabled: false, closesAt: null, externalFormUrl: 'https://example.org/f' });
  assert.deepEqual(await read({ enabled: true, closesAt: null, externalFormUrl: 'https://example.org/f', prompt: 'PRIVATE' }), { enabled: true, closesAt: null, externalFormUrl: 'https://example.org/f' });
  assert.deepEqual(await read({ enabled: true, closesAt: null, externalFormUrl: 'http://example.org/f' }), { enabled: true, closesAt: null, ...none });
  assert.deepEqual(await read({ enabled: true, closesAt: '2027-03-01T17:00:00-05:00' }), { enabled: true, closesAt: '2027-03-01T22:00:00.000Z', ...none });
  // A deadline the open rule cannot read closes the call, as it does live.
  assert.deepEqual(await read({ enabled: true, closesAt: 'soon' }), { enabled: false, closesAt: null, ...none });
  assert.deepEqual(await read({ enabled: true }), { enabled: false, closesAt: null, ...none });
});

test('publishes the header logo dimensions first, so the header holds its box on first paint', async () => {
  const header = 'branding/brand/header.png';
  const logo = 'cms-images/partners/logo.png';
  const db = readFake({
    config: { ...CONFIG, theme: { colors: {}, logos: { primary: ` ${header} ` } } },
    collections: { cmsOrganizations: [{ __id: 'partner', name: 'Partner', visible: true, logoPath: logo }] },
  });
  const requested = [];
  const snapshot = await readDeployment({
    db,
    storageBucket: 'demo-bucket',
    async fetchImpl(url) {
      const object = decodeURIComponent(new URL(url).pathname.split('/').at(-1));
      requested.push(object);
      const source = object.startsWith('branding/') ? header : logo;
      return { ok: true, json: async () => ({ status: 'ready', sourceGeneration: '3', width: 480, height: 96, source, sizes: [] }) };
    },
  });
  assert.deepEqual(requested, ['branding/brand/_sizes/manifest.json', 'cms-images/partners/_sizes/manifest.json']);
  assert.deepEqual(snapshot.imageDimensions[header], { width: 480, height: 96 });
});

test('publishes the organizer logo dimensions only while small events are on', async () => {
  const logo = 'cms-images/club/logo.png';
  const read = async (events) => (await readDeployment({
    db: readFake({ config: { ...CONFIG, features: { events } }, collections: { config: [{ __id: 'organizer', name: 'Club', logo }] } }),
    storageBucket: 'demo-bucket',
    fetchImpl: async () => ({ ok: true, json: async () => ({ status: 'ready', sourceGeneration: '3', width: 480, height: 96, source: logo, sizes: [] }) }),
  })).imageDimensions;
  assert.deepEqual(await read(true), { [logo]: { width: 480, height: 96 } });
  assert.deepEqual(await read(false), {});
});

test('reads logo manifests after every content image, so logos never take their budget', async () => {
  const logo = 'cms-images/a-partners/logo.png';
  const photo = 'cms-images/z-gallery/photo.jpg';
  const db = readFake({ config: CONFIG, collections: {
    cmsContent: [{ __id: 'photo', blockType: 'image', url: photo, visible: true }],
    cmsOrganizations: [{ __id: 'partner', name: 'Partner', visible: true, logoPath: logo }],
  } });
  const requested = [];
  await readDeployment({
    db,
    storageBucket: 'demo-bucket',
    async fetchImpl(url) {
      requested.push(decodeURIComponent(new URL(url).pathname.split('/').at(-1)));
      return { ok: false };
    },
  });
  assert.deepEqual(requested.filter((object) => object.endsWith('manifest.json')), ['cms-images/z-gallery/_sizes/manifest.json', 'cms-images/a-partners/_sizes/manifest.json']);
  // With no manifest, each file's own header is read instead.
  assert.deepEqual(requested.filter((object) => !object.endsWith('manifest.json')).sort(), [logo, photo]);
});

test('reads an image without a size manifest from the start of the file', async () => {
  const footer = 'branding/foot/logo.svg';
  const map = 'cms-images/venue/plan.gif';
  const entry = 'cms-images/timeline/old.png';
  const db = readFake({
    config: {
      ...CONFIG,
      event: { ...CONFIG.event, venue: { map: { image: map } } },
      theme: { colors: {}, logos: { footer } },
    },
    collections: { cmsTimeline: [{ __id: 'one', visible: true, image: entry }] },
  });
  const files = {
    [footer]: '<svg xmlns="http://www.w3.org/2000/svg" width="250" viewBox="0 0 25 10"/>',
    [map]: Buffer.from('474946383961a00078000000', 'hex'),
  };
  const ranges = [];
  const snapshot = await readDeployment({
    db,
    storageBucket: 'demo-bucket',
    async fetchImpl(url, options) {
      const object = decodeURIComponent(new URL(url).pathname.split('/').at(-1));
      if (!(object in files)) return { ok: false };
      ranges.push(options.headers.Range);
      return { ok: true, arrayBuffer: async () => new Uint8Array(Buffer.from(files[object])).buffer };
    },
  });
  assert.deepEqual(ranges, ['bytes=0-65535', 'bytes=0-65535']);
  assert.deepEqual(snapshot.imageDimensions, {
    [footer]: { width: 250, height: 100, fromFile: true },
    [map]: { width: 160, height: 120, fromFile: true },
  });
});

test('publishes image dimensions and every image\'s copies', async () => {
  const hall = 'cms-images/first/hall.jpg';
  const foyer = 'cms-images/second/foyer.webp';
  const missing = 'cms-images/third/stage.png';
  const privateImage = 'cms-images/private/draft.jpg';
  const headshot = 'speaker-photos/ada/asset-1/ada.jpg';
  const image = (id, url, visible = true) => ({ __id: id, blockType: 'image', url, visible });
  const db = readFake({ config: CONFIG, collections: {
    cmsContent: [
      image('hall', hall),
      image('hall-again', hall),
      { ...image('foyer', foyer), section: 'hero' },
      // Its picture for dark mode (#2055) is read with the hero's.
      { ...image('missing', missing), section: 'hero', darkUrl: hall },
      // Reused below the hero, it keeps the hero's place in the read order.
      image('foyer-again', foyer),
      image('external', 'https://example.org/photo.jpg'),
      { ...image('unpublished', privateImage, false), section: 'hero' },
    ],
    cmsContent_drafts: [image('draft', privateImage)],
    // A headshot is outside the media library and still gets its copies (#1938).
    speakers_public: [{ __id: 'ada', speakerId: 'ada', displayName: 'Ada', headshotPath: headshot }],
  } });
  const requested = [];
  const snapshot = await readDeployment({
    db,
    storageBucket: 'demo-bucket',
    async fetchImpl(url, options) {
      const parsed = new URL(url);
      assert.equal(parsed.origin, 'https://firebasestorage.googleapis.com');
      assert.equal(parsed.search, '?alt=media');
      assert.equal(options.redirect, 'error');
      const object = decodeURIComponent(parsed.pathname.split('/').at(-1));
      requested.push(object);
      if (object.startsWith('cms-images/third/')) throw new Error('Storage unavailable');
      const source = object.startsWith('cms-images/first/') ? hall
        : object.startsWith('speaker-photos/') ? headshot : foyer;
      const manifest = {
        status: 'ready', sourceGeneration: '7', width: 1200, source,
        sizes: [{ target: 320, width: 320, path: `${path.posix.dirname(source)}/_sizes/7/320.webp` }],
        ...(source === foyer ? {} : { height: 800 }),
      };
      return { ok: true, json: async () => manifest };
    },
  });
  // The hall is a hero's dark picture, so it is read first with the hero's.
  assert.deepEqual(requested.filter((object) => object.endsWith('manifest.json')), [
    'cms-images/first/_sizes/manifest.json',
    'cms-images/second/_sizes/manifest.json',
    'cms-images/third/_sizes/manifest.json',
    'speaker-photos/ada/asset-1/_sizes/manifest.json',
  ]);
  // A manifest without a height, or none at all, sends the read to the file.
  assert.deepEqual(requested.filter((object) => !object.endsWith('manifest.json')).sort(), [foyer, missing]);
  assert.deepEqual(snapshot.imageDimensions, {
    [hall]: { width: 1200, height: 800 },
    [headshot]: { width: 1200, height: 800 },
  });
  // Each copy is named by its folder width; the page rebuilds its path.
  const copies = { width: 1200, generation: '7', sizes: [{ width: 320, target: 320 }] };
  assert.deepEqual(snapshot.imageSizes, { [foyer]: copies, [hall]: copies, [headshot]: copies });
  const emitted = emitSiteContent(snapshot.content, snapshot.imageDimensions, snapshot.imageSizes);
  assert.match(
    emitted,
    /export const imageDimensions = \{\s+'cms-images\/first\/hall\.jpg': \{\s+width: 1200,\s+height: 800,/,
  );
  assert.match(emitted, /export const imageSizes = \{\s+'cms-images\/first\/hall\.jpg': \{\s+width: 1200,/);
});

// Speakers come from the one-way `speakers_public` projection, never from
// the canonical `speakers` store (ADR 0001, decision 8): the canonical record carries
// `email`, `uid`, and `inviteToken`, and the bundle is publicly served
// JavaScript. The projection also has no `visible` field — a speaker who
// is not `approved` simply has no document there — so it is read
// unfiltered.
test('speakers are read from speakers_public, never from the canonical store', async () => {
  const db = readFake({
    config: CONFIG,
    collections: {
      speakers: [{ __id: 'canonical', firstName: 'A', email: 'a@example.org', inviteToken: 'tok' }],
      speakers_public: [{ __id: 's1', speakerId: 's1', displayName: 'A B' }],
    },
  });

  const snapshot = await readDeployment({ db });

  assert.deepEqual(snapshot.speakers.map((d) => d.id), ['s1']);
  assert.equal('email' in snapshot.speakers[0], false);
  assert.equal('inviteToken' in snapshot.speakers[0], false);
  // `speakerId` is the doc id under another name; the snapshot keys on `id`.
  assert.equal('speakerId' in snapshot.speakers[0], false);
});

// A CRLF checkout (the Windows git default, core.autocrlf=true) rewrites
// every LF this script wrote to CRLF on disk. The generated content on
// disk is then byte-different from what emitAll() produces in memory even
// though nothing meaningful changed, so --check must compare on content,
// not line endings (issue #102).
test('--demo --check is not fooled by CRLF line endings on disk', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-content-crlf-'));
  await quietly(() => main(['--demo', '--out', tmp]));

  // Simulate a CRLF checkout: rewrite every generated file's line endings.
  for (const name of fs.readdirSync(tmp)) {
    const file = path.join(tmp, name);
    const original = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, original.replace(/\n/g, '\r\n'));
  }

  const { value, output } = await quietly(() => main(['--demo', '--out', tmp, '--check']));

  assert.equal(value, 0, `expected --check to pass on a CRLF checkout, got:\n${output}`);
});

test('--demo --check flags an unexpected extra file, not just content differences', async () => {
  // A byte-for-byte match on the expected six files is not the whole
  // hygiene gate — it says nothing about an EXTRA file sitting in the
  // directory (a leaked real-deployment artifact, a stray debug file).
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-content-check-'));
  await quietly(() => main(['--demo', '--out', tmp]));
  fs.writeFileSync(path.join(tmp, 'leaked-client-data.js'), 'export const secret = 1;\n');

  const { value, output } = await quietly(() => main(['--demo', '--out', tmp, '--check']));

  assert.equal(value, 1);
  assert.match(output, /unexpected file/);
  assert.match(output, /leaked-client-data\.js/);
});


test('deployment generation refuses visible and hidden legacy pitch pages without emitting content', async () => {
  for (const path of ['/pitch', '/pitch/guidelines']) {
    for (const visible of [true, false]) {
      const db = readFake({ config: CONFIG, collections: { cmsPages: [{ __id: 'legacy', path, visible }] } });
      await assert.rejects(readDeployment({ db }), /Session pitch route collision: Rename the CMS page paths/);
    }
  }
});


test('deployment checks legacy page draft paths without including draft bodies', async () => {
  for (const path of ['/pitch', '/pitch/guidelines']) {
    const db = readFake({ config: CONFIG, collections: { cmsPages_drafts: [{ __id: 'legacy-draft', path, title: 'PRIVATE-DRAFT' }] } });
    await assert.rejects(readDeployment({ db }), /Session pitch route collision/);
  }
  const db = readFake({ config: CONFIG, collections: { cmsPages_drafts: [{ __id: 'private-draft', path: '/other', title: 'PRIVATE-DRAFT' }] } });
  assert.doesNotMatch(JSON.stringify(await readDeployment({ db })), /PRIVATE-DRAFT|private-draft/);
});

test('small events are read and written for the sitemap only with the feature on', async () => {
  const { emitAll } = require('./lib/emit.cjs');
  const collections = { cmsEvents: [
    { __id: 'webinar', title: 'Webinar', description: 'Long', visible: true, cancelled: false, linkUrl: null, translations: { es: { title: 'Seminario', description: 'Largo' } } },
    { __id: 'plain', title: 'Plain', visible: true, cancelled: false, linkUrl: null, translations: { es: { title: ' ', subtitle: 'Solo' } } },
  ] };
  const read = (features, failing) => readDeployment({ db: readFake({ config: { ...CONFIG, features }, collections, failing }) });
  const off = await read({}, ['cmsEvents']);
  assert.equal('eventsData.js' in emitAll(off), false);
  const source = emitAll(await read({ events: true }))['eventsData.js'];
  const { eventsData } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  // The sitemap needs only a Spanish title, to list the Spanish address.
  assert.deepEqual(eventsData, [
    { id: 'plain', visible: true, cancelled: false, linkUrl: null },
    { id: 'webinar', visible: true, cancelled: false, linkUrl: null, translations: { es: { title: 'Seminario' } } },
  ]);
});
