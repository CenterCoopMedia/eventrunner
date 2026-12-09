'use strict';

// Firestore is a wake-up only. Re-read current financial and admission state,
// then use the existing managed-email send-once contract. No email work queue.
const { isOrderFulfilled } = require('shared/ticketCommerce');
const { joinEventPath } = require('shared/config/publicPath');
const { eventPublicAddress } = require('../core/config.cjs');
const { createHash } = require('node:crypto');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
const { attendeeUrl, renderAttendeeTemplate } = require('../email/attendeeTemplates.cjs');
const { loadTemplate } = require('../email/templates.cjs');
const { createEmailCore, internals: { SEND_SECRETS_BY_PROVIDER } } = require('../email/send.cjs');
const { stripeScope, internals: { scopeMatches } } = require('./providers/stripe.cjs');
const { claimTicket, isOwnPaidCheckout } = require('./registration.cjs');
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

async function linkPurchaserTickets({ db, auth, order, tickets, scope, now, log }) {
  const { purchaserUid: uid, purchaserEmail: email } = order;
  if (!uid || !email || !isOwnPaidCheckout(order, uid, email, scope)) return [];
  const externalIds = tickets.filter((ticket) => ticket.email === email && !ticket.claimedByUid)
    .map((ticket) => ticket.externalId);
  if (!externalIds.length) return [];
  const account = await auth.getUser(uid).catch((err) => {
    if (err.code !== 'auth/user-not-found') log.warn('Could not verify the purchaser for automatic ticket linking.', { code: err.code });
    return null;
  });
  if (account?.emailVerified !== true || account.disabled || account.email?.trim().toLowerCase() !== email) return [];
  const linked = [];
  for (const externalId of externalIds) {
    // The existing ticket write trigger recomputes access and handles the staff alert.
    const result = await claimTicket({ db, uid, email, externalId, checkoutScope: scope, now }).catch((err) => {
      log.warn('Could not link a paid ticket before confirmation.', { code: err.code });
      return null;
    });
    if (result?.claimed || ['already_mine', 'claimed_by_other'].includes(result?.reason)) linked.push(externalId);
  }
  return linked;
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
  const linked = new Set(auth ? await linkPurchaserTickets({ db, auth, order, tickets, scope, now, log }) : []);
  const publicBase = confirmationPublicBase(env);
  const config = await getConfig();
  const event = config?.event;
  const purchaserLanguage = attendeeLanguage(order, event);
  const purchaserEmail = typeof order.purchaserEmail === 'string' ? order.purchaserEmail.trim().toLowerCase() : '';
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
    // Claim invitations are only for outstanding claims. The purchaser's
    // separate confirmation remains available after attendees have claimed.
    if (ticket.claimedByUid || linked.has(ticket.externalId)) continue;
    const email = ticket.email?.trim().toLowerCase();
    if (!email) continue;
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
  for (const recipient of recipients) {
    const { template, override } = await loadTemplate({ db, id: recipient.templateId, now: () => now().getTime() });
    const { language } = recipient;
    const tokenValues = { ...recipient.tokens, cta_url: attendeeUrl(recipient.tokens.cta_url, language) };
    const rendered = renderAttendeeTemplate({ template, override, tokenValues, config, now, language });
    const addressKey = createHash('sha256').update(recipient.to).digest('hex');
    const onceKey = `ticket-confirmation:${orderId}:${recipient.templateId}:${addressKey}:${resendKey || 'initial'}`;
    const outcome = await send({
      to: recipient.to, ...rendered, tag: recipient.templateId, onceKey,
      source: 'ticketing-confirmation', storeRendered: false,
    }, { reportPreviousFailure: true });
    if (outcome.status !== 'sent') failed += 1;
    else if (outcome.skipped) skipped += 1;
    else sent += 1;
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
  return { sent, failed, alreadySent: sent === 0 && failed === 0 && skipped > 0 };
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
 * It starts at `since`, set once to the deploy that shipped this check
 * (EVENT_DEPLOYED_AT, written by deploy-client.yml) or the first scan if
 * that is earlier, so no order is missed after that deploy and none from
 * before it is counted. The watermark stays at the oldest unconfirmed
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
    const deployedAt = Date.parse(env.EVENT_DEPLOYED_AT || '');
    const since = Number.isFinite(deployedAt) ? Math.min(deployedAt, now()) : now();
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
  const { onRequest } = require('firebase-functions/v2/https');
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
    }),
    orderEmailCheck: onRequest({ region, timeoutSeconds: 120 }, (req, res) => orderEmailCheckHandler({
      db: () => require('../core/firestore.cjs').getDb(),
    })(req, res)),
  };
}

module.exports = {
  findUnconfirmedOrders, orderEmailCheckHandler, sendOrderConfirmations,
  get handlers() { return buildHandlers(); }, internals: { receiptAmount, addOnSummary },
};
