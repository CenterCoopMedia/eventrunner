'use strict';

/**
 * The functions runtime env for one client project. Cloud Functions v2 bakes
 * `functions/.env.<project-id>` in at deploy time (ADR 0001, decision 2).
 * Secrets never appear here: they reach a function through `defineSecret`.
 * functions-changed.cjs compares this same map with the deployed functions,
 * so a settings change redeploys them even when no code changed.
 */

const { spawnSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const path = require('node:path');
const { SITE_PUBLISHER_JOB_NAME } = require('../packages/shared/src/config/deploy.cjs');

/** @returns {Map<string, string>} the env file's keys in file order */
function functionsEnv(env, projectNumber) {
  const entries = [
    ['EVENT_FIREBASE_PROJECT_ID', env.EVENT_FIREBASE_PROJECT_ID],
    ['EVENT_COMPUTE_SERVICE_ACCOUNT', `${projectNumber}-compute@developer.gserviceaccount.com`],
    ['EVENT_SLUG', env.EVENT_SLUG],
    ['EVENT_FIREBASE_REGION', env.EVENT_FIREBASE_REGION || 'us-central1'],
    ['EVENT_PUBLIC_URL', env.EVENT_PUBLIC_URL],
    ['EVENT_HOSTING_SITE', env.EVENT_HOSTING_SITE || env.EVENT_FIREBASE_PROJECT_ID],
    ['EVENT_STORAGE_BUCKET', env.EVENT_STORAGE_BUCKET],
    ['EVENT_ALLOWED_ORIGINS', env.EVENT_ALLOWED_ORIGINS],
    ['EVENT_EMAIL_PROVIDER', env.EVENT_EMAIL_PROVIDER],
    ['EVENT_TICKETING_PROVIDER', env.EVENT_TICKETING_PROVIDER],
    ['EVENT_TICKETING_EVENT_ID', env.EVENT_TICKETING_EVENT_ID],
    ['EVENT_STRIPE_ACCOUNT_ID', env.EVENT_STRIPE_ACCOUNT_ID],
    ['EVENT_STRIPE_MODE', env.EVENT_STRIPE_MODE],
    ['EVENT_OPERATOR_NOTIFIER', env.EVENT_OPERATOR_NOTIFIER],
    // The repository whose email-reconcile workflow may call orderEmailCheck
    // and siteErrorCheck.
    ['EVENT_GITHUB_REPOSITORY', env.EVENT_GITHUB_REPOSITORY],
    // Read by auth/otp.cjs (§3.1). An unset variable lands as the documented
    // safe value rather than a blank the runtime has to reinterpret.
    ['EVENT_APP_CHECK_ENFORCED', env.EVENT_APP_CHECK_ENFORCED || 'false'],
    ['EVENT_OTP_SEND_CEILING_PER_HOUR', env.EVENT_OTP_SEND_CEILING_PER_HOUR || '500'],
  ];
  // cms/publisher.cjs treats an unset EVENT_SITE_PUBLISHER_JOB as "this
  // deployment has no publisher" (ADR 0001, decision 4).
  if ((env.EVENT_SITE_PUBLISHER_ENABLED || 'false') === 'true') entries.push(['EVENT_SITE_PUBLISHER_JOB', SITE_PUBLISHER_JOB_NAME]);
  if (env.EVENT_HTTP_LAYOUT) entries.push(['EVENT_HTTP_LAYOUT', env.EVENT_HTTP_LAYOUT]);
  return new Map(entries.map(([key, value]) => [key, value ?? '']));
}

function projectNumber(projectId, run = spawnSync) {
  const result = run('gcloud', ['projects', 'describe', projectId, '--format=value(projectNumber)'], { encoding: 'utf8' });
  const number = (result.stdout || '').trim();
  if (result.error || result.status !== 0 || !/^[0-9]+$/.test(number)) throw new Error(`Cannot read the project number of ${projectId}`);
  return number;
}

if (require.main === module) {
  const projectId = process.env.EVENT_FIREBASE_PROJECT_ID;
  const lines = [...functionsEnv(process.env, projectNumber(projectId))].map(([key, value]) => `${key}=${value}\n`);
  writeFileSync(path.join(__dirname, '..', 'functions', `.env.${projectId}`), lines.join(''));
}

module.exports = { functionsEnv, projectNumber };
