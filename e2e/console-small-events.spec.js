// A client with small events and no conference answers the guided setup in the
// real pages. The requests go to the console's own functions on a fake
// database, so the one shared validator decides every step.
import path from 'node:path';
import { createRequire } from 'node:module';
import { test, expect } from './fixtures.mjs';

const ROOT = process.cwd();
const FIXTURE = path.join(ROOT, 'e2e/fixtures/console-workspace');
const FIREBASE = path.join(ROOT, 'console/web/src/firebase.js');
const { HANDLERS, smallEventsServer } = createRequire(import.meta.url)('./console-small-events-server.cjs');
const SETUP = '/organizations/o1/applications/a1';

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
        name: 'console-small-events-fixture',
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
});

test.afterAll(async () => { await server?.close(); });

/** The console's own functions behind the pages (console-small-events-server.cjs). */
async function serve(page, { beforeSave } = {}) {
  const { db, answer } = smallEventsServer();
  await page.route('**/api/**', async (route) => {
    const action = new URL(route.request().url()).pathname.split('/').at(-1);
    const body = route.request().postDataJSON();
    if (action === 'checkWebAddress') return route.fulfill({ json: { name: body.name, address: `${body.name}.eventrunner.org`, available: true } });
    if (action === 'saveApplicationStep') await beforeSave?.();
    if (!HANDLERS[action]) return route.fulfill({ status: 404, json: { error: { message: `No test answer for ${action}` } } });
    return route.fulfill({ json: await answer(action, body) });
  });
  return db;
}

test('small events: the first question leaves out Your event and Tickets, and the answers open the agreement', async ({ page }) => {
  const db = await serve(page);
  const heading = (name) => expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  const next = (name) => page.getByRole('button', { name: `Next: ${name}` }).click();
  await page.goto(`${origin}${SETUP}/site`);
  await heading('What will you run?');

  // Nothing chosen: the step says what it needs.
  await next('Your organization');
  await expect(page.locator('#f-site-kind-error')).toHaveText('Choose what you will run.');
  await page.goto(`${origin}${SETUP}/site`);
  const nav = page.getByRole('navigation', { name: 'Setup steps' });
  await expect(nav.getByRole('listitem')).toHaveCount(2);
  // The answer adds steps under the first two. Nothing on the page moves.
  const places = async () => [
    await nav.getByText('What will you run?').boundingBox(), await nav.getByText('Your organization').boundingBox(),
    await page.getByRole('radio', { name: /^A conference/ }).boundingBox(), await page.getByText('Need a hand?').boundingBox(),
  ].map(({ x, y }) => [x, y]);
  const before = await places();
  await page.getByRole('radio', { name: /^Small events/ }).check();
  await expect(nav.getByRole('link', { name: /Your home page/ })).toBeVisible();
  await expect(nav.getByRole('link', { name: /Your event|Tickets/ })).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText('Saved.');
  expect(await places()).toEqual(before);

  await next('Your organization');
  await heading('Your organization');
  await page.getByLabel('Mailing address').fill('1 Main Street\nRaleigh, NC 27601');
  await next('Your home page');
  await heading('Your home page');
  await page.getByLabel('What your organization does').fill('Training for local newsrooms.');
  await next('Your web address');
  await heading('Your web address');
  await page.getByLabel('Name', { exact: true }).fill('nclocal');
  await next('Your team');
  await heading('Your team');
  await next('Email');
  await heading('Email');
  await expect(page.getByLabel('Sender name')).toHaveValue('NC Local');
  await page.getByLabel('Reply address').fill('ops@nclocal.org');
  await next('Review');
  await heading('Review');
  await expect(page.getByRole('region', { name: 'Your home page' })).toContainText('Training for local newsrooms.');
  await expect(page.getByRole('region', { name: /Your event|Tickets/ })).toHaveCount(0);
  await next('Agreement');
  await heading('Agreement');
  await expect(page.getByRole('article', { name: 'Test small events agreement' })).toContainText('Small events test paragraph.');

  const { answers } = db.read('applications/a1');
  expect(answers.site).toEqual({ kind: 'smallEvents' });
  expect(answers.organizer).toEqual({ summary: 'Training for local newsrooms.', description: '', contactEmail: '', timezone: 'America/New_York' });

  // The steps of a conference have no page here, and a change of mind brings them back.
  await page.goto(`${origin}${SETUP}/tickets`);
  await heading('What will you run?');
  await page.getByRole('radio', { name: /^A conference/ }).check();
  await expect(nav.getByRole('link', { name: /Your event To do/ })).toBeVisible();
  await expect(nav.getByText('Finish the answers that need attention first.')).toBeVisible();
});

test('a phone keeps the tapped field during a save and takes a pasted address whole', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true });
  const page = await context.newPage();
  let holding = null;
  await serve(page, { beforeSave: () => holding?.promise });
  const hold = () => {
    holding = {};
    holding.promise = new Promise((resolve) => { holding.release = () => { holding = null; resolve(); }; });
    return holding;
  };
  const appIs = (state) => page.evaluate((value) => {
    Object.defineProperty(globalThis.document, 'visibilityState', { configurable: true, value });
    globalThis.document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  // The real clipboard, filled the way another app fills it.
  const copy = (text) => page.evaluate((value) => {
    const box = globalThis.document.body.appendChild(globalThis.document.createElement('textarea'));
    box.value = value;
    box.select();
    globalThis.document.execCommand('copy');
    box.remove();
  }, text);

  await page.goto(`${origin}${SETUP}/site`);
  await page.getByRole('radio', { name: /^A conference/ }).check();
  await expect(page.getByRole('status')).toHaveText('Saved.');
  await page.goto(`${origin}${SETUP}/event`);
  const address = page.getByLabel('Venue address');
  const venue = page.getByLabel('Venue name');

  // Next waits for its save, and the reader taps a field.
  let save = hold();
  await page.getByLabel('Event name').fill('Excellence Awards');
  await page.getByRole('button', { name: /^Next:/ }).tap();
  await address.tap();
  await expect(address).toBeFocused();
  save.release();
  await expect(page.getByRole('status')).toHaveText('Saved.');
  await expect(address).toBeFocused();

  // The reader copies in another app, which starts a save, and comes back.
  const lines = 'Community Hall\n1 Main Street\nSuite 200\nRaleigh, NC 27601';
  await page.getByLabel('Short name').fill('Awards');
  save = hold();
  await appIs('hidden');
  await copy(lines);
  await appIs('visible');
  await address.tap();
  await page.keyboard.press('ControlOrMeta+V');
  save.release();
  await expect(address).toHaveValue(lines);
  await venue.tap();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(venue).toHaveValue('Community Hall 1 Main Street Suite 200 Raleigh, NC 27601');
  expect(await venue.evaluate((field) => field.validationMessage)).toBe('');

  await copy('x'.repeat(1100));
  await venue.fill('');
  await venue.tap();
  await page.keyboard.press('ControlOrMeta+V');
  await expect.poll(() => venue.evaluate((field) => field.validationMessage)).toBe('This field holds 1000 characters. The end of your text did not fit.');
  await page.keyboard.press('Backspace');
  expect(await venue.evaluate((field) => field.validationMessage)).toBe('');

  // An email field hides its selection, so a replaced address is not a cut one.
  await page.goto(`${origin}${SETUP}/email`);
  const reply = page.getByLabel('Reply address');
  const paste = async (text) => {
    await copy(text);
    await reply.focus();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('ControlOrMeta+V');
    await expect(reply).toHaveValue(text.slice(0, 1000));
    // The message, when there is one, follows the paste by one task.
    await page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
    return reply.evaluate((field) => field.validity.customError);
  };
  await reply.fill(`${'a'.repeat(600)}@example.org`);
  expect(await paste(`${'b'.repeat(600)}@example.org`)).toBe(false);
  expect(await paste(`${'c'.repeat(1100)}@example.org`)).toBe(true);
  await context.close();
});

test('loading a setup step moves nothing on the page', async ({ page }) => {
  await page.addInitScript(() => {
    globalThis.shifts = 0;
    new globalThis.PerformanceObserver((list) => {
      for (const entry of list.getEntries()) globalThis.shifts += entry.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.setViewportSize({ width: 390, height: 780 });
  await serve(page);
  await page.goto(`${origin}${SETUP}/site`);
  await page.getByRole('radio', { name: /^A conference/ }).check();
  await expect(page.getByRole('status')).toHaveText('Saved.');
  // Slow enough that the loading line paints before each answer.
  await page.route('**/api/**', async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    await route.fallback();
  });
  for (const [step, ready] of [['event', 'Event name'], ['web-address', 'Name'], ['team', 'Email address']]) {
    await page.goto(`${origin}${SETUP}/${step}`);
    await expect(page.getByLabel(ready, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Next:/ })).toBeVisible();
    await expect(page.getByText('Need a hand?')).toBeVisible();
    expect(await page.evaluate(() => globalThis.shifts), step).toBe(0);
  }
});

test('the report form says when it did not load, opens on a second try and keeps the text on the page', async ({ page }) => {
  await page.addInitScript(() => {
    globalThis.shifts = 0;
    new globalThis.PerformanceObserver((list) => {
      for (const entry of list.getEntries()) globalThis.shifts += entry.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.setViewportSize({ width: 390, height: 780 });
  await serve(page);
  let blocked = 0;
  await page.route('**/ReportProblemForm.jsx*', (route) => {
    blocked += 1;
    return route.abort();
  });
  await page.goto(`${origin}${SETUP}/site`);
  await page.getByRole('radio', { name: /^A conference/ }).check();
  await page.getByRole('button', { name: 'Next: Your organization' }).click();
  await page.getByLabel('Organization name').fill('River News');
  await expect(page.getByRole('status')).toHaveText('Saved.');
  await page.evaluate(() => { globalThis.shifts = 0; });
  // The page asked for the form by itself, before any tap.
  await expect.poll(() => blocked).toBeGreaterThan(0);
  const report = page.getByRole('dialog', { name: 'Report a problem' });
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByRole('button', { name: 'Report a problem' }).click();
  await expect(report.getByRole('alert')).toContainText('The form did not load.');
  await page.unroute('**/ReportProblemForm.jsx*');
  await report.getByRole('button', { name: 'Try again' }).click();
  await expect(report.getByLabel('What happened?')).toBeFocused();
  await page.keyboard.type('The date');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Account', exact: true })).toBeFocused();
  await expect(page.getByLabel('Organization name')).toHaveValue('River News');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByRole('button', { name: 'Report a problem' }).click();
  await expect(report.getByLabel('What happened?')).toHaveValue('The date');
  await expect(report.getByLabel('What happened?')).toBeFocused();
  expect(await page.evaluate(() => globalThis.shifts)).toBe(0);
});
