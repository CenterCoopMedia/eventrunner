'use strict';

// Firestore is a wake-up only. Re-read current financial and admission state,
// then use the existing managed-email send-once contract. No email work queue.
const { isOrderFulfilled, isSettlingPayment } = require('shared/ticketCommerce');
const { joinEventPath } = require('shared/config/publicPath');
const { eventPublicAddress } = require('../core/config.cjs');
const { createHash } = require('node:crypto');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
const { attendeeUrl, renderAttendeeTemplate } = require('../email/attendeeTemplates.cjs');
const { loadTemplate } = require('../email/templates.cjs');
const { createEmailCore, internals: { SEND_SECRETS_BY_PROVIDER } } = require('../email/send.cjs');
const { stripeScope, internals: { scopeMatches } } = require('./providers/stripe.cjs');
const { normalizeEmail } = require('shared/email');
const { linkTicketsForEmail } = require('./registration.cjs');
const { ActionsTokenError, verifyActionsToken } = require('shared/githubActionsToken');

function receiptAmount(order, language = 'en') {
  const format = new Intl.NumberFormat(language, { style: 'currency', currency: order.currency.toUpperCase() });
  const exponent = format.resolvedOptions().maximumFractionDigits;
  return format.format(order.totalAmount / (10 ** exponent));
}

/** "2 × Reception" per add-on line; empty when the order has none. */
function addOnSummary(lines) {
  return (lines || []).map((line) => `${line.quantity} × ${line.name}`).join(', ');
}

function confirmationPublicBase(env) {
  const { publicBase } = eventPublicAddress(env.EVENT_PUBLIC_URL, env);
  if (!publicBase) {
    throw new Error('Ticket confirmations require a configured public event URL.');
  }
  return publicBase;
}

async function sendOrderConfirmations({ db, getConfig, orderId, resendKey = null, actorUid = null, sendEmail, auth, env = process.env, now = () => new Date(), log = console, confirmedOrder }) {
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return { sent: 0, alreadySent: false, skipped: 'read-only-demo' };
  const order = confirmedOrder ? confirmedOrder.order : (await db.collection('ticket_orders').doc(orderId).get()).data();
  if (!order || order.provider !== 'stripe' || !isOrderFulfilled(order)) {
    return { sent: 0, alreadySent: false, skipped: 'not-confirmed' };
  }
  // Use the provider's normalized deployment identity without creating its
  // SDK client or requiring payment secrets in this email-only trigger.
  const scope = stripeScope(env);
  if (!scopeMatches(order, scope)) {
    return { sent: 0, alreadySent: false, skipped: 'not-confirmed' };
  }
  let orderTickets = confirmedOrder?.tickets;
  if (!orderTickets) {
    const refs = (order.ticketIds || []).slice(0, 20).map((id) => db.collection('tickets').doc(id));
    orderTickets = (await Promise.all(refs.map((ref) => ref.get()))).map((snap) => snap.data()).filter(Boolean);
  }
  const tickets = orderTickets.filter((ticket) => ticket.orderId === orderId && ticket.status === 'valid');
  if (tickets.length === 0) return { sent: 0, alreadySent: false, skipped: 'no-valid-tickets' };
  const purchaserEmail = normalizeEmail(order.purchaserEmail);
  // Link the purchaser's own seats before deciding whether they need a claim
  // invitation. The ticket write trigger links every other address.
  const linked = new Set();
  const purchaserTickets = tickets.filter((ticket) => !ticket.claimedByUid && normalizeEmail(ticket.email) === purchaserEmail);
  if (auth && purchaserEmail && purchaserTickets.length) {
    await linkTicketsForEmail({ db, auth, email: purchaserEmail, env, now }).catch((err) => {
      log.warn('Could not link the purchaser ticket before confirmation.', { code: err?.code });
    });
    // The ticket-write trigger can win the claim after the initial read.
    const refs = purchaserTickets.map((ticket) => db.collection('tickets').doc(ticket.externalId));
    for (const snapshot of await db.getAll(...refs)) {
      if (snapshot.data()?.claimedByUid) linked.add(snapshot.id);
    }
  }
  const publicBase = confirmationPublicBase(env);
  const config = await getConfig();
  // Same base as the claim and order links. The templates leave the profile
  // line out when profile_url is empty.
  const profileUrl = joinEventPath(publicBase, '/profile');
  const event = config?.event;
  const purchaserLanguage = attendeeLanguage(order, event);
  let send = sendEmail;
  if (!send) {
    const { getEmailProvider } = require('../email/providers/index.cjs');
    send = createEmailCore({ db, provider: getEmailProvider({ env }), getConfig }).send;
  }
  const recipients = [];
  if (order.purchaserEmail) {
    recipients.push({
      to: order.purchaserEmail, templateId: 'ticket.order_confirmation', language: purchaserLanguage,
      tokens: { order_reference: orderId, ticket_count: String(order.ticketIds.length), total_amount: receiptAmount(order, purchaserLanguage), add_ons: addOnSummary(order.addOnLines), cta_url: joinEventPath(publicBase, `/tickets/status?orderId=${encodeURIComponent(orderId)}`) },
    });
  }
  const attendees = new Map();
  for (const ticket of tickets) {
    const email = normalizeEmail(ticket.email);
    if (!email) continue;
    // The purchaser's order confirmation already covers a seat in their
    // account. Every other attendee hears about the ticket in the first
    // send, even when it already joined their account automatically: the
    // link tells them nothing. A staff resend skips seats already claimed.
    const claimed = ticket.claimedByUid || linked.has(ticket.externalId);
    if (claimed && (email === purchaserEmail || resendKey)) continue;
    const existing = attendees.get(email) || { firstName: ticket.firstName || '', count: 0, addOns: new Map() };
    existing.count += 1;
    for (const addOn of ticket.addOns || []) {
      if (addOn.status === 'valid') existing.addOns.set(addOn.name, (existing.addOns.get(addOn.name) || 0) + 1);
    }
    attendees.set(email, existing);
  }
  const assigned = [...attendees.keys()].filter((email) => email !== purchaserEmail);
  const accountsByEmail = new Map();
  if (assigned.length > 0) {
    const accounts = await db.collection('users').where('email', 'in', assigned).get();
    for (const account of accounts.docs) {
      const data = account.data();
      accountsByEmail.set(data.email, accountsByEmail.has(data.email) ? null : { registrationLanguage: data.registrationLanguage });
    }
  }
  for (const [email, attendee] of attendees) {
    const language = email === purchaserEmail ? purchaserLanguage : attendeeLanguage(accountsByEmail.get(email), event);
    recipients.push({
      to: email, templateId: 'ticket.attendee_confirmation', language,
      tokens: {
        first_name: attendee.firstName, order_reference: orderId, ticket_count: String(attendee.count),
        add_ons: addOnSummary([...attendee.addOns].map(([name, quantity]) => ({ name, quantity }))), cta_url: joinEventPath(publicBase, `/ticket/claim?order=${encodeURIComponent(orderId)}`),
      },
    });
  }
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  // Messages another request of this round is still sending (#1790): not
  // known to be delivered, so the answer cannot read as complete.
  let pending = 0;
  for (const recipient of recipients) {
    const { template, override } = await loadTemplate({ db, id: recipient.templateId, now: () => now().getTime() });
    const { language } = recipient;
    const tokenValues = { ...recipient.tokens, cta_url: attendeeUrl(recipient.tokens.cta_url, language), profile_url: attendeeUrl(profileUrl, language) };
    const rendered = renderAttendeeTemplate({ template, override, tokenValues, config, now, language });
    const addressKey = createHash('sha256').update(recipient.to).digest('hex');
    const onceKey = `ticket-confirmation:${orderId}:${recipient.templateId}:${addressKey}:${resendKey || 'initial'}`;
    const outcome = await send({
      to: recipient.to, ...rendered, tag: recipient.templateId, onceKey,
      source: 'ticketing-confirmation', storeRendered: false,
    }, { reportPreviousFailure: true });
    if (outcome.status !== 'sent') failed += 1;
    else if (outcome.skipped) {
      skipped += 1;
      if (outcome.accepted === false) pending += 1;
    } else sent += 1;
  }
  // Keep earlier failures visible when a retry finishes other recipients
  // or when an explicit resend already has a needs-attention audit entry.
  if (sent || failed || (resendKey && skipped)) {
    const key = createHash('sha256').update(`ticket-email:${orderId}:${resendKey || 'initial'}`).digest('hex');
    const ref = db.collection('admin_logs').doc(key);
    failed = await db.runTransaction(async (tx) => {
      const previous = (await tx.get(ref)).data()?.details;
      const previousFailures = previous?.failed || 0;
      const failures = Math.max(failed, previousFailures);
      if (sent || failures > previousFailures) {
        tx.set(ref, {
          action: failures ? 'ticketing.confirmation-needs-attention' : 'ticketing.confirmation-sent',
          docPath: `ticket_orders/${orderId}`, orderId, uid: actorUid, actorUid,
          at: now(), reason: failures ? 'Some ticket messages could not be confirmed. Review the email log before resending.' : null,
          ticketIds: [], details: { sent: sent + (previous?.sent || 0), failed: failures, explicitResend: Boolean(resendKey) },
        });
      }
      return failures;
    });
  }
  return { sent, failed, pending, alreadySent: sent === 0 && failed === 0 && skipped > 0 };
}

/**
 * The purchaser's notice about a bank payment (ACH Direct Debit) that settles
 * after Checkout: "processing" while the seats are held, "failed" after the
 * bank refused it and the seats were released (stripeReconcile.cjs). It reads
 * the order's current state, so a repeated or late trigger sends only what is
 * true now, and each notice is sent at most once per Checkout Session.
 */
async function sendPaymentNotice({ db, getConfig, orderId, sendEmail, env = process.env, now = () => new Date() }) {
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return { sent: false, skipped: 'read-only-demo' };
  const order = (await db.collection('ticket_orders').doc(orderId).get()).data();
  if (!order || order.provider !== 'stripe' || !order.purchaserEmail || !order.stripeSessionId ||
      !scopeMatches(order, stripeScope(env))) {
    return { sent: false, skipped: 'no-notice' };
  }
  let notice = null;
  if (order.status === 'failed') notice = 'failed';
  else if (isSettlingPayment(order)) notice = 'processing';
  if (!notice) return { sent: false, skipped: 'no-notice' };
  const templateId = notice === 'failed' ? 'ticket.payment_failed' : 'ticket.payment_processing';
  const publicBase = confirmationPublicBase(env);
  const config = await getConfig();
  const language = attendeeLanguage(order, config?.event);
  const ctaUrl = notice === 'failed'
    ? joinEventPath(publicBase, '/tickets')
    : joinEventPath(publicBase, `/tickets/status?orderId=${encodeURIComponent(orderId)}`);
  const tokenValues = {
    order_reference: orderId, ticket_count: String(order.ticketIds?.length || 0),
    total_amount: receiptAmount(order, language), cta_url: attendeeUrl(ctaUrl, language),
  };
  const { template, override } = await loadTemplate({ db, id: templateId, now: () => now().getTime() });
  const rendered = renderAttendeeTemplate({ template, override, tokenValues, config, now, language });
  let send = sendEmail;
  if (!send) {
    const { getEmailProvider } = require('../email/providers/index.cjs');
    send = createEmailCore({ db, provider: getEmailProvider({ env }), getConfig }).send;
  }
  const outcome = await send({
    to: order.purchaserEmail, ...rendered, tag: templateId,
    onceKey: `ticket-payment:${orderId}:${order.stripeSessionId}:${notice}`,
    source: 'ticketing-payment-notice', storeRendered: false,
  });
  return { sent: outcome.status === 'sent' && !outcome.skipped, notice };
}

const ADMITTING = ['valid', 'pending_info'];
const ENDED = ['cancelled', 'refunded'];

/**
 * The holder's notice that a ticket stopped admitting them (#1051): staff
 * canceled it, staff recorded a refund for it, or a full Stripe refund ended
 * it. The ticket write is the wake-up; the move from an admitting status to
 * an ended one is the only cause. Ended statuses never admit again, so one
 * notice per ticket id is the send-once key; a ticket issued again has a new
 * id. A failed or uncertain send leaves an attention row in the order's
 * audit list, the same as a confirmation.
 */
async function holderAccount(db, ticket, email) {
  if (ticket.claimedByUid) return (await db.collection('users').doc(ticket.claimedByUid).get()).data() ?? null;
  const matches = await db.collection('users').where('email', '==', email).limit(2).get();
  return matches.docs.length === 1 ? matches.docs[0].data() : null;
}

async function sendCancellationNotice({ db, getConfig, ticketId, before, sendEmail, env = process.env, now = () => new Date() }) {
  if (!ADMITTING.includes(before?.status)) return { sent: false, skipped: 'no-change' };
  // Event Runner sells and ends only Stripe tickets. Another provider's
  // system mails its own attendees.
  if ((env.EVENT_TICKETING_PROVIDER || '').trim() !== 'stripe') return { sent: false, skipped: 'not-ours' };
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return { sent: false, skipped: 'read-only-demo' };
  const ticket = (await db.collection('tickets').doc(ticketId).get()).data();
  if (!ticket || !ENDED.includes(ticket.status) || !normalizeEmail(ticket.email) || !ticket.orderId) {
    return { sent: false, skipped: 'no-change' };
  }
  const order = (await db.collection('ticket_orders').doc(ticket.orderId).get()).data();
  if (!order || order.provider !== 'stripe' || !scopeMatches(order, stripeScope(env))) {
    return { sent: false, skipped: 'not-ours' };
  }
  const to = normalizeEmail(ticket.email);
  const config = await getConfig();
  const event = config?.event;
  // The holder's own account first (the claimed one, else the one account
  // with this address), then the order's language when the holder bought
  // it, then the event default.
  const account = await holderAccount(db, ticket, to);
  const language = account?.registrationLanguage
    ? attendeeLanguage(account, event)
    : attendeeLanguage(to === normalizeEmail(order.purchaserEmail) ? order : null, event);
  const publicBase = confirmationPublicBase(env);
  const tokenValues = {
    first_name: ticket.firstName || '', order_reference: ticket.orderId, ticket_type: ticket.ticketClass || '',
    refunded: ticket.status === 'refunded' ? 'yes' : '',
    cta_url: attendeeUrl(joinEventPath(publicBase, '/tickets/mine'), language),
  };
  const { template, override } = await loadTemplate({ db, id: 'ticket.cancelled', now: () => now().getTime() });
  const rendered = renderAttendeeTemplate({ template, override, tokenValues, config, now, language });
  let send = sendEmail;
  if (!send) {
    const { getEmailProvider } = require('../email/providers/index.cjs');
    send = createEmailCore({ db, provider: getEmailProvider({ env }), getConfig }).send;
  }
  const outcome = await send({
    to, ...rendered, tag: 'ticket.cancelled', onceKey: `ticket-cancelled:${ticketId}`,
    source: 'ticketing-cancellation', storeRendered: false,
  }, { reportPreviousFailure: true });
  const failed = outcome.status !== 'sent';
  // A replay whose earlier send the provider has not accepted yet may still
  // fail, so it writes nothing; that send records its own result.
  if (outcome.skipped && !failed && outcome.accepted !== true) return { sent: false, failed: false };
  // Every other pass writes the row, confirmed replays included: a retry
  // after a lost audit write restores it, and its id keeps one row per ticket.
  const ref = db.collection('admin_logs').doc(createHash('sha256').update(`ticket-cancelled:${ticketId}`).digest('hex'));
  await ref.set({
    action: failed ? 'ticketing.cancellation-notice-needs-attention' : 'ticketing.cancellation-notice-sent',
    docPath: `ticket_orders/${ticket.orderId}`, orderId: ticket.orderId, uid: null, actorUid: null, at: now(),
    reason: failed ? 'The cancellation email to the ticket holder could not be confirmed. Review the email log.' : null,
    ticketIds: [ticketId], details: { failed: failed ? 1 : 0 },
  });
  return { sent: !failed && !outcome.skipped, failed };
}

const CHECK_GRACE_MS = 10 * 60 * 1000;
const CHECK_AUDIENCE = 'eventrunner-order-email-check';
const CHECK_WORKFLOW = '.github/workflows/email-reconcile.yml';
const CHECK_STATE = ['email_checks', 'order_confirmations'];
const CONFIRMATION_PREFIX = (orderId) => `ticket-confirmation:${orderId}:ticket.order_confirmation:`;

const millis = (value) => (value instanceof Date ? value.getTime() : value?.toMillis?.());

/** True when a send of this order's purchaser confirmation, first or resend, was accepted. */
async function confirmationAccepted(db, orderId) {
  const prefix = CONFIRMATION_PREFIX(orderId);
  const range = (collection) => db.collection(collection).where('onceKey', '>=', prefix).where('onceKey', '<=', `${prefix}\uf8ff`).get();
  const [claims, sent] = await Promise.all([range('email_claims'), range('sent_emails')]);
  // The claim's acceptedAt, or the audit row when that claim update failed.
  if (claims.docs.some((claim) => claim.data().acceptedAt)) return { accepted: true };
  if (sent.docs.some((row) => row.data().status === 'sent')) return { accepted: true };
  return { accepted: false, state: claims.empty ? 'never attempted' : 'claimed, not accepted' };
}

/**
 * Paid Stripe orders in this site's scope whose purchaser confirmation was
 * never accepted 10 minutes after payment. The scan resumes from
 * `email_checks/order_confirmations.checkedThrough`, the payment time before
 * which every order is confirmed, so an outage of any length is caught up.
 * It starts at `since`, set once by the first scan, so no order paid before
 * the check existed is counted. A new site misses no order before its first
 * scan: paid sales need the Owner's Stripe Connect click and a preview after
 * the build, so no paid order exists that early. The watermark stays at the oldest unconfirmed
 * order until it is confirmed.
 * A site that does not sell through Stripe, or a read-only demo, has none.
 */
async function findUnconfirmedOrders({ db, env = process.env, now = Date.now }) {
  if ((env.EVENT_TICKETING_PROVIDER || '').trim() !== 'stripe') return { misses: [] };
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return { misses: [] };
  const scope = stripeScope(env);
  const ref = db.collection(CHECK_STATE[0]).doc(CHECK_STATE[1]);
  const until = now() - CHECK_GRACE_MS;
  const from = await db.runTransaction(async (tx) => {
    const state = (await tx.get(ref)).data();
    const start = millis(state?.checkedThrough) ?? millis(state?.since);
    if (start !== undefined) return start;
    const since = now();
    tx.set(ref, { since: new Date(since) });
    return since;
  });
  if (from > until) return { misses: [] };
  const paid = await db.collection('ticket_orders')
    .where('paidAt', '>=', new Date(from)).where('paidAt', '<=', new Date(until)).get();
  const due = paid.docs.filter((doc) => {
    const order = doc.data();
    return isOrderFulfilled(order) && scopeMatches(order, scope) && order.purchaserEmail;
  });
  const results = await Promise.all(due.map(async (doc) => ({ doc, ...await confirmationAccepted(db, doc.id) })));
  const unconfirmed = results.filter((result) => !result.accepted);
  const checkedThrough = unconfirmed.length ? Math.min(...unconfirmed.map(({ doc }) => millis(doc.data().paidAt))) : until;
  await ref.set({ checkedThrough: new Date(checkedThrough) }, { merge: true });
  return { misses: unconfirmed.map(({ doc, state }) => ({ orderId: doc.id, state })) };
}

/** `orderEmailCheck`: only the email-reconcile workflow on main may call it (GitHub OIDC). */
function orderEmailCheckHandler({ db, env = process.env, fetch = globalThis.fetch, now = Date.now, log = console }) {
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'POST only.' } });
      return;
    }
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers?.authorization || '')?.[1];
    const repository = (env.EVENT_GITHUB_REPOSITORY || '').trim();
    try {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('EVENT_GITHUB_REPOSITORY is not set');
      await verifyActionsToken({ token, repository, fetch, now, audience: CHECK_AUDIENCE, workflow: CHECK_WORKFLOW, events: ['schedule', 'workflow_dispatch'] });
    } catch (err) {
      if (err instanceof ActionsTokenError) {
        log.warn('orderEmailCheck: refused a token', err.message);
        res.status(401).json({ error: { code: 'unauthenticated', message: 'This call needs the email-reconcile workflow token.' } });
        return;
      }
      log.error('orderEmailCheck failed', err.message);
      res.status(503).json({ error: { code: 'unavailable', message: 'Try again later.' } });
      return;
    }
    res.status(200).json(await findUnconfirmedOrders({ db: db(), env, now }));
  };
}

function buildHandlers() {
  const { onDocumentWritten } = require('firebase-functions/v2/firestore');
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const selected = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secrets = (SEND_SECRETS_BY_PROVIDER[selected] || []).map(defineSecret);
  return {
    onTicketOrderConfirmation: onDocumentWritten({ region, document: 'ticket_orders/{orderId}', retry: true, secrets }, async (event) => {
      if (!event.data?.after?.exists) return;
      const { getDb } = require('../core/firestore.cjs');
      const { getEventConfig } = require('../core/config.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const db = getDb();
      await sendOrderConfirmations({ db, getConfig: () => getEventConfig({ db }), auth: getAuth(), orderId: event.params.orderId });
      await sendPaymentNotice({ db, getConfig: () => getEventConfig({ db }), orderId: event.params.orderId });
    }),
    onTicketCancellationNotice: onDocumentWritten({ region, document: 'tickets/{ticketId}', retry: true, secrets }, async (event) => {
      const before = event.data?.before?.exists ? event.data.before.data() : null;
      if (!before || !event.data?.after?.exists) return;
      const { getDb } = require('../core/firestore.cjs');
      const { getEventConfig } = require('../core/config.cjs');
      const db = getDb();
      await sendCancellationNotice({ db, getConfig: () => getEventConfig({ db }), ticketId: event.params.ticketId, before });
    }),
    orderEmailCheck: onRequest({ region, timeoutSeconds: 120 }, (req, res) => orderEmailCheckHandler({
      db: () => require('../core/firestore.cjs').getDb(),
    })(req, res)),
  };
}

module.exports = {
  findUnconfirmedOrders, orderEmailCheckHandler, sendCancellationNotice, sendOrderConfirmations, sendPaymentNotice,
  get handlers() { return buildHandlers(); }, internals: { receiptAmount, addOnSummary },
};
