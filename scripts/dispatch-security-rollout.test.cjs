'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeFakeDb } = require('../console/functions/src/fakes.cjs');
const { liveClients, rollout } = require('./dispatch-security-rollout.cjs');

test('console records select active sites and exclude archived, purged and building targets even from an explicit legacy list', async () => {
  const db = makeFakeDb({
    'applications/live': { status: 'launched' }, 'console_builds/live': { resources: { githubEnvironment: 'live-site' } },
    'applications/archived': { status: 'archived' }, 'console_builds/archived': { environmentClaim: 'archived-site' },
    'applications/building': { status: 'building' }, 'console_builds/building': { resources: { environment: 'building-site' } },
    'console_deleted_sites/purged': { resources: { githubEnvironment: 'purged-site' } },
  });
  const selected = await liveClients({ db, legacyClients: ['legacy', 'live-site', 'archived-site', 'building-site', 'purged-site'] });
  assert.deepEqual(selected, ['legacy', 'live-site']);
});

test('an active site with missing target provenance fails closed instead of guessing an environment', async () => {
  const db = makeFakeDb({ 'applications/live': { status: 'ready' } });
  await assert.rejects(liveClients({ db }), /no valid recorded deployment environment/);
});

test('explicit targets cannot name console, provisioning or a malformed environment', async () => {
  for (const name of ['console', 'provisioning', '../wrong', '']) {
    await assert.rejects(liveClients({ db: makeFakeDb(), legacyClients: [name] }), /Invalid legacy/);
  }
});

test('a 5xx repeats a GitHub read but not a dispatch that may have started a deployment', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(`${init.method} ${new URL(url).pathname.split('/').slice(4).join('/')}`);
    const first = calls.filter((call) => call === calls.at(-1)).length === 1;
    if (first) return new Response('', { status: 502 });
    return Response.json({ object: { sha: 'a'.repeat(40) } });
  };
  const env = { GITHUB_REPOSITORY: 'CenterCoopMedia/eventrunner', GITHUB_REF: 'refs/heads/main', GITHUB_TOKEN: 'test-token', GITHUB_SHA: 'a'.repeat(40), LEGACY_CLIENTS: 'live-site' };
  await assert.rejects(rollout({ db: makeFakeDb(), env, fetchImpl, wait: async () => {}, log: { log() {} } }), /GitHub rollout request failed \(502\) at actions\/workflows\/deploy\.yml\/dispatches/);
  assert.deepEqual(calls.filter((call) => call.startsWith('GET')), ['GET git/ref/heads/main', 'GET git/ref/heads/main']);
  assert.equal(calls.filter((call) => call.startsWith('POST')).length, 1);
});
