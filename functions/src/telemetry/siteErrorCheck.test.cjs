'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { siteErrorCheckHandler } = require('./siteErrorCheck.cjs');

const NOW = Date.parse('2026-12-23T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const REPO = 'example/eventrunner';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] };
const CLAIMS = {
  iss: 'https://token.actions.githubusercontent.com', aud: 'eventrunner-site-errors', repository: REPO,
  event_name: 'workflow_dispatch', ref: 'refs/heads/main', workflow_ref: `${REPO}/.github/workflows/email-reconcile.yml@refs/heads/main`,
  nbf: NOW / 1000 - 10, exp: NOW / 1000 + 300,
};

function sign(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg: 'RS256', kid: 'k1' })}.${part(claims)}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}

async function call(db, { token = sign(CLAIMS), method = 'POST', repository = REPO } = {}) {
  const res = { statusCode: 0, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await siteErrorCheckHandler({
    db: () => db, env: { EVENT_GITHUB_REPOSITORY: repository }, now: () => NOW, log: { warn() {}, error() {} },
    fetch: async () => ({ ok: true, json: async () => jwks }),
  })({ method, headers: { authorization: `Bearer ${token}` } }, res);
  return res;
}

const row = (extra = {}) => ({ kind: 'client-error', resolved: false, createdAt: new Date(NOW - 48 * HOUR), ...extra });

test('siteErrorCheck answers only the email-reconcile workflow on main', async () => {
  const unread = () => { throw new Error('read before the token check'); };
  const db = { collection: unread, runTransaction: unread };
  assert.equal((await call(db, { method: 'GET' })).statusCode, 405);
  for (const claims of [
    { aud: 'eventrunner-order-email-check' },
    { workflow_ref: `${REPO}/.github/workflows/deploy.yml@refs/heads/main` },
    { ref: 'refs/heads/other' },
    { repository: 'someone/else' },
    { event_name: 'pull_request' },
  ]) assert.equal((await call(db, { token: sign({ ...CLAIMS, ...claims }) })).statusCode, 401, JSON.stringify(claims));
  assert.equal((await call(db, { token: '' })).statusCode, 401);
  assert.equal((await call(db, { repository: '' })).statusCode, 503);
});

test('siteErrorCheck counts the open errors and those first seen in the last day', async () => {
  const db = makeFakeDb({
    'system_errors/new-1': row({ createdAt: new Date(NOW - HOUR) }),
    'system_errors/old-1': row({ lastSeenAt: new Date(NOW - 2 * HOUR), kind: 'warning' }),
    'system_errors/done-1': row({ createdAt: new Date(NOW - HOUR), resolved: true }),
  });
  const res = await call(db);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    open: 2, newInLastDay: 1, rows: [
      { kind: 'client-error', route: null, firstSeenAt: NOW - HOUR, lastSeenAt: NOW - HOUR },
      { kind: 'warning', route: null, firstSeenAt: NOW - 48 * HOUR, lastSeenAt: NOW - 2 * HOUR },
    ],
  });
});

test('siteErrorCheck returns nothing a visitor typed and no id', async () => {
  const db = makeFakeDb({
    'system_errors/secretrecordid': row({
      message: 'Failed for ada@example.org', stack: 'at secret-stack', userAgent: 'Mozilla/5.0 Chrome/140 secret-agent',
      url: 'https://event.example.org/admin/speakers/ada-lovelace?token=secret-token#secret-hash', context: 'secret-context',
      ipHash: 'secret-ip', resolvedBy: 'staff@example.org', errors: ['secret-detail'],
    }),
    'system_errors/typed-kind': row({ kind: 'Ada typed this', url: '/ada-lovelace/notes', createdAt: new Date(NOW - 50 * HOUR) }),
  });
  const { body } = await call(db);
  assert.deepEqual(body.rows.map(({ kind, route }) => ({ kind, route })), [
    { kind: 'client-error', route: '/admin/speakers/*' },
    { kind: 'unknown', route: '/*/*' },
  ]);
  assert.deepEqual([...new Set(body.rows.flatMap(Object.keys))].sort(), ['firstSeenAt', 'kind', 'lastSeenAt', 'route']);
  assert.doesNotMatch(JSON.stringify(body), /secret|ada|example\.org|chrome/i);
});

test('siteErrorCheck lists the newest 100 and still counts them all', async () => {
  const db = makeFakeDb(Object.fromEntries(Array.from({ length: 103 }, (_, i) => [
    `system_errors/e${i}`, row({ createdAt: new Date(NOW - (i + 30) * HOUR) }),
  ])));
  const { body } = await call(db);
  assert.equal(body.open, 103);
  assert.equal(body.newInLastDay, 0);
  assert.equal(body.rows.length, 100);
  assert.equal(body.rows[0].firstSeenAt, NOW - 30 * HOUR);
});

test('siteErrorCheck never answers zero errors when the read fails', async () => {
  const res = await call({ collection: () => { throw new Error('down'); } });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error.code, 'unavailable');
});
