'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { resolveErrors, siteErrorCheckHandler } = require('./siteErrorCheck.cjs');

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

async function call(db, { token = sign(CLAIMS), method = 'POST', repository = REPO, body } = {}) {
  const res = { statusCode: 0, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await siteErrorCheckHandler({
    db: () => db, env: { EVENT_GITHUB_REPOSITORY: repository }, now: () => NOW, log: { warn() {}, error() {} },
    fetch: async () => ({ ok: true, json: async () => jwks }),
  })({ method, body, headers: { authorization: `Bearer ${token}` } }, res);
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
    resolved: [],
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

const page = (url, hoursAgo, extra = {}) => row({ url, createdAt: new Date(NOW - hoursAgo * HOUR), ...extra });
const stillOpen = (db) => db.ids('system_errors').filter((id) => db.read('system_errors', id).resolved === false).sort();

test('siteErrorCheck closes the page errors a request names, up to the time the team saw', async () => {
  const db = makeFakeDb({
    'system_errors/seen-first': page('/schedule', 30),
    'system_errors/seen-second': page('https://event.example.org/schedule?day=2', 5),
    'system_errors/came-later': page('/schedule', 1),
    'system_errors/other-page': page('/admin/speakers/ada', 30),
    'system_errors/no-page': page(null, 30),
    'system_errors/payment-review': page('/schedule', 30, { kind: 'warning' }),
  });
  const { body } = await call(db, { body: { resolve: [{ route: '/schedule', through: NOW - 2 * HOUR }, { route: null, through: NOW }] } });
  assert.deepEqual(body.resolved, [{ count: 2, done: true }, { count: 1, done: true }]);
  assert.deepEqual(stillOpen(db), ['came-later', 'other-page', 'payment-review']);
  assert.equal(body.open, 3, 'the counts are read after the errors close');
  const closed = db.read('system_errors', 'seen-first');
  assert.deepEqual([closed.resolvedBy, closed.resolvedAt], ['Event Runner team', new Date(NOW)]);
  const audit = db.ids('admin_logs').map((id) => db.read('admin_logs', id));
  assert.deepEqual(audit.map(({ action, email, details }) => ({ action, email, details })), [
    { action: 'resolveSystemErrors', email: 'Event Runner team', details: { route: '/schedule', count: 2 } },
    { action: 'resolveSystemErrors', email: 'Event Runner team', details: { route: null, count: 1 } },
  ]);
});

test('siteErrorCheck answers a repeated request with nothing left to close', async () => {
  const db = makeFakeDb({ 'system_errors/first-one': page('/schedule', 30) });
  const body = { resolve: [{ route: '/schedule', through: NOW }] };
  await call(db, { body });
  assert.deepEqual((await call(db, { body })).body.resolved, [{ count: 0, done: true }]);
  assert.equal(db.ids('admin_logs').length, 1);
});

test('siteErrorCheck closes more than one page of errors', async () => {
  const db = makeFakeDb(Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`system_errors/error-${i}`, page(i % 2 ? '/schedule' : '/speakers', 30)])));
  const { body } = await call(db, { body: { resolve: [{ route: '/schedule', through: NOW }] } });
  assert.deepEqual([body.resolved, body.open], [[{ count: 225, done: true }], 225]);
});

test('siteErrorCheck gets further with each call when other errors fill the time', async () => {
  const db = makeFakeDb({
    ...Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`system_errors/other-${i}`, page('/speakers', 3 + i / 100)])),
    'system_errors/wanted': page('/schedule', 30),
  });
  const request = { route: '/schedule', through: NOW };
  const answers = [];
  for (let from; answers.length < 5 && !answers.at(-1)?.done; from = answers.at(-1).next) {
    let at = NOW;
    const slow = () => { at += 3000; return at; };
    answers.push((await resolveErrors({ db, now: slow, log: console }, [{ ...request, from: from ?? NOW }]))[0]);
  }
  assert.deepEqual(answers.map(({ count, done }) => [count, done]), [[0, false], [1, true]]);
  assert.equal(db.read('system_errors', 'wanted').resolved, true);
});

test('siteErrorCheck waits for each write it started before it counts them', async () => {
  const db = makeFakeDb({ 'system_errors/fails': page('/schedule', 3), 'system_errors/slow': page('/schedule', 30) });
  const run = db.runTransaction.bind(db);
  let calls = 0;
  db.runTransaction = async (...args) => {
    calls += 1;
    if (calls === 1) throw new Error('contention');
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    return run(...args);
  };
  const quiet = { error() {}, warn() {} };
  const answer = await resolveErrors({ db, now: () => NOW, log: quiet }, [{ route: '/schedule', through: NOW, from: NOW }]);
  assert.deepEqual(answer, [{ count: 1, done: false, next: NOW }]);
  assert.deepEqual(db.ids('admin_logs').map((id) => db.read('admin_logs', id).details.count), [1]);
});

test('siteErrorCheck refuses a request it cannot read, and changes nothing', async () => {
  const db = makeFakeDb({ 'system_errors/first-one': page('/schedule', 30) });
  for (const resolve of ['all', [{}], [{ route: '/schedule' }], [{ route: 5, through: NOW }], [{ route: '/schedule', through: 'now' }], [{ route: null, through: NOW, from: 'x' }], Array(51).fill({ route: null, through: NOW })]) {
    assert.equal((await call(db, { body: { resolve } })).statusCode, 400);
  }
  assert.deepEqual(stillOpen(db), ['first-one']);
});
