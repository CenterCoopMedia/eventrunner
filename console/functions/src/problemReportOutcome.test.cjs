'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { makeFakeDb, makeReq, makeRes } = require('./fakes.cjs');
const { reporterNote, reportOutcomeHandler } = require('./problemReportOutcome.cjs');
const { reportOutcomeMessage } = require('./mailer.cjs');

const REPO = 'CenterCoopMedia/eventrunner';
const NOW = Date.parse('2026-12-01T12:00:00Z');
const ID = 'a'.repeat(32);
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWKS = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] };

// Claims as GitHub issues them for this workflow on an issues event.
const GOOD_CLAIMS = {
  iss: 'https://token.actions.githubusercontent.com',
  aud: 'eventrunner-report-outcome',
  repository: REPO,
  event_name: 'issues',
  ref: 'refs/heads/main',
  workflow_ref: `${REPO}/.github/workflows/report-outcome.yml@refs/heads/main`,
  nbf: NOW / 1000 - 10,
  exp: NOW / 1000 + 300,
};

function sign(claims, key = privateKey, kid = 'k1') {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg: 'RS256', kid, typ: 'JWT' })}.${part(claims)}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), key).toString('base64url')}`;
}

function receipt(overrides = {}) {
  return {
    category: 'bug',
    description: 'The ticket page shows the wrong time\nMore detail here.',
    url: 'https://example.org/admin/tickets',
    project: 'demo-site',
    reporterEmail: 'reporter@example.org',
    createdAt: new Date(NOW - 86400000),
    expiresAt: new Date(NOW + 86400000),
    screenshotCount: 0,
    ...overrides,
  };
}

function setup({ seed = { [`problem_report_receipts/${ID}`]: receipt() }, fail = false } = {}) {
  const db = makeFakeDb(seed);
  const sent = [];
  const mailer = {
    async sendReportOutcome(update) {
      if (fail) throw new Error('Postmark refused the report outcome email: HTTP 422');
      sent.push(update);
      return { messageId: `pm-${sent.length}` };
    },
  };
  const fetch = async (url) => {
    assert.equal(url, 'https://token.actions.githubusercontent.com/.well-known/jwks');
    return { ok: true, json: async () => JWKS };
  };
  const log = { warn() {}, error() {}, info() {} };
  const call = async (body, token = sign(GOOD_CLAIMS)) => {
    const res = makeRes();
    await reportOutcomeHandler({ db, mailer, fetch, now: () => NOW, log, repository: REPO })(makeReq({ body, token }), res);
    return res;
  };
  const stored = async () => (await db.collection('problem_report_receipts').doc(ID).get()).data();
  return { call, sent, stored };
}

const close = (overrides = {}) => ({
  issue: 42,
  reason: 'completed',
  permission: 'write',
  body: `<!-- eventrunner-report:er_${ID} -->\n\nReported by a signed-in Event Runner user`,
  comment: '',
  ...overrides,
});

test('a completed close emails the reporter once and records it on the receipt', async () => {
  const { call, sent, stored } = setup();
  const res = await call(close());
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { status: 'sent', messageId: 'pm-1' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'reporter@example.org');
  assert.equal(sent[0].outcome, 'fixed');
  const update = (await stored()).reporterUpdates.fixed;
  assert.equal(update.issue, 42);
  assert.equal(update.state, 'sent');
  assert.equal(update.messageId, 'pm-1');

  const again = await call(close());
  assert.equal(again.statusCode, 200);
  assert.deepEqual(again.body, { status: 'already', messageId: 'pm-1' });
  assert.equal(sent.length, 1, 'a second close event sends nothing');
});

test('not planned and duplicate share one outcome, separate from fixed', async () => {
  const { call, sent, stored } = setup();
  assert.deepEqual((await call(close({ reason: 'duplicate' }))).body, { status: 'sent', messageId: 'pm-1' });
  assert.deepEqual((await call(close({ reason: 'not_planned' }))).body, { status: 'already', messageId: 'pm-1' });
  assert.equal(sent[0].outcome, 'closed');
  assert.equal(sent[0].duplicate, true);
  assert.deepEqual((await call(close())).body, { status: 'sent', messageId: 'pm-2' }, 'reopened and fixed later still tells them');
  assert.deepEqual(Object.keys((await stored()).reporterUpdates).sort(), ['closed', 'fixed']);
});

test('the token must come from the report-outcome workflow on main in this repository', async () => {
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const tokens = {
    missing: '',
    'wrong key': sign(GOOD_CLAIMS, other),
    'unknown key id': sign(GOOD_CLAIMS, privateKey, 'k2'),
    'other repository': sign({ ...GOOD_CLAIMS, repository: 'someone/fork' }),
    'other workflow': sign({ ...GOOD_CLAIMS, workflow_ref: `${REPO}/.github/workflows/ci.yml@refs/heads/main` }),
    'other branch': sign({ ...GOOD_CLAIMS, ref: 'refs/heads/feature', workflow_ref: `${REPO}/.github/workflows/report-outcome.yml@refs/heads/feature` }),
    'other event': sign({ ...GOOD_CLAIMS, event_name: 'workflow_dispatch' }),
    'other audience': sign({ ...GOOD_CLAIMS, aud: 'https://github.com/CenterCoopMedia' }),
    expired: sign({ ...GOOD_CLAIMS, exp: NOW / 1000 - 3600 }),
  };
  for (const [name, token] of Object.entries(tokens)) {
    const { call, sent } = setup();
    const res = await call(close(), token);
    assert.equal(res.statusCode, 401, name);
    assert.equal(sent.length, 0, name);
  }
});

test('nothing is sent for an outsider issue, an unknown reason, or an expired or missing receipt', async () => {
  const cases = [
    [close({ permission: 'read' }), { status: 'ignored', reason: 'issue author permission "read" is not write or admin' }],
    [close({ permission: 'none' }), { status: 'ignored', reason: 'issue author permission "none" is not write or admin' }],
    [close({ permission: undefined }), { status: 'ignored', reason: 'issue author permission undefined is not write or admin' }],
    [close({ reason: 'reopened' }), { status: 'ignored', reason: 'close reason "reopened" has no email' }],
    [close({ reason: null }), { status: 'ignored', reason: 'close reason null has no email' }],
    [close({ body: `Copied: <!-- eventrunner-report:er_${ID} -->` }), { status: 'ignored', reason: 'no receipt marker on the first line' }],
    [close({ body: '<!-- eventrunner-report:er_' + 'b'.repeat(32) + ' -->' }), { status: 'no-receipt' }],
  ];
  for (const [body, answer] of cases) {
    const { call, sent } = setup();
    const res = await call(body);
    assert.deepEqual(res.body, answer, JSON.stringify(body));
    assert.equal(res.statusCode, answer.status === 'ignored' ? 422 : 404, 'a close that sends nothing is never a 200');
    assert.equal(sent.length, 0);
  }
  const expired = setup({ seed: { [`problem_report_receipts/${ID}`]: receipt({ expiresAt: new Date(NOW - 1) }) } });
  const res = await expired.call(close());
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { status: 'no-receipt' });
  assert.equal(expired.sent.length, 0);
});

test('a failed send is recorded and answers 502, again on a second close, without a second try', async () => {
  const { call, stored, sent } = setup({ fail: true });
  const res = await call(close());
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { status: 'failed', reason: 'Postmark refused the report outcome email: HTTP 422' });
  const update = (await stored()).reporterUpdates.fixed;
  assert.equal(update.state, 'failed');
  assert.equal(update.error, 'Postmark refused the report outcome email: HTTP 422');
  const again = await call(close());
  assert.equal(again.statusCode, 502);
  assert.deepEqual(again.body, { status: 'failed', reason: 'an earlier attempt was not accepted (failed)' });
  assert.equal(sent.length, 0);
});

test('only the marked line of a maintainer comment reaches the reporter', () => {
  assert.equal(reporterNote('From: loj-worker (id), node\nNote for the reporter: We will revisit this in the spring.\nInternal: PR #9'),
    'We will revisit this in the spring.');
  assert.equal(reporterNote('Closing; internal notes only.'), '');
  assert.equal(reporterNote(`Note for the reporter: ${'x'.repeat(600)}`).length, 500);
});

test('the emails name the report and never say it was refused', () => {
  const report = { category: 'bug', url: 'https://example.org/admin/tickets', description: '\nThe ticket page shows the wrong time\nMore.' };
  const fixed = reportOutcomeMessage({ ...report, outcome: 'fixed' });
  const closed = reportOutcomeMessage({ ...report, outcome: 'closed', duplicate: true, note: 'We will revisit this in the spring.' });
  for (const message of [fixed, closed]) {
    assert.match(message.text, /Your report: Something is broken\nPage: https:\/\/example\.org\/admin\/tickets\nYou wrote: "The ticket page shows the wrong time"/);
    assert.doesNotMatch(`${message.subject} ${message.text} ${message.html}`, /declin|reject|denied|refus/i);
    assert.doesNotMatch(message.text, /More\./, 'only the first line of their text');
  }
  assert.equal(fixed.subject, 'We made a change for your report');
  assert.match(fixed.text, /Open the page:\nhttps:\/\/example\.org\/admin\/tickets/);
  assert.equal(closed.subject, 'An update on your report');
  assert.match(closed.text, /not changing anything for it right now\. It matches another report/);
  assert.match(closed.text, /We will revisit this in the spring\./);
  assert.doesNotMatch(closed.text, /Open the page/);
});
