'use strict';
const { PROMPT_COPY } = require('../promptCopy.cjs');

/** Organizer-owned Stripe account, hosted Checkout, and authoritative reconciliation. */
const { createHash } = require('node:crypto');
const { parseEventPublicBase } = require('shared/config/publicBase');
const { joinEventPath } = require('shared/config/publicPath');
const { normalizeEmail } = require('shared/email');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../../core/demoWrites.cjs');
const { describeStripeAccount } = require('../stripeAccount.cjs');

const STRIPE_DEAUTHORIZED = 'account.application.deauthorized';
const WEBHOOK_EVENTS = [
  'checkout.session.completed', 'checkout.session.expired',
  'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed',
  'payment_intent.succeeded', 'payment_intent.payment_failed', 'payment_intent.canceled',
  'refund.created', 'refund.updated', 'refund.failed', 'charge.refunded',
  'charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed',
  'charge.dispute.funds_withdrawn', 'charge.dispute.funds_reinstated',
];
// Checkout offers these Stripe payment method types and no others, each only
// when the client's Stripe account has it on (Checkout filters the account's
// dynamic set with the list). Cards include Apple Pay, Google Pay and other
// card wallets. Buy-now-pay-later methods are left out (Joe, Dec. 10, 2026).
// Card and Link confirm before Checkout completes. ACH Direct Debit
// (us_bank_account) settles days later: Checkout completes unpaid and the
// payment succeeds or fails afterwards (stripeReconcile.cjs for tickets,
// admin/invoicePayLink.cjs for invoices).
const PAYMENT_METHOD_TYPES = Object.freeze(['card', 'link', 'us_bank_account']);
// A bank account is verified at once in Checkout, never by small deposits
// that take days before the payment even starts.
const PAYMENT_METHOD_OPTIONS = Object.freeze({ us_bank_account: Object.freeze({ verification_method: 'instant' }) });
const ORDER_PAGE_SIZE = 25;
const MAX_PROVIDER_PAGES = 10;

function objectId(value) {
  return typeof value === 'string' ? value : value?.id || null;
}

function safeId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value) ? value : null;
}

function stripeScope(env = process.env) {
  const externalEventId = safeId(env.EVENT_TICKETING_EVENT_ID?.trim());
  const stripeAccountId = env.EVENT_STRIPE_ACCOUNT_ID?.trim();
  const mode = env.EVENT_STRIPE_MODE?.trim();
  if (!externalEventId) throw new Error('EVENT_TICKETING_EVENT_ID is required for Stripe.');
  if (!/^acct_[A-Za-z0-9]+$/.test(stripeAccountId || '')) {
    throw new Error('EVENT_STRIPE_ACCOUNT_ID must identify the organizer-owned Stripe account.');
  }
  if (!['test', 'live'].includes(mode)) throw new Error('EVENT_STRIPE_MODE must be test or live.');
  const livemode = mode === 'live';
  if (livemode && (env.FUNCTIONS_EMULATOR === 'true' || env.FIRESTORE_EMULATOR_HOST ||
      env.EVENT_DEPLOY_CLIENT === 'demo' ||
      /^demo-/.test(env.EVENT_FIREBASE_PROJECT_ID || env.GCLOUD_PROJECT || ''))) {
    throw new Error('Stripe live mode is not available in an emulator or demo deployment.');
  }
  return { externalEventId, stripeAccountId, livemode };
}

function hasPaymentCredentials(env, livemode) {
  const token = typeof env.TICKETING_API_TOKEN === 'string' ? env.TICKETING_API_TOKEN.trim() : '';
  return new RegExp(`^(sk|rk)_${livemode ? 'live' : 'test'}_[A-Za-z0-9]+$`).test(token);
}

/** The installed SDK is locked by package-lock; no browser sees either secret. */
function createStripeClient({ env = process.env, stripeClient } = {}) {
  if (stripeClient) return stripeClient;
  const scope = stripeScope(env);
  if (!hasPaymentCredentials(env, scope.livemode)) {
    throw new Error('TICKETING_API_TOKEN must match EVENT_STRIPE_MODE.');
  }
  const token = env.TICKETING_API_TOKEN.trim();
  const Stripe = require('stripe');
  return new Stripe(token, { timeout: 10_000, maxNetworkRetries: 1 });
}

async function allProviderPages(list, params) {
  const data = [];
  let cursor;
  for (let page = 0; page < MAX_PROVIDER_PAGES; page += 1) {
    const result = await list({ ...params, limit: 100, ...(cursor ? { starting_after: cursor } : {}) });
    if (!Array.isArray(result?.data)) throw new Error('Stripe returned an incomplete list.');
    data.push(...result.data);
    if (!result.has_more) return data;
    const next = objectId(result.data.at(-1));
    if (!next || next === cursor) throw new Error('Stripe returned an invalid pagination cursor.');
    cursor = next;
  }
  throw new Error('Stripe reconciliation exceeded its bounded page limit.');
}

// `scope` is a stripeScope() result or a provider built from one. A
// provider with no event or account matches no order.
function scopeMatches(order, scope) {
  return Boolean(scope?.externalEventId && scope?.stripeAccountId) &&
    order?.provider === 'stripe' && order.eventId === scope.externalEventId &&
    order.stripeAccountId === scope.stripeAccountId && order.livemode === scope.livemode;
}

// A request may name any of the offered methods, so a request saved under an
// earlier, shorter list still replays with its original idempotency key.
function hasOfferedMethods(params) {
  const types = params?.allowed_payment_method_types;
  return Array.isArray(types) && types.length > 0 && new Set(types).size === types.length
    && types.every((type) => PAYMENT_METHOD_TYPES.includes(type)) && params.payment_method_types === undefined
    && (!types.includes('us_bank_account') || params.payment_method_options?.us_bank_account?.verification_method === 'instant');
}

function metadataMatches(metadata, order) {
  return metadata?.eventRunnerOrderId === order.id && metadata.eventRunnerEventId === order.eventId &&
    metadata.eventRunnerAttemptId === order.attemptId;
}

const INVOICE_ID = /^inv_[a-z0-9]{16,40}$/;

/**
 * The invoice pay link policy (issue #519, ADR 0004): hosted
 * Checkout, the offered payment methods only, one line of quantity one at a fixed amount, no
 * tax, promotion, adaptive price, transfer or fee, and metadata that names
 * one invoice of this event and one pay link. No ticket order id.
 */
function isInvoiceCheckoutRequest(params, scope) {
  const metadata = params?.metadata;
  const intent = params?.payment_intent_data;
  const line = Array.isArray(params?.line_items) && params.line_items.length === 1 ? params.line_items[0] : null;
  const price = line?.price_data;
  return params?.mode === 'payment' && params.ui_mode === 'hosted_page'
    && hasOfferedMethods(params)
    && params.adaptive_pricing?.enabled === false && params.automatic_tax?.enabled === false
    && params.allow_promotion_codes === false
    && line?.quantity === 1 && !line.price && Number.isSafeInteger(price?.unit_amount) && price.unit_amount > 0
    && typeof price.currency === 'string' && typeof price.product_data?.name === 'string'
    && typeof metadata?.eventRunnerInvoiceId === 'string' && INVOICE_ID.test(metadata.eventRunnerInvoiceId)
    && metadata.eventRunnerEventId === scope.externalEventId && Boolean(safeId(metadata.eventRunnerPayLinkId))
    && metadata.eventRunnerOrderId === undefined && metadata.eventRunnerAttemptId === undefined
    && params.client_reference_id === metadata.eventRunnerInvoiceId
    && intent?.metadata?.eventRunnerInvoiceId === metadata.eventRunnerInvoiceId
    && intent.metadata.eventRunnerEventId === metadata.eventRunnerEventId
    && intent.metadata.eventRunnerPayLinkId === metadata.eventRunnerPayLinkId
    && intent.metadata.eventRunnerOrderId === undefined
    && !intent.transfer_data && !intent.on_behalf_of && !intent.application_fee_amount
    && !params.subscription_data && !params.discounts;
}

function createStripeProvider({ env = process.env, db, stripeClient, now = () => new Date() } = {}) {
  const scope = stripeScope(env);
  const paymentCredentials = Boolean(stripeClient) || hasPaymentCredentials(env, scope.livemode);
  let client = null;
  let accountCheck = null;
  const sdk = () => (client ||= createStripeClient({ env, stripeClient }));

  // With no Connect account header, GET /v1/account is the account owning
  // the configured key. An account name in metadata cannot establish this.
  async function readAccount(options) {
    const accounts = sdk().accounts;
    const account = await (options ? accounts.retrieveCurrent({}, options) : accounts.retrieve());
    if (account?.id !== scope.stripeAccountId) throw new Error('Stripe account does not match deployment.');
    return account;
  }

  async function assertAccount() {
    if (!accountCheck) {
      accountCheck = readAccount().then((account) => account.id)
        .catch((err) => { accountCheck = null; throw err; });
    }
    return accountCheck;
  }

  const provider = {
    name: 'stripe',
    ...scope,
    // This is a local configuration check, not a Stripe request or a claim
    // that the merchant account has passed its separate launch checks.
    hasPaymentCredentials: paymentCredentials,
    ownsTicketPersistence: true,
    requiresRawBody: true,
    webhookEventTypes: WEBHOOK_EVENTS,

    /** The connected account, or null when Stripe gave no answer. `keyRefused`: the connection is gone. */
    async checkAccount() {
      if (!paymentCredentials) return null;
      try {
        return describeStripeAccount(await readAccount({ timeout: 3_000, maxNetworkRetries: 0 }));
      } catch (err) {
        return err?.statusCode === 401 ? { keyRefused: true } : null;
      }
    },

    async createCheckoutSession(params, { idempotencyKey } = {}) {
      if (!idempotencyKey || params?.mode !== 'payment' || params.ui_mode !== 'hosted_page' ||
          !hasOfferedMethods(params) ||
          params.metadata?.eventRunnerEventId !== scope.externalEventId ||
          !safeId(params.metadata?.eventRunnerOrderId) || !safeId(params.metadata?.eventRunnerAttemptId) ||
          params.payment_intent_data?.metadata?.eventRunnerOrderId !== params.metadata.eventRunnerOrderId ||
          params.payment_intent_data?.metadata?.eventRunnerEventId !== scope.externalEventId ||
          params.payment_intent_data?.metadata?.eventRunnerAttemptId !== params.metadata.eventRunnerAttemptId ||
          params.payment_intent_data?.transfer_data || params.payment_intent_data?.on_behalf_of ||
          params.payment_intent_data?.application_fee_amount || params.allow_promotion_codes === true ||
          params.automatic_tax?.enabled === true || params.adaptive_pricing?.enabled !== false) {
        throw new Error('Checkout request does not match the configured hosted ticket payment policy.');
      }
      // The SDK sends a request again after a lost answer, a closed connection even with no retries set.
      // `sends` tells recoverCheckoutAttempt what an error can say about a payment page.
      const stripe = sdk();
      let sends = 0;
      const count = (sent) => { if (sent.idempotency_key === idempotencyKey) sends += 1; };
      stripe.on('request', count);
      try {
        await assertAccount();
        return await stripe.checkout.sessions.create(params, { idempotencyKey });
      } catch (err) {
        err.sends = sends;
        throw err;
      } finally {
        stripe.off('request', count);
      }
    },

    /** A hosted payment page for one issued invoice (#519); see isInvoiceCheckoutRequest. */
    async createInvoiceCheckoutSession(params, { idempotencyKey } = {}) {
      if (!idempotencyKey || !isInvoiceCheckoutRequest(params, scope)) {
        throw new Error('Checkout request does not match the invoice pay link policy.');
      }
      await assertAccount();
      return sdk().checkout.sessions.create(params, { idempotencyKey });
    },

    async retrieveCheckoutSession(sessionId) {
      if (!safeId(sessionId)) throw new Error('Invalid Checkout Session identifier.');
      await assertAccount();
      return sdk().checkout.sessions.retrieve(sessionId);
    },

    async expireCheckoutSession(sessionId) {
      if (!safeId(sessionId)) throw new Error('Invalid Checkout Session identifier.');
      await assertAccount();
      return sdk().checkout.sessions.expire(sessionId);
    },

    async readFinancialState(order) {
      if (!scopeMatches(order, scope)) throw new Error('Order is outside the configured Stripe scope.');
      await assertAccount();
      const session = await sdk().checkout.sessions.retrieve(order.stripeSessionId);
      const lineItems = await allProviderPages(
        (params) => sdk().checkout.sessions.listLineItems(session.id, params), { expand: ['data.price.product'] },
      );
      const paymentIntentId = objectId(session.payment_intent);
      let paymentIntent = null;
      let refunds = [];
      let disputes = [];
      if (paymentIntentId) {
        paymentIntent = await sdk().paymentIntents.retrieve(paymentIntentId);
        refunds = await allProviderPages((params) => sdk().refunds.list(params), { payment_intent: paymentIntentId });
        disputes = await allProviderPages((params) => sdk().disputes.list(params), { payment_intent: paymentIntentId });
        // Refund/dispute objects are not deleted. An eventually consistent
        // list must not erase a financial record already observed here.
        for (const known of order.refunds || []) {
          if (!refunds.some((item) => item.id === known.id)) refunds.push(await sdk().refunds.retrieve(known.id));
        }
        for (const known of order.disputes || []) {
          if (!disputes.some((item) => item.id === known.id)) disputes.push(await sdk().disputes.retrieve(known.id));
        }
      }
      return { session, lineItems, paymentIntent, refunds, disputes };
    },

    async verifyWebhook(rawBody, headers) {
      if (!Buffer.isBuffer(rawBody) || !rawBody.length) return { valid: false, reason: 'raw_body_required' };
      const signature = headers?.['stripe-signature'] || headers?.['Stripe-Signature'];
      const secret = env.TICKETING_WEBHOOK_SECRET?.trim();
      if (typeof signature !== 'string' || !secret) return { valid: false, reason: 'verification_failed' };
      let event;
      try { event = require('stripe').webhooks.constructEvent(rawBody, signature, secret); }
      catch { return { valid: false, reason: 'verification_failed' }; }
      if (event.type === STRIPE_DEAUTHORIZED) {
        if (event.account !== scope.stripeAccountId || event.livemode !== scope.livemode) {
          return { valid: false, reason: 'wrong_event' };
        }
        const deliveryId = safeId(event.id);
        if (!deliveryId || !paymentCredentials) return { valid: true, eventType: 'ignored', deliveryId };
        // Check the current credential. A delayed delivery must leave a working
        // replacement key alone, and the revoked key cannot retrieve the event.
        try {
          await readAccount({ timeout: 3_000, maxNetworkRetries: 0 });
          return { valid: true, eventType: 'ignored', deliveryId };
        } catch (err) {
          if (err?.statusCode !== 401) throw err;
          return { valid: true, eventType: STRIPE_DEAUTHORIZED, deliveryId };
        }
      }
      if (!WEBHOOK_EVENTS.includes(event.type)) return { valid: true, eventType: 'ignored', deliveryId: safeId(event.id) };
      if (event.livemode !== scope.livemode || (event.account && event.account !== scope.stripeAccountId)) {
        return { valid: false, reason: 'wrong_event' };
      }
      const policy = await checkDemoWrites({ db });
      throwIfDemoPolicyUnavailable(policy);
      if (!policy.ok) return { valid: true, eventType: 'ignored', deliveryId: safeId(event.id) };
      await assertAccount();
      // Standalone account events omit event.account. Retrieve the event
      // using this account's key before trusting its order association.
      const currentEvent = await sdk().events.retrieve(event.id);
      if (currentEvent?.id !== event.id || currentEvent.type !== event.type ||
          currentEvent.livemode !== scope.livemode ||
          (currentEvent.account && currentEvent.account !== scope.stripeAccountId)) {
        return { valid: false, reason: 'wrong_event' };
      }
      const object = currentEvent.data?.object;
      const dedupScope = `${scope.stripeAccountId}:${scope.livemode}:${scope.externalEventId}:${event.id}`;
      const deliveryId = `stripe_${createHash('sha256').update(dedupScope).digest('hex')}`;
      // An invoice pay link (#519). Its Session events go to the invoice;
      // the invoice step reads the Session again before it changes anything.
      // Its PaymentIntent, charge, refund and dispute events are
      // acknowledged only: the Session event records the payment.
      if (object?.metadata?.eventRunnerInvoiceId !== undefined && object.metadata.eventRunnerOrderId === undefined) {
        const invoiceId = typeof object.metadata.eventRunnerInvoiceId === 'string' && INVOICE_ID.test(object.metadata.eventRunnerInvoiceId)
          ? object.metadata.eventRunnerInvoiceId : null;
        if (!invoiceId || object.metadata.eventRunnerEventId !== scope.externalEventId) return { valid: false, reason: 'wrong_event' };
        if (!event.type.startsWith('checkout.session.')) return { valid: true, eventType: 'ignored', deliveryId };
        const sessionId = safeId(object.id);
        if (!sessionId) return { valid: false, reason: 'wrong_event' };
        // The event time is Stripe's record of when the payment happened.
        const eventCreated = Number.isSafeInteger(currentEvent.created) ? currentEvent.created : null;
        // Card and Link confirm before Checkout completes. Only a bank
        // payment completes unpaid and is settled by a later event (#1816).
        const bankStarted = event.type === 'checkout.session.completed' && object.payment_status === 'unpaid';
        const bankPayment = bankStarted || event.type.startsWith('checkout.session.async_payment_');
        return {
          valid: true, deliveryId, eventType: 'invoice.checkout', resourceId: invoiceId, sessionId, eventCreated,
          bankPayment, bankStarted, bankRefused: event.type === 'checkout.session.async_payment_failed',
        };
      }
      let metadata = object?.metadata;
      let paymentIntentId = event.type.startsWith('payment_intent.') ? objectId(object) : objectId(object?.payment_intent);
      if (!metadata?.eventRunnerOrderId && !event.type.startsWith('checkout.session.')) {
        if (!paymentIntentId && objectId(object?.charge)) {
          const charge = await sdk().charges.retrieve(objectId(object.charge));
          paymentIntentId = objectId(charge?.payment_intent);
        }
        if (paymentIntentId) metadata = (await sdk().paymentIntents.retrieve(paymentIntentId))?.metadata;
        if (metadata?.eventRunnerInvoiceId !== undefined && metadata.eventRunnerOrderId === undefined) {
          return { valid: true, eventType: 'ignored', deliveryId };
        }
      }
      const orderId = safeId(metadata?.eventRunnerOrderId);
      if (!orderId || !db) return { valid: false, reason: 'wrong_event' };
      const order = (await db.collection('ticket_orders').doc(orderId).get()).data();
      if (!scopeMatches(order, scope) || !metadataMatches(metadata, order) || order.id !== orderId ||
          (order.stripePaymentIntentId && paymentIntentId && order.stripePaymentIntentId !== paymentIntentId)) {
        return { valid: false, reason: 'wrong_event' };
      }
      if (event.type.startsWith('checkout.session.')) {
        if (order.stripeSessionId && order.stripeSessionId !== object.id) return { valid: false, reason: 'wrong_event' };
        // A completion can beat the create response. Recover that exact
        // durable attempt without treating a caller's Session ID as proof.
        if (!order.stripeSessionId) {
          await db.runTransaction(async (tx) => {
            const policy = await checkDemoWrites({ db, transaction: tx });
            throwIfDemoPolicyUnavailable(policy);
            if (!policy.ok) return;
            const ref = db.collection('ticket_orders').doc(orderId);
            const attemptRef = db.collection('ticket_payment_attempts').doc(order.attemptId);
            const snap = await tx.get(ref);
            const attempt = await tx.get(attemptRef);
            const live = snap.data();
            if (!scopeMatches(live, scope) || !metadataMatches(metadata, live) || !attempt.exists ||
                attempt.data()?.orderId !== orderId ||
                (live.stripeSessionId && live.stripeSessionId !== object.id) ||
                (attempt.data()?.stripeSessionId && attempt.data().stripeSessionId !== object.id)) {
              throw new Error('Stripe webhook could not recover its payment attempt.');
            }
            const at = now();
            tx.set(ref, { stripeSessionId: object.id, updatedAt: at }, { merge: true });
            tx.set(attemptRef, { stripeSessionId: object.id, updatedAt: at }, { merge: true });
          });
        }
      }
      return { valid: true, deliveryId, eventType: 'order.updated', resourceId: orderId };
    },

    async reconcileOrder(orderId) {
      const { reconcileStripeOrder } = require('../stripeReconcile.cjs');
      return reconcileStripeOrder({ db, provider, orderId, now });
    },

    async fetchOrder(orderId) { return provider.reconcileOrder(orderId); },

    async lookupByOrderNumber(orderId, email) {
      if (!safeId(orderId) || !db || typeof email !== 'string') return null;
      const before = (await db.collection('ticket_orders').doc(orderId).get()).data();
      const address = normalizeEmail(email);
      if (!scopeMatches(before, scope) || !before.seats?.some((seat) => normalizeEmail(seat.email) === address)) return null;
      const result = await provider.reconcileOrder(orderId);
      return result.tickets.filter((ticket) => normalizeEmail(ticket.email) === address);
    },

    /**
     * One page of orders, each reconciled and committed in turn. The page
     * token is the id of the last order handled, so a resumed page starts
     * at the first order it did not handle.
     *
     * `shouldStop` is the full sync's deadline. It is checked before each
     * order after the first, so one call always makes progress. A stopped
     * page answers `stoppedEarly: true`.
     *
     * An order that fails ends the page. The error carries
     * `partialProgress`: the tickets already committed, the token that
     * resumes at the failed order, and `outcomeKnown` (false when the
     * failed order may have written).
     */
    async listTickets({ pageToken, shouldStop } = {}) {
      if (!db) throw new Error('Stripe ticket reconciliation requires a database.');
      let query = db.collection('ticket_orders').where('provider', '==', 'stripe').orderBy('id').limit(ORDER_PAGE_SIZE);
      if (pageToken) {
        if (!safeId(pageToken)) throw Object.assign(new Error('Invalid Stripe ticket page token.'), { code: 'invalid-page-token' });
        query = query.startAfter(pageToken);
      }
      const tickets = [];
      let lastId = pageToken || null;
      const stopped = (cause, outcomeKnown) => Object.assign(
        new Error(`Stripe ticket sync stopped part way through a page: ${cause?.message || cause}`, { cause }),
        { partialProgress: { tickets, nextPageToken: lastId, outcomeKnown } },
      );
      let page;
      try { page = await query.get(); } catch (err) { throw stopped(err, true); }
      for (const [index, doc] of page.docs.entries()) {
        if (index > 0 && typeof shouldStop === 'function' && shouldStop()) {
          return { tickets, nextPageToken: lastId, stoppedEarly: true };
        }
        if (scopeMatches(doc.data(), scope)) {
          let result;
          try { result = await provider.reconcileOrder(doc.id); } catch (err) { throw stopped(err, false); }
          // A busy or blocked order writes nothing; the next run retries it.
          if (result.complete !== true) throw stopped(new Error('An order is still being reconciled; retry the sync.'), true);
          tickets.push(...result.tickets);
        }
        lastId = doc.id;
      }
      return { tickets, nextPageToken: page.size === ORDER_PAGE_SIZE ? page.docs.at(-1).id : null };
    },

    async getRegistrationPrompt(ctx = {}) {
      // Registration prompt entitlement skips apply to every provider and
      // trigger, before any delivery onceKey is used.
      if (ctx?.isSpeaker === true || ctx?.hasClaimedTicket === true) {
        return { send: false, templateId: null, ctaLabel: null, ctaUrl: null, action: null, bodyNote: null };
      }
      let publicBase;
      try { ({ publicBase } = parseEventPublicBase(env.EVENT_PUBLIC_URL)); } catch { return { send: false }; }
      if (!publicBase) return { send: false };
      return { send: true, templateId: 'ticket.get_ticket', ctaLabel: PROMPT_COPY.chooseTickets,
        ctaUrl: joinEventPath(publicBase, '/tickets'), action: 'purchase', bodyNote: null };
    },

    async registerWebhook({ callbackUrl }) {
      await assertAccount();
      let url;
      try { url = new URL(callbackUrl); } catch { throw new Error('A valid HTTPS webhook URL is required.'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
        throw new Error('A valid HTTPS webhook URL without credentials or query parameters is required.');
      }
      const endpoints = await allProviderPages((params) => sdk().webhookEndpoints.list(params), {});
      const endpoint = endpoints.find((item) => item.url === url.href && item.status === 'enabled' &&
        item.livemode === scope.livemode && WEBHOOK_EVENTS.every((type) => item.enabled_events?.includes(type)));
      if (!endpoint || !env.TICKETING_WEBHOOK_SECRET?.trim()) {
        throw new Error('Create a Stripe snapshot webhook endpoint with the documented event types, then bind its generated signing secret as TICKETING_WEBHOOK_SECRET and retry verification.');
      }
      return { webhookId: endpoint.id };
    },
  };
  return provider;
}

module.exports = {
  createStripeProvider, stripeScope, STRIPE_DEAUTHORIZED, PAYMENT_METHOD_TYPES, PAYMENT_METHOD_OPTIONS,
  internals: { WEBHOOK_EVENTS, scopeMatches, metadataMatches, objectId, safeId, allProviderPages, isInvoiceCheckoutRequest },
};
