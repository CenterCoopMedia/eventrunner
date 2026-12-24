'use strict';

/**
 * Connecting the same Stripe account again from the Ticketing page (#676).
 * The console holds the only key that can finish a Stripe sign-in, so this
 * site asks and the console does the exchange (console/functions/src/
 * siteStripe.cjs). The browser keeps a secret verifier and the site sends
 * only its hash, so another browser cannot finish what this one started.
 *
 * Paid sales stay closed here. The console starts a run that gives every
 * function the new key, and confirmStripeConnection (stripeConnection.cjs) opens them after Stripe
 * accepts it.
 */
const { CATALOG, CONNECTION, CommerceError } = require('./stripeCommerce.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');

// A test can point at another console.
const CONSOLE_ORIGIN = 'https://console.eventrunner.org';
const AUDIENCE = 'eventrunner-console-site';
const IDENTITY_URL = `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${AUDIENCE}&format=full`;
const STRIPE_ORIGIN = 'https://connect.stripe.com';
const TIMEOUT_MS = 20_000;
const UNAVAILABLE = 'We could not reach Event Runner Console. Try again in a few minutes.';

const connectionRef = (db) => db.collection(CATALOG).doc(CONNECTION);

async function requireEnded(db) {
  if ((await connectionRef(db).get()).data()?.ended !== true) {
    throw new CommerceError('not-ended', 'Stripe is already connected. Reload the page.', 409);
  }
}

/** The page to come back to: this site's own page, at the address that the Owner uses. */
function returnPage(value, allowedOrigins) {
  let url;
  try { url = new URL(typeof value === 'string' ? value : ''); } catch { url = null; }
  if (!url || !allowedOrigins.includes(url.origin) || url.username || url.password) {
    throw new CommerceError('bad-request', 'Open the Ticketing page again, then try again.', 400);
  }
  return `${url.origin}${url.pathname}`;
}

/** One call to the console as this site's runtime account. The console's own sentences are for the Owner. */
async function callConsole({ fetchImpl = globalThis.fetch, consoleOrigin = CONSOLE_ORIGIN, log }, name, body) {
  let response;
  let answer;
  try {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const identity = await fetchImpl(IDENTITY_URL, { headers: { 'Metadata-Flavor': 'Google' }, signal });
    if (!identity.ok) throw new Error(`identity HTTP ${identity.status}`);
    response = await fetchImpl(`${consoleOrigin}/api/${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${(await identity.text()).trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    answer = await response.json();
  } catch (err) {
    log.error('ticketing: the console did not answer', { name, reason: err?.name || 'Error', status: response?.status || null });
    throw new CommerceError('console-unavailable', UNAVAILABLE, 424);
  }
  if (response.ok) return answer;
  const { code, message } = answer?.error || {};
  log.error('ticketing: the console refused', { name, status: response.status, code: code || null });
  if (response.status === 401) {
    throw new CommerceError('site-unknown', 'This site cannot connect Stripe from here. Contact support.', 409);
  }
  if (response.status === 500 || !code || !message) throw new CommerceError('console-unavailable', UNAVAILABLE, 424);
  // 4xx, so the page shows the sentence.
  throw new CommerceError(code, message, response.status < 500 ? response.status : 424);
}

/** @returns {Promise<{ url: string }>} Stripe's page */
async function startReconnect({ db, provider, actor, body, allowedOrigins, consoleDeps }) {
  await requireEnded(db);
  const { url } = await callConsole(consoleDeps, 'startSiteStripe', {
    uid: actor.uid, verifierHash: body.verifierHash, accountId: provider.stripeAccountId, livemode: provider.livemode,
    returnUrl: returnPage(body.returnUrl, allowedOrigins),
  });
  if (typeof url !== 'string' || new URL(url).origin !== STRIPE_ORIGIN) throw new Error('the console gave no Stripe page');
  return { url };
}

/** @returns {Promise<boolean>} false when the Owner said no at Stripe */
async function finishReconnect({ db, actor, body, now, audit, consoleDeps }) {
  const { state, verifier, code } = body;
  const denied = body.denied === true;
  const { connected } = await callConsole(consoleDeps, 'finishSiteStripe', {
    uid: actor.uid, state, verifier, ...(denied ? { denied } : { code }),
  });
  if (connected !== true) return false;
  await db.runTransaction(async (tx) => {
    const policy = await checkDemoWrites({ db, transaction: tx });
    if (!policy.ok) return;
    const ref = connectionRef(db);
    if ((await tx.get(ref)).data()?.ended !== true) return;
    tx.set(ref, { reconnect: { state: 'moving', at: now() } }, { merge: true });
    audit(tx);
  });
  return true;
}

module.exports = { startReconnect, finishReconnect };
