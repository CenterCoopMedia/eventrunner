'use strict';

/**
 * The Stripe connection's ended state (ticket_catalog/connection). Stripe
 * refusing the stored key and Stripe's deauthorization notice both end it.
 * After an Owner connected again (stripeReconnect.cjs), `reconnect` is on it:
 * `moving` while the new key is on its way, `ready` when every function has it
 * or `failed` when that run stopped (scripts/provision-client.cjs), and
 * `waiting` when Stripe accepts the key but not payments yet, with what is
 * `missing`. A site that connected its first account begins with it too
 * (reportStripeStart), so it sells nothing before Stripe allows payments.
 * Only confirmStripeConnection takes the state away.
 */
const { isDeepStrictEqual } = require('node:util');
const { validateTicketCatalog, hasOpenPaidSales } = require('shared/ticketCommerce');
const { registrationClosed } = require('shared/config/lifecycle');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { CATALOG, CONNECTION, CURRENT } = require('./stripeCommerce.cjs');

/** Mark the connection ended once, with where a new connection is. A later refusal keeps the first record. */
async function endStripeConnection(db, now, reconnect = null) {
  return db.runTransaction(async (tx) => {
    const policy = await checkDemoWrites({ db, transaction: tx });
    throwIfDemoPolicyUnavailable(policy);
    if (!policy.ok) return false;
    const ref = db.collection(CATALOG).doc(CONNECTION);
    if ((await tx.get(ref)).data()?.ended === true) return false;
    tx.set(ref, { ended: true, at: now(), ...(reconnect ? { reconnect: { state: reconnect, at: now() } } : {}) });
    return true;
  });
}

/**
 * After Stripe refused a payment page: close paid sales when Stripe says that
 * the account takes no payments. confirmStripeConnection then tells the Owners
 * and opens paid sales again when Stripe allows payments.
 */
async function closeWithoutPayments({ db, provider, now }) {
  const account = await provider.checkAccount();
  if (account?.chargesEnabled === false) await endStripeConnection(db, now, 'ready');
}

/**
 * Alert the operator once per ended state while paid sales are open or
 * scheduled. The claim is written before the send, so an alert that fails is
 * not repeated; the Ticketing page still shows "Paid sales closed".
 */
async function alertEndedStripeConnection({ db, provider, notifyOperator, now = () => new Date(), log = console }) {
  if (provider?.name !== 'stripe' || typeof notifyOperator !== 'function') return false;
  const connectionRef = db.collection(CATALOG).doc(CONNECTION);
  const claimed = await db.runTransaction(async (tx) => {
    const policy = await checkDemoWrites({ db, transaction: tx });
    throwIfDemoPolicyUnavailable(policy);
    if (!policy.ok) return null;
    const [connectionSnap, catalogSnap] = await tx.getAll(connectionRef, db.collection(CATALOG).doc(CURRENT));
    const connection = connectionSnap.data();
    // While a new key is on its way or checked, Stripe has not refused it.
    if (connection?.ended !== true || connection.alertedAt || ['moving', 'ready', 'waiting'].includes(connection.reconnect?.state)) return null;
    const catalog = validateTicketCatalog(catalogSnap.exists ? catalogSnap.data() : null);
    if (!catalog.ok || !hasOpenPaidSales(catalog.value, now())
        || registrationClosed((await tx.get(db.collection('config').doc('event'))).data(), now())) return null;
    tx.set(connectionRef, { alertedAt: now() }, { merge: true });
    return connection;
  });
  if (!claimed) return false;
  const endedAt = claimed.at?.toDate?.() || claimed.at;
  const result = await notifyOperator({
    kind: 'stripe-connection-ended',
    title: 'Stripe refused the site\'s key while paid sales are open',
    summary: 'Paid ticket sales are closed. Free tickets still work. An Owner can connect Stripe again on the Ticketing page (docs/DEPLOY_RUNBOOK.md §12.5.1).',
    fields: { endedAt: endedAt instanceof Date ? endedAt.toISOString() : null },
    dedupeKey: 'stripe-connection-ended',
  });
  if (!result?.delivered) log.warn('ticketing: Stripe connection alert was not delivered', { sink: result?.sink || 'unknown' });
  return true;
}

const OPEN = {
  kind: 'stripe-connection-open',
  title: 'Stripe is ready for paid tickets',
  summary: 'Stripe is connected and allows payments. The site sells paid tickets when Publish tickets and Ticket sales are on. You can check both on the Ticketing page.',
  owner: {
    title: 'Your site can now take payments',
    paragraphs: [
      'Stripe is connected to your event site and allows payments.',
      'Attendees can buy paid tickets when Publish tickets and Ticket sales are both on.',
      'Open Ticketing and make sure that both are on.',
    ],
    path: '/admin/ticketing',
    linkText: 'Open Ticketing',
  },
};
const WAITING = {
  kind: 'stripe-connection-waiting',
  title: 'Stripe does not allow payments yet',
  summary: 'Stripe is connected, but this Stripe account cannot take payments yet. Visitors cannot buy paid tickets until it can. The Ticketing page says what is missing. Finish it in the Stripe Dashboard. The site then sells paid tickets when Publish tickets and Ticket sales are on.',
  owner: {
    title: 'Stripe needs more details from you',
    paragraphs: [
      'Your event site is connected to Stripe, but Stripe does not allow payments on your account yet.',
      'Attendees cannot buy paid tickets until it does. Free tickets still work.',
      'Open Ticketing to see what is missing, then finish those items in the Stripe Dashboard. The site sends you an email when Stripe allows payments.',
    ],
    path: '/admin/ticketing',
    linkText: 'Open Ticketing',
  },
};

/**
 * After an Owner connected Stripe and every function has the new key: ask
 * Stripe with it. This scheduled job can have the key before checkout, so an
 * earlier yes would open sales that checkout then closes again. When Stripe
 * accepts the key and allows payments, take the ended state away, which opens
 * paid sales with the same catalog. When it refuses the key, an Owner must
 * connect again. The Owners hear a yes and a first no to payments once.
 * @returns {Promise<boolean>} true when this call opened paid sales
 */
async function confirmStripeConnection({ db, provider, notifyOperator, now = () => new Date(), log = console }) {
  if (provider?.name !== 'stripe') return false;
  const ref = db.collection(CATALOG).doc(CONNECTION);
  const reconnecting = (snap) => snap.data()?.ended === true && ['ready', 'waiting'].includes(snap.data().reconnect?.state);
  if (!reconnecting(await ref.get())) return false;
  const account = await provider.checkAccount();
  if (!account) return false;
  const news = await db.runTransaction(async (tx) => {
    const policy = await checkDemoWrites({ db, transaction: tx });
    throwIfDemoPolicyUnavailable(policy);
    const snap = await tx.get(ref);
    if (!policy.ok || !reconnecting(snap)) return null;
    if (account.chargesEnabled) {
      tx.delete(ref);
      return OPEN;
    }
    const { reconnect, ...ended } = snap.data();
    if (account.keyRefused) {
      tx.set(ref, ended);
      return null;
    }
    if (reconnect.state === 'waiting' && isDeepStrictEqual(reconnect.missing, account.missing)) return null;
    tx.set(ref, { ...ended, reconnect: { state: 'waiting', at: now(), missing: account.missing } });
    return reconnect.state === 'waiting' ? null : WAITING;
  });
  if (!news) return false;
  const result = await notifyOperator({ ...news, dedupeKey: news.kind });
  if (!result?.delivered) log.warn('ticketing: the Owners did not get the Stripe email', { sink: result?.sink || 'unknown' });
  return news === OPEN;
}

/**
 * The scheduled checks of an ended connection. One read says that a connection
 * is not ended, and then there is nothing to check. A failure of the first
 * check does not skip the alert.
 */
async function checkStripeConnection(deps) {
  const { db, provider, log = console } = deps;
  if (provider?.name !== 'stripe') return;
  if ((await db.collection(CATALOG).doc(CONNECTION).get()).data()?.ended !== true) return;
  await confirmStripeConnection(deps)
    .catch((err) => log.error('ticketing: the new Stripe key could not be checked', { code: err?.code || 'internal' }));
  await alertEndedStripeConnection(deps);
}

module.exports = { endStripeConnection, closeWithoutPayments, alertEndedStripeConnection, checkStripeConnection, confirmStripeConnection };
