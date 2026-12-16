#!/usr/bin/env node

/**
 * Public-page comparison for a client deploy (runbook §6).
 *
 * node scripts/dev/compare-public-site.mjs --url https://summit.example.org --out <dir>
 * node scripts/dev/compare-public-site.mjs --url https://summit.example.org --out <dir> --baseline <dir>
 *
 * Reads sitemap.xml under <url> (a mounted site's base path included) and
 * captures every listed page at 1440 and 390 px: a full-page PNG per width
 * (<name>-1440.png, <name>-390.png) and the page's visible text at 1440 px
 * (<name>.txt). Names follow pageName below: /about is about and
 * /sponsors/x is sponsors_x. Without --baseline, the output directory is a baseline for a
 * later run. With --baseline, the script lists each page whose text or pixels
 * differ, flags a page that renders differently in two captures as
 * uncertain (keeping the second as <name>-<width>-second.png), writes
 * <name>-<width>-compare.png (baseline | current | changed
 * pixels in red) and <name>.txt.diff, writes report.md, and exits 1 when
 * anything differs.
 *
 * Why it exists: a client's public site must not change its look without
 * Joe seeing the change (Dec. 2, 2026), and no other check catches that.
 * Delete this script when the Deploy workflow captures and compares pages
 * itself.
 *
 * Uses system Chrome (CHROME=<path>, otherwise Playwright's "chrome"
 * channel) with its sandbox on, or the browser at
 * PW_TEST_CONNECT_WS_ENDPOINT when that is set. Visits only the given site; no sign-in.
 */

/* global document, Image, ImageData, OffscreenCanvas */ // Page code in capturePage and comparePngs.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WIDTHS = [1440, 390];
const TEXT_WIDTH = 1440;
// Same browser, same page: rendering is close to exact, so only rounding
// noise is ignored. A larger tolerance hides a page-wide colour change.
const CHANNEL_TOLERANCE = 2;

// One name per page, so no capture overwrites another: the site root is
// home, path segments join with "_", and any other character, "_" and "%"
// included, is %-escaped. A path that would read "home" is spelled %68ome.
// A query follows "~". Ordinary paths keep the names of earlier captures.
const MAX_NAME = 120;
const escapeName = (text) => text.replace(/[^A-Za-z0-9.-]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

export function pageName(relativePath, search = '') {
  const trimmed = relativePath.replace(/^\//, '');
  const segments = trimmed.split('/').map(escapeName).join('_');
  const name = trimmed === '' ? 'home' : segments === 'home' ? '%68ome' : segments;
  const full = search ? `${name}~${escapeName(search.slice(1))}` : name;
  // A file name has a 255-byte limit; a long name keeps its start and a digest.
  if (full.length <= MAX_NAME) return full;
  return `${full.slice(0, MAX_NAME - 17)}-${crypto.createHash('sha256').update(full).digest('hex').slice(0, 16)}`;
}

// Pages to capture, in sitemap order, on the target site. Sitemap pages
// only (operator ruling, Dec. 2, 2026): a page published since the last
// deploy has no baseline capture and is reported as a new page. Two pages with one
// name would overwrite each other's capture, so that is refused.
export function sitemapPages(xml, baseUrl) {
  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/*$/, '/');
  const pages = new Map();
  for (const [, loc] of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    const { pathname, search } = new URL(loc);
    const url = `${base.origin}${pathname}${search}`;
    const relative = `${pathname}/`.startsWith(basePath) ? pathname.slice(basePath.length) : pathname;
    const name = pageName(relative, search);
    const existing = pages.get(name);
    if (existing && existing.url !== url) throw new Error(`${existing.url} and ${url} share the capture name ${name}`);
    pages.set(name, { name, url });
  }
  return [...pages.values()];
}

export function normalizeText(text) {
  return text.replace(/\r\n/g, '\n').split('\n').map((line) => line.trimEnd()).join('\n').trim() + '\n';
}

// A line diff in page order (longest common subsequence), so a moved,
// added or removed line shows even when the same text appears elsewhere.
export function textDiff(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      common[i * width + j] = a[i] === b[j]
        ? common[(i + 1) * width + j + 1] + 1
        : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
    }
  }
  const lines = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if (j < b.length && (i === a.length || common[i * width + j + 1] >= common[(i + 1) * width + j])) {
      lines.push(`+ ${b[j]}`);
      j += 1;
    } else {
      lines.push(`- ${a[i]}`);
      i += 1;
    }
  }
  return lines;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--baseline-clock') {
      args['baseline-clock'] = true;
      continue;
    }
    if (!['--url', '--out', '--baseline'].includes(flag) || argv[i + 1] === undefined) {
      throw new Error(`usage: compare-public-site.mjs --url <site> --out <dir> [--baseline <dir> [--baseline-clock]] (bad argument ${flag})`);
    }
    args[flag.slice(2)] = argv[i + 1];
    i += 1;
  }
  if (!args.url || !args.out) throw new Error('--url and --out are required');
  if (args['baseline-clock'] && !args.baseline) throw new Error('--baseline-clock needs --baseline');
  return args;
}

async function capturePage(browser, url, width, clock) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  try {
    // One clock for the whole run, so a ticking countdown shows the same value
    // in every capture.
    await page.clock.setFixedTime(clock);
    await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
    if (await page.locator('html').getAttribute('data-live-data') !== null) {
      await page.locator('html[data-live-data="ready"]:not(:has([data-page-load], [data-block-render-pending]))')
        .waitFor({ state: 'attached', timeout: 60_000 })
        .catch((error) => { throw new Error(`Public data and renderers did not settle for ${url} (issue 1600)`, { cause: error }); });
    } else {
      // Remove after every active site and its rollback build serve the marker.
      let previous = null;
      let steady = 0;
      for (let waited = 0; waited < 20_000 && steady < 2; waited += 1_000) {
        await page.waitForTimeout(1_000);
        const current = `${await page.locator('body').innerText()}\n${(await page.screenshot()).toString('base64')}`;
        steady = current === previous ? steady + 1 : 0;
        previous = current;
      }
    }
    // Full-page captures include lazy images below the viewport; load and
    // decode them first, as dev/check-public-site.mjs does.
    await page.evaluate(async () => {
      const images = [...document.images];
      for (const image of images) image.loading = 'eager';
      await Promise.all(images.map((image) => image.decode().catch(() => {})));
      await document.fonts.ready;
    });
    const png = await page.screenshot({ fullPage: true, animations: 'disabled' });
    const text = width === TEXT_WIDTH ? normalizeText(await page.locator('body').innerText()) : null;
    return { png, text };
  } finally {
    await page.close();
  }
}

// Decodes both PNGs in a blank page, counts changed pixels and draws the
// side-by-side image. Uses the browser's own decoder, so no image package.
async function comparePngs(browser, before, after) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(async ({ beforeUrl, afterUrl, tolerance }) => {
      const load = async (src) => { const img = new Image(); img.src = src; await img.decode(); return img; };
      const [a, b] = await Promise.all([load(beforeUrl), load(afterUrl)]);
      const w = Math.max(a.width, b.width);
      const h = Math.max(a.height, b.height);
      const pixels = (img) => {
        const c = new OffscreenCanvas(w, h);
        const ctx = c.getContext('2d');
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, w, h);
      };
      const pa = pixels(a);
      const pb = pixels(b);
      const diff = new ImageData(w, h);
      let changed = 0;
      for (let i = 0; i < pa.data.length; i += 4) {
        const delta = Math.max(
          Math.abs(pa.data[i] - pb.data[i]),
          Math.abs(pa.data[i + 1] - pb.data[i + 1]),
          Math.abs(pa.data[i + 2] - pb.data[i + 2]),
        );
        const gray = (pb.data[i] + pb.data[i + 1] + pb.data[i + 2]) / 3;
        if (delta > tolerance) {
          changed += 1;
          diff.data.set([255, 0, 0, 255], i);
        } else {
          diff.data.set([gray, gray, gray, 64], i);
        }
      }
      const gap = 16;
      const out = new OffscreenCanvas(w * 3 + gap * 2, h);
      const ctx = out.getContext('2d');
      ctx.fillStyle = 'gray';
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.putImageData(pa, 0, 0);
      ctx.putImageData(pb, w + gap, 0);
      ctx.fillStyle = 'white';
      ctx.fillRect((w + gap) * 2, 0, w, h);
      const overlay = new OffscreenCanvas(w, h);
      overlay.getContext('2d').putImageData(diff, 0, 0);
      ctx.drawImage(overlay, (w + gap) * 2, 0);
      const blob = await out.convertToBlob({ type: 'image/png' });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { changed, total: w * h, sizeChanged: a.width !== b.width || a.height !== b.height, image: btoa(binary) };
    }, {
      beforeUrl: `data:image/png;base64,${before.toString('base64')}`,
      afterUrl: `data:image/png;base64,${after.toString('base64')}`,
      tolerance: CHANNEL_TOLERANCE,
    });
  } finally {
    await page.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.baseline) {
    const baseline = fs.statSync(path.resolve(args.baseline), { bigint: true });
    const output = fs.statSync(path.resolve(args.out), { bigint: true, throwIfNoEntry: false });
    if (output && output.dev === baseline.dev && output.ino === baseline.ino) {
      throw new Error('--out and --baseline must name different directories');
    }
  }
  const site = new URL(args.url);
  site.pathname = site.pathname.replace(/\/*$/, '/');
  const response = await fetch(new URL('sitemap.xml', site));
  if (!response.ok) throw new Error(`sitemap.xml returned HTTP ${response.status}`);
  const pages = sitemapPages(await response.text(), site.href);
  if (pages.length === 0) throw new Error('sitemap.xml lists no pages');
  fs.mkdirSync(args.out, { recursive: true });
  // --baseline-clock reuses the baseline run's clock, so a countdown matches
  // across the before and after captures.
  const clock = args['baseline-clock']
    ? new Date(JSON.parse(fs.readFileSync(path.join(args.baseline, 'capture.json'), 'utf8')).clock)
    : new Date();
  if (Number.isNaN(clock.getTime())) throw new Error('the baseline capture.json has no valid clock');
  fs.writeFileSync(path.join(args.out, 'capture.json'), `${JSON.stringify({ url: site.href, clock: clock.toISOString() })}\n`);

  const { chromium } = await import('@playwright/test');
  // A root shell cannot run Chrome with its sandbox; connect to one started
  // as another user (jawn-ops browser start on the worker nodes) instead.
  const endpoint = process.env.PW_TEST_CONNECT_WS_ENDPOINT;
  const browser = endpoint ? await chromium.connect(endpoint) : await chromium.launch(process.env.CHROME
    ? { executablePath: process.env.CHROME, chromiumSandbox: true }
    : { channel: 'chrome', chromiumSandbox: true });
  const lines = [];
  let differences = 0;
  try {
    for (const { name, url } of pages) {
      for (const width of WIDTHS) {
        const { png, text } = await capturePage(browser, url, width, clock);
        // Later changes can still land after the first live data has rendered.
        const again = await capturePage(browser, url, width, clock);
        if (!png.equals(again.png) || text !== again.text) {
          differences += 1;
          fs.writeFileSync(path.join(args.out, `${name}-${width}-second.png`), again.png);
          if (text !== again.text) fs.writeFileSync(path.join(args.out, `${name}-second.txt`), again.text);
          lines.push(`- ${url} @${width}: uncertain, look by hand (two captures differ; ${name}-${width}-second.png)`);
        }
        fs.writeFileSync(path.join(args.out, `${name}-${width}.png`), png);
        if (text !== null) fs.writeFileSync(path.join(args.out, `${name}.txt`), text);
        if (!args.baseline) continue;

        const basePng = path.join(args.baseline, `${name}-${width}.png`);
        if (!fs.existsSync(basePng)) {
          differences += 1;
          lines.push(`- ${url} @${width}: new page, no baseline image`);
          continue;
        }
        const result = await comparePngs(browser, fs.readFileSync(basePng), png);
        if (result.changed > 0 || result.sizeChanged) {
          differences += 1;
          const file = `${name}-${width}-compare.png`;
          fs.writeFileSync(path.join(args.out, file), Buffer.from(result.image, 'base64'));
          const share = ((result.changed / result.total) * 100).toFixed(2);
          lines.push(`- ${url} @${width}: ${result.changed} pixels differ (${share}%)${result.sizeChanged ? ', page size changed' : ''}; ${file}`);
        }
        if (text !== null) {
          const baseTxt = path.join(args.baseline, `${name}.txt`);
          const before = fs.existsSync(baseTxt) ? normalizeText(fs.readFileSync(baseTxt, 'utf8')) : '';
          const diff = textDiff(before, text);
          if (diff.length > 0) {
            differences += 1;
            fs.writeFileSync(path.join(args.out, `${name}.txt.diff`), `${diff.join('\n')}\n`);
            lines.push(`- ${url}: text differs in ${diff.length} lines; ${name}.txt.diff`);
          }
        }
      }
    }
  } finally {
    await browser.close();
  }

  if (args.baseline) {
    const captured = new Set(pages.map((page) => page.name));
    for (const file of fs.readdirSync(args.baseline)) {
      const match = file.match(new RegExp(`^(.+)-${TEXT_WIDTH}\\.png$`));
      if (match && !captured.has(match[1])) {
        differences += 1;
        lines.push(`- ${match[1]}: in the baseline, missing from sitemap.xml`);
      }
    }
    const report = [`# Public page comparison: ${site.href}`, '', `Baseline: ${path.resolve(args.baseline)}`, `Page clock: ${clock.toISOString()}`, `Pages: ${pages.length}`, '',
      ...(lines.length ? lines : ['No differences.']), ''].join('\n');
    fs.writeFileSync(path.join(args.out, 'report.md'), report);
    process.stdout.write(report);
  } else {
    process.stdout.write([`Captured ${pages.length} pages into ${path.resolve(args.out)} (page clock ${clock.toISOString()})`, ...lines, ''].join('\n'));
  }
  if (differences > 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
