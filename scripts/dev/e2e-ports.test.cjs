'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { DEFAULT_PORTS } = require('firebase-tools/lib/emulator/constants');
const {
  SLOT_STEP, TOOL_DEFAULTS, e2eAppUrl, e2ePorts, firebaseConfigPath, portOffset, portSlot, shellEnv, slotConfigFile, slotTmpdir,
} = require('./e2e-ports.cjs');

const ROOT = path.resolve(__dirname, '../..');
const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
const EMULATORS = ['auth', 'firestore', 'storage', 'functions'];

// A temporary directory this test owns, removed after it.
function ownDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-ports-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('slot 0 runs on firebase.json and port 5173', () => {
  const ports = e2ePorts({});
  assert.equal(ports.app, 5173);
  for (const name of EMULATORS) assert.equal(ports[name], base.emulators[name].port);
  assert.equal(e2eAppUrl({}), 'http://127.0.0.1:5173');
  assert.equal(firebaseConfigPath({}), path.join(ROOT, 'firebase.json'));
});

test('the ports firebase-tools picks itself start from its own defaults', () => {
  assert.equal(TOOL_DEFAULTS.hub, DEFAULT_PORTS.hub);
  assert.equal(TOOL_DEFAULTS.logging, DEFAULT_PORTS.logging);
  assert.equal(TOOL_DEFAULTS.eventarc, DEFAULT_PORTS.eventarc);
  assert.equal(TOOL_DEFAULTS.tasks, DEFAULT_PORTS.tasks);
});

test('no port of one slot is a port of another slot', () => {
  const ports = Object.values(e2ePorts({}));
  for (const a of ports) {
    for (const b of ports) {
      if (a !== b) assert.notEqual((a - b) % SLOT_STEP, 0, `${a} and ${b} differ by a multiple of ${SLOT_STEP}`);
    }
  }
});

test('every slot that fits under port 65535 is usable in Chrome', () => {
  let slot = 0;
  while (Math.max(...Object.values(e2ePorts({}))) + (slot + 1) * SLOT_STEP <= 65535) {
    slot += 1;
    assert.doesNotThrow(() => e2ePorts({ E2E_PORT_SLOT: String(slot) }), `slot ${slot}`);
  }
  assert.ok(slot >= 9, `only ${slot} slots`);
});

test('a slot moves every port and writes a firebase.json copy that fixes them all', (t) => {
  const env = { E2E_PORT_SLOT: '3' };
  const ports = e2ePorts(env);
  for (const [name, port] of Object.entries(e2ePorts({}))) assert.equal(ports[name], port + 3 * SLOT_STEP, name);
  assert.equal(e2eAppUrl(env), `http://127.0.0.1:${5173 + 3 * SLOT_STEP}`);

  // At the repository root, so the relative paths in firebase.json resolve.
  assert.equal(path.dirname(slotConfigFile(3)), ROOT);
  const file = firebaseConfigPath(env, ownDir(t));
  assert.equal(file, slotConfigFile(3, path.dirname(file)));
  const { emulators, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const name of [...EMULATORS, 'hub', 'logging', 'eventarc', 'tasks']) {
    assert.equal(emulators[name].port, ports[name], name);
  }
  assert.equal(emulators.firestore.websocketPort, ports.firestoreWebsocket);
  assert.deepEqual({ ...rest, emulators: base.emulators }, base);
});

test('each slot outside 0 gets its own temporary directory', (t) => {
  // os.tmpdir() reads TMPDIR, so the slot directories land in one this test
  // owns, never in those of a suite running on the machine.
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = ownDir(t);
  t.after(() => { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; });
  assert.equal(slotTmpdir({}), null);
  assert.doesNotMatch(shellEnv({}, ownDir(t)), /TMPDIR/);
  const dir = slotTmpdir({ E2E_PORT_SLOT: '4' });
  assert.equal(dir, path.join(process.env.TMPDIR, 'eventrunner-e2e-slot-4'));
  assert.ok(fs.statSync(dir).isDirectory());
  assert.notEqual(slotTmpdir({ E2E_PORT_SLOT: '5' }), dir);
  const lines = shellEnv({ E2E_PORT_SLOT: '4' }, ownDir(t));
  assert.match(lines, new RegExp(`^export TMPDIR='${dir.replaceAll('/', '\\/')}'$`, 'm'));
});

test('E2E_APP_URL wins over the slot dev server address', () => {
  assert.equal(e2eAppUrl({ E2E_APP_URL: 'http://127.0.0.1:4173', E2E_PORT_SLOT: '2' }), 'http://127.0.0.1:4173');
});

test('a bad slot fails before any emulator starts', () => {
  assert.equal(portSlot({ E2E_PORT_SLOT: ' ' }), 0);
  assert.equal(portOffset({ E2E_PORT_SLOT: '2' }), 2 * SLOT_STEP);
  assert.throws(() => portSlot({ E2E_PORT_SLOT: '-1' }), /whole number/);
  assert.throws(() => portSlot({ E2E_PORT_SLOT: '100' }), /whole number/);
  assert.throws(() => e2ePorts({ E2E_PORT_SLOT: '99' }), /past 65535/);
});
