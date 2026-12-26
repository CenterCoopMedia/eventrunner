'use strict';

// Firestore is a wake-up only. Re-read current financial and admission state,
// then use the existing managed-email send-once contract. No email work queue.
const { isOrderFulfilled, isSettlingPayment } = require('shared/ticketCommerce');
const { registrationClosed } = require('shared/config/lifecycle');
const { ticketDaysSentence } = require('shared/ticketDays');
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

/**
 * "Friday pass: valid only on Friday, May 14. Full pass: valid on all event
 * days." Empty when every ticket is for the whole event. The days come from
 * the ticket, their dates from the event, so a moved day reads right.
 */
function ticketDaysSummary(tickets, days, language) {
  if (!tickets.some((ticket) => ticket.dayIds)) return '';
  const lines = tickets.map((ticket) => {
    const sentence = ticketDaysSentence(ticket.dayIds, days, language);
    return sentence && `${ticket.ticketClass}: ${sentence[0].toLowerCase()}${sentence.slice(1)}.`;
  });
  return [...new Set(lines.filter(Boolean))].join(' ');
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
      tokens: { order_reference: orderId, ticket_count: String(order.ticketIds.length), total_amount: receiptAmount(order, purchaserLanguage), add_ons: addOnSummary(order.addOnLines), ticket_days: ticketDaysSummary(tickets, event?.days, purchaserLanguage), cta_url: joinEventPath(publicBase, `/tickets/status?orderId=${encodeURIComponent(orderId)}`) },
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
    const existing = attendees.get(email) || { firstName: ticket.firstName || '', count: 0, addOns: new Map(), tickets: [] };
    existing.count += 1;
    existing.tickets.push(ticket);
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
      accountsByEmail.set(data.email, accountsByEmail.has(data.email) ? null : { registrationLanguage: data.registrationLanguage, signInLanguage: data.signInLanguage });
    }
  }
  for (const [email, attendee] of attendees) {
    const language = email === purchaserEmail ? purchaserLanguage : attendeeLanguage(accountsByEmail.get(email), event);
    recipients.push({
      to: email, templateId: 'ticket.attendee_confirmation', language,
      tokens: {
        first_name: attendee.firstName, order_reference: orderId, ticket_count: String(attendee.count),
        add_ons: addOnSummary([...attendee.addOns].map(([name, quantity]) => ({ name, quantity }))), ticket_days: ticketDaysSummary(attendee.tickets, event?.days, language), cta_url: joinEventPath(publicBase, `/ticket/claim?order=${encodeURIComponent(orderId)}`),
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
 * The audit rows of the emails that tell a person about one order event: a
 * ticket that ended, or a bank payment that settles late. Each email has one
 * row, found by its id. A failed or uncertain send leaves the
 * `-needs-attention` action, which the order page shows with a way to send
 * the email again (resendOrderNotice).
 *
 * `details.round` counts the sends that staff asked for. Each round has a
 * send-once key of its own, and a replay of an earlier round never replaces
 * the result of a later one. `details.unknown` says that the email may have
 * arrived. A later refusal does not take that back (`doubt`).
 */
const ADMITTING = ['valid', 'pending_info'];
const ENDED = ['cancelled', 'refunded'];
const NOTICE_ROWS = Object.freeze({
  cancellation: 'ticketing.cancellation-notice',
  payment: 'ticketing.payment-notice',
});
const hashOf = (value) => createHash('sha256').update(value).digest('hex');
const cancellationKey = (ticketId) => `ticket-cancelled:${ticketId}`;
const paymentKey = (orderId, order, notice) => `ticket-payment:${orderId}:${order.stripeSessionId}:${notice}`;
const roundKey = (key, round) => (round ? `${key}:resend-${round}` : key);

/** Which payment notice is true for this order now, or null. */
function paymentNoticeOf(order) {
  if (!order?.stripeSessionId) return null;
  if (order.status === 'failed') return 'failed';
  return isSettlingPayment(order) ? 'processing' : null;
}

/** Store what a send did. @returns {{ sent: boolean, failed: boolean, unknown: boolean }} */
async function recordNotice({ db, kind, key, round, actorUid, orderId, ticketIds, reason, outcome, now, keepSent, doubt }) {
  const failed = outcome.status !== 'sent';
  const unknown = failed && Boolean(outcome.uncertain || outcome.ambiguous);
  // A replay whose earlier send the provider has not accepted yet may still
  // fail, so it writes nothing; that send records its own result.
  if (outcome.skipped && !failed && outcome.accepted !== true) return { sent: false, failed: false, unknown: false };
  const action = `${NOTICE_ROWS[kind]}-${failed ? 'needs-attention' : 'sent'}`;
  const ref = db.collection('admin_logs').doc(hashOf(key));
  // Confirmed replays write too: a retry after a lost audit write restores the row.
  await db.runTransaction(async (tx) => {
    const previous = (await tx.get(ref)).data();
    if (!previous && !failed && !keepSent) return;
    const stored = previous?.details?.round || 0;
    if (previous && (stored > round || (stored === round && previous.action === action && previous.details?.unknown === (unknown || doubt)))) return;
    tx.set(ref, {
      action, docPath: `ticket_orders/${orderId}`, orderId, uid: actorUid, actorUid, at: now(),
      reason: failed ? reason : null, ticketIds, details: { failed: failed ? 1 : 0, round, unknown: unknown || (failed && doubt) },
    });
  });
  return { sent: !failed && !outcome.skipped, failed, unknown };
}

/**
 * How an audit row's email can be sent again, or null: it did not fail, or
 * what it says is no longer true, or the order has no address any more.
 *
 * @param {{ id: string, row: object, order: object, tickets: object[] }} args
 *   `order` with its `id`
 * @returns {{ kind: string, round: number, mayHaveArrived: boolean }|null}
 */
function noticeResend({ id, row, order, tickets }) {
  const kind = Object.keys(NOTICE_ROWS).find((name) => row.action === `${NOTICE_ROWS[name]}-needs-attention`);
  if (!kind || order.namesDeletedAt) return null;
  const applies = kind === 'cancellation'
    ? tickets.some((ticket) => ticket.id === row.ticketIds?.[0] && ENDED.includes(ticket.status))
    : Boolean(paymentNoticeOf(order)) && id === hashOf(paymentKey(order.id, order, paymentNoticeOf(order)));
  // A row from before `unknown` was stored does not say, so it counts as unknown.
  return applies ? { kind, round: row.details?.round || 0, mayHaveArrived: row.details?.unknown !== false } : null;
}

/**
 * The purchaser's notice about a bank payment (ACH Direct Debit) that settles
 * after Checkout: "processing" while the seats are held, "failed" after the
 * bank refused it and the seats were released (stripeReconcile.cjs). It reads
 * the order's current state, so a repeated or late trigger sends only what is
 * true now, and each notice is sent at most once per Checkout Session, and
 * once more for each `round` that staff ask for of the row `noticeId`, to the
 * address `seenEmail` that they saw.
 */
async function sendPaymentNotice({ db, getConfig, orderId, round = 0, noticeId = null, seenEmail = null, doubt = false, actorUid = null, sendEmail, env = process.env, now = () => new Date() }) {
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return { sent: false, skipped: 'read-only-demo' };
  const order = (await db.collection('ticket_orders').doc(orderId).get()).data();
  if (!order || order.provider !== 'stripe' || !order.purchaserEmail || !order.stripeSessionId ||
      !scopeMatches(order, stripeScope(env))) {
    return { sent: false, skipped: 'no-notice' };
  }
  const notice = paymentNoticeOf(order);
  if (!notice) return { sent: false, skipped: 'no-notice' };
  const key = paymentKey(orderId, order, notice);
  // The payment moved on after staff asked for a send again. The trigger of
  // that change sends the new email, so this call must not send it too.
  if (noticeId && (noticeId !== hashOf(key) || order.purchaserEmail !== seenEmail)) return { sent: false, skipped: 'no-notice' };
  const templateId = notice === 'failed' ? 'ticket.payment_failed' : 'ticket.payment_processing';
  const publicBase = confirmationPublicBase(env);
  const config = await getConfig();
  const language = attendeeLanguage(order, config?.event);
  const closed = registrationClosed(config?.event, now());
  const ctaUrl = notice === 'failed' && !closed
    ? joinEventPath(publicBase, '/tickets')
    : joinEventPath(publicBase, `/tickets/status?orderId=${encodeURIComponent(orderId)}`);
  const tokenValues = {
    order_reference: orderId, ticket_count: String(order.ticketIds?.length || 0),
    total_amount: receiptAmount(order, language), cta_url: attendeeUrl(ctaUrl, language),
    ...(notice === 'failed' ? { sales_open: closed ? '' : 'yes', sales_closed: closed ? 'yes' : '' } : {}),
  };
  const { template, override } = await loadTemplate({ db, id: templateId, now: () => now().getTime() });
  const rendered = renderAttendeeTemplate({ template, override, tokenValues, config, now, language });
  let send = sendEmail;
  if (!send) {
    const { getEmailProvider } = require('../email/providers/index.cjs');
    send = createEmailCore({ db, provider: getEmailProvider({ env }), getConfig }).send;
  }
  const outcome = await send({
    to: order.purchaserEmail, ...rendered, tag: templateId, onceKey: roundKey(key, round),
    source: 'ticketing-payment-notice', storeRendered: false,
  }, { reportPreviousFailure: true });
  return { notice, ...await recordNotice({
    db, kind: 'payment', key, round, actorUid, orderId, ticketIds: [], outcome, now, keepSent: false, doubt,
    reason: 'The email to the buyer about their bank payment could not be confirmed.',
  }) };
}

/**
 * The holder's notice that a ticket stopped admitting them (#1051): staff
 * canceled it, staff recorded a refund for it, or a full Stripe refund ended
 * it. The ticket write is the wake-up; the move from an admitting status to
 * an ended one is the only cause. Ended statuses never admit again, so one
 * notice per ticket id is the send-once key; a ticket issued again has a new
 * id. A failed or uncertain send leaves an attention row in the order's
 * audit list, the same as a confirmation, and staff can ask for another
 * `round` from there, to the address `seenEmail` that they saw.
 */
async function holderAccount(db, ticket, email) {
  if (ticket.claimedByUid) return (await db.collection('users').doc(ticket.claimedByUid).get()).data() ?? null;
  const matches = await db.collection('users').where('email', '==', email).limit(2).get();
  return matches.docs.length === 1 ? matches.docs[0].data() : null;
}

async function sendCancellationNotice({ db, getConfig, ticketId, before, round = 0, seenEmail = null, doubt = false, actorUid = null, sendEmail, env = process.env, now = () => new Date() }) {
  if (!round && !ADMITTING.includes(before?.status)) return { sent: false, skipped: 'no-change' };
  // Event Runner sells and ends only Stripe tickets. Another provider's
  // system mails its own attendees.
  if ((env.EVENT_TICKETING_PROVIDER || '').trim() !== 'stripe') return { sent: false, skipped: 'not-ours' };
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return { sent: false, skipped: 'read-only-demo' };
  const ticket = (await db.collection('tickets').doc(ticketId).get()).data();
  // An imported ticket keeps the order number of the system that sold it.
  if (ticket?.provider === 'manual') return { sent: false, skipped: 'not-ours' };
  if (!ticket || !ENDED.includes(ticket.status) || !normalizeEmail(ticket.email) || !ticket.orderId) {
    return { sent: false, skipped: 'no-change' };
  }
  if (round && ticket.email !== seenEmail) return { sent: false, skipped: 'no-change' };
  const order = (await db.collection('ticket_orders').doc(ticket.orderId).get()).data();
  if (!order || order.provider !== 'stripe' || !scopeMatches(order, stripeScope(env))) {
    return { sent: false, skipped: 'not-ours' };
  }
  const to = normalizeEmail(ticket.email);
  const config = await getConfig();
  const event = config?.event;
  // The holder's own account first (the claimed one, else the one account
  // with this address), then the order's language when the holder bought
  // it, then the account's first sign-in, then the event default.
  const account = await holderAccount(db, ticket, to);
  const bought = to === normalizeEmail(order.purchaserEmail);
  const language = attendeeLanguage({
    registrationLanguage: account?.registrationLanguage || (bought ? order.registrationLanguage : null),
    signInLanguage: account?.signInLanguage,
  }, event);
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
    to, ...rendered, tag: 'ticket.cancelled', onceKey: roundKey(cancellationKey(ticketId), round),
    source: 'ticketing-cancellation', storeRendered: false,
  }, { reportPreviousFailure: true });
  return recordNotice({
    db, kind: 'cancellation', key: cancellationKey(ticketId), round, actorUid, orderId: ticket.orderId, ticketIds: [ticketId], outcome, now, keepSent: true, doubt,
    reason: 'The cancellation email to the ticket holder could not be confirmed.',
  });
}

/**
 * Send one failed notice again, for staff. The new round is taken in a
 * transaction before the email leaves, so of two presses from the same view
 * one sends and the other is told that the notice moved on. The row says
 * `unknown` until the result is stored, so a call that stops half way leaves
 * it for staff with the warning that the email may have arrived.
 *
 * @returns {Promise<'nothing'|'confirm'|'sent'|'refused'|'unknown'>}
 */
async function resendOrderNotice({ db, order, tickets, noticeId, seenRound, confirmed, actorUid, ...deps }) {
  const ref = db.collection('admin_logs').doc(noticeId);
  const claim = await db.runTransaction(async (tx) => {
    const row = (await tx.get(ref)).data();
    const resend = row?.orderId === order.id ? noticeResend({ id: noticeId, row, order, tickets }) : null;
    if (!resend || resend.round !== seenRound) return { refusal: 'nothing' };
    if (resend.mayHaveArrived && !confirmed) return { refusal: 'confirm' };
    const round = resend.round + 1;
    tx.update(ref, { details: { failed: 1, round, unknown: true } });
    return { round, kind: resend.kind, ticketId: row.ticketIds?.[0], unknown: resend.mayHaveArrived };
  });
  if (claim.refusal) return claim.refusal;
  const { round, kind, ticketId, unknown } = claim;
  const result = kind === 'cancellation'
    ? await sendCancellationNotice({ db, ticketId, round, seenEmail: tickets.find(({ id }) => id === ticketId).email, doubt: unknown, actorUid, ...deps })
    : await sendPaymentNotice({ db, orderId: order.id, round, noticeId, seenEmail: order.purchaserEmail, doubt: unknown, actorUid, ...deps });
  // The order or the ticket changed after the claim, so nothing was sent and
  // the row says again what it said about the earlier send.
  if (result.skipped) {
    await db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).data()?.details?.round === round) tx.update(ref, { details: { failed: 1, round, unknown } });
    });
    return 'nothing';
  }
  if (result.sent) return 'sent';
  return result.failed && !result.unknown ? 'refused' : 'unknown';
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
  findUnconfirmedOrders, noticeResend, orderEmailCheckHandler, resendOrderNotice, sendCancellationNotice, sendOrderConfirmations, sendPaymentNotice,
  get handlers() { return buildHandlers(); }, internals: { receiptAmount, addOnSummary },
};
