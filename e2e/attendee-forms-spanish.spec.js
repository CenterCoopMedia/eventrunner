// The registration questions, the ticket claim and the profile in Spanish (Refs #2216):
// by keyboard, at phone and desktop widths, with a slow network.
/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb, ensureUser, signIn } from './helpers.mjs';

const BILINGUAL = { default: 'en', available: ['en', 'es'] };
const EVIDENCE = path.resolve('test-results/admin-visual-evidence');

async function screenshot(page, name) {
  await fs.mkdir(EVIDENCE, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(EVIDENCE, `${name}.png`), animations: 'disabled' });
}

async function assertPageFits(page) {
  const width = await page.evaluate(() => ({ viewport: document.documentElement.getBoundingClientRect().width, page: document.documentElement.scrollWidth }));
  expect(width.page).toBeLessThanOrEqual(width.viewport + 1);
}

/** The layout shift since the page opened, kept beside the pictures. */
async function expectStill(page, name) {
  await page.evaluate(() => document.fonts.ready);
  const shifts = await page.evaluate(() => new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(() => done(window.shifts))); }));
  const moved = shifts.reduce((sum, { value }) => sum + value, 0);
  await fs.mkdir(EVIDENCE, { recursive: true });
  await fs.writeFile(path.join(EVIDENCE, `${name}-shift.txt`), String(moved));
  expect(moved, JSON.stringify(shifts)).toBeLessThan(0.005);
}

test.describe.serial('attendee forms in Spanish', () => {
  const eventRef = () => adminDb().doc('config/event');
  const formRef = () => adminDb().doc('config/registration_form');
  let originalEvent;
  let originalForm;
  const tickets = [];

  test.beforeAll(async () => {
    originalEvent = (await eventRef().get()).data();
    originalForm = (await formRef().get()).data() ?? null;
    await eventRef().set({ contentLanguages: BILINGUAL, historicalDemo: false }, { merge: true });
    await formRef().set({ revision: 1, standard: { organization: { enabled: true, required: true }, photoConsent: { enabled: true, required: false } }, custom: [] });
  });
  test.afterAll(async () => {
    if (originalEvent) await eventRef().set(originalEvent);
    if (originalForm) await formRef().set(originalForm);
    else await formRef().delete();
    await Promise.all(tickets.flatMap((id) => [adminDb().doc(`tickets/${id}`).delete(), adminDb().doc(`ticket_answers/${id}`).delete()]));
  });

  test.beforeEach(async ({ page }) => {
    // A bilingual site is built with its languages, so its header holds their row.
    await page.route(/\/generated\/eventConfig\.js/, async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace('export const eventConfig = {', `$& contentLanguages: ${JSON.stringify(BILINGUAL)},`);
      await route.fulfill({ response, body });
    });
    // The answers these pages wait for come late.
    await page.route(/\/(ticketingCatalog|ticketingMyTickets|ticketingVerifyOrder)(\?|$)/, async (route) => {
      await new Promise((done) => { setTimeout(done, 1000); });
      await route.continue();
    });
  });

  for (const width of [390, 1440]) test(`the forms read in Spanish at ${width}px`, async ({ page }) => {
    const stamp = `${width}-${Date.now()}`;
    const email = `es-forms-${stamp}@example.test`;
    const uid = await ensureUser(email);
    const ticketId = `e2e-es-${stamp}`;
    tickets.push(ticketId);
    await adminDb().doc(`tickets/${ticketId}`).set({
      externalId: ticketId, orderId: `ES-${stamp}`, provider: 'manual', status: 'valid', email, firstName: 'Ana', lastName: 'Prueba', ticketClass: 'General', claimedByUid: uid, claimedAt: new Date(),
    });
    await page.setViewportSize({ width, height: 844 });
    await signIn(page, email);
    await page.addInitScript(() => {
      window.shifts = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
      }).observe({ type: 'layout-shift', buffered: true });
    });
    const pressKey = async (control) => { await control.focus(); await page.keyboard.press('Enter'); };

    await page.goto('/registration?lang=es');
    const next = page.getByRole('button', { name: 'Siguiente: Resumen' });
    await expect(next).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Completa tu inscripción' })).toBeVisible();
    await expectStill(page, `registration-es-${width}`);
    await pressKey(next);
    await expect(page.getByLabel('Organización (obligatoria)')).toBeFocused();
    await expect(page.getByText('Responde esta pregunta.')).toBeVisible();
    await assertPageFits(page);
    await screenshot(page, `registration-es-${width}-1-questions`);
    await page.keyboard.type('Redacción');
    await pressKey(next);
    await expect(page.getByText('Tus respuestas están guardadas. Puedes cambiarlas hasta que cierre la inscripción.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Resumen' })).toBeFocused();
    await assertPageFits(page);
    await screenshot(page, `registration-es-${width}-2-review`);

    await page.goto('/ticket/claim?lang=es');
    const order = page.getByLabel('Número de pedido');
    await expect(order).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Reclama tu entrada' })).toBeVisible();
    await expectStill(page, `claim-es-${width}`);
    await order.focus();
    await page.keyboard.type('NO-EXISTE');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Ninguna entrada coincide con ese número de pedido.');
    await expect(page.getByRole('alert')).toBeFocused();
    await assertPageFits(page);
    await screenshot(page, `claim-es-${width}-1-refused`);
    await order.fill(`ES-${stamp}`);
    await pressKey(page.getByRole('button', { name: 'Reclamar entrada' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Entrada reclamada' })).toBeVisible();
    await screenshot(page, `claim-es-${width}-2-claimed`);

    await page.goto('/profile?lang=es');
    const name = page.getByLabel('Nombre', { exact: true });
    await expect(name).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: /^(Completa tu|Tu) perfil$/ })).toBeVisible();
    await expectStill(page, `profile-es-${width}`);
    await assertPageFits(page);
    await screenshot(page, `profile-es-${width}-1-form`);
    const save = page.getByRole('button', { name: 'Guardar perfil' });
    await name.fill('');
    await pressKey(save);
    await expect(name).toBeFocused();
    await expect(page.getByText('Escribe el nombre que quieres que vean otros asistentes.')).toBeVisible();
    await page.keyboard.type('Ana Prueba');
    await page.getByRole('radio', { name: /^Solo asistentes/ }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('radio', { name: /^Nadie/ })).toBeChecked();
    await screenshot(page, `profile-es-${width}-2-visibility`);
    await pressKey(save);
    await expect(page.getByText('Perfil guardado.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cerrar el aviso' })).toBeVisible();
    await screenshot(page, `profile-es-${width}-3-saved`);
    expect((await adminDb().doc(`users/${uid}`).get()).data()).toMatchObject({ displayName: 'Ana Prueba', profileVisibility: 'private' });
  });
});
