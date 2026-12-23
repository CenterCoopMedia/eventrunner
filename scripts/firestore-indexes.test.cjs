'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { changed, wait, indexName, declaredIndexes } = require('./firestore-indexes.cjs');

const RUN = 'a'.repeat(40);
const LIVE = 'b'.repeat(40);
const ONE = { collectionGroup: 'mail', queryScope: 'COLLECTION', fields: [{ fieldPath: 'status', order: 'ASCENDING' }, { fieldPath: 'sentAt', order: 'DESCENDING' }] };
const TWO = { collectionGroup: 'mail', queryScope: 'COLLECTION', fields: [{ fieldPath: 'tags', arrayConfig: 'CONTAINS' }, { fieldPath: 'sentAt', order: 'DESCENDING' }] };
const declared = [ONE, TWO].map(indexName);

// As Google lists an index: the collection is in its name, and `__name__` is the last field.
const live = ({ collectionGroup, queryScope, fields }, state) => ({
  name: `projects/client-prod/databases/(default)/collectionGroups/${collectionGroup}/indexes/x`,
  queryScope, state, fields: [...fields, { fieldPath: '__name__', order: 'DESCENDING' }],
});

/** Runs one command; each entry of `lists` is one answer of Google's index list, and the last one repeats. */
async function runCommand(command, lists, { files = '', shas = LIVE, gcloud = 0 } = {}) {
  const lines = [];
  const outputs = [];
  let reads = 0;
  let sleeps = 0;
  const code = await command({
    env: { EVENT_FIREBASE_PROJECT_ID: 'client-prod', GITHUB_SHA: RUN, EVENT_DEPLOYED_SHAS: shas, GITHUB_OUTPUT: '/out' },
    declared,
    run: (name, args) => {
      if (name === 'git') {
        assert.deepEqual(args.slice(-2), ['--', ':(glob)firestore.indexes.json']);
        return { status: 0, stdout: files };
      }
      return { status: gcloud, stdout: 'gcloud-secret\n' };
    },
    fetch: async (url, { headers }) => {
      assert.equal(headers.Authorization, 'Bearer gcloud-secret');
      assert.match(url, /^https:\/\/firestore\.googleapis\.com\/v1\/projects\/client-prod\/databases\/\(default\)\/collectionGroups\/-\/indexes\?/);
      const answer = lists[Math.min(reads, lists.length - 1)];
      reads += 1;
      if (typeof answer === 'number') return { ok: false, status: answer };
      return { ok: true, status: 200, json: async () => (Array.isArray(answer) ? { indexes: answer } : answer) };
    },
    sleep: async () => { sleeps += 1; assert.ok(sleeps < 50, 'the wait does not end'); },
    writeOutput: (file, text) => outputs.push(text),
    log: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
  });
  return { code, reads, sleeps, outputs, text: lines.join('\n') };
}

const READY = [live(ONE, 'READY'), live(TWO, 'READY')];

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

test('a failed build stops the wait and names the index', async () => {
  const result = await runCommand(wait, [[live(ONE, 'CREATING'), live(TWO, 'CREATING')], [live(ONE, 'CREATING'), live(TWO, 'NEEDS_REPAIR')]]);
  assert.equal(result.code, 1);
  assert.match(result.text, /::error::The functions were not deployed: the index mail \(tags CONTAINS, sentAt DESCENDING\) did not build \(NEEDS_REPAIR\)\./);
  assert.ok(!result.text.includes('::error::The functions were not deployed: the index mail (status'));
});

test('an index that is late in the list is waited for; one that never comes stops the wait', async () => {
  assert.equal((await runCommand(wait, [[live(ONE, 'READY')], [live(ONE, 'READY')], READY])).code, 0);
  const never = await runCommand(wait, [[live(ONE, 'READY')]]);
  assert.deepEqual([never.code, never.reads], [1, 3]);
  assert.match(never.text, /the index mail \(tags CONTAINS, sentAt DESCENDING\) is not in the project/);
});

test('an outage is tried again, a refusal stops the wait, and every page of the list is read', async () => {
  assert.equal((await runCommand(wait, [503, READY])).code, 0);
  const refused = await runCommand(wait, [403]);
  assert.equal(refused.code, 1);
  assert.match(refused.text, /cannot be read \(HTTP 403/);
  assert.equal((await runCommand(wait, [{ indexes: [READY[0]], nextPageToken: 'n' }, { indexes: [READY[1]] }])).sleeps, 0);
});

test('the names tell the declared indexes apart, and no field override declares an index the wait would not see', () => {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'firestore.indexes.json'), 'utf8'));
  assert.equal(new Set(declaredIndexes()).size, file.indexes.length);
  assert.notEqual(indexName(ONE), indexName({ ...ONE, queryScope: 'COLLECTION_GROUP' }));
  for (const field of file.fieldOverrides) assert.deepEqual(field.indexes, [], `${field.collectionGroup}.${field.fieldPath}`);
});
