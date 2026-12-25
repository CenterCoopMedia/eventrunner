'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { createWorkflowDispatcher } = require('./workflowDispatch.cjs');

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const ENV = {
  CONSOLE_GITHUB_APP_ID: '111',
  CONSOLE_GITHUB_INSTALLATION_ID: '222',
  CONSOLE_GITHUB_REPOSITORY: 'owner/repo',
};
const NOW = 1_800_000_000_000;

function fakeGithub({ dispatchStatus = 204 } = {}) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, ...options, body: options.body ? JSON.parse(options.body) : undefined });
    if (url.includes('/access_tokens')) return { ok: true, status: 201, json: async () => ({ token: 'ghs_token_value' }) };
    return { ok: dispatchStatus < 300, status: dispatchStatus, json: async () => ({}) };
  };
  return { fetch, calls };
}

test('the email reconcile job dispatches its workflow on main with an actions-write token for one repository', async () => {
  const { fetch, calls } = fakeGithub();
  const dispatchWorkflow = createWorkflowDispatcher({ env: ENV, privateKey, fetch, now: () => NOW });
  await dispatchWorkflow('emailReconcile');
  assert.deepEqual(calls[0].body, { repositories: ['repo'], permissions: { actions: 'write' } });
  assert.equal(calls[1].url, 'https://api.github.com/repos/owner/repo/actions/workflows/email-reconcile.yml/dispatches');
  assert.equal(calls[1].headers.Authorization, 'Bearer ghs_token_value');
  assert.deepEqual(calls[1].body, { ref: 'main', inputs: {} });
  await dispatchWorkflow('emailReconcile', '2026-12-25T11:50:00.000Z');
  assert.deepEqual(calls[3].body, { ref: 'main', inputs: { closes_since: '2026-12-25T11:50:00.000Z' } });
});

test('the team sync dispatches provision-client with team_sync and no application', async () => {
  const { fetch, calls } = fakeGithub();
  await createWorkflowDispatcher({ env: ENV, privateKey, fetch, now: () => NOW })('teamSync');
  assert.equal(calls[1].url, 'https://api.github.com/repos/owner/repo/actions/workflows/provision-client.yml/dispatches');
  assert.deepEqual(calls[1].body, { ref: 'main', inputs: { team_sync: 'true' } });
});

test('connecting Stripe again dispatches one application, and never without its id', async () => {
  const { fetch, calls } = fakeGithub();
  const dispatchWorkflow = createWorkflowDispatcher({ env: ENV, privateKey, fetch, now: () => NOW });
  await assert.rejects(dispatchWorkflow('connectStripe'), /connectStripe needs application_id/);
  assert.equal(calls.length, 0);
  await dispatchWorkflow('connectStripe', 'a1');
  assert.equal(calls[1].url, 'https://api.github.com/repos/owner/repo/actions/workflows/provision-client.yml/dispatches');
  assert.deepEqual(calls[1].body, { ref: 'main', inputs: { connect_stripe: 'true', application_id: 'a1' } });
});

test('a refused dispatch or a missing App setting fails the job, naming only the step and status', async () => {
  const refused = fakeGithub({ dispatchStatus: 403 });
  await assert.rejects(
    createWorkflowDispatcher({ env: ENV, privateKey, fetch: refused.fetch, now: () => NOW })('emailReconcile'),
    { message: 'github dispatch email-reconcile.yml: HTTP 403' },
  );
  const unset = fakeGithub();
  await assert.rejects(
    createWorkflowDispatcher({ env: { ...ENV, CONSOLE_GITHUB_REPOSITORY: '' }, privateKey, fetch: unset.fetch })('teamSync'),
    { message: 'workflow dispatch: the GitHub App is not set up' },
  );
  assert.equal(unset.calls.length, 0);
  await assert.rejects(createWorkflowDispatcher({ env: ENV, privateKey, fetch: unset.fetch })('deploy'), /unknown workflow deploy/);
});
