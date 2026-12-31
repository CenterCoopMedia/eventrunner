'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { callbackEndpoints, directBrowserEndpoints, directLayout, layout } = require('../../functions/src/core/httpLayout.json');
const { buildFunctionLayout } = require('../../functions/src/core/functionLayout.cjs');
const { PRIVATE_ADDRESS_FUNCTIONS } = require('shared/privateAddresses');
const { callbackAddress, deploymentFunctionIds, functionAddress, patchHostingRoutes, readHttpRoutes, webRoutingEnv } = require('./http-layout.cjs');
const { retireFunctions } = require('../retire-functions.cjs');
const firebase = require('../../firebase.json');

process.env.GCLOUD_PROJECT = 'http-layout-test';
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'http-layout-test', storageBucket: 'http-layout-test.appspot.com' });
process.env.EVENT_EMAIL_PROVIDER = 'postmark';
process.env.EVENT_TICKETING_PROVIDER = 'stripe';
delete process.env.EVENT_HTTP_LAYOUT;
delete process.env.FUNCTION_TARGET;
const functions = require('../../functions/index.js');
const routes = buildFunctionLayout(functions);

test('sites without a layout retain the same Hosting paths and direct addresses', () => {
  assert.equal(readHttpRoutes('', 'bad map'), null);
  assert.deepEqual(webRoutingEnv(null), {});
  assert.deepEqual(patchHostingRoutes(firebase, 'us-central1'), firebase);
  assert.equal(functionAddress({ projectId: 'event-demo', name: 'mediaUpload' }),
    'https://us-central1-event-demo.cloudfunctions.net/mediaUpload');
});

test('use stable browser paths and preserve existing Hosting rewrites on grouped sites', () => {
  const region = 'us-east1';
  const { hosting: { rewrites } } = patchHostingRoutes(firebase, region, routes);
  assert.deepEqual(rewrites.at(-1), { source: '**', function: { functionId: 'routeMeta', region } });
  assert.deepEqual(rewrites.find(({ source }) => source === '/updates/**').function,
    { functionId: routes.updatesMeta, region });
  assert.deepEqual(rewrites.find(({ source }) => source === '/_api/bookmarkSession').function,
    { functionId: routes.bookmarkSession, region });
  assert.deepEqual(rewrites.find(({ source }) => source === '/_api/sendOtpCode').function,
    { functionId: 'sendOtpCode', region });
  for (const name of PRIVATE_ADDRESS_FUNCTIONS) {
    assert.equal(routes[name], name);
    assert.ok(!rewrites.some(({ source }) => source === `/_api/${name}`), name);
  }
});

test('keep file and long browser requests on direct HTTP endpoints', () => {
  const webEnv = webRoutingEnv(routes, 'event-demo');
  const routeEnv = JSON.parse(webEnv.VITE_DIRECT_HTTP_ROUTES);
  assert.equal(webEnv.VITE_HTTP_HOSTING_ORIGIN, 'https://event-demo.web.app');
  const { hosting: { rewrites } } = patchHostingRoutes(firebase, 'us-central1', routes);
  for (const name of directBrowserEndpoints) {
    assert.equal(routeEnv[name], routes[name]);
    assert.ok(!rewrites.some(({ source }) => source === `/_api/${name}`), name);
  }
  for (const [name, handler] of Object.entries(functions)) {
    if (!handler.__endpoint.httpsTrigger || !(handler.__endpoint.timeoutSeconds > 60)) continue;
    assert.ok(!rewrites.some(({ source }) => source === `/_api/${name}`), name);
  }
  assert.equal(functionAddress({ projectId: 'event-demo', name: 'mediaUpload', routes }),
    `https://us-central1-event-demo.cloudfunctions.net/${routes.mediaUpload}/_api/mediaUpload`);
});

test('require the route map when the site selects the grouped layout', () => {
  assert.deepEqual(readHttpRoutes(layout, JSON.stringify(routes)), routes);
  assert.throws(() => readHttpRoutes(layout), /needs its generated route map/);
  assert.throws(() => readHttpRoutes(layout, '{"sendOtpCode":"//other-host"}'), /invalid function names/);
  assert.throws(() => readHttpRoutes('other-layout', '{}'), /Unknown site HTTP layout/);
});

test('switch an existing site in both directions without changing its callback and trigger identities', () => {
  const projectId = 'event-demo';
  const region = 'us-east1';
  const directRoutes = readHttpRoutes(directLayout, JSON.stringify(buildFunctionLayout(functions, { grouped: false })));
  const groupedIds = deploymentFunctionIds(routes);
  const directIds = deploymentFunctionIds(directRoutes);
  assert.deepEqual(directIds, Object.keys(functions).sort());
  assert.equal(directIds.length, 222);
  assert.equal(groupedIds.length, 66);
  for (const name of directIds.filter((id) => !Object.hasOwn(routes, id))) {
    assert.ok(groupedIds.includes(name), name);
  }
  for (const name of callbackEndpoints) {
    assert.equal(routes[name], name);
    assert.equal(callbackAddress({ projectId, region, name, httpLayout: layout }),
      callbackAddress({ projectId, region, name, httpLayout: directLayout }));
  }
  const findBookmarkRewrite = (map) => patchHostingRoutes(firebase, region, map).hosting.rewrites
    .find(({ source }) => source === '/_api/bookmarkSession').function;
  assert.deepEqual(findBookmarkRewrite(routes), { functionId: routes.bookmarkSession, region });
  assert.deepEqual(findBookmarkRewrite(directRoutes), { functionId: 'bookmarkSession', region });
  assert.deepEqual(webRoutingEnv(directRoutes, projectId, directLayout), {});
  assert.ok(Object.hasOwn(webRoutingEnv(routes, projectId, layout), 'VITE_DIRECT_HTTP_ROUTES'));
});

test('an open tab keeps its direct address when a group changes settings or splits', async () => {
  const oldId = routes.mediaUpload;
  const changed = (names) => {
    const updated = { ...functions };
    for (const name of names) {
      const original = functions[name];
      updated[name] = Object.assign(() => {}, { __endpoint: { ...original.__endpoint, timeoutSeconds: 180 } });
    }
    return buildFunctionLayout(updated);
  };
  const sameMembers = changed(['mediaUpload', 'speakerPhotoUpload', 'exportEventData']);
  assert.equal(sameMembers.mediaUpload, oldId);

  const split = changed(['mediaUpload']);
  assert.equal(split.mediaUpload, 'mediaUpload');
  assert.notEqual(split.speakerPhotoUpload, oldId);
  assert.ok(!Object.values(split).includes(oldId));
  const lines = [];
  assert.equal(await retireFunctions({
    projectId: 'event-demo',
    names: [],
    inventory: [{ id: oldId, platform: 'gcfv2', region: 'us-central1' }],
    localFunctions: [...new Set(Object.values(split))].map((id) => ({ id })),
    codebase: 'default',
    verifyCompleteInventory: async () => assert.fail('a normal release must not delete the old service'),
    log: { log: (line) => lines.push(line) },
    google: { deleteFunction: async () => assert.fail('the open tab still needs the old address') },
  }), 0);
  assert.ok(lines.some((line) => line.includes(oldId) && line.includes('still runs its old code')));
});
