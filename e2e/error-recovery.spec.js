// Production React catches render failures without a window error event.
// Build the real boundary/reporter and intercept every report on hosted CI.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, FUNCTIONS_ORIGIN, adminDb, callFunction, signIn } from './helpers.mjs';

const ROOT = process.cwd();
const FIXTURE = path.join(ROOT, 'apps/web/test-fixtures/error-recovery');
const EVIDENCE = path.join(ROOT, 'test-results/admin-visual-evidence');
let server;
let output;
let origin;

test.beforeAll(async () => {
  const { build, preview } = await import('vite');
  const { default: appConfig } = await import('../apps/web/vite.config.js');
  const { default: tailwindConfig } = await import('../apps/web/tailwind.config.js');
  const { default: tailwindcss } = await import('tailwindcss');
  const { default: autoprefixer } = await import('autoprefixer');
  output = await fs.mkdtemp(path.join(os.tmpdir(), 'eventrunner-error-recovery-'));
  const config = {
    ...appConfig({ command: 'build', mode: 'production', isSsrBuild: false }),
    configFile: false,
    mode: 'production',
    root: FIXTURE,
    publicDir: path.join(ROOT, 'apps/web/public'),
    logLevel: 'error',
    css: { postcss: { plugins: [tailwindcss({
      ...tailwindConfig,
      content: [path.join(ROOT, 'apps/web/index.html'), path.join(ROOT, 'apps/web/src/**/*.{js,jsx}'), `!${path.join(ROOT, 'apps/web/src/**/*.test.{js,jsx}')}`],
    }), autoprefixer()] } },
    define: {
      'import.meta.env.VITE_DEMO_MODE': JSON.stringify('false'),
      'import.meta.env.VITE_FUNCTIONS_ORIGIN': JSON.stringify('/telemetry'),
    },
    build: { outDir: output, emptyOutDir: true },
    preview: { host: '127.0.0.1', port: 0, strictPort: true },
  };
  // Earlier fixture dev servers can leave NODE_ENV=development in this
  // worker. Vite must choose production JSX and a production env object
  // together; replacing individual expressions leaves them inconsistent.
  const previousNodeEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    await build(config);
    server = await preview(config);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  await fs.mkdir(EVIDENCE, { recursive: true });
});

test.afterAll(async () => {
  await new Promise((resolve, reject) => server ? server.httpServer.close((error) => error ? reject(error) : resolve()) : resolve());
  if (output) await fs.rm(output, { recursive: true, force: true });
});

async function intercept(page, receive = async () => ({ json: { received: true } })) {
  const reports = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/telemetry/logClientError') {
      const report = route.request().postDataJSON();
      reports.push(report);
      return route.fulfill(await receive(report));
    }
    return route.continue();
  });
  return reports;
}

for (const [area, routePath, title] of [
  ['public', '/broken', 'This page could not be shown'],
  ['admin', '/admin/broken', 'This admin page could not be shown'],
]) {
  test(`production ${area} render failures report once and keep navigation`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const reports = await intercept(page);
    await page.goto(`${origin}${routePath}`);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    if (area === 'admin') {
      expect(await page.getByRole('heading', { name: title }).evaluate((heading) => {
        const actual = globalThis.getComputedStyle(heading).fontFamily;
        heading.style.fontFamily = 'var(--admin-font-ui)';
        const expected = globalThis.getComputedStyle(heading).fontFamily;
        heading.style.removeProperty('font-family');
        return actual === expected;
      })).toBe(true);
    }
    await expect(page.getByRole('navigation', { name: area === 'admin' ? 'Admin sections' : 'Main' })).toBeVisible();
    await expect.poll(() => reports.length).toBe(1);
    expect(reports[0].context.source).toBe('react-boundary');
    expect(reports[0].context.componentStack).toBeTruthy();
    expect(reports[0].message).toBe('Synthetic production render failure');
    await page.evaluate(() => globalThis.document.fonts.ready);
    await page.screenshot({ path: path.join(EVIDENCE, `error-recovery-${area}-390.png`) });
    await page.getByRole('link', { name: 'Working page' }).click();
    await expect(page.getByRole('heading', { name: 'Working page content' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(reports).toHaveLength(1);
  });
}

test('production root and modal panels state the failed surface', async ({ page }) => {
  const reports = await intercept(page);
  await page.goto(`${origin}/layout-error`);
  await expect(page.getByRole('heading', { name: 'The site could not be shown' })).toBeVisible();
  await expect.poll(() => reports.length).toBe(1);
  await page.evaluate(() => globalThis.document.fonts.ready);
  await page.screenshot({ path: path.join(EVIDENCE, 'error-recovery-root.png') });
  for (const [routePath, title] of [
    ['/feedback-error', 'The feedback form could not open.'],
    ['/change-request-error', 'The change request form could not open.'],
  ]) {
    await page.goto(`${origin}${routePath}`);
    await expect(page.getByRole('heading', { name: 'Page content' })).toBeVisible();
    await expect(page.getByRole('alert')).toContainText(title);
    await expect(page.getByRole('heading')).toHaveCount(1);
  }
});

test('production healthy step navigation retains the answer', async ({ page }) => {
  const reports = await intercept(page);
  await page.goto(`${origin}/steps/first`);
  await page.getByRole('textbox', { name: 'Answer' }).fill('Keep this answer');
  await page.getByRole('link', { name: 'Next step' }).click();
  await expect(page).toHaveURL(`${origin}/steps/second`);
  await expect(page.getByRole('textbox', { name: 'Answer' })).toHaveValue('Keep this answer');
  expect(reports).toHaveLength(0);
});

test('a production caught error reaches the emulator and the real System errors page once', async ({ page }) => {
  const reports = await intercept(page, async (report) => {
    const response = await callFunction('logClientError', report);
    expect(response.status).toBe(201);
    return { status: response.status, json: response.body };
  });
  const url = `${origin}/reported-render-error`;
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'This page could not be shown' })).toBeVisible();
  const saved = () => adminDb().collection('system_errors').where('url', '==', url).get();
  await expect.poll(async () => (await saved()).size).toBe(1);
  expect(reports).toHaveLength(1);
  const record = (await saved()).docs[0];
  expect(record.data().kind).toBe('client-error');
  expect(JSON.parse(record.data().context).source).toBe('react-boundary');

  await page.unrouteAll({ behavior: 'wait' });
  await signIn(page, ADMIN_EMAIL);
  const listed = page.waitForResponse((response) => response.url() === `${FUNCTIONS_ORIGIN}/listSystemErrors` && response.request().method() === 'POST');
  await page.goto('/admin/system-errors');
  const payload = await (await listed).json();
  expect(payload.rows.some((row) => row.id === record.id)).toBe(true);
  // The synthetic route has no known activity. Locate its card by the safe
  // fallback, rather than assuming every browser error gets the same title.
  const cards = page.getByRole('main').getByRole('listitem').filter({
    has: page.getByRole('button', { name: 'Resolve', exact: true }),
  });
  await expect(cards).toHaveCount(payload.rows.filter((row) => !row.resolved).length);
  await expect(cards.getByRole('heading', { name: 'A browser error occurred', exact: true }).first()).toBeVisible();
});

for (const persists of [false, true]) {
  test(`production chunk ${persists ? 'alerts after the reload fails' : 'recovers without a report'}`, async ({ page }) => {
    const reports = await intercept(page, async (report) => {
      const response = await callFunction('logClientError', report);
      expect(response.status).toBe(201);
      return { status: response.status, json: response.body };
    });
    let documents = 0;
    page.on('request', (request) => {
      if (request.isNavigationRequest() && new URL(request.url()).pathname === '/chunk-error') documents += 1;
    });
    // Fail the real lazy import in the first document and, for the persistent
    // case, also after the automatic reload. A modulepreload can fetch it too.
    let failedChunk;
    await page.route('**/assets/RecoveryPage-*.js', (route) => {
      if (!persists && documents >= 2) return route.fallback();
      failedChunk = new URL(route.request().url()).pathname.split('/').at(-1);
      return route.fulfill({ status: 404 });
    });
    const saved = persists ? page.waitForResponse(`${origin}/telemetry/logClientError`) : null;
    await page.goto(`${origin}/chunk-error`, { waitUntil: 'commit' });
    // The recovery reload asks the network for the page, past any service
    // worker or cached copy of the old shell.
    await expect(page).toHaveURL(`${origin}/chunk-error?eventrunner-live=1`);
    expect(documents).toBe(2);
    expect(failedChunk).toMatch(/^RecoveryPage-.+\.js$/);
    if (persists) {
      await expect(page.getByRole('alert')).toContainText('A page file did not load.');
      expect((await saved).status()).toBe(201);
      expect(reports).toHaveLength(1);
      const entry = await page.locator('link[data-app-entry]').getAttribute('href');
      const build = entry.split('/').at(-1);
      expect(reports[0].message).toBe(
        `A page file still failed to load after automatic reload. File ${failedChunk}. Previous build ${build}. Current build ${build}.`,
      );
    } else {
      await expect(page.getByRole('heading', { name: 'Recovered page content' })).toBeVisible();
      expect(reports).toHaveLength(0);
    }
  });
}
