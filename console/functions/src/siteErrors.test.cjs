'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { makeFakeDb, makeReq, makeRes } = require('./fakes.cjs');
const { checkSiteErrors, listSiteErrors, readSiteErrors, resolveSiteErrors, siteErrorsHandler } = require('./siteErrors.cjs');

const REPO = 'CenterCoopMedia/eventrunner';
const NOW = Date.parse('2026-12-23T12:00:00Z');
const MIN = 60 * 1000;
const user = { uid: 'ops', email: 'ops@example.org' };
const row = (kind, route, lastSeenAt = NOW - MIN) => ({ kind, route, firstSeenAt: lastSeenAt, lastSeenAt });
const site = (projectId, state = 'done') => ({ state, resources: { projectId, region: 'us-east1' } });

/** Two built sites, one still building, and one from before the console. */
function setup(answers = {}, seed = {}) {
  const clock = { at: NOW };
  const calls = [];
  const db = makeFakeDb({
    'console_config/operators': { emails: ['ops@example.org'] },
    'applications/a1': { status: 'launched' }, 'console_builds/a1': site('event-one'),
    'applications/a2': { status: 'launched' }, 'console_builds/a2': site('event-two'),
    'applications/a3': { status: 'building' }, 'console_builds/a3': site('event-three', 'running'),
    ...seed,
  });
  const fetch = async (url, options) => {
    calls.push({ url, options });
    const project = /us-(?:east1|central1)-([a-z-]+)\.cloud/.exec(url)[1];
    const answer = answers[project] ?? { open: 0, newInLastDay: 0, rows: [] };
    if (answer instanceof Error) throw answer;
    if (typeof answer === 'number') return { ok: false, status: answer, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => answer };
  };
  return { answers, calls, clock, db, deps: { db, fetch, now: () => clock.at, log: { warn() {}, error() {} }, extraProjects: ['er-old'] } };
}
const list = async ({ deps }) => (await listSiteErrors(deps, { user })).body;
const byId = async (kit) => Object.fromEntries((await list(kit)).sites.map((entry) => [entry.id, entry]));

test('each finished site is asked with the site token and its counts are kept by kind and page', async () => {
  const kit = setup({ 'event-one': { open: 7, newInLastDay: 2, rows: [row('client-error', '/schedule', NOW - 5 * MIN), row('client-error', '/schedule'), row('function', null)] } });
  assert.deepEqual(await readSiteErrors(kit.deps, 'site-token'), { attention: true, checkedAt: '2026-12-23T12:00:00.000Z' });
  assert.deepEqual(kit.calls.map(({ url }) => url).sort(), [
    'https://us-central1-er-old.cloudfunctions.net/siteErrorCheck',
    'https://us-east1-event-one.cloudfunctions.net/siteErrorCheck',
    'https://us-east1-event-two.cloudfunctions.net/siteErrorCheck',
  ]);
  assert.ok(kit.calls.every(({ options }) => options.headers.Authorization === 'Bearer site-token'));
  const { sites } = await list(kit);
  assert.equal(sites[0].id, 'event-one', 'the site with new errors is first');
  assert.deepEqual([sites[0].open, sites[0].newInLastDay, sites[0].listed, sites[0].checkedAt], [7, 2, 3, '2026-12-23T12:00:00.000Z']);
  assert.deepEqual(sites[0].groups, [
    { kind: 'client-error', route: '/schedule', count: 2, lastSeenAt: '2026-12-23T11:59:00.000Z', resolve: { state: 'open' } },
    { kind: 'function', route: null, count: 1, lastSeenAt: '2026-12-23T11:59:00.000Z' },
  ]);
});

test('text a site should not send is not kept', async () => {
  const kit = setup({ 'event-one': { open: 1, newInLastDay: 0, rows: [{ ...row('Pat <pat@example.org>', '/profile/pat@example.org?x=1'), message: 'secret text', id: 'e1' }] } });
  await readSiteErrors(kit.deps, 't');
  const stored = JSON.stringify(kit.db.read('site_error_checks/event-one'));
  assert.doesNotMatch(stored, /pat|secret|e1/i);
  assert.match(stored, /"kind":"unknown","route":null/);
});

test('a failed read keeps the last good numbers and their time, and never turns a red site green', async () => {
  const kit = setup({ 'event-one': { open: 3, newInLastDay: 1, rows: [row('client-error', '/')] } });
  await readSiteErrors(kit.deps, 't');
  for (const [failure, state] of [
    [503, 'no-answer'], [new Error('fetch failed'), 'no-answer'], [{ open: 'none' }, 'no-answer'], [404, 'too-old'],
  ]) {
    kit.clock.at += 30 * MIN;
    kit.answers['event-one'] = failure;
    assert.equal((await readSiteErrors(kit.deps, 't')).attention, true);
    const one = (await byId(kit))['event-one'];
    assert.deepEqual([one.state, one.open, one.newInLastDay, one.checkedAt], [state, 3, 1, '2026-12-23T12:00:00.000Z']);
    assert.equal(one.triedAt, new Date(kit.clock.at).toISOString());
  }
});

test('attention is no for quiet sites and for one from before the check', async () => {
  const kit = setup({ 'event-one': { open: 4, newInLastDay: 0, rows: [] }, 'event-two': 404 });
  assert.equal((await readSiteErrors(kit.deps, 't')).attention, false);
  const two = (await byId(kit))['event-two'];
  assert.deepEqual([two.state, two.checkedAt, 'open' in two], ['too-old', null, false], 'no count is shown for a site without the check');
});

test('attention is yes for a site that does not answer, also when it never did, and for one that lost the check', async () => {
  const never = setup({ 'event-two': 503 });
  assert.equal((await readSiteErrors(never.deps, 't')).attention, true);
  for (const failure of [503, 404]) {
    const kit = setup();
    assert.equal((await readSiteErrors(kit.deps, 't')).attention, false);
    kit.clock.at += 30 * MIN;
    kit.answers['event-one'] = failure;
    assert.equal((await readSiteErrors(kit.deps, 't')).attention, true);
  }
});

test('runs in between answer from the last read, and the third run reads again', async () => {
  const kit = setup({ 'event-one': { open: 1, newInLastDay: 1, rows: [] } });
  await readSiteErrors(kit.deps, 't');
  for (const minutes of [10, 20]) {
    kit.clock.at = NOW + minutes * MIN;
    assert.deepEqual(await readSiteErrors(kit.deps, 't'), { attention: true, checkedAt: '2026-12-23T12:00:00.000Z' });
  }
  assert.equal(kit.calls.length, 3);
  kit.clock.at = NOW + 30 * MIN;
  assert.equal((await readSiteErrors(kit.deps, 't')).checkedAt, '2026-12-23T12:30:00.000Z');
  assert.equal(kit.calls.length, 6);
});

test('a site that is gone or in skipOrderCheck is not asked and leaves the page', async () => {
  const kit = setup();
  await readSiteErrors(kit.deps, 't');
  await kit.db.doc('applications/a2').delete();
  await kit.db.doc('console_config/alerts').set({ skipOrderCheck: ['er-old'] });
  await readSiteErrors(kit.deps, 't');
  assert.deepEqual((await list(kit)).sites.map(({ id }) => id), ['event-one']);
});

test('Check now marks every site as due and starts one run, however often it is pressed', async () => {
  const kit = setup();
  await readSiteErrors(kit.deps, 't');
  const started = [];
  const deps = { ...kit.deps, dispatchWorkflow: async (name) => { started.push(name); } };
  kit.clock.at += MIN;
  await checkSiteErrors(deps, { user });
  await checkSiteErrors(deps, { user });
  assert.deepEqual(started, ['emailReconcile']);
  assert.equal((await list(kit)).waiting, true);
  kit.clock.at += MIN;
  await readSiteErrors(kit.deps, 't');
  assert.equal(kit.calls.length, 6);
  assert.equal((await list(kit)).waiting, false);
});

test('a check that could not start says so and the sites stay due', async () => {
  const kit = setup();
  const deps = { ...kit.deps, dispatchWorkflow: async () => { throw new Error('HTTP 403'); } };
  await assert.rejects(checkSiteErrors(deps, { user }), { status: 503, message: 'The check did not start now. The next one runs within 10 minutes.' });
  assert.ok(kit.db.read('site_error_state/request').requestedAt);
});

/** One site with page errors, read once. `press` asks to resolve /schedule as the page showed it. */
async function resolveKit() {
  const open = { open: 2, newInLastDay: 0, rows: [row('client-error', '/schedule'), row('warning', null)] };
  const kit = setup({ 'event-one': open });
  const started = [];
  const deps = { ...kit.deps, dispatchWorkflow: async (name) => { started.push(name); } };
  await readSiteErrors(kit.deps, 't');
  const seenAt = new Date(NOW).toISOString();
  const press = (extra = {}, run = deps) => resolveSiteErrors(run, { user, body: { site: 'event-one', route: '/schedule', seenAt, ...extra } });
  const group = async (route = '/schedule') => (await byId(kit))['event-one'].groups.find((entry) => entry.route === route);
  const sent = () => kit.calls.filter(({ url }) => url.includes('event-one')).map(({ options }) => JSON.parse(options.body).resolve);
  const audit = () => kit.db.paths('console_audit/').map((path) => kit.db.read(path));
  return { ...kit, audit, deps, group, open, press, sent, started };
}

test('Resolve asks the site once for what the page showed, and says when the error comes back', async () => {
  const kit = await resolveKit();
  assert.deepEqual([(await kit.group()).resolve, (await kit.group(null)).resolve], [{ state: 'open' }, undefined], 'only a page error can be resolved here');
  await kit.press();
  await kit.press();
  assert.deepEqual(kit.started, ['emailReconcile']);
  assert.deepEqual(kit.audit().map(({ action, project, route, by }) => ({ action, project, route, by })), [
    { action: 'resolve-site-errors', project: 'event-one', route: '/schedule', by: 'ops' },
  ]);
  assert.equal((await kit.group()).resolve.state, 'waiting');
  assert.equal((await list(kit)).waiting, true);

  kit.clock.at += MIN;
  kit.answers['event-one'] = { open: 1, newInLastDay: 0, rows: [row('warning', null)], resolved: [{ count: 1, done: true }] };
  await readSiteErrors(kit.deps, 't');
  assert.deepEqual(kit.sent(), [[], [{ route: '/schedule', through: NOW }]]);
  assert.equal(kit.calls.length, 4, 'the other sites are not due');
  assert.equal(await kit.group(), undefined);
  assert.equal((await list(kit)).waiting, false);

  kit.clock.at += 30 * MIN;
  kit.answers['event-one'] = { ...kit.open, rows: [row('client-error', '/schedule', kit.clock.at - MIN)], resolved: [] };
  await readSiteErrors(kit.deps, 't');
  assert.deepEqual((await kit.group()).resolve, { state: 'open', cameBackAfter: new Date(NOW).toISOString() });
  await kit.press({ seenAt: new Date(kit.clock.at).toISOString() });
  assert.equal((await kit.group()).resolve.state, 'waiting', 'it can be resolved again');
});

test('a resolve waits for a site that does not answer, and goes on when the site needs a second call', async () => {
  const kit = await resolveKit();
  await kit.press();
  for (const [answer, state] of [[503, 'waiting'], [404, 'waiting'], [{ ...kit.open, resolved: [{ count: 300, done: false, next: NOW - 9 * MIN }] }, 'waiting'], [{ ...kit.open, resolved: [{ count: 5, done: true }] }, 'open']]) {
    kit.clock.at += 10 * MIN;
    kit.answers['event-one'] = answer;
    await readSiteErrors(kit.deps, 't');
    assert.equal((await kit.group()).resolve.state, state, JSON.stringify(answer));
  }
  assert.equal(kit.db.read(kit.db.paths('site_error_resolves/')[0]).count, 305);
  assert.deepEqual(kit.sent().at(-1), [{ route: '/schedule', through: NOW, from: NOW - 9 * MIN }], 'the second call goes on where the first stopped');
});

test('a site from before Resolve says so, and can be asked again after a deploy', async () => {
  const kit = await resolveKit();
  await kit.press();
  kit.clock.at += MIN;
  await readSiteErrors(kit.deps, 't');
  assert.equal((await kit.group()).resolve.state, 'refused');
  assert.equal((await list(kit)).waiting, false);
  await kit.press();
  assert.equal((await kit.group()).resolve.state, 'waiting');
});

test('a request made while the site answers an older one is kept', async () => {
  const kit = await resolveKit();
  await kit.press();
  kit.clock.at += 30 * MIN;
  const fetch = async (url, options) => {
    if (url.includes('event-one')) {
      await kit.db.doc('site_error_checks/event-one').update({ checkedAt: new Date(NOW + 20 * MIN) });
      await kit.press({ seenAt: new Date(NOW + 20 * MIN).toISOString() });
      return { ok: true, status: 200, json: async () => ({ ...kit.open, resolved: [{ count: 1, done: true }] }) };
    }
    return kit.deps.fetch(url, options);
  };
  await readSiteErrors({ ...kit.deps, fetch }, 't');
  assert.equal((await kit.group()).resolve.state, 'waiting');
});

test('an old tab covers only what it showed, and cannot name what the page did not', async () => {
  const kit = await resolveKit();
  await kit.press({ seenAt: new Date(NOW - 60 * MIN).toISOString() });
  kit.clock.at += MIN;
  await readSiteErrors(kit.deps, 't');
  assert.deepEqual(kit.sent().at(-1), [{ route: '/schedule', through: NOW - 60 * MIN }]);
  for (const body of [{ route: '/speakers' }, { route: null }, { site: 'event-nine' }, { seenAt: new Date(NOW + 9 * MIN).toISOString() }]) {
    await assert.rejects(kit.press(body), { status: 409 }, JSON.stringify(body));
  }
  for (const body of [{ site: '../x' }, { site: null }, { route: '/pat@example.org' }, { route: undefined }, { seenAt: 'soon' }]) {
    await assert.rejects(kit.press(body), { status: 400 }, JSON.stringify(body));
  }
});

test('a resolve is kept when its run could not start, and goes with a removed site', async () => {
  const kit = await resolveKit();
  await kit.press({}, { ...kit.deps, dispatchWorkflow: async () => { throw new Error('HTTP 403'); } });
  assert.equal((await kit.group()).resolve.state, 'waiting');
  await kit.db.doc('applications/a1').delete();
  await readSiteErrors(kit.deps, 't');
  assert.deepEqual(kit.db.paths('site_error_resolves/'), []);
});

test('a site whose check stopped is marked late', async () => {
  const kit = setup();
  await readSiteErrors(kit.deps, 't');
  assert.equal((await byId(kit))['event-one'].late, false);
  kit.clock.at += 76 * MIN;
  assert.equal((await byId(kit))['event-one'].late, true);
});

test('only an operator may read the page or start a check', async () => {
  const { deps } = setup();
  for (const action of [listSiteErrors, checkSiteErrors, resolveSiteErrors]) {
    await assert.rejects(action(deps, { user: { uid: 'x', email: 'x@example.org' } }), { status: 403 });
  }
});

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWKS = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] };
const CLAIMS = {
  iss: 'https://token.actions.githubusercontent.com', aud: 'eventrunner-site-errors-read', repository: REPO,
  event_name: 'workflow_dispatch', ref: 'refs/heads/main', workflow_ref: `${REPO}/.github/workflows/email-reconcile.yml@refs/heads/main`,
  nbf: NOW / 1000 - 10, exp: NOW / 1000 + 300,
};
function sign(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${part(claims)}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}
async function call(kit, claims, { body = { siteErrorToken: 'site-token' }, method, repository = REPO } = {}) {
  const res = makeRes();
  const fetch = async (url, options) => (url.includes('githubusercontent') ? { ok: true, status: 200, json: async () => JWKS } : kit.deps.fetch(url, options));
  await siteErrorsHandler({ ...kit.deps, fetch, repository })(makeReq({ body, method, token: claims && sign(claims) }), res);
  return res;
}

test('the workflow gets only attention and a time back', async () => {
  const kit = setup({ 'event-one': { open: 9, newInLastDay: 9, rows: [] } });
  const res = await call(kit, CLAIMS);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { attention: true, checkedAt: '2026-12-23T12:00:00.000Z' });
});

test('any other caller is refused before a site is asked', async () => {
  const kit = setup();
  for (const claims of [
    null, { ...CLAIMS, aud: 'eventrunner-site-errors' }, { ...CLAIMS, aud: 'eventrunner-email-reconcile' }, { ...CLAIMS, repository: 'someone/fork' },
    { ...CLAIMS, workflow_ref: `${REPO}/.github/workflows/other.yml@refs/heads/main` }, { ...CLAIMS, ref: 'refs/heads/feature' },
  ]) assert.equal((await call(kit, claims)).statusCode, 401);
  assert.equal((await call(kit, CLAIMS, { method: 'GET' })).statusCode, 405);
  assert.equal((await call(kit, CLAIMS, { repository: '' })).statusCode, 503);
  assert.equal((await call(kit, CLAIMS, { body: {} })).statusCode, 400);
  assert.equal(kit.calls.length, 0);
});
