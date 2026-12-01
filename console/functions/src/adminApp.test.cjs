'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { deleteApp, getApps, initializeApp } = require('firebase-admin/app');
const { defaultApp } = require('./adminApp.cjs');

test('the default app is created even when a named app was created first', async () => {
  const named = initializeApp({ projectId: 'client-project' }, 'report-client-project');
  try {
    const app = defaultApp();
    assert.equal(app.name, '[DEFAULT]');
    assert.equal(defaultApp(), app);
  } finally {
    await Promise.all(getApps().map((app) => deleteApp(app)));
  }
  assert.ok(named);
});
