'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkLivePages } = require('./live-pages.cjs');

const COMMIT = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const BASE = 'https://summit.example.org/conference';
const app = (head = '') => `<html><head>${head}<link rel="modulepreload" crossorigin href="/conference/assets/index-a.js" data-app-entry></head><div id="root"></div></html>`;
const LIGHT = '<meta name="light-view" content="https://summit.example.org/conference/low-bandwidth">';

/** Each path's answers in order; the last one repeats. */
async function check(t, changes = {}, onHostingPending) {
  const site = {
    '/version.json': [JSON.stringify({ commit: COMMIT })],
    '/': [app()], '/schedule': [app()], '/speakers': [app()], '/admin': [app()],
    '/assets/index-a.js': ['import "./x.js"'],
    ...changes,
  };
  const waits = [];
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.ok(url.startsWith(`${BASE}/`), url);
    const path = url.slice(BASE.length);
    const answers = site[path] ?? [404];
    const answer = answers[Math.min(reads.filter((read) => read === path).length, answers.length - 1)];
    reads.push(path);
    if (answer instanceof Error) throw answer;
    if (answer instanceof Response) return answer.clone();
    return typeof answer === 'number' ? new Response('', { status: answer }) : new Response(answer);
  });
  const problem = await checkLivePages({ publicUrl: `${BASE}/`, commit: COMMIT, onHostingPending, wait: async (ms) => { waits.push(ms); } });
  return { problem, reads, waits };
}

test('a healthy site passes, reads its entry script once and has no light version to read', async (t) => {
  const { problem, reads, waits } = await check(t);
  assert.equal(problem, '');
  assert.deepEqual(reads, ['/version.json', '/', '/assets/index-a.js', '/schedule', '/speakers', '/admin']);
  assert.deepEqual(waits, []);
});

test('the light version is read only where the home page links to it', async (t) => {
  const on = await check(t, { '/': [app(LIGHT)], '/low-bandwidth': ['<h1>Summit</h1>'] });
  assert.equal(on.problem, '');
  assert.equal(on.reads.at(-1), '/low-bandwidth');
  assert.match((await check(t, { '/': [app(LIGHT)], '/low-bandwidth': [app()] })).problem, /low-bandwidth is the full app/);
});

test('an edge that still serves the previous release gets time to change', async (t) => {
  const { problem, waits } = await check(t, { '/version.json': [JSON.stringify({ commit: OLD }), JSON.stringify({ commit: COMMIT })] });
  assert.equal(problem, '');
  assert.deepEqual(waits, [10_000]);
});

test('provision detects the Firebase missing-site response without retrying it', async (t) => {
  const missingSite = new Response('<title>Site Not Found</title>', { status: 404 });
  const pending = [];
  const result = await check(t, { '/': [missingSite] }, (problem) => { pending.push(problem); });
  assert.match(result.problem, /Firebase Hosting still serves its Site Not Found page/);
  assert.deepEqual(pending, [result.problem]);
  assert.deepEqual(result.reads, ['/version.json', '/']);
  assert.deepEqual(result.waits, []);

  const broken = await check(t, { '/': [500] }, () => assert.fail('An app error is not a pending Hosting response'));
  assert.equal(broken.problem, '/ did not answer 200 (500)');
});

for (const [name, changes, expected] of [
  ['another commit', { '/version.json': [JSON.stringify({ commit: OLD })] }, `/version.json names ${OLD}, not ${COMMIT}`],
  ['no build version', { '/version.json': [app()] }, `/version.json names no commit, not ${COMMIT}`],
  ['a missing version file', { '/version.json': [404] }, '/version.json did not answer 200 (404)'],
  ['a page that fails', { '/speakers': [500] }, '/speakers did not answer 200 (500)'],
  ['a page that never answers', { '/schedule': [new TypeError('fetch failed')] }, '/schedule did not answer 200 (fetch failed)'],
  ['a page that is not the app', { '/admin': ['<html>Not here</html>'] }, '/admin is not the app'],
  ['an entry script answered with HTML', { '/assets/index-a.js': [app()] }, '/ names an entry script that is not served'],
]) {
  test(`${name} fails after the last try`, async (t) => {
    assert.equal((await check(t, changes)).problem, expected);
  });
}
