'use strict';

const { readFileSync, writeFileSync } = require('node:fs');
const { httpRoutesFromFile, patchHostingRoutes, webRoutingEnv } = require('./lib/http-layout.cjs');

const [mode, file] = process.argv.slice(2);
const { EVENT_FIREBASE_REGION, EVENT_HTTP_LAYOUT, EVENT_HOSTING_SITE } = process.env;
const routes = httpRoutesFromFile(EVENT_HTTP_LAYOUT);

if (mode === 'web-env') {
  const settings = webRoutingEnv(routes, EVENT_HOSTING_SITE, EVENT_HTTP_LAYOUT);
  for (const [key, value] of Object.entries(settings)) process.stdout.write(`${key}=${value}\n`);
} else if (mode === 'hosting' && file) {
  const config = JSON.parse(readFileSync(file, 'utf8'));
  const result = patchHostingRoutes(config, EVENT_FIREBASE_REGION || 'us-central1', routes);
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
} else {
  throw new Error('Use web-env or hosting <config-file>.');
}
