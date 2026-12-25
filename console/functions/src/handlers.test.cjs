'use strict';

const REGION = 'us-central1';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const {
  EMAIL_RECONCILE_FUNCTION, ENDPOINTS, REPORT_CHECK_FUNCTION, REPORT_FUNCTION, REPORT_OUTCOME_FUNCTION, SCHEDULED, SITE_ENDPOINTS, SITE_ERRORS_FUNCTION, buildHandlers,
} = require('./handlers.cjs');
const { STRIPE_WEBHOOK_FUNCTION } = require('./stripeWebhooks.cjs');

const firebaseJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'firebase.json'), 'utf8'));
const REPORT_ALERT = 'onProblemReportOperatorAlert';
const TEAM_CHANGE = 'onTeamChange';
const ALL_FUNCTIONS = [...Object.keys(ENDPOINTS), ...Object.keys(SITE_ENDPOINTS), REPORT_FUNCTION, REPORT_OUTCOME_FUNCTION, EMAIL_RECONCILE_FUNCTION, REPORT_CHECK_FUNCTION, SITE_ERRORS_FUNCTION, STRIPE_WEBHOOK_FUNCTION, REPORT_ALERT, TEAM_CHANGE, ...Object.keys(SCHEDULED)].sort();
const HTTP_FUNCTIONS = [...Object.keys(ENDPOINTS), ...Object.keys(SITE_ENDPOINTS), REPORT_FUNCTION, REPORT_OUTCOME_FUNCTION, EMAIL_RECONCILE_FUNCTION, REPORT_CHECK_FUNCTION, SITE_ERRORS_FUNCTION];

test('every endpoint is an onRequest function with a Hosting rewrite at /api/<name>', () => {
  const handlers = buildHandlers();
  assert.deepEqual(Object.keys(handlers).sort(), ALL_FUNCTIONS);
  for (const name of HTTP_FUNCTIONS) {
    assert.equal(typeof handlers[name], 'function', name);
    const rewrite = firebaseJson.hosting.rewrites.find((r) => r.source === `/api/${name}`);
    assert.ok(rewrite, `rewrite for ${name}`);
    assert.equal(rewrite.function.functionId, name);
  }
  const apiRewrites = firebaseJson.hosting.rewrites.filter((r) => r.source.startsWith('/api/'));
  assert.equal(apiRewrites.length, HTTP_FUNCTIONS.length, 'no rewrite points at a missing function');
});

test('the deploy barrel exports the same endpoints', () => {
  const barrel = require('../index.js');
  assert.deepEqual(Object.keys(barrel).sort(), ALL_FUNCTIONS);
});

test('the scheduled jobs have no Hosting rewrite', () => {
  assert.deepEqual(Object.keys(SCHEDULED), [
    'runApplicationRetention', 'runBuildWatch', 'runSiteHealth', 'runEmailReconcileDispatch', 'runTeamSyncDispatch',
  ]);
  for (const name of Object.keys(SCHEDULED)) {
    assert.ok(!firebaseJson.hosting.rewrites.some((r) => r.function?.functionId === name), name);
    assert.equal(typeof buildHandlers()[name], 'function', name);
  }
});

test('only Cloud Scheduler jobs that use GitHub get the GitHub App key', () => {
  const handlers = buildHandlers();
  for (const name of Object.keys(SCHEDULED)) {
    const endpoint = handlers[name].__endpoint;
    const hasKey = (endpoint.secretEnvironmentVariables || []).some(({ key }) => key === 'CONSOLE_GITHUB_APP_PRIVATE_KEY');
    assert.equal(hasKey, Boolean(SCHEDULED[name].github || SCHEDULED[name].inspectRun), name);
  }
  assert.equal(handlers.runEmailReconcileDispatch.__endpoint.scheduleTrigger.schedule, 'every 10 minutes');
  assert.equal(handlers.runTeamSyncDispatch.__endpoint.scheduleTrigger.schedule, 'every 15 minutes');
});

test('a team change starts the sync from its own write, with the GitHub App key', () => {
  const started = buildHandlers()[TEAM_CHANGE].__endpoint;
  assert.equal(started.eventTrigger.eventType, 'google.cloud.firestore.document.v1.written');
  assert.equal(started.eventTrigger.eventFilters.document, require('./teamSync.cjs').STATE_DOCUMENT);
  assert.ok(started.secretEnvironmentVariables.some(({ key }) => key === 'CONSOLE_GITHUB_APP_PRIVATE_KEY'));
});

test('problem report email runs on receipt creation and has no public route', () => {
  const handlers = buildHandlers();
  const alert = handlers[REPORT_ALERT].__endpoint;
  assert.equal(alert.eventTrigger.eventFilterPathPatterns.document, 'problem_report_receipts/{id}');
  assert.ok(alert.secretEnvironmentVariables.some(({ key }) => key === 'CONSOLE_POSTMARK_TOKEN'));
  assert.ok(!handlers[REPORT_FUNCTION].__endpoint.secretEnvironmentVariables.some(({ key }) => key === 'CONSOLE_POSTMARK_TOKEN'));
  assert.ok(!firebaseJson.hosting.rewrites.some((r) => r.function?.functionId === REPORT_ALERT));
});

test('only the functions that send email get the mail secret', () => {
  assert.deepEqual(
    Object.entries(ENDPOINTS).filter(([, spec]) => spec.mail).map(([name]) => name),
    ['inviteMember', 'withdrawApplication', 'createSignupLink', 'acceptAgreement', 'declineApplication', 'closeApplication', 'launchApplication', 'retryBuild'],
  );
});

test('only the functions that start a build get the GitHub key', () => {
  assert.deepEqual(
    Object.entries(ENDPOINTS).filter(([, spec]) => spec.build).map(([name]) => name),
    ['acceptAgreement', 'retryBuild'],
  );
});

test('the public way in and the fee are gone: nothing makes an organization but a signup link', () => {
  for (const name of [
    'createOrganization', 'createApplication', 'submitApplication', 'requestChanges', 'approveApplication',
    'reopenApplication', 'startFeeCheckout', 'saveEventFee', 'consoleFeeWebhook',
  ]) {
    assert.equal(ENDPOINTS[name], undefined, name);
    assert.ok(!firebaseJson.hosting.rewrites.some((r) => r.source === `/api/${name}`), name);
  }
});

test('the functions run in the region the Hosting rewrites name, whatever the environment says', () => {
  const regions = new Set(firebaseJson.hosting.rewrites.filter((r) => r.function).map((r) => r.function.region));
  assert.deepEqual([...regions], [REGION]);
  assert.equal(require('./handlers.cjs').REGION, REGION);
});
