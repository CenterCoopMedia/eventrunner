// The attendee directory and a profile in Spanish (Refs #2216): labels,
// keyboard and layout shift at phone and desktop widths.
/* global document, getComputedStyle, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb } from './helpers.mjs';

const BILINGUAL = { default: 'en', available: ['en', 'es'] };
const FEATURES = { attendeeDirectory: true, publicAttendeeProfiles: true };
const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const PEOPLE = {
  'users_public/e2e-es-ana': { displayName: 'Ana Prueba', jobTitle: 'Editor', organization: 'Example Desk', bio: 'Written in English.', profileVisibility: 'public' },
  'users_public/e2e-es-beto': { displayName: 'Beto Prueba', organization: 'Second Desk', profileVisibility: 'public' },
};
// More people than the loading frame has rows, as at a real event.
for (let index = 0; index < 24; index += 1) {
  const name = `${'CDEFGHIJKLMN'[index % 12]}ora Prueba ${index}`;
  PEOPLE[`users_public/e2e-es-more-${index}`] = { displayName: name, organization: 'Example Desk', profileVisibility: 'public' };
}
let originalEvent;
let originalFeatures;

test.beforeAll(async () => {
  const db = adminDb();
  originalEvent = (await db.doc('config/event').get()).data();
  originalFeatures = (await db.doc('config/features').get()).data();
  await db.doc('config/event').set({ contentLanguages: BILINGUAL, historicalDemo: false }, { merge: true });
  await db.doc('config/features').set(FEATURES, { merge: true });
  await Promise.all(Object.entries(PEOPLE).map(([doc, data]) => db.doc(doc).set(data)));
});

test.afterAll(async () => {
  const db = adminDb();
  await db.doc('config/event').set(originalEvent);
  await db.doc('config/features').set(originalFeatures);
  await Promise.all(Object.keys(PEOPLE).map((doc) => db.doc(doc).delete()));
});

for (const width of [390, 1440]) test(`the attendee directory has Spanish labels at ${width}px`, async ({ page }) => {
  test.setTimeout(90_000);
  // A published site is built with its languages and features.
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, { contentLanguages: ${JSON.stringify(BILINGUAL)} }); Object.assign(features, ${JSON.stringify(FEATURES)});` });
  });
  await page.setViewportSize({ width, height: 844 });
  await page.addInitScript(() => {
    window.shifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const main = page.getByRole('main');
  const results = {};
  const measure = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    const shifts = await page.evaluate(() => new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(() => done(window.shifts))); }));
    const moved = shifts.reduce((sum, { value }) => sum + value, 0);
    results[name] = { moved, shifts };
    await fs.mkdir(EVIDENCE, { recursive: true });
    await fs.writeFile(path.join(EVIDENCE, `${name}-es-${width}-shift.txt`), String(moved));
    await page.screenshot({ path: path.join(EVIDENCE, `${name}-es-${width}.png`), fullPage: true, animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  };

  await page.goto('/attendees?lang=es');
  await expect(main.getByRole('heading', { level: 1, name: 'Asistentes' })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Ana Prueba' })).toBeVisible();
  await measure('attendees');
  if (width === 1440) {
    // The card is as high as its own text, not as the directory beside it.
    const spare = await main.getByRole('complementary').evaluate((card) => {
      const style = getComputedStyle(card);
      return card.getBoundingClientRect().bottom - card.lastElementChild.getBoundingClientRect().bottom - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth);
    });
    expect(Math.abs(spare)).toBeLessThan(1);
  }

  const search = main.getByRole('searchbox', { name: 'Buscar en el directorio' });
  await search.focus();
  await page.keyboard.type('Beto');
  await expect(main.getByText('1 asistente coincide con “Beto”')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(main.getByRole('button', { name: 'Borrar la búsqueda' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  if (width === 390) {
    // A phone folds the filter behind one line where people come first.
    await main.getByRole('button', { name: 'Organización: todas' }).focus();
    await page.keyboard.press('Enter');
  }
  await main.getByRole('checkbox', { name: /Second Desk/ }).focus();
  await page.keyboard.press('Space');
  await expect(main.getByRole('link', { name: 'Ana Prueba' })).toBeHidden();
  const clear = main.getByRole('button', { name: 'Quitar el filtro de organización' });
  await clear.focus();
  await page.keyboard.press('Enter');

  await page.goto('/attendees/e2e-es-ana?lang=es');
  await expect(main.getByRole('heading', { level: 1, name: 'Ana Prueba' })).toBeVisible();
  await measure('attendee');
  const back = main.getByRole('link', { name: 'Volver al directorio' });
  await back.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/attendees\?lang=es$/);

  for (const [name, { moved, shifts }] of Object.entries(results)) expect.soft(moved, `${name}: ${JSON.stringify(shifts)}`).toBeLessThan(0.005);
});

test('a directory that never answers still shows the profile card on a phone', async ({ page }) => {
  await page.route(/google\.firestore\.v1\.Firestore/, () => {});
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nObject.assign(features, ${JSON.stringify(FEATURES)});` });
  });
  await page.goto('/attendees');
  const card = page.getByRole('complementary', { name: 'Your profile' });
  await expect(page.locator('main aside')).toBeAttached();
  await expect(card).toBeHidden();
  await expect(card).toBeVisible({ timeout: 15_000 });
});
