'use strict';

/**
 * The Stripe connection's ended state (ticket_catalog/connection). Stripe
 * refusing the stored key and Stripe's deauthorization notice both end it.
 * After an Owner connected again (stripeReconnect.cjs), `reconnect` is on it:
 * `moving` while the new key is on its way, `ready` when every function has it
 * or `failed` when that run stopped (scripts/provision-client.cjs), and
 * `waiting` when Stripe accepts the key but not payments yet. Only
 * confirmStripeConnection takes the state away.
 */
const { validateTicketCatalog, hasOpenPaidSales } = require('shared/ticketCommerce');
const { registrationClosed } = require('shared/config/lifecycle');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { CATALOG, CONNECTION, CURRENT } = require('./stripeCommerce.cjs');

/** Mark the connection ended once. A later refusal keeps the first record. */
async function endStripeConnection(db, now) {
  return db.runTransaction(async (tx) => {
    const policy = await checkDemoWrites({ db, transaction: tx });
    throwIfDemoPolicyUnavailable(policy);
    if (!policy.ok) return false;
    const ref = db.collection(CATALOG).doc(CONNECTION);
    if ((await tx.get(ref)).data()?.ended === true) return false;
    tx.set(ref, { ended: true, at: now() });
    return true;
  });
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
    if (connection?.ended !== true || connection.alertedAt) return null;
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

/**
 * After an Owner connected Stripe again and every function has the new key: ask
 * Stripe with it. This scheduled job can have the key before checkout, so an
 * earlier yes would open sales that checkout then closes again. When Stripe
 * accepts the key and allows payments, take the ended state away, which opens
 * paid sales with the same catalog, and tell the Owners once.
 * @returns {Promise<boolean>} true when this call opened paid sales
 */
async function confirmStripeConnection({ db, provider, notifyOperator, now = () => new Date(), log = console }) {
  if (provider?.name !== 'stripe') return false;
  const ref = db.collection(CATALOG).doc(CONNECTION);
  const reconnecting = (snap) => snap.data()?.ended === true && ['ready', 'waiting'].includes(snap.data().reconnect?.state);
  if (!reconnecting(await ref.get())) return false;
  const chargesEnabled = await provider.checkChargesEnabled();
  if (chargesEnabled === null) return false;
  const opened = await db.runTransaction(async (tx) => {
    const policy = await checkDemoWrites({ db, transaction: tx });
    throwIfDemoPolicyUnavailable(policy);
    const snap = await tx.get(ref);
    if (!policy.ok || !reconnecting(snap)) return false;
    if (chargesEnabled) tx.delete(ref);
    else if (snap.data().reconnect.state !== 'waiting') tx.set(ref, { reconnect: { state: 'waiting', at: now() } }, { merge: true });
    return chargesEnabled;
  });
  if (!opened) return false;
  const result = await notifyOperator({
    kind: 'stripe-connection-open',
    title: 'Stripe is connected again',
    summary: 'Paid ticket sales are open again with the same tickets and dates. Sales that an organizer paused stay paused.',
    dedupeKey: 'stripe-connection-open',
  });
  if (!result?.delivered) log.warn('ticketing: the Owners did not get the Stripe email', { sink: result?.sink || 'unknown' });
  return true;
}

module.exports = { endStripeConnection, alertEndedStripeConnection, confirmStripeConnection };
