'use strict';

/**
 * Connecting Stripe from a built site's own admin: again (#676), or for the
 * first time on a site that imports its tickets (#1804). The Console
 * holds the only key that can finish a Stripe sign-in, and Stripe returns
 * people only to the Console. So the site asks and the Console does the
 * exchange. The Owner never signs in to the Console.
 *
 *   1. startSiteStripe: the site's server, for an Owner it has checked, gets
 *      Stripe's page. The state works once, for one hour, and is bound to the
 *      site, that Owner's account id, the Stripe account and mode the site
 *      sells with, and the browser session: the browser keeps a random
 *      verifier and sends only its SHA-256. A first connection (`first`) has
 *      no account yet, and gets the Console's own mode.
 *   2. siteStripeReturn: the Console's return page asks where that state came
 *      from and sends the browser back there. It uses nothing up.
 *   3. finishSiteStripe: the site's server sends the code with the Owner's id
 *      and the verifier. Only the same Stripe account and mode are kept: old
 *      orders and refunds belong to that account. Then it starts the workflow
 *      that moves the key to the site (provision-client.yml).
 *   4. siteStripeStarted: a first connection needs a deploy, which can come
 *      later. The site says here that it now sells with Stripe. Until then
 *      siteStripeState tells it whether the account is still connected.
 *
 * applications/{appId}.stripeStart = { state, at } says where a first
 * connection is: `moving` (the run has the key), `changing` (the site is being
 * deployed), `saved` (the site changes over with its next release), `failed`,
 * or `done`. Members read it, so it holds nothing private.
 *
 * These rows use `siteUid`, never `uid`, so completeConnection refuses them,
 * and the site functions refuse the Console's own.
 */

const { createHash, randomBytes } = require('node:crypto');
const { ConsoleError } = require('./http.cjs');
const { toMillis } = require('./access.cjs');
const { BUILT_STATUSES, liveConnection } = require('./connectionState.cjs');
const { reviewedAnswers } = require('./reviewAccess.cjs');
const { takeSlot } = require('./rateLimit.cjs');
const { requireSite } = require('./siteIdentity.cjs');
const { STRIPE_ROUTE_COLLECTION } = require('./stripeWebhooks.cjs');
const { eventMountRef } = require('./clientHostRecords.cjs');
const {
  MISMATCH, STARTS_PER_DAY, STATE_TTL_MS, consumeState, exchange, redirectUri, requireCode, requireConnector, revokeIfUnused, stateRef, storeAnswer, validState,
} = require('./connections.cjs');

const PROVIDER = 'stripe';
// The Console's return page reads this prefix (console/web/src/App.jsx).
const STATE_PREFIX = 'site_';
const DAY_MS = 24 * 60 * 60 * 1000;
const ACCOUNT_ID = /^acct_[A-Za-z0-9]{1,100}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const VERIFIER = /^[A-Za-z0-9_-]{43,128}$/;
const URL_MAX = 500;
const ALREADY = 'This site already has a Stripe account. Reload the page.';
const DIFFERENT = 'That is a different Stripe account. Connect the account this site used before.';

const validUid = (uid) => typeof uid === 'string' && uid.length > 0 && uid.length <= 128;

/** The site's own page to come back to: https, no sign-in part, no fragment. */
function readReturnUrl(value) {
  try {
    const url = new URL(typeof value === 'string' && value.length <= URL_MAX ? value : '');
    if (url.protocol === 'https:' && !url.username && !url.password && !url.hash) return url.toString();
  } catch {
    // Refused below.
  }
  return null;
}

/**
 * The hosts that the Console knows for this site: its domain, its Hosting names
 * and its address on a client's own host. Nobody can use a site to send an
 * Owner, with a code in the address, to another place.
 */
async function siteHosts(db, appId, { domain, site } = {}) {
  const mount = (await eventMountRef(db, appId).get()).data() || {};
  const mounted = [mount.publicBase, mount.standalonePublicBase].filter(Boolean).map((base) => new URL(base).host);
  return [domain, ...(site ? [`${site}.web.app`, `${site}.firebaseapp.com`] : []), ...mounted].filter(Boolean);
}

/**
 * A first connection can start again until the site sells with Stripe. A site
 * that was built with Stripe has no first one. A connection alone does not say
 * that: an Owner can connect Stripe during setup and then choose a spreadsheet.
 */
function requireFirst(app, build) {
  const { state } = app.stripeStart || {};
  if (state === 'done' || (!state && (build.stripeRouteAccountId || reviewedAnswers(app).tickets?.choice === PROVIDER))) {
    throw new ConsoleError(409, 'already-connected', ALREADY);
  }
}

async function startSiteStripe(deps, { body, token }) {
  const { db, now = Date.now, publicUrl } = deps;
  const { appId, orgId, build, app } = await requireSite(deps, token);
  const first = body.first === true;
  const { uid, verifierHash } = body;
  const returnUrl = readReturnUrl(body.returnUrl);
  if (!validUid(uid) || !SHA256.test(verifierHash || '') || !returnUrl
      || (!first && (!ACCOUNT_ID.test(body.accountId || '') || typeof body.livemode !== 'boolean'))) {
    throw new ConsoleError(400, 'bad-request', 'The request is not valid.');
  }
  if (!(await siteHosts(db, appId, build.resources)).includes(new URL(returnUrl).host)) {
    throw new ConsoleError(400, 'wrong-address', 'Open the Ticketing page at the main address of your site, then try again.');
  }
  const connector = requireConnector(deps, PROVIDER);
  // Stripe gives a code only in the mode of the Console's own key.
  const { livemode } = connector;
  const accountId = first ? null : body.accountId;
  if (first) requireFirst(app, build);
  else {
    if (livemode !== body.livemode) throw new ConsoleError(409, 'wrong-mode', 'This site and the Console use different Stripe modes.');
    if (build.stripeRouteAccountId && build.stripeRouteAccountId !== accountId) throw new ConsoleError(409, 'different-account', DIFFERENT);
  }
  await takeSlot(db, {
    key: `site-connect-${appId}`,
    max: STARTS_PER_DAY,
    windowMs: DAY_MS,
    now,
    message: 'This site has tried to connect too many times today. Try again tomorrow.',
  });
  const state = `${STATE_PREFIX}${randomBytes(32).toString('base64url')}`;
  const at = now();
  await stateRef(db, state).create({
    siteUid: uid, orgId, appId, provider: PROVIDER, verifierHash, first, accountId, livemode, returnUrl,
    createdAt: new Date(at), expiresAt: new Date(at + STATE_TTL_MS),
  });
  return { body: { url: connector.authorizeUrl({ state, redirectUri: redirectUri(publicUrl, PROVIDER) }) } };
}

/** Public: only the browser that Stripe sent back has the state. */
async function siteStripeReturn({ db, now = Date.now }, { body }) {
  const row = validState(body.state) ? (await stateRef(db, body.state).get()).data() : null;
  if (!row?.siteUid || !(toMillis(row.expiresAt) > now())) throw new ConsoleError(400, 'state-mismatch', MISMATCH);
  return { body: { returnUrl: row.returnUrl } };
}

async function finishSiteStripe(deps, { body, token }) {
  const { db, now = Date.now, log = console } = deps;
  const { appId, orgId, build } = await requireSite(deps, token);
  const verifierHash = VERIFIER.test(body.verifier || '') ? createHash('sha256').update(body.verifier).digest('hex') : null;
  const row = await consumeState(deps, body.state, (stored) => validUid(stored.siteUid) && stored.siteUid === body.uid
    && stored.appId === appId && stored.verifierHash === verifierHash);
  if (body.denied === true) return { body: { connected: false } };
  requireCode(body.code, PROVIDER);
  const connector = requireConnector(deps, PROVIDER);
  const answer = await exchange(deps, { connector, provider: PROVIDER, code: body.code });
  if ((!row.first && answer.accountId !== row.accountId) || answer.details.livemode !== row.livemode) {
    await revokeIfUnused(deps, PROVIDER, answer.accountId, { requireSuccess: true });
    throw new ConsoleError(409, 'different-account', DIFFERENT);
  }
  const by = `site:${row.siteUid}`;
  await storeAnswer(deps, {
    orgId, appId, provider: PROVIDER, answer, by,
    requireOpen: (get, data) => {
      if (!BUILT_STATUSES.includes(data.status)) throw new ConsoleError(409, 'locked', 'This site cannot change its Stripe account now.');
      if (row.first) requireFirst(data, build);
    },
  });
  // The connection is live. A lost audit row must not tell the Owner that it failed.
  await db.collection('console_audit').doc().create({ action: 'site-stripe-connected', appId, by, at: new Date(now()) })
    .catch((err) => log.error('console could not audit a site connection', appId, err.message));
  // The site gets its key only from this run. If it does not start, the Owner must know and can connect again.
  const note = (state) => db.collection('applications').doc(appId).update({ stripeStart: { state, at: new Date(now()) } });
  try {
    if (row.first) await note('moving');
    await deps.dispatchWorkflow('connectStripe', appId);
  } catch (err) {
    log.error('console could not start the Stripe move', appId, err.message);
    if (row.first) await note('failed').catch((failed) => log.error('console could not note a failed Stripe start', appId, failed.message));
    throw new ConsoleError(502, 'not-started', 'Stripe is connected, but we could not finish. Try again.');
  }
  return { body: { connected: true, ...(row.first ? { displayName: answer.displayName || null } : {}) } };
}

/** Only the Console hears of a disconnect while the site still imports its tickets. */
async function siteStripeState(deps, { token }) {
  const { app } = await requireSite(deps, token);
  return { body: { connected: Boolean(liveConnection(app.connections, PROVIDER)) } };
}

/**
 * The site's own word that its running version sells with Stripe. Payment
 * notices go to it from now on. While a run still has to write its settings,
 * the site can sell with an account that the Owner replaced since, so the
 * first connection stays open for that run and the site asks again.
 */
async function siteStripeStarted(deps, { token }) {
  const { db, now = Date.now } = deps;
  const { appId, app: site } = await requireSite(deps, token);
  const ref = db.collection('applications').doc(appId);
  const done = await db.runTransaction(async (tx) => {
    const [app, routes] = await Promise.all([tx.get(ref), tx.get(db.collection(STRIPE_ROUTE_COLLECTION).where('appId', '==', appId))]);
    const { stripeStart } = app.data() || {};
    if (!stripeStart || stripeStart.state === 'done') return true;
    if (!['changing', 'saved'].includes(stripeStart.state)) return false;
    tx.update(ref, { stripeStart: { state: 'done', at: new Date(now()) } });
    for (const route of routes.docs) {
      const { waiting: _waiting, ...live } = route.data();
      tx.set(route.ref, live);
    }
    return true;
  });
  // Its Owner can disconnect while the site waits for its deploy. The site then has a dead key.
  return { body: { done, connected: Boolean(liveConnection(site.connections, PROVIDER)) } };
}

module.exports = { finishSiteStripe, siteStripeReturn, siteStripeStarted, siteStripeState, startSiteStripe };
