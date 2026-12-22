'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createRouteMetaHandler, createUpdatesMetaHandler } = require('./og.cjs');
const { readOldCopy } = require('./oldCopy.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const BUILT = '2026-12-20T12:00:00.000Z';
const BEFORE = new Date('2026-12-20T11:59:00Z');
const AFTER = new Date('2026-12-20T12:00:01Z');
const shell = (stamp = `<meta name="eventrunner-copy" content="${BUILT}">`) =>
  `<!doctype html><html lang="en"><head><title>Event site</title>${stamp}</head><body></body></html>`;

/** `settingsAt` gives every settings document that server write time. */
function site({ settingsAt = BEFORE, publish = { finishedAt: BEFORE }, speakerAt = BEFORE, failing = false } = {}) {
  const db = makeFakeDb({
    'config/event': { name: 'Example Summit' },
    'cmsPublishQueue/older': { status: 'done', requestedAt: new Date('2026-12-01T00:00:00Z'), finishedAt: BEFORE },
    'cmsPublishQueue/newest': { status: 'done', requestedAt: BEFORE, ...publish },
    'speakers_public/rae': { displayName: 'Rae Okonkwo', updatedAt: speakerAt },
  });
  const getAll = db.getAll.bind(db);
  db.getAll = async (...refs) => {
    if (failing) throw new Error('unavailable');
    return (await getAll(...refs)).map((snap) => ({
      exists: snap.exists, data: () => snap.data(), updateTime: snap.exists ? { toMillis: () => settingsAt.getTime() } : undefined,
    }));
  };
  return db;
}
const log = { error() {} };
const read = (options, template = shell()) => readOldCopy({ db: site(options), template, log });

test('a copy newer than every public change has no mark', async () => {
  assert.equal(await read(), null);
});

test('a later publish, publish in progress or speaker change marks the content', async () => {
  assert.equal(await read({ publish: { finishedAt: AFTER } }), 'content');
  assert.equal(await read({ publish: { finishedAt: undefined, status: 'running', updatedAt: AFTER } }), 'content');
  assert.equal(await read({ speakerAt: AFTER }), 'content');
});

test('a later settings change marks the settings, whatever else changed', async () => {
  assert.equal(await read({ settingsAt: AFTER, publish: { finishedAt: AFTER } }), 'settings');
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
