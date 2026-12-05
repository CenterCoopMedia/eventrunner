'use strict';

// The comparison's file names and text reading. A name must match the saved
// baseline's, or every page reads as new; the capture itself needs a browser
// and a live site, so it is not tested here.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const MODULE_URL = pathToFileURL(path.resolve(__dirname, 'compare-public-site.mjs')).href;

test('comparison refuses paths to the same directory before writing a capture', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-site-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const baseline = path.join(root, 'before');
  fs.mkdirSync(baseline);
  const capture = path.join(baseline, 'capture.json');
  fs.writeFileSync(capture, 'original capture');
  fs.symlinkSync(baseline, path.join(root, 'alias'), 'junction');

  for (const output of [baseline, './before', 'alias']) {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'compare-public-site.mjs'),
      '--url', 'file:///unused/', '--out', output, '--baseline', baseline], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.equal(result.stderr.trim(), '--out and --baseline must name different directories');
    assert.equal(fs.readFileSync(capture, 'utf8'), 'original capture');
  }
});

test('page names match the baseline files', async () => {
  const { pageName } = await import(MODULE_URL);
  assert.equal(pageName('/'), 'home');
  assert.equal(pageName('/about'), 'about');
  assert.equal(pageName('/sponsors/elon-school-of-communications'), 'sponsors_elon-school-of-communications');
});

test('distinct pages get distinct names', async () => {
  const { pageName } = await import(MODULE_URL);
  const names = [['/'], ['/home'], ['/a/b'], ['/a_b'], ['/a/b/'], ['/about', '?lang=es'], ['/about~lang=es']]
    .map(([page, search]) => pageName(page, search));
  assert.equal(new Set(names).size, names.length);
  assert.equal(names[5], 'about~lang%3Des');
  const long = pageName(`/${'a'.repeat(240)}`, '?lang=es');
  assert.equal(long.length, 120);
  assert.notEqual(long, pageName(`/${'a'.repeat(240)}`, '?lang=en'));
});

test('sitemap pages keep order, language versions and the mounted base path', async () => {
  const { sitemapPages } = await import(MODULE_URL);
  const xml = '<urlset><url><loc>https://a.example/conf/</loc></url><url><loc> https://a.example/conf/about </loc></url>'
    + '<url><loc>https://a.example/conf/about?lang=es</loc></url><url><loc>https://a.example/conf/about</loc></url></urlset>';
  assert.deepEqual(sitemapPages(xml, 'https://b.example/conf/'), [
    { name: 'home', url: 'https://b.example/conf/' },
    { name: 'about', url: 'https://b.example/conf/about' },
    { name: 'about~lang%3Des', url: 'https://b.example/conf/about?lang=es' },
  ]);
});

test('text differences ignore trailing spaces and list each side', async () => {
  const { normalizeText, textDiff } = await import(MODULE_URL);
  assert.deepEqual(textDiff(normalizeText('Home  \r\nDates\nTravel'), normalizeText('Home\nTravel\n')), ['- Dates']);
  assert.deepEqual(textDiff(normalizeText('Home'), normalizeText('Home\nNew')), ['+ New']);
  assert.deepEqual(textDiff('A\nB\nA', 'A\nB'), ['- A']);
  assert.deepEqual(textDiff('A\nB', 'B\nA'), ['+ B', '- B']);
});
