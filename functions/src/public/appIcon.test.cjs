'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createAppIconHandler } = require('./appIcon.cjs');
const { encodePng, decodePng } = require('shared/png');
const { liveAppIconPath, APP_ICON_SIZES } = require('shared/appIcons');
const { hosting } = require('../../../firebase.json');

const MARK = 'branding/a1b2c3/summit-icon.png';
const BUCKET = 'fixture-bucket.appspot.com';
const UPLOAD = encodePng({ width: 600, height: 600, rgba: Buffer.alloc(600 * 600 * 4, 200) });

function fakeRes() {
  const res = {
    statusCode: null,
    headers: {},
    sent: null,
    location: null,
    set(name, value) { res.headers[name] = value; return res; },
    status(code) { res.statusCode = code; return res; },
    send(payload) { res.sent = payload; return res; },
    json(payload) { res.sent = payload; return res; },
    redirect(code, location) { res.statusCode = code; res.location = location; return res; },
  };
  return res;
}

function handlerFor(mark) {
  const calls = [];
  const warnings = [];
  const handler = createAppIconHandler({
    getConfig: async () => ({ theme: { logos: { mark } }, tierA: { storageBucket: BUCKET } }),
    fetchImpl: async (url) => {
      calls.push(url);
      return new Response(UPLOAD, { status: 200 });
    },
    log: { error() {}, warn: (line) => warnings.push(line) },
  });
  return { handler, calls, warnings };
}

async function get(handler, path) {
  const res = fakeRes();
  await handler({ method: 'GET', path }, res);
  return res;
}

test('the manifest icon paths reach appIcon through Hosting, ahead of the page catch-all', () => {
  const rule = hosting.rewrites.findIndex((r) => r.function?.functionId === 'appIcon');
  const catchAll = hosting.rewrites.findIndex((r) => r.source === '**');
  assert.ok(rule >= 0 && rule < catchAll);
  // Hosting's `*` matches within one path segment.
  const [before, after, ...rest] = hosting.rewrites[rule].source.split('*');
  assert.equal(rest.length, 0);
  for (const size of APP_ICON_SIZES) {
    const live = `/${liveAppIconPath(size)}`;
    assert.ok(live.startsWith(before) && live.endsWith(after), live);
    assert.ok(!live.slice(before.length, live.length - after.length).includes('/'), live);
  }
});

test('an uploaded square PNG mark is served at both sizes, fetched once per container', async () => {
  const { handler, calls } = handlerFor(MARK);
  for (const size of APP_ICON_SIZES) {
    const res = await get(handler, `/${liveAppIconPath(size)}`);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['Content-Type'], 'image/png');
    const icon = decodePng(res.sent);
    assert.equal(icon.width, size);
    assert.equal(icon.height, size);
  }
  assert.deepEqual(calls, [`https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/branding%2Fa1b2c3%2Fsummit-icon.png?alt=media`]);
});

test('a slot with no usable upload redirects to the build file, relative so a mount keeps its prefix', async () => {
  for (const [mark, warned] of [['', false], ['branding/mark.svg', false], ['branding/a1b2c3/icon.svg', true]]) {
    const { handler, calls, warnings } = handlerFor(mark);
    const res = await get(handler, '/app-icon-512.png');
    assert.equal(res.statusCode, 302, mark);
    assert.equal(res.location, 'branding/app-icon-512.png');
    assert.equal(calls.length, 0);
    // An empty slot is the normal case; an upload that cannot be used says why.
    assert.equal(warnings.length, warned ? 1 : 0, mark);
  }
});

test('requests that arrive while the icons are being made share one download', async () => {
  const { handler, calls } = handlerFor(MARK);
  const responses = await Promise.all(Array.from({ length: 10 }, () => get(handler, '/app-icon-192.png')));
  assert.ok(responses.every((res) => res.statusCode === 200));
  assert.equal(calls.length, 1);
});

test('a failed download redirects and is tried again on the next request', async () => {
  let attempts = 0;
  const handler = createAppIconHandler({
    getConfig: async () => ({ theme: { logos: { mark: MARK } }, tierA: { storageBucket: BUCKET } }),
    fetchImpl: async () => {
      attempts += 1;
      return attempts === 1 ? new Response('gone', { status: 404 }) : new Response(UPLOAD, { status: 200 });
    },
    log: { error() {}, warn() {} },
  });
  assert.equal((await get(handler, '/app-icon-192.png')).statusCode, 302);
  assert.equal((await get(handler, '/app-icon-192.png')).statusCode, 200);
});

test('held icons are fetched again after ten minutes, so a deleted upload stops showing', async () => {
  let clock = 0;
  const calls = [];
  const handler = createAppIconHandler({
    getConfig: async () => ({ theme: { logos: { mark: MARK } }, tierA: { storageBucket: BUCKET } }),
    fetchImpl: async (url) => {
      calls.push(url);
      return calls.length === 1 ? new Response(UPLOAD, { status: 200 }) : new Response('gone', { status: 404 });
    },
    log: { error() {}, warn() {} },
    now: () => clock,
  });
  assert.equal((await get(handler, '/app-icon-192.png')).statusCode, 200);
  clock = 10 * 60 * 1000;
  assert.equal((await get(handler, '/app-icon-192.png')).statusCode, 200);
  clock += 1;
  assert.equal((await get(handler, '/app-icon-192.png')).statusCode, 302);
  assert.equal(calls.length, 2);
});

test('another size or path is not found', async () => {
  const { handler } = handlerFor(MARK);
  assert.equal((await get(handler, '/app-icon-64.png')).statusCode, 404);
  assert.equal((await get(handler, '/branding/app-icon-192.png')).statusCode, 404);
});
