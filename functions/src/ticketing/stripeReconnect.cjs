'use strict';

/**
 * Connecting Stripe from the Ticketing page: the same account again (#676), or
 * a first account on a site that imports its tickets (#1804).
 * The console holds the only key that can finish a Stripe sign-in, so this
 * site asks and the console does the exchange (console/functions/src/
 * siteStripe.cjs). The browser keeps a secret verifier and the site sends
 * only its hash, so another browser cannot finish what this one started.
 *
 * Paid sales stay closed here. The console starts a run that gives every
 * function the new key, and confirmStripeConnection (stripeConnection.cjs) opens them after Stripe
 * accepts it.
 *
 * A first connection changes the site's ticket provider, which needs a deploy.
 * `ticket_catalog/start` says where it is, in the console's words
 * (siteStripe.cjs). When the deploy is there, reportStripeStart tells the
 * console and deletes the document.
 */
const { CATALOG, CONNECTION, CommerceError } = require('./stripeCommerce.cjs');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { endStripeConnection } = require('./stripeConnection.cjs');

// A test can point at another console.
const CONSOLE_ORIGIN = 'https://console.eventrunner.org';
const AUDIENCE = 'eventrunner-console-site';
const IDENTITY_URL = `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${AUDIENCE}&format=full`;
const STRIPE_ORIGIN = 'https://connect.stripe.com';
const TIMEOUT_MS = 20_000;
const START = 'start';
const UNAVAILABLE = 'We could not reach Event Runner Console. Try again in a few minutes.';

const connectionRef = (db) => db.collection(CATALOG).doc(CONNECTION);

async function requireEnded(db) {
  if ((await connectionRef(db).get()).data()?.ended !== true) {
    throw new CommerceError('not-ended', 'Stripe is already connected. Reload the page.', 409);
  }
}

const startRef = (db) => db.collection(CATALOG).doc(START);

/** The rules for what each ticket type opens name the provider, so they would close everything after the change. */
async function requireNoTicketRules(db) {
  const rules = await db.collection('ticket_access_policies').doc('current').get();
  if (!rules.exists) return;
  const { effectiveRevision, candidateRevision } = rules.data();
  if (effectiveRevision === 0 && candidateRevision === null) return;
  throw new CommerceError('ticket-rules', 'This site limits what each ticket type opens, and those limits work only with spreadsheet tickets. Ask support to remove the limits, then connect Stripe.', 409);
}

const requireReady = ({ db, provider }) => (provider.name === 'manual' ? requireNoTicketRules(db) : requireEnded(db));

// A run that died without its last step leaves its state behind. After this time the Owner can go on.
const RUN_MAX_MS = 2 * 60 * 60 * 1000;
const AFTER_LOST_RUN = { moving: 'failed', changing: 'saved' };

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

/**
 * Where a first connection is. `provider` turns to `stripe` when the site has
 * changed over. Until then only the console hears of a disconnect: `ended`,
 * with `changes` when the site still changes over with its next release.
 */
async function readStripeStart({ db, provider, now, consoleDeps }) {
  const { state, displayName, at } = (await startRef(db).get()).data() || {};
  if (!state || provider.name !== 'manual') return { provider: provider.name, start: null };
  const lost = now() - (at?.toDate?.() || at) > RUN_MAX_MS;
  // No answer changes nothing: the state here is right without it.
  const { connected } = await callConsole(consoleDeps, 'siteStripeState', {}).catch(() => ({}));
  const start = connected === false
    ? { state: 'ended', changes: ['changing', 'saved'].includes(state) }
    : { state: (lost && AFTER_LOST_RUN[state]) || state };
  return { provider: provider.name, start: { ...start, displayName: displayName || null } };
}

/** @returns {Promise<{ url: string }>} Stripe's page */
async function startReconnect({ db, provider, actor, body, allowedOrigins, consoleDeps }) {
  await requireReady({ db, provider });
  const account = provider.name === 'manual' ? { first: true } : { accountId: provider.stripeAccountId, livemode: provider.livemode };
  const { url } = await callConsole(consoleDeps, 'startSiteStripe', {
    uid: actor.uid, verifierHash: body.verifierHash, ...account,
    returnUrl: returnPage(body.returnUrl, allowedOrigins),
  });
  if (typeof url !== 'string' || new URL(url).origin !== STRIPE_ORIGIN) throw new Error('the console gave no Stripe page');
  return { url };
}

/** @returns {Promise<boolean>} false when the Owner said no at Stripe */
async function finishReconnect({ db, provider, actor, body, now, audit, consoleDeps }) {
  const { state, verifier, code } = body;
  const denied = body.denied === true;
  const first = provider.name === 'manual';
  if (first && !denied) await requireNoTicketRules(db);
  const { connected, displayName } = await callConsole(consoleDeps, 'finishSiteStripe', {
    uid: actor.uid, state, verifier, ...(denied ? { denied } : { code }),
  });
  if (connected !== true) return false;
  await db.runTransaction(async (tx) => {
    const policy = await checkDemoWrites({ db, transaction: tx });
    if (!policy.ok) return;
    if (first) {
      tx.set(startRef(db), { state: 'moving', displayName: displayName || null, at: now() });
      audit(tx);
      return;
    }
    const ref = connectionRef(db);
    if ((await tx.get(ref)).data()?.ended !== true) return;
    tx.set(ref, { reconnect: { state: 'moving', at: now() } }, { merge: true });
    audit(tx);
  });
  return true;
}

/**
 * The first run of a site that now sells with Stripe: tell the console, so
 * payment notices come here. An Owner can disconnect while the site waits for
 * its deploy. Then the stored key is dead, and the page must say so.
 * @returns {Promise<boolean>} true when the console knows it
 */
async function reportStripeStart({ db, provider, now = () => new Date(), consoleDeps = {} }) {
  if (provider?.name !== 'stripe') return false;
  const ref = startRef(db);
  if (!(await ref.get()).exists) return false;
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return false;
  const { connected, done } = await callConsole({ log: console, ...consoleDeps }, 'siteStripeStarted', {});
  // Another run still has to write its settings. The next check asks again.
  if (done !== true) return false;
  if (connected === false) await endStripeConnection(db, now);
  await ref.delete();
  return true;
}

module.exports = { startReconnect, finishReconnect, readStripeStart, reportStripeStart };
