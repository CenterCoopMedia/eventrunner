#!/usr/bin/env node
'use strict';

/**
 * The site builder (ADR 0007): build one paid request's event site with
 * nobody's help. `.github/workflows/provision-client.yml` runs this as the
 * provisioner service account.
 *
 *   node scripts/provision-client.cjs --application <id> [--test-mode]
 *   node scripts/provision-client.cjs --application <id> --mark-stopped
 *   node scripts/provision-client.cjs --application <id> --sync-access
 *   node scripts/provision-client.cjs --application <id> --sync-event-mount
 *   node scripts/provision-client.cjs --application <id> --sync-publisher
 *   node scripts/provision-client.cjs --application <id> --publisher-cleanup check|prepare|apply
 *   node scripts/provision-client.cjs --application <id> --address-log-rule [check|apply]
 *   node scripts/provision-client.cjs --sync-teams
 *   node scripts/provision-client.cjs --sync-owners
 *
 * Each step reads the current state and does nothing when it is already right,
 * so a failed run is repaired by running it again. Each step writes to the
 * request's build record, `console_builds/{appId}`, which only operators read
 * (console/functions/src/buildRetry.cjs). A client sees only the status:
 * `approved` -> `building` -> `ready`. A failure leaves the record, emails the
 * operators, and leaves the request where Retry the build can start it again.
 *
 * Every external call goes through `deps`. docs/DEPLOY_RUNBOOK.md §12 has the
 * one-time setup, and says why each grant below is here: the hand-built
 * rehearsal needed each one and the older runbook missed it.
 *
 * Errors name the step, the status and the provider's own short message. The
 * calls to a client's Stripe or Eventbrite account give the status only.
 */

const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { toMillis } = require('../console/functions/src/access.cjs');
const {
  eventMountRef, recordStandalonePublicBase, resolveEventPublicBase,
} = require('../console/functions/src/clientHostRecords.cjs');
const { createRouteMapStore } = require('../console/functions/src/clientHostMapStore.cjs');
const { recordAppliedPublicBase } = require('../console/functions/src/clientHostPublish.cjs');
const { APPROVAL_FIELDS, approvalDefaults, checkSettings, normalizeBilling, normalizeProjectId, readConsoleSettings } = require('../console/functions/src/consoleSettings.cjs');
const { reviewedAnswers, siteNameOf } = require('../console/functions/src/reviewAccess.cjs');
const { notifyOperators, notifyOwners } = require('../console/functions/src/applicationStatus.cjs');
const { AGREEMENT_BILLING_WARNING, capacityNoticeRef, readBillingCapacity } = require('../console/functions/src/billingCapacity.cjs');
const { stripeErrorDetails } = require('../functions/src/ticketing/stripeErrors.cjs');
const { resolveAdminTier } = require('../functions/src/core/auth.cjs');
const { historyEntry } = require('../console/functions/src/applications.cjs');
const { readTeam } = require('../console/functions/src/organizations.cjs');
const { markTeamChange, readChange, recordTeamSync } = require('../console/functions/src/teamSync.cjs');
const { ConsoleError } = require('../console/functions/src/http.cjs');
const { CONSOLE_REQUEST_GROUPS } = require('shared/consoleRequest');
const { PRIVATE_ADDRESS_FUNCTIONS } = require('shared/privateAddresses');
const { layout: GROUPED_HTTP_LAYOUT } = require('../functions/src/core/httpLayout.json');
const { callbackAddress } = require('./lib/http-layout.cjs');
const { BUILD_COLLECTION } = require('../console/functions/src/buildRetry.cjs');
const { GITHUB_HEADERS, installationToken } = require('../console/functions/src/buildDispatch.cjs');
const { retryHttp, transientStatus, transportError } = require('../console/functions/src/retryHttp.cjs');
const { ACCOUNT_COLLECTION, connectionSecretId, deleteMovedConnection, deleteStoredConnection } = require('../console/functions/src/connections.cjs');
const { PROVIDERS, PROVIDER_NAMES, liveConnection } = require('../console/functions/src/connectionState.cjs');
const { requestTitle } = require('../console/functions/src/answers.cjs');
const { senderAddress, toInitAnswers } = require('../console/functions/src/checks.cjs');
const { siteAddress } = require('../console/functions/src/siteNames.cjs');
const { internals: { WEBHOOK_EVENTS } } = require('../functions/src/ticketing/providers/stripe.cjs');
const { internals: { stampVerification } } = require('./verify-sender-domain.cjs');
const { internals: { stampWebhookRegistration } } = require('./register-ticketing-webhook.cjs');
const { start: startIndexes } = require('./firestore-indexes.cjs');
const { trackContentVersions } = require('./track-content-versions.cjs');
const { EMAIL_ADDRESS_RE } = require('shared/email');
const { readLiveSiteSHA, readLiveState, siteHasSHA, sourceSHA } = require('./guard-deploy.cjs');
const { checkLivePages } = require('./lib/live-pages.cjs');
const {
  PUBLISHER_IMAGE, PUBLISHER_POLICIES, PUBLISHER_REPOSITORY, hasPublisherRetention, retainHostingReleases,
  retainPublisherImages, reviewPublisherCleanup,
} = require('./lib/release-retention.cjs');
const { SEED_ACTOR } = require('shared/seed');
const { STRIPE_WEBHOOK_SECRET, deleteStripeRoutes, registerStripeRoute, routeSecretId, stripeRoutes } = require('../console/functions/src/stripeWebhooks.cjs');
const https = require('node:https');
const { isDeepStrictEqual } = require('node:util');
const { ownersOf } = require('../functions/src/maintenance/deletionNotices.cjs');

const CRM = 'https://cloudresourcemanager.googleapis.com/v3';
const BILLING = 'https://cloudbilling.googleapis.com/v1';
const USAGE = 'https://serviceusage.googleapis.com/v1';
const USAGE_BETA = 'https://serviceusage.googleapis.com/v1beta1';
const FIREBASE = 'https://firebase.googleapis.com/v1beta1';
// The custom domain API exists only in v1beta1.
const HOSTING = 'https://firebasehosting.googleapis.com/v1beta1';
const FIREBASE_STORAGE = 'https://firebasestorage.googleapis.com/v1alpha';
const FIRESTORE = 'https://firestore.googleapis.com/v1';
const IDENTITY = 'https://identitytoolkit.googleapis.com';
const IAM = 'https://iam.googleapis.com/v1';
const ARTIFACTS = 'https://artifactregistry.googleapis.com/v1';
const RUN = 'https://run.googleapis.com/v2';
const FUNCTIONS = 'https://cloudfunctions.googleapis.com/v2';
const SECRETS = 'https://secretmanager.googleapis.com/v1';
const LOGGING = 'https://logging.googleapis.com/v2';
const CLOUDFLARE = 'https://api.cloudflare.com/client/v4';
// The address Firebase Hosting gives for an A record. Hosting asks for a CNAME
// on a subdomain, but a name with a CNAME cannot hold a mail server record.
const HOSTING_ADDRESS = '199.36.158.100';
const POSTMARK = 'https://api.postmarkapp.com';
// https://postmarkapp.com/developer/user-guide/inbound/inbound-domain-forwarding
const MAIL_SERVER = 'inbound.postmarkapp.com';
// The highest value Postmark takes. A lower one makes it drop mail that the site labels as spam.
const MAIL_SPAM_LIMIT = 30;
const MX_NOT_FOUND = 610;
const STRIPE = 'https://api.stripe.com/v1';
const EVENTBRITE = 'https://www.eventbriteapi.com/v3';
const GITHUB = 'https://api.github.com';

// A Firebase REST call needs a quota project, and a call without one fails.
const NEEDS_USER_PROJECT = /^https:\/\/(?:firebase|firebasehosting|firebasestorage|identitytoolkit)\.googleapis\.com\//;

const APP_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const REVISION_RE = /^[a-f0-9]{40}$/;
const BY = 'build';
const TIMEOUT_MS = 60_000;

class WebAddressWaiting extends Error {}
class ProvisionWorkRequired extends Error {}

function requireProvisionWork(ctx) {
  if (ctx.readback) throw new ProvisionWorkRequired();
}

const MINUTE = 60_000;
const OPERATION_WAIT_MS = 5_000;
const OPERATION_POLLS = 240;
// A new agent or account takes minutes to reach IAM.
const IAM_WAIT_MS = 30_000;
const IAM_ATTEMPTS = 8;
const CERT_WAIT_MS = MINUTE;
const CERT_POLLS = 60;
const CNAME_TTL_MS = 5 * MINUTE;
// In the DNS rehearsal, Cloudflare took 5 to 9 seconds to publish on both servers.
const DNS_PUBLISH_POLL_MS = 2_000;
const WEBSITE_POLLS = 10;
const COMMAND_TIMEOUT_MS = 15 * 60 * 1000;
const HTTPS_PROBE_MS = 15_000;
// Fit four Postmark retries into the first minute and keep the last check at minute 29.
const POSTMARK_INITIAL_WAITS = [5_000, 10_000, 15_000, 30_000];
const POSTMARK_POLLS = 29 + POSTMARK_INITIAL_WAITS.length;
const DEPLOY_WAIT_MS = MINUTE;
const DEPLOY_POLLS = 240;
const BUILD_DEPLOY_CHECKS_PER_MINUTE = 4;
const BUILD_DEPLOY_WAIT_MS = DEPLOY_WAIT_MS / BUILD_DEPLOY_CHECKS_PER_MINUTE;
const BUILD_DEPLOY_POLLS = DEPLOY_POLLS * BUILD_DEPLOY_CHECKS_PER_MINUTE;
// A first functions deploy can hit quota 429s, and Eventarc agent propagation
// failures on a few Firestore triggers. Both clear on a rerun.
const DEPLOY_ATTEMPTS = 3;
const DEPLOY_RETRY_WAIT_MS = 5 * MINUTE;

// `services:batchEnable` takes at most 20 (SU_MAX_BATCH_SIZE_EXCEEDED).
const SERVICE_BATCH = 20;
const SERVICES = Object.freeze([
  'artifactregistry', 'cloudbilling', 'cloudbuild', 'cloudfunctions', 'cloudresourcemanager',
  'cloudscheduler', 'compute', 'eventarc', 'fcm', 'firebase', 'firebaseextensions',
  'firebasehosting', 'firebaseinstallations', 'firebaserules', 'firebasestorage', 'firestore',
  'iamcredentials', 'identitytoolkit', 'logging', 'pubsub', 'run', 'runtimeconfig', 'secretmanager',
  'securetoken', 'serviceusage', 'storage', 'sts',
].map((name) => `${name}.googleapis.com`));

const DEPLOY_ACCOUNT = 'eventrunner-deploy';
const INVOKER_ROLE = 'eventrunnerDeployInvoker';
const INVOKER_PERMISSIONS = Object.freeze([
  'cloudfunctions.functions.setIamPolicy',
  'firebaseextensions.instances.list',
  'firebasestorage.defaultBucket.get',
  'resourcemanager.projects.getIamPolicy',
  'run.services.setIamPolicy',
]);
const DEPLOY_ROLES = Object.freeze([
  'roles/artifactregistry.writer',
  'roles/cloudbuild.builds.editor',
  'roles/cloudfunctions.developer',
  'roles/cloudscheduler.admin',
  'roles/datastore.indexAdmin',
  'roles/datastore.user',
  'roles/firebasehosting.admin',
  'roles/firebaserules.admin',
  'roles/run.developer',
  'roles/secretmanager.secretAccessor',
  'roles/secretmanager.viewer',
  'roles/serviceusage.serviceUsageConsumer',
  'roles/storage.admin',
]);
const COMPUTE_ROLES = Object.freeze([
  // Account lifecycle, OTP challenges, configuration, and application data.
  'roles/datastore.user',
  // OTP sign-in creates and verifies accounts; account deletion removes them.
  'roles/firebaseauth.admin',
  // Settings and the hourly custom-domain check manage Firebase Hosting domains.
  'roles/firebasehosting.admin',
  // The default build account reads source, writes images and build logs.
  // This role also covers the runtime's Storage object reads and writes.
  'roles/cloudbuild.builds.builder',
  // Scheduler, Eventarc and Firestore trigger deliveries invoke the functions.
  'roles/run.invoker',
  'roles/eventarc.eventReceiver',
]);

// Who a project or an Environment was made for, so a build never takes over another's.
const OWNER_LABEL = 'eventrunner-request';
const OWNER_VARIABLE = 'EVENTRUNNER_REQUEST_ID';
const ownerLabel = (appId) => createHash('sha256').update(appId, 'utf8').digest('hex').slice(0, 32);

const POOL = 'github-actions';
const PROVIDER = 'github';
const WIF_MAPPING = Object.freeze({
  'google.subject': 'assertion.sub',
  'attribute.environment': 'assertion.environment',
  'attribute.ref': 'assertion.ref',
  'attribute.repository': 'assertion.repository',
  'attribute.repository_and_ref': "assertion.repository + '#' + assertion.ref",
  'attribute.repository_id': 'assertion.repository_id',
  'attribute.repository_owner': 'assertion.repository_owner',
  'attribute.repository_owner_id': 'assertion.repository_owner_id',
  'attribute.workflow_ref': 'assertion.workflow_ref',
});

const ARTIFACT_REPOSITORY = 'gcf-artifacts';

// The site publisher (docs/DEPLOY_RUNBOOK.md §9.1). deploy-client.yml names
// the same repository and job. The job's own account holds these roles and
// nothing more: they are the whole reach of a compromised publisher image.
const PUBLISHER_ACCOUNT = 'site-publisher';
const PUBLISHER_JOB = 'site-publisher';
const PUBLISHER_ROLES = Object.freeze([
  'roles/datastore.user',
  'roles/firebasehosting.admin',
  'roles/storage.objectViewer',
  'roles/serviceusage.serviceUsageConsumer',
]);
const PUBLISHER_SERVICES = Object.freeze(['run.googleapis.com', 'artifactregistry.googleapis.com']);
const EDITOR_REMOVAL_ACTIONS = Object.freeze(['check', 'apply']);
const ADDRESS_LOG_RULE_ACTIONS = Object.freeze(['check', 'apply']);
// Google's request log keeps the full address of each call, and these
// functions' addresses hold a code (#2275). The rule leaves out only their
// request entries. A Cloud Run service has its function's name in lower case.
const ADDRESS_LOG_RULE = Object.freeze({
  name: 'private-address-requests',
  description: 'Request entries whose address holds a private code. Set by Event Runner.',
  filter: `resource.type="cloud_run_revision" AND log_id("run.googleapis.com/requests") AND resource.labels.service_name=(${
    PRIVATE_ADDRESS_FUNCTIONS.map((name) => `"${name.toLowerCase()}"`).join(' OR ')})`,
});
const SITE_MAIL_ACTIONS = Object.freeze(['check', 'apply']);
const PUBLISHER_CLEANUP_ACTIONS = Object.freeze(['check', 'prepare', 'apply']);
const CLEANUP_LOG_SERVICE = 'artifactregistry.googleapis.com';
// Google runs the cleanup about once a day, so three days hold at least one run.
const CLEANUP_LOG_MS = 3 * 24 * 60 * MINUTE;
const PLACEHOLDER_IMAGE = 'us-docker.pkg.dev/cloudrun/container/job:latest';
const DEFAULT_REGION = 'us-central1';

const OWNER_ROLE = 'roles/owner';
const OWNER_FALLBACK_ROLE = 'roles/resourcemanager.projectIamAdmin';
const CLEANUP_POLICY = 'firebase-functions-cleanup';
const CLEANUP_OLDER_THAN = '86400s';

const ANNOUNCEMENT_STREAM = 'announcements';
const TRANSACTIONAL_STREAM = 'outbound';
const TOKEN_SECRET = 'TICKETING_API_TOKEN';
const WEBHOOK_SECRET = 'TICKETING_WEBHOOK_SECRET';

const REQUIRED_ENV = Object.freeze([
  'EVENT_SUPPORT_ADMIN_EMAILS', 'EVENT_PROJECT_OWNER_EMAILS', 'EVENT_ALERT_EMAIL',
  'CONSOLE_MAIL_FROM', 'CONSOLE_POSTMARK_TOKEN', 'CONSOLE_PROJECT_ID', 'CONSOLE_PUBLIC_URL',
  'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ZONE_ID', 'POSTMARK_ACCOUNT_TOKEN',
  'PROVISIONER_APP_ID', 'PROVISIONER_APP_PRIVATE_KEY', 'PROVISIONER_INSTALLATION_ID',
  'GITHUB_REPOSITORY', 'GITHUB_REPOSITORY_ID', 'GITHUB_REPOSITORY_OWNER_ID', 'GITHUB_TOKEN',
]);
// The auth action exports the provisioner's own project in these. An upload
// that bills another project is refused, and init-event skips it and exits 0.
const QUOTA_VARS = Object.freeze([
  'GOOGLE_CLOUD_QUOTA_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'GCP_PROJECT',
  'CLOUDSDK_CORE_PROJECT', 'CLOUDSDK_PROJECT',
]);
// A child process needs none of these.
const CHILD_DROPS = Object.freeze([
  'CLOUDFLARE_API_TOKEN', 'CONSOLE_POSTMARK_TOKEN', 'GITHUB_TOKEN', 'POSTMARK_ACCOUNT_TOKEN',
  'PROVISIONER_APP_PRIVATE_KEY',
]);

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/** `allow` statuses answer null. Writes whose result is unknown are reconciled before they can be replayed. */
async function call(ctx, label, url, {
  method = 'GET', headers = {}, json, form, allow = [], quiet = false, visibleAfterCreate = false,
  readOnly = method === 'GET' || method === 'HEAD',
  replay = readOnly || method === 'PUT' || method === 'PATCH',
} = {}) {
  if (!readOnly) requireProvisionWork(ctx);
  const { fetch, sleep } = ctx.deps;
  const init = {
    method,
    headers: {
      ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...headers,
    },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
    ...(form ? { body: form.toString() } : {}),
  };
  let response;
  function retryStatus(status) {
    return !allow.includes(status) && (status === 429 || (replay && transientStatus(status)) || (visibleAfterCreate && status === 404));
  }
  try {
    response = await retryHttp(() => fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }), {
      attempts: 4, sleep, backoff: (attempt) => attempt * MINUTE,
      retryStatus, retryError: (err) => replay && transportError(err),
    });
  } catch (error) {
    throw Object.assign(new Error(`${label}: no answer`), { needsHelp: transportError(error) });
  }
  if (allow.includes(response.status)) return null;
  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = {};
  }
  if (response.ok) return body;
  const said = quiet ? '' : body.error?.message || body.errors?.[0]?.message || body.Message || body.message || '';
  const { origin, hostname, pathname } = new URL(url);
  const stripeDetails = origin === new URL(STRIPE).origin ? stripeErrorDetails({
    ...body.error, statusCode: response.status, requestId: response.headers?.get?.('request-id'),
  }) : null;
  const diagnostic = stripeDetails ? ` ${JSON.stringify(stripeDetails)}` : '';
  if (method === 'POST' && origin === POSTMARK && [614, 1225, 1359].includes(body.ErrorCode)) {
    throw capacityError(`Postmark rejected ${label} because its plan or resource limit was reached. Check the current plan in Postmark.`);
  }
  if (method === 'POST' && hostname.endsWith('.googleapis.com')
    && (body.error?.status === 'RESOURCE_EXHAUSTED'
      || (Array.isArray(body.error?.errors) && body.error.errors.some((error) => error?.reason === 'quotaExceeded')))) {
    throw capacityError(`Google Cloud rejected ${label} because its quota was reached. Check the current usage and quota in Google Cloud.`);
  }
  if (method === 'POST' && origin === new URL(CLOUDFLARE).origin && Array.isArray(body.errors)
    && body.errors.some((error) => /(?:dns records?|record quota).{0,40}(?:limit|quota|maximum)|(?:limit|quota|maximum).{0,40}dns records?/i.test(error?.message))) {
    throw capacityError('Cloudflare rejected the DNS record because its quota was reached. Check the current DNS record usage.');
  }
  if (method === 'POST' && origin === GITHUB && /\/environments\/[^/]+\/variables$/.test(pathname)
    && /(?:maximum|quota|limit).{0,40}variables|variables.{0,40}(?:maximum|quota|limit)/i.test(body.message || '')) {
    throw capacityError('GitHub rejected the deployment variable because the Environment reached its variable limit.');
  }
  const err = new Error(`${label}: HTTP ${response.status}${diagnostic}${said ? ` ${String(said).slice(0, 300)}` : ''}`);
  err.status = response.status;
  err.googleStatus = body.error?.status;
  err.providerCode = body.ErrorCode;
  err.needsHelp = transientStatus(response.status) || (visibleAfterCreate && response.status === 404);
  throw err;
}

function capacityError(message) {
  return Object.assign(new Error(message), { needsHelp: true, reason: 'capacity' });
}

async function google(ctx, label, url, { clientQuota = NEEDS_USER_PROJECT.test(url), ...options } = {}) {
  const { access_token: token } = await ctx.deps.getAccessToken();
  return call(ctx, label, url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(clientQuota ? { 'x-goog-user-project': ctx.projectId } : {}),
    },
  });
}

function firestoreIndexRequest(ctx) {
  return (url, options) => google(ctx, options?.method === 'POST' ? 'start a Firestore index' : 'read Firestore indexes', url, options);
}

/** An unknown create result can be settled by the next read of that resource. */
async function createAndRead(create, read) {
  try {
    await create();
  } catch (err) {
    if (err.reason === 'capacity' || (!err.needsHelp && err.status !== 409)) throw err;
  }
  return read();
}

/** Wait for a long-running operation. @returns the operation's response */
async function finish(ctx, label, origin, operation) {
  let current = operation;
  for (let poll = 0; !current.done; poll += 1) {
    if (poll >= OPERATION_POLLS) throw new Error(`${label}: the operation did not finish`);
    await ctx.deps.sleep(OPERATION_WAIT_MS);
    current = await google(ctx, `${label}: wait`, `${origin}/${current.name}`);
  }
  if (current.error) throw new Error(`${label}: ${String(current.error.message).slice(0, 300)}`);
  return current.response;
}

/**
 * Add the bindings a policy lacks, remove the unconditional `revoke`
 * bindings it holds, and write nothing when there is no change.
 * A new agent or account takes minutes to reach IAM, so a refusal is tried
 * again. `agents` maps a member to the service whose agent must exist first.
 *
 * @returns {Promise<number>} how many bindings it added or removed
 */
async function grant(ctx, label, resource, wanted, { readVia = 'POST', readJson = {}, readQuery = '', agents = {}, revoke = [], retryStatuses = [400, 409] } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const policy = await google(ctx, `${label}: read`, `${resource}:getIamPolicy${readQuery}`, readVia === 'GET' ? {} : { method: 'POST', json: readJson, readOnly: true });
    let bindings = (policy.bindings || []).map((binding) => ({ ...binding, members: [...(binding.members || [])] }));
    const missing = wanted.filter((entry) => !policyHolds(bindings, entry));
    const held = revoke.filter((entry) => policyHolds(bindings, entry));
    if (missing.length === 0 && held.length === 0) return 0;
    for (const { role, member } of held) {
      for (const binding of bindings) {
        if (binding.role === role && !binding.condition) binding.members = binding.members.filter((m) => m !== member);
      }
    }
    bindings = bindings.filter((binding) => binding.members.length > 0);
    for (const service of new Set(missing.map(({ member }) => agents[member]).filter(Boolean))) {
      const op = await google(ctx, `${label}: make the ${service} agent`, `${USAGE_BETA}/projects/${ctx.projectNumber}/services/${service}:generateServiceIdentity`, { method: 'POST', json: {}, replay: true });
      await finish(ctx, `${label}: make the ${service} agent`, USAGE_BETA, op);
    }
    for (const { role, member } of missing) {
      const existing = bindings.find((binding) => binding.role === role && !binding.condition);
      if (existing) existing.members.push(member);
      else bindings.push({ role, members: [member] });
    }
    try {
      await google(ctx, `${label}: write`, `${resource}:setIamPolicy`, { method: 'POST', json: { policy: { ...policy, bindings } }, replay: Boolean(policy.etag) });
      return missing.length + held.length;
    } catch (err) {
      if (attempt >= IAM_ATTEMPTS || !retryStatuses.includes(err.status)) throw err;
      await ctx.deps.sleep(IAM_WAIT_MS);
    }
  }
}

const projectResource = (ctx) => `${CRM}/projects/${ctx.projectId}`;

/** Verify permissions through the same client quota project used by the next API. */
async function waitForProjectPermissions(ctx, permissions) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const result = await google(ctx, 'check client project permissions', `${projectResource(ctx)}:testIamPermissions`, {
        method: 'POST', json: { permissions }, clientQuota: true, readOnly: true,
      });
      const granted = new Set(result.permissions || []);
      const missing = permissions.filter((permission) => !granted.has(permission));
      if (missing.length === 0) return;
      if (attempt === IAM_ATTEMPTS) throw new Error(`client project permissions not ready: ${missing.join(', ')}`);
    } catch (err) {
      if (err.status !== 403 || attempt === IAM_ATTEMPTS) throw err;
    }
    await ctx.deps.sleep(IAM_WAIT_MS);
  }
}

const accountResource = (ctx, email) => `${IAM}/projects/${ctx.projectId}/serviceAccounts/${email}`;
const serviceAccount = (email) => `serviceAccount:${email}`;
const computeAccount = (ctx) => `${ctx.projectNumber}-compute@developer.gserviceaccount.com`;
const summary = (notes) => (notes.length > 0 ? notes.join('; ') : 'already right');
const functionUrl = (ctx, name) => callbackAddress({
  projectId: ctx.projectId, region: ctx.region, name, httpLayout: ctx.resources?.httpLayout,
});

const policyHolds = (bindings, { role, member }) => bindings.some((binding) => (
  binding.role === role && !binding.condition && binding.members?.includes(member)
));

async function readPolicy(ctx, label, resource, { readVia = 'POST', readJson = {}, readQuery = '' } = {}) {
  const url = `${resource}:getIamPolicy${readQuery}`;
  return google(ctx, `${label}: read`, url, readVia === 'GET' ? {} : { method: 'POST', json: readJson, readOnly: true });
}

async function requirePolicyGrants(ctx, label, resource, wanted, options = {}) {
  const policy = await readPolicy(ctx, label, resource, options);
  const missing = wanted.filter((grant) => !policyHolds(policy.bindings || [], grant));
  if (missing.length > 0) throw new Error(`${label}: readback is missing ${missing.length} required binding${missing.length === 1 ? '' : 's'}`);
}

/**
 * Service accounts that may also sign tokens with one site's compute signer,
 * from EVENT_SUPPORT_SIGNERS (`<project>=serviceAccount:<email>`, comma
 * separated): the Console deploy account on the rehearsal test site, which
 * the post-deploy report check signs in to. The only binding is Token
 * Creator on that project's compute account, but that account is the site's
 * runtime identity: the grant lets the listed account sign in as any site
 * user and act with the runtime's access to the site's data. List only a
 * test site.
 */
function supportSigners(ctx) {
  const members = [];
  for (const entry of (ctx.deps.env.EVENT_SUPPORT_SIGNERS || '').split(',').map((part) => part.trim()).filter(Boolean)) {
    const match = /^([a-z][a-z0-9-]{4,28}[a-z0-9])=(serviceAccount:[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com)$/.exec(entry);
    if (!match) throw new Error('EVENT_SUPPORT_SIGNERS must contain <project>=serviceAccount:<email> entries');
    if (match[1] === ctx.projectId) members.push(match[2]);
  }
  return members;
}

/** The addresses in one comma-separated setting; none when it is missing. */
function settingEmails(ctx, name) {
  const emails = [...new Set((ctx.deps.env[name] || '')
    .split(',').map((email) => email.trim().toLowerCase()).filter(Boolean))];
  if (emails.some((email) => email.length > 254 || !EMAIL_ADDRESS_RE.test(email))) {
    throw new Error(`${name} must contain comma-separated email addresses`);
  }
  return emails;
}

/** One support identity list for project IAM and site operator access. */
const supportAdminEmails = (ctx) => settingEmails(ctx, 'EVENT_SUPPORT_ADMIN_EMAILS');

/**
 * Support operators of the site only. They get no project IAM, so an address
 * without a Google account can be one: Google refuses it as an IAM member.
 */
const supportOperatorEmails = (ctx) => settingEmails(ctx, 'EVENT_SUPPORT_OPERATOR_EMAILS');

/**
 * CCM support addresses that an operator of this site made View only
 * (`viewAccess`). They get neither Editor nor Token Creator: either role
 * gives write access to the site around its own access rules.
 */
async function supportViewers(ctx) {
  const bootstrap = (await ctx.deps.clientDb(ctx.projectId).collection('config').doc('bootstrap').get()).data() || {};
  const support = [...supportAdminEmails(ctx), ...normalizeEmails(bootstrap.supportAdminEmails)];
  return normalizeEmails(Object.keys(bootstrap.viewAccess || {})).filter((email) => support.includes(email));
}

/** Operators who own every client project, from EVENT_PROJECT_OWNER_EMAILS. */
const projectOwnerEmails = (ctx) => settingEmails(ctx, 'EVENT_PROJECT_OWNER_EMAILS');

/**
 * Make each operator in EVENT_PROJECT_OWNER_EMAILS an owner of the client
 * project. Google can refuse Owner for a user through setIamPolicy (the user
 * must accept a console invitation). Then the operator gets Project IAM Admin,
 * which lets them grant themselves any role. Each result is read back.
 * @returns {Promise<Array<{ email: string, role: string }>>} the role each operator holds
 */
async function grantProjectOwners(ctx) {
  const readJson = { options: { requestedPolicyVersion: 3 } };
  const held = [];
  for (const email of projectOwnerEmails(ctx)) {
    const member = `user:${email}`;
    let role = OWNER_ROLE;
    try {
      // One write, no retry: a refusal here is Google's answer, not propagation.
      await grant(ctx, 'project owner', projectResource(ctx), [{ role, member }], { readJson, retryStatuses: [409] });
    } catch (err) {
      if (![400, 403].includes(err.status)) throw err;
      role = OWNER_FALLBACK_ROLE;
      await grant(ctx, 'project IAM admin', projectResource(ctx), [{ role, member }], { readJson });
    }
    await requirePolicyGrants(ctx, `project ${role === OWNER_ROLE ? 'owner' : 'IAM admin'}`, projectResource(ctx), [{ role, member }], { readJson });
    held.push({ email, role });
  }
  return held;
}

// Keep resource identities for deletion, including DNS proof after a provider
// stops returning its pending verification records. Never store credentials.
async function rememberResources(ctx, patch) {
  if (Object.entries(patch).every(([name, value]) => isDeepStrictEqual(ctx.resources[name], value))) return;
  requireProvisionWork(ctx);
  const resources = { ...ctx.resources, ...patch };
  await ctx.recordRef.update({ resources });
  ctx.resources = resources;
}

// A successful deployment from before a runtime or snapshot input changed cannot finish this build.
async function noteDeployInputChange(ctx) {
  requireProvisionWork(ctx);
  const at = new Date(ctx.deps.now());
  await ctx.recordRef.update({ deployInputsChangedAt: at });
  ctx.deployInputsChangedAt = at;
}

/** Store a value in the client project and let the running functions read it. */
async function putClientSecret(ctx, id, value) {
  const secrets = ctx.clientSecrets;
  const changed = (await secrets.readSecret(id)) !== value;
  if (changed) {
    await noteDeployInputChange(ctx);
    await secrets.writeSecret(id, value, { keepOlder: ctx.keepOlderSecrets === true });
  }
  await grant(ctx, `secret ${id}`, `${SECRETS}/projects/${ctx.projectId}/secrets/${id}`, [
    { role: 'roles/secretmanager.secretAccessor', member: serviceAccount(computeAccount(ctx)) },
  ], { readVia: 'GET' });
  return changed;
}

/** Write one record in CCM's zone, under this site's own name and nowhere else. */
async function dnsRecord(ctx, { type, name, content, priority }, desiredChallengeValues) {
  const host = name.replace(/\.$/, '').toLowerCase();
  const value = content.replace(/\.$/, '').replaceAll('"', '');
  if (host !== ctx.domain && !host.endsWith(`.${ctx.domain}`)) {
    throw new Error(`dns: refused a record outside ${ctx.domain}`);
  }
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ZONE_ID: zone } = ctx.deps.env;
  const headers = { Authorization: `Bearer ${token}` };
  const base = `${CLOUDFLARE}/zones/${zone}/dns_records`;
  const acme = type === 'TXT' && host === acmeChallengeName(ctx);
  const query = new URLSearchParams({ ...(!acme && { type }), name: host, per_page: '100' });
  const read = async () => {
    const result = await call(ctx, `dns: read ${type} ${host}`, `${base}?${query}`, { headers });
    if (result.success === false) throw new Error(`dns: could not read ${type} ${host}`);
    return result;
  };
  const records = (await read()).result || [];
  const owned = ctx.resources?.dnsRecords || [];
  const matches = (record) => record.type === type && record.name === host && record.content === value;
  const holdsValue = (record) => record.type === type && record.name === host && record.content.replace(/\.$/, '').replaceAll('"', '') === value;
  const existing = records.find(holdsValue);
  if (type === 'TXT' && host === `_dmarc.${ctx.domain}`) {
    const policies = records.filter((record) => /^\s*v=DMARC1\s*(?:;|$)/i.test(record.content.replaceAll('"', '')));
    if (policies.length > 1) throw new Error(`dns: multiple DMARC policies exist for ${ctx.domain}`);
    // Preserve an operator's policy; matching saved intent still reconciles below.
    if (policies.length === 1 && !existing) return false;
  }
  if (existing) {
    // Preserve ownership proof if the preceding write lost its response.
    if (existing.id && owned.some((record) => matches(record) && (!record.id || record.id === existing.id))) {
      const dnsRecords = owned.filter((record) => !(acme && record.id === existing.id && !matches(record)))
        .map((record) => matches(record) && !record.id ? { ...record, id: existing.id } : record);
      await rememberResources(ctx, { dnsRecords });
    }
    return false;
  }
  // Replace a build-owned placeholder or obsolete proof. Keep records
  // Hosting still wants and records that belong to another certificate.
  const challenge = acme && desiredChallengeValues && records.find((row) => row.id && row.type === type && row.name === host
    && !desiredChallengeValues.has(plainContent(row))
    && owned.some((record) => record.id === row.id && record.type === type && record.name === host && record.content === plainContent(row)));
  const json = { type, name: host, content: value, ttl: challenge?.ttl ?? 300, proxied: false, ...(priority === undefined ? {} : { priority }) };
  if (!owned.some((record) => matches(record) && (!challenge || record.id === challenge.id))) {
    // Keep both values until a read confirms the edit, so a purge can still find the same record.
    await rememberResources(ctx, { dnsRecords: [...owned, { type, name: host, content: value, ...(challenge && { id: challenge.id }) }] });
  }
  // A name holds one CNAME, and other types can hold several values.
  const replace = challenge || (type === 'CNAME' && records[0]);
  const method = challenge ? 'PATCH' : replace ? 'PUT' : 'POST';
  const result = await createAndRead(
    () => call(ctx, `dns: ${replace ? 'replace' : 'add'} ${type} ${host}`, replace ? `${base}/${encodeURIComponent(replace.id)}` : base, { method, headers, json }),
    read,
  );
  const id = (result.result || []).find((record) => holdsValue(record) && (!challenge || record.id === challenge.id))?.id;
  if (!id) throw new Error(`dns: could not confirm ${type} ${host}`);
  const dnsRecords = ctx.resources.dnsRecords.filter((record) => !(challenge && record.id === id && !matches(record)))
    .map((record) => matches(record) ? { ...record, id } : record);
  await rememberResources(ctx, { dnsRecords });
  return true;
}

const zoneUrl = (ctx) => `${CLOUDFLARE}/zones/${ctx.deps.env.CLOUDFLARE_ZONE_ID}`;
const zoneRecords = (ctx) => `${zoneUrl(ctx)}/dns_records`;
const zoneHeaders = (ctx) => ({ Authorization: `Bearer ${ctx.deps.env.CLOUDFLARE_API_TOKEN}` });
const plainContent = (record) => record.content.replace(/\.$/, '').replaceAll('"', '');
const acmeChallengeName = (ctx) => `_acme-challenge.${ctx.domain}`;
const acmePlaceholder = (ctx) => `eventrunner-dns-ready=${createHash('sha256').update(ctx.appId).digest('hex').slice(0, 24)}`;

/** Every record at the site's address or its certificate verification name. */
async function hostRecords(ctx, name = ctx.domain) {
  const query = new URLSearchParams({ name, per_page: '100' });
  const { result = [], success } = await call(ctx, `dns: read ${name}`, `${zoneRecords(ctx)}?${query}`, { headers: zoneHeaders(ctx) });
  if (success === false) throw new Error(`dns: could not read ${name}`);
  return result.filter((record) => record.name === name);
}

function dnsAnswerValue(type, content) {
  if (type === 'TXT') return content.startsWith('"') ? content.slice(1, -1).replace(/"\s+"/g, '') : content;
  if (type === 'MX' || type === 'CNAME') return content.trim().split(/\s+/).at(-1).replace(/\.$/, '').toLowerCase();
  if (type === 'AAAA') return new URL(`http://[${content}]`).hostname;
  return content;
}

async function authoritativeDnsReady(ctx, records) {
  if (records.length === 0) return true;
  ctx.dnsNameServers ??= (async () => {
    const { result } = await call(ctx, 'dns: read the zone name servers', zoneUrl(ctx), { headers: zoneHeaders(ctx), quiet: true });
    if (!Array.isArray(result?.name_servers) || result.name_servers.length === 0) {
      throw new Error('dns: Cloudflare did not return the zone name servers');
    }
    return result.name_servers;
  })();
  const servers = await ctx.dnsNameServers;
  const groups = new Map();
  for (const { type, name, content } of records) {
    const owner = `${name.replace(/\.$/, '').toLowerCase()}.`;
    const key = `${owner} ${type}`;
    if (!groups.has(key)) groups.set(key, { owner, type, values: new Set() });
    groups.get(key).values.add(dnsAnswerValue(type, content));
  }
  const answers = await Promise.all(servers.flatMap((server) => [...groups.values()].map(async ({ owner, type, values }) => {
    const reply = await ctx.deps.dig(server, owner, type);
    if (!/^;; flags: [^;]*\baa\b[^;]*;/m.test(reply)) return false;
    const found = new Set();
    for (const line of reply.split('\n')) {
      const match = line.match(/^(\S+)\s+\d+\s+IN\s+(\S+)\s+(.+)$/);
      if (match?.[1].toLowerCase() === owner && match[2] === type) found.add(dnsAnswerValue(type, match[3]));
    }
    return [...values].every((value) => found.has(value));
  })));
  return answers.every(Boolean);
}

/** Wait for each authority to serve the records before a supplier can cache a miss. */
async function waitForAuthoritativeDns(ctx, records) {
  while (!(await authoritativeDnsReady(ctx, records))) {
    requireProvisionWork(ctx);
    await ctx.deps.sleep(DNS_PUBLISH_POLL_MS);
  }
}

/**
 * Replace records at the site's own name in one Cloudflare transaction, so the
 * name always has an address. The records to add are saved before the call,
 * and the removed ones leave the inventory only after it.
 */
async function swapRecords(ctx, remove, add, { beforeHostingRequest = false } = {}) {
  const posts = add.map(({ type, name = ctx.domain, content, ttl = 300 }) => ({ type, name, content, ttl, proxied: false }));
  const wanted = posts.map(({ type, name, content }) => ({ type, name, content }));
  const same = (a, b) => a.type === b.type && a.name === b.name && plainContent(a) === plainContent(b);
  const owned = ctx.resources.dnsRecords || [];
  await rememberResources(ctx, { dnsRecords: [...owned, ...wanted.filter((record) => !owned.some((other) => same(other, record)))] });
  let posted;
  const records = await createAndRead(async () => {
    const { result } = await call(ctx, `dns: replace the records of ${ctx.domain}`, `${zoneRecords(ctx)}/batch`, {
      method: 'POST', headers: zoneHeaders(ctx),
      json: { deletes: remove.map(({ id }) => ({ id })), posts },
    });
    posted = result?.posts;
  }, async () => (await Promise.all([...new Set(wanted.map(({ name }) => name))].map((name) => hostRecords(ctx, name)))).flat());
  if (remove.some(({ id }) => records.some((record) => record.id === id))
    || !wanted.every((record) => records.some((other) => same(other, record)))) {
    throw new Error(`dns: could not confirm the new records of ${ctx.domain}`);
  }
  const confirmed = wanted.map((record) => records.find((other) => same(other, record)));
  const dnsRecords = ctx.resources.dnsRecords
    .filter((record) => !remove.some((gone) => same(gone, record)))
    .map((record) => {
      const match = confirmed.find((other) => same(other, record));
      return match ? { ...record, id: match.id } : record;
    });
  // A lost response cannot establish ownership of an ordinary address record.
  // The challenge placeholder is specific to this build and had no prior record.
  const createdIds = confirmed.filter((record) => posted?.some(({ id }) => id === record.id)
    || (record.name === acmeChallengeName(ctx) && plainContent(record) === acmePlaceholder(ctx))).map(({ id }) => id);
  const pending = ctx.resources.pendingHostingDns;
  await rememberResources(ctx, {
    dnsRecords,
    ...(beforeHostingRequest && createdIds.length > 0 && {
      pendingHostingDns: { ...pending, ids: [...new Set([...(pending?.ids || []), ...createdIds])] },
    }),
  });
  return confirmed;
}

/** Recover a batch that wrote the build's placeholder before its receipt was saved. */
async function recoverAcmePlaceholder(ctx) {
  const name = acmeChallengeName(ctx);
  const content = acmePlaceholder(ctx);
  const dnsRecords = ctx.resources.dnsRecords || [];
  const intent = dnsRecords.find((record) => !record.id && record.type === 'TXT' && record.name === name && record.content === content);
  if (!intent) return;
  const found = (await hostRecords(ctx, name)).find((record) => record.id && record.type === 'TXT' && plainContent(record) === content);
  if (!found) return;
  const pending = ctx.resources.pendingHostingDns;
  await rememberResources(ctx, {
    dnsRecords: dnsRecords.map((record) => record === intent ? { ...record, id: found.id } : record),
    pendingHostingDns: { ...pending, ids: [...new Set([...(pending?.ids || []), found.id])] },
  });
}

/**
 * Point the site's name at Firebase Hosting with records that leave room for a
 * mail server record. Without a CNAME, the TXT record tells Hosting which site
 * owns the name.
 * @returns {Promise<boolean>} whether it changed a record
 */
async function pointAtHosting(ctx) {
  const cnames = (await hostRecords(ctx)).filter((record) => record.type === 'CNAME');
  const add = hostingRecords(ctx);
  if (cnames.length) {
    await swapRecords(ctx, cnames, add);
    if (!ctx.resources.mailSwap) await waitForAuthoritativeDns(ctx, add);
    return true;
  }
  const changed = [];
  for (const record of add) {
    if (await dnsRecord(ctx, record)) changed.push(record);
  }
  if (!ctx.resources.mailSwap) await waitForAuthoritativeDns(ctx, changed);
  // A swap whose answer was lost left its CNAME in the inventory.
  await rememberResources(ctx, { dnsRecords: (ctx.resources.dnsRecords || []).filter((record) => !(record.type === 'CNAME' && record.name === ctx.domain)) });
  return changed.length > 0;
}

function hostingRecords(ctx) {
  return [
    { type: 'A', name: ctx.domain, content: HOSTING_ADDRESS },
    { type: 'TXT', name: ctx.domain, content: `hosting-site=${ctx.site}` },
  ];
}

/** Stop when another mail service has a record at the site's name. An operator put it there, so an operator removes it. */
function refuseOtherMailServer(ctx, records) {
  const other = records.filter((record) => record.type === 'MX' && plainContent(record).toLowerCase() !== MAIL_SERVER);
  if (other.length) {
    throw new Error(`mail: ${ctx.domain} has a mail server record for another service (${other.map(plainContent).join(', ')}). Remove it in Cloudflare, then run this again`);
  }
}

/**
 * Let `hello@<site>` receive mail through the site's own Postmark server.
 * Postmark reads the MX record before it accepts the domain, so the record goes
 * first. When Postmark does not accept the domain, the record goes away again:
 * the form checks take a host with an MX record for one that receives mail.
 * @returns {Promise<boolean>} whether it changed something
 */
async function receiveMail(ctx, { serverToken, basicAuth }) {
  const { domain } = ctx;
  const records = await hostRecords(ctx);
  refuseOtherMailServer(ctx, records);
  if (records.some((record) => record.type === 'CNAME')) throw new Error(`mail: ${domain} is a CNAME, so it cannot hold a mail server record`);

  const hook = new URL(functionUrl(ctx, 'receiveSiteMail'));
  const separator = basicAuth.indexOf(':');
  hook.username = basicAuth.slice(0, separator);
  hook.password = basicAuth.slice(separator + 1);
  const wanted = { InboundHookUrl: hook.href, InboundDomain: domain, InboundSpamThreshold: MAIL_SPAM_LIMIT, RawEmailEnabled: false };
  // Quiet: the webhook address holds a password.
  const read = () => postmarkServer(ctx, serverToken, 'read the mail server', '/server', { quiet: true });
  const server = await read();
  const had = records.some((record) => record.type === 'MX');
  if (had && Object.entries(wanted).every(([key, value]) => server[key] === value)) return false;
  if (server.InboundDomain && server.InboundDomain !== domain) throw new Error(`mail: the mail server already receives for ${server.InboundDomain}`);

  try {
    const mx = { type: 'MX', name: domain, content: MAIL_SERVER, priority: 10 };
    await dnsRecord(ctx, mx);
    for (let poll = 0; ; poll += 1) {
      if (await authoritativeDnsReady(ctx, [mx])) {
        try {
          await postmarkServer(ctx, serverToken, 'turn on receiving', '/server', { method: 'PUT', json: wanted, quiet: true });
          break;
        } catch (err) {
          if (err.providerCode !== MX_NOT_FOUND || poll + 1 >= POSTMARK_POLLS) throw err;
        }
      } else if (poll + 1 >= POSTMARK_POLLS) {
        throw new Error('mail: the name servers did not publish the mail server record');
      }
      await ctx.deps.sleep(POSTMARK_INITIAL_WAITS[poll] ?? MINUTE);
    }
    const saved = await read();
    const savedHook = URL.canParse(saved.InboundHookUrl) ? new URL(saved.InboundHookUrl) : {};
    if (saved.InboundDomain !== domain || savedHook.host !== hook.host || savedHook.pathname !== hook.pathname) {
      throw new Error('mail: Postmark did not confirm the domain and the webhook');
    }
  } catch (err) {
    if (!had) await removeMailRecord(ctx, err);
    throw err;
  }
  return true;
}

/** Take the MX record away after a failure. `cause` says why in the error when that fails too. */
async function removeMailRecord(ctx, cause) {
  try {
    for (const { id } of (await hostRecords(ctx)).filter((record) => record.type === 'MX' && plainContent(record) === MAIL_SERVER)) {
      await call(ctx, `dns: remove MX ${ctx.domain}`, `${zoneRecords(ctx)}/${id}`, { method: 'DELETE', headers: zoneHeaders(ctx), allow: [404] });
    }
    await rememberResources(ctx, { dnsRecords: (ctx.resources.dnsRecords || []).filter((record) => !(record.type === 'MX' && record.name === ctx.domain)) });
  } catch (err) {
    throw new Error(`${cause.message}. The MX record of ${ctx.domain} is still there (${err.message}), so the address looks usable but takes no mail. Remove the record in Cloudflare`);
  }
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/** ADR §6.1: the project, its billing and its APIs. */
async function stepProject(ctx) {
  const { projectId, settings } = ctx;
  const notes = [];
  // A project the caller cannot see answers 403, whether or not it exists.
  let project = await google(ctx, 'read the project', projectResource(ctx), { allow: [403, 404] });
  if (!project) {
    project = await createAndRead(async () => {
      const op = await google(ctx, 'create the project', `${CRM}/projects`, {
        method: 'POST',
        json: { projectId, parent: settings.gcpFolder, displayName: projectId, labels: { [OWNER_LABEL]: ownerLabel(ctx.appId) } },
      });
      await finish(ctx, 'create the project', CRM, op);
    }, () => google(ctx, 'confirm the project', projectResource(ctx), { visibleAfterCreate: true }));
    notes.push('created the project');
  }
  if (project.parent !== settings.gcpFolder) throw new Error(`project ${projectId} exists outside the client folder`);
  if (project.labels?.[OWNER_LABEL] !== ownerLabel(ctx.appId)) throw new Error(`project ${projectId} was not made for this request`);
  if (project.state && project.state !== 'ACTIVE') throw new Error(`project ${projectId} is ${project.state}`);
  ctx.projectNumber = project.name.split('/')[1];

  const billingName = `billingAccounts/${settings.billingAccount}`;
  const billingUrl = `${BILLING}/projects/${projectId}/billingInfo`;
  const billing = await google(ctx, 'read billing', billingUrl);
  if (billing.billingAccountName !== billingName) {
    const linked = await createAndRead(
      () => google(ctx, 'link billing', billingUrl, { method: 'PUT', json: { billingAccountName: billingName } }),
      () => google(ctx, 'confirm billing', billingUrl, { visibleAfterCreate: true }),
    ).catch(async (error) => {
      if (error.status === 400 && (error.googleStatus === 'FAILED_PRECONDITION' || /precondition check failed/i.test(error.message))) {
        const consoleSettings = await readConsoleSettings(ctx.deps.db).catch(() => ({}));
        const confirmedLimit = settings.billingAccount === normalizeBilling(consoleSettings.billingAccount) ? consoleSettings.billingProjectLimit : undefined;
        const capacity = await readBillingCapacity(ctx.deps, {
          billingAccount: settings.billingAccount,
          billingProjectLimit: confirmedLimit,
          projectId,
        }).catch((readError) => {
          const status = readError.status ? ` (HTTP ${readError.status})` : '';
          ctx.deps.log.warn(`provision-client: could not list billing projects after the refused link${status}`);
          return null;
        });
        if (capacity?.needed && capacity.used >= capacity.limit) {
          const limit = confirmedLimit ? ` The configured limit is ${confirmedLimit}.` : ' The account limit has not been confirmed in Console settings.';
          throw capacityError(`Cloud Billing refused to link the project. It lists ${capacity.used} linked projects.${limit} Check the account limit or free a project slot, then retry.`);
        }
      }
      throw error;
    });
    if (linked.billingAccountName !== billingName || linked.billingEnabled === false) throw new Error('the billing link could not be confirmed');
    notes.push('linked billing');
  }

  const enabled = new Set();
  let pageToken = '';
  do {
    const query = new URLSearchParams({ filter: 'state:ENABLED', pageSize: '200', ...(pageToken ? { pageToken } : {}) });
    const page = await google(ctx, 'read the APIs', `${USAGE}/projects/${projectId}/services?${query}`);
    for (const service of page.services || []) enabled.add(service.config?.name || service.name.split('/').pop());
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  const missing = SERVICES.filter((service) => !enabled.has(service));
  for (let i = 0; i < missing.length; i += SERVICE_BATCH) {
    const op = await google(ctx, 'enable the APIs', `${USAGE}/projects/${projectId}/services:batchEnable`, {
      method: 'POST', replay: true,
      json: { serviceIds: missing.slice(i, i + SERVICE_BATCH) },
    });
    await finish(ctx, 'enable the APIs', USAGE, op);
  }
  if (missing.length > 0) notes.push(`enabled ${missing.length} APIs`);
  return summary(notes);
}

/** Read the rule in the project's _Default log sink. @returns {Promise<'right'|'missing'|'different'|'off'>} */
async function readAddressLogRule(ctx) {
  const rule = await google(ctx, 'read the address log rule', `${LOGGING}/projects/${ctx.projectId}/exclusions/${ADDRESS_LOG_RULE.name}`, {
    clientQuota: true, allow: [404],
  });
  if (!rule) return 'missing';
  if (rule.disabled) return 'off';
  return rule.filter === ADDRESS_LOG_RULE.filter ? 'right' : 'different';
}

/** Keep the private addresses out of the request log. @returns {Promise<boolean>} whether it changed the rule */
async function setAddressLogRule(ctx) {
  const state = await readAddressLogRule(ctx);
  if (state === 'right') return false;
  const rules = `${LOGGING}/projects/${ctx.projectId}/exclusions`;
  const write = state === 'missing'
    ? () => google(ctx, 'create the address log rule', rules, { method: 'POST', clientQuota: true, json: ADDRESS_LOG_RULE })
    : () => google(ctx, 'correct the address log rule', `${rules}/${ADDRESS_LOG_RULE.name}?updateMask=description,filter,disabled`, {
      method: 'PATCH', clientQuota: true, json: { ...ADDRESS_LOG_RULE, disabled: false },
    });
  const after = await createAndRead(write, () => readAddressLogRule(ctx));
  if (after !== 'right') throw new Error('the address log rule is unconfirmed');
  return true;
}

/** ADR §6.1: Firebase, Firestore, the bucket, the Hosting site, the web app, sign-in. */
async function stepFirebase(ctx) {
  const { projectId, region } = ctx;
  const notes = [];
  await waitForProjectPermissions(ctx, ['serviceusage.services.use']);
  const firebase = `${FIREBASE}/projects/${projectId}`;
  if (!(await google(ctx, 'read Firebase', firebase, { allow: [404] }))) {
    await createAndRead(async () => {
      const op = await google(ctx, 'add Firebase', `${firebase}:addFirebase`, { method: 'POST', json: {} });
      await finish(ctx, 'add Firebase', FIREBASE, op);
    }, () => google(ctx, 'confirm Firebase', firebase, { visibleAfterCreate: true }));
    notes.push('added Firebase');
  }

  const database = `${FIRESTORE}/projects/${projectId}/databases`;
  const defaultDatabase = `${database}/(default)`;
  let current = await google(ctx, 'read Firestore', defaultDatabase, { allow: [404] });
  if (!current) {
    current = await createAndRead(async () => {
      const op = await google(ctx, 'create Firestore', `${database}?databaseId=(default)`, {
        method: 'POST',
        // A multi-region that holds us-central1, as on the rehearsed site.
        json: { type: 'FIRESTORE_NATIVE', locationId: region === 'us-central1' ? 'nam5' : region, deleteProtectionState: 'DELETE_PROTECTION_ENABLED' },
      });
      await finish(ctx, 'create Firestore', FIRESTORE, op);
    }, () => google(ctx, 'confirm Firestore', defaultDatabase, { visibleAfterCreate: true }));
    ctx.createdFirestore = true;
    notes.push('created Firestore');
  }
  if (current.deleteProtectionState !== 'DELETE_PROTECTION_ENABLED') {
    const op = await google(ctx, 'enable Firestore delete protection', `${database}/(default)?updateMask=deleteProtectionState`, {
      method: 'PATCH',
      json: { deleteProtectionState: 'DELETE_PROTECTION_ENABLED', ...(current.etag ? { etag: current.etag } : {}) },
    });
    await finish(ctx, 'enable Firestore delete protection', FIRESTORE, op);
    notes.push('enabled Firestore delete protection');
  }

  const started = await startIndexes({ projectId, request: firestoreIndexRequest(ctx) });
  if (started) notes.push(`started ${started} Firestore index builds`);

  const bucketUrl = `${FIREBASE_STORAGE}/projects/${projectId}/defaultBucket`;
  let bucket = await google(ctx, 'read the bucket', bucketUrl, { allow: [404] });
  if (!bucket) {
    bucket = await createAndRead(
      () => google(ctx, 'create the bucket', bucketUrl, { method: 'POST', json: { location: region.toUpperCase() } }),
      () => google(ctx, 'confirm the bucket', bucketUrl, { visibleAfterCreate: true }),
    );
    notes.push('created the bucket');
  }
  ctx.bucket = bucket.bucket?.name?.split('/').pop() || `${projectId}.firebasestorage.app`;

  const sitesUrl = `${HOSTING}/projects/${projectId}/sites`;
  const sites = await google(ctx, 'read the Hosting sites', sitesUrl);
  let site = (sites.sites || []).find((item) => item.type === 'DEFAULT_SITE') || sites.sites?.[0];
  if (!site) {
    site = await createAndRead(
      () => google(ctx, 'create the Hosting site', `${sitesUrl}?siteId=${projectId}`, { method: 'POST', json: {} }),
      () => google(ctx, 'confirm the Hosting site', `${sitesUrl}/${projectId}`, { visibleAfterCreate: true }),
    );
    notes.push('created the Hosting site');
  }
  ctx.site = site.name.split('/').pop();
  await rememberResources(ctx, { site: ctx.site, buckets: [ctx.bucket] });
  const retention = await retainHostingReleases(google.bind(null, ctx), ctx.site);
  if (retention.changed) notes.push('set the live Hosting rollback retention');

  const webApps = `${FIREBASE}/projects/${projectId}/webApps`;
  const readWebApp = async () => (await google(ctx, 'read the web apps', webApps)).apps?.[0];
  let webAppId = ctx.resources.webAppId || (await readWebApp())?.appId;
  if (!webAppId) {
    try {
      const op = await google(ctx, 'create the web app', webApps, { method: 'POST', json: { displayName: ctx.name } });
      webAppId = (await finish(ctx, 'create the web app', FIREBASE, op))?.appId;
    } catch (error) {
      if (error.reason === 'capacity' || (!error.needsHelp && error.status !== 409)) throw error;
      webAppId = (await readWebApp())?.appId;
    }
    if (!webAppId) throw Object.assign(new Error('the Firebase web app could not be confirmed'), { needsHelp: true });
    notes.push('created the web app');
  }
  if (ctx.resources.webAppId !== webAppId) await rememberResources(ctx, { webAppId });
  ctx.web = await google(ctx, 'read the web app config', `${webApps}/${webAppId}/config`, { visibleAfterCreate: true });

  const config = `${IDENTITY}/admin/v2/projects/${projectId}/config`;
  if (!(await google(ctx, 'read sign-in', config, { allow: [400, 404] }))) {
    await createAndRead(
      () => google(ctx, 'turn on sign-in', `${IDENTITY}/v2/projects/${projectId}/identityPlatform:initializeAuth`, { method: 'POST', json: {} }),
      () => google(ctx, 'confirm sign-in', config, { visibleAfterCreate: true }),
    );
    notes.push('turned on sign-in');
  }
  return summary(notes);
}

/** ADR §6.2: the deploy account, its roles, its own pool, and the grants it cannot make itself. */
async function stepDeployIdentity(ctx) {
  const { projectId, projectNumber, region } = ctx;
  const notes = [];
  const compute = computeAccount(ctx);
  ctx.deployEmail = `${DEPLOY_ACCOUNT}@${projectId}.iam.gserviceaccount.com`;

  const deployAccount = accountResource(ctx, ctx.deployEmail);
  if (!(await google(ctx, 'read the deploy account', deployAccount, { allow: [404] }))) {
    await createAndRead(
      () => google(ctx, 'create the deploy account', `${IAM}/projects/${projectId}/serviceAccounts`, {
        method: 'POST',
        json: { accountId: DEPLOY_ACCOUNT, serviceAccount: { displayName: `Event Runner deploy (${ctx.settings.environment})` } },
      }),
      () => google(ctx, 'confirm the deploy account', deployAccount, { visibleAfterCreate: true }),
    );
    notes.push('created the deploy account');
  }

  const roles = `${IAM}/projects/${projectId}/roles`;
  const role = await google(ctx, 'read the invoker role', `${roles}/${INVOKER_ROLE}`, { allow: [404] });
  const rolePermissions = role?.includedPermissions || [];
  const definition = { title: 'Event Runner deploy invoker', stage: 'GA', includedPermissions: [...INVOKER_PERMISSIONS] };
  if (!role) {
    await createAndRead(
      () => google(ctx, 'create the invoker role', roles, { method: 'POST', json: { roleId: INVOKER_ROLE, role: definition } }),
      () => google(ctx, 'confirm the invoker role', `${roles}/${INVOKER_ROLE}`, { visibleAfterCreate: true }),
    );
    notes.push('created the invoker role');
  } else if (INVOKER_PERMISSIONS.some((permission) => !rolePermissions.includes(permission))) {
    await google(ctx, 'update the invoker role', `${roles}/${INVOKER_ROLE}?updateMask=includedPermissions`, { method: 'PATCH', json: definition });
    notes.push('updated the invoker role');
  }

  const deployMember = serviceAccount(ctx.deployEmail);
  const storageAgent = serviceAccount(`service-${projectNumber}@gs-project-accounts.iam.gserviceaccount.com`);
  const pubsubAgent = serviceAccount(`service-${projectNumber}@gcp-sa-pubsub.iam.gserviceaccount.com`);
  const rulesAgent = serviceAccount(`service-${projectNumber}@gcp-sa-firebasestorage.iam.gserviceaccount.com`);
  const eventarcGrant = {
    role: 'roles/eventarc.serviceAgent',
    member: serviceAccount(`service-${projectNumber}@gcp-sa-eventarc.iam.gserviceaccount.com`),
  };
  // Google gives the compute account Editor when the Compute API is turned on.
  // COMPUTE_ROLES and the bindings below cover what the runtime calls, so the
  // write that adds them removes that grant, also in a retry: the run that
  // made the project can fail before this step. stepProject accepts only a
  // project made for this request.
  const revoke = [{ role: 'roles/editor', member: serviceAccount(compute) }];
  const viewers = await supportViewers(ctx);
  const support = supportAdminEmails(ctx).filter((email) => !viewers.includes(email));
  const readJson = { options: { requestedPolicyVersion: 3 } };
  const changed = await grant(ctx, 'project roles', projectResource(ctx), [
    ...[...DEPLOY_ROLES, `projects/${projectId}/roles/${INVOKER_ROLE}`].map((name) => ({ role: name, member: deployMember })),
    ...COMPUTE_ROLES.map((role) => ({ role, member: serviceAccount(compute) })),
    ...support.map((email) => ({ role: 'roles/editor', member: `user:${email}` })),
    { role: 'roles/pubsub.publisher', member: storageAgent },
    { role: 'roles/iam.serviceAccountTokenCreator', member: pubsubAgent },
    { role: 'roles/firebaserules.firestoreServiceAgent', member: rulesAgent },
    eventarcGrant,
  ], {
    readJson,
    agents: {
      [storageAgent]: 'storage.googleapis.com',
      [pubsubAgent]: 'pubsub.googleapis.com',
      [rulesAgent]: 'firebasestorage.googleapis.com',
      [eventarcGrant.member]: 'eventarc.googleapis.com',
    },
    revoke,
  });
  if (changed > 0) {
    await requirePolicyGrants(ctx, 'Eventarc service agent role', projectResource(ctx), [eventarcGrant], { readJson });
    notes.push(`changed ${changed} project role bindings`);
  }

  // Both function generations use the compute runtime account.
  const actAs = [{ role: 'roles/iam.serviceAccountUser', member: deployMember }];
  if (await grant(ctx, 'act as the compute account', accountResource(ctx, compute), actAs)) notes.push('let deploy act as the compute account');
  // firebase-tools checkServiceAccountIam also requires appspot actAs before every Functions deploy.
  const appspot = `${projectId}@appspot.gserviceaccount.com`;
  if (await google(ctx, 'read the appspot account', accountResource(ctx, appspot), { allow: [404] })) {
    if (await grant(ctx, 'act as the appspot account', accountResource(ctx, appspot), actAs)) notes.push('let deploy act as the appspot account');
  } else {
    notes.push('no appspot account yet');
  }
  // The runtime and CCM support use this existing signer for Firebase tokens.
  if (await grant(ctx, 'compute token signing', accountResource(ctx, compute), [
    { role: 'roles/iam.serviceAccountTokenCreator', member: serviceAccount(compute) },
    ...support.map((email) => ({ role: 'roles/iam.serviceAccountTokenCreator', member: `user:${email}` })),
    ...supportSigners(ctx).map((member) => ({ role: 'roles/iam.serviceAccountTokenCreator', member })),
  ])) notes.push('let compute and CCM support sign tokens');

  for (const { role } of await grantProjectOwners(ctx)) notes.push(`an operator holds ${role}`);

  await identityPool(ctx, notes);

  // firebase deploy stops without this policy, and the deploy account cannot
  // set it. Set before the first deploy, and repaired if it is missing.
  const repositories = `${ARTIFACTS}/projects/${projectId}/locations/${region}/repositories`;
  const cleanupPolicies = {
    [CLEANUP_POLICY]: { id: CLEANUP_POLICY, action: 'DELETE', condition: { tagState: 'ANY', olderThan: CLEANUP_OLDER_THAN } },
  };
  const repository = await google(ctx, 'read the image repository', `${repositories}/${ARTIFACT_REPOSITORY}`, { allow: [404] });
  if (!repository) {
    const op = await google(ctx, 'create the image repository', `${repositories}?repositoryId=${ARTIFACT_REPOSITORY}`, {
      method: 'POST',
      json: { format: 'DOCKER', cleanupPolicies, cleanupPolicyDryRun: false },
    });
    await finish(ctx, 'create the image repository', ARTIFACTS, op);
    notes.push('created the image repository');
  } else if (repository.cleanupPolicies?.[CLEANUP_POLICY]?.condition?.olderThan !== CLEANUP_OLDER_THAN) {
    await google(ctx, 'set the image cleanup', `${repositories}/${ARTIFACT_REPOSITORY}?updateMask=cleanupPolicies,cleanupPolicyDryRun`, {
      method: 'PATCH',
      json: { cleanupPolicies: { ...repository.cleanupPolicies, ...cleanupPolicies }, cleanupPolicyDryRun: false },
    });
    notes.push('set the image cleanup');
  }
  if (await setAddressLogRule(ctx)) notes.push('kept private addresses out of the request log');
  return summary(notes);
}

/**
 * Each client project gets its own pool. A provider's condition names one
 * environment, so a shared provider could serve only one client.
 */
async function identityPool(ctx, notes) {
  const { projectId, projectNumber, settings, deps: { env } } = ctx;
  const repository = env.GITHUB_REPOSITORY;
  const pools = `${IAM}/projects/${projectId}/locations/global/workloadIdentityPools`;
  const pool = `${pools}/${POOL}`;
  if (!(await google(ctx, 'read the identity pool', pool, { allow: [404] }))) {
    await createAndRead(async () => {
      const op = await google(ctx, 'create the identity pool', `${pools}?workloadIdentityPoolId=${POOL}`, {
        method: 'POST',
        json: { displayName: 'GitHub Actions' },
      });
      await finish(ctx, 'create the identity pool', IAM, op);
    }, () => google(ctx, 'confirm the identity pool', pool, { visibleAfterCreate: true }));
    notes.push('created the identity pool');
  }
  const providers = `${pools}/${POOL}/providers`;
  const attributeCondition = [
    `assertion.repository_owner_id == '${env.GITHUB_REPOSITORY_OWNER_ID}'`,
    `assertion.repository_id == '${env.GITHUB_REPOSITORY_ID}'`,
    "assertion.ref == 'refs/heads/main'",
    `assertion.environment == '${settings.environment}'`,
    `assertion.workflow_ref == '${repository}/.github/workflows/deploy.yml@refs/heads/main'`,
  ].join(' && ');
  const body = {
    displayName: 'GitHub OIDC',
    attributeMapping: WIF_MAPPING,
    attributeCondition,
    oidc: { issuerUri: 'https://token.actions.githubusercontent.com' },
  };
  const provider = await google(ctx, 'read the identity provider', `${providers}/${PROVIDER}`, { allow: [404] });
  if (!provider) {
    const op = await google(ctx, 'create the identity provider', `${providers}?workloadIdentityPoolProviderId=${PROVIDER}`, { method: 'POST', json: body });
    await finish(ctx, 'create the identity provider', IAM, op);
    notes.push('created the identity provider');
  } else if (provider.attributeCondition !== attributeCondition) {
    const op = await google(ctx, 'correct the identity provider', `${providers}/${PROVIDER}?updateMask=attributeCondition,attributeMapping`, { method: 'PATCH', json: body });
    await finish(ctx, 'correct the identity provider', IAM, op);
    notes.push('corrected the identity provider');
  }
  ctx.wifProvider = `projects/${projectNumber}/locations/global/workloadIdentityPools/${POOL}/providers/${PROVIDER}`;
  const member = `principalSet://iam.googleapis.com/projects/${projectNumber}/locations/global/workloadIdentityPools/${POOL}/attribute.repository_and_ref/${repository}#refs/heads/main`;
  if (await grant(ctx, 'deploy identity binding', accountResource(ctx, ctx.deployEmail), [{ role: 'roles/iam.workloadIdentityUser', member }])) {
    notes.push('bound the deploy identity');
  }
}

/** The DNS records a custom domain wants, including its certificate proofs. */
function desiredRecords(custom) {
  const groups = [...(custom.requiredDnsUpdates?.desired || []), ...(custom.cert?.verification?.dns?.desired || [])];
  return groups.flatMap((group) => group.records || []);
}

function requiredRecords(custom) {
  return desiredRecords(custom)
    .filter(({ requiredAction }) => requiredAction === 'ADD')
    .map(({ type, domainName: name, rdata: content }) => ({ type, name, content }));
}

function hostingCanServe(custom) {
  return custom?.hostState === 'HOST_ACTIVE' && custom.ownershipState === 'OWNERSHIP_ACTIVE'
    && ['CERT_ACTIVE', 'CERT_PROPAGATING'].includes(custom.cert?.state);
}

/** Test TLS on an isolated cache key after Hosting attaches the name. */
async function servesHttps(ctx) {
  try {
    const url = `https://${ctx.domain}/.well-known/eventrunner-build-probe?check=${ctx.deps.now()}`;
    await ctx.deps.fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(HTTPS_PROBE_MS) });
    if (!ctx.hostingHttpsObserved) {
      logHosting(ctx, 'first valid HTTPS response');
      ctx.hostingHttpsObserved = true;
    }
    return true;
  } catch {
    return false;
  }
}

function customDomains(ctx) {
  return `${HOSTING}/projects/${ctx.projectId}/sites/${ctx.site}/customDomains`;
}

function logHosting(ctx, message) {
  ctx.deps.log.log(`provision-client: Hosting ${new Date(ctx.deps.now()).toISOString()} ${message}`);
}

async function readWebAddress(ctx) {
  const pending = ctx.resources.pendingHostingDns;
  if (pending?.operation) {
    const operation = await google(ctx, 'check the custom domain request', `${HOSTING}/${pending.operation}`, { allow: [404] });
    if (!operation || operation.done) await settleWebAddressRequest(ctx, operation);
  }
  const custom = await google(ctx, 'read the web address', `${customDomains(ctx)}/${ctx.domain}`, { allow: [404] });
  if (!custom) return null;
  const observations = {
    'DNS checkTime': custom.requiredDnsUpdates?.checkTime,
    'certificate DNS checkTime': custom.cert?.verification?.dns?.checkTime,
    'certificate HTTP checkTime': custom.cert?.verification?.http?.lastCheckTime,
    'certificate state': custom.cert?.state,
    'certificate createTime': custom.cert?.createTime,
  };
  for (const [name, value] of Object.entries(observations)) {
    if (value && value !== ctx.hostingObservations?.[name]) logHosting(ctx, `${name} ${value}`);
  }
  ctx.hostingObservations = observations;
  if (ctx.resources.pendingHostingDns && (custom.hostState === 'HOST_CONFLICT' || custom.ownershipState === 'OWNERSHIP_CONFLICT')) {
    await refuseWebAddress(ctx, new Error('Firebase Hosting reports a conflict for the web address'));
  }
  return custom;
}

async function writeVerificationRecords(ctx, custom, notes = []) {
  const records = desiredRecords(custom);
  const challengeName = acmeChallengeName(ctx);
  const desiredChallengeValues = new Set(records
    .filter(({ type, domainName, requiredAction }) => type === 'TXT' && requiredAction !== 'REMOVE'
      && domainName.replace(/\.$/, '').toLowerCase() === challengeName)
    .map(({ rdata }) => plainContent({ content: rdata })));
  // The site's own name uses an A and TXT pair so it can also carry an MX record.
  const required = requiredRecords(custom).filter(({ type, name }) => type !== 'CNAME' || name.replace(/\.$/, '').toLowerCase() !== ctx.domain);
  for (const record of required) {
    if (await dnsRecord(ctx, record, desiredChallengeValues)) {
      notes.push(`wrote ${record.type} ${record.name}`);
      logHosting(ctx, `wrote ${record.type} verification record`);
    }
  }
  await waitForAuthoritativeDns(ctx, required);
}

async function undoPendingHostingDns(ctx) {
  const { ids } = ctx.resources.pendingHostingDns;
  const owned = ctx.resources.dnsRecords.filter(({ id }) => ids.includes(id));
  const names = [ctx.domain, acmeChallengeName(ctx)].filter((name) => owned.some((record) => record.name === name));
  const live = (await Promise.all(names.map((name) => hostRecords(ctx, name)))).flat();
  for (const record of live) {
    if (!owned.some(({ id, type, name, content }) => id === record.id && name === record.name && type === record.type && plainContent(record) === content)) continue;
    const result = await call(ctx, `dns: remove unclaimed ${record.type} record`, `${zoneRecords(ctx)}/${encodeURIComponent(record.id)}`, {
      method: 'DELETE', headers: zoneHeaders(ctx), allow: [404],
    });
    if (result?.success === false) throw new Error('dns: the unclaimed record could not be removed');
  }
  await rememberResources(ctx, { dnsRecords: ctx.resources.dnsRecords.filter(({ id }) => !ids.includes(id)), pendingHostingDns: null });
}

async function refuseWebAddress(ctx, error) {
  ctx.webAddressRefusal = error;
  try {
    if (ctx.resources.pendingHostingDns) await undoPendingHostingDns(ctx);
  } catch (cleanup) {
    if (cleanup instanceof ProvisionWorkRequired) throw cleanup;
    throw Object.assign(new Error(`${error.message}. DNS cleanup failed: ${cleanup.message}`), {
      needsHelp: error.needsHelp, reason: error.reason,
    });
  }
  throw error;
}

async function settleWebAddressRequest(ctx, operation) {
  if (operation?.error) {
    await refuseWebAddress(ctx, new Error(`add the web address: ${String(operation.error.message).slice(0, 300)}`));
  }
  const pending = ctx.resources.pendingHostingDns;
  if (pending.operation) await rememberResources(ctx, { pendingHostingDns: { ids: pending.ids } });
}

async function requestWebAddress(ctx) {
  let operation;
  try {
    logHosting(ctx, 'requested the custom domain');
    operation = await google(ctx, 'add the web address', `${customDomains(ctx)}?customDomainId=${ctx.domain}`, { method: 'POST', json: {} });
  } catch (error) {
    const refused = error.reason === 'capacity' || (error.status >= 400 && error.status < 500 && !transientStatus(error.status));
    if (refused && ctx.resources.pendingHostingDns) await refuseWebAddress(ctx, error);
    throw error;
  }
  const pending = ctx.resources.pendingHostingDns;
  if (!pending) return;
  if (operation.done) await settleWebAddressRequest(ctx, operation);
  else if (operation.name) await rememberResources(ctx, { pendingHostingDns: { ...pending, operation: operation.name } });
}

/** ADR §6.3: start custom-domain setup as soon as the Hosting site exists. */
async function stepWebAddress(ctx) {
  const notes = [];
  await recoverAcmePlaceholder(ctx);
  const existing = await hostRecords(ctx);
  const unusedName = existing.length === 0;
  const challenge = acmeChallengeName(ctx);
  const address = hostingRecords(ctx);
  const saved = ctx.resources.dnsRecords || [];
  const savedHostingDns = saved.some(({ type, name }) => (type === 'TXT' && name === challenge)
    || (name === ctx.domain && (type === 'A' || type === 'TXT')));
  if (unusedName) {
    // A resolver can cache a missing name before Hosting sees the new records.
    const previous = await hostRecords(ctx, challenge);
    const placeholder = previous.length ? [] : [{ type: 'TXT', name: challenge, content: acmePlaceholder(ctx), ttl: 60 }];
    const written = await swapRecords(ctx, [], [...address, ...placeholder], { beforeHostingRequest: true });
    for (const record of written) {
      logHosting(ctx, record.name === challenge ? 'wrote certificate TXT placeholder before requesting the domain' : `wrote ${record.type} address record before requesting the domain`);
    }
    notes.push('pointed the web address at Hosting');
    await waitForAuthoritativeDns(ctx, [...written, ...previous.filter(({ type }) => type === 'TXT' || type === 'CNAME')]);
  } else if (ctx.resources.pendingHostingDns || savedHostingDns) {
    // Resume the publication wait for records the last run saved. The live
    // values also let Hosting report a conflict if an operator changed them.
    const proofs = (await hostRecords(ctx, challenge)).filter(({ type }) => type === 'TXT' || type === 'CNAME');
    const configuredAddress = existing.filter((row) => !row.proxied && address.some(({ type, content }) => row.type === type && plainContent(row) === content));
    await waitForAuthoritativeDns(ctx, [...configuredAddress, ...proofs]);
  }
  let custom = await readWebAddress(ctx);
  if (!custom && !ctx.resources.pendingHostingDns?.operation) {
    await requestWebAddress(ctx);
    notes.push('added the web address');
  }
  if (!unusedName && await pointAtHosting(ctx)) notes.push('pointed the web address at Hosting');
  custom ??= await readWebAddress(ctx);
  if (custom) await writeVerificationRecords(ctx, custom, notes);
  return summary(notes);
}

/** Wait for the custom address before the public site check. */
async function stepCertificate(ctx) {
  if (ctx.webAddressRefusal) await refuseWebAddress(ctx, ctx.webAddressRefusal);
  const notes = [];
  let custom;
  for (let poll = 0; poll < CERT_POLLS; poll += 1) {
    custom = await readWebAddress(ctx);
    if (custom) {
      await writeVerificationRecords(ctx, custom, notes);
      const certificate = custom.cert?.state;
      if (hostingCanServe(custom)) {
        // Hosting can report this for an hour or more after it serves the certificate, while the site has no release.
        if (certificate === 'CERT_ACTIVE' || await servesHttps(ctx)) {
          if (ctx.resources.pendingHostingDns) await rememberResources(ctx, { pendingHostingDns: null });
          if (certificate === 'CERT_PROPAGATING') notes.push('the certificate is being served');
          return summary(notes);
        }
      }
    }
    requireProvisionWork(ctx);
    await ctx.deps.sleep(CERT_WAIT_MS);
  }
  const detail = `host ${custom?.hostState || 'unknown'}, ownership ${custom?.ownershipState || 'unknown'}, certificate ${custom?.cert?.state || 'unknown'}`;
  if (['HOST_ACTIVE', 'HOST_UNHOSTED'].includes(custom?.hostState)
    && ['OWNERSHIP_ACTIVE', 'OWNERSHIP_MISSING', 'OWNERSHIP_PENDING'].includes(custom?.ownershipState)
    && !custom?.issues?.length
    && ['CERT_PREPARING', 'CERT_VALIDATING', 'CERT_PROPAGATING', 'CERT_ACTIVE'].includes(custom?.cert?.state)) {
    throw new WebAddressWaiting(`the web address is still being set up (${detail}). Check again later.`);
  }
  throw new Error(`the certificate is not active yet (${detail}). Retry the build later.`);
}

/** ADR §6.4: emailed sign-in codes work from these addresses. */
async function stepSignIn(ctx) {
  const url = `${IDENTITY}/admin/v2/projects/${ctx.projectId}/config`;
  const config = await google(ctx, 'read sign-in', url);
  const have = config.authorizedDomains || [];
  const want = [ctx.domain, `${ctx.site}.web.app`, `${ctx.site}.firebaseapp.com`];
  const missing = want.filter((domain) => !have.includes(domain));
  if (missing.length === 0) return summary([]);
  const updated = await createAndRead(
    () => google(ctx, 'write sign-in', `${url}?updateMask=authorizedDomains`, { method: 'PATCH', json: { authorizedDomains: [...have, ...missing] } }),
    () => google(ctx, 'confirm sign-in addresses', url),
  );
  if (!want.every((domain) => updated.authorizedDomains?.includes(domain))) throw new Error('sign-in addresses could not be confirmed');
  return `added ${missing.join(', ')}`;
}

function postmarkAccount(ctx, label, pathAndQuery, options = {}) {
  return call(ctx, label, `${POSTMARK}${pathAndQuery}`, {
    ...options,
    headers: { Accept: 'application/json', 'X-Postmark-Account-Token': ctx.deps.env.POSTMARK_ACCOUNT_TOKEN },
  });
}

function postmarkServer(ctx, token, label, pathAndQuery, options = {}) {
  return call(ctx, label, `${POSTMARK}${pathAndQuery}`, {
    ...options,
    headers: { Accept: 'application/json', 'X-Postmark-Server-Token': token },
  });
}

/** ADR §6.5: the mail server, its streams, and the sender domain. */
async function stepEmail(ctx) {
  const { domain, settings: { environment } } = ctx;
  const notes = [];
  if (await dnsRecord(ctx, { type: 'TXT', name: `_dmarc.${domain}`, content: 'v=DMARC1; p=none; rua=mailto:info@eventrunner.org' })) {
    notes.push('wrote the DMARC monitoring policy');
  }
  const query = new URLSearchParams({ count: '500', offset: '0', name: environment });
  const readServer = async () => {
    const servers = await postmarkAccount(ctx, 'read the mail servers', `/servers?${query}`);
    return (servers.Servers || []).find((item) => item.Name === environment);
  };
  let server = await readServer();
  if (!server) {
    server = await createAndRead(
      () => postmarkAccount(ctx, 'create the mail server', '/servers', {
        method: 'POST', json: { Name: environment, TrackLinks: 'None', TrackOpens: false },
      }),
      readServer,
    );
    if (!server?.ID) throw Object.assign(new Error('the mail server could not be confirmed'), { needsHelp: true });
    notes.push('created the mail server');
  }
  await rememberResources(ctx, { postmarkServerId: server.ID });
  const serverToken = server.ApiTokens?.[0];
  if (!serverToken) throw new Error('the mail server answer held no token');
  if (await putClientSecret(ctx, 'EMAIL_PROVIDER_API_KEY', serverToken)) notes.push('stored the mail token');

  let basicAuth = await ctx.clientSecrets.readSecret('EMAIL_WEBHOOK_BASIC_AUTH');
  if (!basicAuth) {
    basicAuth = `${ctx.projectId}:${randomBytes(20).toString('hex')}`;
    notes.push('made the mail webhook password');
  }
  await putClientSecret(ctx, 'EMAIL_WEBHOOK_BASIC_AUTH', basicAuth);

  const readStreams = () => postmarkServer(ctx, serverToken, 'read the mail streams', '/message-streams?MessageStreamType=All');
  const hasAnnouncementStream = (streams) => (streams.MessageStreams || []).some((stream) => stream.ID === ANNOUNCEMENT_STREAM);
  if (!hasAnnouncementStream(await readStreams())) {
    const streams = await createAndRead(
      () => postmarkServer(ctx, serverToken, 'create the announcement stream', '/message-streams', {
        method: 'POST',
        json: {
          ID: ANNOUNCEMENT_STREAM,
          Name: 'Announcements',
          MessageStreamType: 'Broadcasts',
          SubscriptionManagementConfiguration: { UnsubscribeHandlingType: 'Postmark' },
        },
      }),
      readStreams,
    );
    if (!hasAnnouncementStream(streams)) throw Object.assign(new Error('the announcement stream could not be confirmed'), { needsHelp: true });
    notes.push('created the announcement stream');
  }
  const readDomainId = async () => {
    const domains = await postmarkAccount(ctx, 'read the sender domains', '/domains?count=500&offset=0');
    return (domains.Domains || []).find((item) => item.Name === domain)?.ID;
  };
  let id = await readDomainId();
  if (!id) {
    id = await createAndRead(
      () => postmarkAccount(ctx, 'add the sender domain', '/domains', {
        method: 'POST', json: { Name: domain, ReturnPathDomain: `pm-bounces.${domain}` },
      }),
      readDomainId,
    );
    if (!id) throw Object.assign(new Error('the sender domain could not be confirmed'), { needsHelp: true });
    notes.push('added the sender domain');
  }
  await rememberResources(ctx, { postmarkDomainId: id });
  for (let poll = 0; poll < POSTMARK_POLLS; poll += 1) {
    const detail = await postmarkAccount(ctx, 'read the sender domain', `/domains/${id}`);
    if (detail.DKIMVerified && detail.ReturnPathDomainVerified) return summary(notes);
    const dkimHost = detail.DKIMPendingHost || detail.DKIMHost;
    const dkimValue = detail.DKIMPendingTextValue || detail.DKIMTextValue;
    const dkimRecord = dkimHost && dkimValue ? [{ type: 'TXT', name: dkimHost, content: dkimValue }] : [];
    const returnPathRecord = { type: 'CNAME', name: detail.ReturnPathDomain, content: detail.ReturnPathDomainCNAMEValue };
    if (dkimRecord.length && await dnsRecord(ctx, dkimRecord[0])) notes.push('wrote the DKIM record');
    if (await dnsRecord(ctx, returnPathRecord)) notes.push('wrote the return-path record');
    await waitForAuthoritativeDns(ctx, [...dkimRecord, returnPathRecord]);
    const dkim = await postmarkAccount(ctx, 'check DKIM', `/domains/${id}/verifyDkim`, { method: 'PUT' });
    const returnPath = await postmarkAccount(ctx, 'check the return path', `/domains/${id}/verifyReturnPath`, { method: 'PUT' });
    if (dkim.DKIMVerified && returnPath.ReturnPathDomainVerified) return summary(notes);
    if (poll + 1 < POSTMARK_POLLS) await ctx.deps.sleep(POSTMARK_INITIAL_WAITS[poll] ?? MINUTE);
  }
  throw new Error(`the mail service has not verified ${domain} yet. Retry the build later.`);
}

/**
 * ADR §6.5: Postmark tests a webhook's address when it is created, and saves
 * nothing if the address does not answer, so this waits for the deploy.
 */
async function stepMailWebhooks(ctx) {
  const notes = [];
  const serverToken = await ctx.clientSecrets.readSecret('EMAIL_PROVIDER_API_KEY');
  const basicAuth = await ctx.clientSecrets.readSecret('EMAIL_WEBHOOK_BASIC_AUTH');
  if (!serverToken || !basicAuth) throw new Error('the mail secrets are missing');
  const separator = basicAuth.indexOf(':');
  if (separator <= 0 || separator === basicAuth.length - 1) throw new Error('the mail webhook auth needs a username and password');
  const url = functionUrl(ctx, 'emailDeliveryWebhook');
  const { host, pathname } = new URL(url);
  for (const [stream, subscription] of [[TRANSACTIONAL_STREAM, false], [ANNOUNCEMENT_STREAM, true]]) {
    const desired = {
      Url: url,
      HttpAuth: { Username: basicAuth.slice(0, separator), Password: basicAuth.slice(separator + 1) },
      Triggers: {
        Open: { Enabled: false },
        Click: { Enabled: false },
        Delivery: { Enabled: true },
        Bounce: { Enabled: true, IncludeContent: false },
        SpamComplaint: { Enabled: true, IncludeContent: false },
        SubscriptionChange: { Enabled: subscription },
      },
    };
    // Provider failure bodies can echo webhook credentials or endpoint responses.
    const hooks = await postmarkServer(ctx, serverToken, 'read the mail webhooks', `/webhooks?MessageStream=${stream}`, { quiet: true });
    const matching = (hooks.Webhooks || []).filter((hook) => {
      const existing = new URL(hook.Url);
      return existing.host === host && existing.pathname === pathname;
    });
    if (matching.length === 0) {
      await postmarkServer(ctx, serverToken, 'create the mail webhook', '/webhooks', {
        method: 'POST', json: { ...desired, MessageStream: stream }, quiet: true,
      });
      notes.push(`added the ${stream} webhook`);
    }
    for (const hook of matching) {
      const correct = hook.Url === desired.Url
        && hook.HttpAuth?.Username === desired.HttpAuth.Username
        && hook.HttpAuth?.Password === desired.HttpAuth.Password
        && Object.entries(desired.Triggers).every(([trigger, settings]) => (
          Object.entries(settings).every(([key, value]) => hook.Triggers?.[trigger]?.[key] === value)
        ));
      if (correct) continue;
      if (!Number.isSafeInteger(hook.ID) || hook.ID <= 0) throw new Error('the mail webhook has no valid provider ID');
      await postmarkServer(ctx, serverToken, 'update the mail webhook', `/webhooks/${hook.ID}`, {
        method: 'PUT', quiet: true,
        json: { ...desired, ...(Array.isArray(hook.HttpHeaders) ? { HttpHeaders: hook.HttpHeaders } : {}) },
      });
      notes.push(`updated the ${stream} webhook`);
    }
  }
  try {
    if (await receiveMail(ctx, { serverToken, basicAuth })) notes.push(`turned on mail to ${senderAddress(ctx.name)}`);
    await rememberResources(ctx, { mailReceiving: 'done' });
  } catch (err) {
    if (err instanceof ProvisionWorkRequired) throw err;
    // The site works without it, and the forms keep refusing the address.
    await rememberResources(ctx, { mailReceiving: 'failed' });
    ctx.deps.log.error('provision-client: the site address receives no mail:', err.message);
    await notifyBuildOperator(ctx, 'mail-not-receiving', { failedStep: 'mail-webhooks', problem: err.message });
    notes.push('the site address receives no mail yet');
  }
  return summary(notes);
}

function ticketing(ctx, choice, connection = {}) {
  if (choice === 'stripe') {
    return {
      EVENT_TICKETING_PROVIDER: 'stripe',
      EVENT_TICKETING_EVENT_ID: ctx.name,
      EVENT_STRIPE_ACCOUNT_ID: connection.accountId,
      EVENT_STRIPE_MODE: connection.livemode === false ? 'test' : 'live',
    };
  }
  if (choice === 'eventbrite') {
    return { EVENT_TICKETING_PROVIDER: choice, EVENT_TICKETING_EVENT_ID: String(connection.event?.id ?? '') };
  }
  // An imported ticket keeps this ID, and limits on what a ticket opens need it.
  // It is the ID that Stripe tickets get, so it stays the same after a change to Stripe.
  if (choice === 'spreadsheet') return { EVENT_TICKETING_PROVIDER: 'manual', EVENT_TICKETING_EVENT_ID: ctx.name };
  return { EVENT_TICKETING_PROVIDER: 'none' };
}

/** The connection without its token, which may already have left the console. */
async function readConnectionDetails(ctx, provider) {
  const accounts = await ctx.deps.db.collection(ACCOUNT_COLLECTION).doc(ctx.appId).get();
  const account = accounts.exists ? accounts.data()[provider] : null;
  const connection = liveConnection(ctx.app.connections, provider);
  return connection && account ? { ...connection, ...account } : null;
}

/** A client may have removed the app. Status only: this is the client's account. */
async function testToken(ctx, choice, token, connection) {
  const headers = { Authorization: `Bearer ${token}` };
  const name = PROVIDER_NAMES[choice];
  try {
    if (choice === 'stripe') {
      const account = await call(ctx, `the ${name} token`, `${STRIPE}/account`, { headers, quiet: true });
      if (account.id !== connection.accountId) throw new ConsoleError(409, 'connection-needed', `the ${name} token is for another account`);
    } else {
      await call(ctx, `the ${name} token`, `${EVENTBRITE}/users/me/`, { headers, quiet: true });
      const event = await call(ctx, `the ${name} event`, `${EVENTBRITE}/events/${encodeURIComponent(connection.event.id)}/`, { headers, allow: [404], quiet: true });
      if (!event) throw new ConsoleError(409, 'connection-needed', `the selected ${name} event is unavailable`);
    }
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      throw new ConsoleError(409, 'connection-needed', `${err.message}. The client must connect the ${name} account again.`);
    }
    throw err;
  }
}

/** Direct test accounts own their endpoints and signing secrets. */
async function stripeEndpoint(ctx, token, notes) {
  // Webhook payloads must use the same version as the receiving SDK.
  const apiVersion = require('stripe').API_VERSION;
  const headers = { Authorization: `Bearer ${token}` };
  const url = functionUrl(ctx, 'ticketingWebhook');
  const listed = await call(ctx, 'read the payment webhooks', `${STRIPE}/webhook_endpoints?limit=100`, { headers, quiet: true });
  const existing = (listed.data || []).filter((endpoint) => endpoint.url === url);
  const secret = await ctx.clientSecrets.readSecret(WEBHOOK_SECRET);
  // Stripe shows a signing secret once, so only the endpoint recorded with it is known to match.
  const good = secret && existing.find((endpoint) => (
    endpoint.id === ctx.stripeEndpointId && endpoint.status === 'enabled' && endpoint.api_version === apiVersion &&
    WEBHOOK_EVENTS.every((type) => endpoint.enabled_events?.includes(type))
  ));
  const owner = 'account';
  if (good) {
    if (ctx.stripeEndpointOwner !== owner) {
      requireProvisionWork(ctx);
      ctx.stripeEndpointOwner = owner;
      await ctx.recordRef.update({ stripeEndpointOwner: owner });
    }
    await putClientSecret(ctx, WEBHOOK_SECRET, secret);
    return;
  }
  for (const endpoint of existing) {
    await call(ctx, 'remove the payment webhook', `${STRIPE}/webhook_endpoints/${endpoint.id}`, { method: 'DELETE', headers, quiet: true });
  }
  const form = new URLSearchParams({ url, api_version: apiVersion });
  for (const type of WEBHOOK_EVENTS) form.append('enabled_events[]', type);
  const created = await call(ctx, 'create the payment webhook', `${STRIPE}/webhook_endpoints`, { method: 'POST', headers, form, quiet: true });
  ctx.stripeEndpointOwner = owner;
  // Cleanup must use the credential that owns the endpoint.
  await ctx.recordRef.update({ stripeEndpointOwner: owner });
  if (!created.secret) throw new Error('create the payment webhook: the answer held no signing secret');
  await putClientSecret(ctx, WEBHOOK_SECRET, created.secret);
  // An endpoint id is paired only with a signing secret that saved successfully.
  ctx.stripeEndpointId = created.id;
  await ctx.recordRef.update({ stripeEndpointId: created.id });
  notes.push('created the payment webhook');
}

async function stripeRoute(ctx, connection, notes, { waiting = false } = {}) {
  const { db, consoleSecrets } = ctx.deps;
  if (!(await consoleSecrets.versionStamp(STRIPE_WEBHOOK_SECRET))) {
    throw new Error('the shared Stripe webhook signing secret is not configured in the console project');
  }
  const secret = await ctx.clientSecrets.readSecret(WEBHOOK_SECRET) || `whsec_${randomBytes(32).toString('hex')}`;
  await putClientSecret(ctx, WEBHOOK_SECRET, secret);
  const routes = await stripeRoutes({ db, appId: ctx.appId, projectId: ctx.projectId });
  if (routes.length === 1 && routes[0].id === connection.accountId && routes[0].data().region === ctx.region
      && ctx.stripeRouteAccountId === connection.accountId && await consoleSecrets.readSecret(routeSecretId(ctx.appId)) === secret) return;
  requireProvisionWork(ctx);
  await registerStripeRoute({
    db, secrets: consoleSecrets, appId: ctx.appId, projectId: ctx.projectId, region: ctx.region,
    accountId: connection.accountId, secret, recordRef: ctx.recordRef, waiting,
  });
  ctx.stripeRouteAccountId = connection.accountId;
  notes.push('registered the payment route');
}

async function clearStripeRoute(ctx) {
  // Existing non-Stripe/test builds need no new Secret Manager permissions.
  if (!ctx.stripeRouteAccountId && !(await stripeRoutes({ db: ctx.deps.db, appId: ctx.appId, projectId: ctx.projectId })).length) return;
  requireProvisionWork(ctx);
  await deleteStripeRoutes({ db: ctx.deps.db, secrets: ctx.deps.consoleSecrets, appId: ctx.appId, projectId: ctx.projectId });
  if (ctx.stripeRouteAccountId) {
    ctx.stripeRouteAccountId = null;
    await ctx.recordRef.update({ stripeRouteAccountId: null });
  }
}

/**
 * A deployed function keeps the secret version and the variables it was
 * deployed with, so a deploy from before these details changed no longer
 * counts (`deploy`). This compares with the record, not with what this run
 * moved, so a run that stopped straight after the move still notes it. The
 * details hold no secret value, so they are stored as they are.
 */
async function noteTicketDetails(ctx, details) {
  const key = JSON.stringify(details);
  if (ctx.ticketsKey === key) return;
  requireProvisionWork(ctx);
  ctx.ticketsKey = key;
  ctx.ticketsChangedAt = new Date(ctx.deps.now());
  await ctx.recordRef.update({ ticketsKey: key, ticketsChangedAt: ctx.ticketsChangedAt });
}

/**
 * ADR §6.6: test the chosen account's token, move it to the client project,
 * delete the console's copies and any leftover. The token is read from the
 * console first, so a rerun after the move finds it in the client project.
 */
async function stepTickets(ctx) {
  const { appId, frozen, testMode, clientSecrets, deps: { consoleSecrets } } = ctx;
  const choice = frozen.tickets?.choice;
  const notes = [];
  if (!PROVIDERS.includes(choice) && !['spreadsheet', 'none'].includes(choice)) throw new Error('the request has no ticket choice');
  if (choice !== 'stripe') await clearStripeRoute(ctx);
  for (const provider of PROVIDERS) {
    if (provider === choice) continue;
    if (ctx.readback && !(await consoleSecrets.versionStamp(connectionSecretId(appId, provider)))) continue;
    requireProvisionWork(ctx);
    await deleteStoredConnection({ secrets: consoleSecrets }, appId, provider);
  }
  if (choice === 'spreadsheet' || choice === 'none') {
    ctx.ticketVars = ticketing(ctx, choice);
    return 'no account to move';
  }
  const name = PROVIDER_NAMES[choice];
  const connection = await readConnectionDetails(ctx, choice);
  if (!connection) throw new ConsoleError(409, 'connection-needed', `the ${name} connection is gone. The client must connect the account again.`);
  if (choice === 'eventbrite' && !connection.event?.id) {
    throw new ConsoleError(409, 'connection-needed', 'the client must choose an Eventbrite event');
  }
  const consoleCopy = await consoleSecrets.readSecret(connectionSecretId(appId, choice));
  const token = consoleCopy || await clientSecrets.readSecret(TOKEN_SECRET);
  if (!token) throw new ConsoleError(409, 'connection-needed', `the ${name} token is gone. The client must connect the account again.`);

  const isTestToken = connection.livemode === false || /^(?:sk|rk)_test_/.test(token);
  if (isTestToken && !testMode) {
    requireProvisionWork(ctx);
    await deleteStoredConnection({ secrets: consoleSecrets }, appId, choice);
    if (!consoleCopy) await clientSecrets.deleteSecret(TOKEN_SECRET);
    throw new ConsoleError(409, 'connection-needed', `the ${name} connection is in test mode, and this is a live build. The token is deleted. The client must connect a live account.`);
  }

  await testToken(ctx, choice, token, connection);
  const liveStripe = choice === 'stripe' && connection.livemode !== false;
  // The route is the one atomic claim on a live account; a request that loses it keeps its token.
  if (liveStripe) await stripeRoute(ctx, connection, notes);
  if (await putClientSecret(ctx, TOKEN_SECRET, token)) notes.push('moved the token');
  if (consoleCopy) {
    requireProvisionWork(ctx);
    await deleteStoredConnection({ secrets: consoleSecrets }, appId, choice);
  }

  ctx.ticketVars = ticketing(ctx, choice, connection);
  ctx.ticketOrganization = connection.eventOrganizationId || null;
  if (choice === 'stripe') {
    if (!liveStripe) {
      await clearStripeRoute(ctx);
      await stripeEndpoint(ctx, token, notes);
    }
  } else if (!(await clientSecrets.readSecret(WEBHOOK_SECRET))) {
    await putClientSecret(ctx, WEBHOOK_SECRET, randomBytes(32).toString('hex'));
    notes.push('made the ticket webhook secret');
  }
  await noteTicketDetails(ctx, [choice, await clientSecrets.versionStamp(TOKEN_SECRET), await clientSecrets.versionStamp(WEBHOOK_SECRET), ctx.ticketVars, ctx.ticketOrganization]);
  ctx.ticketAccount = [choice, ctx.ticketOrganization || connection.accountId, ctx.ticketVars.EVENT_TICKETING_EVENT_ID].join(':');
  ctx.ticketConfig = {
    externalEventId: ctx.ticketVars.EVENT_TICKETING_EVENT_ID,
    ...(choice === 'stripe' ? { stripeAccountId: connection.accountId, livemode: connection.livemode !== false } : {}),
  };
  return summary(notes);
}

/** The deploy settings, including the account identifier masked through an Environment secret. */
function deployVariables(ctx) {
  const { domain, name, projectId, region, site, bucket, web } = ctx;
  const base = ctx.publicConfig || resolveEventPublicBase(null, ctx);
  const rootUrl = `https://${domain}`;
  const hostingUrl = `https://${site}.web.app`;
  return {
    [OWNER_VARIABLE]: ctx.appId,
    WIF_PROVIDER: ctx.wifProvider,
    WIF_SERVICE_ACCOUNT: ctx.deployEmail,
    EVENT_SLUG: name,
    EVENT_FIREBASE_PROJECT_ID: projectId,
    EVENT_FIREBASE_REGION: region,
    EVENT_HOSTING_SITE: site,
    EVENT_STORAGE_BUCKET: bucket,
    EVENT_EMAIL_PROVIDER: 'postmark',
    EVENT_OPERATOR_NOTIFIER: 'email',
    EVENT_APP_CHECK_ENFORCED: 'false',
    EVENT_OTP_SEND_CEILING_PER_HOUR: '500',
    EVENT_SITE_PUBLISHER_ENABLED: 'false',
    ...(ctx.resources?.httpLayout ? { EVENT_HTTP_LAYOUT: ctx.resources.httpLayout } : {}),
    ...ctx.ticketVars,
    VITE_FIREBASE_API_KEY: web.apiKey,
    VITE_FIREBASE_AUTH_DOMAIN: web.authDomain,
    VITE_FIREBASE_PROJECT_ID: web.projectId,
    VITE_FIREBASE_STORAGE_BUCKET: web.storageBucket || bucket,
    VITE_FIREBASE_MESSAGING_SENDER_ID: web.messagingSenderId,
    VITE_FIREBASE_APP_ID: web.appId,
    ...(base.mount ? mountedVariables(base, ctx.allowedOrigins, rootUrl, hostingUrl) : {
      EVENT_ALLOWED_ORIGINS: `${rootUrl},${hostingUrl}`,
      VITE_EVENT_PUBLIC_URL: base.publicBase,
      EVENT_PUBLIC_URL: base.publicBase,
    }),
  };
}

function mountedVariables(base, existingOrigins, rootUrl, hostingUrl) {
  const origins = (existingOrigins || '').split(',').map((origin) => origin.trim()).filter(Boolean);
  return {
    EVENT_ALLOWED_ORIGINS: [...new Set([...origins, rootUrl, hostingUrl, base.origin])].join(','),
    VITE_EVENT_PUBLIC_URL: base.publicBase,
    EVENT_PUBLIC_URL: base.publicBase,
  };
}

function environmentInputs(deployInputs) {
  const { EVENT_STRIPE_ACCOUNT_ID: stripeAccountId, ...variables } = deployInputs;
  return { stripeAccountId, variables };
}

/** GITHUB_TOKEN cannot manage an Environment, so use the provisioner's App. */
async function readEnvironment(ctx, environment, permissions = { administration: 'write', environments: 'write', actions: 'read' }) {
  const { env, fetch, now } = ctx.deps;
  const repository = env.GITHUB_REPOSITORY;
  const token = await installationToken({
    appId: env.PROVISIONER_APP_ID,
    installationId: env.PROVISIONER_INSTALLATION_ID,
    privateKey: env.PROVISIONER_APP_PRIVATE_KEY,
    repository,
    permissions,
    fetch,
    now,
    retry: { sleep: ctx.deps.sleep },
  });
  const headers = { ...GITHUB_HEADERS, Authorization: `Bearer ${token}` };
  const base = `${GITHUB}/repos/${repository}/environments/${encodeURIComponent(environment)}`;
  const existing = await call(ctx, 'read the Environment', base, { headers, allow: [404] });
  const stored = existing ? await readEnvironmentVariables(ctx, base, headers) : new Map();
  return { headers, base, existing, stored };
}

async function readEnvironmentVariables(ctx, base, headers) {
  const stored = new Map();
  for (let page = 1; ; page += 1) {
    const listed = await call(ctx, 'read the variables', `${base}/variables?per_page=30&page=${page}`, { headers });
    for (const variable of listed.variables || []) stored.set(variable.name, variable.value);
    if ((listed.variables || []).length < 30) break;
  }
  return stored;
}

async function writeEnvironmentVariables(ctx, { headers, base, stored }, variables) {
  let written = 0;
  for (const [name, value] of Object.entries(variables)) {
    if (stored.get(name) === value) continue;
    if (stored.has(name)) {
      await call(ctx, `update ${name}`, `${base}/variables/${name}`, { method: 'PATCH', headers, json: { name, value } });
    } else {
      await call(ctx, `create ${name}`, `${base}/variables`, { method: 'POST', headers, json: { name, value } });
    }
    written += 1;
  }
  return written;
}

/** The account identifier, masked: the deploy logs are public. @returns {Promise<boolean>} whether it was written */
async function writeStripeAccountId(ctx, { base, headers }, environment, stripeAccountId) {
  const secretUrl = `${base}/secrets/EVENT_STRIPE_ACCOUNT_ID`;
  const secret = await call(ctx, 'read the Stripe identifier metadata', secretUrl, { headers, quiet: true, allow: [404] });
  const binding = `${environment}:${stripeAccountId}`;
  // GitHub exposes secret metadata, so the private build record retains the last value written.
  if (secret && ctx.stripeEnvironmentBinding === binding) return false;
  await noteDeployInputChange(ctx);
  const sodium = require('libsodium-wrappers');
  await sodium.ready;
  const key = await call(ctx, 'read the Environment encryption key', `${base}/secrets/public-key`, { headers, quiet: true });
  const encrypted = sodium.crypto_box_seal(Buffer.from(stripeAccountId), Buffer.from(key.key, 'base64'));
  await call(ctx, 'write the Stripe account identifier', secretUrl, {
    method: 'PUT', headers, quiet: true,
    json: { key_id: key.key_id, encrypted_value: Buffer.from(encrypted).toString('base64') },
  });
  await ctx.recordRef.update({ stripeEnvironmentBinding: binding });
  return true;
}

async function stepEnvironment(ctx) {
  ctx.eventMount = (await eventMountRef(ctx.deps.db, ctx.appId).get()).data();
  const { environment } = ctx.settings;
  const env = await readEnvironment(ctx, environment);
  const { headers, base, existing, stored } = env;
  const notes = [];
  // Nothing else proves whose an unowned Environment is. The claim is written
  // before creating one, so a run lost at any point can be retried.
  const ours = stored.get(OWNER_VARIABLE) === ctx.appId
    || (existing && stored.size === 0 && (await ctx.recordRef.get()).data()?.environmentClaim === environment);
  if (existing && !ours) {
    throw new Error(`the Environment ${environment} was not made for this request`);
  }
  if (!existing) {
    requireProvisionWork(ctx);
    await ctx.recordRef.set({ environmentClaim: environment }, { merge: true });
  }
  await rememberResources(ctx, { githubEnvironment: environment });
  if (existing?.deployment_branch_policy?.custom_branch_policies !== true) {
    await call(ctx, 'create the Environment', base, {
      method: 'PUT',
      headers,
      json: { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } },
    });
    notes.push('created the Environment');
  }
  // First, and create only: when two requests race for one name, the second is refused here.
  if (!stored.has(OWNER_VARIABLE)) {
    await call(ctx, `create ${OWNER_VARIABLE}`, `${base}/variables`, { method: 'POST', headers, json: { name: OWNER_VARIABLE, value: ctx.appId } });
    stored.set(OWNER_VARIABLE, ctx.appId);
  }
  const branchRules = `${base}/deployment-branch-policies`;
  const readRules = () => call(ctx, 'read the branch rule', branchRules, { headers });
  const hasMainRule = (policies) => (policies.branch_policies || []).some((policy) => policy.name === 'main' && policy.type !== 'tag');
  if (!hasMainRule(await readRules())) {
    const policies = await createAndRead(
      () => call(ctx, 'write the branch rule', branchRules, { method: 'POST', headers, json: { name: 'main', type: 'branch' } }),
      readRules,
    );
    if (!hasMainRule(policies)) throw Object.assign(new Error('the main-only branch rule could not be confirmed'), { needsHelp: true });
    notes.push('added the main-only rule');
  }

  ctx.allowedOrigins = stored.get('EVENT_ALLOWED_ORIGINS');
  const { appId, projectId, site, domain } = ctx;
  ctx.publicConfig = resolveEventPublicBase(ctx.eventMount, {
    appId, projectId, site, domain, existingPublicUrl: stored.get('EVENT_PUBLIC_URL'),
  });
  if (ctx.readback) {
    if (ctx.publicConfig.mount && !ctx.eventMount.standalonePublicBase) requireProvisionWork(ctx);
  } else {
    await recordStandalonePublicBase(ctx.deps.db, appId, ctx.publicConfig);
  }
  ctx.vars = deployVariables(ctx);
  const { stripeAccountId, variables } = environmentInputs(ctx.vars);
  if (stripeAccountId && await writeStripeAccountId(ctx, env, environment, stripeAccountId)) notes.push('wrote the masked Stripe account identifier');
  if (Object.entries(variables).some(([name, value]) => stored.get(name) !== value)) {
    if (ctx.publicConfig.mount) ctx.mountInputsChanged = true;
    await noteDeployInputChange(ctx);
  }
  const written = await writeEnvironmentVariables(ctx, env, variables);
  if (written > 0) {
    const confirmed = await readEnvironmentVariables(ctx, base, headers);
    if (confirmed.get(OWNER_VARIABLE) !== ctx.appId || Object.entries(variables).some(([name, value]) => confirmed.get(name) !== value)) {
      throw Object.assign(new Error('the deployment settings could not be confirmed'), { needsHelp: true });
    }
    notes.push(`wrote ${written} variables`);
  }
  return summary(notes);
}

/**
 * A new address must not bring a new version of the app, and deploy.yml only
 * deploys the head of main. So the site must already run that commit. The
 * deploy's own guard checks it again, because main can move in between.
 */
async function requireLiveMain(ctx) {
  const { env } = ctx.deps;
  const headers = { ...GITHUB_HEADERS, Authorization: `Bearer ${env.GITHUB_TOKEN}` };
  const repository = env.GITHUB_REPOSITORY;
  const main = (await call(ctx, 'read the current main revision', `${GITHUB}/repos/${repository}/git/ref/heads/main`, { headers })).object?.sha;
  const live = await readLiveState({
    repository, environment: ctx.settings.environment,
    read: (path) => call(ctx, 'read the live site version', `${GITHUB}${path}`, { headers }),
  });
  if (!REVISION_RE.test(main || '') || !siteHasSHA(live, main)) {
    throw new Error(`main (${main || 'unknown'}) is not the version of this site (${live.liveSHA || 'unknown'}). Release main to the site, then run this again. Nothing was changed`);
  }
}

/** Apply the effective address for a completed event through a full deploy of the version that it runs. */
async function syncEventMount({ appId, deps }) {
  const { db, log } = deps;
  if (!APP_ID_RE.test(appId)) throw new Error('invalid application id');
  const [app, build, mount] = await Promise.all([
    db.collection('applications').doc(appId).get(),
    db.collection(BUILD_COLLECTION).doc(appId).get(),
    eventMountRef(db, appId).get(),
  ]);
  const { projectId, site, environment, domain } = build.data()?.resources || {};
  if (!CONSOLE_REQUEST_GROUPS.built.includes(app.data()?.status) || !projectId || !site || !environment || !domain) {
    throw new Error('the event must have a completed deployment');
  }
  const route = mount.data();
  if (!route) throw new Error('the event has no mount reservation');
  if (route.state !== 'published' && !route.standalonePublicBase) {
    log.log('provision-client: the event is still using its standalone settings');
    return 0;
  }
  const ctx = { appId, deps, app: app.data(), settings: { environment }, projectId, site, domain };
  const target = await readEnvironment(ctx, environment);
  const { existing, stored } = target;
  if (!existing || stored.get(OWNER_VARIABLE) !== appId || stored.get('EVENT_FIREBASE_PROJECT_ID') !== projectId
      || stored.get('EVENT_HOSTING_SITE') !== site) {
    throw new Error('the deployment environment does not match the event request, project and Hosting site');
  }
  const base = resolveEventPublicBase(route, { ...ctx, existingPublicUrl: stored.get('EVENT_PUBLIC_URL') });
  const rootUrl = `https://${domain}`;
  const variables = base.mount
    ? mountedVariables(base, stored.get('EVENT_ALLOWED_ORIGINS'), rootUrl, `https://${site}.web.app`)
    : { VITE_EVENT_PUBLIC_URL: base.publicBase, EVENT_PUBLIC_URL: base.publicBase };
  const needsDeploy = route.appliedPublicBase !== base.publicBase
    || Object.entries(variables).some(([name, value]) => stored.get(name) !== value);
  if (needsDeploy) await requireLiveMain(ctx);
  await recordStandalonePublicBase(db, appId, base);
  await writeEnvironmentVariables(ctx, target, variables);
  if (needsDeploy) await deploy(ctx, { after: deps.now(), fresh: true, sameVersion: true });
  await recordAppliedPublicBase(deps, ctx, base.publicBase);
  log.log('provision-client: event public URL applied');
  return 0;
}

async function currentProvisionRevision(ctx, headers) {
  const { env } = ctx.deps;
  if (!ctx.codeRevision) {
    const revision = REVISION_RE.test(env.GITHUB_SHA || '') ? env.GITHUB_SHA : (await call(
      ctx, 'read the current main revision', `${GITHUB}/repos/${env.GITHUB_REPOSITORY}/git/ref/heads/main`, { headers },
    )).object?.sha;
    if (!REVISION_RE.test(revision || '')) throw new Error('the current code revision could not be established');
    ctx.codeRevision = revision;
  }
  return ctx.codeRevision;
}

// The first provisioning run sets the revision that an already live site must contain.
// A newly dispatched deploy still has to contain the current run's revision.
function deploymentSource(env, previous) {
  if (previous?.deploymentSource) return previous.deploymentSource;
  const prefix = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/`;
  const originalRun = typeof previous?.runUrl === 'string' && previous.runUrl.startsWith(prefix) ? previous.runUrl.slice(prefix.length) : '';
  return /^[1-9][0-9]*$/.test(originalRun) ? { runId: originalRun } : { sha: env.GITHUB_SHA || null };
}

async function resumeDeploymentRevision(ctx, headers) {
  const { sha, runId } = ctx.deploymentSource;
  if (REVISION_RE.test(sha || '')) return sha;
  if (!runId) return currentProvisionRevision(ctx, headers);
  if (!/^[1-9][0-9]*$/.test(runId)) throw new Error('invalid original provisioning run ID');
  const repository = ctx.deps.env.GITHUB_REPOSITORY;
  const run = await call(ctx, 'read the original provisioning revision', `${GITHUB}/repos/${repository}/actions/runs/${runId}`, { headers });
  if (String(run.id) !== runId || run.head_branch !== 'main' || run.path !== '.github/workflows/provision-client.yml'
      || !REVISION_RE.test(run.head_sha || '')) throw new Error('the original provisioning revision could not be established');
  ctx.deploymentSource = { runId, sha: run.head_sha };
  await ctx.recordRef.update({ deploymentSource: ctx.deploymentSource });
  return run.head_sha;
}

async function deploymentHasRevision(ctx, run, wanted, headers) {
  const deployed = run ? sourceSHA(run) : '';
  if (!REVISION_RE.test(deployed || '')) return false;
  wanted ||= await currentProvisionRevision(ctx, headers);
  if (deployed === wanted) return true;
  const compares = ctx.revisionChecks ??= new Map();
  const range = `${wanted}...${deployed}`;
  if (!compares.has(range)) {
    const repository = ctx.deps.env.GITHUB_REPOSITORY;
    const compared = await call(ctx, 'check the deployed code revision', `${GITHUB}/repos/${repository}/compare/${range}?per_page=1`, {
      headers, allow: [404], quiet: true,
    });
    compares.set(range, ['ahead', 'identical'].includes(compared?.status));
  }
  return compares.get(range);
}

// A title can end with the site builder's run and then with the requested commit.
function matchesDeployment(name, title) {
  return Boolean(name?.startsWith(title)) && /^(?: \[build \d+\])?(?: [0-9a-f]{40})?$/.test(name.slice(title.length));
}

async function matchesLiveDeployment(ctx, run, headers) {
  if (!Number.isSafeInteger(run.id) || run.id <= 0) return false;
  if (ctx.liveDeployment?.id !== run.id || ctx.liveDeployment.attempt !== run.run_attempt) {
    const sha = await readLiveSiteSHA({
      repository: ctx.deps.env.GITHUB_REPOSITORY,
      environment: ctx.settings.environment,
      read: (path) => call(ctx, 'read the live site deployment', `${GITHUB}${path}`, { headers }),
      run,
    });
    ctx.liveDeployment = { id: run.id, attempt: run.run_attempt, sha };
  }
  return ctx.liveDeployment.sha === sourceSHA(run);
}

function deployInputsChangedAt(ctx) {
  return Math.max(...[ctx.ticketsChangedAt, ctx.deployInputsChangedAt].map(toMillis).filter(Number.isFinite));
}

/**
 * One deploy, until it succeeds. deploy.yml names each run after its client,
 * which is how a run is found again. A run that already succeeded
 * counts, a run in progress is waited for, and a failed one is run again a
 * bounded number of times, because provisioning failures are often transient.
 * Reuse checks the original build revision and any changed deploy inputs.
 * New deploys must contain the current provisioning revision.
 */
async function deploy(ctx, { after, onWait, provision = false, sameVersion = false, fresh = Boolean(ctx.publicConfig?.mount && (!ctx.resuming || ctx.mountInputsChanged)) }) {
  const { deps: { env, sleep }, settings: { environment } } = ctx;
  let waits = 0;
  const waitForDeploy = async () => {
    // Hosting still gets one check a minute while GitHub gets four.
    if (onWait && waits % BUILD_DEPLOY_CHECKS_PER_MINUTE === 0) await quietly(ctx, 'the certificate check during deploy', onWait);
    waits += 1;
    await sleep(BUILD_DEPLOY_WAIT_MS);
  };
  const applicationCreatedAt = toMillis(ctx.app.createdAt);
  if (!Number.isFinite(applicationCreatedAt)) throw new Error('the request has no valid creation time');
  const cutoff = Number.isFinite(after) ? Math.max(applicationCreatedAt, after) : applicationCreatedAt;
  // GitHub's run timestamps have second precision.
  const earliest = Math.floor(cutoff / 1000) * 1000;
  const headers = { ...GITHUB_HEADERS, Authorization: `Bearer ${env.GITHUB_TOKEN}` };
  const workflow = `${GITHUB}/repos/${env.GITHUB_REPOSITORY}/actions/workflows/deploy.yml`;
  const title = `Deploy ${environment}`;
  const runTitle = env.GITHUB_RUN_ID ? `${title} [build ${env.GITHUB_RUN_ID}]` : title;
  const failedStep = 'full-deploy';
  const progress = ctx.steps?.at(-1);
  let dispatches = 0;
  let previous = null;
  for (let poll = 0; poll < BUILD_DEPLOY_POLLS; poll += 1) {
    const listed = await call(ctx, 'read the deploy runs', `${workflow}/runs?event=workflow_dispatch&branch=main&per_page=50`, { headers });
    const resuming = ctx.resuming && !fresh && dispatches === 0;
    const wanted = resuming ? await resumeDeploymentRevision(ctx, headers) : null;
    const latest = (listed.workflow_runs || []).find(({ display_title: name }) => matchesDeployment(name, fresh ? runTitle : title)) || null;
    const createdAt = Date.parse(latest?.created_at);
    const current = Number.isFinite(createdAt) && createdAt >= earliest;
    const containsRevision = await deploymentHasRevision(ctx, latest, wanted, headers);
    // An older run at this revision can have different public URL settings.
    const counts = latest && current && containsRevision
      && (dispatches === 0 ? !fresh : latest.id !== previous);
    if (counts && latest.status !== 'completed') {
      await waitForDeploy();
    } else if (counts && latest.conclusion === 'success'
        && (!ctx.resuming || await matchesLiveDeployment(ctx, latest, headers))) {
      if (dispatches > 1 && progress) {
        await notifyBuildOperator(ctx, 'build-recovered', {
          failedStep, attempt: dispatches, attempts: DEPLOY_ATTEMPTS, runUrl: latest.html_url,
        });
      }
      return { revision: sourceSHA(latest), detail: dispatches === 0 ? summary([]) : `succeeded on try ${dispatches}` };
    } else if (dispatches > 0 && !counts) {
      await waitForDeploy();
    } else {
      if (dispatches >= DEPLOY_ATTEMPTS) {
        throw Object.assign(new Error(`the deploy failed ${dispatches} times. Last run: ${latest.html_url}`), {
          attempt: dispatches, attempts: DEPLOY_ATTEMPTS, runUrl: latest.html_url,
        });
      }
      if (dispatches > 0) {
        if (progress) {
          progress.retrying = true;
          await quietly(ctx, 'the retry progress', () => ctx.recordRef.update({ steps: ctx.steps, updatedAt: new Date(ctx.deps.now()) }));
          await notifyBuildOperator(ctx, 'build-retrying', {
            failedStep, problem: 'The previous deploy did not succeed.',
            attempt: dispatches + 1, attempts: DEPLOY_ATTEMPTS, runUrl: latest?.html_url,
          });
        }
        await sleep(DEPLOY_RETRY_WAIT_MS);
      }
      previous = latest?.id ?? null;
      await call(ctx, 'start the deploy', `${workflow}/dispatches`, {
        method: 'POST',
        headers,
        json: { ref: 'main', inputs: { client: environment, ...(env.GITHUB_RUN_ID ? { provision_run_id: env.GITHUB_RUN_ID } : {}), ...(provision ? { provision: 'true' } : {}), ...(sameVersion ? { same_version: 'true' } : {}) } },
      });
      dispatches += 1;
      await waitForDeploy();
    }
  }
  throw Object.assign(new Error('the deploy did not finish in time. Retry the build later.'), {
    attempt: dispatches || 1, attempts: DEPLOY_ATTEMPTS,
  });
}

function childEnv(ctx, extra = {}) {
  const env = { ...ctx.deps.env };
  for (const name of [...QUOTA_VARS, ...CHILD_DROPS]) delete env[name];
  return { ...env, ...ctx.vars, ...extra };
}

/** @returns {string|null} what is wrong with init-event's branding line */
function brandingProblem(output) {
  const line = output.split('\n').find((text) => /^\s*branding\/\s/.test(text));
  if (!line) return 'it printed no branding line';
  const errors = Number(line.match(/(\d+) errors/)?.[1] ?? NaN);
  if (errors === 0) return null;
  return `branding uploads failed or their result was missing (${line.trim()})`;
}

const normalizeEmails = (list) => [...new Set((Array.isArray(list) ? list : [])
  .filter((email) => typeof email === 'string')
  .map((email) => email.trim().toLowerCase()).filter(Boolean))];

/**
 * Merge the support operators in `configured` without removing client access.
 * An address that an operator made View only (`viewAccess`) stays View only.
 */
async function seedSupportAdmins(ctx, db, configured) {
  if (configured.length === 0) return false;
  const ref = db.collection('config').doc('bootstrap');
  return db.runTransaction(async (tx) => {
    const bootstrap = (await tx.get(ref)).data() || {};
    const viewers = normalizeEmails(Object.keys(bootstrap.viewAccess || {}));
    const emails = configured.filter((email) => !viewers.includes(email));
    if (emails.length === 0) return false;
    const adminEmails = [...new Set([...normalizeEmails(bootstrap.adminEmails), ...emails])];
    const supportAdminEmails = [...new Set([...normalizeEmails(bootstrap.supportAdminEmails), ...emails])];
    if (JSON.stringify(bootstrap.adminEmails) === JSON.stringify(adminEmails)
      && JSON.stringify(bootstrap.supportAdminEmails) === JSON.stringify(supportAdminEmails)) return false;
    requireProvisionWork(ctx);
    tx.set(ref, {
      ...bootstrap,
      adminEmails,
      supportAdminEmails,
      updatedAt: new Date(ctx.deps.now()),
      updatedBy: SEED_ACTOR.email,
    });
    return true;
  });
}

/**
 * The console team's Owners and Editors: the people who joined. `invited`
 * lists the addresses of pending invites, open or past their end time, that
 * nobody has accepted: they grant nothing new, and they take nothing away.
 * `ended` tells when an address accepted an invite or an Owner withdrew it,
 * which ends the access it had before that. `readAt` is from before the reads,
 * so an end during them counts as later.
 */
async function consoleTeam(db, orgId, now) {
  const readAt = now();
  // Before the team: a person who accepts between the two reads is then a member or still pending, never neither.
  const ended = await db.collection('invites').where('orgId', '==', orgId).where('status', 'in', ['accepted', 'withdrawn']).get();
  const { members, invites } = await readTeam(db, orgId, 0);
  const holding = (role) => normalizeEmails(members.filter((member) => member.role === role).map((member) => member.email));
  const owners = holding('owner');
  const editors = holding('editor').filter((email) => !owners.includes(email));
  const joined = [...owners, ...editors];
  return {
    owners,
    editors,
    invited: normalizeEmails(invites.map((invite) => invite.email)).filter((email) => !joined.includes(email)),
    ended: ended.docs.map((doc) => doc.data()).map((invite) => ({ email: invite.email, at: toMillis(invite.acceptedAt ?? invite.withdrawnAt) })),
    readAt,
  };
}

/**
 * Apply console team changes to the site's operator and staff lists (#839).
 * `consoleAdminEmails` and `consoleStaffEmails` hold what the console granted
 * at the last sync, so only console changes are applied: an address a site
 * operator changed on the Access page stays as they left it until its console
 * role changes. A person removed from the team, or whose invite was
 * withdrawn, loses both tiers.
 *
 * `consoleInvitedEmails` holds the addresses that got access from an invite
 * nobody has accepted. They keep it while the invite is pending, and are
 * listed for an operator to review. They are not among the console grants, so
 * one who accepts is added like any new teammate, and a member who was removed
 * and invited again is not held. One an operator takes off the site leaves the
 * list. So does one who accepts, or whose invite an Owner withdraws, even when
 * the team invites them again before the next sync. A record without the list
 * has them among the console grants, so its next sync moves every invited
 * address over, removes none of them, and keeps the time as
 * `consoleInvitedSince`: only a later end takes away what that sync kept.
 *
 * Support accounts are never added or removed. A change that would leave no
 * operator outside the support accounts is not written. A site's first sync
 * only records the console team: an earlier Access page removal cannot be
 * told apart from a late console change, so it is not undone, and each
 * address whose console role and site tier differ is listed for an operator
 * to review (#848). New staff that a `staffExpiry` which is not a plain map
 * refuses are listed too (#849).
 * @returns {Promise<{ result: 'changed'|'unchanged'|'no-site'|'last-operator', review: ((name: (email: string) => string) => string)[] }>}
 */
async function syncTeamAccess({ db, team, support, now, beforeWrite }) {
  const ref = db.collection('config').doc('bootstrap');
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { result: 'no-site', review: [] };
    const stored = snap.data();
    const supportSet = new Set([...support, ...normalizeEmails(stored.supportAdminEmails)]);
    const client = (list) => list.filter((email) => !supportSet.has(email));
    const without = (list, drop) => list.filter((email) => !drop.includes(email));
    const first = !Array.isArray(stored.consoleAdminEmails) && !Array.isArray(stored.consoleStaffEmails);
    const admins = normalizeEmails(stored.adminEmails);
    const staff = normalizeEmails(stored.staffEmails);
    const recorded = { admin: client(normalizeEmails(stored.consoleAdminEmails)), staff: client(normalizeEmails(stored.consoleStaffEmails)) };
    const invited = (list) => list.filter((email) => team.invited.includes(email));
    const listed = Array.isArray(stored.consoleInvitedEmails);
    const heldBefore = listed ? client(normalizeEmails(stored.consoleInvitedEmails)) : invited([...recorded.admin, ...recorded.staff]);
    const since = listed ? stored.consoleInvitedSince : new Date(team.readAt).toISOString();
    const endedSince = normalizeEmails(team.ended.filter(({ at }) => at > Date.parse(since)).map(({ email }) => email));
    const held = without(invited(heldBefore), endedSince).filter((email) => admins.includes(email) || staff.includes(email));
    const prev = { admin: without(recorded.admin, heldBefore), staff: without(recorded.staff, heldBefore) };
    const next = { admin: client(team.owners), staff: client(team.editors) };
    const tierIn = (operators, staffList, email) => (operators.includes(email) ? 'operator' : staffList.includes(email) ? 'staff' : null);
    const review = [];
    if (first) {
      const consoleRole = (email) => (next.admin.includes(email) ? 'owner' : next.staff.includes(email) ? 'editor' : 'none');
      const expected = { owner: 'operator', editor: 'staff', none: null };
      for (const email of client([...new Set([...next.admin, ...next.staff, ...admins, ...staff])])) {
        const role = consoleRole(email);
        // The access core/auth.cjs grants, so a staff grant it refuses reads as none.
        const tier = resolveAdminTier(stored, email, now());
        if (team.invited.includes(email) || expected[role] === tier) continue;
        review.push((name) => `${name(email)} console ${role}, site ${tier || 'none'}`);
      }
      Object.assign(prev, next);
    }
    const gone = [...without([...prev.admin, ...prev.staff], [...next.admin, ...next.staff]), ...without(heldBefore, held)];
    for (const email of without(client(team.invited), gone)) {
      const tier = resolveAdminTier(stored, email, now());
      if (tier) review.push((name) => `${name(email)} has site access as ${tier}, but nobody accepted the console invite`);
    }
    const addAdmin = without(next.admin, prev.admin);
    const addStaff = without(next.staff, prev.staff);
    const dropAdmin = [...without(prev.admin, next.admin), ...gone];
    const dropStaff = [...without(prev.staff, next.staff), ...gone];

    const adminEmails = [...new Set([...without(admins, dropAdmin), ...addAdmin])];
    const staffEmails = without([...new Set([...without(normalizeEmails(stored.staffEmails), dropStaff), ...addStaff])], adminEmails);
    if (client(adminEmails).length === 0 && client(admins).length > 0) return { result: 'last-operator', review };

    // A console Editor's access has no end time. Anything but a plain map
    // (core/auth.cjs refuses all staff for it) is left as it is.
    const expiry = stored.staffExpiry;
    const proto = expiry && typeof expiry === 'object' && !Array.isArray(expiry) ? Object.getPrototypeOf(expiry) : undefined;
    const isMap = proto === Object.prototype || proto === null;
    const staffExpiry = isMap ? Object.fromEntries(Object.entries(expiry).filter(([email]) => !addStaff.includes(email))) : expiry;
    const refused = expiry === undefined || isMap ? [] : addStaff.filter((email) => staffEmails.includes(email));
    if (refused.length > 0) review.push((name) => `staffExpiry is not a map; new staff ${refused.map(name).join(', ')} are refused`);
    const fields = { adminEmails, staffEmails, consoleAdminEmails: next.admin, consoleStaffEmails: next.staff, consoleInvitedEmails: held, consoleInvitedSince: since, staffExpiry };
    if (Object.entries(fields).every(([field, value]) => JSON.stringify(stored[field]) === JSON.stringify(value))) return { result: 'unchanged', review };
    beforeWrite?.();
    const written = { ...stored, ...fields, updatedAt: new Date(now()), updatedBy: SEED_ACTOR.email };
    if (staffExpiry === undefined || (isMap && Object.keys(staffExpiry).length === 0)) delete written.staffExpiry;
    tx.set(ref, written);
    // One admin_logs row per changed address, as the expiry sweep in
    // functions/src/admin/access.cjs writes, so the admin log shows it.
    for (const email of new Set([...admins, ...staff, ...adminEmails, ...staffEmails])) {
      const previousTier = tierIn(admins, staff, email);
      const tier = tierIn(adminEmails, staffEmails, email);
      const cleared = isMap && Object.hasOwn(expiry, email) && !Object.hasOwn(staffExpiry, email);
      if (tier === previousTier && !cleared) continue;
      const ms = cleared ? toMillis(expiry[email]) : Number.NaN;
      tx.set(db.collection('admin_logs').doc(), {
        action: 'syncConsoleTeam',
        docPath: 'config/bootstrap',
        uid: 'system',
        email: null,
        at: written.updatedAt,
        details: { email, tier, previousTier, ...(cleared ? { previousExpiresAt: Number.isFinite(ms) ? new Date(ms).toISOString() : null } : {}) },
      });
    }
    return { result: 'changed', review };
  });
}

/**
 * Warn about each sync difference an operator must review. Actions logs are
 * public, so the addresses are left out there. They are not masked: a mask
 * command carries the address, and the runner reads commands inside it.
 */
function logTeamReview(deps, appId, review) {
  const name = deps.env.GITHUB_ACTIONS === 'true' ? () => '***' : (email) => email;
  for (const line of review) deps.log.warn(`team sync: ${appId} review: ${line(name)}`);
}

/**
 * Seed the site before the deploy reads config/event. Stamp the verified
 * sender after init-event succeeds. A site without the stamp is seeded
 * again, using --force if the document already exists.
 */
async function stepSeed(ctx) {
  const { frozen, name, domain, deps: { clientDb, runCommand, writeAnswers } } = ctx;
  const db = clientDb(ctx.projectId);
  const notes = [];
  const team = await consoleTeam(ctx.deps.db, ctx.app.orgId, ctx.deps.now);
  const event = await db.collection('config').doc('event').get();
  // A new database has no content from older functions. The full deploy
  // installs the version-aware writers before Hosting can serve the copy.
  if (ctx.createdFirestore && !event.exists) await trackContentVersions({ db });
  if (event.data()?.sender?.domainVerified !== true) {
    await noteDeployInputChange(ctx);
    const answers = toInitAnswers(frozen);
    if (answers.event.sender.email !== senderAddress(name)) throw new Error('the sender address does not match the web address');
    // init-event prints its operator checklist into public Actions logs.
    if (ctx.deps.env.GITHUB_ACTIONS === 'true') {
      for (const email of [...team.owners, ...team.editors, ...team.invited]) console.log(`::add-mask::${email}`);
    }
    const file = await writeAnswers({ ...answers, providers: {
      email: { announcementStream: ANNOUNCEMENT_STREAM },
      // Platform alerts go to the monitored inbox in EVENT_ALERT_EMAIL.
      // Site Owners are resolved from the current bootstrap access list.
      notifier: { operatorEmail: ctx.deps.env.EVENT_ALERT_EMAIL.trim() },
    } });
    const args = [
      'scripts/init-event.cjs', '--answers', file,
      ...team.owners.flatMap((email) => ['--admin', email]),
      ...team.editors.flatMap((email) => ['--staff', email]),
      ...(event.exists ? ['--force'] : []),
    ];
    const { code, output } = await runCommand('node', args, { env: childEnv(ctx) });
    if (code !== 0) throw new Error(`init-event exited ${code}`);
    const problem = brandingProblem(output);
    if (problem) throw new Error(`init-event: ${problem}`);
    const stamped = await stampVerification({ db, verified: true, method: 'provider-check', domain, now: ctx.deps.now });
    if (stamped === false) throw new Error('the sender domain could not be recorded');
    notes.push('seeded the site');
  }

  if (await seedSupportAdmins(ctx, db, [...supportAdminEmails(ctx), ...supportOperatorEmails(ctx)])) notes.push('added CCM support operators');
  const { result: synced, review } = await syncTeamAccess({
    db, team, support: supportAdminEmails(ctx), now: ctx.deps.now, beforeWrite: () => requireProvisionWork(ctx),
  });
  logTeamReview(ctx.deps, ctx.appId, review);
  if (synced === 'changed') notes.push('updated the site team');
  if (synced === 'last-operator') notes.push('kept the site operators, because the console team has no Owner');
  return summary(notes);
}

/** Eventbrite verifies its callback at registration, after Functions deploy. */
async function stepTicketWebhook(ctx) {
  const { clientDb, runCommand } = ctx.deps;
  const db = clientDb(ctx.projectId);
  const notes = [];
  const provider = ctx.ticketVars.EVENT_TICKETING_PROVIDER;
  if (PROVIDERS.includes(provider)) {
    const providers = db.collection('config').doc('providers');
    let ticketing = (await providers.get()).data()?.ticketing;
    // A registration covers one account and event, and a client can replace them to recover a failed build.
    if (ticketing?.registeredFor !== ctx.ticketAccount) {
      requireProvisionWork(ctx);
      const reset = { ...ctx.ticketConfig, registeredFor: ctx.ticketAccount, webhookRegisteredAt: null, webhookId: null };
      await providers.set({ ticketing: reset }, { merge: true });
      ticketing = reset;
    }
    if (!ticketing.webhookRegisteredAt) requireProvisionWork(ctx);
    if (!ticketing.webhookRegisteredAt && provider === 'stripe') {
      const webhookId = ctx.stripeRouteAccountId ? `route:${ctx.stripeRouteAccountId}` : ctx.stripeEndpointId;
      if (!webhookId) throw new Error('the payment webhook was not recorded by the tickets step');
      await stampWebhookRegistration({ db, webhookId, now: ctx.deps.now });
      notes.push('registered the ticket webhook');
    } else if (!ticketing.webhookRegisteredAt) {
      const { code } = await runCommand('node', ['scripts/register-ticketing-webhook.cjs'], {
        env: childEnv(ctx, {
          TICKETING_API_TOKEN: await ctx.clientSecrets.readSecret(TOKEN_SECRET),
          TICKETING_WEBHOOK_SECRET: await ctx.clientSecrets.readSecret(WEBHOOK_SECRET),
          ...(ctx.ticketOrganization ? { EVENT_TICKETING_ORGANIZATION_ID: ctx.ticketOrganization } : {}),
        }),
      });
      if (code !== 0) throw new Error(`register-ticketing-webhook exited ${code}`);
      notes.push('registered the ticket webhook');
    }
  }
  return summary(notes);
}

/** ADR §6.9: attempt the Owner notices, then `ready`. Record the attempt to avoid duplicates. */
async function stepReady(ctx) {
  requireProvisionWork(ctx);
  const notes = [];
  if (!ctx.ownersEmailedAt) {
    const sent = await notifyOwners(consoleDeps(ctx), {
      orgId: ctx.app.orgId,
      appId: ctx.appId,
      status: 'ready',
      eventName: ctx.eventName,
      adminLink: new URL('admin', ctx.vars.EVENT_PUBLIC_URL).href,
      note: 'Automatic ticket approval is off. Review ticket holders in Attendees, or enable Automatic ticket approval in Settings after you review the access policy.',
    });
    ctx.ownersEmailedAt = new Date(ctx.deps.now());
    await ctx.recordRef.update({ ownersEmailedAt: ctx.ownersEmailedAt });
    notes.push(sent ? 'emailed the Owners' : 'some Owner emails could not be sent');
  }
  if (!(await moveStatus(ctx, 'building', 'ready'))) throw new Error('the request is no longer building');
  notes.push('the site is ready');
  return summary(notes);
}

async function stepFullDeploy(ctx) {
  let hostingReady = false;
  const { revision, detail } = await deploy(ctx, {
    provision: true,
    after: deployInputsChangedAt(ctx),
    // Firebase can publish verification records after the first domain read.
    // Apply them while the deploy runs, using the deploy's existing wait.
    onWait: async () => {
      if (hostingReady || ctx.webAddressRefusal) return;
      const custom = await readWebAddress(ctx);
      if (!custom) return;
      await writeVerificationRecords(ctx, custom);
      hostingReady = hostingCanServe(custom);
    },
  });
  ctx.deployedRevision = revision;
  return detail;
}

async function stepPublicSite(ctx) {
  const problem = await checkLivePages({
    publicUrl: ctx.vars.EVENT_PUBLIC_URL,
    commit: ctx.deployedRevision,
    fetch: ctx.deps.fetch,
    wait: ctx.deps.sleep,
    onHostingPending: (problem) => {
      requireProvisionWork(ctx);
      throw new WebAddressWaiting(`${problem}. Check the custom address before retrying.`);
    },
  });
  if (problem) throw new Error(problem);
  if (ctx.eventMount?.publishedAt) {
    requireProvisionWork(ctx);
    await recordAppliedPublicBase(ctx.deps, ctx, ctx.publicConfig.publicBase);
  }
  return 'verified the pages and deployed revision';
}

function orderedSteps(steps) {
  const available = new Set();
  for (const { id, needs, supplies } of steps) {
    for (const resource of needs) {
      if (!available.has(resource)) throw new Error(`Provision step ${id} needs ${resource} from an earlier step`);
    }
    for (const resource of supplies) available.add(resource);
  }
  return Object.freeze(steps);
}

const STEPS = orderedSteps([
  { id: 'project', label: 'Project, billing and APIs', run: stepProject,
    needs: [], supplies: ['project'] },
  { id: 'firebase', label: 'Firebase, database, storage and web app', run: stepFirebase,
    needs: ['project'], supplies: ['firebase'] },
  { id: 'web-address', label: 'Web address and DNS', run: stepWebAddress,
    needs: ['firebase'], supplies: ['hosting-address'] },
  { id: 'deploy-identity', label: 'Deploy account and permissions', run: stepDeployIdentity,
    needs: ['firebase'], supplies: ['deploy-account'] },
  { id: 'sign-in', label: 'Sign-in addresses', run: stepSignIn,
    needs: ['firebase'], supplies: ['sign-in'] },
  { id: 'email', label: 'Email', run: stepEmail,
    needs: ['project'], supplies: ['mail-provider'] },
  { id: 'tickets', label: 'Tickets', run: stepTickets,
    needs: ['firebase'], supplies: ['ticket-provider'] },
  { id: 'environment', label: 'Deploy settings', run: stepEnvironment,
    needs: ['firebase', 'deploy-account', 'ticket-provider'], supplies: ['deploy-settings'] },
  { id: 'seed', label: 'Site content and team', run: stepSeed,
    needs: ['firebase', 'mail-provider', 'deploy-settings'], supplies: ['site-content'] },
  { id: 'full-deploy', label: 'Full deploy', run: stepFullDeploy,
    needs: ['deploy-settings', 'hosting-address', 'sign-in', 'site-content'], supplies: ['deployed-revision'] },
  { id: 'mail-webhooks', label: 'Email delivery updates', run: stepMailWebhooks,
    needs: ['mail-provider', 'deployed-revision'], supplies: ['mail-webhooks'] },
  { id: 'ticket-webhook', label: 'Ticket delivery updates', run: stepTicketWebhook,
    needs: ['ticket-provider', 'deployed-revision'], supplies: ['ticket-webhook'] },
  { id: 'certificate', label: 'Web address certificate', run: stepCertificate,
    needs: ['hosting-address'], supplies: ['https-address'] },
  { id: 'public-site', label: 'Public site check', run: stepPublicSite,
    needs: ['deployed-revision', 'https-address'], supplies: ['verified-site'] },
  { id: 'ready', label: 'Tell the Owners', run: stepReady,
    needs: ['mail-webhooks', 'ticket-webhook', 'verified-site'], supplies: ['ready'] },
]);

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

function consoleDeps(ctx) {
  const { db, mailer, log, now, env } = ctx.deps;
  return { db, mailer, log, now, publicUrl: (env.CONSOLE_PUBLIC_URL || '').replace(/\/+$/, '') };
}

function provisionRunUrl(env) {
  return env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL || 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : null;
}

function notifyBuildOperator(ctx, kind, { failedStep, problem, attempt, attempts, runUrl, onSent } = {}) {
  return quietly(ctx, 'the build alert', () => notifyOperators(consoleDeps(ctx), {
    orgId: ctx.app.orgId, appId: ctx.appId, eventName: ctx.eventName, site: ctx.name || siteNameOf(ctx.app),
    kind, failedStep, problem, attempt, attempts, runUrl: runUrl || provisionRunUrl(ctx.deps.env), onSent,
  }));
}

/** @returns {Promise<boolean>} false when the request was not at `from` */
async function moveStatus(ctx, from, to) {
  const { db, now } = ctx.deps;
  const ref = db.collection('applications').doc(ctx.appId);
  return db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (data.status !== from) return false;
    const at = new Date(now());
    tx.update(ref, {
      status: to,
      updatedAt: at,
      updatedBy: BY,
      history: [...(Array.isArray(data.history) ? data.history : []), historyEntry(to, at, BY)],
    });
    // The team sync skips a site that is not built, so a change during the build is still owed.
    if (CONSOLE_REQUEST_GROUPS.built.includes(to)) markTeamChange(db, tx);
    return true;
  });
}

async function quietly(ctx, what, work) {
  try {
    return await work();
  } catch (err) {
    ctx.deps.log.error(`provision-client: ${what} failed`, err.message);
    return false;
  }
}

/** Record the failure and alert the hosting team. Only a ticket account action emails the Owners. */
async function recordFailure(ctx, step, message, { needsHelp = false, needsReconnect = false, reason, attempt, attempts, runUrl } = {}) {
  const { db, now } = ctx.deps;
  const at = new Date(now());
  const error = step ? `${step.label}: ${message}` : message;
  const appRef = db.collection('applications').doc(ctx.appId);
  const recorded = await quietly(ctx, 'the failure record', () => db.runTransaction(async (tx) => {
    const current = (await tx.get(appRef)).data()?.buildStart;
    if (ctx.attemptId && current?.attemptId !== ctx.attemptId) return 'superseded';
    tx.set(ctx.recordRef, { state: 'failed', failedStep: step?.id || null, needsReconnect, error, steps: ctx.steps,
      finishedAt: at, updatedAt: at, ...(ctx.attemptId ? { attemptId: ctx.attemptId } : {}) }, { merge: true });
    tx.update(appRef, { buildStart: { state: 'failed', at, ...(ctx.attemptId ? { attemptId: ctx.attemptId } : {}),
      ...(needsHelp ? { needsHelp } : {}), ...(reason ? { reason } : {}) } });
    return true;
  }));
  if (recorded === 'superseded') return;
  await quietly(ctx, 'the failure audit', () => db.collection('console_audit').doc().create({
    action: 'build-failed', appId: ctx.appId, by: BY, at,
  }));
  await notifyBuildOperator(ctx, 'build-run-failed', { failedStep: step?.id, problem: error, attempt, attempts, runUrl });
  if (recorded === true && needsReconnect) {
    await quietly(ctx, 'the Owner notice', () => notifyOwners(consoleDeps(ctx), {
      orgId: ctx.app.orgId, appId: ctx.appId, status: 'build-reconnect', eventName: ctx.eventName,
    }));
  }
}

/**
 * The settings an operator approved, or the console's settings. Only a
 * request approved before the console stopped using operator
 * approval can hold approved settings; new requests store null. A retry
 * keeps the project, region, folder and environment an earlier run of this
 * request chose and saved in `resources`: the project and its data already
 * live there, so a console setting changed since then must not move them.
 * The billing account is read again, so a retry can use a new one.
 */
async function buildSettings(db, appId, app, saved = {}) {
  const stored = app.review?.settings;
  const defaults = stored || approvalDefaults(await readConsoleSettings(db), siteNameOf(app), appId);
  const chosen = saved?.projectId
    ? Object.fromEntries(['projectId', 'region', 'gcpFolder', 'environment'].filter((field) => saved[field]).map((field) => [field, saved[field]]))
    : {};
  return checkSettings(APPROVAL_FIELDS, defaults, chosen);
}

function capacityCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function capacityCheck(resource, read) {
  try {
    return { resource, ...await read() };
  } catch (error) {
    return { resource, unknown: error.status ? `The provider returned HTTP ${error.status}.` : 'The provider did not return usable capacity data.' };
  }
}

async function postmarkCapacity(ctx, limit) {
  // The Postmark pricing page listed five servers on Basic and unlimited on Platform on 2026-12-10.
  // A stale lower setting can pause a valid build; Postmark's 422 still catches a stale higher setting.
  let used = 0;
  let existing = false;
  for (;;) {
    const page = await postmarkAccount(ctx, 'read account servers', `/servers?count=500&offset=${used}`);
    if (!Array.isArray(page.Servers)) throw new Error('Postmark omitted the server list');
    used += page.Servers.length;
    existing ||= page.Servers.some((server) => server.Name === ctx.settings.environment);
    if (page.Servers.length < 500 || used >= page.TotalCount) break;
  }
  const needed = existing ? 0 : 1;
  if (limit === 'unlimited') return { used, needed, unlimited: true };
  return limit ? { used, limit, needed } : { used, needed, unknown: 'Enter the server limit from the current Postmark plan in Console settings.' };
}

async function postmarkDomainCapacity(ctx) {
  const page = await postmarkAccount(ctx, 'read account domain usage', '/domains?count=500&offset=0');
  const domains = Array.isArray(page.Domains) ? page.Domains : [];
  const used = capacityCount(page.TotalCount) ?? (Array.isArray(page.Domains) && domains.length < 500 ? domains.length : null);
  const found = domains.some(({ Name }) => Name?.toLowerCase() === ctx.domain.toLowerCase());
  const needed = found ? 0 : used === domains.length ? 1 : null;
  return { used, needed, unknown: 'The Postmark Domains API does not report a plan limit.' };
}

async function dnsCapacity(ctx) {
  const { CLOUDFLARE_ZONE_ID: zone, CLOUDFLARE_API_TOKEN: token } = ctx.deps.env;
  const headers = { Authorization: `Bearer ${token}` };
  const zoneUrl = `${CLOUDFLARE}/zones/${zone}`;
  const get = (label, url) => call(ctx, label, url, { headers, quiet: true });
  let usage = (await get('read zone DNS capacity', `${zoneUrl}/dns_records/usage`)).result;
  if (usage?.record_quota === null) {
    const account = (await get('read the DNS zone account', zoneUrl)).result?.account?.id;
    if (!account) return { unknown: 'Cloudflare uses an account quota, and the DNS credential cannot identify the account.' };
    usage = (await get('read account DNS capacity', `${CLOUDFLARE}/accounts/${encodeURIComponent(account)}/dns_records/usage`)).result;
  }
  const used = capacityCount(usage?.record_usage);
  const limit = capacityCount(usage?.record_quota);
  if (used === null || limit === null) return { used, limit, unknown: 'Cloudflare did not return a DNS usage count and limit.' };
  const query = new URLSearchParams({ type: 'TXT', name: `_dmarc.${ctx.domain}`, per_page: '100' });
  const found = await get('read the event DMARC record', `${zoneUrl}/dns_records?${query}`).catch(() => null);
  if (!Array.isArray(found?.result)) return { used, limit, unknown: 'Cloudflare did not return the requested DNS record list.' };
  // Firebase and Postmark supply the exact remaining validation records later.
  const needed = found.result.some((row) => /^\s*v=DMARC1\s*(?:;|$)/i.test(row.content.replaceAll('"', ''))) ? 0 : 1;
  return { used, limit, needed };
}

async function googleCapacity(ctx, billingProjectLimit) {
  const settings = ctx.settings;
  const project = await google(ctx, 'read the existing project', projectResource(ctx), { allow: [403, 404] }).catch(() => null);
  const projectCheck = await capacityCheck('Google Cloud projects', async () => {
    if (project) return { needed: 0 };
    const checked = await google(ctx, 'read project quota settings',
      `https://cloudquotas.googleapis.com/v1/${settings.gcpFolder}/locations/global/services/cloudresourcemanager.googleapis.com/quotaInfos`,
      { allow: [403, 404], quiet: true });
    const query = new URLSearchParams({ parent: settings.gcpFolder, showDeleted: 'true' });
    const projects = await googleInventory(ctx, 'read the folder projects', `${CRM}/projects?${query}`, 'projects');
    return { needed: 1, used: projects?.length ?? null, unknown: checked
      ? 'Folder limits do not show the creating account’s project allotment.'
      : 'The provisioner cannot read the folder quota or the creating account’s project allotment.' };
  });
  const billingCheck = await capacityCheck('Cloud Billing', async () => {
    const accountUrl = `${BILLING}/billingAccounts/${settings.billingAccount}`;
    const account = await google(ctx, 'read the billing account', accountUrl, { quiet: true });
    if (account.open === false) return { blocked: 'The selected Cloud Billing account is closed.' };
    const capacity = await readBillingCapacity(ctx.deps, {
      billingAccount: settings.billingAccount, billingProjectLimit, projectId: settings.projectId,
    });
    if (billingProjectLimit) return capacity;
    return { used: capacity.used, needed: capacity.needed, unknown: 'Confirm the Cloud Billing project limit in Console settings.' };
  });
  const hosting = `${HOSTING}/projects/${ctx.projectId}/sites`;
  const apps = `${FIREBASE}/projects/${ctx.projectId}:searchApps`;
  const reads = [[hosting, 'Firebase Hosting sites', 'sites', 36], [apps, 'Firebase apps', 'apps', 30]];
  const firebaseChecks = await Promise.all(reads.map(([url, resource, key, limit]) => capacityCheck(resource, async () => {
    if (!project) return { limit, unknown: 'A new project needs one resource. Existing project usage is unavailable before creation.' };
    const items = await googleInventory(ctx, `read ${resource}`, url, key);
    if (!items) return { limit, unknown: 'The provisioner cannot read this resource in the existing project.' };
    const reusable = key === 'sites' ? items.length > 0 : items.some((app) => app.platform === 'WEB');
    return { used: items.length, limit, needed: reusable ? 0 : 1 };
  })));
  return [projectCheck, billingCheck, ...firebaseChecks];
}

async function googleInventory(ctx, label, url, field) {
  const target = new URL(url);
  const items = [];
  for (;;) {
    const page = await google(ctx, label, target.href, { allow: [403, 404], quiet: true });
    if (!page) return null;
    const rows = page[field] ?? [];
    if (!Array.isArray(rows)) return null;
    items.push(...rows);
    if (!page.nextPageToken) return items;
    target.searchParams.set('pageToken', page.nextPageToken);
  }
}

async function warnUnknownCapacity(ctx, checks) {
  const { db } = ctx.deps;
  const ref = capacityNoticeRef(db, ctx.appId);
  const claim = randomBytes(16).toString('hex');
  const notice = await db.runTransaction(async (tx) => {
    const marker = (await tx.get(ref)).data();
    const unknown = checks.filter((check) => check.unknown);
    if (marker?.agreementBillingReadFailed) {
      unknown.push({ resource: 'Cloud Billing agreement check', unknown: AGREEMENT_BILLING_WARNING });
    }
    const conditions = unknown.map(({ resource, unknown: reason }) => `${resource}: ${reason}`);
    const previous = marker?.preflightNotice?.conditions ?? [];
    if (isDeepStrictEqual(previous, conditions)) return null;
    tx.set(ref, { preflightNotice: { claim, conditions } }, { merge: true });
    return {
      changed: unknown.filter((_, index) => !previous.includes(conditions[index])),
      retained: conditions.filter((condition) => previous.includes(condition)),
    };
  });
  if (!notice?.changed.length) return;

  const counts = ({ used, needed }) => `Used ${used ?? 'unknown'}. Needed ${needed ?? 'unknown'}.`;
  let delivered = false;
  await notifyBuildOperator(ctx, 'billing-capacity-unreadable', {
    problem: notice.changed.map((check) => `${check.resource}. ${counts(check)} ${check.unknown}`).join(' '),
    onSent: () => { delivered = true; },
  });
  if (delivered) return;
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data()?.preflightNotice;
    if (current?.claim === claim) {
      tx.set(ref, { preflightNotice: { claim, conditions: notice.retained } }, { merge: true });
    }
  });
}

async function checkProvisionCapacity({ appId, deps }) {
  const { db, env, now } = deps;
  const attemptId = env.PROVISION_ATTEMPT_ID || '';
  const appRef = db.collection('applications').doc(appId);
  const recordRef = db.collection(BUILD_COLLECTION).doc(appId);
  const [appSnap, buildSnap, settings] = await Promise.all([appRef.get(), recordRef.get(), readConsoleSettings(db)]);
  const app = appSnap.data();
  const build = buildSnap.data();
  if (!isProvisionAttemptOpen(app, build, attemptId)) return 0;
  const siteSettings = await buildSettings(db, appId, app, build?.resources);
  const frozen = reviewedAnswers(app);
  const name = siteNameOf(app);
  const ctx = { deps, app, appId, attemptId, recordRef, settings: siteSettings, projectId: siteSettings.projectId,
    name, domain: siteAddress(name), eventName: requestTitle(frozen), steps: [] };
  const [postmark, postmarkDomains, dns, [project, billing, ...firebase], github] = await Promise.all([
    capacityCheck('Postmark servers', () => postmarkCapacity(ctx, settings.postmarkServerLimit)),
    capacityCheck('Postmark sending domains', () => postmarkDomainCapacity(ctx)),
    capacityCheck('Cloudflare DNS records', () => dnsCapacity(ctx)),
    googleCapacity(ctx, siteSettings.billingAccount === normalizeBilling(settings.billingAccount) ? settings.billingProjectLimit : undefined),
    capacityCheck('GitHub environment variables', async () => {
      const { stored } = await readEnvironment(ctx, siteSettings.environment, { actions: 'read', environments: 'read' });
      // The guard needs the variable names before the providers return their values.
      const deployInputs = deployVariables({
        ...ctx, resources: resourcesForBuild(build), web: {}, ticketVars: ticketing(ctx, frozen?.tickets?.choice),
      });
      const { variables } = environmentInputs(deployInputs);
      const needed = Object.keys(variables).filter((name) => !stored.has(name)).length;
      return { used: stored.size, limit: 100, needed };
    }),
  ]);
  const checks = [postmark, postmarkDomains, dns, billing, project, ...firebase, github];
  const confirmed = await db.runTransaction(async (tx) => {
    const [latest, record] = await Promise.all([tx.get(appRef), tx.get(recordRef)]);
    if (!isProvisionAttemptOpen(latest.data(), record.data(), attemptId)) return false;
    tx.set(recordRef, {
      ...(!record.exists ? { state: 'queued', resources: { dnsInventoryComplete: true } } : {}),
      capacityPreflight: { checkedAt: new Date(now()), checks },
    }, { merge: true });
    return true;
  });
  if (!confirmed) return 0;
  const exhausted = checks.filter(({ used, limit, needed, blocked }) => blocked
    || (Number.isSafeInteger(used) && Number.isSafeInteger(limit) && needed > 0 && used + needed > limit));
  if (exhausted.length === 0) {
    await quietly(ctx, 'the capacity notice', () => warnUnknownCapacity(ctx, [postmark, dns, billing]));
    return 0;
  }
  const reason = exhausted.map(({ resource, used, limit, blocked }) => blocked || `${resource} (${used} of ${limit} in use)`).join(', ');
  const marker = await quietly(ctx, 'the agreement capacity notice', () => capacityNoticeRef(db, appId).get());
  const agreementWarning = marker?.data?.()?.agreementBillingReadFailed ? ` ${AGREEMENT_BILLING_WARNING}` : '';
  await recordFailure(ctx, null, `Capacity must be cleared before provisioning. ${reason}.${agreementWarning}`, { needsHelp: true, reason: 'capacity' });
  return 1;
}

/** Read the comparable completed build records once, at build start. */
async function readStepDurations(db) {
  const snapshot = await db.collection(BUILD_COLLECTION).where('state', '==', 'done').get();
  const longest = new Map();
  for (const doc of snapshot.docs) {
    const { steps, startedAt } = doc.data();
    if (!Array.isArray(steps) || steps.length !== STEPS.length || steps.some((step, index) => step?.id !== STEPS[index].id)) continue;
    const start = toMillis(startedAt);
    let previous = start;
    for (const step of steps) {
      const finished = toMillis(step.at);
      // Older records only have end times. Use adjacent ends in the same
      // attempt so a retry gap never becomes the usual duration of a step.
      const duration = step.durationMs ?? (step.detail !== 'already right' && previous >= start ? finished - previous : 0);
      previous = finished;
      if (step.state === 'done' && step.detail !== 'no account to move' && Number.isFinite(duration)
        && duration > (longest.get(step.id) || 0)) longest.set(step.id, duration);
    }
  }
  return longest;
}

function scheduleStepNotice(ms, send) {
  const timer = setTimeout(send, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

function watchSlowStep(ctx, row, started, history, notices) {
  const { now, scheduleStepNotice: schedule = scheduleStepNotice } = ctx.deps;
  let finished = false;
  let cancel;
  // A completion or failure ends the watch. A step can stall without either
  // signal, so the notice alone uses elapsed time from completed builds.
  void quietly(ctx, 'scheduling the slow-step notice', async () => {
    const durations = await history;
    if (finished || !durations) return;
    const usual = durations.get(row.id);
    if (!usual) return;
    cancel = schedule(Math.max(0, 2 * usual - (now() - started)), () => {
      if (finished || row.state !== 'running') return;
      const seconds = (ms) => `${Math.ceil(ms / 1000)} ${ms <= 1000 ? 'second' : 'seconds'}`;
      notices.push(notifyBuildOperator(ctx, 'build-step-slow', {
        failedStep: row.label,
        problem: `The step has run for ${seconds(now() - started)}. Its longest completed time was ${seconds(usual)}.`,
      }));
    });
  });
  return () => {
    finished = true;
    cancel?.();
  };
}

async function runSteps(ctx, previous, notices) {
  const { log, now } = ctx.deps;
  const completed = new Map((Array.isArray(previous?.steps) ? previous.steps : [])
    .filter((step) => step.state === 'done').map((step) => [step.id, step]));
  const save = () => ctx.recordRef.update({ steps: ctx.steps, updatedAt: new Date(now()) });
  const history = quietly(ctx, 'reading completed build timings', () => readStepDurations(ctx.deps.db));
  for (const step of STEPS) {
    const started = now();
    const row = { id: step.id, label: step.label, state: 'running', at: new Date(started), detail: null };
    ctx.steps.push(row);
    const stopWatching = watchSlowStep(ctx, row, started, history, notices);
    try {
      const saved = completed.get(step.id);
      if (ctx.resuming) {
        ctx.readback = true;
        try {
          const detail = await step.run(ctx);
          row.state = 'done';
          row.at = saved?.at ?? row.at;
          row.detail = saved?.detail ?? detail;
          if (Number.isFinite(saved?.durationMs)) row.durationMs = saved.durationMs;
          log.log(`provision-client: skipped ${step.id} after live readback`);
          continue;
        } catch (error) {
          if (!(error instanceof ProvisionWorkRequired)) throw error;
        } finally {
          ctx.readback = false;
        }
      }
      await save();
      log.log(`provision-client: running ${step.id}`);
      row.detail = await step.run(ctx);
      row.state = 'done';
      row.at = new Date(now());
      row.durationMs = row.at.getTime() - started;
      await save();
    } catch (err) {
      row.state = err instanceof WebAddressWaiting ? 'waiting' : 'failed';
      row.at = new Date(now());
      row.detail = err.message;
      err.step = step;
      throw err;
    } finally {
      stopWatching();
    }
  }
}

function isProvisionAttemptOpen(app, build, attemptId) {
  return CONSOLE_REQUEST_GROUPS.building.includes(app?.status) && build?.state !== 'running'
    && (!attemptId || (app.buildStart?.attemptId === attemptId && build?.attemptId !== attemptId));
}

/** A queued duplicate can exit cleanly before it starts provisioning. */
async function guardProvisionAttempt({ appId, attemptId, db }) {
  const [app, build] = await Promise.all([db.collection('applications').doc(appId).get(), db.collection(BUILD_COLLECTION).doc(appId).get()]);
  return isProvisionAttemptOpen(app.data(), build.data(), attemptId);
}

function hasStartedBuild(build) {
  // The capacity preflight can write a queued record before any work starts.
  return Boolean(build && (build.state !== 'queued' || build.startedAt || build.steps?.length));
}

function resourcesForBuild(build) {
  const resources = build?.resources || {};
  if (hasStartedBuild(build) || resources.projectId || resources.httpLayout) return resources;
  return { ...resources, httpLayout: GROUPED_HTTP_LAYOUT };
}

/**
 * Build one request.
 * @param {{ appId: string, testMode?: boolean, deps: object }} input
 * @returns {Promise<number>} the exit code
 */
async function provision({ appId, testMode = false, deps }) {
  const { db, env, log, now } = deps;
  const attemptId = env.PROVISION_ATTEMPT_ID || '';
  const ref = db.collection('applications').doc(appId);
  const snap = await ref.get();
  if (!snap.exists) {
    log.error(`provision-client: request ${appId} does not exist`);
    return 2;
  }
  const app = snap.data();
  if (CONSOLE_REQUEST_GROUPS.built.includes(app.status)) {
    log.log(`provision-client: request ${appId} is already ${app.status}. Nothing to do.`);
    return 0;
  }
  // No cloud resource exists before a request is approved.
  if (!CONSOLE_REQUEST_GROUPS.building.includes(app.status)) {
    log.error(`provision-client: request ${appId} is ${app.status} and not ready to build`);
    return 2;
  }

  const recordRef = db.collection(BUILD_COLLECTION).doc(appId);
  const previous = await recordRef.get();
  const previousBuild = previous.data();
  const at = new Date(now());
  const frozen = reviewedAnswers(app);
  const ctx = {
    appId,
    app,
    frozen,
    deps,
    recordRef,
    attemptId,
    testMode,
    name: siteNameOf(app),
    eventName: requestTitle(frozen),
    steps: [],
    ownersEmailedAt: previous.exists ? previous.data().ownersEmailedAt || null : null,
    ticketsKey: previous.exists ? previous.data().ticketsKey || null : null,
    ticketsChangedAt: previous.exists ? previous.data().ticketsChangedAt || null : null,
    deployInputsChangedAt: previous.data()?.deployInputsChangedAt ?? null,
    deploymentSource: deploymentSource(env, previous.data()),
    resuming: hasStartedBuild(previousBuild),
    stripeEndpointId: previous.exists ? previous.data().stripeEndpointId || null : null,
    stripeEndpointOwner: previous.exists ? previous.data().stripeEndpointOwner || null : null,
    stripeEnvironmentBinding: previous.exists ? previous.data().stripeEnvironmentBinding || null : null,
    stripeRouteAccountId: previous.exists ? previous.data().stripeRouteAccountId || null : null,
  };
  // One transaction with closeApplication's check: a request closed since the read above stays closed, and one
  // closed after this sees a live run and is refused.
  const claimed = await db.runTransaction(async (tx) => {
    const [appSnap, buildSnap] = await Promise.all([tx.get(ref), tx.get(recordRef)]);
    const current = appSnap.data();
    const build = buildSnap.data();
    if (!CONSOLE_REQUEST_GROUPS.building.includes(current?.status)) return 'changed';
    if (!isProvisionAttemptOpen(current, build, attemptId)) return 'duplicate';
    ctx.resources = resourcesForBuild(build);
    tx.set(recordRef, {
      appId,
      ...(attemptId ? { attemptId } : {}),
      state: 'running',
      testMode,
      runUrl: provisionRunUrl(env),
      startedAt: at,
      updatedAt: at,
      finishedAt: null,
      failedStep: null,
      error: null,
      steps: [],
      ownersEmailedAt: ctx.ownersEmailedAt,
      ticketsKey: ctx.ticketsKey,
      ticketsChangedAt: ctx.ticketsChangedAt,
      deployInputsChangedAt: ctx.deployInputsChangedAt,
      deploymentSource: ctx.deploymentSource,
      stripeEndpointId: ctx.stripeEndpointId,
      stripeEndpointOwner: ctx.stripeEndpointOwner,
      stripeEnvironmentBinding: ctx.stripeEnvironmentBinding,
      stripeRouteAccountId: ctx.stripeRouteAccountId,
      ...(build?.capacityPreflight ? { capacityPreflight: build.capacityPreflight } : {}),
      environmentClaim: previous.exists ? previous.data().environmentClaim || null : null,
      resources: ctx.resources,
    });
    tx.update(ref, { buildStart: { state: 'started', at, ...(attemptId ? { attemptId } : {}) } });
    return 'claimed';
  });
  if (claimed === 'duplicate') {
    log.log('provision-client: this build attempt is already claimed or has been replaced.');
    return 0;
  }
  if (claimed !== 'claimed') {
    log.error(`provision-client: request ${appId} changed before the build began, so nothing was built`);
    return 2;
  }

  const slowStepNotices = [];
  const finish = async (code) => {
    await Promise.all(slowStepNotices);
    return code;
  };
  try {
    const missing = REQUIRED_ENV.filter((name) => !(env[name] || '').trim());
    if (missing.length > 0) throw new Error(`the run has no value for ${missing.join(', ')}`);
    ctx.settings = await buildSettings(db, appId, app, ctx.resources);
    ctx.projectId = ctx.settings.projectId;
    ctx.region = ctx.settings.region;
    ctx.domain = siteAddress(ctx.name);
    await rememberResources(ctx, {
      projectId: ctx.projectId, region: ctx.region, domain: ctx.domain,
      environment: ctx.settings.environment, gcpFolder: ctx.settings.gcpFolder,
      dnsInventoryComplete: ctx.resources.dnsInventoryComplete ?? !previous.exists,
    });
    ctx.clientSecrets = deps.clientSecrets(ctx.projectId);
    // The acceptance email already said we are building, so this move sends none.
    await moveStatus(ctx, 'approved', 'building');
    await runSteps(ctx, previous.data(), slowStepNotices);
  } catch (err) {
    if (err instanceof WebAddressWaiting) {
      const finishedAt = new Date(now());
      await recordRef.update({ state: 'waiting', failedStep: null, error: null, steps: ctx.steps, finishedAt, updatedAt: finishedAt });
      await notifyBuildOperator(ctx, 'build-waiting', { failedStep: err.step?.id, problem: err.message });
      log.log('provision-client: waiting for the web address. The hosting team can check again.');
      return finish(0);
    }
    log.error(`provision-client: ${err.step?.id || 'setup'} failed:`, err.message);
    await recordFailure(ctx, err.step, err.message, {
      needsHelp: err.needsHelp === true,
      needsReconnect: err.step?.id === 'tickets' && err instanceof ConsoleError && err.code === 'connection-needed',
      reason: err.reason, attempt: err.attempt, attempts: err.attempts, runUrl: err.runUrl,
    });
    return finish(1);
  }
  const finished = new Date(now());
  await recordRef.update({ state: 'done', steps: ctx.steps, finishedAt: finished, updatedAt: finished });
  return finish(0);
}

/**
 * For the workflow's last step. A run that timed out or was cancelled never
 * reached the catch above, so this leaves the record a run that finishes can't.
 * A `queued` record that still names this run is a retry made after this run
 * recorded its failure, and that retry is waiting for this run to end. A `queued`
 * record naming an earlier run is this run's own retry, which died before writing.
 */
async function markStopped({ appId, runId, deps }) {
  const { db } = deps;
  const attemptId = deps.env?.PROVISION_ATTEMPT_ID || '';
  const [appSnap, recordSnap] = await Promise.all([
    db.collection('applications').doc(appId).get(),
    db.collection(BUILD_COLLECTION).doc(appId).get(),
  ]);
  if (!appSnap.exists || !CONSOLE_REQUEST_GROUPS.building.includes(appSnap.data().status)) return 0;
  const record = recordSnap.exists ? recordSnap.data() : {};
  if (attemptId && (appSnap.data().buildStart?.attemptId !== attemptId
    || (record.state === 'running' && runId && !record.runUrl?.endsWith(`/actions/runs/${runId}`)))) return 0;
  if (['failed', 'waiting'].includes(record.state)) return 0;
  if (record.state === 'queued' && runId && record.runUrl?.endsWith(`/actions/runs/${runId}`)) return 0;
  const app = appSnap.data();
  const steps = Array.isArray(record.steps) ? record.steps : [];
  const last = record.state === 'running' ? steps.at(-1) : null;
  await recordFailure({
    appId,
    attemptId,
    app,
    deps,
    recordRef: db.collection(BUILD_COLLECTION).doc(appId),
    steps,
    eventName: requestTitle(reviewedAnswers(app)),
  }, last?.state === 'running' ? last : null,
  'The run stopped before it finished. Read the run log.', { runUrl: record.state === 'running' ? record.runUrl : null });
  return 0;
}

/**
 * Repair the configured support users' signing grant on one completed client.
 * The application, build record and project owner label must name the same
 * request before this writes the existing compute account's policy.
 * @returns {Promise<number>} the exit code
 */
/**
 * One completed client's request, build record and project, checked before
 * any repair touches it. Returns `{ code }` when the request is not one this
 * run may touch, otherwise a context for `google()`.
 */
async function builtClient(label, appId, deps) {
  const { db, log } = deps;
  const [appSnap, recordSnap] = await Promise.all([
    db.collection('applications').doc(appId).get(),
    db.collection(BUILD_COLLECTION).doc(appId).get(),
  ]);
  if (!appSnap.exists) {
    log.error(`${label}: request ${appId} does not exist`);
    return { code: 2 };
  }
  if (!CONSOLE_REQUEST_GROUPS.built.includes(appSnap.data().status)) {
    log.error(`${label}: request ${appId} is not ready or launched`);
    return { code: 2 };
  }
  if (!recordSnap.exists) {
    log.error(`${label}: request ${appId} has no build record`);
    return { code: 2 };
  }
  const record = recordSnap.data();
  if (record.appId !== appId || record.state !== 'done') {
    log.error(`${label}: request ${appId} has no matching completed build`);
    return { code: 2 };
  }
  const savedProjectId = record.resources?.projectId;
  const projectId = normalizeProjectId(savedProjectId);
  if (!projectId || projectId !== savedProjectId) {
    log.error(`${label}: request ${appId} has no valid saved project`);
    return { code: 2 };
  }
  return { ctx: { appId, projectId, deps, app: appSnap.data(), record, recordRef: recordSnap.ref, resources: record.resources } };
}

/** Read the client project and check it was made for this request. */
async function requireOwnProject(ctx, label) {
  const { appId, projectId } = ctx;
  const project = await google(ctx, `${label}: read the project`, projectResource(ctx));
  const number = typeof project.name === 'string' ? project.name.match(/^projects\/(\d+)$/)?.[1] : null;
  if (project.projectId !== projectId || project.labels?.[OWNER_LABEL] !== ownerLabel(appId)) {
    throw new Error(`project ${projectId} was not made for this request`);
  }
  if (project.state !== 'ACTIVE') throw new Error(`project ${projectId} is ${project.state || 'unknown'}`);
  if (!number) throw new Error(`project ${projectId} has no valid project number`);
  ctx.projectNumber = number;
}

/**
 * Take Editor on the project and Token Creator on the compute account from
 * each support viewer, and read both policies back. `grant` leaves a
 * conditional binding alone, so the readback fails on one.
 * @returns {Promise<number>} how many bindings it removed
 */
async function revokeViewerRoles(ctx, viewers) {
  let removed = 0;
  for (const [label, resource, role, options] of [
    ['support viewer Editor removal', projectResource(ctx), 'roles/editor', { readJson: { options: { requestedPolicyVersion: 3 } } }],
    ['support viewer signer removal', accountResource(ctx, computeAccount(ctx)), 'roles/iam.serviceAccountTokenCreator', { readQuery: '?options.requestedPolicyVersion=3' }],
  ]) {
    const members = viewers.map((email) => `user:${email}`);
    removed += await grant(ctx, label, resource, [], { ...options, revoke: members.map((member) => ({ role, member })) });
    const { bindings = [] } = await readPolicy(ctx, `${label} readback`, resource, options);
    const left = bindings.filter((binding) => binding.role === role)
      .flatMap((binding) => binding.members || []).filter((member) => members.includes(member.toLowerCase())).length;
    if (left > 0) throw new Error(`${label}: readback still has ${left} binding${left === 1 ? '' : 's'}`);
  }
  return removed;
}

async function syncAccess({ appId, deps }) {
  const { log } = deps;
  const { code, ctx } = await builtClient('access sync', appId, deps);
  if (!ctx) return code;
  const { projectId } = ctx;
  try {
    await requireOwnProject(ctx, 'access sync');

    const compute = computeAccount(ctx);
    const resource = accountResource(ctx, compute);
    const account = await google(ctx, 'access sync: read the compute account', resource, { allow: [404] });
    if (!account || account.projectId !== projectId || account.email !== compute) {
      throw new Error(`project ${projectId} has no matching compute account`);
    }
    const emails = supportAdminEmails(ctx);
    if (emails.length === 0) throw new Error('the run has no value for EVENT_SUPPORT_ADMIN_EMAILS');
    const operators = supportOperatorEmails(ctx);
    const viewers = await supportViewers(ctx);
    if (viewers.length > 0) {
      const removed = await revokeViewerRoles(ctx, viewers);
      log.log(`access sync: request ${appId} verified that ${viewers.length} View only support address${viewers.length === 1 ? ' has' : 'es have'} no Editor or signer role; removed ${removed}`);
    }
    const wanted = [...emails.filter((email) => !viewers.includes(email)).map((email) => `user:${email}`), ...supportSigners(ctx)].map((member) => ({
      role: 'roles/iam.serviceAccountTokenCreator', member,
    }));
    const readOptions = { readQuery: '?options.requestedPolicyVersion=3' };
    const changed = await grant(ctx, 'support token signing', resource, wanted, readOptions);
    await requirePolicyGrants(ctx, 'support token signing readback', resource, wanted, readOptions);
    log.log(`access sync: request ${appId} verified ${wanted.length} support signer binding${wanted.length === 1 ? '' : 's'}${changed ? `; added ${changed}` : ''}`);
    if (operators.length > 0) {
      const seeded = await seedSupportAdmins(ctx, deps.clientDb(projectId), operators);
      log.log(`access sync: request ${appId} has ${operators.length} configured site support operator${operators.length === 1 ? '' : 's'}; ${seeded ? 'updated the site' : 'the site needed no change'}`);
    }
    return 0;
  } catch (err) {
    log.error(`access sync: request ${appId} failed:`, err.message);
    return 1;
  }
}

/** @returns {Promise<boolean>} whether the API was off before */
async function enableService(ctx, service) {
  const url = `${USAGE}/projects/${ctx.projectNumber}/services/${service}`;
  if ((await google(ctx, `read ${service}`, url)).state === 'ENABLED') return false;
  await finish(ctx, `enable ${service}`, USAGE, await google(ctx, `enable ${service}`, `${url}:enable`, { method: 'POST', json: {} }));
  return true;
}

/** The client's own project, GitHub Environment and region, checked against the request. */
async function publisherTarget(ctx, label) {
  const environment = ctx.resources?.environment;
  if (!environment) throw new Error('the build record names no deployment environment');
  await requireOwnProject(ctx, label);
  const target = await readEnvironment(ctx, environment);
  const { existing, stored } = target;
  if (!existing || stored.get(OWNER_VARIABLE) !== ctx.appId || stored.get('EVENT_FIREBASE_PROJECT_ID') !== ctx.projectId) {
    throw new Error('the deployment environment does not match the request and project');
  }
  const region = stored.get('EVENT_FIREBASE_REGION') || DEFAULT_REGION;
  if (!/^[a-z]+-[a-z]+\d+$/.test(region)) throw new Error('EVENT_FIREBASE_REGION is not a region');
  return { environment, target, stored, region };
}

/**
 * Turn the site publisher on for one completed client (docs/DEPLOY_RUNBOOK.md
 * §9.1). Only the provisioner owns a client project, so only it can make the
 * IAM grants. Every part reads first and writes only what is missing, so a
 * second run changes nothing. It does not deploy: the next Deploy of `main`
 * builds the publisher image and puts it on the job.
 * @returns {Promise<number>} the exit code
 */
async function syncPublisher({ appId, deps }) {
  const { log } = deps;
  const { code, ctx } = await builtClient('publisher setup', appId, deps);
  if (!ctx) return code;
  const { projectId } = ctx;
  try {
    const { environment, target, stored, region } = await publisherTarget(ctx, 'publisher setup');
    const runtime = stored.get('EVENT_FUNCTIONS_SERVICE_ACCOUNT') || computeAccount(ctx);
    if (!/^[a-z0-9-]+@[a-z0-9.-]+\.gserviceaccount\.com$/.test(runtime)) throw new Error('EVENT_FUNCTIONS_SERVICE_ACCOUNT is not a service account');
    const deployEmail = `${DEPLOY_ACCOUNT}@${projectId}.iam.gserviceaccount.com`;
    if (stored.get('WIF_SERVICE_ACCOUNT') !== deployEmail) throw new Error('the environment does not deploy as this project\'s deploy account');
    const publisherEmail = `${PUBLISHER_ACCOUNT}@${projectId}.iam.gserviceaccount.com`;
    const notes = [];

    for (const service of PUBLISHER_SERVICES) {
      if (await enableService(ctx, service)) notes.push(`enabled ${service}`);
    }

    const account = accountResource(ctx, publisherEmail);
    if (!(await google(ctx, 'read the publisher account', account, { allow: [404] }))) {
      await createAndRead(
        () => google(ctx, 'create the publisher account', `${IAM}/projects/${projectId}/serviceAccounts`, {
          method: 'POST',
          json: { accountId: PUBLISHER_ACCOUNT, serviceAccount: { displayName: `Event Runner site publisher (${environment})` } },
        }),
        () => google(ctx, 'confirm the publisher account', account, { visibleAfterCreate: true }),
      );
      notes.push('created the publisher account');
    }

    const projectGrants = PUBLISHER_ROLES.map((role) => ({ role, member: serviceAccount(publisherEmail) }));
    const projectRead = { readJson: { options: { requestedPolicyVersion: 3 } } };
    if (await grant(ctx, 'publisher project roles', projectResource(ctx), projectGrants, projectRead)) notes.push('granted the publisher project roles');
    await requirePolicyGrants(ctx, 'publisher project roles', projectResource(ctx), projectGrants, projectRead);

    const actAs = [{ role: 'roles/iam.serviceAccountUser', member: serviceAccount(deployEmail) }];
    const accountRead = { readQuery: '?options.requestedPolicyVersion=3' };
    if (await grant(ctx, 'act as the publisher account', account, actAs, accountRead)) notes.push('let deploy act as the publisher account');
    await requirePolicyGrants(ctx, 'act as the publisher account', account, actAs, accountRead);

    const repositories = `${ARTIFACTS}/projects/${projectId}/locations/${region}/repositories`;
    const retention = await retainPublisherImages(google.bind(null, ctx), repositories, { apply: true, dryRun: true });
    if (!retention.before) {
      const op = await google(ctx, 'create the publisher repository', `${repositories}?repositoryId=${PUBLISHER_REPOSITORY}`, {
        method: 'POST', json: {
          format: 'DOCKER', description: 'Run of Show site-publisher images', cleanupPolicies: PUBLISHER_POLICIES,
        },
      });
      await finish(ctx, 'create the publisher repository', ARTIFACTS, op);
      const repository = await google(ctx, 'confirm the publisher repository', `${repositories}/${PUBLISHER_REPOSITORY}`);
      if (!hasPublisherRetention(repository)) throw new Error('Publisher image retention is unconfirmed');
      notes.push('created the publisher repository');
    }
    if (retention.changed) notes.push('set publisher image retention in dry-run mode');

    const jobs = `${RUN}/projects/${projectId}/locations/${region}/jobs`;
    const job = `${jobs}/${PUBLISHER_JOB}`;
    if (!(await google(ctx, 'read the publisher job', job, { allow: [404] }))) {
      // A placeholder that fails if started. The first Deploy puts the image on it.
      const op = await google(ctx, 'create the publisher job', `${jobs}?jobId=${PUBLISHER_JOB}`, {
        method: 'POST',
        json: { template: { template: {
          containers: [{ image: PLACEHOLDER_IMAGE, command: ['/bin/false'] }],
          maxRetries: 0,
          serviceAccount: publisherEmail,
        } } },
      });
      await finish(ctx, 'create the publisher job', RUN, op);
      notes.push('created the publisher job');
    }

    const executor = [{ role: 'roles/run.jobsExecutorWithOverrides', member: serviceAccount(runtime) }];
    const jobRead = { readVia: 'GET' };
    if (await grant(ctx, 'publisher job executor', job, executor, jobRead)) notes.push('let the functions start the publisher job');
    await requirePolicyGrants(ctx, 'publisher job executor', job, executor, jobRead);

    const written = await writeEnvironmentVariables(ctx, target, {
      EVENT_SITE_PUBLISHER_ENABLED: 'true',
      EVENT_PUBLISHER_SERVICE_ACCOUNT: publisherEmail,
    });
    if (written) notes.push(`wrote ${written} environment variable${written === 1 ? '' : 's'}`);
    log.log(`publisher setup: request ${appId} ${summary(notes)}. The next Deploy of main installs the publisher image.`);
    return 0;
  } catch (err) {
    log.error(`publisher setup: request ${appId} failed:`, err.message);
    return 1;
  }
}

/**
 * Move the running functions to the newest ticketing secrets and nothing else.
 * A function keeps the secret version it was deployed with. This changes only
 * that version, as `firebase functions:secrets:set` does, so the code stays at
 * the commit that the site has. A deploy that began earlier can put the old
 * version back, so this waits for it and then reads every function again.
 * @returns {Promise<number>} how many functions it changed
 */
async function useNewSecrets(ctx) {
  const { projectId, deps: { env, sleep }, settings: { environment } } = ctx;
  const parent = `projects/${projectId}`;
  const latest = new Map();
  for (const id of [TOKEN_SECRET, WEBHOOK_SECRET]) {
    const version = await google(ctx, `read the version of ${id}`, `${SECRETS}/${parent}/secrets/${id}/versions/latest`, { allow: [404] });
    if (version) latest.set(id, version.name.split('/').pop());
  }
  const runs = `${GITHUB}/repos/${env.GITHUB_REPOSITORY}/actions/workflows/deploy.yml/runs?event=workflow_dispatch&branch=main&per_page=50`;
  const headers = { ...GITHUB_HEADERS, Authorization: `Bearer ${env.GITHUB_TOKEN}` };
  const old = ({ secret, version }) => latest.has(secret) && String(version) !== latest.get(secret);
  const changed = new Set();
  let rounds = 0;
  for (let poll = 0; poll < DEPLOY_POLLS; poll += 1) {
    const { workflow_runs: listed = [] } = await call(ctx, 'read the deploy runs', runs, { headers });
    // A run that waits for approval has not read any secret yet.
    if (listed.some(({ display_title: name, status }) => !['completed', 'waiting'].includes(status)
        && (matchesDeployment(name, `Deploy ${environment}`) || matchesDeployment(name, `Deploy ${environment} (bootstrap)`)))) {
      await sleep(DEPLOY_WAIT_MS);
      continue;
    }
    const functions = [];
    let pageToken = '';
    do {
      const page = await google(ctx, 'read the functions', `${FUNCTIONS}/${parent}/locations/-/functions?pageSize=500${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
      if (page.unreachable?.length) throw new Error('some function locations did not answer');
      functions.push(...(page.functions || []));
      pageToken = page.nextPageToken || '';
    } while (pageToken);
    const secretsOf = (fn) => fn.serviceConfig?.secretEnvironmentVariables || [];
    const readers = functions.filter((fn) => secretsOf(fn).some(({ secret }) => secret === TOKEN_SECRET));
    if (!readers.length) throw new Error('no function reads the Stripe key');
    const stale = functions.filter((fn) => secretsOf(fn).some(old));
    if (!stale.length) {
      if (readers.some(({ state }) => state !== 'ACTIVE')) throw new Error('a function that reads the Stripe key is not active');
      return changed.size;
    }
    if (rounds >= DEPLOY_ATTEMPTS) throw new Error('some functions kept the old key');
    rounds += 1;
    await Promise.all(stale.map(async (fn) => {
      await finish(ctx, 'give a function the new key', FUNCTIONS, await google(
        ctx, 'give a function the new key', `${FUNCTIONS}/${fn.name}?updateMask=serviceConfig.secretEnvironmentVariables`,
        { method: 'PATCH', json: { name: fn.name, serviceConfig: { secretEnvironmentVariables: secretsOf(fn).map((item) => (old(item) ? { ...item, version: latest.get(item.secret) } : item)) } } },
      ));
      changed.add(fn.name);
    }));
  }
  throw new Error('a deploy of the site did not finish');
}

/**
 * Give one built site the Stripe key that its Owner connected again (#676,
 * docs/DEPLOY_RUNBOOK.md §12.5.1). The console checked the account and mode
 * at the exchange, and this checks them again against the site's own settings.
 * It never deploys: a client site changes its version only by a release. It
 * never opens paid sales: it tells the site that every function has the key,
 * and the site asks Stripe (confirmStripeConnection). No line here may name an
 * account or a key, because the run's log is public.
 *
 * A first connection (#1804) comes here too: the console left `stripeStart` on
 * the request, and startStripe does the rest.
 * @returns {Promise<number>} the exit code
 */
async function connectStripe({ appId, deps }) {
  const { log } = deps;
  const label = 'connect Stripe';
  const { code, ctx } = await builtClient(label, appId, deps);
  if (!ctx) return code;
  const { projectId, record } = ctx;
  try {
    const { environment, target, stored, region } = await publisherTarget(ctx, label);
    const first = startingStripe(ctx.app);
    const provider = stored.get('EVENT_TICKETING_PROVIDER');
    // A first connection that stopped can have the new setting already.
    if (provider !== 'stripe' && !(first && provider === 'manual')) throw new Error(first ? 'the site does not import its tickets' : 'the site does not sell with Stripe');
    const connection = await readConnectionDetails(ctx, 'stripe');
    if (!connection) throw new Error('the console has no Stripe connection for this site');
    Object.assign(ctx, {
      region,
      settings: { environment },
      clientSecrets: deps.clientSecrets(projectId),
      // The site is live: a function cannot start without the version it was given.
      keepOlderSecrets: true,
      stripeRouteAccountId: record.stripeRouteAccountId || null,
      stripeEndpointId: record.stripeEndpointId || null,
      stripeEndpointOwner: record.stripeEndpointOwner || null,
      stripeEnvironmentBinding: record.stripeEnvironmentBinding || null,
    });
    const secretId = connectionSecretId(appId, 'stripe');
    const consoleCopy = await deps.consoleSecrets.readSecret(secretId);
    // A rerun after the move finds the key in the client project.
    const token = consoleCopy || await ctx.clientSecrets.readSecret(TOKEN_SECRET);
    if (!token) throw new Error('the Stripe key is gone');
    const live = connection.livemode !== false && !/^(?:sk|rk)_test_/.test(token);
    if (!first) {
      if (stored.get('EVENT_STRIPE_MODE') !== (live ? 'live' : 'test')) throw new Error('the connection and the site use different Stripe modes');
      const site = (await deps.clientDb(projectId).collection('config').doc('providers').get()).data()?.ticketing?.stripeAccountId;
      if ([site, live && ctx.stripeRouteAccountId].some((id) => id && id !== connection.accountId)) {
        throw new Error('the connection is for another Stripe account than the site uses');
      }
    }
    await testToken(ctx, 'stripe', token, connection);
    const notes = [];
    if (live) await stripeRoute(ctx, connection, notes, { waiting: first });
    else await stripeEndpoint(ctx, token, notes);
    if (await putClientSecret(ctx, TOKEN_SECRET, token)) notes.push('moved the token');
    if (consoleCopy && !(await deleteMovedConnection({ db: deps.db, secrets: deps.consoleSecrets, now: deps.now }, {
      orgId: ctx.app.orgId, appId, provider: 'stripe', connection,
    }))) {
      if (first) {
        // The Owner chose another account since. Its own run waits for this one and starts the site.
        log.log(`${label}: request ${appId} has a newer connection, which has its own run. Nothing was deployed.`);
        return 0;
      }
      notes.push('left the newer connection for its own run');
    }
    if (first) return await startStripe(ctx, { target, connection: { ...connection, livemode: live }, notes, label });
    notes.push(`gave ${await useNewSecrets(ctx)} functions the key`);
    for (const id of [TOKEN_SECRET, WEBHOOK_SECRET]) await ctx.clientSecrets.destroyOlder(id);
    // The scheduled jobs can have the key before checkout, so only now may the site check it.
    await noteReconnect(ctx, 'ready');
    log.log(`${label}: request ${appId} ${summary(notes)}. The site has the new key. It opens paid sales when Stripe accepts it.`);
    return 0;
  } catch (err) {
    log.error(`${label}: request ${appId} failed:`, err.message);
    return 1;
  }
}

/** Whether the site imports its tickets still, and its Owner connected a first Stripe account (console/functions/src/siteStripe.cjs). */
const startingStripe = (app) => Boolean(app.stripeStart) && app.stripeStart.state !== 'done';

/**
 * Say in the console and on the site where a first connection is. The site
 * says itself when it sells with Stripe, and nothing here goes back on that.
 * An Owner can connect another account while a run is under way. That account's
 * run waits for this one, so this one must not speak for it.
 * @returns {Promise<'noted' | 'done' | 'replaced'>}
 */
async function noteStripeStart(ctx, state) {
  const { appId, projectId, deps: { db, clientDb, now } } = ctx;
  const mark = { state, at: new Date(now()) };
  const app = db.collection('applications').doc(appId);
  const outcome = await db.runTransaction(async (tx) => {
    const data = (await tx.get(app)).data() || {};
    if (!startingStripe(data)) return 'done';
    const current = data.connections?.stripe;
    if (ctx.connectedAt && current?.connected === true && toMillis(current.connectedAt) !== ctx.connectedAt) return 'replaced';
    tx.update(app, { stripeStart: mark });
    return 'noted';
  });
  if (outcome === 'noted') await clientDb(projectId).collection('ticket_catalog').doc('start').set(mark, { merge: true });
  return outcome;
}

/**
 * The rest of a first connection (#1804): the key is in the client project.
 * Sales stay closed: a catalog that is there already is paused. The provider
 * setting goes last, because from then on each deploy of the site changes it
 * over. If the site runs the version that main has, deploy it at once with
 * that same version. If not, the site changes over with its next release.
 */
async function startStripe(ctx, { target, connection, notes, label }) {
  const { appId, projectId, resources, settings: { environment }, deps: { clientDb, log, now } } = ctx;
  ctx.connectedAt = toMillis(ctx.app.connections.stripe.connectedAt);
  const name = siteNameOf(ctx.app);
  const client = clientDb(projectId);
  const catalog = client.collection('ticket_catalog').doc('current');
  await client.runTransaction(async (tx) => {
    const current = (await tx.get(catalog)).data();
    if (current && current.salesPaused !== true) tx.update(catalog, { salesPaused: true, revision: current.revision + 1 });
    return true;
  });
  const webhookId = ctx.stripeRouteAccountId ? `route:${ctx.stripeRouteAccountId}` : ctx.stripeEndpointId;
  await client.collection('config').doc('providers').set({ ticketing: {
    externalEventId: name, stripeAccountId: connection.accountId, livemode: connection.livemode,
    registeredFor: ['stripe', connection.accountId, name].join(':'), webhookId, webhookRegisteredAt: new Date(now()).toISOString(),
  } }, { merge: true });
  // Deleting the site later must end its payment notices.
  if (resources.ticketProvider !== 'stripe') await ctx.recordRef.update({ resources: { ...resources, ticketProvider: 'stripe' } });
  const { stripeAccountId, variables: { EVENT_TICKETING_PROVIDER: provider, ...rest } } = environmentInputs(ticketing({ name }, 'stripe', connection));
  await writeStripeAccountId(ctx, target, environment, stripeAccountId);
  await writeEnvironmentVariables(ctx, target, rest);
  await writeEnvironmentVariables(ctx, target, { EVENT_TICKETING_PROVIDER: provider });
  const replaced = () => {
    log.log(`${label}: request ${appId} has a newer connection, which has its own run. Nothing was deployed.`);
    return 0;
  };
  if (await noteStripeStart(ctx, 'saved') === 'replaced') return replaced();
  log.log(`${label}: request ${appId} ${summary(notes)}. The site's settings are for Stripe now.`);
  try {
    await requireLiveMain(ctx);
  } catch (err) {
    log.log(`${label}: the site changes over with its next release. ${err.message}`);
    return 0;
  }
  if (await noteStripeStart(ctx, 'changing') === 'replaced') return replaced();
  await deploy(ctx, { after: now(), fresh: true, sameVersion: true });
  log.log(`${label}: request ${appId} was deployed at its own version. The site says when it sells with Stripe.`);
  return 0;
}

/** Say on the site's ended mark how the move went. A site that is already open again is left alone. */
function noteReconnect({ projectId, deps: { clientDb, now } }, state) {
  const client = clientDb(projectId);
  return client.runTransaction(async (tx) => {
    const ref = client.collection('ticket_catalog').doc('connection');
    if ((await tx.get(ref)).data()?.ended === true) tx.set(ref, { reconnect: { state, at: new Date(now()) } }, { merge: true });
    return true;
  });
}

/**
 * The workflow's last step after a failed or cancelled run: tell the site, so
 * its Ticketing page can say so, and tell the operators. The ended mark stays,
 * so paid sales stay closed. A site that is already open again is left alone.
 * @returns {Promise<number>} the exit code
 */
async function connectStripeStopped({ appId, deps }) {
  const { log } = deps;
  const label = 'connect Stripe';
  const { code, ctx } = await builtClient(label, appId, deps);
  if (!ctx) return code;
  if (startingStripe(ctx.app)) return startStripeStopped(ctx, label);
  const told = await quietly(ctx, 'the note on the site', () => noteReconnect(ctx, 'failed'));
  const sent = await quietly(ctx, 'the operator alert', () => notifyOperators(consoleDeps(ctx), {
    orgId: ctx.app.orgId, appId, eventName: requestTitle(reviewedAnswers(ctx.app)), site: siteNameOf(ctx.app), kind: 'site-unavailable',
    problem: 'An Owner connected Stripe again, but the site did not get the new key. Paid sales are still closed. Read the workflow run, then follow Deploy Runbook 12.5.1.',
  }));
  log.log(`${label}: request ${appId} stopped. Paid sales stay closed.`);
  return told && sent !== false ? 0 : 1;
}

/** A first connection that stopped. Once its settings are written, the next release changes the site over anyway. */
async function startStripeStopped(ctx, label) {
  const { appId, app, deps: { log } } = ctx;
  const saved = ['saved', 'changing'].includes(app.stripeStart.state);
  const told = await quietly(ctx, 'the note on the site', () => noteStripeStart(ctx, saved ? 'saved' : 'failed'));
  const sent = await quietly(ctx, 'the operator alert', () => notifyOperators(consoleDeps(ctx), {
    orgId: app.orgId, appId, eventName: requestTitle(reviewedAnswers(app)), site: siteNameOf(app), kind: 'site-unavailable',
    problem: `An Owner connected a first Stripe account, but the ${saved ? 'deploy that changes the site over' : 'move to Stripe'} did not finish. Paid sales are closed. Read the workflow run, then follow Deploy Runbook 12.5.2.`,
  }));
  log.log(`${label}: request ${appId} stopped. Paid sales stay closed.`);
  return told && sent !== false ? 0 : 1;
}

const cleanupLogOn = (policy) => (policy.auditConfigs || []).some(({ service, auditLogConfigs = [] }) => (
  [CLEANUP_LOG_SERVICE, 'allServices'].includes(service)
  && auditLogConfigs.some(({ logType, exemptedMembers = [] }) => logType === 'DATA_WRITE' && exemptedMembers.length === 0)
));

/** Google writes a dry run's deletions only to this log, which is off by default. */
async function turnOnCleanupLog(ctx) {
  const resource = projectResource(ctx);
  const read = { readJson: { options: { requestedPolicyVersion: 3 } } };
  const policy = await readPolicy(ctx, 'cleanup log', resource, read);
  if (cleanupLogOn(policy)) return false;
  const entry = { logType: 'DATA_WRITE' };
  const configs = structuredClone(policy.auditConfigs || []);
  const own = configs.find(({ service }) => service === CLEANUP_LOG_SERVICE);
  if (own) own.auditLogConfigs = [...(own.auditLogConfigs || []).filter(({ logType }) => logType !== entry.logType), entry];
  else configs.push({ service: CLEANUP_LOG_SERVICE, auditLogConfigs: [entry] });
  // Without a mask Google ignores auditConfigs. With this one it leaves the grants alone.
  await google(ctx, 'cleanup log: write', `${resource}:setIamPolicy`, {
    method: 'POST', json: { policy: { ...policy, auditConfigs: configs }, updateMask: 'auditConfigs,etag' },
  });
  if (!cleanupLogOn(await readPolicy(ctx, 'cleanup log readback', resource, read))) throw new Error('the cleanup log setting is unconfirmed');
  return true;
}

/** What the cleanup would have deleted lately, from the provider's own log. */
async function readDryRunDeletions(ctx, repositoryName) {
  const filter = [
    `logName="projects/${ctx.projectId}/logs/cloudaudit.googleapis.com%2Fdata_access"`,
    `protoPayload.serviceName="${CLEANUP_LOG_SERVICE}"`,
    `protoPayload.request.parent:"${repositoryName}/packages/"`,
    'protoPayload.request.validateOnly=true',
    `timestamp>="${new Date(ctx.deps.now() - CLEANUP_LOG_MS).toISOString()}"`,
  ].join(' AND ');
  const entries = [];
  let pageToken = '';
  do {
    const page = await google(ctx, 'read the dry-run deletion log', `${LOGGING}/entries:list`, {
      method: 'POST', readOnly: true, clientQuota: true,
      json: { resourceNames: [`projects/${ctx.projectId}`], filter, orderBy: 'timestamp desc', pageSize: 1000, ...(pageToken ? { pageToken } : {}) },
    });
    entries.push(...(page.entries || []));
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  return entries;
}

async function readPublisherCleanup(ctx, region) {
  const parent = `projects/${ctx.projectId}/locations/${region}`;
  const repositoryName = `${parent}/repositories/${PUBLISHER_REPOSITORY}`;
  const repository = await google(ctx, 'read the publisher repository', `${ARTIFACTS}/${repositoryName}`, { allow: [404] });
  if (!repository) throw new Error('the client has no publisher repository');

  const versions = [];
  let pageToken = '';
  do {
    const query = new URLSearchParams({ view: 'FULL', pageSize: '1000', ...(pageToken ? { pageToken } : {}) });
    const page = await google(ctx, 'read the publisher images', `${ARTIFACTS}/${repositoryName}/packages/${PUBLISHER_IMAGE}/versions?${query}`);
    versions.push(...(page.versions || []));
    pageToken = page.nextPageToken || '';
  } while (pageToken);

  const job = await google(ctx, 'read the publisher job', `${RUN}/${parent}/jobs/${PUBLISHER_JOB}`);

  let deletions = [];
  if (!hasPublisherRetention(repository)) {
    try {
      deletions = await readDryRunDeletions(ctx, repositoryName);
    } catch (err) {
      // The mode and the images are worth reporting without the log.
      if (!err.status) throw err;
      deletions = null;
    }
  }

  return {
    count: versions.length,
    logEntries: deletions ? deletions.length : 'unread',
    ...reviewPublisherCleanup({
      repository,
      versions,
      jobImage: job.template?.template?.containers?.[0]?.image,
      imageBase: `${region}-docker.pkg.dev/${ctx.projectId}/${PUBLISHER_REPOSITORY}/${PUBLISHER_IMAGE}`,
      deletions,
    }),
  };
}

/** Every member of a policy, one line each, so two policies compare without their order. */
const policyLines = (bindings) => bindings
  .flatMap(({ role, condition, members = [] }) => members.map((member) => JSON.stringify([role, member, condition ?? null]))).sort();

/**
 * Take the automatic Editor role from the compute account of one finished
 * client (issue #2489). A build never runs again on a finished site, so its
 * own removal cannot reach one. `check` prints the plan. `apply` writes only
 * when the plan is ready with nothing to add, and writes nothing but that one
 * member of that one binding.
 */
async function editorRemoval({ appId, action, deps }) {
  const { log } = deps;
  const { code, ctx } = await builtClient('editor removal', appId, deps);
  if (!ctx) return code;
  const label = `editor removal: request ${appId}`;
  // Here, because the plan reads COMPUTE_ROLES from this file.
  const { EDITOR, readPlan, report } = require('./compute-editor-plan.cjs');
  try {
    const { region } = await publisherTarget(ctx, 'editor removal');
    const request = (url, { method, body, allow404 = false } = {}) => google(ctx, 'editor removal: read', url, {
      method, json: body, readOnly: true, allow: allow404 ? [404] : [],
    });
    const read = () => readPlan({ projectId: ctx.projectId, region, request });
    const plan = await read();
    report(log, label, plan);
    if (action === 'check') return plan.ready ? 0 : 1;
    if (!plan.ready || plan.add.length > 0) throw new Error('not applied: the account needs another role first');
    if (plan.remove.length === 0) return 0;
    const editor = { role: EDITOR, member: plan.member };
    await grant(ctx, 'editor removal', projectResource(ctx), [], { readJson: { options: { requestedPolicyVersion: 3 } }, revoke: [editor] });
    const after = await read();
    const expected = policyLines(plan.projectBindings).filter((line) => line !== JSON.stringify([EDITOR, plan.member, null]));
    if (after.remove.length > 0) throw new Error('the account still has the role');
    if (JSON.stringify(policyLines(after.projectBindings)) !== JSON.stringify(expected)) {
      throw new Error('the role is gone, but another project permission changed at the same time. Compare the project permissions by hand');
    }
    if (!after.ready) throw new Error('the role is gone, but the plan is not ready any more');
    log.log(`${label} removed ${EDITOR} from the compute account and read it back. The ${expected.length} other project permissions are the same.`);
    return 0;
  } catch (err) {
    log.error(`${label} failed:`, err.message);
    return 1;
  }
}

/**
 * The address log rule of one completed client (docs/DEPLOY_RUNBOOK.md §12.3).
 * `check` only reads, and fails when the rule is not right. `apply` sets it.
 * @returns {Promise<number>} the exit code
 */
async function addressLogRule({ appId, action, deps }) {
  const { log } = deps;
  const { code, ctx } = await builtClient('address log rule', appId, deps);
  if (!ctx) return code;
  const label = `address log rule: request ${appId}`;
  try {
    await requireOwnProject(ctx, 'address log rule');
    if (action === 'apply') {
      if (await enableService(ctx, 'logging.googleapis.com')) log.log(`${label} enabled logging.googleapis.com`);
      log.log(`${label} ${await setAddressLogRule(ctx) ? 'set and read back' : 'already right'}`);
      return 0;
    }
    const state = await readAddressLogRule(ctx);
    log.log(`${label} is ${state}. It covers ${PRIVATE_ADDRESS_FUNCTIONS.join(', ')}.`);
    return state === 'right' ? 0 : 1;
  } catch (err) {
    log.error(`${label} failed:`, err.message);
    return 1;
  }
}

/** The website's answer, by name or straight from Hosting's address. */
async function websiteStatus(ctx, address) {
  try {
    if (address) return await ctx.deps.statusAt(address, ctx.domain);
    const response = await ctx.deps.fetch(`https://${ctx.domain}/`, { redirect: 'manual', signal: AbortSignal.timeout(HTTPS_PROBE_MS) });
    await response.body?.cancel();
    return response.status;
  } catch {
    return 0;
  }
}

/** Whether visitors get the website and Hosting still accepts the name. */
async function websiteWorks(ctx, before) {
  const custom = await google(ctx, 'read the web address', `${HOSTING}/projects/${ctx.projectId}/sites/${ctx.site}/customDomains/${ctx.domain}`);
  return custom.hostState === 'HOST_ACTIVE' && custom.ownershipState === 'OWNERSHIP_ACTIVE' && !custom.issues?.length
    && await websiteStatus(ctx) === before && await websiteStatus(ctx, HOSTING_ADDRESS) === before;
}

/**
 * Change the CNAME of a live site to an A record, and put it back when the
 * website stops working. `swap` is saved in `resources.mailSwap` until one of
 * the two is done, so the next run can finish a run that stopped between them.
 */
async function moveOffCname(ctx, swap) {
  await rememberResources(ctx, { mailSwap: swap });
  let reason = 'the website or its Hosting state is not right';
  try {
    await pointAtHosting(ctx);
    // The old record can stay in DNS caches for its whole time to live.
    await ctx.deps.sleep(CNAME_TTL_MS);
    const expected = hostingRecords(ctx);
    for (let poll = 0; poll < WEBSITE_POLLS; poll += 1) {
      if (!(await authoritativeDnsReady(ctx, expected))) {
        reason = 'the name servers did not publish the new address records';
      } else if (await websiteWorks(ctx, swap.before).catch((err) => {
        reason = err.message;
        return false;
      })) {
        await rememberResources(ctx, { mailSwap: null });
        return;
      }
      await ctx.deps.sleep(MINUTE);
    }
  } catch (err) {
    reason = err.message;
  }
  const records = await hostRecords(ctx);
  if (!records.some((record) => record.type === 'CNAME')) {
    const ours = records.filter((record) => (record.type === 'A' && record.content === HOSTING_ADDRESS)
      || (record.type === 'TXT' && plainContent(record) === `hosting-site=${ctx.site}`)
      || (record.type === 'MX' && plainContent(record) === MAIL_SERVER));
    await swapRecords(ctx, ours, [{ type: 'CNAME', content: swap.cname }]);
  }
  await rememberResources(ctx, { mailSwap: null });
  throw new Error(`${reason}. The CNAME is back, and the website answers ${await websiteStatus(ctx) || 'nothing'}`);
}

/**
 * Turn on mail to the address of one completed site (docs/DEPLOY_RUNBOOK.md
 * §12.3.1). `check` only reads, and says what `apply` would change.
 * @returns {Promise<number>} the exit code
 */
async function siteMail({ appId, action, deps }) {
  const { log } = deps;
  const { code, ctx } = await builtClient('site mail', appId, deps);
  if (!ctx) return code;
  const label = `site mail: request ${appId}`;
  try {
    const { region } = await publisherTarget(ctx, 'site mail');
    const { domain, site } = ctx.resources;
    if (!site || !domain || domain !== siteAddress(siteNameOf(ctx.app))) throw new Error('the build record does not hold this site\'s address');
    Object.assign(ctx, { region, domain, site, clientSecrets: deps.clientSecrets(ctx.projectId) });

    const records = await hostRecords(ctx);
    refuseOtherMailServer(ctx, records);
    const cname = records.find((record) => record.type === 'CNAME');
    const [before, direct] = [await websiteStatus(ctx), await websiteStatus(ctx, HOSTING_ADDRESS)];
    const hook = await deps.fetch(functionUrl(ctx, 'receiveSiteMail'), { signal: AbortSignal.timeout(HTTPS_PROBE_MS) });
    const config = deps.clientDb(ctx.projectId).collection('config');
    const [mail, bootstrap] = await Promise.all(['mail', 'bootstrap'].map(async (id) => (await config.doc(id).get()).data()));
    const owners = ownersOf(bootstrap).length;
    const [serverToken, basicAuth] = await Promise.all(['EMAIL_PROVIDER_API_KEY', 'EMAIL_WEBHOOK_BASIC_AUTH'].map((id) => ctx.clientSecrets.readSecret(id)));

    log.log(`${label} website ${before || 'no answer'}, from Hosting's address ${direct || 'no answer'}`);
    log.log(`${label} records at ${domain}: ${records.map((record) => record.type).sort().join(', ') || 'none'}`);
    log.log(`${label} mail goes to ${mail?.recipients?.length ? `${mail.recipients.length} addresses from Event settings` : `the Owners (${owners})`}`);
    const stopped = ctx.resources.mailSwap;
    const problems = [
      // A run that stopped in the middle is finished or undone, whatever the website answers now.
      ...(stopped || (before >= 200 && before < 400) ? [] : ['the website does not answer']),
      ...(stopped || direct === before ? [] : ['Hosting\'s address does not give the same website']),
      ...(hook.status === 405 ? [] : [`receiveSiteMail answers ${hook.status}, not 405. Deploy the site first`]),
      ...(owners ? [] : ['the site has no Owner to get the mail']),
      ...(serverToken && basicAuth?.includes(':') ? [] : ['the mail secrets are missing']),
    ];
    if (problems.length) throw new Error(problems.join('; '));
    if (action === 'check') {
      if (stopped) log.log(`${label} an earlier run stopped in the middle. apply finishes it, or puts the CNAME back when the website does not work`);
      log.log(`${label} ready. apply ${cname ? 'changes the CNAME to an A and a TXT record, then ' : ''}sets the MX record, the Postmark inbound domain and the webhook where they are missing`);
      return 0;
    }

    const swap = stopped || (cname && { cname: plainContent(cname), before });
    if (swap) {
      await moveOffCname(ctx, swap);
      log.log(`${label} the CNAME is now an A record, and the website works`);
    }
    const changed = await receiveMail(ctx, { serverToken, basicAuth });
    await rememberResources(ctx, { mailReceiving: 'done' });
    const after = await websiteStatus(ctx);
    if (after !== (swap || { before }).before) throw new Error(`mail is on, but the website now answers ${after || 'nothing'}`);
    log.log(`${label} ${changed ? 'mail is on' : 'mail was already on'}. Website ${after}`);
    return 0;
  } catch (err) {
    log.error(`${label} failed:`, err.message);
    return 1;
  }
}

/**
 * Turn on the publisher image cleanup for one completed client
 * (docs/DEPLOY_RUNBOOK.md §9.4). `check` only reads. `prepare` sets the policy
 * in dry-run mode and turns on the log of what it would delete. `apply` makes
 * the policy delete, and refuses unless the check finds no problem.
 * @returns {Promise<number>} the exit code
 */
async function publisherCleanup({ appId, action, deps }) {
  const { log } = deps;
  const { code, ctx } = await builtClient('publisher cleanup', appId, deps);
  if (!ctx) return code;
  const label = `publisher cleanup: request ${appId}`;
  try {
    const { region } = await publisherTarget(ctx, 'publisher cleanup');
    const repositories = `${ARTIFACTS}/projects/${ctx.projectId}/locations/${region}/repositories`;
    if (action === 'prepare') {
      const notes = [];
      const { before, changed } = await retainPublisherImages(google.bind(null, ctx), repositories, { apply: true, dryRun: true });
      if (!before) throw new Error('the client has no publisher repository');
      if (changed) notes.push('set the policy in dry-run mode');
      if (await enableService(ctx, 'logging.googleapis.com')) notes.push('enabled logging.googleapis.com');
      if (await turnOnCleanupLog(ctx)) notes.push('turned on the cleanup log');
      log.log(`${label} ${summary(notes)}. Google writes the first dry run within about a day.`);
      return 0;
    }
    const state = await readPublisherCleanup(ctx, region);
    const describe = ({ digest, tags }) => `${digest.slice(0, 19)} (${tags.join(', ') || 'no tag'})`;
    log.log(`${label} mode: ${state.active ? 'active' : 'not active'}; images: ${state.count}; dry-run log entries: ${state.logEntries}`);
    log.log(`${label} keeps: ${state.kept.map(describe).join('; ') || 'nothing'}`);
    log.log(`${label} image in use: ${state.current ? describe(state.current) : 'not found'}`);
    for (const problem of state.problems) log.log(`${label} problem: ${problem}`);
    if (action === 'check') return 0;
    if (state.problems.length > 0) throw new Error('not applied');
    const { changed } = await retainPublisherImages(google.bind(null, ctx), repositories, { apply: true });
    log.log(`${label} ${changed ? 'policy applied and read back' : 'policy already active'}. Google deletes the older images within about a day.`);
    return 0;
  } catch (err) {
    log.error(`${label} failed:`, err.message);
    return 1;
  }
}

/**
 * Give the operators in EVENT_PROJECT_OWNER_EMAILS ownership of every built
 * client's project (or Project IAM Admin where Google refuses Owner). One
 * project's failure does not stop the others and fails the run.
 * @returns {Promise<number>} the exit code
 */
async function syncOwners({ deps }) {
  const { db, log } = deps;
  if (projectOwnerEmails({ deps }).length === 0) {
    log.error('owner sync: the run has no value for EVENT_PROJECT_OWNER_EMAILS');
    return 2;
  }
  const built = await Promise.all(CONSOLE_REQUEST_GROUPS.built.map((status) => db.collection('applications').where('status', '==', status).get()));
  let failed = 0;
  let checked = 0;
  for (const app of built.flatMap((snap) => snap.docs)) {
    checked += 1;
    const { ctx } = await builtClient('owner sync', app.id, deps);
    if (!ctx) {
      failed += 1;
      continue;
    }
    try {
      await requireOwnProject(ctx, 'owner sync');
      // Actions logs are public, so no address is printed.
      for (const { role } of await grantProjectOwners(ctx)) log.log(`owner sync: ${app.id} an operator holds ${role}, read back`);
    } catch (err) {
      failed += 1;
      log.error(`owner sync: ${app.id} failed:`, err.message);
    }
  }
  log.log(`owner sync: ${checked} client project${checked === 1 ? '' : 's'}, ${failed} failed`);
  return failed > 0 ? 1 : 0;
}

/**
 * The team sync (#839): each built site gets its console team's
 * changes since the build, without a rebuild. A site with no project or no
 * config/bootstrap is skipped with a warning. Any other failure does not
 * stop the others, and fails the run so an operator sees it. The sync then
 * stays owed (console/functions/src/teamSync.cjs), and the console starts it again.
 * @returns {Promise<number>} the exit code
 */
async function syncTeams({ deps }) {
  const { db, clientDb, log, now } = deps;
  const support = supportAdminEmails({ deps });
  // An empty list here would sync support out of every site.
  if (support.length === 0) {
    log.error('team sync: the run has no value for EVENT_SUPPORT_ADMIN_EMAILS');
    return 2;
  }
  // Before the reads: a change saved during this run is then still owed.
  const change = await readChange(db);
  const built = await Promise.all(CONSOLE_REQUEST_GROUPS.built.map((status) => db.collection('applications').where('status', '==', status).get()));
  let failed = 0;
  for (const app of built.flatMap((snap) => snap.docs)) {
    try {
      const projectId = (await db.collection(BUILD_COLLECTION).doc(app.id).get()).data()?.resources?.projectId;
      if (!projectId) {
        log.warn(`team sync: ${app.id} skipped: the build record has no project`);
        continue;
      }
      const team = await consoleTeam(db, app.data().orgId, now);
      const { result, review } = await syncTeamAccess({ db: clientDb(projectId), team, support, now });
      logTeamReview(deps, app.id, review);
      if (result === 'no-site') {
        log.warn(`team sync: ${app.id} skipped: the site has no config/bootstrap`);
        continue;
      }
      if (result === 'last-operator') throw new Error('not synced: it would remove the last operator');
      log.log(`team sync: ${app.id} ${result}`);
    } catch (err) {
      failed += 1;
      log.error(`team sync: ${app.id} failed:`, err.message);
    }
  }
  if (failed === 0) await recordTeamSync(db, change, new Date(now()));
  return failed > 0 ? 1 : 0;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  if (argv.length === 1 && argv[0] === '--sync-teams') return { syncTeams: true };
  if (argv.length === 1 && argv[0] === '--sync-owners') return { syncOwners: true };
  const args = { appId: '', testMode: false, markStopped: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--application') {
      args.appId = argv[i + 1] || '';
      i += 1;
    } else if (argv[i] === '--test-mode') args.testMode = true;
    else if (argv[i] === '--mark-stopped') args.markStopped = true;
    else if (argv[i] === '--guard-attempt') args.guardAttempt = true;
    else if (argv[i] === '--check-capacity') args.checkCapacity = true;
    else if (argv[i] === '--sync-access') args.syncAccess = true;
    else if (argv[i] === '--sync-event-mount') args.syncEventMount = true;
    else if (argv[i] === '--sync-publisher') args.syncPublisher = true;
    else if (argv[i] === '--connect-stripe') args.connectStripe = true;
    else if (argv[i] === '--connect-stripe-stopped') args.connectStripeStopped = true;
    else if (argv[i] === '--publisher-cleanup') {
      args.publisherCleanup = argv[i + 1] || '';
      if (!PUBLISHER_CLEANUP_ACTIONS.includes(args.publisherCleanup)) return null;
      i += 1;
    } else if (argv[i] === '--editor-removal') {
      args.editorRemoval = argv[i + 1] || '';
      if (!EDITOR_REMOVAL_ACTIONS.includes(args.editorRemoval)) return null;
      i += 1;
    } else if (argv[i] === '--address-log-rule') {
      // With no action it only checks.
      const named = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--');
      args.addressLogRule = named ? argv[i + 1] : 'check';
      if (!ADDRESS_LOG_RULE_ACTIONS.includes(args.addressLogRule)) return null;
      if (named) i += 1;
    } else if (argv[i] === '--site-mail') {
      args.siteMail = argv[i + 1] || '';
      if (!SITE_MAIL_ACTIONS.includes(args.siteMail)) return null;
      i += 1;
    }
    else return null;
  }
  const syncs = [args.syncAccess, args.syncEventMount, args.syncPublisher, args.connectStripe, args.connectStripeStopped, args.publisherCleanup, args.editorRemoval, args.addressLogRule, args.siteMail].filter(Boolean).length;
  return APP_ID_RE.test(args.appId)
    && !(args.guardAttempt && (args.testMode || args.markStopped || syncs > 0))
    && !(args.checkCapacity && (args.guardAttempt || args.testMode || args.markStopped || syncs > 0))
    && !(syncs > 0 && (args.testMode || args.markStopped))
    && syncs <= 1 ? args : null;
}

function realDeps(env) {
  const { applicationDefault, getApps, initializeApp } = require('firebase-admin/app');
  const { getFirestore } = require('firebase-admin/firestore');
  const { createSecretStore } = require('../console/functions/src/secretStore.cjs');
  const { createPostmarkMailer } = require('../console/functions/src/mailer.cjs');
  const { execFile, spawn } = require('node:child_process');

  const credential = applicationDefault();
  const appFor = (projectId) => getApps().find((item) => item.name === projectId) || initializeApp({ credential, projectId }, projectId);
  const firestoreFor = (projectId) => getFirestore(appFor(projectId));
  const storeFor = (projectId) => createSecretStore({
    projectId, getAccessToken: () => credential.getAccessToken(), fetch: globalThis.fetch, log: console,
  });
  return {
    env,
    fetch: globalThis.fetch,
    getAccessToken: () => credential.getAccessToken(),
    dig: (server, owner, type) => new Promise((resolve, reject) => {
      execFile('dig', ['-r', `@${server}`, owner, type, '+norecurse', '+noall', '+comments', '+answer', '+time=3', '+tries=1'], {
        // End a stalled DNS call. The provision job limits the publication wait.
        timeout: 8_000, env: { PATH: process.env.PATH },
      }, (error, result) => {
        if (!error) resolve(result);
        else if (error.killed || typeof error.code === 'number') resolve('');
        else reject(new Error('dns: the dig command could not start'));
      });
    }),
    // One web server's answer for a site, whatever DNS says about the name.
    statusAt: (address, host) => new Promise((resolve, reject) => {
      https.get({ host: address, servername: host, path: '/', headers: { Host: host }, timeout: HTTPS_PROBE_MS }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on('timeout', function stop() { this.destroy(new Error('no answer')); }).on('error', reject);
    }),
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    now: Date.now,
    log: console,
    db: firestoreFor(env.CONSOLE_PROJECT_ID),
    routeMaps: createRouteMapStore({
      bucket: env.CONSOLE_CLIENT_ROUTE_MAP_BUCKET,
      getStorage: () => require('firebase-admin/storage').getStorage(appFor(env.CONSOLE_PROJECT_ID)),
    }),
    clientDb: firestoreFor,
    consoleSecrets: storeFor(env.CONSOLE_PROJECT_ID),
    clientSecrets: storeFor,
    mailer: createPostmarkMailer({ token: env.CONSOLE_POSTMARK_TOKEN || 'unset', from: env.CONSOLE_MAIL_FROM || 'unset', fetch: globalThis.fetch }),
    writeAnswers: async (answers) => {
      const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'provision-')), 'answers.json');
      fs.writeFileSync(file, JSON.stringify(answers), { mode: 0o600 });
      return file;
    },
    runCommand: (command, args, options) => new Promise((resolve, reject) => {
      // A hung child fails its step and leaves a retry, instead of holding the build to the job's limit.
      const child = spawn(command, args, { env: options.env, stdio: ['ignore', 'pipe', 'inherit'], timeout: COMMAND_TIMEOUT_MS });
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk;
        process.stdout.write(chunk);
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, output }));
    }),
  };
}

async function main(argv = process.argv.slice(2), env = process.env, makeDeps = realDeps) {
  const args = parseArgs(argv);
  if (!args) {
    console.error('Usage: provision-client.cjs --application <id> [--test-mode | --guard-attempt | --check-capacity | --mark-stopped | --sync-access | --sync-event-mount | --sync-publisher | --connect-stripe | --connect-stripe-stopped | --publisher-cleanup check|prepare|apply | --editor-removal check|apply | --address-log-rule [check|apply] | --site-mail check|apply] | --sync-teams | --sync-owners');
    return 2;
  }
  const deps = makeDeps(env);
  if (args.syncTeams) return syncTeams({ deps });
  if (args.syncOwners) return syncOwners({ deps });
  if (args.checkCapacity) return checkProvisionCapacity({ appId: args.appId, deps });
  if (args.guardAttempt) {
    if (!APP_ID_RE.test(env.PROVISION_ATTEMPT_ID || '')) return 2;
    console.log(`proceed=${await guardProvisionAttempt({ appId: args.appId, attemptId: env.PROVISION_ATTEMPT_ID, db: deps.db })}`);
    return 0;
  }
  if (args.markStopped) return markStopped({ appId: args.appId, runId: env.GITHUB_RUN_ID, deps });
  if (args.syncAccess) return syncAccess({ appId: args.appId, deps });
  if (args.syncEventMount) return syncEventMount({ appId: args.appId, deps });
  if (args.syncPublisher) return syncPublisher({ appId: args.appId, deps });
  if (args.connectStripe) return connectStripe({ appId: args.appId, deps });
  if (args.connectStripeStopped) return connectStripeStopped({ appId: args.appId, deps });
  if (args.publisherCleanup) return publisherCleanup({ appId: args.appId, action: args.publisherCleanup, deps });
  if (args.editorRemoval) return editorRemoval({ appId: args.appId, action: args.editorRemoval, deps });
  if (args.addressLogRule) return addressLogRule({ appId: args.appId, action: args.addressLogRule, deps });
  if (args.siteMail) return siteMail({ appId: args.appId, action: args.siteMail, deps });
  return provision({ appId: args.appId, testMode: args.testMode, deps });
}

if (require.main === module) {
  main().then((code) => {
    // Firestore handles keep the process open.
    process.exit(code);
  }).catch((err) => {
    console.error('provision-client failed:', err.message);
    process.exit(1);
  });
}

module.exports = { ADDRESS_LOG_RULE, COMPUTE_ROLES, PUBLISHER_ROLES, SERVICES, STEPS, addressLogRule, brandingProblem, checkProvisionCapacity, connectStripe, connectStripeStopped, editorRemoval, guardProvisionAttempt, main, markStopped, parseArgs, provision, publisherCleanup, requiredRecords, siteMail, syncAccess, syncEventMount, syncOwners, syncPublisher, syncTeams };
