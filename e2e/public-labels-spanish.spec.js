// The speakers, updates and sponsors pages in Spanish (Refs #2216): labels,
// keyboard and layout shift at phone and desktop widths.
/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb } from './helpers.mjs';

const BILINGUAL = { default: 'en', available: ['en', 'es'] };
const FEATURES = { speakers: true, updates: true, sponsors: true, schedule: true };
const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const RECORDS = {
  'speakers_public/e2e-es-speaker': { id: 'e2e-es-speaker', slug: 'e2e-es-speaker', displayName: 'Ana Prueba', jobTitle: 'Editor', organization: 'Example Desk', bio: 'Written in English.' },
  'cmsUpdates/e2e-es-pinned': { title: 'Pinned note', body: 'Written in English.', visible: true, pinned: true, publishAt: new Date('2027-05-01T12:00:00Z') },
  'cmsUpdates/e2e-es-dated': { title: 'Dated note', body: 'Written in English.', visible: true, publishAt: new Date('2027-04-01T12:00:00Z') },
  'cmsOrganizations/e2e-es-desk': { name: 'Example Desk', tier: 'Gold', visible: true, order: 900, bio: 'Written in English.', url: 'https://example.org' },
};
let originalEvent;
let originalFeatures;

test.beforeAll(async () => {
  const db = adminDb();
  originalEvent = (await db.doc('config/event').get()).data();
  originalFeatures = (await db.doc('config/features').get()).data();
  await db.doc('config/event').set({ contentLanguages: BILINGUAL, historicalDemo: false }, { merge: true });
  await db.doc('config/features').set(FEATURES, { merge: true });
  await Promise.all(Object.entries(RECORDS).map(([doc, data]) => db.doc(doc).set(data)));
});

test.afterAll(async () => {
  const db = adminDb();
  await db.doc('config/event').set(originalEvent);
  await db.doc('config/features').set(originalFeatures);
  await Promise.all(Object.keys(RECORDS).map((doc) => db.doc(doc).delete()));
});

for (const width of [390, 1440]) test(`the public pages have Spanish labels at ${width}px`, async ({ page }) => {
  test.setTimeout(90_000);
  // A published site is built with its languages and records, so its first
  // paint has them. The seeded build has neither.
  const built = (collection) => JSON.stringify(Object.entries(RECORDS).filter(([doc]) => doc.startsWith(`${collection}/`)).map(([doc, data]) => ({ id: doc.split('/')[1], ...data })));
  // The site lists each visible update, so the build holds them all: one that
  // only the database has comes in late and moves the footer (#2625).
  const updates = (await adminDb().collection('cmsUpdates').where('visible', '==', true).get()).docs.map((doc) => {
    const { publishAt = null, ...data } = doc.data();
    return { id: doc.id, ...data, publishAt: publishAt?.toDate?.() ?? publishAt };
  });
  for (const [file, addition] of Object.entries({
    eventConfig: `Object.assign(eventConfig, { contentLanguages: ${JSON.stringify(BILINGUAL)} }); Object.assign(features, ${JSON.stringify(FEATURES)});`,
    speakersData: `speakers.push(...${built('speakers_public')});`,
    updatesData: `updatesData.splice(0, Infinity, ...${JSON.stringify(updates)});`,
    organizationsData: `organizationsData.push(...${built('cmsOrganizations')});`,
  })) await page.route(`**/src/generated/${file}.js*`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\n${addition}` });
  });
  await page.setViewportSize({ width, height: 844 });
  await page.addInitScript(() => {
    window.shifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const main = page.getByRole('main');
  const visit = async (address, name, ready) => {
    await page.goto(`${address}?lang=es`);
    await expect(ready()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const shifts = await page.evaluate(() => new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(() => done(window.shifts))); }));
    const moved = shifts.reduce((sum, { value }) => sum + value, 0);
    await fs.mkdir(EVIDENCE, { recursive: true });
    await fs.writeFile(path.join(EVIDENCE, `${name}-es-${width}-shift.txt`), String(moved));
    await page.screenshot({ path: path.join(EVIDENCE, `${name}-es-${width}.png`), fullPage: true, animations: 'disabled' });
    const fits = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.getBoundingClientRect().width);
    expect(fits).toBeLessThanOrEqual(1);
    return { moved, shifts };
  };
  const press = async (control) => { await control.focus(); await page.keyboard.press('Enter'); };
  const results = {};

  results.speakers = await visit('/speakers', 'speakers', () => main.getByRole('link', { name: 'Ana Prueba' }));
  results.speaker = await visit('/speakers/e2e-es-speaker', 'speaker', () => main.getByRole('heading', { level: 1, name: 'Ana Prueba' }));
  await press(main.getByRole('link', { name: '← Volver a ponentes' }));
  await expect(page).toHaveURL(/\/speakers\?lang=es$/);

  results.updates = await visit('/updates', 'updates', () => main.getByRole('heading', { level: 2, name: 'Fijadas' }));
  await expect(main.getByRole('heading', { level: 2, name: 'abril de 2027' })).toBeVisible();
  results.update = await visit('/updates/e2e-es-dated', 'update', () => main.getByRole('heading', { level: 1, name: 'Dated note' }));
  await press(main.getByRole('link', { name: '← Volver a novedades' }));
  await expect(page).toHaveURL(/\/updates\?lang=es$/);

  results.sponsors = await visit('/sponsors', 'sponsors', () => main.getByRole('link', { name: 'Leer más sobre Example Desk' }));
  results.sponsor = await visit('/sponsors/e2e-es-desk', 'sponsor', () => main.getByRole('heading', { name: 'Sobre Example Desk' }));
  await expect(main.getByText('Nivel', { exact: true })).toBeVisible();
  await press(main.getByRole('link', { name: /^← Volver a / }));
  await expect(page).toHaveURL(/\/sponsors\?lang=es$/);

  for (const [name, { moved, shifts }] of Object.entries(results)) expect.soft(moved, `${name}: ${JSON.stringify(shifts)}`).toBeLessThan(0.005);
});
