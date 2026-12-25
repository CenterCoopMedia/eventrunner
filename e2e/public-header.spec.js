// Hosted rendering proof for #944. The baseline loads the PR base's real
// Header and CSS; both sources use the same fixture, fonts and viewports.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test, expect } from './fixtures.mjs';

const ROOT = process.cwd();
const SOURCE = path.join(ROOT, 'apps/web/src');
const EVIDENCE = path.join(ROOT, 'test-results/admin-visual-evidence');
const NAME = '2027 NC News & Information Summit';
const WIDTHS = [390, 768, 1280, 1920];
let server;
let origin;
let base;

test.beforeAll(async () => {
  const event = process.env.GITHUB_EVENT_PATH
    ? JSON.parse(await fs.readFile(process.env.GITHUB_EVENT_PATH, 'utf8')) : null;
  base = event?.pull_request?.base?.sha;
  const baseline = new Map();
  if (base) {
    for (const name of ['components/Header.jsx', 'index.css', 'generated/theme.css']) {
      baseline.set(`${SOURCE}/${name}?header-before`, execFileSync('git', ['show', `${base}:apps/web/src/${name}`], { encoding: 'utf8' }));
    }
  }
  const { createServer } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const { default: tailwindcss } = await import('tailwindcss');
  const { default: autoprefixer } = await import('autoprefixer');
  const { default: tailwind } = await import('../apps/web/tailwind.config.js');
  const { default: configureWeb } = await import('../apps/web/vite.config.js');
  const webConfig = configureWeb({ command: 'serve', mode: 'development', isSsrBuild: false });
  expect(webConfig.optimizeDeps.include).toEqual(expect.arrayContaining(['shared/theme', 'shared/time']));
  server = await createServer({
    configFile: false, root: path.join(ROOT, 'e2e/fixtures/public-header'),
    publicDir: path.join(ROOT, 'apps/web/public'),
    plugins: [{ name: 'public-header-baseline', enforce: 'pre', load(id) { return baseline.get(id) ?? null; } }, react()],
    css: { postcss: { plugins: [tailwindcss({ ...tailwind,
      content: [`${SOURCE}/**/*.{js,jsx}`, `!${SOURCE}/**/*.test.{js,jsx}`] }), autoprefixer()] } },
    // The Header's imports reach app modules that read the generated snapshot.
    resolve: { alias: webConfig.resolve.alias },
    optimizeDeps: webConfig.optimizeDeps,
    define: { 'globalThis.HEADER_SOURCE': JSON.stringify(SOURCE) },
    server: { host: '127.0.0.1', port: 0, fs: { allow: [ROOT] } },
  });
  await server.listen();
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  await fs.mkdir(EVIDENCE, { recursive: true });
});
test.afterAll(async () => { await server?.close(); });

for (const variant of ['standard', 'masthead', 'compact', 'minimal']) {
  for (const logo of ['wide', 'square', 'none']) {
    test(`${variant} header fits with ${logo} logo`, async ({ page }, testInfo) => {
      await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const metrics = [];
      for (const source of base ? ['before', 'after'] : ['after']) {
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          await page.goto(`${origin}/?variant=${variant}&logo=${logo}&source=${source}`);
          const home = page.getByRole('link', { name: NAME, exact: true });
          await expect(home).toBeVisible();
          await expect(home).toHaveAttribute('href', '/');
          await page.evaluate(() => globalThis.document.fonts.ready);
          await page.locator('header img').evaluateAll((images) => Promise.all(images.map((image) => image.decode())));
          // Read the structured tree before checking focus or taking evidence.
          const snapshot = await page.locator('header').ariaSnapshot();
          expect(snapshot).toContain(NAME);
          await home.focus();
          await expect(home).toBeFocused();
          if (width === 390) await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeVisible();
          const measured = await page.locator('header').evaluate((header) => {
            // The standard header can hold two copies of the identity, one
            // display: none at each width; measure the one that renders. The
            // icon's own link is aria-hidden and repeats the name's link.
            const shown = (selector, root = header) => [...root.querySelectorAll(selector)]
              .find((node) => node.getClientRects().length > 0) ?? null;
            const link = shown('a:not([aria-hidden])');
            const title = shown('.site-header-title, .sr-only')
              ?? link.querySelector('.inline-flex') ?? link;
            const box = title?.getBoundingClientRect();
            const style = title && globalThis.getComputedStyle(title);
            const words = [];
            if (title && style.position !== 'absolute') {
              for (const text of title.childNodes) {
                if (text.nodeType !== globalThis.Node.TEXT_NODE) continue;
                for (const match of text.textContent.matchAll(/\S+/g)) {
                  const range = globalThis.document.createRange();
                  range.setStart(text, match.index);
                  range.setEnd(text, match.index + match[0].length);
                  words.push({ word: match[0], lines: new Set([...range.getClientRects()].map((rect) => rect.y)).size,
                    width: range.getBoundingClientRect().width });
                }
              }
            }
            const logo = shown('img');
            const logoBox = logo?.getBoundingClientRect();
            // Beside the icon, the standard header stacks the name and the date
            // line in one column; the icon is centred on that column.
            const stack = shown('.site-header-identity-block.flex > :last-child')?.getBoundingClientRect();
            const stage = header.querySelector('.stage').getBoundingClientRect();
            return {
              width: globalThis.innerWidth,
              // The root box is the width the stage lays out in. clientWidth leaves out
              // the held scrollbar gutter (index.css, #1947) while no scrollbar shows.
              layoutWidth: globalThis.document.documentElement.getBoundingClientRect().width,
              rootFontSize: parseFloat(globalThis.getComputedStyle(globalThis.document.documentElement).fontSize),
              stageWidth: stage.width,
              stageX: stage.x,
              scrollWidth: globalThis.document.documentElement.scrollWidth,
              linkRight: link.getBoundingClientRect().right,
              linkFragments: [...link.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0).length,
              titleHeight: box?.height ?? 0,
              lineHeight: style ? parseFloat(style.lineHeight) : 0,
              titleScrollHeight: title.scrollHeight,
              titleScrollWidth: title.scrollWidth,
              titleClientWidth: title.clientWidth,
              logoRatio: logoBox ? logoBox.width / logoBox.height : null,
              logoMid: logoBox ? logoBox.top + logoBox.height / 2 : null,
              titleMid: box ? box.top + box.height / 2 : null,
              stackMid: stack ? stack.top + stack.height / 2 : null,
              naturalLogoRatio: logo ? logo.naturalWidth / logo.naturalHeight : null,
              screenReaderOnly: style?.position === 'absolute', words,
            };
          });
          metrics.push({ source, width, ...measured });
          await page.screenshot({ path: path.join(EVIDENCE, `public-header--${source}--${variant}--${logo}--${width}.png`), animations: 'disabled' });
          if (source === 'before') continue;
          expect(measured.stageWidth).toBeCloseTo(Math.min(measured.layoutWidth * 0.95, measured.rootFontSize * 72), 0);
          expect(measured.stageX).toBeCloseTo((measured.layoutWidth - measured.stageWidth) / 2, 0);
          expect(measured.scrollWidth).toBeLessThanOrEqual(width);
          expect(measured.linkRight).toBeLessThanOrEqual(width);
          expect(measured.linkFragments).toBeGreaterThan(0);
          if (logo !== 'none') expect(measured.logoRatio).toBeCloseTo(measured.naturalLogoRatio, 2);
          if (variant !== 'minimal' || logo === 'none') {
            expect(measured.screenReaderOnly).toBe(width === 390 && logo !== 'none');
            if (!measured.screenReaderOnly) {
              expect(measured.titleHeight).toBeGreaterThan(0);
              // The whole name shows, on as many lines as it needs.
              expect(measured.titleScrollHeight).toBeLessThanOrEqual(measured.titleHeight + measured.lineHeight / 4);
              expect(measured.words.every((word) => word.lines === 1), JSON.stringify(measured.words)).toBe(true);
              expect(measured.titleClientWidth).toBeGreaterThanOrEqual(Math.max(...measured.words.map((word) => word.width)));
              // The icon beside the name is centred on it,
              // or on the name and date column where the two stack beside it.
              if (logo === 'square') expect(Math.abs(measured.logoMid - (measured.stackMid ?? measured.titleMid))).toBeLessThanOrEqual(1);
            }
          }
        }
      }
      const evidence = JSON.stringify({ base, variant, logo, metrics }, null, 2);
      await fs.writeFile(path.join(EVIDENCE, `public-header-${variant}-${logo}.json`), evidence);
      await testInfo.attach('header-rendering', { body: evidence, contentType: 'application/json' });
    });
  }
}

// Header logo choice (#1167): "Logo only" and "Logo and name" at phone and
// desktop widths. The home link keeps the event name either way.
for (const variant of ['standard', 'masthead', 'compact']) {
  for (const identity of ['logo', 'both']) {
    test(`${variant} header with a wide logo shows ${identity === 'logo' ? 'the logo only' : 'the logo and the name'}`, async ({ page }) => {
      await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${origin}/?variant=${variant}&logo=wide&identity=${identity}&source=after`);
        const home = page.getByRole('link', { name: NAME, exact: true });
        await expect(home).toBeVisible();
        await page.evaluate(() => globalThis.document.fonts.ready);
        await page.locator('header img').evaluateAll((images) => Promise.all(images.map((image) => image.decode())));
        const measured = await page.locator('header').evaluate((header) => {
          const logo = header.querySelector('img').getBoundingClientRect();
          const title = header.querySelector('.site-header-title');
          const box = title.getBoundingClientRect();
          return {
            logo: { top: logo.top, bottom: logo.bottom, right: logo.right, height: logo.height, width: logo.width },
            title: { top: box.top, left: box.left, width: box.width },
            titleHidden: globalThis.getComputedStyle(title).position === 'absolute',
            scrollWidth: globalThis.document.documentElement.scrollWidth,
            titleRight: box.right,
            menuLeft: [...header.querySelectorAll('button')].find((b) => b.textContent.includes('Menu'))
              ?.getBoundingClientRect().left ?? null,
          };
        });
        await page.screenshot({ path: path.join(EVIDENCE, `public-header-logo--${variant}--${identity}--${width}.png`), animations: 'disabled' });
        expect(measured.scrollWidth).toBeLessThanOrEqual(width);
        expect(measured.logo.height).toBeGreaterThan(0);
        expect(measured.logo.width / measured.logo.height).toBeCloseTo(240 / 48, 1);
        if (identity === 'logo') {
          expect(measured.titleHidden).toBe(true);
        } else {
          expect(measured.titleHidden).toBe(false);
          expect(measured.title.width).toBeGreaterThan(0);
          // Beside the logo on a desktop, under it on a phone.
          if (width === 390) {
            expect(measured.title.top).toBeGreaterThanOrEqual(measured.logo.bottom - 1);
            // A long name ends before the Menu button instead of running under it.
            if (measured.menuLeft !== null) expect(measured.titleRight).toBeLessThanOrEqual(measured.menuLeft);
          }
          else expect(measured.title.left).toBeGreaterThanOrEqual(measured.logo.right);
        }
      }
    });
  }
}
