'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { PORT_SLOTS, emulatorFolderEnv, freePorts, parseArgs, runAppUrl, runConfig, runEnv, runPorts, runTmpdir } = require('./emulators.cjs');

const BASE = {
  functions: { source: 'functions' },
  emulators: { auth: { port: 9099 }, firestore: { port: 8080 }, storage: { port: 9199 }, functions: { port: 5001 }, ui: { enabled: true } },
};
const FREE = PORT_SLOTS.map((_, index) => 21000 + index);

test('every port of a run is a distinct free port in the generated config', () => {
  const { config, ports } = runConfig(BASE, {}, FREE);
  assert.deepEqual(Object.values(ports).sort(), FREE);
  const { emulators } = config;
  for (const name of ['auth', 'firestore', 'storage', 'functions', 'ui', 'hub', 'logging', 'eventarc', 'tasks']) {
    assert.equal(emulators[name].port, ports[name], name);
    assert.equal(emulators[name].host, '127.0.0.1', name);
  }
  assert.equal(emulators.firestore.websocketPort, ports.firestoreWebsocket);
  assert.equal(emulators.ui.enabled, true);
  assert.equal(config.functions.source, 'functions');
  assert.equal(BASE.emulators.auth.port, 9099, 'the source config is not changed');
});

test('a pinned port is kept and no other slot takes it', () => {
  const { config, ports } = runConfig(BASE, { FIRESTORE_EMULATOR_PORT: '21003', APP_PORT: ' 5173 ' }, FREE);
  assert.equal(config.emulators.firestore.port, 21003);
  assert.equal(ports.app, 5173);
  const all = Object.values(ports);
  assert.equal(new Set(all).size, all.length);
});

test('a pin outside 1 to 65535, or one port pinned twice, stops the run', () => {
  assert.throws(() => runConfig(BASE, { AUTH_EMULATOR_PORT: '70000' }, FREE), /AUTH_EMULATOR_PORT must be a whole number/);
  assert.throws(() => runConfig(BASE, { HUB_EMULATOR_PORT: 'x' }, FREE), /HUB_EMULATOR_PORT/);
  assert.throws(() => runConfig(BASE, { AUTH_EMULATOR_PORT: '9000', UI_EMULATOR_PORT: '9000' }, FREE), /both pin port 9000/);
  assert.throws(() => runConfig(BASE, {}, FREE.slice(1)), /needs 12 free ports/);
});

test('emulator files stay apart from other projects, and a GitHub job keeps the cached default folder', () => {
  const own = path.join(os.homedir(), '.cache', 'firebase', 'emulators-eventrunner');
  assert.deepEqual(emulatorFolderEnv({}), { FIREBASE_EMULATORS_PATH: own });
  assert.deepEqual(emulatorFolderEnv({ CI: 'true' }), { FIREBASE_EMULATORS_PATH: own });
  assert.deepEqual(emulatorFolderEnv({ GITHUB_ACTIONS: 'true' }), {});
  assert.deepEqual(emulatorFolderEnv({ GITHUB_ACTIONS: 'true', FIREBASE_EMULATORS_PATH: '/chosen' }), { FIREBASE_EMULATORS_PATH: '/chosen' });
});

test('npm run firebase runs the pinned CLI with that folder', () => {
  const root = path.resolve(__dirname, '../..');
  assert.equal(require('../../package.json').scripts.firebase, 'node scripts/dev/firebase.cjs');
  const env = { ...process.env };
  delete env.FIREBASE_EMULATORS_PATH;
  delete env.GITHUB_ACTIONS;
  const run = (...args) => execFileSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' }).trim();
  assert.equal(run('scripts/dev/firebase.cjs', '--version'), require('firebase-tools/package.json').version);
  const read = "process.argv = [process.argv[0], 'x', '--version']; process.on('exit', () => console.log(process.env.FIREBASE_EMULATORS_PATH)); require('./scripts/dev/firebase.cjs');";
  assert.match(run('-e', read), /emulators-eventrunner/);
});

test('tests read the hosts of the run, and firebase.json outside one', () => {
  const env = {
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:21000',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:21001',
    FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:21002',
    FUNCTIONS_EMULATOR_HOST: '127.0.0.1:21003',
  };
  assert.deepEqual(runPorts(env, BASE), { auth: 21000, firestore: 21001, storage: 21002, functions: 21003 });
  assert.deepEqual(runPorts({}, BASE), { auth: 9099, firestore: 8080, storage: 9199, functions: 5001 });
  assert.equal(runAppUrl({}), 'http://127.0.0.1:5173');
  assert.equal(runAppUrl({ E2E_APP_URL: 'http://127.0.0.1:21004' }), 'http://127.0.0.1:21004');
});

test('the run gives its app URL, Functions host, browser ports and own TMPDIR to its processes', (t) => {
  const { ports } = runConfig(BASE, {}, FREE);
  // The Storage emulator deletes os.tmpdir()/firebase/storage when it stops,
  // so two runs must never share a temporary directory.
  const first = runTmpdir();
  const second = runTmpdir();
  t.after(() => { fs.rmSync(first, { recursive: true }); fs.rmSync(second, { recursive: true }); });
  assert.notEqual(first, second);
  assert.ok(first.startsWith(os.tmpdir()));
  const added = runEnv(ports, {}, ['EVENT_PUBLIC_URL'], first, ['EVENT_ALLOWED_ORIGINS']);
  assert.equal(added.E2E_APP_URL, `http://127.0.0.1:${ports.app}`);
  assert.equal(added.EVENT_PUBLIC_URL, added.E2E_APP_URL);
  assert.equal(added.E2E_BUNDLE_URL, `http://127.0.0.1:${ports.bundle}`);
  assert.equal(added.EVENT_ALLOWED_ORIGINS, `${added.E2E_APP_URL},${added.E2E_BUNDLE_URL}`);
  assert.equal(added.FUNCTIONS_EMULATOR_HOST, `127.0.0.1:${ports.functions}`);
  assert.equal(added.TMPDIR, first);
  assert.equal(added.FIREBASE_FUNCTIONS_DISCOVERY_OUTPUT_PATH, 'true');
  // A Vite dev server the command starts reads these (firebaseSettings.js, console/web/src/firebase.js).
  assert.equal(added.VITE_AUTH_EMULATOR_PORT, String(ports.auth));
  assert.equal(added.VITE_FIRESTORE_EMULATOR_PORT, String(ports.firestore));
  assert.equal(added.VITE_STORAGE_EMULATOR_PORT, String(ports.storage));
  assert.equal(runEnv(ports, { E2E_APP_URL: 'http://127.0.0.1:4173' }, [], second).E2E_APP_URL, 'http://127.0.0.1:4173');
});

test('free ports are distinct, below the ephemeral range and bindable', async () => {
  const ports = await freePorts(4);
  assert.equal(new Set(ports).size, 4);
  for (const port of ports) {
    assert.ok(port >= 20000 && port < 32768, String(port));
    const server = net.createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
    await new Promise((resolve) => server.close(resolve));
  }
});

test('exec takes the emulator list, project, config, app URL variables and one command', () => {
  const root = path.resolve(__dirname, '../..');
  assert.deepEqual(
    parseArgs(['exec', '--only', 'firestore,storage', '--project', 'demo-x', '--app-url-env', 'A,B', '--origins-env', 'C', 'vitest run']),
    { only: 'firestore,storage', project: 'demo-x', config: path.join(root, 'firebase.json'), appUrlEnv: ['A', 'B'], originsEnv: ['C'], command: 'vitest run' },
  );
  assert.equal(
    parseArgs(['exec', '--config', 'console/firebase.json', '--only', 'auth', '--project', 'demo-x', 'true']).config,
    path.join(root, 'console/firebase.json'),
  );
  assert.throws(() => parseArgs(['exec', '--only', 'firestore', 'true']), /usage/);
  assert.throws(() => parseArgs(['exec', '--port', '1', '--only', 'firestore', '--project', 'p', 'true']), /Unknown option --port/);
});
