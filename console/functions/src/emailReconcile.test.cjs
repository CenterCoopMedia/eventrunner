'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { makeFakeDb, makeReq, makeRes } = require('./fakes.cjs');
const { emailReconcileHandler, reconcileEmails, startEmailReconcile } = require('./emailReconcile.cjs');

const REPO = 'CenterCoopMedia/eventrunner';
const NOW = Date.parse('2026-12-01T12:00:00Z');
const MIN = 60 * 1000;
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWKS = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] };
const CLAIMS = {
  iss: 'https://token.actions.githubusercontent.com',
  aud: 'eventrunner-email-reconcile',
  repository: REPO,
  event_name: 'schedule',
  ref: 'refs/heads/main',
  workflow_ref: `${REPO}/.github/workflows/email-reconcile.yml@refs/heads/main`,
  nbf: NOW / 1000 - 10,
  exp: NOW / 1000 + 300,
};

function sign(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${part(claims)}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}

const id = (c) => c.repeat(32);
function receipt(ageMinutes, reporterUpdates = {}) {
  return {
    category: 'bug', description: 'Broken.', url: 'https://x.example/p', project: 'event-demo', reporterEmail: 'pat@example.org',
    createdAt: new Date(NOW - ageMinutes * MIN), expiresAt: new Date(NOW + 86400000), screenshotCount: 0, reporterUpdates,
  };
}
const sent = (extra = {}) => ({ state: 'sent', messageId: 'pm-x', at: new Date(NOW - 60 * MIN), ...extra });
const closeOf = (c, issue, minutesAgo, reason = 'completed') => ({
  issue, reason, closedAt: new Date(NOW - minutesAgo * MIN).toISOString(), body: `<!-- eventrunner-report:er_${id(c)} -->\n\nReported`,
});

// Live runs need a cursor; a run 20 minutes ago left nothing owed, so runs look back two days.
const CURSOR_SEED = { 'email_reconcile_state/cursor': { checkedThrough: new Date(NOW - 20 * MIN) } };

function setup(seed, { failAlert = false, cursor = true } = {}) {
  const db = makeFakeDb({ 'console_config/operators': { emails: ['ops@example.org'] }, ...(cursor ? CURSOR_SEED : {}), ...seed });
  const alerts = [];
  const mailer = {
    async sendSubmissionAlert(mail) {
      if (failAlert === true || failAlert === mail.to) throw new Error('Postmark refused the submission alert email: HTTP 500');
      alerts.push(mail);
      return { messageId: `pm-alert-${alerts.length}` };
    },
  };
  const deps = { db, mailer, now: () => NOW, log: { warn() {}, error() {} } };
  return { db, alerts, deps };
}

test('a receipt older than 10 minutes without a sent received email is one alerted miss', async () => {
  const { alerts, deps, db } = setup({
    [`problem_report_receipts/${id('a')}`]: receipt(30, { received: sent() }),
    [`problem_report_receipts/${id('b')}`]: receipt(30, { received: { state: 'failed', error: 'HTTP 422' } }),
    [`problem_report_receipts/${id('c')}`]: receipt(30),
    [`problem_report_receipts/${id('d')}`]: receipt(5),
    [`problem_report_receipts/${id('e')}`]: receipt(3 * 24 * 60),
    // A run 20 minutes ago left nothing owed, so this run looks back two days.
    'email_reconcile_state/cursor': { checkedThrough: new Date(NOW - 20 * MIN) },
  });
  const result = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual(result.misses.map((m) => [m.errorId, m.state]), [
    [`report-received:${id('b')}`, 'failed'],
    [`report-received:${id('c')}`, 'never attempted'],
  ]);
  assert.deepEqual(result.alerted, [`report-received:${id('b')}`, `report-received:${id('c')}`]);
  assert.deepEqual(result.unsent, []);
  assert.equal(alerts.length, 1, 'one digest for both misses');
  assert.equal(alerts[0].to, 'ops@example.org');
  assert.equal(alerts[0].message.title, '2 emails did not go out');
  assert.equal(alerts[0].message.summary, 'No accepted email 10 minutes after the record: 2 report received.');
  assert.deepEqual(alerts[0].message.fields, {
    [`report-received:${id('b')}`]: 'report received (failed)',
    [`report-received:${id('c')}`]: 'report received (never attempted)',
  });
  assert.ok(!JSON.stringify(alerts[0].message).includes('pat@example.org'), 'no reporter contact details');
  const stored = db.read(`email_reconcile_alerts/report-received:${id('b')}`);
  assert.deepEqual(stored.sentTo, { 'ops@example.org': 'pm-alert-1' });
  assert.equal(stored.pending, false);

  const again = await reconcileEmails(deps, { closedIssues: [] });
  assert.equal(again.misses.length, 2, 'the miss is still listed');
  assert.deepEqual(again.alerted, [], 'and alerted only once');
  assert.equal(alerts.length, 1);
});

test('a closed report issue needs a sent outcome email for its close reason', async () => {
  const { deps } = setup({
    [`problem_report_receipts/${id('a')}`]: receipt(3000, { received: sent(), fixed: sent({ issue: 10 }) }),
    [`problem_report_receipts/${id('b')}`]: receipt(3000, { received: sent(), fixed: { state: 'failed', issue: 11 } }),
    [`problem_report_receipts/${id('c')}`]: receipt(3000, { received: sent(), fixed: sent({ issue: 12 }) }),
    [`problem_report_receipts/${id('d')}`]: { ...receipt(3000, { received: sent() }), expiresAt: new Date(NOW - 60 * MIN) },
  });
  const result = await reconcileEmails(deps, {
    closedIssues: [
      closeOf('a', 10, 30),
      closeOf('b', 11, 30),
      closeOf('c', 12, 30, 'not_planned'),
      closeOf('c', 13, 5),
      closeOf('d', 14, 30),
      closeOf('f', 15, 30),
      closeOf('a', 16, 30, null),
      { ...closeOf('a', 17, 30), body: `Copied <!-- eventrunner-report:er_${id('a')} -->` },
    ],
  });
  assert.deepEqual(result.misses.map((m) => [m.errorId, m.state]), [
    [`report-outcome:${id('b')}:fixed:11`, 'failed'],
    [`report-outcome:${id('c')}:closed:12`, 'never attempted'],
  ]);
  assert.deepEqual(result.skipped, [{ issue: 14, reason: 'no receipt to email' }, { issue: 15, reason: 'no receipt to email' }]);
  assert.equal(result.alerted.length, 2);
});

test('an alert that does not go out stays pending, so the next run tries again', async () => {
  const seed = { [`problem_report_receipts/${id('b')}`]: receipt(30) };
  const failing = setup(seed, { failAlert: true });
  const first = await reconcileEmails(failing.deps, { closedIssues: [] });
  assert.deepEqual(first.alerted, []);
  assert.deepEqual(first.unsent, [`report-received:${id('b')}`]);
  const stored = failing.db.read(`email_reconcile_alerts/report-received:${id('b')}`);
  assert.deepEqual([stored.pending, stored.sentTo], [true, {}]);

  const noOperators = setup({ ...seed, 'console_config/operators': { emails: [] } });
  assert.deepEqual((await reconcileEmails(noOperators.deps, { closedIssues: [] })).unsent, [`report-received:${id('b')}`]);
});

test('an operator whose alert failed is retried until every operator has one, after the window too', async () => {
  const seed = {
    [`problem_report_receipts/${id('b')}`]: receipt(30),
    'console_config/operators': { emails: ['ops@example.org', 'lead@example.org'] },
  };
  const first = setup(seed, { failAlert: 'lead@example.org' });
  const run1 = await reconcileEmails(first.deps, { closedIssues: [] });
  assert.deepEqual([run1.alerted, run1.unsent], [[`report-received:${id('b')}`], [`report-received:${id('b')}`]]);
  assert.deepEqual(first.alerts.map((a) => a.to), ['ops@example.org']);

  // Three days later the receipt is outside the window, and the provider works again.
  const later = { ...first.deps, now: () => NOW + 3 * 24 * 60 * MIN };
  const alerts = [];
  later.mailer = { async sendSubmissionAlert(mail) { alerts.push(mail.to); return { messageId: 'pm-late' }; } };
  const run2 = await reconcileEmails(later, { closedIssues: [] });
  assert.deepEqual(alerts, ['lead@example.org'], 'only the operator still owed an alert gets one');
  assert.deepEqual([run2.alerted, run2.unsent], [[`report-received:${id('b')}`], []]);
  assert.deepEqual(run2.misses.map((m) => m.errorId), [`report-received:${id('b')}`]);
  const run3 = await reconcileEmails(later, { closedIssues: [] });
  assert.deepEqual([run3.misses, run3.alerted, run3.unsent], [[], [], []]);
});

test('every close the workflow sends is checked, however many there are', async () => {
  const seed = {};
  const closes = [];
  for (let i = 0; i < 250; i += 1) {
    const rid = i.toString(16).padStart(32, '0');
    seed[`problem_report_receipts/${rid}`] = receipt(3000, { received: sent(), ...(i === 249 ? {} : { fixed: sent({ issue: i + 1 }) }) });
    closes.push({ issue: i + 1, reason: 'completed', closedAt: new Date(NOW - 30 * MIN).toISOString(), body: `<!-- eventrunner-report:er_${rid} -->` });
  }
  const { deps } = setup(seed);
  const result = await reconcileEmails(deps, { closedIssues: closes });
  assert.deepEqual(result.misses.map((m) => m.errorId), [`report-outcome:${(249).toString(16).padStart(32, '0')}:fixed:250`]);
});

test('the endpoint takes only the email-reconcile workflow token on main, from a schedule or a manual run', async () => {
  const { deps, alerts } = setup({ [`problem_report_receipts/${id('b')}`]: receipt(30) });
  const fetch = async () => ({ ok: true, json: async () => JWKS });
  const call = async (claims, method = 'POST') => {
    const res = makeRes();
    await emailReconcileHandler({ ...deps, fetch, repository: REPO })(makeReq({ method, token: sign(claims), body: { closedIssues: [] } }), res);
    return res;
  };
  for (const claims of [
    { ...CLAIMS, workflow_ref: `${REPO}/.github/workflows/report-outcome.yml@refs/heads/main` },
    { ...CLAIMS, aud: 'eventrunner-report-outcome' },
    { ...CLAIMS, event_name: 'issues' },
    { ...CLAIMS, ref: 'refs/heads/feature', workflow_ref: `${REPO}/.github/workflows/email-reconcile.yml@refs/heads/feature` },
  ]) {
    assert.equal((await call(claims)).statusCode, 401);
  }
  assert.equal(alerts.length, 0);
  assert.equal((await call(CLAIMS, 'GET')).statusCode, 405);
  const res = await call({ ...CLAIMS, event_name: 'workflow_dispatch' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.alerted, [`report-received:${id('b')}`]);
});

test('every miss is stored before alerts go out, and a slow run leaves the other operators pending for the next', async () => {
  const seed = { 'console_config/operators': { emails: ['ops@example.org', 'lead@example.org'] } };
  for (const c of ['a', 'b', 'c']) seed[`problem_report_receipts/${id(c)}`] = receipt(30);
  const { db, deps } = setup(seed);
  let clock = NOW;
  const sent = [];
  const slow = {
    ...deps,
    now: () => clock,
    mailer: { async sendSubmissionAlert({ to }) { sent.push(to); clock += 61 * 1000; return { messageId: 'pm-slow' }; } },
  };
  const first = await reconcileEmails(slow, { closedIssues: [] });
  assert.deepEqual(sent, ['ops@example.org'], 'the budget stops after the first slow digest');
  assert.equal(first.alerted.length, 3);
  assert.equal(first.unsent.length, 3, 'still owed to the second operator');
  for (const c of ['a', 'b', 'c']) assert.ok(db.read(`email_reconcile_alerts/report-received:${id(c)}`), `${c} is stored`);

  clock = NOW;
  const second = await reconcileEmails(slow, { closedIssues: [] });
  assert.deepEqual(sent, ['ops@example.org', 'lead@example.org'], 'only the operator still owed gets the next digest');
  assert.deepEqual(second.unsent, []);
});

test('the alert budget also stops between the operators of one miss', async () => {
  const { db, deps } = setup({
    [`problem_report_receipts/${id('a')}`]: receipt(30),
    'console_config/operators': { emails: ['ops@example.org', 'lead@example.org'] },
  });
  let clock = NOW;
  const sentTo = [];
  const slow = { ...deps, now: () => clock, mailer: { async sendSubmissionAlert(mail) { sentTo.push(mail.to); clock += 61 * 1000; return { messageId: 'pm' }; } } };
  const result = await reconcileEmails(slow, { closedIssues: [] });
  assert.deepEqual(sentTo, ['ops@example.org'], 'the second operator waits for the next run');
  assert.deepEqual([result.alerted, result.unsent], [[`report-received:${id('a')}`], [`report-received:${id('a')}`]]);
  assert.deepEqual(db.read(`email_reconcile_alerts/report-received:${id('a')}`).sentTo, { 'ops@example.org': 'pm' });
});

test('one deadline from the start of the run covers discovery and alerts', async () => {
  const seed = {};
  for (const c of ['a', 'b']) seed[`problem_report_receipts/${id(c)}`] = receipt(30);
  const { db, deps, alerts } = setup(seed);
  let clock = NOW;
  // Discovery itself takes past the deadline: nothing is alerted, and both misses are owed.
  const slowDb = { ...db, collection: (name) => {
    const ref = db.collection(name);
    if (name !== 'problem_report_receipts') return ref;
    return {
      ...ref,
      where: (...args) => ({
        get: () => ref.where(...args).get(),
        where: (...more) => ({ get: async () => { clock += 61 * 1000; return ref.where(...args).where(...more).get(); } }),
      }),
    };
  } };
  const result = await reconcileEmails({ ...deps, db: slowDb, now: () => clock }, { closedIssues: [] });
  assert.equal(alerts.length, 0);
  assert.deepEqual(result.alerted, []);
  assert.deepEqual(result.unsent.sort(), [`report-received:${id('a')}`, `report-received:${id('b')}`]);
});

test('an outcome email attempted and not sent is a miss even after its issue is reopened, one alert per outcome', async () => {
  const failed = (issue, minutesAgo) => ({ state: 'failed', issue, reason: 'completed', at: new Date(NOW - minutesAgo * MIN) });
  const { db, deps, alerts } = setup({
    [`problem_report_receipts/${id('a')}`]: receipt(3000, { received: sent(), fixed: failed(20, 30) }),
    [`problem_report_receipts/${id('b')}`]: receipt(3000, { received: sent(), fixed: failed(21, 5) }),
  });
  const first = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual(first.misses.map((m) => [m.errorId, m.state]), [[`report-outcome:${id('a')}:fixed:20`, 'failed']], 'the issue is no longer in the closed list');
  assert.equal(alerts.length, 1);

  // Reopened, then closed as not planned, and that email fails too: a second, separate alert.
  const ref = db.collection('problem_report_receipts').doc(id('a'));
  const data = (await ref.get()).data();
  await ref.set({ ...data, reporterUpdates: { ...data.reporterUpdates, closed: { state: 'failed', issue: 20, reason: 'not_planned', at: new Date(NOW - 30 * MIN) } } });
  const second = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual(second.alerted, [`report-outcome:${id('a')}:closed:20`]);
  assert.equal(alerts.length, 2);
});

test('the Console asks every known client site for unconfirmed orders and alerts each once', async () => {
  const { deps, alerts } = setup({
    'applications/app-1': { status: 'ready' },
    'console_builds/app-1': { state: 'done', resources: { projectId: 'er-built-site', region: 'europe-west1' } },
    'applications/app-2': { status: 'draft' },
    'console_builds/app-2': { resources: { projectId: 'er-draft-site' } },
    'applications/app-3': { status: 'building' },
    'console_builds/app-3': { state: 'running', resources: { projectId: 'er-building-site' } },
  });
  const calls = [];
  const answers = {
    'er-built-site': { ok: true, status: 200, json: async () => ({ misses: [{ orderId: 'order_1', state: 'needs attention' }, { orderId: '../x' }] }) },
    'er-old-site': { ok: false, status: 404, json: async () => ({}) },
  };
  const fetch = async (url, init) => {
    calls.push([url, init.headers.Authorization]);
    return answers[/^https:\/\/[a-z0-9-]+?-(er-[a-z0-9-]+)\.cloudfunctions\.net\/orderEmailCheck$/.exec(url)[1]];
  };
  const run = () => reconcileEmails({ ...deps, fetch, extraProjects: ['er-old-site'] }, { closedIssues: [], orderCheckToken: 'oidc-orders' });
  const result = await run();
  assert.deepEqual(calls.map(([url]) => url).sort(), [
    'https://europe-west1-er-built-site.cloudfunctions.net/orderEmailCheck',
    'https://us-central1-er-old-site.cloudfunctions.net/orderEmailCheck',
  ]);
  assert.ok(calls.every(([, auth]) => auth === 'Bearer oidc-orders'));
  assert.deepEqual(result.misses.map((m) => [m.errorId, m.record, m.state]), [
    ['order-confirmation:er-built-site:order_1', 'er-built-site/ticket_orders/order_1', 'needs attention'],
    ['order-check:er-old-site', 'er-old-site/orderEmailCheck', 'the site did not answer (HTTP 404)'],
  ]);
  assert.deepEqual(result.alerted, ['order-confirmation:er-built-site:order_1', 'order-check:er-old-site']);
  assert.equal(alerts[0].message.url, undefined);
  assert.deepEqual((await run()).alerted, [], 'each is alerted once');

  // The old site answers again, which re-arms its alert for a later outage.
  answers['er-old-site'] = { ok: true, status: 200, json: async () => ({ misses: [] }) };
  assert.deepEqual((await run()).misses.map((m) => m.errorId), ['order-confirmation:er-built-site:order_1']);
  answers['er-old-site'] = { ok: false, status: 500, json: async () => ({}) };
  assert.deepEqual((await run()).alerted, ['order-check:er-old-site']);

  const noToken = await reconcileEmails({ ...deps, fetch, extraProjects: [] }, { closedIssues: [] });
  assert.deepEqual(noToken.misses.map((m) => m.state), ['the site did not answer (the workflow sent no order check token)']);
});

test('a site in skipOrderCheck is not asked, and every other site still is', async () => {
  const { deps } = setup({
    'console_config/alerts': { skipOrderCheck: ['er-retired-site'] },
    'applications/app-1': { status: 'ready' },
    'console_builds/app-1': { state: 'done', resources: { projectId: 'er-retired-site' } },
    'applications/app-2': { status: 'ready' },
    'console_builds/app-2': { state: 'done', resources: { projectId: 'er-live-site' } },
  });
  const urls = [];
  const fetch = async (url) => { urls.push(url); return { ok: false, status: 404 }; };
  const result = await reconcileEmails({ ...deps, fetch }, { closedIssues: [], orderCheckToken: 't' });
  assert.deepEqual(urls, ['https://us-central1-er-live-site.cloudfunctions.net/orderEmailCheck']);
  assert.deepEqual(result.alerted, ['order-check:er-live-site'], 'a 404 from another site is still a miss');
});

test('with agentEmails set the digest goes to those addresses and to no operator', async () => {
  const { db, deps, alerts } = setup({
    'console_config/alerts': { agentEmails: ['Agents@example.org'] },
    [`problem_report_receipts/${id('b')}`]: receipt(30),
  });
  const result = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual(alerts.map((mail) => mail.to), ['agents@example.org']);
  assert.deepEqual(result.unsent, []);
  assert.equal(db.read(`email_reconcile_alerts/report-received:${id('b')}`).pending, false, 'nothing is owed to the operators');
});

test('a pending alert that every current recipient already has is settled without another email', async () => {
  const errorId = 'order-check:er-old-site';
  const { db, deps, alerts } = setup({
    'console_config/alerts': { agentEmails: ['agents@example.org'] },
    [`email_reconcile_alerts/${errorId}`]: {
      errorId, pending: true, sentTo: { 'agents@example.org': 'pm-1' }, triedAt: new Date(NOW - 20 * MIN),
      miss: { errorId, email: 'ticket order confirmation check', record: 'er-old-site/orderEmailCheck', state: 'the site did not answer (HTTP 500)' },
    },
  });
  const result = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual([alerts.length, result.alerted, result.unsent], [0, [], []]);
  assert.equal(db.read(`email_reconcile_alerts/${errorId}`).pending, false);

  // The site answers in the run that would settle it, then fails again in the next run.
  await db.doc(`email_reconcile_alerts/${errorId}`).update({ pending: true });
  const run = (ok) => reconcileEmails({
    ...deps, extraProjects: ['er-old-site'], fetch: async () => ({ ok, status: ok ? 200 : 500, json: async () => ({ misses: [] }) }),
  }, { closedIssues: [], orderCheckToken: 't' });
  assert.deepEqual((await run(true)).alerted, []);
  assert.equal(db.read(`email_reconcile_alerts/${errorId}`), undefined);
  assert.deepEqual((await run(false)).alerted, [errorId], 'the later outage alerts');
});

test('a site that answers again keeps an outage alert still owed to an operator', async () => {
  const errorId = 'order-check:er-old-site';
  const { db, deps, alerts } = setup({
    [`email_reconcile_alerts/${errorId}`]: {
      errorId, pending: true, sentTo: {}, triedAt: null,
      miss: { errorId, email: 'ticket order confirmation check', record: 'er-old-site/orderEmailCheck', state: 'the site did not answer (HTTP 500)' },
    },
  });
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ misses: [] }) });
  const result = await reconcileEmails({ ...deps, fetch, extraProjects: ['er-old-site'] }, { closedIssues: [], orderCheckToken: 't' });
  assert.deepEqual(result.alerted, [errorId], 'the owed alert still goes out');
  assert.equal(alerts.length, 1);
  assert.equal(db.read(`email_reconcile_alerts/${errorId}`).pending, false);
  await reconcileEmails({ ...deps, fetch, extraProjects: ['er-old-site'] }, { closedIssues: [], orderCheckToken: 't' });
  assert.equal(db.read(`email_reconcile_alerts/${errorId}`), undefined, 'a delivered outage alert is cleared on the next answer');
});

test('without a cursor every run is a dry run, and startFrom starts live runs from that time', async () => {
  const seed = { [`problem_report_receipts/${id('e')}`]: receipt(3 * 24 * 60), [`problem_report_receipts/${id('f')}`]: receipt(6 * 24 * 60) };
  const { deps, db, alerts } = setup(seed, { cursor: false });
  const dry = await reconcileEmails(deps, { closedIssues: [closeOf('e', 40, 3 * 24 * 60)] });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.noCursor, true);
  assert.equal(dry.since, new Date(NOW - 30 * 24 * 60 * MIN).toISOString(), 'the dry run shows every receipt still kept');
  assert.deepEqual(dry.wouldAlert, [`report-received:${id('e')}`, `report-received:${id('f')}`, `report-outcome:${id('e')}:fixed:40`]);
  assert.deepEqual([alerts.length, db.read('email_reconcile_state/cursor')], [0, undefined]);

  for (const bad of ['not a time', new Date(NOW + MIN).toISOString(), new Date(NOW - 31 * 24 * 60 * MIN).toISOString()]) {
    assert.equal((await reconcileEmails(deps, { closedIssues: [], startFrom: bad })).noCursor, true, bad);
  }
  const live = await reconcileEmails(deps, { closedIssues: [closeOf('e', 40, 3 * 24 * 60)], startFrom: new Date(NOW - 4 * 24 * 60 * MIN).toISOString() });
  assert.equal(live.dryRun, undefined);
  assert.deepEqual(live.misses.map((m) => m.errorId), [`report-received:${id('e')}`, `report-outcome:${id('e')}:fixed:40`], 'six days back is before startFrom');
  assert.equal(alerts.length, 1);
  assert.equal(db.read('email_reconcile_state/cursor').checkedThrough.getTime(), NOW - 10 * MIN, 'a clean live run moves the cursor');

  const later = await reconcileEmails(deps, { closedIssues: [], startFrom: new Date(NOW - 20 * 24 * 60 * MIN).toISOString() });
  // Three days back is outside the two-day window; a 20-day startFrom would have listed it.
  assert.deepEqual(later.misses, [], 'startFrom is ignored once a cursor exists');
  assert.equal(db.read('email_reconcile_state/cursor').checkedThrough.getTime(), NOW - 10 * MIN);
});

test('one digest lists at most 50 misses by errorId and says how many more', async () => {
  const seed = {};
  for (let i = 0; i < 60; i += 1) seed[`problem_report_receipts/${i.toString(16).padStart(32, '0')}`] = receipt(30);
  const { deps, alerts } = setup(seed);
  const result = await reconcileEmails(deps, { closedIssues: [] });
  assert.equal(result.alerted.length, 60);
  assert.equal(alerts.length, 1);
  assert.equal(Object.keys(alerts[0].message.fields).length, 51);
  assert.equal(alerts[0].message.fields.more, '10 more; the email-reconcile run lists every errorId');
});

test('after runs that never started, the next run checks back to the last clean run, without repeating an alert', async () => {
  const { deps, alerts } = setup({
    [`problem_report_receipts/${id('a')}`]: receipt(4 * 24 * 60),
    [`problem_report_receipts/${id('b')}`]: receipt(6 * 24 * 60),
    'email_reconcile_state/cursor': { checkedThrough: new Date(NOW - 5 * 24 * 60 * MIN) },
    [`email_reconcile_alerts/report-received:${id('a')}`]: {
      errorId: `report-received:${id('a')}`, miss: { errorId: `report-received:${id('a')}` }, sentTo: { 'ops@example.org': 'pm-old' }, pending: false,
    },
  });
  const result = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual(result.misses.map((m) => m.errorId), [`report-received:${id('a')}`], 'four days back is checked; six is before the cursor');
  assert.deepEqual([result.alerted, alerts.length], [[], 0], 'an alert already sent is not sent again');
});

test('a run that leaves an alert owed keeps the cursor, so the next run checks the same window', async () => {
  const cursor = { checkedThrough: new Date(NOW - 5 * 24 * 60 * MIN) };
  const { deps, db } = setup({ [`problem_report_receipts/${id('b')}`]: receipt(30), 'email_reconcile_state/cursor': cursor }, { failAlert: true });
  assert.deepEqual((await reconcileEmails(deps, { closedIssues: [] })).unsent, [`report-received:${id('b')}`]);
  assert.equal(db.read('email_reconcile_state/cursor').checkedThrough.getTime(), cursor.checkedThrough.getTime());
});

test('a dry run lists the misses that would alert and changes nothing', async () => {
  const { deps, db, alerts } = setup({
    [`problem_report_receipts/${id('a')}`]: receipt(3 * 24 * 60),
    [`problem_report_receipts/${id('b')}`]: receipt(30),
    // A dry run with a cursor at the start of the receipt TTL.
    'email_reconcile_state/cursor': { checkedThrough: new Date(NOW - 30 * 24 * 60 * MIN) },
    [`email_reconcile_alerts/report-received:${id('a')}`]: {
      errorId: `report-received:${id('a')}`, miss: { errorId: `report-received:${id('a')}` }, sentTo: { 'ops@example.org': 'pm-old' }, pending: false,
    },
    // Owed from an earlier run although no longer found: a normal run retries it.
    'email_reconcile_alerts/order-check:event-gone': {
      errorId: 'order-check:event-gone', miss: { errorId: 'order-check:event-gone', email: 'ticket order confirmation check' }, sentTo: {}, pending: true,
    },
  });
  const result = await reconcileEmails(deps, { closedIssues: [], dryRun: true });
  assert.equal(result.dryRun, true);
  assert.equal(result.since, new Date(NOW - 30 * 24 * 60 * MIN).toISOString());
  assert.deepEqual(result.misses.map((m) => m.errorId), ['order-check:event-gone', `report-received:${id('a')}`, `report-received:${id('b')}`]);
  assert.deepEqual(result.wouldAlert, ['order-check:event-gone', `report-received:${id('b')}`]);
  assert.equal(alerts.length, 0);
  assert.equal(db.read(`email_reconcile_alerts/report-received:${id('b')}`), undefined);
  assert.equal(db.read('email_reconcile_state/cursor').checkedThrough.getTime(), NOW - 30 * 24 * 60 * MIN, 'the cursor is unchanged');
});

test('each operator digest is recorded before the next is sent', async () => {
  const seed = { 'console_config/operators': { emails: ['ops@example.org', 'lead@example.org'] }, [`problem_report_receipts/${id('b')}`]: receipt(30) };
  const { db, deps } = setup(seed);
  const seenAtSecond = [];
  deps.mailer = {
    async sendSubmissionAlert({ to }) {
      if (to === 'lead@example.org') seenAtSecond.push(db.read(`email_reconcile_alerts/report-received:${id('b')}`).sentTo);
      return { messageId: `pm-${to}` };
    },
  };
  const result = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual(seenAtSecond, [{ 'ops@example.org': 'pm-ops@example.org' }], 'the first digest is recorded before the second is sent');
  assert.deepEqual(result.unsent, []);
  assert.equal(db.read(`email_reconcile_alerts/report-received:${id('b')}`).pending, false);
});

test('a recent startFrom stays the floor on later runs, for receipts and older outcome attempts', async () => {
  const seed = {
    [`problem_report_receipts/${id('a')}`]: receipt(24 * 60),
    [`problem_report_receipts/${id('b')}`]: receipt(5 * 24 * 60, { received: sent(), fixed: { state: 'failed', issue: 9, at: new Date(NOW - 2 * 60 * MIN) } }),
    [`problem_report_receipts/${id('c')}`]: receipt(30),
  };
  const { deps, db } = setup(seed, { cursor: false });
  const first = await reconcileEmails(deps, { closedIssues: [], startFrom: new Date(NOW - 60 * MIN).toISOString() });
  assert.deepEqual(first.misses.map((m) => m.errorId), [`report-received:${id('c')}`], 'a day-old receipt and an earlier attempt are before the start');
  assert.equal(db.read('email_reconcile_state/cursor').from.getTime(), NOW - 60 * MIN);
  const next = await reconcileEmails({ ...deps, now: () => NOW + 30 * MIN }, { closedIssues: [] });
  assert.deepEqual(next.misses.map((m) => m.errorId), [`report-received:${id('c')}`]);
  assert.equal(db.read('email_reconcile_state/cursor').from.getTime(), NOW - 60 * MIN, 'later runs keep the floor');
});

test('a digest whose write fails fails the run and goes out again next run (at least once)', async () => {
  const { db, deps, alerts } = setup({ [`problem_report_receipts/${id('b')}`]: receipt(30) });
  const realBatch = db.batch.bind(db);
  db.batch = () => {
    const batch = realBatch();
    batch.commit = async () => { throw new Error('Firestore unavailable'); };
    return batch;
  };
  await assert.rejects(reconcileEmails(deps, { closedIssues: [] }), /Firestore unavailable/);
  assert.equal(alerts.length, 1);
  db.batch = realBatch;
  const again = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual([alerts.length, again.unsent], [2, []], 'the same digest is sent again and recorded');
});

test('a digest covers at most 400 misses and says how many go in the next one', async () => {
  const seed = {};
  for (let i = 0; i < 410; i += 1) seed[`problem_report_receipts/${i.toString(16).padStart(32, '0')}`] = receipt(30);
  const { deps, alerts } = setup(seed);
  const first = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual([first.alerted.length, first.unsent.length], [400, 10]);
  assert.match(alerts[0].message.summary, / 10 more owed misses go in the next digest\.$/);
  const second = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual([second.alerted.length, second.unsent.length, alerts.length], [10, 0, 2]);
});

test('a start asks for the closes since the last clean run, and for every close once a day', async () => {
  const { deps, db } = setup({});
  const asked = [];
  const start = (at) => startEmailReconcile({ db, now: () => at, dispatchWorkflow: async (...args) => { asked.push(args); } });
  await start(NOW);
  await reconcileEmails(deps, { closedIssues: [] });
  await start(NOW + 10 * MIN);
  // A run that read only the later closes moves the cursor and is not the daily one.
  const later = new Date(NOW - 10 * MIN).toISOString();
  await reconcileEmails({ ...deps, now: () => NOW + 10 * MIN }, { closedIssues: [], closesSince: later });
  await start(NOW + 20 * MIN);
  await start(NOW + 24 * 60 * MIN);
  assert.deepEqual(asked, [
    ['emailReconcile', undefined], ['emailReconcile', later], ['emailReconcile', new Date(NOW).toISOString()], ['emailReconcile', undefined],
  ]);
});

test('a run that leaves an alert owed does not move the start of the next read', async () => {
  const { deps, db } = setup({
    [`problem_report_receipts/${id('b')}`]: receipt(30),
    'email_reconcile_state/cursor': { checkedThrough: new Date(NOW - 20 * MIN), allClosesAt: new Date(NOW - 60 * MIN) },
  }, { failAlert: true });
  const closesSince = new Date(NOW - 20 * MIN).toISOString();
  await reconcileEmails(deps, { closedIssues: [], closesSince });
  const asked = [];
  await startEmailReconcile({ db, now: () => NOW, dispatchWorkflow: async (name, since) => { asked.push(since); } });
  assert.deepEqual(asked, [closesSince]);
});
