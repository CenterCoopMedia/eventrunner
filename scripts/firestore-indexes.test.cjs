'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { changed, start, wait, indexName, declaredIndexes } = require('./firestore-indexes.cjs');

const RUN = 'a'.repeat(40);
const LIVE = 'b'.repeat(40);
const ONE = { collectionGroup: 'mail', queryScope: 'COLLECTION', fields: [{ fieldPath: 'status', order: 'ASCENDING' }, { fieldPath: 'sentAt', order: 'DESCENDING' }] };
const TWO = { collectionGroup: 'mail', queryScope: 'COLLECTION', fields: [{ fieldPath: 'tags', arrayConfig: 'CONTAINS' }, { fieldPath: 'sentAt', order: 'DESCENDING' }] };

// As Google lists an index: the collection is in its name, and `__name__` is the last field.
const live = ({ collectionGroup, queryScope, fields }, state) => ({
  name: `projects/client-prod/databases/(default)/collectionGroups/${collectionGroup}/indexes/x`,
  queryScope, state, fields: [...fields, { fieldPath: '__name__', order: 'DESCENDING' }],
});

const refusal = (status, message) => ({ ok: false, status, json: async () => ({ error: { code: status, message } }) });

/** Runs one command; each entry of `lists` is one answer of Google's index list, and the last one repeats. */
async function runCommand(command, lists, { files = '', shas = LIVE, gcloud = 0, specs = [ONE, TWO], queryReplies = [] } = {}) {
  const lines = [];
  const outputs = [];
  let reads = 0;
  let sleeps = 0;
  const pageTokens = [];
  const queries = [];
  const code = await command({
    env: { EVENT_FIREBASE_PROJECT_ID: 'client-prod', EVENT_DEPLOY_SHA: RUN, EVENT_DEPLOYED_SHAS: shas, GITHUB_OUTPUT: '/out' },
    declared: specs.map(indexName),
    specs,
    run: (name, args) => {
      if (name === 'git') {
        assert.deepEqual(args.slice(-2), ['--', ':(glob)firestore.indexes.json']);
        return { status: 0, stdout: files };
      }
      return { status: gcloud, stdout: 'gcloud-secret\n' };
    },
    fetch: async (url, { headers, method, body }) => {
      assert.equal(headers.Authorization, 'Bearer gcloud-secret');
      if (method === 'POST') {
        assert.equal(url, 'https://firestore.googleapis.com/v1/projects/client-prod/databases/(default)/documents:runQuery');
        const reply = queryReplies[queries.length] ?? { ok: true, json: async () => [{ readTime: '2026-12-31T00:00:00Z' }] };
        queries.push(JSON.parse(body).structuredQuery);
        return reply;
      }
      assert.match(url, /^https:\/\/firestore\.googleapis\.com\/v1\/projects\/client-prod\/databases\/\(default\)\/collectionGroups\/-\/indexes(\?|$)/);
      const query = new URL(url).searchParams;
      // Google's own answer to any page size on this list (Dec. 23, 2026).
      if (Number(query.get('pageSize'))) return refusal(400, 'Invalid page size. Only 0 is supported.');
      const answer = lists[Math.min(reads, lists.length - 1)];
      reads += 1;
      if (typeof answer === 'number') return refusal(answer, 'The caller does not\nhave permission');
      if (typeof answer === 'string') return { ok: false, status: 400, json: async () => { throw new SyntaxError('not JSON'); } };
      pageTokens.push(query.get('pageToken'));
      return { ok: true, status: 200, json: async () => (Array.isArray(answer) ? { indexes: answer } : answer) };
    },
    sleep: async () => { sleeps += 1; assert.ok(sleeps < 50, 'the wait does not end'); },
    writeOutput: (file, text) => outputs.push(text),
    log: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
  });
  return { code, reads, sleeps, outputs, pageTokens, queries, text: lines.join('\n') };
}

const READY = [live(ONE, 'READY'), live(TWO, 'READY')];

test('start requests only missing indexes and accepts an index created after the list read', async () => {
  const calls = [];
  const started = await start({
    projectId: 'client-prod',
    specs: [ONE, TWO],
    request: async (url, options) => {
      calls.push({ url, options });
      return options ? null : { indexes: [live(ONE, 'CREATING')] };
    },
  });
  assert.equal(started, 0);
  assert.deepEqual(calls.map(({ url }) => new URL(url).pathname.split('/').slice(-2)), [['-', 'indexes'], ['mail', 'indexes']]);
  assert.deepEqual(calls[1].options, {
    method: 'POST',
    allow: [409],
    replay: true,
    json: { queryScope: TWO.queryScope, fields: TWO.fields },
  });
});

test('an unchanged file with every index ready skips the job; anything else runs it', async () => {
  assert.deepEqual((await runCommand(changed, [READY])).outputs, ['indexes=false\n']);
  const runs = async (reason, ...input) => {
    const result = await runCommand(changed, ...input);
    assert.deepEqual([result.code, result.outputs], [0, ['indexes=true\n']], String(reason));
    assert.match(result.text, reason);
    assert.ok(!result.text.includes('gcloud-secret'));
    return result;
  };
  const file = await runs(/firestore\.indexes\.json changed since b{40}/, [READY], { files: 'firestore.indexes.json\n' });
  assert.equal(file.reads, 0);
  await runs(/no complete deploy/, [READY], { shas: '' });
  // The earlier run stopped during the build, or somebody deleted an index by hand.
  await runs(/mail \(tags CONTAINS, sentAt DESCENDING\) is CREATING/, [[live(ONE, 'READY'), live(TWO, 'CREATING')]]);
  await runs(/mail \(status ASCENDING, sentAt DESCENDING\) is not in the project/, [[live(TWO, 'READY')]]);
  await runs(/cannot verify \(HTTP 403/, [403]);
  await runs(/cannot verify \(cannot get a Google access token\)/, [READY], { gcloud: 1 });
});

test('the wait ends when the last index is ready, and says once what is still building', async () => {
  const half = [live(ONE, 'READY'), live(TWO, 'CREATING')];
  const result = await runCommand(wait, [[live(ONE, 'CREATING'), live(TWO, 'CREATING')], half, half, half, half, READY]);
  assert.deepEqual([result.code, result.reads, result.sleeps], [0, 6, 5]);
  assert.equal(result.text, [
    'Building 2 of 2 indexes: mail (status ASCENDING, sentAt DESCENDING); mail (tags CONTAINS, sentAt DESCENDING)',
    'Building 1 of 2 indexes: mail (tags CONTAINS, sentAt DESCENDING)',
    'All 2 indexes are ready.',
  ].join('\n'));
  assert.equal((await runCommand(wait, [READY])).sleeps, 0);
});

test('the wait reads each ready index and repeats only the query that is still building', async () => {
  const group = { ...TWO, queryScope: 'COLLECTION_GROUP' };
  const result = await runCommand(wait, [[live(ONE, 'READY'), live(group, 'READY')]], {
    specs: [ONE, group],
    queryReplies: [undefined, refusal(400, 'The query requires an index. That index is currently building and cannot be used yet.')],
  });
  const projection = { select: { fields: [{ fieldPath: '__name__' }] }, limit: 1 };
  const arrayQuery = {
    ...projection,
    from: [{ collectionId: 'mail', allDescendants: true }],
    orderBy: [{ field: { fieldPath: 'sentAt' }, direction: 'DESCENDING' }],
    where: { fieldFilter: { field: { fieldPath: 'tags' }, op: 'ARRAY_CONTAINS', value: { stringValue: '__index_readiness__' } } },
  };
  assert.deepEqual(result.queries, [{
    ...projection,
    from: [{ collectionId: 'mail', allDescendants: false }],
    orderBy: [{ field: { fieldPath: 'status' }, direction: 'ASCENDING' }, { field: { fieldPath: 'sentAt' }, direction: 'DESCENDING' }],
  }, arrayQuery, arrayQuery]);
  assert.deepEqual([result.code, result.reads, result.sleeps], [0, 1, 1]);
  assert.match(result.text, /Waiting for Firestore index queries: mail \(tags CONTAINS, sentAt DESCENDING\) COLLECTION_GROUP/);
});

test('the query wait stops on a permission refusal or missing index and gives Firestore’s reason', async () => {
  for (const [status, reason] of [[403, 'The caller does not have permission'], [400, 'The query requires an index.']]) {
    const result = await runCommand(wait, [READY], { queryReplies: [refusal(status, reason)] });
    assert.deepEqual([result.code, result.sleeps], [1, 0]);
    assert.ok(result.text.includes(`HTTP ${status} from the Firestore index query: ${reason}`));
  }
});

test('a failed build stops the wait and names the index', async () => {
  const result = await runCommand(wait, [[live(ONE, 'CREATING'), live(TWO, 'CREATING')], [live(ONE, 'CREATING'), live(TWO, 'NEEDS_REPAIR')]]);
  assert.equal(result.code, 1);
  assert.match(result.text, /::error::The Firestore index mail \(tags CONTAINS, sentAt DESCENDING\) did not build \(NEEDS_REPAIR\)\./);
  assert.ok(!result.text.includes('::error::The Firestore index mail (status'));
});

test('an index that is late in the list is waited for; one that never comes stops the wait', async () => {
  assert.equal((await runCommand(wait, [[live(ONE, 'READY')], [live(ONE, 'READY')], READY])).code, 0);
  const never = await runCommand(wait, [[live(ONE, 'READY')]]);
  assert.deepEqual([never.code, never.reads], [1, 3]);
  assert.match(never.text, /::error::The Firestore index mail \(tags CONTAINS, sentAt DESCENDING\) is not in the project/);
});

test('an outage is tried again, a refusal stops the wait, and every page of the list is read', async () => {
  assert.equal((await runCommand(wait, [503, READY])).code, 0);
  const refused = await runCommand(wait, [403]);
  assert.equal(refused.code, 1);
  // Google's reason is in the line, on one line.
  assert.match(refused.text, /::error::Cannot read the Firestore index state \(HTTP 403 from the Firestore index list: The caller does not have permission\)/);
  assert.match((await runCommand(wait, ['no JSON'])).text, /::error::Cannot read the Firestore index state \(HTTP 400 from the Firestore index list\)/);
  const paged = await runCommand(wait, [{ indexes: [READY[0]], nextPageToken: 'n&1' }, { indexes: [READY[1]] }]);
  assert.deepEqual([paged.code, paged.sleeps, paged.pageTokens], [0, 0, [null, 'n&1']]);
});

test('a rate limit, outage and interrupted query response are retried', async () => {
  const result = await runCommand(wait, [[READY[0]]], { specs: [ONE], queryReplies: [
    refusal(429, 'Too many requests'),
    refusal(503, 'Service unavailable'),
    { ok: true, json: async () => { throw new TypeError('Connection closed'); } },
  ] });
  assert.deepEqual([result.code, result.reads, result.queries.length, result.sleeps], [0, 1, 4, 3]);
  for (const query of result.queries) assert.deepEqual(query, result.queries[0]);
});

test('the names tell the declared indexes apart, and no field override declares an index the wait would not see', () => {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'firestore.indexes.json'), 'utf8'));
  assert.equal(new Set(declaredIndexes()).size, file.indexes.length);
  assert.notEqual(indexName(ONE), indexName({ ...ONE, queryScope: 'COLLECTION_GROUP' }));
  for (const field of file.fieldOverrides) assert.deepEqual(field.indexes, [], `${field.collectionGroup}.${field.fieldPath}`);
});

test('a Console deploy waits for the Console indexes between the indexes and the functions', () => {
  const root = path.join(__dirname, '..');
  const file = JSON.parse(fs.readFileSync(path.join(root, 'console/firestore.indexes.json'), 'utf8'));
  assert.equal(new Set(declaredIndexes(path.join(root, 'console'))).size, file.indexes.length);
  // The wait does not see these. This one is live since before the wait; a new one needs a wait of its own.
  const unseen = file.fieldOverrides.filter(({ indexes }) => indexes.length).map(({ collectionGroup, fieldPath }) => `${collectionGroup}.${fieldPath}`);
  assert.deepEqual(unseen, ['members.uid']);
  const text = fs.readFileSync(path.join(root, '.github/workflows/deploy-console.yml'), 'utf8');
  const order = ['--only firestore --project', 'uses: google-github-actions/setup-gcloud@', 'run: node scripts/firestore-indexes.cjs wait console', 'run: node ../scripts/deploy-functions.cjs'].map((part) => text.indexOf(part));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), order.join(' '));
  // The command exists, and with no project it stops before any request.
  const { status, stderr } = spawnSync(process.execPath, [path.join(__dirname, 'firestore-indexes.cjs'), 'wait', 'console'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.deepEqual([status, /a valid project id is missing/.test(stderr)], [1, true]);
});
