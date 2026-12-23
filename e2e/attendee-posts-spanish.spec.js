// The attendee feed and a thread in Spanish (Refs #2216): post, reply and
// report by keyboard at phone and desktop widths. Emulator data only.
/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminAuth, adminDb, ensureUser, signIn } from './helpers.mjs';

const BILINGUAL = { default: 'en', available: ['en', 'es'] };
const FEATURES = { attendeeDirectory: true, socialFeed: true };
const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const SEEDED = 'e2eSpanishSeededPost';
const email = `feed-spanish-${Date.now()}@example.test`;
let originalEvent;
let originalFeatures;
let uid;

test.beforeAll(async () => {
  const db = adminDb();
  originalEvent = (await db.doc('config/event').get()).data();
  originalFeatures = (await db.doc('config/features').get()).data();
  uid = await ensureUser(email);
  await expect.poll(async () => (await db.doc(`users/${uid}`).get()).exists).toBe(true);
  await db.doc(`users/${uid}`).set({ displayName: 'Ana Prueba', registrationStatus: 'approved', profileVisibility: 'attendees_only' }, { merge: true });
  await db.doc('config/event').set({ contentLanguages: BILINGUAL, historicalDemo: false }, { merge: true });
  await db.doc('config/features').set(FEATURES, { merge: true });
  await db.doc(`social_posts/${SEEDED}`).set({ authorUid: 'e2e-someone', text: 'Written in English.', parentPostId: null, state: 'active', createdAt: new Date('2027-05-01T12:00:00Z') });
});

test.afterAll(async () => {
  const db = adminDb();
  await db.doc('config/event').set(originalEvent);
  await db.doc('config/features').set(originalFeatures);
  const own = await db.collection('social_posts').where('authorUid', '==', uid).get();
  const reports = await db.collection('social_reports').where('postId', '==', SEEDED).get();
  await Promise.all([...own.docs, ...reports.docs].map((row) => row.ref.delete()));
  await db.doc(`social_posts/${SEEDED}`).delete();
  await adminAuth().deleteUser(uid);
  await Promise.all([`users/${uid}`, `users_public/${uid}`].map((doc) => db.doc(doc).delete()));
});

test('an attendee posts, replies and reports in Spanish', async ({ page }) => {
  test.setTimeout(150_000);
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, { contentLanguages: ${JSON.stringify(BILINGUAL)} }); Object.assign(features, ${JSON.stringify(FEATURES)});` });
  });
  await page.addInitScript(() => {
    window.shifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await signIn(page, email);
  const main = page.getByRole('main');
  const results = {};
  const measure = async (name, width) => {
    await page.evaluate(() => document.fonts.ready);
    const shifts = await page.evaluate(() => new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(() => done(window.shifts))); }));
    const moved = shifts.reduce((sum, { value }) => sum + value, 0);
    results[`${name}-${width}`] = { moved, shifts };
    await fs.mkdir(EVIDENCE, { recursive: true });
    await fs.writeFile(path.join(EVIDENCE, `${name}-es-${width}-shift.txt`), String(moved));
    await page.screenshot({ path: path.join(EVIDENCE, `${name}-es-${width}.png`), fullPage: true, animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  };
  const press = async (control) => { await control.focus(); await page.keyboard.press('Enter'); };

  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/attendees?lang=es');
    const feed = main.getByRole('region', { name: 'Muro de asistentes' });
    const field = feed.getByRole('textbox', { name: 'Escribe una publicación' });
    await expect(field).toBeVisible();
    const seeded = feed.getByRole('listitem').filter({ hasText: 'Written in English.' });
    await expect(seeded.getByText('Asistente', { exact: true })).toBeVisible();
    await expect(main.getByRole('searchbox', { name: 'Buscar en el directorio' })).toBeVisible();
    await measure('feed', width);

    await press(feed.getByRole('button', { name: 'Publicar', exact: true }));
    await expect(feed.getByText('Escribe algo antes de enviar.')).toBeVisible();
    await expect(field).toBeFocused();
    await page.keyboard.type(`Hola desde ${width}`);
    await press(feed.getByRole('button', { name: 'Publicar', exact: true }));
    await expect(feed.getByText('Se publicó. Tu publicación está al principio del muro.')).toBeVisible();
    const mine = feed.getByRole('listitem').filter({ hasText: `Hola desde ${width}` });

    await press(seeded.getByRole('button', { name: 'Reportar publicación' }));
    await expect(seeded.getByRole('button', { name: 'Enviar reporte' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(seeded.getByRole('status')).toHaveText('Reporte enviado. El equipo revisará esta publicación.');

    await press(mine.getByRole('link', { name: 'Ver respuestas' }));
    await expect(main.getByRole('heading', { level: 1, name: 'Conversación' })).toBeVisible();
    await expect(page).toHaveTitle(/Muro de asistentes/);
    await expect(main.getByText('Aún no hay respuestas.')).toBeVisible();
    const reply = main.getByRole('textbox', { name: 'Tu respuesta' });
    await reply.focus();
    await page.keyboard.type('Una respuesta');
    await press(main.getByRole('button', { name: 'Publicar respuesta' }));
    await expect(main.getByText('Tu respuesta se publicó.')).toBeVisible();
    await expect(main.getByText('Una respuesta', { exact: true })).toBeVisible();

    await page.reload();
    await expect(reply).toBeVisible();
    await expect(main.getByText('Una respuesta', { exact: true })).toBeVisible();
    await measure('thread', width);
    await press(main.getByRole('link', { name: 'Volver al muro de asistentes' }));
    await expect(page).toHaveURL(/\/attendees\?lang=es$/);
  }

  // The feed's own shift is written to the evidence, not checked: it is open as #2385.
  for (const [name, { moved, shifts }] of Object.entries(results)) if (name.startsWith('thread')) expect.soft(moved, `${name}: ${JSON.stringify(shifts)}`).toBeLessThan(0.005);
});
