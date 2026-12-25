'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { STATE_TTL_MS, completeConnection, connectionSecretId, startConnection } = require('./connections.cjs');
const { finishSiteStripe, siteStripeReturn, siteStripeStarted, siteStripeState, startSiteStripe } = require('./siteStripe.cjs');
const { SITE_AUDIENCE, googleTokenVerifier, requireSite } = require('./siteIdentity.cjs');
const { makeFakeConnector, makeFakeSecrets, makeReq, makeRes } = require('./fakes.cjs');
const { openEndpoint } = require('./http.cjs');
const { NOW, ana, applicationDoc, quietLog, seededDb } = require('./testData.cjs');

const TOKEN = 'rk_live_fixture';
const VERIFIER = 'v'.repeat(43);
const RETURN_URL = 'https://summit.example/admin/ticketing';
const claims = (number, over = {}) => ({ email: `${number}-compute@developer.gserviceaccount.com`, email_verified: true, ...over });
/** What Google says about each site's token. */
const TOKENS = {
  one: claims('1001'),
  two: claims('1002'),
  prefix: claims('100'),
  person: { email: 'ana@example.org', email_verified: true },
  lookalike: { email: '1001-compute@developer.gserviceaccount.com.evil.example', email_verified: true },
  unverified: claims('1001', { email_verified: false }),
};
const build = (number, over = {}) => ({ state: 'done', resources: { projectId: 'er-one', webAppId: `1:${number}:web:abc123`, domain: 'summit.example', site: 'er-one' }, stripeRouteAccountId: null, ...over });
const asked = (over = {}) => ({
  uid: 'site-owner', verifierHash: createHash('sha256').update(VERIFIER).digest('hex'),
  accountId: 'acct_same', livemode: true, returnUrl: RETURN_URL, ...over,
});

/** The answers of a site that was built to import its tickets. */
const imports = { ...applicationDoc().answers, tickets: { choice: 'spreadsheet' } };

function setup(extra = {}) {
  const db = seededDb({
    'applications/a1': applicationDoc({ status: 'launched', answers: imports, connections: {} }),
    'applications/a2': applicationDoc({ orgId: 'o2', status: 'ready', connections: {} }),
    'console_builds/a1': build('1001'),
    'console_builds/a2': build('1002'),
    ...extra,
  });
  const secrets = makeFakeSecrets();
  const log = { ...quietLog(), warned: [], warn(...args) { this.warned.push(args.join(' ')); }, info() {} };
  const stripe = makeFakeConnector({ answer: { token: TOKEN, accountId: 'acct_same', displayName: 'NC Local', details: { livemode: true } } });
  const dispatched = [];
  const deps = {
    dispatchWorkflow: async (...args) => { dispatched.push(args); },
    db, secrets, log, publicUrl: 'https://console.example', now: () => NOW, connectors: { stripe },
    verifySiteToken: async (token) => { if (!TOKENS[token]) throw new Error('bad token'); return TOKENS[token]; },
  };
  return { db, deps, dispatched, log, secrets, stripe };
}

const startUrl = async (deps, over, token = 'one') => new URL((await startSiteStripe(deps, { body: asked(over), token })).body.url);
const start = async (...args) => (await startUrl(...args)).searchParams.get('state');
const finish = (deps, state, over = {}, token = 'one') => finishSiteStripe(deps, {
  body: { uid: 'site-owner', verifier: VERIFIER, state, code: 'code1', ...over }, token,
});
const nothingStored = ({ db, secrets }) => {
  assert.deepEqual(db.read('applications/a1').connections, {});
  assert.equal(secrets.store.size, 0);
};

test('a built site connects the same Stripe account again', async () => {
  const { db, deps, dispatched, secrets, stripe } = setup();
  const url = await startUrl(deps);
  assert.equal(url.searchParams.get('redirect_uri'), 'https://console.example/connect/stripe/return');
  const state = url.searchParams.get('state');
  assert.ok(state.startsWith('site_'), 'the return page reads this prefix');
  assert.ok(!JSON.stringify(db.paths('console_connection_states/')).includes(state), 'only the hash is stored');
  assert.deepEqual((await siteStripeReturn(deps, { body: { state } })).body, { returnUrl: RETURN_URL });
  assert.deepEqual((await finish(deps, state)).body, { connected: true });
  assert.equal(secrets.store.get(connectionSecretId('a1', 'stripe')), TOKEN);
  assert.equal(db.read('applications/a1').connections.stripe.connected, true);
  assert.deepEqual(db.read('console_connections/a1').stripe, { accountId: 'acct_same', connectedBy: 'site:site-owner', livemode: true });
  assert.deepEqual(stripe.revoked, []);
  assert.deepEqual(dispatched, [['connectStripe', 'a1']], 'the workflow gets the application and nothing else');
  const [audit] = db.paths('console_audit/').map((path) => db.read(path));
  assert.deepEqual(audit, { action: 'site-stripe-connected', appId: 'a1', by: 'site:site-owner', at: new Date(NOW) });
});

test('only the runtime account of a site this Console built is a site', async () => {
  const refusals = [];
  const refused = async ({ deps, log }, token) => {
    await assert.rejects(requireSite(deps, token), (err) => { refusals.push(err.message); return err.status === 401; }, String(token));
    assert.ok(!/1001|ana@/.test(log.warned.join()), 'the log names no account');
  };
  for (const token of [null, 'forged', 'person', 'lookalike', 'unverified', 'prefix']) await refused(setup(), token);
  await refused(setup({ 'console_builds/a1': build('1001', { state: 'running' }) }), 'one');
  await refused(setup({ 'console_builds/a1': build('1001', { resources: { projectId: 'er-one' } }) }), 'one');
  await refused(setup({ 'console_builds/a2': build('1001') }), 'one');
  for (const status of ['building', 'archived', 'declined']) await refused(setup({ 'applications/a1': applicationDoc({ status }) }), 'one');
  assert.equal(new Set(refusals).size, 1, 'every refusal reads the same');
  assert.equal((await requireSite(setup().deps, 'one')).appId, 'a1');
});

test('Google checks the token for this audience, and a token it did not sign is refused', async () => {
  const { OAuth2Client } = require('google-auth-library');
  const original = OAuth2Client.prototype.verifyIdToken;
  let options;
  OAuth2Client.prototype.verifyIdToken = async (input) => { options = input; return { getPayload: () => TOKENS.one }; };
  try {
    assert.equal((await googleTokenVerifier()('signed')).email, TOKENS.one.email);
  } finally {
    OAuth2Client.prototype.verifyIdToken = original;
  }
  assert.deepEqual(options, { idToken: 'signed', audience: SITE_AUDIENCE });
});

test('start refuses a bad request, another account, another mode and too many tries', async () => {
  const context = setup({ 'console_builds/a1': build('1001', { stripeRouteAccountId: 'acct_same' }) });
  const { db, deps } = context;
  for (const over of [
    { uid: '' }, { verifierHash: 'short' }, { accountId: 'cus_1' }, { livemode: 'true' }, { returnUrl: 'http://summit.example/' },
    { returnUrl: 'https://a:b@summit.example/' }, { returnUrl: 'https://summit.example/#x' }, { returnUrl: 'javascript:alert(1)' }, { returnUrl: null },
  ]) await assert.rejects(startSiteStripe(deps, { body: asked(over), token: 'one' }), { code: 'bad-request' }, JSON.stringify(over));
  await assert.rejects(start(deps, { accountId: 'acct_other' }), { code: 'different-account' });
  await assert.rejects(start(deps, { livemode: false }), { code: 'wrong-mode' });
  assert.deepEqual(db.paths('console_connection_states/'), []);
  for (let i = 0; i < 30; i += 1) await start(deps);
  await assert.rejects(start(deps), { status: 429 });
  assert.ok(await start(deps, {}, 'two'), 'another site has its own limit');
});

test('a state works once, for the same Owner, site and browser session, for an hour', async () => {
  for (const [name, attempt] of Object.entries({
    owner: (deps, state) => finish(deps, state, { uid: 'someone-else' }),
    session: (deps, state) => finish(deps, state, { verifier: 'w'.repeat(43) }),
    'no session': (deps, state) => finish(deps, state, { verifier: undefined }),
    site: (deps, state) => finish(deps, state, {}, 'two'),
    late: (deps, state) => finish({ ...deps, now: () => NOW + STATE_TTL_MS }, state),
  })) {
    const context = setup();
    const state = await start(context.deps);
    await assert.rejects(attempt(context.deps, state), { code: 'state-mismatch' }, name);
    await assert.rejects(finish(context.deps, state), { code: 'state-mismatch' }, `${name}: used up`);
    assert.deepEqual(context.stripe.exchanged, [], name);
    nothingStored(context);
  }
});

test('a site state and a Console state are not interchangeable', async () => {
  const { db, deps } = setup({ 'applications/a3': applicationDoc({ connections: {} }) });
  const siteState = await start(deps);
  await assert.rejects(completeConnection(deps, { body: { provider: 'stripe', state: siteState, code: 'c' }, user: { ...ana, uid: 'site-owner' } }), { code: 'state-mismatch' });
  const { body } = await startConnection(deps, { body: { orgId: 'o1', appId: 'a3', provider: 'stripe' }, user: ana });
  const consoleState = new URL(body.url).searchParams.get('state');
  await assert.rejects(siteStripeReturn(deps, { body: { state: consoleState } }), { code: 'state-mismatch' });
  await assert.rejects(finish(deps, consoleState, { uid: undefined }), { code: 'state-mismatch' });
  assert.deepEqual(db.read('applications/a3').connections, {});
});

test('the return page learns nothing from an unknown or old state', async () => {
  const { deps } = setup();
  const state = await start(deps);
  for (const value of ['site_unknown', '', undefined, 'x'.repeat(500)]) {
    await assert.rejects(siteStripeReturn(deps, { body: { state: value } }), { code: 'state-mismatch' });
  }
  await assert.rejects(siteStripeReturn({ ...deps, now: () => NOW + STATE_TTL_MS }, { body: { state } }), { code: 'state-mismatch' });
});

test('another account or mode is refused, ended at Stripe and never stored', async () => {
  for (const answer of [{ accountId: 'acct_other' }, { details: { livemode: false } }]) {
    const context = setup();
    const state = await start(context.deps);
    Object.assign(context.stripe.answer, answer);
    await assert.rejects(finish(context.deps, state), { code: 'different-account' });
    assert.deepEqual(context.stripe.revoked, [context.stripe.answer.accountId]);
    nothingStored(context);
  }
});

test('an account another site uses keeps its authorization', async () => {
  const context = setup({ 'console_connections/a2': { stripe: { accountId: 'acct_other', connectedBy: 'cy', livemode: true } } });
  const state = await start(context.deps);
  context.stripe.answer.accountId = 'acct_other';
  await assert.rejects(finish(context.deps, state), { code: 'different-account' });
  assert.deepEqual(context.stripe.revoked, []);
});

test('an account that now routes to another site is refused', async () => {
  const context = setup({ 'console_stripe_routes/acct_same': { appId: 'a2', projectId: 'er-two', region: 'us-central1' } });
  const state = await start(context.deps);
  await assert.rejects(finish(context.deps, state), { code: 'locked' });
  nothingStored(context);
});

test('an Owner who says no at Stripe changes nothing', async () => {
  const context = setup();
  const state = await start(context.deps);
  assert.deepEqual((await finish(context.deps, state, { denied: true, code: undefined })).body, { connected: false });
  assert.deepEqual(context.stripe.exchanged, []);
  nothingStored(context);
});

test('a site that is archived during the exchange stores nothing', async () => {
  const context = setup();
  const state = await start(context.deps);
  const { exchangeCode } = context.stripe;
  context.stripe.exchangeCode = async function exchange(input) {
    await context.db.collection('applications').doc('a1').update({ status: 'archived' });
    return exchangeCode.call(this, input);
  };
  await assert.rejects(finish(context.deps, state), { code: 'locked' });
  assert.deepEqual(context.stripe.revoked, ['acct_same']);
  nothingStored(context);
});

test('Stripe sends an Owner back only to an address of that site', async () => {
  const { deps } = setup({ 'console_event_mounts/a1': { publicBase: 'https://client.example/events/summit/', standalonePublicBase: 'https://old.example' } });
  for (const returnUrl of [RETURN_URL, 'https://er-one.web.app/admin/ticketing', 'https://er-one.firebaseapp.com/admin/ticketing', 'https://client.example/events/summit/admin/ticketing', 'https://old.example/admin/ticketing']) {
    assert.ok(await start(deps, { returnUrl }), returnUrl);
  }
  for (const returnUrl of ['https://evil.example/', 'https://summit.example.evil.example/', 'https://er-two.web.app/', 'https://summit.example:8443/']) {
    await assert.rejects(start(deps, { returnUrl }), { code: 'wrong-address' }, returnUrl);
  }
});

test('a run that does not start is an error, and the Owner can connect again', async () => {
  const { deps, dispatched, log } = setup();
  const { dispatchWorkflow } = deps;
  const state = await start(deps);
  deps.dispatchWorkflow = async () => { throw new Error('github dispatch provision-client.yml: HTTP 503'); };
  await assert.rejects(finish(deps, state), { code: 'not-started', status: 502 });
  assert.match(String(log.errors), /HTTP 503/);
  Object.assign(deps, { dispatchWorkflow, now: () => NOW + 1 });
  assert.deepEqual((await finish(deps, await start(deps))).body, { connected: true });
  assert.equal(dispatched.length, 1);
});

test('no token, code, state or account id reaches a reply or a log', async () => {
  const context = setup();
  const state = await start(context.deps);
  const replies = [];
  for (const fail of [true, false]) {
    context.secrets.failWrite = fail;
    const res = makeRes();
    await openEndpoint(context.deps, (input) => finishSiteStripe(context.deps, input))(
      makeReq({ token: 'one', body: { uid: 'site-owner', verifier: VERIFIER, code: 'code1', state: fail ? state : await start({ ...context.deps, now: () => NOW + 1 }) } }), res,
    );
    replies.push(res.statusCode, res.body);
    context.deps.now = () => NOW + 6 * 60 * 1000;
  }
  assert.equal(replies[0], 502);
  assert.equal(replies[2], 200);
  const seen = JSON.stringify([replies, context.log.errors.map((args) => args.map(String)), context.log.warned]);
  for (const secret of [TOKEN, 'code1', state, 'acct_same']) assert.ok(!seen.includes(secret), secret);
});

test('the endpoint takes only a POST with an object', async () => {
  const { deps } = setup();
  const run = openEndpoint(deps, () => assert.fail('must not run'));
  for (const [req, status] of [[makeReq({ method: 'GET' }), 405], [makeReq({ body: [] }), 400], [makeReq({ body: null }), 400]]) {
    const res = makeRes();
    await run(req, res);
    assert.equal(res.statusCode, status);
  }
});

/** A site that imports its tickets knows no account and no mode. */
const FIRST = { first: true, accountId: undefined, livemode: undefined };
const stripeStart = ({ db }) => db.read('applications/a1').stripeStart;

test('a site with imported tickets connects its first Stripe account, and says when it sells with Stripe', async () => {
  const context = setup();
  const { db, deps, dispatched, secrets } = context;
  context.stripe.answer.accountId = 'acct_new';
  const state = await start(deps, FIRST);
  assert.deepEqual((await finish(deps, state)).body, { connected: true, displayName: 'NC Local' });
  assert.equal(secrets.store.get(connectionSecretId('a1', 'stripe')), TOKEN);
  assert.equal(db.read('console_connections/a1').stripe.accountId, 'acct_new');
  assert.deepEqual(dispatched, [['connectStripe', 'a1']]);
  assert.deepEqual(stripeStart(context), { state: 'moving', at: new Date(NOW) });

  Object.assign(deps, { now: () => NOW + 1 });
  const started = (accountId = 'acct_new') => siteStripeStarted(deps, { token: 'one', body: { accountId } });

  // The run did not write its settings yet: the site can sell with an account that was replaced.
  for (const state of ['moving', 'failed']) {
    await db.doc('applications/a1').update({ stripeStart: { state, at: new Date(NOW) } });
    assert.equal((await started()).body.done, false);
    assert.equal(stripeStart(context).state, state);
  }
  await db.doc('applications/a1').update({ stripeStart: { state: 'changing', at: new Date(NOW) } });
  const route = { appId: 'a1', projectId: 'er-one', region: 'us-central1' };
  await db.collection('console_stripe_routes').doc('acct_new').set({ ...route, waiting: true });
  assert.deepEqual((await started('acct_old')).body, { done: false, connected: false }, 'the site still runs with an account that was replaced');
  assert.equal(stripeStart(context).state, 'changing');
  assert.equal(db.read('console_stripe_routes/acct_new').waiting, true);
  assert.deepEqual((await started()).body, { done: true, connected: true });
  assert.equal(stripeStart(context).state, 'done');
  assert.deepEqual(db.read('console_stripe_routes/acct_new'), route, 'payment notices go to the site from now on');
  await siteStripeStarted({ ...deps, now: () => NOW + 2 }, { token: 'one', body: { accountId: 'acct_new' } });
  assert.deepEqual(stripeStart(context).at, new Date(NOW + 1), 'a second word changes nothing');
  assert.deepEqual((await started('acct_old')).body, { done: false, connected: false }, 'an earlier version of the site can still ask during the deploy');
  await assert.rejects(start(deps, FIRST), { code: 'already-connected' });
  await assert.rejects(siteStripeStarted(deps, { token: 'forged', body: { accountId: 'acct_new' } }), { status: 401 });
  await assert.rejects(siteStripeStarted(deps, { token: 'one', body: { accountId: null } }), { code: 'bad-request' });
  assert.deepEqual((await siteStripeState(deps, { token: 'one' })).body, { connected: true, state: 'done', displayName: 'NC Local' });
  await assert.rejects(siteStripeState(deps, { token: 'forged' }), { status: 401 });
  await db.collection('applications').doc('a1').update({ connections: {} });
  assert.deepEqual((await siteStripeState(deps, { token: 'one' })).body, { connected: false, state: 'done', displayName: null });
  assert.deepEqual((await started()).body, { done: true, connected: false }, 'the Owner disconnected while the site waited');
  await siteStripeStarted(deps, { token: 'two', body: { accountId: 'acct_new' } });
  assert.equal(db.read('applications/a2').stripeStart, undefined, 'a site that was built with Stripe gets no mark');
});

test('a site on an older version, which names no account, can still say that it sells with Stripe', async () => {
  const started = async (connections) => {
    const context = setup({ 'applications/a1': applicationDoc({ status: 'launched', answers: imports, connections, stripeStart: { state: 'saved', at: new Date(NOW) } }) });
    if (connections.stripe) await context.db.collection('console_connections').doc('a1').set({ stripe: { accountId: 'acct_same' } });
    return [(await siteStripeStarted(context.deps, { token: 'one', body: {} })).body, stripeStart(context).state];
  };
  assert.deepEqual(await started({ stripe: { connected: true, connectedAt: new Date(NOW) } }), [{ done: true, connected: true }, 'done']);
  assert.deepEqual(await started({}), [{ done: true, connected: false }, 'done']);
});

test('nobody can start a second first connection while an account is on its way to the site', async () => {
  const HOUR = 60 * 60 * 1000;
  const connections = { stripe: { connected: true, displayName: 'NC Local', livemode: true, connectedAt: new Date(NOW) } };
  const at = (state, over = {}, hours = 1) => {
    const { deps } = setup({ 'applications/a1': applicationDoc({ status: 'launched', answers: imports, connections, stripeStart: { state, at: new Date(NOW) }, ...over }) });
    return { ...deps, now: () => NOW + hours * HOUR };
  };
  for (const state of ['moving', 'changing', 'saved']) await assert.rejects(start(at(state), FIRST), { status: 409, code: 'already-connected' }, state);
  assert.ok(await start(at('failed'), FIRST));
  assert.ok(await start(at('saved', { connections: {} }), FIRST), 'the Owner disconnected');
  // A run that died without a word does not leave the Owner waiting.
  assert.ok(await start(at('moving', {}, 3), FIRST));
  const told = async (...args) => (await siteStripeState(at(...args), { token: 'one' })).body.state;
  assert.deepEqual([await told('moving'), await told('moving', {}, 3), await told('changing'), await told('changing', {}, 3), await told('saved', {}, 300)],
    ['moving', 'failed', 'changing', 'saved', 'saved']);
  await assert.rejects(start(at('changing', {}, 3), FIRST), { code: 'already-connected' }, 'its settings are written, so the next release changes the site');
});

test('a first connection is refused on a site that has Stripe, and for an account of another live site', async () => {
  for (const extra of [
    { 'console_builds/a1': build('1001', { stripeRouteAccountId: 'acct_same' }) },
    { 'applications/a1': applicationDoc({ status: 'ready', connections: {} }) },
  ]) await assert.rejects(start(setup(extra).deps, FIRST), { code: 'already-connected' });

  // Connected during setup, before the Owner chose a spreadsheet.
  const left = { stripe: { connected: true, displayName: 'NC Local', livemode: true, connectedAt: new Date(NOW) } };
  const unused = setup({ 'applications/a1': applicationDoc({ status: 'ready', answers: imports, connections: left }) });
  assert.equal((await finish(unused.deps, await start(unused.deps, FIRST))).body.connected, true);

  const taken = setup({ 'console_stripe_routes/acct_same': { appId: 'a2', projectId: 'er-two', region: 'us-central1' } });
  await assert.rejects(finish(taken.deps, await start(taken.deps, FIRST)), { code: 'locked' });
  nothingStored(taken);
  assert.equal(stripeStart(taken), undefined);
  assert.deepEqual(taken.dispatched, []);
});

test('of two Owners who connect at once, the first one to finish keeps the account', async () => {
  const context = setup();
  const { db, deps, dispatched, secrets, stripe } = context;
  const bo = { uid: 'other-owner' };
  let at = NOW;
  deps.now = () => { at += 1; return at; };
  const [first, second, third, late] = [await start(deps, FIRST), await start(deps, { ...FIRST, ...bo }), await start(deps, FIRST), await start(deps, { ...FIRST, ...bo })];
  stripe.answer.accountId = 'acct_first';
  await finish(deps, first);
  const kept = () => [db.read('console_connections/a1').stripe.accountId, secrets.store.get(connectionSecretId('a1', 'stripe')), stripeStart(context).state, dispatched.length];
  assert.deepEqual(kept(), ['acct_first', TOKEN, 'moving', 1]);

  // Each account has its own token, so a wrong one would show.
  Object.assign(stripe.answer, { accountId: 'acct_second', token: 'rk_live_second' });
  await assert.rejects(finish(deps, second, bo), { status: 409, code: 'another-account', message: /^Another Stripe account was connected to this site/ });
  assert.deepEqual(kept(), ['acct_first', TOKEN, 'moving', 1]);
  assert.deepEqual(stripe.revoked, ['acct_second'], 'Stripe forgets only the account that nobody uses');

  // The same account a second time is the same choice. Its newest key counts.
  Object.assign(stripe.answer, { accountId: 'acct_first', token: 'rk_live_again' });
  assert.equal((await finish(deps, third)).body.connected, true);
  assert.deepEqual(kept(), ['acct_first', 'rk_live_again', 'moving', 2]);

  // An Owner who was at Stripe before that does not replace it either when its run fails.
  await db.doc('applications/a1').update({ stripeStart: { state: 'failed', at: new Date(at) } });
  Object.assign(stripe.answer, { accountId: 'acct_second', token: 'rk_live_second' });
  await assert.rejects(finish(deps, late, bo), { code: 'another-account' });
  assert.equal(kept()[0], 'acct_first');

  // After a try that failed, and after a disconnect, an Owner can choose another account.
  const retry = await start(deps, FIRST);
  Object.assign(stripe.answer, { accountId: 'acct_third', token: 'rk_live_third' });
  await finish(deps, retry);
  assert.deepEqual(kept().slice(0, 2), ['acct_third', 'rk_live_third']);
  await db.doc('applications/a1').update({ connections: {} });
  const later = await start(deps, FIRST);
  Object.assign(stripe.answer, { accountId: 'acct_fourth', token: 'rk_live_fourth' });
  await finish(deps, later);
  assert.deepEqual(kept().slice(0, 2), ['acct_fourth', 'rk_live_fourth']);
});

test('two Owners who both saw the account from the setup cannot replace each other', async () => {
  const left = { stripe: { connected: true, displayName: 'NC Local', livemode: true, connectedAt: new Date(NOW - 1000) } };
  const context = setup({
    'applications/a1': applicationDoc({ status: 'ready', answers: imports, connections: left }),
    'console_connections/a1': { stripe: { accountId: 'acct_setup', connectedBy: 'u1', livemode: true } },
  });
  const { db, deps, stripe } = context;
  const bo = { uid: 'other-owner' };
  const [first, second] = [await start(deps, FIRST), await start(deps, { ...FIRST, ...bo })];
  stripe.answer.accountId = 'acct_setup';
  await finish(deps, first);
  await db.doc('applications/a1').update({ stripeStart: { state: 'failed', at: new Date(NOW) } });
  stripe.answer.accountId = 'acct_other';
  await assert.rejects(finish(deps, second, bo), { status: 409, code: 'another-account' });
  assert.equal(db.read('console_connections/a1').stripe.accountId, 'acct_setup');
  assert.deepEqual(stripe.revoked, ['acct_other']);

  // Started in the moment between the connection and its run.
  const between = await start(deps, { ...FIRST, ...bo });
  await db.doc('applications/a1').update({ stripeStart: { state: 'moving', at: new Date(NOW) } });
  await assert.rejects(finish(deps, between, bo), { code: 'another-account' });
});

test('an Owner who says no, or a state for another site, starts no first connection', async () => {
  const context = setup();
  assert.deepEqual((await finish(context.deps, await start(context.deps, FIRST), { denied: true, code: undefined })).body, { connected: false });
  await assert.rejects(finish(context.deps, await start({ ...context.deps, now: () => NOW + 1 }, FIRST), {}, 'two'), { code: 'state-mismatch' });
  nothingStored(context);
  assert.equal(stripeStart(context), undefined);
});

test('a first connection whose run does not start says so', async () => {
  const context = setup();
  context.deps.dispatchWorkflow = async () => { throw new Error('github dispatch provision-client.yml: HTTP 503'); };
  await assert.rejects(finish(context.deps, await start(context.deps, FIRST)), { code: 'not-started' });
  assert.equal(stripeStart(context).state, 'failed');
});
