'use strict';

// The comparison's file names and text reading. A name must match the saved
// baseline's, or every page reads as new; the capture itself needs a browser
// and a live site, so it is not tested here.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const MODULE_URL = pathToFileURL(path.resolve(__dirname, 'compare-public-site.mjs')).href;

test('page names match the baseline files', async () => {
  const { pageName } = await import(MODULE_URL);
  assert.equal(pageName('/'), 'home');
  assert.equal(pageName('/about'), 'about');
  assert.equal(pageName('/sponsors/elon-school-of-communications/'), 'sponsors_elon-school-of-communications');
});

test('sitemap paths keep page order and drop repeats', async () => {
  const { sitemapPaths } = await import(MODULE_URL);
  const xml = '<urlset><url><loc>https://a.example/</loc></url><url><loc> https://a.example/about </loc></url>'
    + '<url><loc>https://a.example/about</loc></url></urlset>';
  assert.deepEqual(sitemapPaths(xml), ['/', '/about']);
});

test('text differences ignore trailing spaces and list each side', async () => {
  const { normalizeText, textDiff } = await import(MODULE_URL);
  assert.deepEqual(textDiff(normalizeText('Home  \r\nDates\nTravel'), normalizeText('Home\nTravel\n')), ['- Dates']);
  assert.deepEqual(textDiff(normalizeText('Home'), normalizeText('Home\nNew')), ['+ New']);
});
