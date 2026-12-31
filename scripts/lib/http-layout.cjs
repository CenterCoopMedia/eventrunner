'use strict';

const { readFileSync } = require('node:fs');
const path = require('node:path');
const { apiPath, callbackEndpoints, directBrowserEndpoints, directLayout, layout, routesFile } = require('../../functions/src/core/httpLayout.json');
const functionModules = require('../../functions/src/core/functionModules.json');
const { PRIVATE_ADDRESS_FUNCTIONS } = require('../../packages/shared/src/privateAddresses.cjs');

const functionId = /^[a-z][a-z0-9_-]{0,62}$/i;
const directOnly = new Set([
  ...PRIVATE_ADDRESS_FUNCTIONS,
  ...callbackEndpoints,
  ...directBrowserEndpoints,
  'appIcon', 'routeMeta',
]);

function readHttpRoutes(setting, serialized) {
  if (!setting) return null;
  if (setting !== layout && setting !== directLayout) throw new Error('Unknown site HTTP layout.');
  let routes;
  try {
    routes = JSON.parse(serialized);
  } catch {
    throw new Error('The HTTP layout needs its generated route map.');
  }
  if (!routes || Array.isArray(routes) || typeof routes !== 'object' || !Object.keys(routes).length
      || Object.entries(routes).some(([name, id]) => !functionId.test(name) || typeof id !== 'string' || !functionId.test(id))) {
    throw new Error('The grouped HTTP route map has invalid function names.');
  }
  if (setting === directLayout && Object.entries(routes).some(([name, id]) => name !== id)) {
    throw new Error('The direct HTTP layout needs direct service IDs.');
  }
  return routes;
}

function deploymentFunctionIds(routes) {
  return [...new Set(Object.keys(functionModules).map((name) => routes?.[name] ?? name))].sort();
}

function httpRoutesFromFile(setting, file = path.join(__dirname, '..', '..', 'functions', routesFile)) {
  return readHttpRoutes(setting, setting && readFileSync(file, 'utf8'));
}

function functionAddress({ projectId, region = 'us-central1', name, routes }) {
  if (routes && !Object.hasOwn(routes, name)) throw new Error(`No route for ${name}.`);
  const id = routes?.[name] ?? name;
  const base = `https://${region}-${projectId}.cloudfunctions.net/${id}`;
  return name === id ? base : `${base}${apiPath}/${name}`;
}

function callbackAddress({ projectId, region, name, httpLayout }) {
  if (httpLayout && ((httpLayout !== layout && httpLayout !== directLayout) || !callbackEndpoints.includes(name))) {
    throw new Error(`No registered callback address for ${name} in this HTTP layout.`);
  }
  return functionAddress({ projectId, region, name });
}

function browserAddress({ publicUrl, hostingSite, routes, name, region, projectId }) {
  if (routes && publicUrl && !directOnly.has(name)) {
    const url = new URL(publicUrl);
    const origin = url.pathname === '/' ? url.origin : `https://${hostingSite}.web.app`;
    return `${origin}${apiPath}/${name}`;
  }
  return functionAddress({ projectId, region, name, routes });
}

function webRoutingEnv(routes, hostingSite, setting = layout) {
  if (!routes || setting === directLayout) return {};
  if (!/^[a-z0-9-]+$/.test(hostingSite || '')) throw new Error('A Hosting site is required for the grouped HTTP layout.');
  const direct = Object.fromEntries(directBrowserEndpoints.map((name) => {
    if (!Object.hasOwn(routes, name)) throw new Error(`No route for ${name}.`);
    return [name, routes[name]];
  }));
  return {
    VITE_DIRECT_HTTP_ROUTES: JSON.stringify(direct),
    VITE_HTTP_HOSTING_ORIGIN: `https://${hostingSite}.web.app`,
  };
}

function patchHostingRoutes(config, region, routes) {
  const rewrites = config?.hosting?.rewrites;
  if (!Array.isArray(rewrites)) return config;
  const apiRewrites = Object.entries(routes ?? {})
    .filter(([name]) => !directOnly.has(name))
    .map(([name, id]) => ({ source: `${apiPath}/${name}`, function: { functionId: id, region } }));
  return {
    ...config,
    hosting: {
      ...config.hosting,
      rewrites: [...apiRewrites, ...rewrites.map((rewrite) => {
        if (!rewrite?.function || typeof rewrite.function !== 'object') return rewrite;
        const name = rewrite.function.functionId;
        if (routes && !Object.hasOwn(routes, name)) throw new Error(`No route for Hosting function ${name}.`);
        return { ...rewrite, function: { ...rewrite.function, functionId: routes?.[name] ?? name, region } };
      })],
    },
  };
}

module.exports = { browserAddress, callbackAddress, deploymentFunctionIds, functionAddress, httpRoutesFromFile, patchHostingRoutes, readHttpRoutes, webRoutingEnv };
