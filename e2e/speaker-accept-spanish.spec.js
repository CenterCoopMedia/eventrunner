// The speaker invitation in Spanish (Refs #2216): the link, the emailed code
// and the acceptance by keyboard, with layout shift at phone and desktop widths.
/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminAuth, adminDb, adminIdToken, callFunction, mailFileSize, waitForInviteToken, waitForOtpCode, waitForTaggedMail } from './helpers.mjs';

const BILINGUAL = { default: 'en', available: ['en', 'es'] };
const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const made = [];
let originalEvent;

test.beforeAll(async () => {
  const event = adminDb().doc('config/event');
  originalEvent = (await event.get()).data();
  await event.set({ contentLanguages: BILINGUAL, historicalDemo: false }, { merge: true });
});

test.afterAll(async () => {
  const db = adminDb();
  await db.doc('config/event').set(originalEvent);
  for (const { speakerId, email } of made) {
    const user = await adminAuth().getUserByEmail(email).catch(() => null);
    const invites = await db.collection('speaker_invites').where('speakerId', '==', speakerId).get();
    await Promise.all(invites.docs.map(({ ref }) => ref.delete()));
    await Promise.all([`speakers/${speakerId}`, `speakers_public/${speakerId}`].map((doc) => db.doc(doc).delete()));
    if (!user) continue;
    await adminAuth().deleteUser(user.uid);
    await Promise.all([`users/${user.uid}`, `users_public/${user.uid}`].map((doc) => db.doc(doc).delete()));
  }
});

for (const width of [390, 1440]) test(`a speaker accepts an invitation in Spanish at ${width} px`, async ({ page }) => {
  test.setTimeout(120_000);
  const email = `accept-spanish-${width}-${Date.now()}@example.test`;
  const token = await adminIdToken();
  const since = mailFileSize();
  const created = await callFunction('createSpeaker', { speaker: { firstName: 'Rae', lastName: `Okonkwo ${width}`, email, status: 'draft' } }, token);
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  made.push({ speakerId: created.body.speakerId, email });
  expect((await callFunction('sendSpeakerInvite', { speakerId: created.body.speakerId }, token)).status).toBe(200);
  const invite = await waitForInviteToken(since, email, 30_000);
  // The site offers Spanish, so the invitation is in both languages, English first (#2216).
  const invitation = await waitForTaggedMail(since, email, 'speaker.invite', 30_000);
  expect(invitation.subject).toMatch(/^You are invited to speak at .+ \/ Te invitamos a participar en /);
  expect(invitation.text).toContain(`/speaker/accept?token=${invite}&lang=es`);

  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, { contentLanguages: ${JSON.stringify(BILINGUAL)} });` });
  });
  await page.addInitScript(() => {
    window.shifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 120)) });
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const check = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    const shifts = await page.evaluate(() => new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(() => done(window.shifts))); }));
    const moved = shifts.reduce((sum, { value }) => sum + value, 0);
    await fs.mkdir(EVIDENCE, { recursive: true });
    await fs.writeFile(path.join(EVIDENCE, `${name}-es-${width}-shift.txt`), String(moved));
    await page.screenshot({ path: path.join(EVIDENCE, `${name}-es-${width}.png`), fullPage: true, animations: 'disabled' });
    expect.soft(moved, `${name}: ${JSON.stringify(shifts)}`).toBeLessThan(0.005);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  };
  await page.setViewportSize({ width, height: 844 });
  const main = page.getByRole('main');

  await page.goto(`/speaker/accept?token=${invite}&lang=es`);
  await expect(main.getByText(`Rae Okonkwo ${width}, recibiste una invitación para participar como ponente.`)).toBeVisible();
  await expect(page).toHaveTitle(/^Tu invitación/);
  await check('speaker-invitation');

  const codeSince = mailFileSize();
  const acceptedSince = codeSince;
  await main.getByLabel('Correo electrónico').focus();
  await page.keyboard.type(email);
  await page.keyboard.press('Enter');
  await expect(main.getByText('Enviamos un código de seis dígitos a')).toBeVisible();
  await expect(main.getByText('Tu código vence en')).toBeVisible();
  await page.screenshot({ path: path.join(EVIDENCE, `speaker-invitation-code-es-${width}.png`), fullPage: true, animations: 'disabled' });
  await main.getByLabel('Código de seis dígitos').focus();
  await page.keyboard.type(await waitForOtpCode(codeSince, email, 30_000));
  await page.keyboard.press('Enter');

  await expect(main.getByText(`Iniciaste sesión como ${email}.`)).toBeVisible();
  await main.getByRole('button', { name: 'Aceptar la invitación' }).focus();
  await page.keyboard.press('Enter');
  await expect(main.getByRole('heading', { level: 1, name: 'Tu participación está confirmada' })).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: path.join(EVIDENCE, `speaker-invitation-accepted-es-${width}.png`), fullPage: true, animations: 'disabled' });
  // Accepted on the Spanish page: the confirmation is in Spanish, and so are the speaker's later emails.
  expect((await waitForTaggedMail(acceptedSince, email, 'speaker.accepted', 30_000)).subject).toMatch(/^Tu participación en .+ está confirmada$/);
  expect((await adminDb().doc(`speakers/${created.body.speakerId}`).get()).data().emailLanguage).toBe('es');
  await main.getByRole('link', { name: 'Escribir tu perfil de ponente' }).focus();
  await page.keyboard.press('Enter');
  await expect(main.getByRole('heading', { level: 2, name: 'Sobre ti' })).toBeVisible();
});
