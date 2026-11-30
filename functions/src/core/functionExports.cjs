'use strict';

// Cloud Functions runs every export from this codebase as its own Cloud Run
// service, and each instance starts by loading functions/index.js. Loading
// every domain module costs each cold start about 940 modules (the Firestore
// and gRPC clients among them) before the one handler can answer (#1152).
//
// A deployed instance names its export in FUNCTION_TARGET. functionModules.json
// maps each export to the module that defines it, so the instance loads only
// that module. Deploy discovery, the emulator's discovery pass and tests have
// no FUNCTION_TARGET and load every module. A target the map does not know, or
// a map entry that no longer defines the target, also loads every module, so a
// stale map costs only speed.
//
// Regenerate the map after adding, moving or removing an export:
//   node functions/src/core/functionExports.cjs

const fs = require('node:fs');
const path = require('node:path');

const MAP_PATH = path.join(__dirname, 'functionModules.json');

function loadAll(modules, load) {
  return Object.assign({}, ...modules.map((modulePath) => load(modulePath).handlers));
}

function loadFunctionExports(modules, load, { target = process.env.FUNCTION_TARGET, map = readMap() } = {}) {
  barrel = { modules, load };
  const owner = target && Object.hasOwn(map, target) ? map[target] : null;
  if (owner && modules.includes(owner)) {
    const handler = load(owner).handlers[target];
    if (handler) return { [target]: handler };
  }
  return loadAll(modules, load);
}

function readMap() {
  try {
    return JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
  } catch {
    return {};
  }
}

// Export name -> module path, with the barrel's rule that later modules win.
function buildMap(modules, load) {
  const map = {};
  for (const modulePath of modules) {
    for (const name of Object.keys(load(modulePath).handlers)) map[name] = modulePath;
  }
  return Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
}

// The barrel's module list and its require, recorded when index.js loads.
let barrel = null;

// The storage triggers export only when a bucket is configured, as in every
// deployment (README "Image sizes"), so the map is built with a stand-in one.
function loadedBarrel() {
  process.env.FIREBASE_CONFIG ||= JSON.stringify({ projectId: 'function-map', storageBucket: 'function-map.appspot.com' });
  require('../../index.js');
  return barrel;
}

module.exports = { loadFunctionExports, internals: { buildMap, loadedBarrel, MAP_PATH } };

// index.js requires this module, so the exports above must be set first.
if (require.main === module) {
  const { modules, load } = loadedBarrel();
  fs.writeFileSync(MAP_PATH, `${JSON.stringify(buildMap(modules, load), null, 2)}\n`);
  console.log(`wrote ${path.relative(process.cwd(), MAP_PATH)}`);
}

