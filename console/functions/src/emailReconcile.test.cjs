'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { makeFakeDb, makeReq, makeRes } = require('./fakes.cjs');
const { emailReconcileHandler, reconcileEmails } = require('./emailReconcile.cjs');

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

function setup(seed, { failAlert = false } = {}) {
  const db = makeFakeDb({ 'console_config/operators': { emails: ['ops@example.org'] }, ...seed });
  const alerts = [];
  const mailer = {
    async sendSubmissionAlert(mail) {
      if (failAlert) throw new Error('Postmark refused the submission alert email: HTTP 500');
      alerts.push(mail);
      return { messageId: `pm-alert-${alerts.length}` };
    },
  };
  const deps = { db, mailer, now: () => NOW, log: { warn() {}, error() {} }, publicUrl: 'https://console.example.test' };
  return { db, alerts, deps };
}

test('a receipt older than 10 minutes without a sent received email is one alerted miss', async () => {
  const { alerts, deps, db } = setup({
    [`problem_report_receipts/${id('a')}`]: receipt(30, { received: sent() }),
    [`problem_report_receipts/${id('b')}`]: receipt(30, { received: { state: 'failed', error: 'HTTP 422' } }),
    [`problem_report_receipts/${id('c')}`]: receipt(30),
    [`problem_report_receipts/${id('d')}`]: receipt(5),
    [`problem_report_receipts/${id('e')}`]: receipt(3 * 24 * 60),
  });
  const result = await reconcileEmails(deps, { closedIssues: [] });
  assert.deepEqual(result.misses.map((m) => [m.errorId, m.state]), [
    [`report-received:${id('b')}`, 'failed'],
    [`report-received:${id('c')}`, 'never attempted'],
  ]);
  assert.deepEqual(result.alerted, [`report-received:${id('b')}`, `report-received:${id('c')}`]);
  assert.deepEqual(result.unsent, []);
  assert.equal(alerts.length, 2);
  assert.equal(alerts[0].to, 'ops@example.org');
  assert.equal(alerts[0].message.errorId, `report-received:${id('b')}`);
  assert.deepEqual(alerts[0].message.fields, { record: `problem_report_receipts/${id('b')}` });
  assert.equal(alerts[0].message.url, `https://console.example.test/review/problem-reports?id=${id('b')}`);
  assert.deepEqual(db.read(`email_reconcile_alerts/report-received:${id('b')}`).messageIds, ['pm-alert-1']);

  const again = await reconcileEmails(deps, { closedIssues: [] });
  assert.equal(again.misses.length, 2, 'the miss is still listed');
  assert.deepEqual(again.alerted, [], 'and alerted only once');
  assert.equal(alerts.length, 2);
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
    [`report-outcome:${id('b')}:11`, 'failed'],
    [`report-outcome:${id('c')}:12`, 'never attempted'],
  ]);
  assert.deepEqual(result.skipped, [{ issue: 14, reason: 'no receipt to email' }, { issue: 15, reason: 'no receipt to email' }]);
  assert.equal(result.alerted.length, 2);
});

test('an alert that does not go out is not recorded, so the next run tries again', async () => {
  const seed = { [`problem_report_receipts/${id('b')}`]: receipt(30) };
  const failing = setup(seed, { failAlert: true });
  const first = await reconcileEmails(failing.deps, { closedIssues: [] });
  assert.deepEqual(first.alerted, []);
  assert.deepEqual(first.unsent, [`report-received:${id('b')}`]);
  assert.equal(failing.db.read(`email_reconcile_alerts/report-received:${id('b')}`), undefined);

  const noOperators = setup({ ...seed, 'console_config/operators': { emails: [] } });
  assert.deepEqual((await reconcileEmails(noOperators.deps, { closedIssues: [] })).unsent, [`report-received:${id('b')}`]);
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
