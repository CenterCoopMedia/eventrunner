'use strict';

// A Hosting release serves only its own files. A tab opened on the previous
// build still asks for that build's lazy chunks after a deploy, and every
// one of them answers 404 (ncsummit, Dec. 3, 2026). So each deploy re-ships
// the files the live release lists in ASSET_LIST, for GRACE_MS after they
// were last current, and publishes its own list for the next deploy.
//
// The previous files come from the live site, not a stored artifact: the
// publisher and the deploy workflow both deploy Hosting, and the live site
// is the one record both of them see. An unreachable or invalid list carries
// nothing; the open tab then falls back to its one recovery reload.

const fs = require('node:fs');
const path = require('node:path');
const { parseEventPublicBase } = require('../../packages/shared/src/config/publicBase.cjs');

const ASSET_LIST = 'asset-files.json';
const GRACE_MS = 48 * 60 * 60 * 1000;
const ASSET_FILE = /^assets\/[\w-][\w.-]*$/;
const FETCH_TIMEOUT_MS = 15_000;
const PARALLEL = 8;

function currentAssets(directory) {
  const dir = path.join(directory, 'assets');
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => `assets/${entry.name}`)
    .filter((file) => ASSET_FILE.test(file))
    .sort();
}

// The previous list's own files retire now; its carried files keep the time
// they retired, so a file is carried for GRACE_MS, not once per deploy.
function retiredFiles(previous, current, now) {
  const keep = new Set(current);
  const retired = {};
  const add = (file, at) => {
    if (typeof file !== 'string' || !ASSET_FILE.test(file) || keep.has(file)) return;
    const time = Date.parse(at);
    if (!Number.isFinite(time) || time > now || now - time >= GRACE_MS) return;
    if (!retired[file] || retired[file] < at) retired[file] = at;
  };
  const nowIso = new Date(now).toISOString();
  if (Array.isArray(previous?.current)) for (const file of previous.current) add(file, nowIso);
  if (previous?.retired && typeof previous.retired === 'object') {
    for (const [file, at] of Object.entries(previous.retired)) add(file, at);
  }
  return retired;
}

async function readLive(url, fetchImpl) {
  const response = await fetchImpl(url, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  // A missing file falls through to the routeMeta rewrite, which can answer
  // with the HTML shell rather than a 404.
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
    throw new Error(`HTTP ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Copy the live release's recent assets into the Hosting directory and write
 * the list the next deploy reads. Never throws for a network failure.
 *
 * @param {string} directory Hosting resource directory
 * @param {{ publicUrl?: string, now?: number, fetchImpl?: typeof fetch,
 *           log?: Pick<Console, 'log'|'warn'> }} [options]
 * @returns {Promise<{ carried: number, failed: number }>}
 */
async function carryPreviousAssets(directory, {
  publicUrl, now = Date.now(), fetchImpl = fetch, log = console,
} = {}) {
  const current = currentAssets(directory);
  // Accepted limit (coordinator, Dec. 3, 2026, #1712): a publisher run and a
  // workflow deploy that overlap both read the same live list, so the later
  // release drops the earlier one's own files. Its tabs fall back to the
  // network recovery reload. Closing that needs a deploy lock shared by both.
  let previous = null;
  const base = publicUrl ? parseEventPublicBase(publicUrl).publicBase : null;
  if (!base) {
    log.warn('carry-assets: EVENT_PUBLIC_URL is not set; no previous files carried');
  } else {
    try {
      previous = JSON.parse((await readLive(new URL(ASSET_LIST, base), fetchImpl)).toString('utf8'));
    } catch (error) {
      log.warn(`carry-assets: no previous asset list (${error.message}); no previous files carried`);
    }
  }
  const wanted = Object.entries(retiredFiles(previous, current, now));
  const retired = {};
  let failed = 0;
  for (let start = 0; start < wanted.length; start += PARALLEL) {
    await Promise.all(wanted.slice(start, start + PARALLEL).map(async ([file, at]) => {
      try {
        fs.writeFileSync(path.join(directory, file), await readLive(new URL(file, base), fetchImpl));
        retired[file] = at;
      } catch {
        failed += 1;
      }
    }));
  }
  fs.writeFileSync(path.join(directory, ASSET_LIST), `${JSON.stringify({ current, retired })}\n`);
  const carried = Object.keys(retired).length;
  log.log(`carry-assets: ${carried} previous files carried${failed ? `, ${failed} unavailable` : ''}`);
  return { carried, failed };
}

module.exports = { carryPreviousAssets, ASSET_LIST, GRACE_MS };
