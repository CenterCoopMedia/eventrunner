// How many documents a page view, an edit and an idle scheduled job read
// (read-counts.mjs says why and what to do when a count changes).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { test, expect, editAsAgent } from './fixtures.mjs';
import { ADMIN_EMAIL, adminAuth, adminDb, adminIdToken, PROJECT_ID, signIn } from './helpers.mjs';
import { buildBundle } from './bundle.mjs';
import { seed } from './global-setup.mjs';
import { countPageReads, emptyDatabase, expectReads, idleJobReads, jobsDb, jobsEnv, pageReads, runFunction } from './read-counts.mjs';

const { internals: { COLLECTIONS } } = createRequire(import.meta.url)('../functions/src/maintenance/retention.cjs');

test.use({ bundled: true });

// The browser treats a page that the test serves as one from outside this
// computer, and asks before it lets that page reach the emulators.
const CONTEXT = { baseURL: process.env.E2E_BUNDLE_URL, serviceWorkers: 'block', permissions: ['local-network-access'] };

test.describe.serial('page views and one edit', () => {
  const block = () => adminDb().doc('cmsContent/hero__subtitle');
  const versions = () => adminDb().doc('config/content_versions');
  let site;
  let context;
  let admin;

  // The counts need the seeded site as it is before any other spec. Every spec
  // file can run first, so the files after this one can start from it too.
  // The suite's own bundle carries no content versions. This is a site after
  // its deploy: versions tracked, and a build of the content as it is now.
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    site = fs.mkdtempSync(path.join(os.tmpdir(), 'read-counts-'));
    const generated = path.join(site, 'src', 'generated');
    fs.cpSync(process.env.E2E_GENERATED_DIR, generated, { recursive: true });
    await emptyDatabase(PROJECT_ID);
    const { users } = await adminAuth().listUsers();
    await adminAuth().deleteUsers(users.map(({ uid }) => uid));
    const suiteDir = process.env.E2E_GENERATED_DIR;
    process.env.E2E_GENERATED_DIR = generated;
    try { await seed(); } finally { process.env.E2E_GENERATED_DIR = suiteDir; }
    await versions().set({ tracked: true }, { merge: true });
    execFileSync('node', ['scripts/generate-content.cjs', '--out', generated], { stdio: 'inherit' });
    buildBundle(path.join(site, 'dist'), { ...process.env, E2E_GENERATED_DIR: generated });
    context = await browser.newContext(CONTEXT);
    await editAsAgent(context);
    admin = await context.newPage();
  });

  test.afterAll(async () => {
    await context?.close();
    await versions().delete();
    fs.rmSync(site, { recursive: true, force: true });
  });

  const serve = (page) => page.route(`${process.env.E2E_BUNDLE_URL}/**`, (route) => {
    const file = path.join(site, 'dist', new URL(route.request().url()).pathname);
    return route.fulfill({ path: fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(site, 'dist', 'index.html') });
  });

  async function homeView(browser, text) {
    const visitor = await browser.newContext(CONTEXT);
    const page = await visitor.newPage();
    // Long before the seeded event: the page of an event day can read more.
    await page.clock.install({ time: '2027-01-15T12:00:00Z' });
    await serve(page);
    await countPageReads(page);
    await page.goto('/');
    const reads = await pageReads(page);
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    await visitor.close();
    return reads;
  }

  test('the home page before and after one edit, and the edit', async ({ browser }) => {
    test.setTimeout(180_000);
    const original = (await block().get()).data().value;
    const edited = `${original} (edited)`;
    const reads = { 'home page, first view': await homeView(browser, original) };

    const served = runFunction({ codebase: 'functions', name: 'routeMeta', html: path.join(site, 'dist', 'index.html') }, { EVENT_PUBLIC_URL: 'https://example.test' });
    expect(served.answer.status).toBe(200);
    reads['home page, its HTML from a cold server'] = served.reads;

    await serve(admin);
    await countPageReads(admin);
    await signIn(admin, ADMIN_EMAIL);
    // The first sign-in creates the account's record.
    await expect.poll(async () => (await adminDb().collection('users').get()).size).toBe(1);
    await admin.goto('/admin/pages/home/sections/hero/blocks/subtitle');
    await expect(admin.getByRole('heading', { level: 1 })).toBeVisible();
    const open = await pageReads(admin);
    // Left out: the editor's hold is read once or twice, by whether its claim
    // or its listener reaches the server first.
    reads['admin, open one text'] = Object.fromEntries(Object.entries(open).filter(([name]) => !name.startsWith('edit_holds')));

    const token = await adminIdToken();
    const call = (name, body) => {
      const { answer, reads: read } = runFunction({ codebase: 'functions', name, token, body });
      expect(answer.status, answer.body).toBe(200);
      return { body: JSON.parse(answer.body), read };
    };
    const edit = (value) => {
      const saved = call('cmsUpdateContent', { collection: 'cmsContent', section: 'hero', field: 'subtitle', fields: { value } });
      const published = call('cmsPublish', { collection: 'cmsContent', docIds: ['hero__subtitle'], reviewedAt: { cmsContent: { hero__subtitle: saved.body.savedAt } } });
      return [saved.read, published.read];
    };
    [reads['admin, save one text'], reads['admin, publish one text']] = edit(edited);
    const after = await pageReads(admin);
    reads['admin, the open editor during that save and publish'] = Object.fromEntries(Object.entries(after)
      .map(([name, count]) => [name, count - (open[name] ?? 0)]).filter(([, count]) => count > 0));
    reads['home page, first view after one edit'] = await homeView(browser, edited);
    edit(original);
    expectReads('site', reads);
  });
});

test('an idle run of each scheduled job of a site', async () => {
  test.setTimeout(180_000);
  const db = await jobsDb('functions');
  const env = { ...process.env, ...jobsEnv('functions') };
  execFileSync('node', ['scripts/init-event.cjs', '--answers', 'e2e/fixtures/answers.json', '--admin', ADMIN_EMAIL, '--skip-branding'], { env });
  execFileSync('node', ['scripts/seed-demo-event.cjs'], { env });
  // Records in every other collection, with nothing due: a job that reads a
  // whole collection to find work then shows it in its count.
  const batch = db.batch();
  for (const name of Object.keys(COLLECTIONS).filter((path) => !path.includes('/'))) {
    if (!(await db.collection(name).limit(1).get()).empty) continue;
    for (let i = 0; i < 5; i += 1) batch.set(db.collection(name).doc(`idle-${i}`), { note: 'nothing to do' });
  }
  await batch.commit();
  expectReads('idle site job', idleJobReads('functions', {}, {
    'processTicketSyncQueue, Stripe connected': ['processTicketSyncQueue', {
      EVENT_TICKETING_PROVIDER: 'stripe', EVENT_TICKETING_EVENT_ID: 'idle', EVENT_STRIPE_ACCOUNT_ID: 'acct_idle', EVENT_STRIPE_MODE: 'test', TICKETING_API_TOKEN: 'sk_test_idle',
    }],
  }));
});
