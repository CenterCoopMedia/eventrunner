'use strict';

/**
 * The Stripe connection's ended state (ticket_catalog/connection). Stripe
 * refusing the stored key and Stripe's deauthorization notice both end it.
 * docs/DEPLOY_RUNBOOK.md §12.5.1 reopens paid sales.
 */
const { validateTicketCatalog, hasOpenPaidSales } = require('shared/ticketCommerce');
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
    if (!catalog.ok || !hasOpenPaidSales(catalog.value, now())) return null;
    tx.set(connectionRef, { alertedAt: now() }, { merge: true });
    return connection;
  });
  if (!claimed) return false;
  const endedAt = claimed.at?.toDate?.() || claimed.at;
  const result = await notifyOperator({
    kind: 'stripe-connection-ended',
    title: 'Stripe refused the site\'s key while paid sales are open',
    summary: 'Paid ticket sales are closed. Free tickets still work. Follow docs/DEPLOY_RUNBOOK.md §12.5.1 to reopen paid sales.',
    fields: { endedAt: endedAt instanceof Date ? endedAt.toISOString() : null },
    dedupeKey: 'stripe-connection-ended',
  });
  if (!result?.delivered) log.warn('ticketing: Stripe connection alert was not delivered', { sink: result?.sink || 'unknown' });
  return true;
}

module.exports = { endStripeConnection, alertEndedStripeConnection };
