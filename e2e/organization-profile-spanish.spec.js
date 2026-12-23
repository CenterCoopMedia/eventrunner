// A representative's organization page in Spanish (Refs #2216): labels,
// keyboard and layout shift at phone and desktop widths.
/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

const BILINGUAL = { default: 'en', available: ['en', 'es'] };
const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const ORG = 'e2e-es-organization';
const email = `organization-spanish-${Date.now()}@example.test`;
let originalEvent;
let uid;

test.beforeAll(async () => {
  const db = adminDb();
  originalEvent = (await db.doc('config/event').get()).data();
  await db.doc('config/event').set({ contentLanguages: BILINGUAL, historicalDemo: false }, { merge: true });
  uid = await ensureUser(email);
  await db.doc(`cmsOrganizations/${ORG}`).set({ name: 'Example Desk', tier: 'Gold', order: 900, description: 'Written in English.', url: 'https://example.org/', visible: true, revision: 1, publishedBy: 'e2e' });
  await db.doc(`organization_representatives/${uid}`).set({ uid, email, organizationId: ORG, grantedBy: 'e2e', grantedAt: new Date() });
});

test.afterAll(async () => {
  const db = adminDb();
  await db.doc('config/event').set(originalEvent);
  await Promise.all([`cmsOrganizations/${ORG}`, `organization_edit_requests/${ORG}`, `organization_representatives/${uid}`, `users/${uid}`, `users_public/${uid}`].map((doc) => db.doc(doc).delete()));
  const logs = await db.collection('admin_logs').where('docPath', '==', `organization_edit_requests/${ORG}`).get();
  await Promise.all(logs.docs.map((row) => row.ref.delete()));
  await adminAuth().deleteUser(uid);
});

test('a representative edits an organization in Spanish', async ({ page }) => {
  test.setTimeout(120_000);
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, { contentLanguages: ${JSON.stringify(BILINGUAL)} });` });
  });
  await page.addInitScript(() => {
    window.shifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await signIn(page, email);
  const main = page.getByRole('main');
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/profile/organization?lang=es');
    await expect(main.getByRole('heading', { level: 1, name: 'Example Desk' })).toBeVisible();
    await expect(page).toHaveTitle(/^Tu organización/);
    await page.evaluate(() => document.fonts.ready);
    const shifts = await page.evaluate(() => new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(() => done(window.shifts))); }));
    const moved = shifts.reduce((sum, { value }) => sum + value, 0);
    await fs.mkdir(EVIDENCE, { recursive: true });
    await fs.writeFile(path.join(EVIDENCE, `organization-es-${width}-shift.txt`), String(moved));
    await page.screenshot({ path: path.join(EVIDENCE, `organization-es-${width}.png`), fullPage: true, animations: 'disabled' });
    expect.soft(moved, JSON.stringify(shifts)).toBeLessThan(0.005);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.getBoundingClientRect().width)).toBeLessThanOrEqual(1);

    const site = main.getByRole('textbox', { name: 'Sitio web' });
    await site.focus();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('example');
    await page.keyboard.press('Tab');
    await expect(main.getByRole('button', { name: 'Enviar a revisión' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(main.getByText('Escribe un enlace que empiece por http:// o https://.')).toBeVisible();
    await expect(site).toBeFocused();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(`https://example.org/${width}`);
    await page.keyboard.press('Enter');
    await expect(main.getByRole('status').filter({ hasText: 'Tus cambios esperan revisión.' })).toBeVisible();
    await expect(page.getByText('Cambios enviados. El equipo del evento los revisa antes de que aparezcan.')).toBeVisible();
  }
});
