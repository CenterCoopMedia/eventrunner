'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { createTicketingCommerceAdminHandler } = require('./commerceAdmin.cjs');
const { confirmStripeConnection } = require('./stripeConnection.cjs');
const { reportStripeStart } = require('./stripeReconnect.cjs');

const NOW = new Date('2026-10-13T12:00:00Z');
const PAGE = 'https://summit.example/admin/ticketing';
const STRIPE_PAGE = 'https://connect.stripe.com/oauth/authorize?state=site_x';
const provider = { name: 'stripe', externalEventId: 'e1', stripeAccountId: 'acct_same', livemode: true };
const auth = { verifyIdToken: async (uid) => ({ uid, email: `${uid}@example.org`, email_verified: true }) };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

function setup({ connection = { ended: true, at: NOW }, answer = () => json({ connected: true }), event = {}, sells = provider, docs = {} } = {}) {
  const db = makeFakeDb({
    'config/bootstrap': { adminEmails: ['owner@example.org'], staffEmails: ['editor@example.org'] },
    'config/event': { historicalDemo: false, ...event },
    ...(connection ? { 'ticket_catalog/connection': connection } : {}),
    ...docs,
  });
  const calls = [];
  const errors = [];
  const fetchImpl = async (url, init) => {
    if (url.startsWith('http://metadata.google.internal/')) {
      assert.match(url, /audience=eventrunner-console-site&format=full$/);
      assert.equal(init.headers['Metadata-Flavor'], 'Google');
      return new Response('site-identity');
    }
    calls.push({ url, body: JSON.parse(init.body), authorization: init.headers.Authorization });
    return answer();
  };
  const handler = createTicketingCommerceAdminHandler({
    db, provider: sells, auth, getConfig: async () => ({}), now: () => NOW, log: { error: (...args) => errors.push(args) },
    env: { EVENT_ALLOWED_ORIGINS: 'https://summit.example' }, consoleOrigin: 'https://console.example',
    fetchImpl,
  });
  const call = async (body, user = 'owner') => {
    const res = { set() { return this; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await handler({ method: 'POST', body, headers: { authorization: `Bearer ${user}` } }, res);
    return res;
  };
  return {
    call, calls, db, errors, mark: () => db.read('ticket_catalog', 'connection'), begun: () => db.read('ticket_catalog', 'start'),
    consoleDeps: { fetchImpl, consoleOrigin: 'https://console.example', log: { error: (...args) => errors.push(args) } },
  };
}
const START = { action: 'startStripe', verifierHash: 'a'.repeat(64), returnUrl: `${PAGE}?tab=1#old` };
const FINISH = { action: 'finishStripe', state: 'site_x', verifier: 'v'.repeat(43), code: 'ac_code' };

test('an Owner gets Stripe\'s page for the account that this site uses', async () => {
  const { call, calls } = setup({ answer: () => json({ url: STRIPE_PAGE }) });
  const response = await call({ ...START, accountId: 'acct_other', uid: 'someone' });
  assert.deepEqual([response.statusCode, response.body], [200, { url: STRIPE_PAGE }]);
  assert.deepEqual(calls, [{
    url: 'https://console.example/api/startSiteStripe', authorization: 'Bearer site-identity',
    body: { uid: 'owner', verifierHash: START.verifierHash, accountId: 'acct_same', livemode: true, returnUrl: PAGE },
  }]);
});

test('nobody else, no other page and no open connection starts one', async () => {
  const context = setup({ answer: () => json({ url: STRIPE_PAGE }) });
  for (const body of [START, FINISH]) assert.equal((await context.call(body, 'editor')).statusCode, 403);
  for (const returnUrl of [undefined, 'nonsense', 'https://evil.example/admin/ticketing', 'https://summit.example.evil.example/']) {
    assert.equal((await context.call({ ...START, returnUrl })).statusCode, 400, String(returnUrl));
  }
  const open = setup({ connection: null });
  assert.equal((await open.call(START)).body.error.code, 'not-ended');
  const demo = setup({ event: { historicalDemo: true } });
  assert.equal((await demo.call(START)).statusCode, 403);
  assert.deepEqual([...context.calls, ...open.calls, ...demo.calls], []);
  const elsewhere = setup({ answer: () => json({ url: 'https://evil.example/' }) });
  assert.equal((await elsewhere.call(START)).statusCode, 503);
});

test('a finished connection keeps paid sales closed and records who did it', async () => {
  const { call, calls, db, mark } = setup();
  const { statusCode, body } = await call(FINISH);
  assert.deepEqual([statusCode, body.connected, body.connectionEnded, body.reconnect], [200, true, true, 'moving']);
  assert.deepEqual(calls[0].body, { uid: 'owner', state: 'site_x', verifier: FINISH.verifier, code: 'ac_code' });
  assert.deepEqual(mark(), { ended: true, at: NOW, reconnect: { state: 'moving', at: NOW } });
  const [log] = (await db.collection('admin_logs').get()).docs.map((doc) => doc.data());
  assert.deepEqual([log.action, log.actorUid], ['ticketing.stripe-connected-again', 'owner']);
  assert.doesNotMatch(JSON.stringify([body, log]), /ac_code|vvvv|site_x/);
});

test('an Owner who says no at Stripe changes nothing', async () => {
  const { call, calls, mark } = setup({ answer: () => json({ connected: false }) });
  const { body } = await call({ ...FINISH, denied: true });
  assert.deepEqual([body.connected, body.reconnect], [false, null]);
  assert.equal(calls[0].body.denied, true);
  assert.equal('code' in calls[0].body, false);
  assert.deepEqual(mark(), { ended: true, at: NOW });
});

test('the page gets the console\'s own sentence, and a failure keeps paid sales closed', async () => {
  const refusal = (status, code, message) => () => json({ error: { code, message } }, status);
  const cases = [
    [refusal(409, 'different-account', 'That is a different Stripe account.'), 409, 'different-account', /different Stripe account/],
    [refusal(502, 'not-started', 'Stripe is connected, but we could not finish. Try again.'), 424, 'not-started', /could not finish/],
    [refusal(401, 'unauthorized', 'Unknown site.'), 409, 'site-unknown', /Contact support/],
    [refusal(500, 'internal', 'Something went wrong.'), 424, 'console-unavailable', /few minutes/],
    [() => new Response('<html>'), 424, 'console-unavailable', /few minutes/],
    [() => { throw new Error('ac_code'); }, 424, 'console-unavailable', /few minutes/],
  ];
  for (const [answer, status, code, message] of cases) {
    const { call, errors, mark } = setup({ answer });
    const response = await call(FINISH);
    assert.deepEqual([response.statusCode, response.body.error.code], [status, code]);
    assert.match(response.body.error.message, message);
    assert.deepEqual(mark(), { ended: true, at: NOW });
    assert.doesNotMatch(JSON.stringify(errors), /ac_code|vvvv|site-identity|acct_/);
  }
});

test('only Stripe\'s yes to payments opens paid sales, and the Owners hear each answer once', async () => {
  const connection = { ended: true, at: NOW, alertedAt: NOW, reconnect: { state: 'ready', at: NOW } };
  const { call, db, mark } = setup({ connection });
  assert.equal((await call({ action: 'catalog' }, 'editor')).body.reconnect, 'moving');
  const sent = [];
  let account = null;
  const confirm = (over = {}) => confirmStripeConnection({
    db, now: () => NOW, log: { warn() {} }, provider: { ...provider, checkAccount: async () => account },
    notifyOperator: async (event) => { sent.push(event.kind); return { delivered: true }; }, ...over,
  });
  assert.equal(await confirm(), false);
  assert.deepEqual(mark(), connection, 'no yes from Stripe: nothing changes');
  // Each check keeps what Stripe wants now, and the page reads it with the catalog.
  for (const missing of [['identity', 'bank'], ['bank'], ['bank']]) {
    account = { chargesEnabled: false, name: 'Riverside Press', missing };
    assert.equal(await confirm(), false);
    assert.deepEqual(mark().reconnect, { state: 'waiting', at: NOW, missing });
    const { body } = await call({ action: 'catalog' }, 'editor');
    assert.deepEqual([body.connectionEnded, body.reconnect, body.missing], [true, 'waiting', missing]);
  }
  assert.deepEqual(sent, ['stripe-connection-waiting']);
  account = { chargesEnabled: true, name: 'Riverside Press', missing: [] };
  assert.equal(await confirm(), true);
  assert.equal(await confirm(), false);
  assert.deepEqual(sent, ['stripe-connection-waiting', 'stripe-connection-open']);
  assert.equal(mark(), undefined);
});

test('a key that Stripe refuses during the check ends the wait, so an Owner can connect again', async () => {
  for (const reconnect of [{ state: 'ready', at: NOW }, { state: 'waiting', at: NOW, missing: ['bank'] }]) {
    const { call, db, mark } = setup({ connection: { ended: true, at: NOW, reconnect } });
    assert.equal(await confirmStripeConnection({ db, provider: { ...provider, checkAccount: async () => ({ keyRefused: true }) }, notifyOperator: async () => assert.fail('no email') }), false);
    assert.deepEqual(mark(), { ended: true, at: NOW });
    const { body } = await call({ action: 'catalog' });
    assert.deepEqual([body.connectionEnded, body.reconnect, body.missing], [true, null, []]);
  }
});

test('a key check waits until every function has the new key', async () => {
  // `moving` too: this job can have the key before checkout has it.
  for (const connection of [null, { ended: true, at: NOW }, { ended: true, reconnect: { state: 'moving' } }, { ended: true, reconnect: { state: 'failed' } }]) {
    const { db } = setup({ connection });
    const checked = [];
    const provides = { ...provider, checkAccount: async () => { checked.push(1); return { chargesEnabled: true }; } };
    assert.equal(await confirmStripeConnection({ db, provider: provides, notifyOperator: async () => assert.fail('no email') }), false);
    assert.equal(checked.length, 0, 'Stripe is not asked');
  }
  const { db, mark } = setup({ event: { historicalDemo: true }, connection: { ended: true, reconnect: { state: 'ready' } } });
  await confirmStripeConnection({ db, provider: { ...provider, checkAccount: async () => ({ chargesEnabled: true }) }, notifyOperator: async () => assert.fail('no email') }).catch(() => {});
  assert.equal(mark().ended, true);
});

const manual = { name: 'manual' };
const spreadsheet = (over = {}) => setup({ sells: manual, connection: null, ...over });

test('an Owner of a site with spreadsheet tickets connects a first Stripe account', async () => {
  const { call, calls, db, begun } = spreadsheet({ answer: () => json({ url: STRIPE_PAGE }) });
  assert.deepEqual((await call({ action: 'stripeStart' }, 'editor')).body, { provider: 'manual', start: null });
  assert.deepEqual((await call(START)).body, { url: STRIPE_PAGE });
  assert.deepEqual(calls[0].body, { uid: 'owner', verifierHash: START.verifierHash, first: true, returnUrl: PAGE });
  assert.equal(begun(), undefined);

  const done = spreadsheet({ answer: () => json({ connected: true, state: 'moving', displayName: 'NC Local' }) });
  assert.deepEqual((await done.call(FINISH)).body, { provider: 'manual', start: { state: 'moving', displayName: 'NC Local' }, connected: true });
  assert.deepEqual(done.begun(), { state: 'moving', displayName: 'NC Local', at: NOW });
  const [log] = (await done.db.collection('admin_logs').get()).docs.map((doc) => doc.data());
  assert.deepEqual([log.action, log.actorUid], ['ticketing.stripe-connected', 'owner']);
  assert.equal(db.read('ticket_catalog', 'connection'), undefined);

  // The answer is lost after the console kept the account: the page asks the console what happened.
  const answers = [() => { throw new Error('timeout'); }, () => json({ connected: true, state: 'moving', displayName: 'NC Local' })];
  const lost = spreadsheet({ answer: () => answers.shift()() });
  assert.equal((await lost.call(FINISH)).body.error.code, 'console-unavailable');
  assert.deepEqual((await lost.call({ action: 'stripeStart' })).body.start, { state: 'moving', displayName: 'NC Local' });

  // The console never heard of it, and still does not answer: nothing says that Stripe is connected.
  const unheard = spreadsheet({ answer: () => { throw new Error('down'); } });
  for (const body of [FINISH, { action: 'stripeStart' }]) assert.equal((await unheard.call(body)).body.error.code, 'console-unavailable');

  // Refused for good: the console has no first connection, so the page starts from the beginning.
  const refusals = [() => json({ error: { code: 'connection-failed', message: 'Try again.' } }, 502), () => json({ connected: false, state: null, displayName: null })];
  const refused = spreadsheet({ answer: () => refusals.shift()() });
  assert.equal((await refused.call(FINISH)).body.error.message, 'Try again.');
  assert.equal((await refused.call({ action: 'stripeStart' })).body.start, null);

  const denied = spreadsheet({ answer: () => json({ connected: false }) });
  assert.deepEqual((await denied.call({ ...FINISH, denied: true })).body, { provider: 'manual', start: null, connected: false });
});

test('a page from before the connection cannot start a second one', async () => {
  const { call, calls } = spreadsheet({ answer: () => json({ error: { code: 'already-connected', message: 'This site already has a Stripe account. Reload the page.' } }, 409) });
  const { statusCode, body: { error } } = await call(START);
  assert.deepEqual([statusCode, error.code, error.message], [409, 'already-connected', 'This site already has a Stripe account. Reload the page.']);
  assert.deepEqual(calls.map(({ url }) => url.split('/').at(-1)), ['startSiteStripe'], 'the console says no before Stripe opens');
});

test('a site with spreadsheet tickets gets no other Stripe action, and an Eventbrite site gets none', async () => {
  const { call, calls } = spreadsheet();
  for (const body of [START, FINISH]) assert.equal((await call(body, 'editor')).statusCode, 403);
  for (const action of ['catalog', 'saveCatalog', 'issueComp']) assert.equal((await call({ action })).body.error.code, 'provider-unavailable', action);
  const eventbrite = setup({ sells: { name: 'eventbrite' }, connection: null });
  for (const body of [{ action: 'stripeStart' }, START, FINISH]) assert.equal((await eventbrite.call(body)).body.error.code, 'provider-unavailable');
  assert.deepEqual([...calls, ...eventbrite.calls], []);
});

test('limits on what a ticket type opens stop a first connection before Stripe and before the code is used', async () => {
  const rules = (doc) => ({ docs: { 'ticket_access_policies/current': doc } });
  for (const doc of [{ effectiveRevision: 1, candidateRevision: null }, { effectiveRevision: 0, candidateRevision: 1 }, {}]) {
    const { call, calls } = spreadsheet(rules(doc));
    for (const body of [START, FINISH]) {
      const { statusCode, body: { error } } = await call(body);
      assert.deepEqual([statusCode, error.code], [409, 'ticket-rules']);
      assert.match(error.message, /Ask support to remove the limits, then connect Stripe/);
    }
    assert.deepEqual(calls, []);
  }
  const removed = spreadsheet({ ...rules({ effectiveRevision: 0, candidateRevision: null }), answer: () => json({ url: STRIPE_PAGE }) });
  assert.equal((await removed.call(START)).statusCode, 200);
});

test('while a deploy replaces the functions one by one, the page says that the site is changing', async () => {
  const start = { state: 'changing', displayName: 'NC Local' };
  const read = async (answer, state) => (await spreadsheet({ answer, docs: { 'ticket_catalog/start': { state, displayName: 'NC Local', at: NOW } } }).call({ action: 'stripeStart' })).body.start;
  // The new job told the console already. This function is still the old one.
  assert.deepEqual(await read(() => json({ connected: true, state: 'done', displayName: 'NC Local' }), 'done'), start);
  assert.deepEqual(await read(() => { throw new Error('down'); }, 'done'), start);
  assert.deepEqual(await read(() => { throw new Error('down'); }, 'moving'), { ...start, state: 'moving' }, 'without the console, what this site heard last');
});

test('an Owner who disconnects before the change sees it, and can connect again', async () => {
  const read = async (state) => {
    const { call } = spreadsheet({ answer: () => json({ connected: false, state, displayName: null }), docs: { 'ticket_catalog/start': { state: 'moving', displayName: 'NC Local', at: NOW } } });
    return (await call({ action: 'stripeStart' }, 'editor')).body.start;
  };
  assert.deepEqual(await read('saved'), { state: 'ended', changes: true, displayName: null });
  assert.deepEqual(await read('failed'), { state: 'ended', changes: false, displayName: null });
  assert.equal((await read('done')).state, 'changing', 'the site is changing over at this moment');
});

test('a site that sells with Stripe now tells the console once', async () => {
  const docs = { 'ticket_catalog/start': { state: 'changing', displayName: 'NC Local', at: NOW } };
  let answer = () => json({ error: { code: 'internal' } }, 500);
  const { call, calls, db, consoleDeps, begun, mark } = setup({ connection: null, docs, answer: () => answer() });
  const report = (over) => reportStripeStart({ db, provider, now: () => NOW, consoleDeps, ...over });
  assert.deepEqual((await call({ action: 'stripeStart' })).body, { provider: 'stripe', start: null });
  assert.equal(await report({ provider: manual }), false);
  assert.equal(calls.length, 0);
  await assert.rejects(report(), { code: 'console-unavailable' });
  assert.ok(begun(), 'the next run tries again');
  assert.deepEqual(mark(), { ended: true, at: NOW, reconnect: { state: 'moving', at: NOW } }, 'paid sales are closed before the console is asked');
  answer = () => json({ done: false, connected: true });
  assert.equal(await report(), false);
  assert.ok(begun(), 'another run still has to finish');
  answer = () => json({ done: true, connected: true });
  assert.equal(await report(), true);
  assert.deepEqual([calls.at(-1).url, calls.at(-1).body], ['https://console.example/api/siteStripeStarted', { accountId: 'acct_same' }]);
  assert.deepEqual([begun(), mark()], [{ state: 'done', at: NOW }, { ended: true, at: NOW, reconnect: { state: 'ready', at: NOW } }]);
  assert.equal(await report(), false);
  assert.equal(calls.length, 3);

  // The Owner disconnected before the change, so the page asks for Stripe again. The first run can be the one that the console did not answer.
  for (const connection of [null, { ended: true, at: NOW, reconnect: { state: 'moving', at: NOW } }]) {
    const gone = setup({ connection, docs, answer: () => json({ done: true, connected: false }) });
    await reportStripeStart({ db: gone.db, provider, now: () => NOW, consoleDeps: gone.consoleDeps });
    assert.deepEqual([gone.begun().state, gone.mark()], ['done', { ended: true, at: NOW }]);
  }

  // Another account replaced this one, and its own deploy comes later. Paid sales stay closed until Stripe accepts that key.
  const answers = [{ done: false, connected: false }, { done: true, connected: true }];
  const replaced = setup({ connection: null, docs, answer: () => json(answers.shift()) });
  const again = () => reportStripeStart({ db: replaced.db, provider, now: () => NOW, consoleDeps: replaced.consoleDeps });
  assert.equal(await again(), false);
  assert.ok(replaced.begun());
  assert.deepEqual(replaced.mark(), { ended: true, at: NOW });
  assert.equal(await again(), true);
  assert.deepEqual([replaced.begun().state, replaced.mark().reconnect.state], ['done', 'ready']);
});

test('during a deploy, the job of the earlier version cannot undo what the new version finished', async () => {
  const docs = { 'ticket_catalog/start': { state: 'changing', displayName: 'NC Local', at: NOW } };
  // The earlier version asks first and hears the answer last. In between, Stripe says yes to the new one.
  const { db, begun, mark, consoleDeps } = setup({ connection: null, docs, answer: async () => {
    await db.collection('ticket_catalog').doc('start').set({ state: 'done', at: NOW });
    await db.collection('ticket_catalog').doc('connection').delete();
    return json({ done: false, connected: false });
  } });
  assert.equal(await reportStripeStart({ db, provider, now: () => NOW, consoleDeps }), false);
  assert.deepEqual([begun().state, mark()], ['done', undefined]);
});
