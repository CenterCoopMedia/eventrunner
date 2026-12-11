'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Load firestore.cjs with fake firebase-admin entry points. The fake services
// throw unless the default app exists, as the real ones do.
function load({ apps = [] } = {}) {
  const initialized = [];
  const live = () => apps.some((app) => app?.name === '[DEFAULT]');
  const dependencies = {
    'firebase-admin/app': {
      getApps: () => apps,
      initializeApp: () => { initialized.push('[DEFAULT]'); apps = [...apps, { name: '[DEFAULT]' }]; },
    },
    'firebase-admin/firestore': { getFirestore: () => {
      if (!live()) throw new Error('app/no-app');
      return { kind: 'firestore' };
    } },
    'firebase-admin/app-check': { getAppCheck: () => {
      if (!live()) throw new Error('app/no-app');
      return { kind: 'app-check' };
    } },
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./firestore.cjs'), 'utf8'), {
    module, require: (name) => dependencies[name],
  });
  return { ...module.exports, initialized };
}

test('getAppCheck initializes the default app when no handler has called getDb yet', () => {
  const { getAppCheck, initialized } = load({ apps: [{ name: 'emulator-runtime' }] });
  assert.deepEqual(getAppCheck(), { kind: 'app-check' });
  assert.deepEqual(initialized, ['[DEFAULT]']);
});

test('getAppCheck and getDb share one default app', () => {
  const { getAppCheck, getDb, initialized } = load();
  assert.deepEqual(getAppCheck(), { kind: 'app-check' });
  assert.deepEqual(getDb(), { kind: 'firestore' });
  assert.deepEqual(initialized, ['[DEFAULT]']);
});
