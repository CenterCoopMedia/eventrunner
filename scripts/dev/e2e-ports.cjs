#!/usr/bin/env node
'use strict';
/**
 * The one source of the ports an e2e run uses: the Firebase emulators and
 * the Vite dev server (issue #1836).
 *
 * Slot 0, the default, is firebase.json as written plus dev server port
 * 5173; CI runs there. E2E_PORT_SLOT=N moves every port up by N × 1100, so
 * two checkouts on one machine can run the e2e suite at the same time:
 *
 *   E2E_PORT_SLOT=1 npm run test:e2e
 *
 * The step of 1100 meets two conditions (both test pinned). No two default
 * ports differ by a multiple of it, so slots never share a port; with 100,
 * auth 9099 + 100 is storage 9199. And no slot puts a port the browser
 * reaches on Chrome's blocked list; with 1000, slot 2 put Firestore on
 * 10080, and Chrome refused every request to it.
 *
 * Outside slot 0 the generated config also fixes the ports firebase-tools
 * otherwise picks itself (hub, logging, Firestore websocket, Eventarc, Cloud
 * Tasks). Its pick checks a port and binds later, so two suites starting
 * together can pick the same one. Each slot also gets its own TMPDIR: the
 * Storage emulator keeps its files in os.tmpdir()/firebase/storage and
 * deletes them when it stops, under a suite that may still be running.
 *
 * Readers: scripts/dev/run-e2e.sh and tasks/director/capture.sh (the `env`
 * command below), playwright.config.js, e2e/helpers.mjs and, through
 * VITE_E2E_PORT_OFFSET, apps/web/src/lib/firebaseSettings.js.
 *
 *   node scripts/dev/e2e-ports.cjs env
 *
 * prints shell assignments for E2E_FIREBASE_CONFIG (the file for
 * `firebase --config`), E2E_APP_URL (kept when already set) and, outside
 * slot 0, TMPDIR. Outside slot 0, E2E_FIREBASE_CONFIG names a generated copy
 * of firebase.json at the repository root, so the relative paths in it still
 * resolve.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const BASE_CONFIG = path.join(ROOT, 'firebase.json');
const SLOT_STEP = 1100;
// Chrome refuses these ports (net/base/port_util.cc, the ones above 1023).
const BROWSER_BLOCKED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);
// The ports the page itself calls: the dev server and these emulators.
const BROWSER_PORTS = ['app', 'auth', 'firestore', 'storage', 'functions'];
const APP_PORT = 5173;
// The ports in firebase.json.
const EMULATORS = ['auth', 'firestore', 'storage', 'functions'];
// firebase-tools defaults for the ports firebase.json leaves to it
// (firebase-tools/lib/emulator/constants.js DEFAULT_PORTS, test pinned).
const TOOL_DEFAULTS = { hub: 4400, logging: 4500, eventarc: 9299, tasks: 9499, firestoreWebsocket: 9150 };

function portSlot(env = process.env) {
  const raw = String(env.E2E_PORT_SLOT ?? '').trim();
  if (raw === '') return 0;
  if (!/^\d{1,2}$/.test(raw)) {
    throw new Error(`E2E_PORT_SLOT must be a whole number from 0 to 99. Received "${raw}".`);
  }
  return Number(raw);
}

function portOffset(env = process.env) {
  return portSlot(env) * SLOT_STEP;
}

function readBaseConfig() {
  return JSON.parse(fs.readFileSync(BASE_CONFIG, 'utf8'));
}

function e2ePorts(env = process.env, config = readBaseConfig()) {
  const offset = portOffset(env);
  const ports = { app: APP_PORT + offset };
  for (const name of EMULATORS) ports[name] = config.emulators[name].port + offset;
  for (const [name, port] of Object.entries(TOOL_DEFAULTS)) ports[name] = port + offset;
  const highest = Math.max(...Object.values(ports));
  if (highest > 65535) {
    throw new Error(`E2E_PORT_SLOT ${portSlot(env)} moves a port past 65535 (${highest}).`);
  }
  const blocked = BROWSER_PORTS.find((name) => BROWSER_BLOCKED_PORTS.has(ports[name]));
  if (blocked) {
    throw new Error(`E2E_PORT_SLOT ${portSlot(env)} puts ${blocked} on port ${ports[blocked]}, which Chrome blocks.`);
  }
  return ports;
}

function e2eAppUrl(env = process.env) {
  return env.E2E_APP_URL || `http://127.0.0.1:${e2ePorts(env).app}`;
}

// The generated copy for a slot sits at the repository root, so the
// relative paths in it still resolve. Tests pass a directory they own.
function slotConfigFile(slot, dir = ROOT) {
  return path.join(dir, `.firebase-e2e-slot-${slot}.json`);
}

// The firebase.json path for `firebase --config`. Slot 0 is firebase.json
// itself, so the default run reads exactly what CI reads.
function firebaseConfigPath(env = process.env, dir = ROOT) {
  const slot = portSlot(env);
  if (slot === 0) return BASE_CONFIG;
  const config = readBaseConfig();
  const ports = e2ePorts(env, config);
  const { emulators } = config;
  for (const name of EMULATORS) emulators[name] = { ...emulators[name], port: ports[name] };
  emulators.firestore.websocketPort = ports.firestoreWebsocket;
  for (const name of ['hub', 'logging', 'eventarc', 'tasks']) emulators[name] = { port: ports[name] };
  const file = slotConfigFile(slot, dir);
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return file;
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

// Slot 0 keeps the caller's temporary directory, as CI runs today.
function slotTmpdir(env = process.env) {
  const slot = portSlot(env);
  if (slot === 0) return null;
  const dir = path.join(os.tmpdir(), `eventrunner-e2e-slot-${slot}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function shellEnv(env = process.env, dir = ROOT) {
  const tmpdir = slotTmpdir(env);
  return [
    `export E2E_FIREBASE_CONFIG=${shellQuote(firebaseConfigPath(env, dir))}`,
    `export E2E_APP_URL=${shellQuote(e2eAppUrl(env))}`,
    ...(tmpdir ? [`export TMPDIR=${shellQuote(tmpdir)}`] : []),
  ].join('\n');
}

module.exports = { SLOT_STEP, TOOL_DEFAULTS, e2eAppUrl, e2ePorts, firebaseConfigPath, portOffset, portSlot, shellEnv, slotConfigFile, slotTmpdir };

if (require.main === module) {
  if (process.argv[2] !== 'env') {
    process.stderr.write('usage: node scripts/dev/e2e-ports.cjs env\n');
    process.exit(64);
  }
  process.stdout.write(`${shellEnv()}\n`);
}
