'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { PRIVATE_ADDRESS_FUNCTIONS } = require('shared/privateAddresses');
const { RESET_VALUE } = require('firebase-functions/v2/options');
const { internals: { loadedBarrel } } = require('./functionExports.cjs');
const { API_PATH, ROUTES_FILE, buildFunctionLayout, groupFunctionExports, loadGroupedExports } = require('./functionLayout.cjs');

process.env.GCLOUD_PROJECT = 'grouped-layout-test';
process.env.EVENT_EMAIL_PROVIDER = 'postmark';
process.env.EVENT_TICKETING_PROVIDER = 'stripe';
delete process.env.EVENT_HTTP_LAYOUT;
delete process.env.FUNCTION_TARGET;

const { modules, load } = loadedBarrel();
const direct = require('../../index.js');
const routes = buildFunctionLayout(direct);
const grouped = groupFunctionExports(direct, routes);

function manifest(exports) {
  return JSON.stringify(Object.fromEntries(Object.entries(exports)
    .map(([name, fn]) => [name, { ...fn.__endpoint, entryPoint: name }])));
}

function settings(fn) {
  const { concurrency, secretEnvironmentVariables = [], ...endpoint } = fn.__endpoint;
  const bindings = [...secretEnvironmentVariables].sort((a, b) => a.key.localeCompare(b.key));
  return { endpoint, bindings, concurrency };
}

test('a deployment without a layout has the same manifest bytes as the original barrel', () => {
  const original = Object.assign({}, ...modules.map((name) => load(name).handlers));
  assert.equal(manifest(direct), manifest(original));
});

test('only compatible HTTP exports share a service', () => {
  assert.equal(Object.keys(routes).length, 189);
  assert.equal(Object.keys(grouped).length, 66);
  assert.equal(routes.mediaUpload, routes.speakerPhotoUpload);
  assert.equal(routes.mediaUpload, routes.exportEventData);
  assert.notEqual(routes.mediaUpload, routes.submitFeedback);
  assert.notEqual(routes.sendAnnouncementEmail, routes.resendFailedEmail);

  for (const name of [
    'sendOtpCode', 'verifyOtpCode', 'ticketingCheckout', 'ticketingOrderStatus', 'ticketingVerifyOrder',
    'emailDeliveryWebhook', 'receiveSiteMail', 'orderEmailCheck', 'siteErrorCheck',
    ...PRIVATE_ADDRESS_FUNCTIONS,
  ]) assert.equal(routes[name], name);

  for (const [name, original] of Object.entries(direct)) {
    const destination = routes[name];
    if (!destination || destination === name) {
      assert.equal(grouped[name], original, name);
      continue;
    }
    assert.equal(grouped[name], undefined, name);
    const { concurrency, ...originalSettings } = settings(original);
    const { concurrency: groupedConcurrency, ...groupedSettings } = settings(grouped[destination]);
    assert.deepEqual(groupedSettings, originalSettings, name);
    assert.equal(groupedConcurrency, concurrency === RESET_VALUE ? 16 : concurrency, name);
  }
});

test('grouped discovery refuses a generated map that differs from the source manifest', () => {
  const mapped = (routeMap) => (name) => name === `./${ROUTES_FILE}` ? routeMap : load(name);
  assert.equal(manifest(loadGroupedExports(modules, mapped(routes))), manifest(grouped));
  const stale = { ...routes, updatesMeta: 'updatesMeta' };
  assert.throws(() => loadGroupedExports(modules, mapped(stale)), /do not match the function manifest/);
  const absent = (name) => {
    if (name === `./${ROUTES_FILE}`) throw new Error('Missing generated routes.');
    return load(name);
  };
  assert.throws(() => loadGroupedExports(modules, absent), /Missing generated routes/);
});

test('a grouped instance loads each original handler on demand and accepts only its own routes', async () => {
  const target = routes.updatesMeta;
  const reads = [];
  const received = [];
  const groupedExports = loadGroupedExports(modules, (name) => {
    reads.push(name);
    if (name === `./${ROUTES_FILE}`) return routes;
    assert.equal(name, './src/public/og.cjs');
    return { handlers: { updatesMeta: (req, res) => { received.push(req); res.json({}); } } };
  }, { target });
  assert.deepEqual(reads, [`./${ROUTES_FILE}`]);

  async function request(path) {
    const req = { path, headers: {}, rawBody: Buffer.from('example'), query: { topic: 'news' } };
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json() {},
    });
    await groupedExports[target](req, res);
    return { req, status: res.statusCode };
  }
  const hosted = await request('/updates/news');
  const directApi = await request(`${API_PATH}updatesMeta`);
  assert.equal(hosted.status, 200);
  assert.equal(directApi.status, 200);
  assert.equal(received[0], hosted.req);
  assert.equal(received[1], directApi.req);
  assert.equal(reads.length, 2);
  for (const path of ['/', '/updates-news', '/_api/updatesMeta/', '/_api/%75pdatesMeta', '/_api/ticketingWebhook']) {
    assert.equal((await request(path)).status, 404, path);
  }
  assert.equal(received.length, 2);
});
