#!/usr/bin/env node
'use strict';
/**
 * Runs `firebase emulators:exec` with a free port for every emulator, so
 * emulator runs on one machine never collide (issue #1982). On Dec. 14,
 * 2026 an e2e run held 9099, 8080 and 4400 on a shared host, and another
 * repository's emulator run failed with "port taken".
 *
 *   node scripts/dev/emulators.cjs exec --only firestore,storage \
 *     --project demo-run-of-show [--config console/firebase.json] \
 *     [--app-url-env NAME,NAME] "<command>"
 *
 * Every emulator in firebase.json, or in the --config file (auth, firestore, storage, functions, ui)
 * and every port firebase-tools otherwise picks itself (hub, logging, the
 * Firestore websocket, Eventarc, Cloud Tasks) gets a free port. One
 * variable per port pins it instead, for example FIRESTORE_EMULATOR_PORT=8080
 * (the full list is PIN_VARIABLES below). The chosen ports go into a
 * generated copy of that file in its own directory, so its relative paths
 * still resolve, and the copy is deleted when the run ends. The command runs
 * from the repository root.
 *
 * The command sees the hosts emulators:exec exports (FIRESTORE_EMULATOR_HOST,
 * FIREBASE_AUTH_EMULATOR_HOST, FIREBASE_STORAGE_EMULATOR_HOST,
 * FIREBASE_EMULATOR_HUB) plus FUNCTIONS_EMULATOR_HOST, E2E_APP_URL, a free
 * port for the Vite dev server unless E2E_APP_URL is already set, and
 * VITE_AUTH_EMULATOR_PORT, VITE_FIRESTORE_EMULATOR_PORT and
 * VITE_STORAGE_EMULATOR_PORT for a Vite dev server the command starts.
 * --app-url-env sets the named variables to that URL for the emulators too
 * (the Functions emulator reads EVENT_PUBLIC_URL). E2E_BUNDLE_URL is the
 * address the built app is served on, and --origins-env sets the named
 * variables to both origins, app first (EVENT_ALLOWED_ORIGINS). Each run also gets its own
 * TMPDIR: the Storage emulator keeps its files in os.tmpdir()/firebase/storage
 * and deletes them when it stops, under another run that may still use them.
 *
 * Readers of the ports: runPorts() and runAppUrl() below, used by
 * playwright.config.js, e2e/helpers.mjs, scripts/dev/invite-smoke.mjs and
 * video/capture; the VITE_*_EMULATOR_PORT variables, read by
 * apps/web/src/lib/firebaseSettings.js and console/web/src/firebase.js.
 * `firebase emulators:start` keeps the fixed ports of its firebase.json, and
 * every reader falls back to them outside a run.
 */
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const BASE_CONFIG = path.join(ROOT, 'firebase.json');
const DEFAULT_APP_PORT = 5173;

// Every port of a run: [name, key under emulators.<name>, pin variable].
// The app port is the Vite dev server and the bundle port serves the built
// app (e2e/bundle.mjs); neither has a firebase.json entry.
const PORT_SLOTS = [
  ['auth', 'port', 'AUTH_EMULATOR_PORT'],
  ['firestore', 'port', 'FIRESTORE_EMULATOR_PORT'],
  ['firestore', 'websocketPort', 'FIRESTORE_WEBSOCKET_EMULATOR_PORT'],
  ['storage', 'port', 'STORAGE_EMULATOR_PORT'],
  ['functions', 'port', 'FUNCTIONS_EMULATOR_PORT'],
  ['ui', 'port', 'UI_EMULATOR_PORT'],
  ['hub', 'port', 'HUB_EMULATOR_PORT'],
  ['logging', 'port', 'LOGGING_EMULATOR_PORT'],
  ['eventarc', 'port', 'EVENTARC_EMULATOR_PORT'],
  ['tasks', 'port', 'TASKS_EMULATOR_PORT'],
  ['app', null, 'APP_PORT'],
  ['bundle', null, 'BUNDLE_PORT'],
];
const PIN_VARIABLES = PORT_SLOTS.map(([, , variable]) => variable);

function readBaseConfig(file = BASE_CONFIG) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function pinnedPorts(env) {
  const pinned = new Map();
  for (const variable of PIN_VARIABLES) {
    const raw = String(env[variable] ?? '').trim();
    if (raw === '') continue;
    const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!(port >= 1 && port <= 65535)) throw new Error(`${variable} must be a whole number from 1 to 65535.`);
    const other = [...pinned].find(([, value]) => value === port);
    if (other) throw new Error(`${variable} and ${other[0]} both pin port ${port}.`);
    pinned.set(variable, port);
  }
  return pinned;
}

/**
 * The ports of one run: each pinned port, and a free one from `free` for
 * every other slot. Returns { config, ports }: firebase.json with those
 * ports, and a map of slot name to port (`firestoreWebsocket` for the
 * websocket).
 */
function runConfig(config, env, free) {
  const pinned = pinnedPorts(env);
  const unpinned = PORT_SLOTS.filter(([, , variable]) => !pinned.has(variable));
  const taken = new Set(pinned.values());
  const picks = free.filter((port) => !taken.has(port));
  if (picks.length < unpinned.length) throw new Error(`The run needs ${unpinned.length} free ports; ${picks.length} were found.`);
  const emulators = structuredClone(config.emulators ?? {});
  const ports = {};
  for (const [name, key, variable] of PORT_SLOTS) {
    const port = pinned.get(variable) ?? picks.shift();
    ports[key === 'websocketPort' ? 'firestoreWebsocket' : name] = port;
    if (key) emulators[name] = { ...emulators[name], host: '127.0.0.1', [key]: port };
  }
  return { config: { ...config, emulators }, ports };
}

// Free ports come from below every system's ephemeral range (Linux 32768
// and up, macOS and Windows 49152 and up). A port from listen(0) is
// ephemeral: after the probe closes it, an outgoing connection can take it as
// its local port before firebase-tools binds it. Below that range only a
// listener holds a port, and none of these ports is on Chrome's blocked list.
const FREE_FIRST = 20000;
const FREE_END = 32768;

function listenable(port) {
  const server = net.createServer();
  return new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function freePorts(count) {
  const span = FREE_END - FREE_FIRST;
  const start = crypto.randomInt(span);
  const ports = [];
  for (let step = 0; step < span && ports.length < count; step++) {
    const port = FREE_FIRST + ((start + step) % span);
    if (await listenable(port)) ports.push(port);
  }
  if (ports.length < count) throw new Error(`Found ${ports.length} of ${count} free ports from ${FREE_FIRST} to ${FREE_END - 1}.`);
  return ports;
}

function hostPort(value) {
  const match = /:(\d+)$/.exec(String(value ?? '').trim());
  return match ? Number(match[1]) : null;
}

/**
 * The emulator ports a test process reaches: the hosts the run exports, or
 * firebase.json's fixed ports outside a run (emulators:start, or a
 * Playwright project that needs no emulator).
 */
function runPorts(env = process.env, config = readBaseConfig()) {
  const fixed = (name) => config.emulators[name].port;
  return {
    auth: hostPort(env.FIREBASE_AUTH_EMULATOR_HOST) ?? fixed('auth'),
    firestore: hostPort(env.FIRESTORE_EMULATOR_HOST) ?? fixed('firestore'),
    storage: hostPort(env.FIREBASE_STORAGE_EMULATOR_HOST) ?? fixed('storage'),
    functions: hostPort(env.FUNCTIONS_EMULATOR_HOST) ?? fixed('functions'),
  };
}

function runAppUrl(env = process.env) {
  return env.E2E_APP_URL || `http://127.0.0.1:${DEFAULT_APP_PORT}`;
}

/** A new temporary directory for one run; exec deletes it when the run ends. */
function runTmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'eventrunner-emulators-'));
}

/**
 * The folder for this repository's emulator files. In its default folder,
 * which every project of an account shares, firebase-tools deletes each other
 * version after a download, so two projects with different pins would download
 * about 130 MB at every switch. A GitHub job has one project, and the
 * workflows cache the default folder.
 */
function emulatorFolderEnv(env = process.env) {
  if (env.FIREBASE_EMULATORS_PATH) return { FIREBASE_EMULATORS_PATH: env.FIREBASE_EMULATORS_PATH };
  if (env.GITHUB_ACTIONS) return {};
  return { FIREBASE_EMULATORS_PATH: path.join(os.homedir(), '.cache', 'firebase', 'emulators-eventrunner') };
}

/** The variables the run adds for the emulators and the command. */
function runEnv(ports, env, appUrlEnv, tmpdir, originsEnv = []) {
  const appUrl = env.E2E_APP_URL || `http://127.0.0.1:${ports.app}`;
  const bundleUrl = `http://127.0.0.1:${ports.bundle}`;
  const added = {
    E2E_APP_URL: appUrl,
    E2E_BUNDLE_URL: bundleUrl,
    // firebase-tools then reads the function list from a file. Without this it
    // starts a server on all addresses, which could outlive the read.
    FIREBASE_FUNCTIONS_DISCOVERY_OUTPUT_PATH: 'true',
    FUNCTIONS_EMULATOR_HOST: `127.0.0.1:${ports.functions}`,
    TMPDIR: tmpdir,
    VITE_AUTH_EMULATOR_PORT: String(ports.auth),
    VITE_FIRESTORE_EMULATOR_PORT: String(ports.firestore),
    VITE_STORAGE_EMULATOR_PORT: String(ports.storage),
  };
  for (const name of appUrlEnv) added[name] = appUrl;
  for (const name of originsEnv) added[name] = `${appUrl},${bundleUrl}`;
  return added;
}

function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const options = { appUrlEnv: [], originsEnv: [], config: BASE_CONFIG };
  while (rest.length > 1 && rest[0].startsWith('--')) {
    const flag = rest.shift();
    const value = rest.shift();
    if (flag === '--only') options.only = value;
    else if (flag === '--project') options.project = value;
    else if (flag === '--config') options.config = path.resolve(ROOT, value);
    else if (flag === '--app-url-env') options.appUrlEnv = value.split(',').filter(Boolean);
    else if (flag === '--origins-env') options.originsEnv = value.split(',').filter(Boolean);
    else throw new Error(`Unknown option ${flag}.`);
  }
  if (mode !== 'exec' || !options.only || !options.project || rest.length !== 1 || !rest[0]) {
    throw new Error('usage: emulators.cjs exec --only <emulators> --project <id> [--config <firebase.json>] [--app-url-env NAME,NAME] [--origins-env NAME,NAME] "<command>"');
  }
  return { ...options, command: rest[0] };
}

async function exec(argv) {
  const { only, project, config: baseConfig, appUrlEnv, originsEnv, command } = parseArgs(argv);
  // Known race (coordinator ruling, Dec. 14, 2026): a port is free when
  // probed, and a run starting at the same moment can take it before
  // firebase-tools binds it. That run fails with "port taken".
  const { config, ports } = runConfig(readBaseConfig(baseConfig), process.env, await freePorts(PORT_SLOTS.length));
  const configFile = path.join(path.dirname(baseConfig), `.firebase-emulators-${process.pid}-${crypto.randomUUID()}.json`);
  const tmpdir = runTmpdir();
  fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx' });
  try {
    const firebase = require.resolve('firebase-tools/lib/bin/firebase.js', { paths: [ROOT] });
    const child = spawn(process.execPath, [firebase, '--config', configFile, 'emulators:exec', '--only', only, '--project', project, command], {
      cwd: ROOT,
      env: { ...process.env, ...emulatorFolderEnv(), ...runEnv(ports, process.env, appUrlEnv, tmpdir, originsEnv) },
      stdio: 'inherit',
    });
    const forward = (signal) => () => { if (child.exitCode === null) child.kill(signal); };
    const onInt = forward('SIGINT');
    const onTerm = forward('SIGTERM');
    process.on('SIGINT', onInt);
    process.on('SIGTERM', onTerm);
    const [status, signal] = await new Promise((resolve) => child.once('exit', (...result) => resolve(result)));
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
    return signal ? 128 + (os.constants.signals[signal] ?? 1) : status;
  } finally {
    fs.rmSync(configFile, { force: true });
    fs.rmSync(tmpdir, { recursive: true, force: true });
  }
}

module.exports = { PIN_VARIABLES, PORT_SLOTS, emulatorFolderEnv, freePorts, parseArgs, runAppUrl, runConfig, runEnv, runPorts, runTmpdir };

if (require.main === module) {
  exec(process.argv.slice(2)).then(
    (status) => { process.exitCode = status; },
    (error) => { process.stderr.write(`emulators.cjs: ${error.message}\n`); process.exitCode = 1; },
  );
}
