// A first Stripe account on a site that began with a spreadsheet, against the Firestore emulator (#1804).
// The site's and the Console's own handlers run, each with its own database. Stripe, Google and the
// deploy are stand-ins; synthetic data only.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const require = createRequire(import.meta.url);
const { createTicketingCommerceAdminHandler } = require('../functions/src/ticketing/commerceAdmin.cjs');
const { createTicketingImportCsvHandler } = require('../functions/src/ticketing/csvImport.cjs');
const { reportStripeStart } = require('../functions/src/ticketing/stripeReconnect.cjs');
const { alertEndedStripeConnection, confirmStripeConnection } = require('../functions/src/ticketing/stripeConnection.cjs');
const { reconcileStripeOrder } = require('../functions/src/ticketing/stripeReconcile.cjs');
const { catalog, checkout, makeSession, request, response } = require('../functions/src/ticketing/commerceTestKit.cjs');
const siteStripe = require('../console/functions/src/siteStripe.cjs');
const { connectionSecretId } = require('../console/functions/src/connections.cjs');
const { makeFakeConnector, makeFakeSecrets } = require('../console/functions/src/fakes.cjs');
const { applicationDoc } = require('../console/functions/src/testData.cjs');

const PROJECTS = { site: 'demo-first-stripe-site', desk: 'demo-first-stripe-console' };
const SITE = 'https://summit.example';
const CONSOLE = 'https://console.example';
const VERIFIER = 'v'.repeat(43);
const ACCOUNTS = { ana: 'acct_ana', ben: 'acct_ben' };
const quiet = { error() {}, warn() {}, info() {} };
const now = () => new Date('2026-11-04T15:00:00Z');
const environments = [];
const apps = [];
let site;
let desk;
let secrets;
let connector;
let runs;
let consoleDown;
let mails;

const people = { ana: 'ana@example.test', ben: 'ben@example.test', holder: 'holder@example.test' };
const auth = { verifyIdToken: async (uid) => ({ uid, email: people[uid], email_verified: true }) };
const read = async (db, path) => (await db.doc(path).get()).data();

/** The Console, as the site reaches it. */
async function fetchImpl(url, init) {
  if (url.startsWith('http://metadata.google.internal/')) return new Response('site-identity');
  if (consoleDown) throw new Error('the console is down');
  const token = init.headers.Authorization.replace('Bearer ', '');
  try {
    const { body } = await siteStripe[url.split('/api/')[1]]({
      db: desk, secrets, log: quiet, publicUrl: CONSOLE, now: () => now().getTime(), connectors: { stripe: connector },
      verifySiteToken: async () => ({ email: '1001-compute@developer.gserviceaccount.com', email_verified: true }),
      dispatchWorkflow: async (name) => { runs.push(name); },
    }, { body: JSON.parse(init.body), token });
    return Response.json(body);
  } catch (err) {
    return Response.json({ error: { code: err.code, message: err.message } }, { status: err.status || 500 });
  }
}

const manual = { name: 'manual' };
/** The site after its deploy. `account` is what Stripe says about the connected account. */
const sells = (account, patch = {}) => ({
  name: 'stripe', externalEventId: 'summit', stripeAccountId: ACCOUNTS.ana, livemode: false, hasPaymentCredentials: true,
  checkAccount: async () => account, createCheckoutSession: async (params) => makeSession(params), ...patch,
});

async function admin(body, { user = 'ana', provider = manual } = {}) {
  const res = response();
  await createTicketingCommerceAdminHandler({
    db: site, provider, auth, getConfig: async () => ({}), now, log: quiet, fetchImpl, consoleOrigin: CONSOLE, env: { EVENT_ALLOWED_ORIGINS: SITE },
  })({ method: 'POST', body, headers: { authorization: `Bearer ${user}` } }, res);
  return res;
}

/** @returns {Promise<string>} the state in the address of Stripe's page */
async function atStripe(user) {
  const { statusCode, body } = await admin({ action: 'startStripe', verifierHash: createHash('sha256').update(VERIFIER).digest('hex'), returnUrl: `${SITE}/admin/ticketing` }, { user });
  expect(statusCode).toBe(200);
  return new URL(body.url).searchParams.get('state');
}
const back = (user, state, answer = { code: user }) => admin({ action: 'finishStripe', state, verifier: VERIFIER, ...answer }, { user });

/** The site's two-minute job. */
async function job(provider) {
  const consoleDeps = { fetchImpl, consoleOrigin: CONSOLE, log: quiet };
  const notifyOperator = async ({ kind }) => { mails.push(kind); return { delivered: true }; };
  await reportStripeStart({ db: site, provider, now, consoleDeps }).catch(() => {});
  await confirmStripeConnection({ db: site, provider, now, notifyOperator, log: quiet });
  await alertEndedStripeConnection({ db: site, provider, now, notifyOperator, log: quiet });
}

const buy = (provider, requestId) => checkout({
  db: site, provider, auth, log: quiet, now, env: { EVENT_PUBLIC_URL: SITE },
  getConfig: async () => ({ event: { name: 'Example event' }, features: { autoApproveTicketHolders: true } }),
}, request({ requestId, lines: [{ ticketTypeId: 'general', quantity: 1, attendees: [{ firstName: 'Kim', lastName: 'Holder', email: people.holder }] }] }), 'holder');

async function importList({ eventId = null, columns = { name: 'Name' } } = {}) {
  const run = async (extra) => {
    const res = response();
    await createTicketingImportCsvHandler({
      db: site, auth, getConfig: async () => ({}), eventId, now: () => now().getTime(), log: quiet,
    })({ method: 'POST', headers: { authorization: 'Bearer ana' }, body: {
      mapping: { email: 'Email', id: 'Order ID', ...columns },
      rows: [{ Email: people.holder, 'Order ID': 'SHEET-1', Name: 'Kim Holder' }, { Email: 'other@example.test', 'Order ID': 'SHEET-2', Name: 'Lee Other' }],
      ...extra,
    } }, res);
    expect(res.statusCode).toBe(200);
    return res.body;
  };
  const { confirmationVersion } = await run({ dryRun: true });
  await run({ dryRun: false, expectedVersion: confirmationVersion });
}

beforeAll(async () => {
  for (const projectId of Object.values(PROJECTS)) {
    environments.push(await initializeTestEnvironment({ projectId, firestore: { rules: readFileSync('firestore.rules', 'utf8') } }));
    apps.push(initializeApp({ projectId }, `${projectId}-${process.pid}`));
  }
  [site, desk] = apps.map((app) => getFirestore(app));
});
beforeEach(async () => {
  await Promise.all(environments.map((environment) => environment.clearFirestore()));
  secrets = makeFakeSecrets();
  connector = {
    ...makeFakeConnector(), livemode: false,
    authorizeUrl: ({ state }) => `https://connect.stripe.com/oauth/authorize?state=${state}`,
    exchangeCode: async ({ code }) => ({ token: `key-of-${code}`, accountId: ACCOUNTS[code], displayName: `Newsroom of ${code}`, details: { livemode: false } }),
  };
  runs = [];
  mails = [];
  consoleDown = false;
  const { answers } = applicationDoc();
  await Promise.all([
    site.doc('config/bootstrap').set({ adminEmails: [people.ana, people.ben] }),
    site.doc('config/event').set({ name: 'Example event', historicalDemo: false }),
    site.doc('config/features').set({ autoApproveTicketHolders: true }),
    site.doc('users/holder').set({ registrationStatus: 'pending', approvalSource: null }),
    desk.doc('applications/a1').set(applicationDoc({ status: 'launched', answers: { ...answers, tickets: { choice: 'spreadsheet' } }, connections: {} })),
    desk.doc('console_builds/a1').set({ state: 'done', resources: { projectId: 'er-one', webAppId: '1:1001:web:abc', domain: 'summit.example', site: 'er-one' }, stripeRouteAccountId: null }),
  ]);
});
afterAll(async () => {
  await Promise.all(environments.map((environment) => environment.cleanup()));
  await Promise.all(apps.map(deleteApp));
});

it('two Owners who come back from Stripe at the same moment leave one account, with its own key', async () => {
  const states = { ana: await atStripe('ana'), ben: await atStripe('ben') };
  const answers = await Promise.all(Object.entries(states).map(async ([user, state]) => ({ user, ...await back(user, state) })));
  const [winner, loser] = answers.sort((a, b) => a.statusCode - b.statusCode);
  expect([winner.statusCode, loser.statusCode]).toEqual([200, 409]);
  expect(['another-account', 'connection-busy']).toContain(loser.body.error.code);
  expect((await read(desk, 'console_connections/a1')).stripe.accountId).toBe(ACCOUNTS[winner.user]);
  expect(secrets.store.get(connectionSecretId('a1', 'stripe'))).toBe(`key-of-${winner.user}`);
  expect(connector.revoked).toEqual([ACCOUNTS[loser.user]]);
  expect(runs).toEqual(['connectStripe']);
  // Both see the same account on its way, and neither can begin again.
  for (const user of Object.keys(states)) {
    expect((await admin({ action: 'stripeStart' }, { user })).body.start).toEqual({ state: 'moving', displayName: `Newsroom of ${winner.user}` });
  }
  expect((await admin({ action: 'startStripe', verifierHash: 'a'.repeat(64), returnUrl: `${SITE}/admin/ticketing` }, { user: loser.user })).body.error.code).toBe('already-connected');
// The emulator makes one transaction wait for the other.
}, 30_000);

it('a no at Stripe changes nothing, and a second click finishes one time', async () => {
  const denied = await back('ana', await atStripe('ana'), { denied: true });
  expect(denied.body).toMatchObject({ connected: false, start: null, provider: 'manual' });
  expect((await read(desk, 'applications/a1')).connections).toEqual({});
  expect((await site.collection('ticket_catalog').get()).size).toBe(0);

  const state = await atStripe('ana');
  const twice = await Promise.all([back('ana', state), back('ana', state)]);
  expect(twice.map(({ statusCode }) => statusCode).sort()).toEqual([200, 400]);
  expect(runs).toEqual(['connectStripe']);
  expect((await read(desk, 'console_connections/a1')).stripe.accountId).toBe(ACCOUNTS.ana);
}, 30_000);

it('the site changes over with its list, sells nothing before Stripe allows payments, then sells a second ticket to a person on the list', async () => {
  await importList();
  const list = async () => (await site.collection('tickets').where('provider', '==', 'manual').get()).docs.map((doc) => doc.data());
  const before = await list();
  expect(before).toHaveLength(2);
  await back('ana', await atStripe('ana'));
  // The run moved the key and the deploy began.
  await desk.doc('applications/a1').update({ stripeStart: { state: 'changing', at: now() } });
  await desk.doc(`console_stripe_routes/${ACCOUNTS.ana}`).set({ appId: 'a1', waiting: true });
  await site.doc('ticket_catalog/current').set(catalog());

  // The first check of the new version closes paid sales, also when the Console does not answer.
  consoleDown = true;
  const notReady = sells({ chargesEnabled: false, missing: ['bank'] });
  await job(notReady);
  expect((await buy(notReady, 'checkout-request-0001')).body.error.code).toBe('ticketing-unavailable');
  consoleDown = false;
  await job(notReady);
  await job(notReady);
  expect(mails).toEqual(['stripe-connection-waiting']);
  expect((await read(desk, 'applications/a1')).stripeStart.state).toBe('done');
  expect(await read(desk, `console_stripe_routes/${ACCOUNTS.ana}`)).toEqual({ appId: 'a1' });
  expect((await admin({ action: 'catalog' }, { provider: notReady })).body).toMatchObject({ connectionEnded: true, reconnect: 'waiting', missing: ['bank'], importedTickets: 2 });
  expect((await buy(notReady, 'checkout-request-0002')).body.error.code).toBe('ticketing-unavailable');

  const ready = sells({ chargesEnabled: true, missing: [] });
  await job(ready);
  expect(mails).toEqual(['stripe-connection-waiting', 'stripe-connection-open']);
  expect((await admin({ action: 'catalog' }, { provider: ready })).body).toMatchObject({ connectionEnded: false, reconnect: null, importedTickets: 2 });

  // Stripe refuses one payment page: the seat is free again, and the next order works.
  const refuses = { ...ready, createCheckoutSession: async () => { throw Object.assign(new Error('refused'), { type: 'StripeInvalidRequestError', statusCode: 400 }); } };
  expect((await buy(refuses, 'checkout-request-0003')).body.error.code).toBe('checkout-refused');
  expect(await read(site, 'ticket_inventory/current')).toMatchObject({ held: 0, sold: 0 });
  const bought = await buy(ready, 'checkout-request-0004');
  expect(bought.statusCode).toBe(200);
  const [order] = (await site.collection('ticket_orders').where('status', '==', 'pending').get()).docs.map((doc) => doc.data());
  const metadata = { eventRunnerOrderId: order.id, eventRunnerEventId: order.eventId, eventRunnerAttemptId: order.attemptId };
  const paid = { ...ready, readFinancialState: async () => ({
    session: { id: order.stripeSessionId, metadata, livemode: false, mode: 'payment', ui_mode: 'hosted_page', payment_method_types: ['card'], payment_intent: 'pi_1',
      currency: 'usd', amount_total: 2500, amount_subtotal: 2500, total_details: { amount_discount: 0, amount_tax: 0, amount_shipping: 0 }, status: 'complete', payment_status: 'paid' },
    lineItems: [{ id: 'li_1', quantity: 1, amount_subtotal: 2500, amount_total: 2500, amount_tax: 0, amount_discount: 0, currency: 'usd',
      price: { unit_amount: 2500, currency: 'usd', recurring: null, product: { id: 'prod_1', metadata: { eventRunnerTicketTypeId: 'general' } } } }],
    paymentIntent: { id: 'pi_1', metadata, livemode: false, currency: 'usd', amount: 2500, status: 'succeeded', amount_received: 2500, latest_charge: 'ch_1' },
    refunds: [], disputes: [],
  }) };
  expect(await reconcileStripeOrder({ db: site, provider: paid, orderId: order.id, now })).toMatchObject({ complete: true });

  expect(await read(site, 'ticket_inventory/current')).toMatchObject({ held: 0, sold: 1 });
  const held = (await site.collection('tickets').where('email', '==', people.holder).get()).docs.map((doc) => doc.data().provider).sort();
  expect(held).toEqual(['manual', 'stripe']);
  expect(await list()).toEqual(before);

  // The list comes again without its names. The site has an event ID now, and the names stay.
  await importList({ eventId: ready.externalEventId, columns: {} });
  const names = (tickets) => tickets.map(({ firstName, lastName }) => [firstName, lastName]);
  expect(names(await list())).toEqual(names(before));
});
