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
  assert.equal(pageName('/about', '?lang=es'), 'about_lang-es');
});

test('sitemap pages keep order, language versions and the mounted base path', async () => {
  const { sitemapPages } = await import(MODULE_URL);
  const xml = '<urlset><url><loc>https://a.example/conf/</loc></url><url><loc> https://a.example/conf/about </loc></url>'
    + '<url><loc>https://a.example/conf/about?lang=es</loc></url><url><loc>https://a.example/conf/about</loc></url></urlset>';
  assert.deepEqual(sitemapPages(xml, 'https://b.example/conf/'), [
    { name: 'home', url: 'https://b.example/conf/' },
    { name: 'about', url: 'https://b.example/conf/about' },
    { name: 'about_lang-es', url: 'https://b.example/conf/about?lang=es' },
  ]);
});

test('two pages with one capture name are refused', async () => {
  const { sitemapPages } = await import(MODULE_URL);
  const xml = '<loc>https://a.example/</loc><loc>https://a.example/home</loc>';
  assert.throws(() => sitemapPages(xml, 'https://a.example'), /share the capture name home/);
});

test('text differences ignore trailing spaces and list each side', async () => {
  const { normalizeText, textDiff } = await import(MODULE_URL);
  assert.deepEqual(textDiff(normalizeText('Home  \r\nDates\nTravel'), normalizeText('Home\nTravel\n')), ['- Dates']);
  assert.deepEqual(textDiff(normalizeText('Home'), normalizeText('Home\nNew')), ['+ New']);
});
