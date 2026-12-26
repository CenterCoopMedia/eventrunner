'use strict';

// What a view-only person (`viewers` in console_config/operators) may call.
// Every endpoint is in one of three groups. One that is in no list must refuse
// a viewer as an operator action, so a new endpoint is refused by default and
// opening one to viewers means adding it to VIEWER_READS here.

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { CONSOLE_READ_ACTIONS } = require('shared/requestIntent');
const { ENDPOINTS } = require('./handlers.cjs');
const { DAY, NOW, application, deps, ops, seeded } = require('./fakeReview.cjs');

const viewer = { uid: 'vi', email: 'vi@ccm.example' };
const stranger = { uid: 'zed', email: 'zed@example.org' };
const REPORT = 'a'.repeat(32);
const LATER = new Date(NOW + DAY);

/** The reads a viewer has, with a body each one answers. */
const VIEWER_READS = {
  listOrganizations: {},
  getTeam: { orgId: 'o1' },
  listApplications: { orgId: 'o1' },
  getApplication: { orgId: 'o1', appId: 'a1' },
  getAgreement: { orgId: 'o1', appId: 'a1' },
  listApplicationsForReview: {},
  getApplicationForReview: { appId: 'a1' },
  getProblemReportReceipts: { id: REPORT },
  readProblemReportScreenshot: { id: REPORT, index: 0 },
  listDeployments: {},
  deploymentHistory: { appId: 'a1', page: 1 },
  listSiteErrors: {},
  listSignupLinks: {},
  getConsoleSettings: {},
};

/** Decided by membership, by a token or by the sign-in alone. A viewer gets a stranger's answer. */
const NOT_FOR_OPERATORS_ONLY = [
  'inviteMember', 'getInvite', 'acceptInvite', 'withdrawInvite', 'changeMemberRole', 'removeMember',
  'saveApplicationStep', 'checkWebAddress', 'consentEventMount', 'withdrawApplication',
  'getSignupLink', 'redeemSignupLink', 'acceptAgreement', 'retryBuild',
  'startConnection', 'completeConnection', 'disconnectAccount', 'stripeDisconnectContext',
  'listEventbriteEvents', 'chooseEventbriteEvent',
];

function seed() {
  return seeded({
    'console_config/operators': { emails: [ops.email], viewers: [viewer.email] },
    'console_config/agreement': { version: 1, title: 'Terms', body: 'Text', sha256: 'h', savedAt: new Date(NOW) },
    'applications/a1': application({ status: 'ready' }),
    'console_builds/a1': { state: 'failed', environmentClaim: 'nclocal', steps: [] },
    'signup_links/l1': { organizationName: 'NC Local', status: 'open', createdAt: new Date(NOW), expiresAt: LATER },
    [`problem_report_receipts/${REPORT}`]: { category: 'bug', createdAt: new Date(NOW), expiresAt: LATER, screenshotCount: 1 },
    [`request_screenshots/problem_report_receipts-${REPORT}-0`]: { image: Buffer.from('x'), expiresAt: LATER },
  });
}

/** Runs one endpoint and returns what the caller got, with the database it ran on. */
async function call(name, user, body) {
  const db = seed();
  const outside = [];
  const mailer = new Proxy({}, { get: (_, method) => async () => { outside.push(`mail ${String(method)}`); } });
  const run = deps(db, {
    mailer,
    dispatchWorkflow: async () => { outside.push('workflow'); },
    startBuild: async () => { outside.push('build'); },
    deployments: {
      repository: 'example/repo',
      list: async () => ({ runs: [], nextPage: null }),
      ...Object.fromEntries(['get', 'stop', 'stopChildren', 'redeploy'].map((method) => [method, async () => { outside.push(method); }])),
    },
  });
  const answer = await ENDPOINTS[name].action(run, { body, user })
    .then((result) => ({ body: result.body }), (err) => ({ status: err.status, code: err.code, message: err.message }));
  return { answer, db, outside };
}

const BODY = { orgId: 'o1', appId: 'a1', linkId: 'l1', confirm: true, action: 'get', note: 'A note.' };

test('a viewer gets each read, and the read writes nothing and sends nothing', async () => {
  for (const [name, body] of Object.entries(VIEWER_READS)) {
    assert.ok(CONSOLE_READ_ACTIONS.has(name), `${name} is a read, so no idempotency record is written for it`);
    const { answer, db, outside } = await call(name, viewer, body);
    assert.ok(answer.body, `${name}: ${JSON.stringify(answer)}`);
    assert.deepEqual(db.writes, [], name);
    assert.deepEqual(outside, [], name);
  }
});

test('every other operator endpoint refuses a viewer, a new one included', async () => {
  const listed = new Set([...Object.keys(VIEWER_READS), ...NOT_FOR_OPERATORS_ONLY]);
  const names = Object.keys(ENDPOINTS).filter((name) => !listed.has(name));
  assert.ok(names.length > 0);
  for (const name of names) {
    const { answer, db, outside } = await call(name, viewer, BODY);
    assert.equal(answer.code, 'view-only', `${name}: ${JSON.stringify(answer)}`);
    assert.equal(answer.status, 403, name);
    assert.deepEqual(db.writes, [], name);
    assert.deepEqual(outside, [], name);
  }
});

test('a viewer has no more than a stranger on the other endpoints', async () => {
  for (const name of NOT_FOR_OPERATORS_ONLY) {
    assert.ok(ENDPOINTS[name], name);
    const { answer } = await call(name, viewer, BODY);
    assert.deepEqual(answer, (await call(name, stranger, BODY)).answer, name);
  }
});

test('a stranger gets no operator read', async () => {
  for (const [name, body] of Object.entries(VIEWER_READS).filter(([key]) => key !== 'listOrganizations')) {
    const { answer } = await call(name, stranger, body);
    assert.ok([403, 404].includes(answer.status), `${name}: ${JSON.stringify(answer)}`);
  }
});

test('the reads tell the page that the account is view-only and offer no build controls', async () => {
  for (const name of ['listOrganizations', 'getTeam', 'listApplications', 'listApplicationsForReview', 'getApplicationForReview',
    'getProblemReportReceipts', 'listDeployments', 'listSiteErrors', 'listSignupLinks', 'getConsoleSettings']) {
    assert.equal((await call(name, viewer, VIEWER_READS[name])).answer.body.viewOnly, true, name);
    assert.equal((await call(name, ops, VIEWER_READS[name])).answer.body.viewOnly, false, name);
  }
  assert.equal((await call('getApplication', viewer, VIEWER_READS.getApplication)).answer.body.application.viewOnly, true);
  const site = async (user) => (await call('listDeployments', user, {})).answer.body.sites[0];
  assert.equal((await site(ops)).canRedeploy, true);
  const { canRetry, canStop, canRedeploy } = await site(viewer);
  assert.deepEqual({ canRetry, canStop, canRedeploy }, { canRetry: false, canStop: false, canRedeploy: false });
});
