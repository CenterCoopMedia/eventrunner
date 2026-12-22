'use strict';

// The client settings of the e2e app: non-secret values pointed at the
// emulators of the run (apps/web/README.md "Dev loop"). The dev server
// (playwright.config.js) and the built bundle (e2e/bundle.mjs) both read
// them, so the two apps talk to the same emulators.
const { runPorts } = require('./emulators.cjs');

function e2eWebEnv(env = process.env) {
  const ports = runPorts(env);
  const project = env.EVENT_FIREBASE_PROJECT_ID || 'demo-run-of-show';
  const region = env.EVENT_FIREBASE_REGION || 'us-central1';
  return {
    VITE_FIREBASE_API_KEY: 'demo-api-key',
    VITE_FIREBASE_AUTH_DOMAIN: `${project}.firebaseapp.com`,
    VITE_FIREBASE_PROJECT_ID: project,
    VITE_FIREBASE_STORAGE_BUCKET: `${project}.appspot.com`,
    VITE_FIREBASE_MESSAGING_SENDER_ID: '000000000000',
    VITE_FIREBASE_APP_ID: '1:000000000000:web:0000000000000000000000',
    VITE_FIREBASE_REGION: region,
    VITE_USE_EMULATORS: 'true',
    VITE_FUNCTIONS_ORIGIN: `http://127.0.0.1:${ports.functions}/${project}/${region}`,
    ...(env.E2E_GENERATED_DIR ? { GENERATED_DIR: env.E2E_GENERATED_DIR } : {}),
  };
}

module.exports = { e2eWebEnv };
