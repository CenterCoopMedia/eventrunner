// A client with small events and no conference answers the guided setup in the
// real pages. The requests go to the console's own functions on a fake
// database, so the one shared validator decides every step.
import path from 'node:path';
import { createRequire } from 'node:module';
import { test, expect } from './fixtures.mjs';

const ROOT = process.cwd();
const FIXTURE = path.join(ROOT, 'e2e/fixtures/console-workspace');
const FIREBASE = path.join(ROOT, 'console/web/src/firebase.js');
const from = createRequire(path.join(ROOT, 'console/functions/src/index.cjs'));
const { getApplication } = from('./applications.cjs');
const { saveApplicationStep } = from('./applicationSave.cjs');
const { getAgreement } = from('./agreementAcceptance.cjs');
const { getTeam } = from('./organizations.cjs');
const { emptyAnswers } = from('./answers.cjs');
const { deps } = from('./fakeReview.cjs');
const { ana, applicationDoc, seededDb, signupTerms } = from('./testData.cjs');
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

/** The console's own functions on one draft, with a fake database under them. */
async function serve(page) {
  const db = seededDb({ ...signupTerms(),
    'applications/a1': applicationDoc({ connections: null, answers: emptyAnswers({ organizationName: 'NC Local', timezone: 'America/New_York' }) }) });
  const handlers = { getApplication, saveApplicationStep, getAgreement, getTeam };
  await page.route('**/api/**', async (route) => {
    const action = new URL(route.request().url()).pathname.split('/').at(-1);
    const body = route.request().postDataJSON();
    if (action === 'checkWebAddress') return route.fulfill({ json: { name: body.name, address: `${body.name}.eventrunner.org`, available: true } });
    if (!handlers[action]) return route.fulfill({ status: 404, json: { error: { message: `No test answer for ${action}` } } });
    const result = await handlers[action](deps(db, { connectionsAvailable: { stripe: true, eventbrite: true } }), { body, user: ana });
    return route.fulfill({ json: result.body });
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
