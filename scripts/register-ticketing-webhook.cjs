#!/usr/bin/env node
'use strict';

/**
 * Ticketing webhook registration (ADR 0001, decision 6; issue #30).
 *
 * Wraps the configured TicketingProvider's `registerWebhook()` as an
 * operator command, the same shape `verify-sender-domain.cjs` (§5.6 item 4)
 * uses for its own provisioning step: a checklist item that has to be run
 * once per deployment, from a terminal with real credentials, well before
 * the first paid order ever needs to reach this project.
 *
 * CAPABILITY, NOT ENABLEMENT (§3.3). Webhook registration applies only to
 * providers that implement `registerWebhook` — `eventbrite` and `stripe`.
 * Stripe verifies an existing direct-account Dashboard endpoint because its
 * generated signing secret must be bound before verification. Console
 * provisioning manages Stripe Connect webhooks. `manual` has no webhook
 * to register and `none` has no provider at
 * all, so this script exits 0 with an explanatory message for either,
 * rather than failing a checklist item a CSV deployment could never
 * satisfy. The gate is `typeof provider.registerWebhook !== 'function'`,
 * never a name comparison — the same test `getTicketingStatus` and
 * `scripts/lib/readiness.cjs` use.
 *
 * On success, `config/providers.ticketing.webhookRegisteredAt` and
 * `.webhookId` are stamped, the ticketing analog of `verify-sender-domain.cjs`
 * stamping `config/event.sender.domainVerified`. Console provisioning writes
 * the Connect webhook stamp. `admin/config.cjs` never accepts `providers.*`
 * from the panel (ADR 0001, decision 2). `readTicketingStatus` and
 * `scripts/lib/readiness.cjs` read the ticketing stamp.
 *
 * The callback URL defaults to the deployed `ticketingWebhook` function's
 * URL, built from `EVENT_FIREBASE_PROJECT_ID` / `EVENT_FIREBASE_REGION`
 * (ADR 0001, decision 2; Tier A) — the same "region-project.cloudfunctions.net/name"
 * shape the ADR's own email-webhook example (§3.1) uses. `--callback-url`
 * overrides it, for a project whose functions live behind a different
 * front door (a custom domain rewrite, a non-default Hosting mapping).
 *
 * Exit codes: 0 registered (or not applicable), 1 registration failed,
 * 2 misconfigured.
 *
 * Usage:
 *   EVENT_TICKETING_PROVIDER=eventbrite EVENT_TICKETING_EVENT_ID=… \
 *   TICKETING_API_TOKEN=… TICKETING_WEBHOOK_SECRET=… \
 *   EVENT_FIREBASE_PROJECT_ID=… node scripts/register-ticketing-webhook.cjs
 *
 *   node scripts/register-ticketing-webhook.cjs --callback-url https://example.org/ticketingWebhook --no-write
 */

const { parseArgv, unknownFlags } = require('./lib/args.cjs');
const { callbackAddress } = require('./lib/http-layout.cjs');

const FLAGS = ['callback-url', 'no-write', 'help'];

/**
 * The events to register come from the provider (`webhookEventTypes`),
 * never from a list kept here. This script once kept its own Eventbrite
 * list, and it left out `order.refunded` (#357).
 * @param {object} provider @returns {string[]}
 */
function webhookEventsFor(provider) {
  return Array.isArray(provider.webhookEventTypes) ? [...provider.webhookEventTypes] : [];
}

/**
 * The deployed `ticketingWebhook` function's default URL, same shape as
 * the ADR's `emailDeliveryWebhook` example (ADR 0001, decision 6).
 * @param {{ projectId: string, region: string }} args
 */
function defaultCallbackUrl({ projectId, region, httpLayout }) {
  return callbackAddress({ projectId, region, httpLayout, name: 'ticketingWebhook' });
}

/**
 * Stamp `config/providers.ticketing.{webhookRegisteredAt,webhookId}`. Only
 * these two fields — Firestore's `set(..., {merge:true})` merges at the
 * field-path level, so `providers.ticketing.provider` and
 * `.externalEventId` (Tier-A mirrors, never written here) are untouched,
 * same discipline `verify-sender-domain.cjs`'s `stampVerification` uses.
 *
 * @param {{ db: object, webhookId: string, now?: () => number }} args
 * @returns {Promise<string>} the ISO stamp written
 */
async function stampWebhookRegistration({ db, webhookId, now = Date.now }) {
  const at = new Date(now()).toISOString();
  await db.collection('config').doc('providers').set(
    { ticketing: { webhookRegisteredAt: at, webhookId } },
    { merge: true },
  );
  return at;
}

function usage() {
  return [
    'Usage: node scripts/register-ticketing-webhook.cjs [--callback-url <url>] [--no-write]',
    '',
    '  --callback-url <url>  register this URL instead of the default',
    '                         https://<region>-<project>.cloudfunctions.net/ticketingWebhook',
    '  --no-write             report only; do not stamp config/providers.ticketing',
    '',
    'Environment (Tier A, .env.example):',
    '  EVENT_TICKETING_PROVIDER    eventbrite | stripe | manual | none',
    '  EVENT_TICKETING_EVENT_ID    required when provider is eventbrite or stripe',
    '  EVENT_STRIPE_ACCOUNT_ID     required for stripe; organizer-owned acct_ identifier',
    '  EVENT_STRIPE_MODE           required for stripe; test | live',
    '  TICKETING_API_TOKEN         required for eventbrite or stripe',
    '  TICKETING_WEBHOOK_SECRET    required for eventbrite or stripe',
    '  Eventbrite: a random secret of 32+ characters; it is registered in the webhook URL.',
    '  Stripe direct accounts: create the Dashboard endpoint and bind its generated signing secret first.',
    '  Stripe Connect sites: Console provisioning manages the webhook; check the Console build record.',
    '  EVENT_FIREBASE_PROJECT_ID   the project whose config/providers is read and stamped',
    '  EVENT_FIREBASE_REGION       default us-central1',
  ].join('\n');
}

async function run({ args, env = process.env, deps = {} }) {
  const { getTicketingProvider } = deps.getTicketingProvider
    ? deps
    : require('../functions/src/ticketing/providers/index.cjs');

  let provider;
  try {
    provider = getTicketingProvider({ env });
  } catch (err) {
    console.error(`Ticketing provider not configured: ${err.message}`);
    return 2;
  }

  if (typeof provider.registerWebhook !== 'function') {
    // Capability, not enablement (§3.3) — manual and none both land here,
    // and both exit 0: a checklist item neither could ever satisfy must
    // not block launch readiness.
    console.log(
      `Provider "${provider.name}" does not support webhook registration — nothing to register ` +
      '(registerWebhook is a capability, not every provider implements it).',
    );
    return 0;
  }

  const projectId = (env.EVENT_FIREBASE_PROJECT_ID || '').trim();
  const region = (env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const callbackUrl = (typeof args['callback-url'] === 'string' && args['callback-url'].trim())
    || (projectId ? defaultCallbackUrl({ projectId, region, httpLayout: env.EVENT_HTTP_LAYOUT }) : '');
  if (!callbackUrl) {
    console.error(
      'No callback URL: pass --callback-url, or set EVENT_FIREBASE_PROJECT_ID so the default ' +
      '(https://<region>-<project>.cloudfunctions.net/ticketingWebhook) can be built.',
    );
    return 2;
  }

  console.log(`\nRegistering the ${provider.name} webhook (ADR 0001, decision 6)\n`);
  console.log(`  Callback URL: ${callbackUrl}`);
  const webhookEvents = webhookEventsFor(provider);
  console.log(`  Events:       ${webhookEvents.length > 0 ? webhookEvents.join(', ') : '(provider default)'}`);

  let result;
  try {
    result = await provider.registerWebhook({ callbackUrl, events: webhookEvents });
  } catch (err) {
    const detail = provider.name === 'stripe' && err.code === 'oauth_not_supported'
      ? 'Stripe rejected webhook management (oauth_not_supported). Console provisioning manages Stripe Connect webhooks; check this site\'s Console build record.'
      : err.message;
    console.error(`\nRegistration failed: ${detail}`);
    return 1;
  }
  if (!result || typeof result.webhookId !== 'string' || !result.webhookId) {
    console.error('\nRegistration failed: the provider returned no webhookId.');
    return 1;
  }
  console.log(`\nRegistered. webhookId = ${result.webhookId}`);
  const stale = Array.isArray(result.staleWebhookIds) ? result.staleWebhookIds : [];
  if (stale.length > 0) {
    console.log(
      `Older webhooks at this endpoint do not carry every event: ${stale.join(', ')}. ` +
      'Delete them in the provider dashboard.',
    );
  }

  if (args['no-write']) {
    console.log('--no-write: config/providers.ticketing not stamped.');
    return 0;
  }

  const initFirebase = deps.initFirebase || require('./lib/firebase-init.cjs').initFirebase;
  let db;
  try {
    ({ db } = initFirebase({ env }));
  } catch (err) {
    console.error(
      `\nRegistered with the provider, but could not connect to Firestore to stamp the result: ${err.message}\n` +
      `Record it by hand: config/providers.ticketing = { webhookRegisteredAt: <now>, webhookId: "${result.webhookId}" }.`,
    );
    return 1;
  }
  const stampedAt = await stampWebhookRegistration({ db, webhookId: result.webhookId });
  console.log(
    `Stamped config/providers.ticketing.webhookRegisteredAt = ${stampedAt}, .webhookId = ${result.webhookId}.`,
  );
  console.log('\nConfirm the delivery in the admin panel (Ticketing tab) or via getTicketingStatus.');
  return 0;
}

async function main(argv) {
  const args = parseArgv(argv, { withValue: ['callback-url'] });
  if (args.help) {
    console.log(usage());
    return 0;
  }
  const unknown = unknownFlags(args, FLAGS);
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.map((f) => `--${f}`).join(', ')}\n\n${usage()}`);
    return 2;
  }
  return run({ args });
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      console.error(`register-ticketing-webhook: ${err.stack || err.message}`);
      process.exitCode = 1;
    });
}

module.exports = {
  main,
  run,
  internals: { defaultCallbackUrl, stampWebhookRegistration, usage, FLAGS, webhookEventsFor },
};
