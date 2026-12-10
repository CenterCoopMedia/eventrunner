'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { JOBS, verifyGate } = require('./verify-gate.cjs');

function passingEnvironment() {
  const env = {
    EVENT_NAME: 'pull_request',
    CHANGES_RESULT: 'success',
    DCO_RESULT: 'success',
    SECRETS_RESULT: 'success',
    LOCAL_VALIDATED: 'false',
    TREE_TESTED: 'false',
  };
  for (const { selected, result } of JOBS) {
    env[selected] = 'false';
    env[result] = 'skipped';
  }
  return env;
}

test('accepts exact selector values with matching selected job results', () => {
  const env = passingEnvironment();
  env.DOCS_SELECTED = 'true';
  env.DOCS_RESULT = 'success';

  assert.doesNotThrow(() => verifyGate(env));
});

test('rejects missing and malformed selector output rather than treating it as false', () => {
  const missing = passingEnvironment();
  delete missing.DOCS_SELECTED;
  assert.throws(() => verifyGate(missing), /DOCS_SELECTED must be exactly true or false/);

  const malformed = passingEnvironment();
  malformed.DOCS_SELECTED = 'TRUE';
  assert.throws(() => verifyGate(malformed), /DOCS_SELECTED must be exactly true or false/);
});

test('requires success for selected jobs and skipped for unselected jobs', () => {
  const selectedFailure = passingEnvironment();
  selectedFailure.DOCS_SELECTED = 'true';
  assert.throws(() => verifyGate(selectedFailure), /docs was selected but finished with skipped/);

  const unselectedRun = passingEnvironment();
  unselectedRun.DOCS_RESULT = 'success';
  assert.throws(() => verifyGate(unselectedRun), /docs was not selected but finished with success/);
});

test('rejects an unsupported event type', () => {
  const env = passingEnvironment();
  env.EVENT_NAME = 'schedule';
  env.DCO_RESULT = 'skipped';

  assert.throws(() => verifyGate(env), /EVENT_NAME must be pull_request, merge_group, push or workflow_dispatch/);
});

test('merge groups require hosted tiers and secret scan, with DCO checked at PR admission', () => {
  const env = passingEnvironment();
  env.EVENT_NAME = 'merge_group';
  env.DOCS_SELECTED = 'true';
  env.DOCS_RESULT = 'success';

  assert.throws(() => verifyGate(env), /DCO_RESULT must be skipped/);
  env.DCO_RESULT = 'skipped';
  assert.doesNotThrow(() => verifyGate(env));
  assert.throws(() => verifyGate({ ...env, LOCAL_VALIDATED: 'true' }), /Only pull requests/);
  assert.throws(() => verifyGate({ ...env, SECRETS_RESULT: 'skipped' }), /SECRETS_RESULT must be success/);
  assert.throws(() => verifyGate({ ...env, DOCS_RESULT: 'skipped' }), /docs was selected/);
});

test('local evidence replaces selected tiers but retains the trust checks', () => {
  const env = passingEnvironment();
  env.LOCAL_VALIDATED = 'true';
  env.DOCS_SELECTED = 'true';
  assert.doesNotThrow(() => verifyGate(env));
  env.SECRETS_RESULT = 'skipped';
  assert.throws(() => verifyGate(env), /SECRETS_RESULT must be success/);
});

test('missing local decision fails closed and main pushes and manual runs cannot use local results', () => {
  const env = passingEnvironment();
  delete env.LOCAL_VALIDATED;
  assert.throws(() => verifyGate(env), /LOCAL_VALIDATED/);
  for (const eventName of ['push', 'workflow_dispatch']) {
    env.LOCAL_VALIDATED = 'true';
    env.EVENT_NAME = eventName;
    env.DCO_RESULT = 'skipped';
    assert.throws(() => verifyGate(env), /Only pull requests/);
    env.LOCAL_VALIDATED = 'false';
    assert.doesNotThrow(() => verifyGate(env));
  }
});

test('a merge group that reuses a tested tree must skip every selected tier', () => {
  const env = passingEnvironment();
  env.EVENT_NAME = 'merge_group';
  env.DCO_RESULT = 'skipped';
  env.TREE_TESTED = 'true';
  env.E2E_SELECTED = 'true';
  assert.doesNotThrow(() => verifyGate(env));

  env.E2E_RESULT = 'success';
  assert.throws(() => verifyGate(env), /e2e was selected but finished with success/);
});

test('only a merge group can reuse a tested tree, and the flag must be exact', () => {
  const pr = passingEnvironment();
  pr.TREE_TESTED = 'true';
  assert.throws(() => verifyGate(pr), /Only merge groups can reuse a tested tree/);

  const missing = passingEnvironment();
  delete missing.TREE_TESTED;
  assert.throws(() => verifyGate(missing), /TREE_TESTED must be exactly true or false/);
});
