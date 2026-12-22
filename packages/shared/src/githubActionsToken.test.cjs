'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { ActionsTokenError, verifyActionsToken } = require('./githubActionsToken.cjs');

const REPO = 'example/eventrunner';
const WORKFLOW = '.github/workflows/email-reconcile.yml';
const AUDIENCE = 'eventrunner-check';
const NOW = Date.UTC(2026, 11, 22, 19, 47);

function keyPair(kid) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } };
}

function sign({ kid, privateKey }) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const seconds = Math.floor(NOW / 1000);
  const body = `${part({ alg: 'RS256', kid })}.${part({
    iss: 'https://token.actions.githubusercontent.com',
    aud: AUDIENCE,
    repository: REPO,
    ref: 'refs/heads/main',
    workflow_ref: `${REPO}/${WORKFLOW}@refs/heads/main`,
    event_name: 'schedule',
    nbf: seconds - 10,
    exp: seconds + 3600,
  })}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}

// Each answer is a status, an Error to throw, or a key list served with 200.
function github(...answers) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const answer = answers[Math.min(calls.length, answers.length) - 1];
    if (answer instanceof Error) throw answer;
    if (typeof answer === 'number') return { ok: answer < 300, status: answer, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ keys: answer }) };
  };
  return { fetch, calls };
}

const verify = (token, fetch, now = () => NOW) => verifyActionsToken({
  token, repository: REPO, fetch, now, audience: AUDIENCE, workflow: WORKFLOW, events: ['schedule'],
});

test('GitHub keys are read once for five minutes, then read again', async () => {
  const key = keyPair('k1');
  const { fetch, calls } = github([key.jwk]);
  let clock = NOW;
  const now = () => clock;
  await verify(sign(key), fetch, now);
  clock += 4 * 60_000;
  await verify(sign(key), fetch, now);
  assert.equal(calls.length, 1);
  clock += 2 * 60_000;
  await verify(sign(key), fetch, now);
  assert.equal(calls.length, 2);
  assert.deepEqual([...new Set(calls)], ['https://token.actions.githubusercontent.com/.well-known/jwks']);
});

test('a 5xx or network error from GitHub is read again once', async () => {
  const key = keyPair('k1');
  for (const first of [503, new TypeError('fetch failed')]) {
    const { fetch, calls } = github(first, [key.jwk]);
    assert.equal((await verify(sign(key), fetch)).repository, REPO);
    assert.equal(calls.length, 2);
  }
});

test('a second failure, or any 4xx, leaves the keys unavailable', async () => {
  const key = keyPair('k1');
  for (const [answers, reads, reason] of [[[503, 502], 2, 'HTTP 502'], [[404], 1, 'HTTP 404']]) {
    const { fetch, calls } = github(...answers);
    await assert.rejects(verify(sign(key), fetch), (err) => !(err instanceof ActionsTokenError)
      && err.message === `GitHub signing keys unavailable (${reason})`);
    assert.equal(calls.length, reads);
  }
});

test('an unknown key id forces one fresh read of cached keys', async () => {
  const [old, rotated, unknown] = [keyPair('k1'), keyPair('k2'), keyPair('k3')];
  const { fetch, calls } = github([old.jwk], [old.jwk, rotated.jwk]);
  await verify(sign(old), fetch);
  await verify(sign(rotated), fetch);
  assert.equal(calls.length, 2);
  await assert.rejects(verify(sign(unknown), fetch), new ActionsTokenError('unknown signing key'));
  assert.equal(calls.length, 3);
  // A fresh read that still lacks the key does not read again.
  const fresh = github([old.jwk]);
  await assert.rejects(verify(sign(unknown), fresh.fetch), new ActionsTokenError('unknown signing key'));
  assert.equal(fresh.calls.length, 1);
});

test('a cached key still checks every signature', async () => {
  const key = keyPair('k1');
  const { fetch } = github([key.jwk]);
  await verify(sign(key), fetch);
  const forged = sign({ kid: 'k1', privateKey: keyPair('k1').privateKey });
  await assert.rejects(verify(forged, fetch), new ActionsTokenError('bad signature'));
});
