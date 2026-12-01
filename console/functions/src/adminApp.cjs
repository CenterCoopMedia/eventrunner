'use strict';

/**
 * The console project's default Admin app. A named app (the report intake
 * creates one per client project to check its ID tokens) makes `getApps()`
 * non-empty without a default app, so the check is by name: a length check
 * skipped initializeApp and every later default-app call failed ("The
 * default Firebase app does not exist"), which stopped report emails.
 */
function defaultApp() {
  const { getApp, getApps, initializeApp } = require('firebase-admin/app');
  return getApps().some((app) => app.name === '[DEFAULT]') ? getApp() : initializeApp();
}

module.exports = { defaultApp };
