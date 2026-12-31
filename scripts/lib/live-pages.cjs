'use strict';

/**
 * Reads what a deployed site serves: its build commit, its main pages and the
 * light version when the home page links to it. It signs in nowhere.
 */

const { setTimeout: sleep } = require('node:timers/promises');
const { retryHttp } = require('../../console/functions/src/retryHttp.cjs');

// Every site answers these from the app, also with a page turned off.
const PAGES = ['/', '/schedule', '/speakers', '/admin'];
const LIGHT_PAGE = '/low-bandwidth';
const APP_ROOT = '<div id="root"';
const APP_ENTRY = /<link\b[^>]*\bhref="([^"]+)"[^>]*\bdata-app-entry\b/;
const REQUEST_TIMEOUT_MS = 15_000;
// An edge can answer from the previous release for a moment after a deploy.
const TRIES = 3;
const PAUSE_MS = 10_000;

/**
 * @param {string} base The site's public address.
 * @param {string} commit The commit this deploy built.
 * @param {(ms: number) => Promise<void>} wait
 * @param {boolean} versionOnly
 * @param {typeof globalThis.fetch} fetch
 * @returns {Promise<string>} What is wrong, or ''.
 */
async function readPages(base, commit, wait, versionOnly, fetch) {
  async function read(url) {
    try {
      const response = await retryHttp(
        () => fetch(url, { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
        { sleep: wait },
      );
      return { url: response.url || url, status: response.status, body: await response.text() };
    } catch (err) {
      return { url, status: 0, error: err.message, body: '' };
    }
  }
  const unanswered = (page, { status, error }) => `${page} did not answer 200 (${status || error})`;

  const version = await read(`${base}/version.json`);
  if (version.status !== 200) return unanswered('/version.json', version);
  let served;
  try { served = JSON.parse(version.body).commit; } catch { /* the app's HTML, or an empty file */ }
  if (served !== commit) return `/version.json names ${/^[0-9a-f]{40}$/.test(served) ? served : 'no commit'}, not ${commit}`;
  if (versionOnly) return '';

  const scripts = new Set();
  let light = false;
  for (const path of PAGES) {
    const page = await read(`${base}${path}`);
    if (page.status !== 200) return unanswered(path, page);
    const entry = page.body.match(APP_ENTRY)?.[1];
    if (!page.body.includes(APP_ROOT) || !entry) return `${path} is not the app`;
    const url = new URL(entry, page.url).href;
    if (!scripts.has(url)) {
      const script = await read(url);
      // Hosting answers an unknown path with the app's HTML.
      if (script.status !== 200 || !script.body.trim() || script.body.trimStart().startsWith('<')) return `${path} names an entry script that is not served`;
      scripts.add(url);
    }
    if (path === '/') light = page.body.includes('<meta name="light-view"');
  }
  if (light) {
    const page = await read(`${base}${LIGHT_PAGE}`);
    if (page.status !== 200) return unanswered(LIGHT_PAGE, page);
    if (page.body.includes(APP_ROOT)) return `${LIGHT_PAGE} is the full app, not the light version`;
  }
  return '';
}

/** @param {{ publicUrl: string, commit: string, versionOnly?: boolean, fetch?: typeof globalThis.fetch, wait?: (ms: number) => Promise<void> }} opts */
async function checkLivePages({ publicUrl, commit, versionOnly = false, fetch = globalThis.fetch, wait = sleep }) {
  const base = publicUrl.trim().replace(/\/+$/, '');
  for (let attempt = 1; ; attempt += 1) {
    const problem = await readPages(base, commit, wait, versionOnly, fetch);
    if (!problem || attempt === TRIES) return problem;
    await wait(PAUSE_MS);
  }
}

module.exports = { checkLivePages };
