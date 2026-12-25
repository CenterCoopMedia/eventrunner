'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createRouteMetaHandler, createUpdatesMetaHandler } = require('./og.cjs');
const { readOldCopy, readContentVersions, contentVersionsTag, readNewerPitchCall, readTicketButton, readHasLiveUpdates } = require('./oldCopy.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const BUILT = '2026-12-20T12:00:00.000Z';
const BEFORE = new Date('2026-12-20T11:59:00Z');
const AFTER = new Date('2026-12-20T12:00:01Z');
const shell = (stamp = `<meta name="eventrunner-copy" content="${BUILT}">`) =>
  `<!doctype html><html lang="en"><head><title>Event site</title>${stamp}</head><body></body></html>`;

/** `settingsAt` gives every settings document that server write time. */
function site({ settingsAt = BEFORE, publishAt = BEFORE, resumedAt = BEFORE, speakerAt = BEFORE, pitchCall, pitchAt = BEFORE, failing = false } = {}) {
  const db = makeFakeDb({
    'config/event': { name: 'Example Summit' },
    'cmsPublishQueue/older': { status: 'done', requestedAt: new Date('2026-12-01T00:00:00Z'), updatedAt: resumedAt },
    'cmsPublishQueue/newest': { status: 'done', requestedAt: BEFORE, updatedAt: publishAt },
    ...(pitchCall ? { 'config/pitch_call': pitchCall } : {}),
    'speakers_public/rae': { displayName: 'Rae Okonkwo', updatedAt: speakerAt },
  });
  const getAll = db.getAll.bind(db);
  db.getAll = async (...refs) => {
    if (failing) throw new Error('unavailable');
    return (await getAll(...refs)).map((snap, i) => ({
      exists: snap.exists, data: () => snap.data(), updateTime: snap.exists
        ? { toMillis: () => (refs[i].id === 'pitch_call' ? pitchAt : settingsAt).getTime() } : undefined,
    }));
  };
  return db;
}
const log = { error() {} };
const read = (options, template = shell()) => readOldCopy({ db: site(options), template, log });

test('a copy newer than every public change has no mark', async () => {
  assert.equal(await read(), null);
});

test('a later publish, resumed older publish or speaker change marks the content', async () => {
  assert.equal(await read({ publishAt: AFTER }), 'content');
  assert.equal(await read({ resumedAt: AFTER }), 'content');
  assert.equal(await read({ speakerAt: AFTER }), 'content');
});

test('a later settings change marks the settings, whatever else changed', async () => {
  assert.equal(await read({ settingsAt: AFTER, publishAt: AFTER }), 'settings');
});

test('no stamp, or a failed read, leaves the page without a mark', async () => {
  assert.equal(await read({ settingsAt: AFTER }, shell('')), null);
  assert.equal(await read({ settingsAt: AFTER, failing: true }), null);
});

test('both page functions serve the mark in the head, once, and only for an old copy', async () => {
  const config = {
    event: { name: 'Example Summit', timezone: 'America/New_York', days: [] },
    features: { updates: true }, theme: {}, tierA: { publicUrl: 'https://example.org' },
  };
  for (const [create, path] of [[createRouteMetaHandler, '/'], [createUpdatesMetaHandler, '/updates/news']]) {
    for (const [options, expected] of [[{}, 0], [{ speakerAt: AFTER }, 1]]) {
      let html;
      const res = { status() { return this; }, set() { return this; }, send(body) { html = body; }, json(body) { throw new Error(JSON.stringify(body)); } };
      await create({ db: site(options), getConfig: async () => config, fetchTemplateFn: async () => shell(), log })(
        { method: 'GET', path, query: {}, headers: {}, get: () => undefined }, res);
      const head = html.slice(0, html.indexOf('</head>'));
      assert.equal(head.split('<meta name="eventrunner-old-copy" content="content">').length - 1, expected, path);
    }
  }
});

test('only an old copy is served the content versions, and only once they are tracked', async () => {
  const stored = { tracked: true, cmsPages: 'p"1', updatedBy: 'PRIVATE' };
  const versions = (data, oldCopy) => readContentVersions({ db: makeFakeDb({ 'config/content_versions': data }), oldCopy, log });
  assert.deepEqual(await versions(stored, 'content'), { cmsPages: 'p"1' });
  assert.equal(await versions(stored, null), null);
  assert.equal(await versions({ cmsPages: 'p1' }, 'content'), null);
  assert.equal(await readContentVersions({ db: makeFakeDb(), oldCopy: 'content', log }), null);
  assert.equal(await readContentVersions({ db: { collection() { throw new Error('unavailable'); } }, oldCopy: 'content', log }), null);
  assert.equal(contentVersionsTag({ cmsPages: 'p"1' }, (text) => text.replaceAll('"', '&quot;')),
    '<meta name="eventrunner-content-versions" content="{&quot;cmsPages&quot;:&quot;p\\&quot;1&quot;}">');
});

// #2320: the call for sessions is in the copy, and a save of it rebuilds nothing.
const CALL = { enabled: true, closesAt: null, externalFormUrl: 'https://example.org/f?a=1&b="2"', formOptions: { tracks: [] }, prompt: 'PRIVATE' };
const readCall = (options, template = shell()) => readNewerPitchCall({ db: site({ pitchCall: CALL, ...options }), template, log });

test('only a call for sessions changed after the build is served, with its public fields', async () => {
  assert.equal(await readCall({ pitchAt: BEFORE }), null);
  assert.deepEqual(await readCall({ pitchAt: AFTER }), {
    enabled: true, closesAt: null, externalFormUrl: 'https://example.org/f?a=1&b=%222%22',
  });
  assert.deepEqual(await readCall({ pitchAt: AFTER, pitchCall: { enabled: false } }), {
    enabled: false, closesAt: null, externalFormUrl: null,
  });
});

test('no call, no stamp, or a failed read serves no call', async () => {
  assert.equal(await readCall({ pitchAt: AFTER, pitchCall: null }), null);
  assert.equal(await readCall({ pitchAt: AFTER }, shell('')), null);
  assert.equal(await readCall({ pitchAt: AFTER, failing: true }), null);
});

test('a changed call holds no page back, and both page functions serve it once', async () => {
  assert.equal(await read({ pitchCall: CALL, pitchAt: AFTER }), null);
  const config = {
    event: { name: 'Example Summit', timezone: 'America/New_York', days: [] },
    features: { updates: true }, theme: {}, tierA: { publicUrl: 'https://example.org' },
  };
  for (const [create, path] of [[createRouteMetaHandler, '/'], [createUpdatesMetaHandler, '/updates/news']]) {
    for (const [pitchAt, expected] of [[BEFORE, 0], [AFTER, 1]]) {
      let html;
      const res = { status() { return this; }, set() { return this; }, send(body) { html = body; }, json(body) { throw new Error(JSON.stringify(body)); } };
      await create({ db: site({ pitchCall: CALL, pitchAt }), getConfig: async () => config, fetchTemplateFn: async () => shell(), log })(
        { method: 'GET', path, query: {}, headers: {}, get: () => undefined }, res);
      const tags = [...html.slice(0, html.indexOf('</head>')).matchAll(/<meta name="eventrunner-pitch-call" content="([^"]*)">/g)];
      assert.equal(tags.length, expected, path);
      if (expected) {
        assert.deepEqual(JSON.parse(tags[0][1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')), await readCall({ pitchAt: AFTER }));
      }
      assert.equal(html.includes('eventrunner-old-copy'), false, path);
      assert.equal(html.includes('PRIVATE'), false, path);
    }
  }
});

// #2076: a ticket catalog save rebuilds nothing, and a sales window opens with no save.
const CATALOG = {
  published: true, commercialTermsConfirmed: true, showHomePrice: true, currency: 'usd', capacity: 50,
  refundPolicy: 'No refunds.', taxTreatment: 'inclusive', supportEmail: 'help@example.org',
  salesStartAt: '2026-12-20T13:00:00.000Z',
  ticketTypes: [{ id: 'general', name: 'General "early"', unitAmount: 2000, capacity: 50, active: true, visibility: 'public' }],
};
const stripeConfig = {
  event: { name: 'Example Summit', timezone: 'America/New_York', days: [] },
  features: { updates: true }, theme: {}, tierA: { publicUrl: 'https://example.org', ticketingProvider: 'stripe' },
};
const readButton = (catalog, { config = stripeConfig, at = '2026-12-20T14:00:00Z' } = {}) => readTicketButton({
  db: makeFakeDb(catalog ? { 'ticket_catalog/current': catalog } : {}), config, now: () => Date.parse(at), log,
});

test('the ticket button is the present one: published or not, and the price once sales open', async () => {
  const price = { name: 'General "early"', unitAmount: 2000, regularAmount: null, currency: 'usd' };
  assert.deepEqual(await readButton(CATALOG), { catalogPublished: true, homePrice: price });
  assert.deepEqual(await readButton(CATALOG, { at: '2026-12-20T12:30:00Z' }), { catalogPublished: true, homePrice: null });
  assert.deepEqual(await readButton({ ...CATALOG, published: false }), { catalogPublished: false, homePrice: null });
  assert.deepEqual(await readButton(null), { catalogPublished: false, homePrice: null });
  assert.equal(await readButton(CATALOG, { config: { ...stripeConfig, tierA: { ticketingProvider: 'eventbrite' } } }), null);
  assert.equal(await readTicketButton({ db: { collection() { throw new Error('unavailable'); } }, config: stripeConfig, log }), null);
});

test('both page functions serve the ticket button in the head, once', async () => {
  for (const [create, path] of [[createRouteMetaHandler, '/'], [createUpdatesMetaHandler, '/updates/news']]) {
    let html;
    const res = { status() { return this; }, set() { return this; }, send(body) { html = body; }, json(body) { throw new Error(JSON.stringify(body)); } };
    const db = site();
    await db.collection('ticket_catalog').doc('current').set(CATALOG);
    await create({ db, getConfig: async () => stripeConfig, fetchTemplateFn: async () => shell(), now: () => Date.parse('2026-12-20T14:00:00Z'), log })(
      { method: 'GET', path, query: {}, headers: {}, get: () => undefined }, res);
    const tags = [...html.slice(0, html.indexOf('</head>')).matchAll(/<meta name="eventrunner-tickets" content="([^"]*)">/g)];
    assert.equal(tags.length, 1, path);
    assert.deepEqual(JSON.parse(tags[0][1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')), await readButton(CATALOG));
  }
});

// #2643: the home page keeps a place for the live updates only when there are some.
test('the live updates mark needs the switch on and an update for everyone', async () => {
  const has = (audiences, features = { liveUpdates: true }) => readHasLiveUpdates({
    db: makeFakeDb(Object.fromEntries(audiences.map((audience, i) => [`live_updates/${i}`, { audience, message: 'PRIVATE' }]))), config: { features }, log,
  });
  assert.equal(await has(['speakers', 'everyone']), true);
  assert.equal(await has([]), false);
  assert.equal(await has(['speakers', 'attendees']), false);
  assert.equal(await has(['everyone'], { liveUpdates: false }), false);
  assert.equal(await has(['everyone'], { liveUpdates: true, events: true }), false);
  assert.equal(await readHasLiveUpdates({ db: { collection() { throw new Error('unavailable'); } }, config: { features: { liveUpdates: true } }, log }), false);
});

test('both page functions serve the live updates mark in the head, once, and no text of an update', async () => {
  const config = { ...stripeConfig, features: { updates: true, liveUpdates: true } };
  for (const [create, path] of [[createRouteMetaHandler, '/'], [createUpdatesMetaHandler, '/updates/news']]) for (const expected of [0, 1]) {
    let html;
    const res = { status() { return this; }, set() { return this; }, send(body) { html = body; }, json(body) { throw new Error(JSON.stringify(body)); } };
    const db = site();
    if (expected) await db.collection('live_updates').doc('one').set({ audience: 'everyone', message: 'PRIVATE' });
    await create({ db, getConfig: async () => config, fetchTemplateFn: async () => shell(), log })(
      { method: 'GET', path, query: {}, headers: {}, get: () => undefined }, res);
    assert.equal(html.slice(0, html.indexOf('</head>')).split('<meta name="eventrunner-live-updates" content="yes">').length - 1, expected, path);
    assert.equal(html.includes('PRIVATE'), false, path);
  }
});
