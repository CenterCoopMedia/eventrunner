// The speaker dashboard and the profile steps in Spanish (Refs #2216):
// labels, keyboard and layout shift at phone and desktop widths. A late
// checklist answer moves nothing, in both languages (#2396).
/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

const BILINGUAL = { default: 'en', available: ['en', 'es'] };
const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const stamp = Date.now();
const SPEAKER = `e2e-es-speaker-${stamp}`;
const SESSION = `${SPEAKER}-session`;
const email = `speaker-spanish-${stamp}@example.test`;
let originalEvent;
let uid;

test.beforeAll(async () => {
  const db = adminDb();
  originalEvent = (await db.doc('config/event').get()).data();
  await db.doc('config/event').set({ contentLanguages: BILINGUAL, historicalDemo: false }, { merge: true });
  uid = await ensureUser(email);
  const at = new Date();
  await db.doc(`users/${uid}`).set({ uid, email, displayName: 'Rae Okonkwo', visibility: 'private', registrationStatus: 'approved', speakerId: SPEAKER, createdAt: at, updatedAt: at });
  await db.doc(`speakers/${SPEAKER}`).set({ firstName: 'Rae', lastName: 'Okonkwo', slug: SPEAKER, email, status: 'approved', uid, createdAt: at, updatedAt: at });
  await db.doc(`cmsSchedule/${SESSION}`).set({ title: 'Written in English', speakerIds: [SPEAKER], dayId: 'day-1', startTime: '14:00', endTime: '15:00', visible: true, order: 900, materialCount: 0 });
});

test.afterAll(async () => {
  const db = adminDb();
  await db.doc('config/event').set(originalEvent);
  await Promise.all([`cmsSchedule/${SESSION}`, `speakers/${SPEAKER}`, `speakers_public/${SPEAKER}`, `users/${uid}`, `users_public/${uid}`].map((doc) => db.doc(doc).delete()));
  await adminAuth().deleteUser(uid);
});

test.beforeEach(async ({ page }) => {
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, { contentLanguages: ${JSON.stringify(BILINGUAL)} });` });
  });
});

async function settledShift(page, name) {
  await page.evaluate(() => document.fonts.ready);
  const shifts = await page.evaluate(() => new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(() => done(window.shifts))); }));
  const moved = shifts.reduce((sum, { value }) => sum + value, 0);
  await fs.mkdir(EVIDENCE, { recursive: true });
  await fs.writeFile(path.join(EVIDENCE, `${name}-shift.txt`), String(moved));
  await page.screenshot({ path: path.join(EVIDENCE, `${name}.png`), fullPage: true, animations: 'disabled' });
  expect.soft(moved, JSON.stringify(shifts)).toBeLessThan(0.005);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
}

for (const width of [390, 1440]) {
  test(`a speaker uses the dashboard and the profile steps in Spanish at ${width} px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      window.shifts = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 120)) });
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await signIn(page, email);
    await page.setViewportSize({ width, height: 844 });
    const main = page.getByRole('main');

    await page.goto('/speaker/dashboard?lang=es');
    await expect(main.getByRole('heading', { level: 1, name: 'Panel de ponente' })).toBeVisible();
    await expect(page).toHaveTitle(/^Panel de ponente/);
    await expect(main.getByText('0 de 3 tareas completas')).toBeVisible();
    await settledShift(page, `speaker-dashboard-es-${width}`);
    await main.getByRole('tab', { name: 'Detalles' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(main.getByText('Esta sesión no tiene otros ponentes en el programa.')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(main.getByRole('tab', { name: 'Materiales' })).toBeFocused();
    await expect(main.getByText('No se han enviado materiales para esta sesión.')).toBeVisible();
    await page.keyboard.press('End');
    await expect(main.getByRole('textbox', { name: 'Puntos de conversación' })).toBeEnabled();
    await main.getByRole('button', { name: 'Guardar los puntos de conversación' }).focus();
    await page.keyboard.press('Enter');
    await expect(main.getByText('Escribe entre 1 y 10000 caracteres.')).toBeVisible();
    await expect(main.getByRole('textbox', { name: 'Puntos de conversación' })).toBeFocused();

    await page.goto('/speaker/profile?lang=es');
    await expect(main.getByRole('heading', { level: 2, name: 'Sobre ti' })).toBeVisible();
    await expect(page).toHaveTitle(/^Tu perfil de ponente/);
    await settledShift(page, `speaker-profile-es-${width}`);
    const name = main.getByRole('textbox', { name: 'Nombre', exact: true });
    await name.focus();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');
    await main.getByRole('button', { name: 'Siguiente: Biografía y foto' }).focus();
    await page.keyboard.press('Enter');
    await expect(main.getByRole('alert')).toHaveText('Escribe el nombre que quieres que aparezca en el programa.');
    await expect(name).toBeFocused();
    await page.keyboard.type(`Rae ${width}`);
    await main.getByRole('button', { name: 'Siguiente: Biografía y foto' }).focus();
    await page.keyboard.press('Enter');
    await expect(main.getByRole('heading', { level: 2, name: 'Biografía y foto' })).toBeFocused();
    await expect(main.getByText('Guardado para revisión.')).toBeVisible();
  });
}

// The place of the sessions is compared, and not only the layout shift: a
// shift counts for less when the sessions are near the edge of the screen.
for (const width of [390, 1440]) for (const language of ['en', 'es']) for (const result of ['answer', 'failure']) {
  test(`a late ${result} does not move the sessions at ${width}px in ${language}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    await signIn(page, email);
    const { promise: held, resolve: release } = Promise.withResolvers();
    await page.route('**/listSessionMaterials', async (route) => {
      const headers = {
        'access-control-allow-origin': new URL(page.url()).origin,
        'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck',
      };
      if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
      await held;
      if (result === 'failure') await route.abort();
      else await route.fulfill({ headers, json: { materials: [{ id: 'sent', reviewStatus: 'pending' }] } });
    });
    await page.goto(`/speaker/dashboard?lang=${language}`);
    const steps = page.locator('section[aria-labelledby="speaker-action-items-heading"] [role="region"]');
    const sessions = page.locator('#speaker-sessions-heading');
    await expect(sessions).toBeVisible({ timeout: 20_000 });
    await expect(steps).toHaveAttribute('aria-busy', 'true');
    await page.evaluate(() => document.fonts.ready);
    const top = () => sessions.evaluate((node) => node.getBoundingClientRect().top + window.scrollY);
    const before = await top();
    release();
    await expect(steps).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
    if (result === 'failure') await expect(steps.getByRole('alert')).toBeVisible();
    else await expect(steps.getByRole('listitem').last()).toContainText('✓');
    expect(await top()).toBe(before);
    await page.screenshot({ path: path.join(EVIDENCE, `late-speaker-${result}-${language}-${width}.png`), fullPage: true });
  });
}
