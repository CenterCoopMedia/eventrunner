'use strict';

const { createHash } = require('node:crypto');
const { RESET_VALUE } = require('firebase-functions/v2/options');
const { PRIVATE_ADDRESS_FUNCTIONS } = require('shared/privateAddresses');
const { loadFunctionExports } = require('./functionExports.cjs');
const functionModules = require('./functionModules.json');
const { onRequestGroup } = require('./onRequest.cjs');
const { apiPath, callbackEndpoints, routesFile: ROUTES_FILE } = require('./httpLayout.json');

const GROUP_PREFIX = 'siteHttp';
const GROUP_TARGET = new RegExp(`^${GROUP_PREFIX}[a-f0-9]{16}$`);
const GROUP_CONCURRENCY = 16;
const API_PATH = `${apiPath}/`;

const DEDICATED = new Set([
  // Keep sign-in and ticket purchase and recovery capacity independent.
  'sendOtpCode', 'verifyOtpCode', 'ticketingCheckout', 'ticketingOrderStatus', 'ticketingVerifyOrder',
  // Keep the service identities used by address-log exclusions.
  ...PRIVATE_ADDRESS_FUNCTIONS,
  // Keep the provider and Console callbacks at their registered addresses.
  ...callbackEndpoints,
  // Serve the original request path and retain separate renderer capacity.
  'appIcon', 'routeMeta',
]);

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])]));
  }
  return value;
}

function profile(endpoint) {
  const { secretEnvironmentVariables = [], ...settings } = endpoint;
  const bindings = [...secretEnvironmentVariables].sort((a, b) => a.key.localeCompare(b.key));
  return JSON.stringify(ordered({ ...settings, secretEnvironmentVariables: bindings }));
}

function buildFunctionLayout(exports, { grouped = true } = {}) {
  const routes = {};
  const pools = new Map();
  for (const name of Object.keys(exports).sort()) {
    const endpoint = exports[name].__endpoint;
    if (endpoint?.platform !== 'gcfv2' || !endpoint.httpsTrigger) continue;
    routes[name] = name;
    if (!grouped || DEDICATED.has(name)) continue;
    const key = profile(endpoint);
    if (!pools.has(key)) pools.set(key, []);
    pools.get(key).push(name);
  }

  for (const members of pools.values()) {
    if (members.length === 1) continue;
    // Keep the address when the pool's settings change. A split or merge
    // gets a new address so the old service can finish serving open tabs.
    const id = GROUP_PREFIX + createHash('sha256').update(members.join(',')).digest('hex').slice(0, 16);
    if (Object.hasOwn(exports, id)) throw new Error(`Grouped function ID collides with export ${id}`);
    for (const member of members) routes[member] = id;
  }
  return routes;
}

function hostedEndpoint(path) {
  if (path === '/low-bandwidth') return 'lightView';
  if (path === '/updates' || path.startsWith('/updates/')) return 'updatesMeta';
  return '';
}

function routerFor(members, loadHandler) {
  const handlers = new Map(members.map((name) => [name, {
    name,
    load: () => loadHandler(name),
  }]));
  return onRequestGroup((path) => {
    const name = path.startsWith(API_PATH) ? path.slice(API_PATH.length) : hostedEndpoint(path);
    return handlers.get(name);
  });
}

function groupFunctionExports(exports, routes) {
  const groups = new Map();
  const result = { ...exports };
  for (const [name, id] of Object.entries(routes)) {
    if (name === id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(name);
    delete result[name];
  }
  for (const [id, members] of groups) {
    const original = exports[members[0]];
    const service = routerFor(members, (name) => exports[name]);
    // Firebase discovery reads the SDK manifest from the export itself.
    // The same manifest supplied the runtime settings for every member.
    const endpoint = original.__endpoint;
    const concurrency = endpoint.concurrency === RESET_VALUE ? GROUP_CONCURRENCY : endpoint.concurrency;
    service.__endpoint = { ...endpoint, concurrency };
    result[id] = service;
  }
  return result;
}

function loadGroupedExports(modules, load, { target = process.env.FUNCTION_TARGET } = {}) {
  if (GROUP_TARGET.test(target)) {
    const routes = load(`./${ROUTES_FILE}`);
    const members = Object.keys(routes).filter((name) => routes[name] === target);
    if (!members.length) throw new Error(`No routes for grouped function ${target}`);
    const handlers = new Map();
    return { [target]: routerFor(members, (name) => {
      if (!handlers.has(name)) {
        const modulePath = functionModules[name];
        handlers.set(name, load(modulePath).handlers[name]);
      }
      return handlers.get(name);
    }) };
  }
  const exports = loadFunctionExports(modules, load, { target });
  if (target) return exports;
  const expected = buildFunctionLayout(exports);
  const routes = load(`./${ROUTES_FILE}`);
  if (JSON.stringify(routes) !== JSON.stringify(expected)) {
    throw new Error('The generated HTTP routes do not match the function manifest.');
  }
  return groupFunctionExports(exports, routes);
}

module.exports = { API_PATH, ROUTES_FILE, buildFunctionLayout, groupFunctionExports, loadGroupedExports };
