'use strict';

/**
 * Ticketing registry (ADR 0001, decision 6).
 *
 * Three jobs, and no request handling beyond the last one:
 *   1. Re-export the provider registry (`providers/index.cjs`), so callers
 *      get a provider by name. The Stripe commerce modules and
 *      scripts/provision-client.cjs read providers/stripe.cjs directly,
 *      for its scope checks and its webhook event list.
 *   2. Own the collection names and the document-id discipline every
 *      ticketing write shares — provider-supplied strings become Firestore
 *      document ids here, so they are validated in exactly one place.
 *   3. `getTicketingStatus` — the operator-facing answer to "is ticketing
 *      wired up", read by scripts/lib/readiness.cjs's remedy line and by
 *      scripts/register-ticketing-webhook.cjs.
 */

const {
  getTicketingProvider,
  ticketingSecretNames,
  providerNameSupportsWebhooks,
  assertProviderContract,
  PROVIDER_NAMES,
} = require('./providers/index.cjs');

/** Shared admission, webhook receipt, and single sync queue collections. */
const TICKETS = 'tickets';
const WEBHOOK_DELIVERIES = 'ticket_webhook_deliveries';
const SYNC_QUEUE = 'ticket_sync_queue';

/** Queue row lifecycle: `pending` is drained, `exhausted` is kept for forensics. */
const QUEUE_PENDING = 'pending';
const QUEUE_EXHAUSTED = 'exhausted';

/** Ticket statuses (§3.3 TicketRecord), from shared/ticketCommerce. Anything else normalizes to pending_info. */
const { TICKET_STATUSES } = require('shared/ticketCommerce');
const { iso: toIso, millis } = require('./stripeCommerce.cjs');

/**
 * Firestore document ids are limited to 1500 bytes, may not contain `/`,
 * and may not be `.` or `..`. Provider-supplied identifiers (delivery ids,
 * order ids, attendee ids) become document ids throughout this module, so
 * every one is checked before it is used — an unchecked `../` would let a
 * provider payload address a different collection path entirely.
 *
 * The 200-character cap is ours, not Firestore's: no real provider id is
 * longer, and a bounded id keeps an unauthenticated endpoint's write size
 * bounded too.
 *
 * @param {unknown} value @returns {boolean}
 */
function isSafeDocId(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 200) return false;
  if (trimmed === '.' || trimmed === '..') return false;
  if (trimmed.includes('/')) return false;
  // Control characters would round-trip badly through logs and REST paths.
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f]/.test(trimmed);
}

/**
 * A spreadsheet opens a long number code as a number and saves it rounded, such as
 * 2.09876543210988E+024. Two tickets can then share one ID, and no old QR code matches it.
 */
const SPREADSHEET_NUMBER_RE = /^\d(?:[.,]\d+)?E\+\d+$/i;
const SPREADSHEET_NUMBER_REASON = 'a spreadsheet changed this ticket reference to a rounded number. Import the original file, or set this column to text before you open the file in a spreadsheet';

/** @param {unknown} value @returns {string|null} the trimmed id, or null */
function safeDocId(value) {
  return isSafeDocId(value) ? value.trim() : null;
}

/** Cap on how many queue rows a status read counts before it says "at least". */
const STATUS_SCAN_LIMIT = 100;

/**
 * Operator-facing ticketing status (ADR 0001, decision 6).
 *
 * `webhookSupported` is the CAPABILITY test — `typeof
 * provider.registerWebhook === 'function'` — never "the provider is not
 * none". For `manual` and `none` this reports `webhookSupported: false`
 * and no registration warning at all, because a mandatory provisioning
 * step neither can satisfy would be permanently unmet (§3.3).
 *
 * `webhookRegisteredAt` mirrors `config/providers.ticketing`, which is
 * what readiness.cjs's ticketing row reads — one source, two readers.
 *
 * @param {{ db: object, provider: object, getConfig: () => Promise<object>,
 *           now?: () => Date }} deps
 * @returns {Promise<object>}
 */
async function readTicketingStatus({ db, provider, getConfig, now = () => new Date() }) {
  const config = await getConfig();
  const configured = config?.providers?.ticketing || {};

  const [pendingSnap, exhaustedSnap, lastDeliverySnap] = await Promise.all([
    db.collection(SYNC_QUEUE)
      .where('status', '==', QUEUE_PENDING)
      .limit(STATUS_SCAN_LIMIT + 1)
      .get(),
    db.collection(SYNC_QUEUE)
      .where('status', '==', QUEUE_EXHAUSTED)
      .limit(STATUS_SCAN_LIMIT + 1)
      .get(),
    db.collection(WEBHOOK_DELIVERIES)
      .orderBy('receivedAt', 'desc')
      .limit(1)
      .get(),
  ]);

  const pendingRows = pendingSnap.docs.slice(0, STATUS_SCAN_LIMIT).map((d) => d.data());
  const readyAtMs = pendingRows
    .map((row) => millis(row?.readyAt))
    .filter((ms) => Number.isFinite(ms));

  const lastDelivery = lastDeliverySnap.docs[0]?.data() || null;

  return {
    provider: provider.name,
    externalEventId: provider.externalEventId ?? null,
    // Capability, not enablement (§3.3).
    webhookSupported: typeof provider.registerWebhook === 'function',
    // A full sync (`ticketingSync`) recovers missed webhook deliveries. A
    // provider with no webhook has nothing to recover: manual reads its own
    // rows back and none has no tickets.
    fullSyncSupported: typeof provider.registerWebhook === 'function',
    webhookRegisteredAt: toIso(configured.webhookRegisteredAt),
    webhookId: typeof configured.webhookId === 'string' ? configured.webhookId : null,
    lastDeliveryAt: toIso(lastDelivery?.receivedAt),
    queue: {
      pending: Math.min(pendingSnap.size, STATUS_SCAN_LIMIT),
      pendingCapped: pendingSnap.size > STATUS_SCAN_LIMIT,
      exhausted: Math.min(exhaustedSnap.size, STATUS_SCAN_LIMIT),
      exhaustedCapped: exhaustedSnap.size > STATUS_SCAN_LIMIT,
      oldestReadyAt: readyAtMs.length > 0 ? new Date(Math.min(...readyAtMs)).toISOString() : null,
    },
    checkedAt: now().toISOString(),
  };
}

/**
 * Admin-gated HTTP handler around readTicketingStatus.
 *
 * @param {{ db: object, provider: object, auth: object,
 *           getConfig: () => Promise<object>, now?: () => Date }} deps
 */
function createGetTicketingStatusHandler({ db, provider, auth, getConfig, now }) {
  const { requireAdmin } = require('../core/auth.cjs');
  return async function getTicketingStatus(req, res) {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.set('Allow', 'GET, POST');
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'Use GET or POST.' } });
      return;
    }
    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff', view: true });
    if (!verdict.ok) {
      res.status(verdict.status).json({ error: { code: verdict.code, message: verdict.message } });
      return;
    }
    const [status, credentialCheck, account] = await Promise.all([
      readTicketingStatus({ db, provider, getConfig, now }),
      provider.checkCredential?.(),
      provider.checkAccount?.(),
    ]);
    res.status(200).json({
      ...status,
      ...(credentialCheck ? { credentialCheck } : {}),
      ...(account !== undefined ? { stripeAccount: account?.keyRefused ? null : account } : {}),
    });
  };
}

/** Resolve notification and email credentials only on an actual alert. */
function createLazyTicketingNotifier({ db, getConfig, env = process.env }) {
  let notifier;
  let emailCore;
  return async (event) => {
    if (!notifier) {
      const { createOperatorNotifier } = require('../notify/operator.cjs');
      notifier = createOperatorNotifier({
        env,
        getConfig,
        sendEmail: async (message) => {
          if (!emailCore) {
            const { createEmailCore } = require('../email/send.cjs');
            const { getEmailProvider } = require('../email/providers/index.cjs');
            emailCore = createEmailCore({ db, provider: getEmailProvider({ env }), getConfig });
          }
          return emailCore.send(message);
        },
      });
    }
    return notifier.notify(event);
  };
}

/**
 * Shared runtime wiring for ticketing functions. Required lazily so
 * importing the module never initializes firebase-admin.
 * @returns {{ db: object, provider: object, getConfig: () => Promise<object>,
 *             notifyOperator: (e: object) => Promise<object>, auth: object }}
 */
function buildTicketingDeps() {
  const { getDb } = require('../core/firestore.cjs');
  const { getEventConfig } = require('../core/config.cjs');
  const { getAuth } = require('firebase-admin/auth');

  const db = getDb();
  const getConfig = () => getEventConfig({ db });
  return {
    db,
    // db/getConfig forwarded: the manual adapter reads tickets/{externalId}
    // itself and needs config/event.registration.externalUrl for §3.5.
    provider: getTicketingProvider({ env: process.env, db, getConfig }),
    getConfig,
    // Read/status/claim calls never need an email credential. Alerting
    // resolves its configured sink only if an operation actually alerts.
    notifyOperator: createLazyTicketingNotifier({ db, getConfig }),
    auth: getAuth(),
  };
}

/** Deployable exports: getTicketingStatus. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const secrets = ticketingSecretNames(process.env).map(defineSecret);

  const { withEventCors } = require('../core/http.cjs');
  const withCors = (handler) => withEventCors(handler, ['GET', 'POST']);

  return {
    getTicketingStatus: onRequest({ region, secrets }, withCors(async (req, res) => {
      await createGetTicketingStatusHandler(buildTicketingDeps())(req, res);
    })),
  };
}

module.exports = {
  // Provider registry (re-exported: nothing outside this module names an
  // adapter file).
  getTicketingProvider,
  ticketingSecretNames,
  providerNameSupportsWebhooks,
  assertProviderContract,
  PROVIDER_NAMES,

  readTicketingStatus,
  createGetTicketingStatusHandler,
  buildTicketingDeps,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    createLazyTicketingNotifier,
    isSafeDocId,
    SPREADSHEET_NUMBER_RE,
    SPREADSHEET_NUMBER_REASON,
    safeDocId,
    TICKETS,
    WEBHOOK_DELIVERIES,
    SYNC_QUEUE,
    QUEUE_PENDING,
    QUEUE_EXHAUSTED,
    TICKET_STATUSES,
    STATUS_SCAN_LIMIT,
  },
};
