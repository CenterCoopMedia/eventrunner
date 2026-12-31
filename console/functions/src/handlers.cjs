'use strict';

/**
 * Deploy wiring: each console action becomes one HTTP function. The web
 * app calls them at `/api/<name>` through the Hosting rewrites in
 * console/firebase.json. Nothing here runs in the unit tests except the
 * shape check in handlers.test.cjs; the actions take every dependency as
 * an argument.
 *
 * Settings (console project only, never a client project):
 *   CONSOLE_PUBLIC_URL       the console address, for invite links
 *   CONSOLE_MAIL_FROM        the sender of invite emails
 *   CONSOLE_ALLOWED_ORIGINS  extra origins for a local dev server
 *   CONSOLE_POSTMARK_TOKEN   secret: the Postmark server token
 *   CONSOLE_STRIPE_CLIENT_ID           the Stripe Connect client id; unset means not available yet
 *   CONSOLE_EVENTBRITE_CLIENT_ID       the Eventbrite app key; unset means not available yet
 *   CONSOLE_STRIPE_SECRET_KEY          secret: CCM's Stripe key, for the Connect platform
 *   CONSOLE_STRIPE_WEBHOOK_SECRET      secret: signing secret of the shared live Connect endpoint
 *   CONSOLE_EVENTBRITE_CLIENT_SECRET   secret: the Eventbrite app's client secret
 *   CONSOLE_GITHUB_APP_ID              the console's GitHub App, which starts the build
 *   CONSOLE_GITHUB_INSTALLATION_ID     that App's installation on the repository
 *   CONSOLE_GITHUB_REPOSITORY          the repository, as owner/name
 *   CONSOLE_GITHUB_APP_PRIVATE_KEY     secret: that App's private key
 *   CONSOLE_TEST_MODE                  'true' on a rehearsal console: its builds run in test mode, so a test-mode account passes
 *   CONSOLE_GITHUB_REPOSITORY also names the only repository whose report-outcome workflow may call reportOutcome
 *   CONSOLE_REPORT_INTAKE_URL          where "Report a problem" sends reports (the operator's triage service)
 *   CONSOLE_REPORT_PROJECTS            extra client projects whose admins may report, for sites from before the console
 *   CONSOLE_REPORT_SYNTHETIC_UIDS      `<project>:<uid>` reporters of the post-deploy report check: kept, emailed, never sent to triage
 *   CONSOLE_REPORT_INTAKE_SECRET       secret: the triage service's intake key
 *   CONSOLE_REPORT_ACCESS_ID           secret: the access-gate service token id for that intake path
 *   CONSOLE_REPORT_ACCESS_SECRET       secret: that service token's secret
 */

const { applyCors, openEndpoint, parseAllowedOrigins, postEndpoint } = require('./http.cjs');
const { getTeam, listOrganizations } = require('./organizations.cjs');
const { deleteOrganization } = require('./organizationDelete.cjs');
const { acceptInvite, getInvite, inviteMember, withdrawInvite } = require('./invites.cjs');
const { changeMemberRole, removeMember } = require('./members.cjs');
const { getApplication, listApplications } = require('./applications.cjs');
const { saveApplicationStep } = require('./applicationSave.cjs');
const { withdrawApplication } = require('./applicationStatus.cjs');
const { checkWebAddress } = require('./siteNames.cjs');
const { consentEventMount, manageEventMount } = require('./clientHostEnrollment.cjs');
const { createRouteMapStore } = require('./clientHostMapStore.cjs');
const { getApplicationForReview, listApplicationsForReview } = require('./reviewQueue.cjs');
const { closeApplication, declineApplication, launchApplication } = require('./reviewDecisions.cjs');
const { deleteSpamApplication, runRetention } = require('./cleanup.cjs');
const { getConsoleSettings, saveAgreement, saveConsoleSettings } = require('./consoleSettings.cjs');
const { acceptAgreement, getAgreement } = require('./agreementAcceptance.cjs');
const {
  createSignupLink, getSignupLink, listSignupLinks, redeemSignupLink, revokeSignupLink,
} = require('./signupLinks.cjs');
const { createStartBuild } = require('./buildDispatch.cjs');
const { reportSilentBuilds, retryBuild } = require('./buildRetry.cjs');
const { deploymentHistory, listDeployments, redeploySite, stopBuild } = require('./deployments.cjs');
const { createDeploymentRuns } = require('./deploymentRuns.cjs');
const { checkSiteHealth } = require('./siteHealth.cjs');
const { createWorkflowDispatcher } = require('./workflowDispatch.cjs');
const { STATE_DOCUMENT, startOwedTeamSync } = require('./teamSync.cjs');
const {
  chooseEventbriteEvent, completeConnection, disconnectAccount, listEventbriteEvents, startConnection, stripeDisconnectContext,
} = require('./connections.cjs');
const { connectionsAvailable, createConnectors } = require('./connectors.cjs');
const { REPORT_ALLOWED_HEADERS, reportOriginAllowed, reportProblemHandler, sendReportArrivalMail } = require('./problemReports.cjs');
const { getProblemReportReceipts, readProblemReportScreenshot } = require('./problemReportReceipts.cjs');
const { reportOutcomeHandler } = require('./problemReportOutcome.cjs');
const { emailReconcileHandler, startEmailReconcile } = require('./emailReconcile.cjs');
const { checkSiteErrors, listSiteErrors, resolveSiteErrors, siteErrorsHandler } = require('./siteErrors.cjs');
const { googleTokenVerifier } = require('./siteIdentity.cjs');
const { finishSiteStripe, siteStripeReturn, siteStripeStarted, siteStripeState, startSiteStripe } = require('./siteStripe.cjs');
const { reportCheckHandler } = require('./problemReportCheck.cjs');
const { freshScreenshotAuth } = require('shared/screenshots');
const { mailAddressProblem } = require('shared/mailHost');
const { STRIPE_WEBHOOK_FUNCTION, STRIPE_WEBHOOK_SECRET, stripeConnectWebhook } = require('./stripeWebhooks.cjs');
const { defaultApp } = require('./adminApp.cjs');

// Fixed, not a setting: console/firebase.json routes every /api/<name> to
// this region, and the web app calls only those routes. Moving the console
// means changing both files together.
const REGION = 'us-central1';
// Daily, at a quiet hour. The job is safe to run again at any time.
const RETENTION_SCHEDULE = 'every day 04:17';
const BUILD_WATCH_SCHEDULE = 'every 60 minutes';

const ENDPOINTS = Object.freeze({
  listOrganizations: { action: listOrganizations },
  deleteOrganization: { action: deleteOrganization, connect: true },
  getTeam: { action: getTeam },
  inviteMember: { action: inviteMember, mail: true },
  getInvite: { action: getInvite },
  acceptInvite: { action: acceptInvite },
  withdrawInvite: { action: withdrawInvite },
  changeMemberRole: { action: changeMemberRole },
  removeMember: { action: removeMember },
  getApplication: { action: getApplication },
  listApplications: { action: listApplications },
  saveApplicationStep: { action: saveApplicationStep },
  checkWebAddress: { action: checkWebAddress },
  consentEventMount: { action: consentEventMount },
  manageEventMount: { action: manageEventMount },
  withdrawApplication: { action: withdrawApplication, mail: true },
  // Signup links and the agreement (ADR 0007).
  createSignupLink: { action: createSignupLink, mail: true },
  listSignupLinks: { action: listSignupLinks },
  revokeSignupLink: { action: revokeSignupLink },
  getSignupLink: { action: getSignupLink },
  redeemSignupLink: { action: redeemSignupLink },
  getAgreement: { action: getAgreement },
  acceptAgreement: { action: acceptAgreement, mail: true, build: true, timeoutSeconds: 120 },
  // Operator review (ADR 0007). An Owner can also retry a failed build.
  listApplicationsForReview: { action: listApplicationsForReview },
  getProblemReportReceipts: { action: getProblemReportReceipts, privateRead: true },
  readProblemReportScreenshot: { action: readProblemReportScreenshot, privateRead: true },
  getApplicationForReview: { action: getApplicationForReview },
  declineApplication: { action: declineApplication, mail: true },
  closeApplication: { action: closeApplication, mail: true, connect: true },
  launchApplication: { action: launchApplication, mail: true },
  retryBuild: { action: retryBuild, mail: true, build: true, timeoutSeconds: 120 },
  listDeployments: { action: listDeployments, deployments: true },
  deploymentHistory: { action: deploymentHistory, deployments: true },
  stopBuild: { action: stopBuild, deployments: true, timeoutSeconds: 300 },
  redeploySite: { action: redeploySite, deployments: true },
  listSiteErrors: { action: listSiteErrors },
  checkSiteErrors: { action: checkSiteErrors, github: true },
  resolveSiteErrors: { action: resolveSiteErrors, github: true },
  deleteSpamApplication: { action: deleteSpamApplication, connect: true },
  getConsoleSettings: { action: getConsoleSettings },
  saveConsoleSettings: { action: saveConsoleSettings },
  saveAgreement: { action: saveAgreement },
  // Account connections (ADR 0007).
  startConnection: { action: startConnection, connect: true },
  completeConnection: { action: completeConnection, connect: true },
  disconnectAccount: { action: disconnectAccount, connect: true },
  stripeDisconnectContext: { action: stripeDisconnectContext, connect: true },
  listEventbriteEvents: { action: listEventbriteEvents, connect: true },
  chooseEventbriteEvent: { action: chooseEventbriteEvent, connect: true },
});

/**
 * Connecting Stripe from a client site (siteStripe.cjs). None has a
 * signed-in Console user: the site's server proves itself with its own Google
 * identity (siteIdentity.cjs), and the return page has only the state.
 */
const SITE_ENDPOINTS = Object.freeze({
  startSiteStripe: { action: startSiteStripe, connect: true },
  siteStripeReturn: { action: siteStripeReturn },
  finishSiteStripe: { action: finishSiteStripe, connect: true, github: true },
  siteStripeStarted: { action: siteStripeStarted },
  siteStripeState: { action: siteStripeState },
});

/** Scheduled jobs: not HTTP, so no Hosting rewrite. */
const SCHEDULED = Object.freeze({
  runApplicationRetention: { job: runRetention, schedule: RETENTION_SCHEDULE, connect: true },
  runBuildWatch: { job: reportSilentBuilds, schedule: BUILD_WATCH_SCHEDULE, mail: true, inspectRun: true },
  runSiteHealth: { job: checkSiteHealth, schedule: 'every 15 minutes', mail: true, timeoutSeconds: 540 },
  // GitHub's cron drops most frequent runs, so Cloud Scheduler starts these (workflowDispatch.cjs).
  runEmailReconcileDispatch: { job: startEmailReconcile, schedule: 'every 10 minutes', github: true },
  runTeamSyncDispatch: { job: startOwedTeamSync, schedule: 'every 15 minutes', github: true },
});

// "Report a problem" answers the console and every client site's admin
// panel, so it has its own CORS and sign-in check (problemReports.cjs).
const REPORT_FUNCTION = 'reportProblem';
// Called by the report-outcome workflow with a GitHub OIDC token (problemReportOutcome.cjs).
const REPORT_OUTCOME_FUNCTION = 'reportOutcome';
// Called by the email-reconcile workflow with a GitHub OIDC token (emailReconcile.cjs).
const EMAIL_RECONCILE_FUNCTION = 'emailReconcile';
// Called by the email-reconcile workflow with a GitHub OIDC token (siteErrors.cjs).
const SITE_ERRORS_FUNCTION = 'siteErrors';
// Called by deploy-console.yml's post-deploy report check with a GitHub OIDC token (problemReportCheck.cjs).
const REPORT_CHECK_FUNCTION = 'reportCheck';

const MAIL_METHODS = Object.freeze(['isSuppressed', 'sendInvite', 'sendSignupLink', 'sendStatusChange', 'sendOperatorNotice', 'sendAgreementCopy', 'sendSubmissionAlert', 'sendReportReceived', 'sendReportOutcome']);

let services = null;
function adminServices() {
  if (!services) {
    const { getFirestore } = require('firebase-admin/firestore');
    const { getAuth } = require('firebase-admin/auth');
    const app = defaultApp();
    services = { db: getFirestore(app), auth: getAuth(app) };
  }
  return services;
}

/** `startBuild({ orgId, appId })` defaults to the GitHub dispatch; a test can give its own. */
function buildHandlers({ startBuild } = {}) {
  const { onRequest } = require('firebase-functions/v2/https');
  const { onDocumentCreated, onDocumentWritten } = require('firebase-functions/v2/firestore');
  const { onSchedule } = require('firebase-functions/v2/scheduler');
  const { defineSecret } = require('firebase-functions/params');
  const { createPostmarkMailer } = require('./mailer.cjs');

  const region = REGION;
  const postmarkToken = defineSecret('CONSOLE_POSTMARK_TOKEN');
  const stripeKey = defineSecret('CONSOLE_STRIPE_SECRET_KEY');
  const stripeWebhookSecret = defineSecret(STRIPE_WEBHOOK_SECRET);
  const eventbriteClientSecret = defineSecret('CONSOLE_EVENTBRITE_CLIENT_SECRET');
  const connectSecrets = [stripeKey, eventbriteClientSecret];
  const githubAppKey = defineSecret('CONSOLE_GITHUB_APP_PRIVATE_KEY');

  // Made at send time, so a missing setting is a failed send that the
  // action reports and logs, not a crash before the request is read.
  const lazyMailer = () => {
    const mailer = () => createPostmarkMailer({
      token: postmarkToken.value(),
      from: process.env.CONSOLE_MAIL_FROM || '',
      fetch: globalThis.fetch,
    });
    return Object.fromEntries(MAIL_METHODS.map((method) => [method, (message) => mailer()[method](message)]));
  };
  const buildStarter = () => startBuild || createStartBuild({
    env: process.env,
    privateKey: githubAppKey.value(),
    fetch: globalThis.fetch,
  });
  const publicUrl = () => (process.env.CONSOLE_PUBLIC_URL || '').replace(/\/+$/, '');
  const workflowDispatcher = () => createWorkflowDispatcher({ env: process.env, privateKey: githubAppKey.value(), fetch: globalThis.fetch });
  // Made per call: secret values exist only while a function that declares them runs.
  const connectDeps = () => {
    const { applicationDefault } = require('firebase-admin/app');
    const { createSecretStore } = require('./secretStore.cjs');
    return {
      connectors: createConnectors({
        env: process.env,
        stripeSecretKey: stripeKey.value(),
        eventbriteClientSecret: eventbriteClientSecret.value(),
        fetch: globalThis.fetch,
      }),
      secrets: createSecretStore({
        projectId: process.env.GCLOUD_PROJECT,
        getAccessToken: () => applicationDefault().getAccessToken(),
        fetch: globalThis.fetch,
        log: console,
      }),
    };
  };

  const handlers = {};
  handlers[STRIPE_WEBHOOK_FUNCTION] = onRequest({ region, secrets: [stripeWebhookSecret], invoker: 'public' }, async (req, res) => {
    const { applicationDefault } = require('firebase-admin/app');
    const { createSecretStore } = require('./secretStore.cjs');
    await stripeConnectWebhook({
      db: adminServices().db,
      endpointSecret: stripeWebhookSecret.value(),
      secrets: createSecretStore({
        projectId: process.env.GCLOUD_PROJECT,
        getAccessToken: () => applicationDefault().getAccessToken(),
        fetch: globalThis.fetch,
      }),
      fetch: globalThis.fetch,
      log: require('firebase-functions/logger'),
    })(req, res);
  });
  for (const [name, spec] of Object.entries(ENDPOINTS)) {
    const secrets = [...new Set([
      ...(spec.mail ? [postmarkToken] : []),
      ...(spec.connect ? connectSecrets : []),
      ...(spec.build || spec.deployments || spec.github ? [githubAppKey] : []),
    ])];
    const options = { region, ...(secrets.length > 0 ? { secrets } : {}), ...(spec.timeoutSeconds ? { timeoutSeconds: spec.timeoutSeconds } : {}) };
    handlers[name] = onRequest(options, async (req, res) => {
      if (applyCors(req, res, parseAllowedOrigins(process.env.CONSOLE_ALLOWED_ORIGINS))) return;
      const { db, auth } = adminServices();
      const deps = {
        db,
        endpoint: name,
        auth: spec.privateRead ? freshScreenshotAuth(auth) : auth,
        now: Date.now,
        log: console,
        publicUrl: publicUrl(),
        connectionsAvailable: connectionsAvailable(process.env),
        consoleTestMode: process.env.CONSOLE_TEST_MODE === 'true',
        mailProblem: mailAddressProblem,
      };
      if (spec.connect) Object.assign(deps, connectDeps());
      if (spec.mail) deps.mailer = lazyMailer();
      if (spec.build) deps.startBuild = buildStarter();
      if (spec.action === acceptAgreement) {
        const { applicationDefault } = require('firebase-admin/app');
        const { readBillingCapacity } = require('./billingCapacity.cjs');
        deps.billingCapacity = (settings) => readBillingCapacity({
          getAccessToken: () => applicationDefault().getAccessToken(),
          fetch: globalThis.fetch,
        }, settings);
      }
      if (spec.deployments) deps.deployments = createDeploymentRuns({ env: process.env, privateKey: githubAppKey.value(), fetch: globalThis.fetch });
      if (spec.github) deps.dispatchWorkflow = workflowDispatcher();
      if (spec.action === manageEventMount) {
        deps.routeMaps = createRouteMapStore({
          bucket: process.env.CONSOLE_CLIENT_ROUTE_MAP_BUCKET,
          getStorage: () => require('firebase-admin/storage').getStorage(defaultApp()),
        });
      }
      if (spec.privateRead) res.set('Cache-Control', 'private, no-store');
      await postEndpoint(deps, (input) => spec.action(deps, input))(req, res);
    });
  }
  let verifySiteToken = null;
  for (const [name, spec] of Object.entries(SITE_ENDPOINTS)) {
    const secrets = [...(spec.connect ? connectSecrets : []), ...(spec.github ? [githubAppKey] : [])];
    handlers[name] = onRequest({ region, ...(secrets.length > 0 ? { secrets } : {}) }, async (req, res) => {
      if (applyCors(req, res, parseAllowedOrigins(process.env.CONSOLE_ALLOWED_ORIGINS))) return;
      // One client per instance, so Google's public keys are read once.
      verifySiteToken ||= googleTokenVerifier();
      const deps = {
        db: adminServices().db, now: Date.now, log: console, publicUrl: publicUrl(), verifySiteToken, ...(spec.connect ? connectDeps() : {}),
        ...(spec.github ? { dispatchWorkflow: workflowDispatcher() } : {}),
      };
      await openEndpoint(deps, (input) => spec.action(deps, input))(req, res);
    });
  }
  const reportSecrets = ['CONSOLE_REPORT_INTAKE_SECRET', 'CONSOLE_REPORT_ACCESS_ID', 'CONSOLE_REPORT_ACCESS_SECRET'].map(defineSecret);
  const clientAuths = new Map();
  // A client project's ID tokens are checked with Google's public keys; no access to the project is needed.
  const authFor = (projectId) => {
    if (!clientAuths.has(projectId)) {
      const { getApps, initializeApp } = require('firebase-admin/app');
      const { getAuth } = require('firebase-admin/auth');
      const name = `report-${projectId}`;
      const app = getApps().find((a) => a.name === name) || initializeApp({ projectId }, name);
      clientAuths.set(projectId, getAuth(app));
    }
    return clientAuths.get(projectId);
  };
  handlers[REPORT_FUNCTION] = onRequest({
    region, secrets: reportSecrets, memory: '512MiB', cpu: 1, concurrency: 2,
  }, async (req, res) => {
    const origin = req.headers?.origin;
    const extraOrigins = parseAllowedOrigins(process.env.CONSOLE_ALLOWED_ORIGINS);
    if (reportOriginAllowed(origin, extraOrigins)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Methods', 'POST');
      res.set('Access-Control-Allow-Headers', REPORT_ALLOWED_HEADERS);
      res.set('Access-Control-Max-Age', '3600');
      res.set('Access-Control-Expose-Headers', 'Retry-After');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    const { db, auth } = adminServices();
    const [secret, accessId, accessSecret] = reportSecrets.map((s) => s.value());
    await reportProblemHandler({
      db,
      auth,
      authFor,
      fetch: globalThis.fetch,
      now: Date.now,
      log: console,
      consoleProject: process.env.GCLOUD_PROJECT,
      extraProjects: parseAllowedOrigins(process.env.CONSOLE_REPORT_PROJECTS),
      syntheticReporters: parseAllowedOrigins(process.env.CONSOLE_REPORT_SYNTHETIC_UIDS),
      extraOrigins,
      intake: { url: process.env.CONSOLE_REPORT_INTAKE_URL || '', secret, accessId, accessSecret },
    })(req, res);
  });
  handlers[REPORT_OUTCOME_FUNCTION] = onRequest({ region, secrets: [postmarkToken], timeoutSeconds: 60 }, async (req, res) => {
    const { db } = adminServices();
    await reportOutcomeHandler({
      db,
      mailer: lazyMailer(),
      fetch: globalThis.fetch,
      now: Date.now,
      log: console,
      repository: (process.env.CONSOLE_GITHUB_REPOSITORY || '').trim(),
    })(req, res);
  });
  handlers[REPORT_CHECK_FUNCTION] = onRequest({ region, secrets: [postmarkToken], timeoutSeconds: 60 }, async (req, res) => {
    const { db } = adminServices();
    await reportCheckHandler({
      db,
      mailer: lazyMailer(),
      fetch: globalThis.fetch,
      now: Date.now,
      log: console,
      repository: (process.env.CONSOLE_GITHUB_REPOSITORY || '').trim(),
    })(req, res);
  });
  handlers[EMAIL_RECONCILE_FUNCTION] = onRequest({ region, secrets: [postmarkToken], timeoutSeconds: 120 }, async (req, res) => {
    const { db } = adminServices();
    await emailReconcileHandler({
      db,
      mailer: lazyMailer(),
      fetch: globalThis.fetch,
      now: Date.now,
      log: console,
      repository: (process.env.CONSOLE_GITHUB_REPOSITORY || '').trim(),
      extraProjects: parseAllowedOrigins(process.env.CONSOLE_REPORT_PROJECTS),
    })(req, res);
  });
  handlers[SITE_ERRORS_FUNCTION] = onRequest({ region, timeoutSeconds: 60 }, async (req, res) => {
    const { db } = adminServices();
    await siteErrorsHandler({
      db,
      fetch: globalThis.fetch,
      now: Date.now,
      log: console,
      repository: (process.env.CONSOLE_GITHUB_REPOSITORY || '').trim(),
      extraProjects: parseAllowedOrigins(process.env.CONSOLE_REPORT_PROJECTS),
    })(req, res);
  });
  handlers.onProblemReportOperatorAlert = onDocumentCreated({
    document: 'problem_report_receipts/{id}', region, secrets: [postmarkToken], timeoutSeconds: 30,
  }, async (event) => {
    const ref = event.data?.ref;
    if (!ref) return;
    const { db } = adminServices();
    const deps = { db, mailer: lazyMailer(), log: console, publicUrl: publicUrl() };
    await sendReportArrivalMail(deps, ref);
  });
  // Not in the request: the person who saves a team change does not wait for GitHub.
  handlers.onTeamChange = onDocumentWritten({ document: STATE_DOCUMENT, region, secrets: [githubAppKey] }, async () => {
    await startOwedTeamSync({ db: adminServices().db, dispatchWorkflow: workflowDispatcher() });
  });
  for (const [name, spec] of Object.entries(SCHEDULED)) {
    const secrets = [
      ...(spec.mail ? [postmarkToken] : []), ...(spec.connect ? connectSecrets : []), ...((spec.github || spec.inspectRun) ? [githubAppKey] : []),
    ];
    handlers[name] = onSchedule({ region, schedule: spec.schedule, timeZone: 'America/New_York', secrets,
      ...(spec.timeoutSeconds ? { timeoutSeconds: spec.timeoutSeconds } : {}),
    }, async () => {
      const { db } = adminServices();
      await spec.job({
        db,
        now: Date.now,
        log: console,
        ...(spec.connect ? connectDeps() : {}),
        ...(spec.mail ? { mailer: lazyMailer(), publicUrl: publicUrl() } : {}),
        ...(spec.github ? { dispatchWorkflow: workflowDispatcher() } : {}),
        ...(spec.inspectRun ? {
          provisionRuns: createDeploymentRuns({ env: process.env, privateKey: githubAppKey.value(), fetch: globalThis.fetch, permissions: { actions: 'read' } }),
          startBuild: buildStarter(),
        } : {}),
      });
    });
  }
  return handlers;
}

module.exports = {
  EMAIL_RECONCILE_FUNCTION, ENDPOINTS, REGION, REPORT_CHECK_FUNCTION, REPORT_FUNCTION, REPORT_OUTCOME_FUNCTION, SCHEDULED, SITE_ENDPOINTS, SITE_ERRORS_FUNCTION, buildHandlers,
};
