'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { makeFakeDb, makeReq, makeRes } = require('./fakes.cjs');
const { reportCheckHandler } = require('./problemReportCheck.cjs');

const REPO = 'CenterCoopMedia/eventrunner';
const NOW = Date.parse('2026-12-01T12:00:00Z');
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWKS = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] };
const CLAIMS = {
  iss: 'https://token.actions.githubusercontent.com', aud: 'eventrunner-report-check', repository: REPO,
  event_name: 'workflow_dispatch', ref: 'refs/heads/main', workflow_ref: `${REPO}/.github/workflows/deploy-console.yml@refs/heads/main`,
  nbf: NOW / 1000 - 10, exp: NOW / 1000 + 300,
};
function sign(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg: 'RS256', kid: 'k1' })}.${part(claims)}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}
const SYNTHETIC = 'a'.repeat(32);
const REAL = 'b'.repeat(32);
const receipt = (extra) => ({
  category: 'bug', description: 'Synthetic check.', url: 'https://rehearsal.example/admin', reporterEmail: 'check@example.test',
  createdAt: new Date(NOW - 60000), expiresAt: new Date(NOW + 86400000), screenshotCount: 0, ...extra,
});

function setup() {
  const db = makeFakeDb({
    [`problem_report_receipts/${SYNTHETIC}`]: receipt({
      synthetic: true, operatorAlert: { state: 'sent', at: new Date(NOW) },
      reporterUpdates: { received: { state: 'sent', messageId: 'pm-r', at: new Date(NOW) } },
    }),
    [`problem_report_receipts/${REAL}`]: receipt({ reporterUpdates: { received: { state: 'sent', messageId: 'pm-x', at: new Date(NOW) } } }),
    'console_config/operators': { emails: ['ops@example.org', 'lead@example.org'] },
    'console_config/alerts': { agentEmails: ['agents@example.org', 'ops@example.org'] },
  });
  const outcomes = [];
  const suppressed = new Set();
  const mailer = {
    async sendReportOutcome(mail) { outcomes.push(mail); return { messageId: 'pm-o' }; },
    async isSuppressed(address) {
      if (suppressed.has('*')) throw new Error('Postmark answered the suppression lookup with HTTP 500');
      return suppressed.has(address);
    },
  };
  const call = async (body, claims = CLAIMS) => {
    const res = makeRes();
    await reportCheckHandler({
      db, mailer, now: () => NOW, log: { warn() {}, error() {} }, repository: REPO, fetch: async () => ({ ok: true, json: async () => JWKS }),
    })(makeReq({ token: sign(claims), body }), res);
    return res;
  };
  return { call, outcomes, suppressed };
}

test('the check reads and closes only a synthetic receipt, through the real outcome send', async () => {
  const { call, outcomes } = setup();
  let res = await call({ action: 'status', id: SYNTHETIC });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { received: { state: 'sent', messageId: 'pm-r' }, fixed: null, operatorAlert: { state: 'sent' } });

  res = await call({ action: 'close', id: SYNTHETIC });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { status: 'sent', messageId: 'pm-o' });
  assert.equal(outcomes[0].to, 'check@example.test');
  assert.equal(outcomes[0].outcome, 'fixed');
  assert.deepEqual((await call({ action: 'status', id: SYNTHETIC })).body.fixed, { state: 'sent', messageId: 'pm-o' });
  assert.deepEqual((await call({ action: 'close', id: SYNTHETIC })).body, { status: 'already', messageId: 'pm-o' });

  for (const id of [REAL, 'c'.repeat(32), '../x']) {
    assert.equal((await call({ action: 'status', id })).statusCode, 404, id);
    assert.equal((await call({ action: 'close', id })).statusCode, 404, id);
  }
  assert.equal(outcomes.length, 1, 'a real reporter is never emailed');
  assert.equal((await call({ action: 'other', id: SYNTHETIC })).statusCode, 400);
});

test('the check counts the operator addresses the provider suppresses and never names one', async () => {
  const { call, suppressed } = setup();
  let res = await call({ action: 'operators' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { operators: 2, addresses: 3, suppressed: 0 });
  suppressed.add('agents@example.org');
  assert.deepEqual((await call({ action: 'operators' })).body, { operators: 2, addresses: 3, suppressed: 1 });
  suppressed.add('*');
  res = await call({ action: 'operators' });
  assert.equal(res.statusCode, 503);
  assert.ok(!JSON.stringify(res.body).includes('@'));
});

test('the check takes only the deploy-console workflow token on main', async () => {
  const { call } = setup();
  for (const claims of [
    { ...CLAIMS, workflow_ref: `${REPO}/.github/workflows/email-reconcile.yml@refs/heads/main` },
    { ...CLAIMS, aud: 'eventrunner-email-reconcile' },
    { ...CLAIMS, event_name: 'schedule' },
  ]) {
    assert.equal((await call({ action: 'status', id: SYNTHETIC }, claims)).statusCode, 401);
  }
  assert.equal((await call({ action: 'status', id: SYNTHETIC }, { ...CLAIMS, event_name: 'push' })).statusCode, 200);
});
