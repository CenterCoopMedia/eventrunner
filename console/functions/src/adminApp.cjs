'use strict';

/**
 * The console project's default Admin app. A named app makes `getApps()`
 * non-empty without a default app: the Functions SDK creates
 * `__FIREBASE_FUNCTIONS_SDK__` while it builds a Firestore trigger's event,
 * and the report intake creates one per client project. So the check is by
 * name. A length check skipped initializeApp in the report trigger, and
 * every later default-app call failed ("The default Firebase app does not
 * exist"), which stopped report emails.
 */
function defaultApp() {
  const { getApp, getApps, initializeApp } = require('firebase-admin/app');
  return getApps().some((app) => app.name === '[DEFAULT]') ? getApp() : initializeApp();
}

module.exports = { defaultApp };
