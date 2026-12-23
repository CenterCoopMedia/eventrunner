// Hosted visual evidence for the client console. The isolated Vite server
// renders the production routes without an Auth SDK or a live backend.
// Its Firebase replacement is test-only; the console build never loads it.
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';

const ROOT = process.cwd();
const FIXTURE = path.join(ROOT, 'e2e/fixtures/console-workspace');
const FIREBASE = path.join(ROOT, 'console/web/src/firebase.js');
const EVIDENCE = path.join(ROOT, 'test-results/admin-visual-evidence');
const APPLICATION_PATH = '/organizations/visual-newsroom/applications/visual-gathering';
const ORGANIZATIONS = [
  { id: 'visual-newsroom', name: 'Community Newsroom', role: 'owner', createdAt: '2026-10-08T12:00:00.000Z' },
  { id: 'visual-collaborative', name: 'Independent Media Collaborative', role: 'editor', createdAt: '2026-10-15T12:00:00.000Z' },
  { id: 'visual-network', name: 'Regional Reporting and Community Engagement Network', role: 'editor', createdAt: '2026-10-22T12:00:00.000Z' },
];

function application(status = 'ready') {
  return {
    id: 'visual-gathering', orgId: 'visual-newsroom', status,
    answers: { site: { kind: 'conference' }, event: { name: 'Community News Gathering' }, tickets: { choice: 'spreadsheet' } },
    address: 'community-gathering.example.test',
    acceptance: status === 'draft' ? null : { name: 'Alex Organizer', at: '2026-11-01T12:00:00.000Z' },
    myRole: 'owner', operator: true, canEdit: status === 'draft', canWithdraw: status === 'draft',
    progress: { site: true, organization: false },
    errors: {}, build: status === 'building' ? { failed: false, current: 'web-address', done: 3, total: 13, step: 4,
      phrase: 'Setting up your web address', startedAt: '2026-11-04T15:00:00.000Z', delayed: false } : null,
    connections: { canChange: false, canDisconnect: false, stripe: { connected: false }, eventbrite: { connected: false } },
  };
}

let server;
let origin;

test.beforeAll(async () => {
  const { createServer } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  // configFile is off, so reuse the Console's resolver and prebundle list.
  const { default: consoleConfig } = await import('../console/web/vite.config.js');
  server = await createServer({
    configFile: false,
    root: FIXTURE,
    plugins: [
      {
        name: 'console-visual-fixture',
        enforce: 'pre',
        resolveId(source, importer) {
          if (importer && source.startsWith('.') && path.resolve(path.dirname(importer.split('?')[0]), source) === FIREBASE) {
            return path.join(FIXTURE, 'firebase.js');
          }
          return null;
        },
      },
      react(),
    ],
    resolve: consoleConfig.resolve,
    optimizeDeps: consoleConfig.optimizeDeps,
    server: { host: '127.0.0.1', port: 0, fs: { allow: [ROOT] } },
    define: {
      'import.meta.env.VITE_CONSOLE_API_BASE': JSON.stringify(''),
      'import.meta.env.VITE_CONSOLE_HELP_EMAIL': JSON.stringify('support@example.test'),
      'import.meta.env.VITE_CONSOLE_HELP_NAME': JSON.stringify('the hosting team'),
    },
  });
  await server.listen();
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  await fs.mkdir(EVIDENCE, { recursive: true });
});

test.afterAll(async () => { await server?.close(); });

test('console directories and application progress are readable across widths and color schemes', async ({ page }) => {
  test.setTimeout(120_000);
  let currentApplication = application();
  let releaseDirectory;
  const directoryReady = new Promise((resolve) => { releaseDirectory = resolve; });
  const browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const action = url.pathname.split('/').at(-1);
    if (action === 'listOrganizations') await directoryReady;
    const responses = {
      listOrganizations: { operator: true, organizations: ORGANIZATIONS.slice(0, 2), allOrganizations: ORGANIZATIONS },
      getApplication: { application: currentApplication },
      getTeam: { organization: ORGANIZATIONS[0] },
      listApplications: { applications: [currentApplication] },
    };
    expect(Object.hasOwn(responses, action), `Unexpected console request: ${action}`).toBe(true);
    await route.fulfill({ json: responses[action] });
  });

  for (const width of [1440, 390, 320]) {
    for (const colorScheme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto(origin);
      if (width === 1440 && colorScheme === 'light') {
        await expect(page.getByRole('status')).toHaveText('Loading your organizations.');
        await expect(page.locator('.console-spinner')).toHaveCSS('animation-name', 'none');
        const loadingWidth = await page.locator('.masthead-inner').evaluate((element) => element.clientWidth);
        await page.screenshot({ path: path.join(EVIDENCE, 'console-organizations-loading-1440-light.png'), fullPage: true });
        releaseDirectory();
        await expect(page.getByRole('heading', { name: 'All organizations' })).toBeVisible();
        await expect(page.locator('.masthead-inner')).toHaveJSProperty('clientWidth', loadingWidth);
      }
      await expect(page.getByRole('heading', { name: 'All organizations' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Review requests' })).toHaveAttribute('href', '/review');
      const directory = page.getByRole('list', { name: 'Your organizations' });
      const organizationLink = directory.getByRole('link', { name: 'Community Newsroom', exact: true });
      await expect(organizationLink).toHaveAccessibleDescription('Owner');
      await expect(page.locator('html')).toHaveJSProperty('scrollWidth', width);
      await page.screenshot({ path: path.join(EVIDENCE, `console-organizations-${width}-${colorScheme}.png`), fullPage: true });

      if (width === 1440 && colorScheme === 'light') {
        await page.getByRole('button', { name: 'Sign out' }).focus();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Refresh organizations' })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(organizationLink).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('heading', { level: 1, name: 'Community Newsroom' })).toBeVisible();
      }

      await page.goto(`${origin}${APPLICATION_PATH}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Community News Gathering' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Open your admin panel' })).toHaveAttribute('href', 'https://community-gathering.example.test/admin');
      await expect(page.getByRole('complementary', { name: 'Setup progress' }).locator('[aria-current="step"]')).toHaveText('Your site is readyDone');
      await expect(page.getByRole('link', { name: 'Read the agreement' })).toHaveAttribute('href', `${APPLICATION_PATH}/accepted-agreement`);
      await expect(page.locator('html')).toHaveJSProperty('scrollWidth', width);
      await page.screenshot({ path: path.join(EVIDENCE, `console-application-${width}-${colorScheme}.png`), fullPage: true });
    }
  }

  currentApplication = application('draft');
  await page.goto(`${origin}${APPLICATION_PATH}`);
  await expect(page.getByRole('link', { name: 'Continue the setup' })).toHaveAttribute('href', `${APPLICATION_PATH}/organization`);
  await expect(page.getByRole('button', { name: 'Withdraw the request' })).toBeVisible();
  currentApplication = application('building');
  await page.goto(`${origin}${APPLICATION_PATH}`);
  await expect(page.getByText('You can close this page')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Setup progress' }).locator('[aria-current="step"]')).toHaveText('We are building your siteNow');
  await expect(page.getByRole('status')).toHaveText('Step 2 of 7. Now: Setting up your web address. Next: Setting up email and tickets.');
  const progress = page.getByRole('progressbar', { name: 'Build progress' });
  await expect(progress).toHaveAttribute('value', '1');
  await expect(progress).toHaveAttribute('max', '7');
  await expect(page.locator('.build-note .wb-body')).toHaveCSS('animation-name', 'none');
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 320);
    await expect(page.locator('.build-note .wait-buddy')).not.toBeVisible();
    const bounds = await progress.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
    await expect(progress).toHaveCSS('animation-name', 'none');
    await expect(progress).toHaveCSS('transition-duration', '0s');
    await page.screenshot({ path: path.join(EVIDENCE, `console-building-320-${colorScheme}-reduced-motion.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(page.locator('.build-note .wait-buddy')).toBeVisible();
  await expect(page.locator('.build-note .wb-body')).toHaveCSS('animation-name', 'wb-bob');
  currentApplication = { ...application('building'), build: { failed: true, needsReconnect: false, needsHelp: true } };
  await page.goto(`${origin}${APPLICATION_PATH}`);
  await expect(page.getByText('The build did not finish', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  currentApplication = { ...currentApplication, operator: false };
  await page.goto(`${origin}${APPLICATION_PATH}`);
  await expect(page.getByText('We are still setting up your site. There is nothing you need to do.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  // The still page-heading mascot is decorative; loading and build indicators must be gone.
  await expect(page.locator('.console-loading .wait-buddy, .build-note .wait-buddy')).toHaveCount(0);
  expect(browserErrors).toEqual([]);
});

test('status withdrawal and settings saves keep their outcome beside the action', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const settings = { gcpFolder: 'folders/123456789012', billingAccount: '012345-6789AB-CDEF01', region: 'us-central1' };
  let finishWithdrawal;
  let finishSettings;
  const withdrawalPending = new Promise((done) => { finishWithdrawal = done; });
  const settingsPending = new Promise((done) => { finishSettings = done; });
  let withdrawals = 0;
  let saves = 0;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const action = url.pathname.split('/').at(-1);
    if (action === 'getApplication') return route.fulfill({ json: { application: application('draft') } });
    if (action === 'withdrawApplication') {
      withdrawals += 1;
      await withdrawalPending;
      return route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'The request could not be withdrawn. Try again.' } } });
    }
    if (action === 'getConsoleSettings') return route.fulfill({ json: { settings, settingsRevision: 0,
      agreement: { version: 1, title: 'Event hosting agreement', body: 'A synthetic agreement for this fixture.', savedAt: '2026-11-01T12:00:00.000Z' } } });
    if (action === 'saveConsoleSettings') {
      saves += 1;
      await settingsPending;
      return route.fulfill({ json: { settings: route.request().postDataJSON().settings, settingsRevision: 1, changed: true } });
    }
    throw new Error(`Unexpected console action: ${action}`);
  });
  await page.goto(`${origin}${APPLICATION_PATH}`);
  await page.getByRole('button', { name: 'Withdraw the request' }).click();
  await page.getByRole('button', { name: 'Yes, withdraw' }).click();
  await expect(page.getByRole('button', { name: 'Withdrawing…' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  finishWithdrawal();
  await expect(page.getByRole('alert')).toHaveText('The request could not be withdrawn. Try again.');
  await expect(page.getByRole('alert')).toBeInViewport();
  await expect(page.getByRole('group', { name: 'Withdraw the request' })).toBeVisible();
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 390);
  await page.screenshot({ path: path.join(EVIDENCE, 'console-withdraw-failure-390-light.png') });

  await page.goto(`${origin}/review/settings`);
  await page.getByLabel('Region').fill('us-east1');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByLabel('Region')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled();
  finishSettings();
  await expect(page.getByRole('status')).toHaveText('Settings saved. New sites will use them.');
  await expect(page.getByRole('status')).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Save settings' })).toBeInViewport();
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 390);
  await page.screenshot({ path: path.join(EVIDENCE, 'console-settings-saved-390-light.png') });
  await page.getByLabel('Region').fill('us-central1');
  await expect(page.getByText('The settings are saved. New builds use them.')).toHaveCount(0);
  expect(withdrawals).toBe(1);
  expect(saves).toBe(1);
  expect(errors).toEqual([]);
});
