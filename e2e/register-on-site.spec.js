// A free event takes registrations with an account (#2721): staff choose
// "On this site", and the register button in the header, the home page and the
// coming-soon page goes to the sign-in page, which says what an account does.
// The button leaves when registration closes. A page load moves nothing.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import {
  ADMIN_EMAIL, adminDb, adminIdToken, callFunction, clearSignInRateLimits, endTourAt, ensureUser, mailFileSize, setBuiltContent, signIn, waitForOtpCode,
  waitForTaggedMail,
} from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const EVIDENCE = path.join('test-results', 'admin-visual-evidence');
const event = () => adminDb().doc('config/event');
const launch = () => adminDb().doc('config/launch');
const day = { id: 'day-1', label: 'Day 1', date: '2099-05-01', startTime: '09:00', endTime: '17:00' };
const REGISTRATION = { opensAt: null, closesAt: null, externalUrl: null, actionLabel: null, registerAt: 'site' };
const LIVE = {
  historicalDemo: false, archivedAt: null, days: [day],
  contentLanguages: { default: 'en', available: ['en', 'es'] },
};
let saved;
let savedLaunch;
let putContentBack;

test.beforeAll(async () => {
  putContentBack = await setBuiltContent();
  saved = (await event().get()).data();
  savedLaunch = (await launch().get()).data();
  fs.mkdirSync(EVIDENCE, { recursive: true });
});
test.afterAll(async () => {
  await putContentBack?.();
  await event().set(saved);
  if (savedLaunch) await launch().set(savedLaunch);
  else await launch().delete();
});

/** The stored settings, and the same settings in the code of the page. */
async function show(page, registration) {
  const live = { ...LIVE, registration };
  await event().set({ ...saved, ...live });
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nObject.assign(eventConfig, ${JSON.stringify(live)});` });
  });
}

const shot = (page, name, width) => page.screenshot({ path: path.join(EVIDENCE, `register-on-site-${name}-${width}.png`), animations: 'disabled' });

for (const width of [390, 1280]) {
  test(`${width}px: the button leads to a sign-in page that says what an account does`, async ({ page }) => {
    await show(page, REGISTRATION);
    await page.addInitScript(() => {
      globalThis.__shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    const settled = async (at) => {
      await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
      expect(await page.evaluate(() => globalThis.__shift), `load shift on ${at}`).toBeLessThan(0.005);
    };
    await page.setViewportSize({ width, height: 844 });
    for (const [kind, words, sentence] of [
      ['en', 'Register', 'To register, sign in below. This sends a request to attend, and the organizers approve it.'],
      ['es', 'Inscribirse', 'Para inscribirte, inicia sesión abajo. Así envías una solicitud para asistir, y el equipo organizador la aprueba.'],
    ]) {
      const signinPage = new RegExp(`^/signin(\\?lang=${kind})?$`);
      await page.goto(`/?lang=${kind}`);
      const lead = page.locator('.event-hero').getByRole('link', { name: words, exact: true });
      await expect(lead).toHaveAttribute('href', signinPage);
      await expect(page.locator('#site-top').getByRole('link', { name: words, exact: true })).toHaveAttribute('href', signinPage);
      await expect(page.locator('#site-top').getByRole('button', { name: 'Español' })).toBeVisible();
      await settled(`${kind} home`);
      await shot(page, `home-${kind}`, width);
      await lead.click();
      await expect(page.getByText(sentence)).toBeVisible();
      await expect(page.locator('#site-top').getByRole('link', { name: words, exact: true })).toHaveCount(0);
      await page.reload();
      await expect(page.getByText(sentence)).toBeVisible();
      await expect(page.locator('#signin-email')).toBeVisible();
      await settled(`${kind} sign-in`);
      await shot(page, `signin-${kind}`, width);
    }
  });
}

test('the button tells a signed-in person where the registration stands', async ({ page }) => {
  await show(page, REGISTRATION);
  const email = 'register-on-site@example.test';
  const uid = await ensureUser(email);
  const status = (registrationStatus) => adminDb().doc(`users/${uid}`).set({ displayName: 'Rosa Registrant', registrationStatus, profileVisibility: 'attendees_only' }, { merge: true });
  await status('pending');
  await signIn(page, email);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await status('pending');
    await page.goto('/signin?lang=en');
    await expect(page.getByText('Registration under review', { exact: true })).toBeVisible();
    const button = page.getByRole('link', { name: 'Go to your dashboard' });
    const place = await button.boundingBox();
    await status('approved');
    await expect(page.getByText('Registration approved', { exact: true })).toBeVisible();
    expect(await button.boundingBox(), 'the button keeps its place').toEqual(place);
    await shot(page, 'registered-en', width);
    await page.goto('/signin?lang=es');
    await expect(page.getByText('Inscripción aprobada', { exact: true })).toBeVisible();
    await shot(page, 'registered-es', width);
  }
});

test('a person who just registered reads where the registration stands before anything else', async ({ page }) => {
  await show(page, REGISTRATION);
  const email = 'new-registrant@example.test';
  const uid = await ensureUser(email);
  // As the first sign-in leaves the account: no name yet.
  await adminDb().doc(`users/${uid}`).set({ displayName: '', registrationStatus: 'pending', profileVisibility: 'attendees_only' }, { merge: true });
  await page.addInitScript(() => {
    globalThis.__shift = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await signIn(page, email);
  for (const [width, kind, state, next, link] of [
    [390, 'en', 'Registration under review', 'Your request to attend arrived. You get an email when the organizers approve it.', 'Go to your dashboard'],
    [1280, 'es', 'Inscripción en revisión', 'Recibimos tu solicitud para asistir. Te llegará un correo cuando el equipo organizador la apruebe.', 'Ir a tu panel'],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/signin?lang=${kind}`);
    await expect(page.getByText(state, { exact: true })).toBeVisible();
    await page.getByRole('link', { name: link }).click();
    await expect(page.getByText(next)).toBeInViewport({ ratio: 1 });
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.locator('main').getByRole('link', { name: kind === 'es' ? 'Tus entradas' : 'Your tickets', exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('link', { name: kind === 'es' ? 'Completa tu perfil' : 'Complete your profile' })).toBeVisible();
    await expect(page.getByText(next)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => globalThis.__shift), `load shift on the ${kind} dashboard at ${width}px`).toBeLessThan(0.005);
    await shot(page, `new-registrant-${kind}`, width);
  }
});

test('the register button becomes the way to the registration', async ({ page }) => {
  await show(page, REGISTRATION);
  const email = 'own-registration@example.test';
  const uid = await ensureUser(email);
  await adminDb().doc(`users/${uid}`).set({ displayName: 'Rosa Registrant', registrationStatus: 'pending', profileVisibility: 'attendees_only' }, { merge: true });
  await page.addInitScript(() => {
    globalThis.__shift = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await signIn(page, email);
  for (const [width, kind, own, register] of [
    [390, 'en', 'Your registration', 'Register'],
    [1280, 'es', 'Tu inscripción', 'Inscribirse'],
    [1280, 'en', 'Your registration', 'Register'],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/?lang=${kind}`);
    const button = page.locator('.event-hero').getByRole('link', { name: own, exact: true });
    await expect(button).toBeVisible();
    await expect(page.getByRole('link', { name: register, exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => globalThis.__shift), `load shift on the ${kind} home page at ${width}px`).toBeLessThan(0.005);
    await shot(page, `own-registration-${kind}`, width);
    await button.click();
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.locator('#site-top').getByRole('link', { name: own, exact: true })).toHaveCount(0);
  }
});

test('no page asks a registered person for a ticket', async ({ page }) => {
  await show(page, REGISTRATION);
  const email = 'registered-no-ticket@example.test';
  const uid = await ensureUser(email);
  await adminDb().doc(`users/${uid}`).set({ displayName: '', registrationStatus: 'pending', profileVisibility: 'attendees_only' }, { merge: true });
  await signIn(page, email);
  await page.goto('/schedule/mine?lang=en');
  await expect(page.getByText('Your request to attend waits for the organizers, so sessions you save stay on this device.')).toBeVisible();
  await adminDb().doc(`users/${uid}`).update({ registrationStatus: 'approved' });
  await page.goto('/dashboard?lang=en');
  await expect(page.locator('main header').getByText('Registration approved', { exact: true })).toBeVisible();
  await expect(page.getByText('Your request to attend arrived.')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: 'Your tickets', exact: true }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'You are registered' })).toBeVisible();
  await expect(page.getByText('No tickets found for this account')).toHaveCount(0);
  await shot(page, 'registered-no-ticket-en', 390);
});

test('a person who registers in Spanish and skips the profile form gets the approval email in Spanish', async ({ page }) => {
  await show(page, REGISTRATION);
  await clearSignInRateLimits();
  const email = 'spanish-registrant@example.test';
  const since = mailFileSize();
  await page.goto('/signin?lang=es');
  await page.locator('#signin-email').fill(email);
  await page.getByRole('button', { name: 'Enviarme un código por correo' }).click();
  await page.locator('#signin-code').fill(await waitForOtpCode(since, email, 30_000));
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  const accounts = adminDb().collection('users').where('email', '==', email);
  await expect.poll(async () => (await accounts.get()).docs[0]?.data().signInLanguage).toBe('es');

  const { id: uid } = (await accounts.get()).docs[0];
  const approved = await callFunction('approveUser', { uid, expected: { registrationStatus: 'pending', approvalSource: null } }, await adminIdToken());
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const mail = await waitForTaggedMail(since, email, 'attendee.approved');
  expect(mail.html).toContain('<html lang="es">');
});

test('the button leaves when registration closes, and with "No button"', async ({ page }) => {
  for (const registration of [{ ...REGISTRATION, closesAt: '2026-02-01T00:00' }, { ...REGISTRATION, registerAt: 'none' }]) {
    await show(page, registration);
    await page.goto('/');
    await expect(page.locator('.event-hero').getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('#site-top').getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Register', exact: true })).toHaveCount(0);
    await page.goto('/signin');
    await expect(page.locator('#signin-email')).toBeVisible();
    await expect(page.getByText('This sends a request to attend')).toHaveCount(0);
  }
});

test('the coming-soon page has the button', async ({ page }) => {
  await show(page, REGISTRATION);
  await launch().set({ comingSoon: true }, { merge: true });
  try {
    await page.goto('/');
    await expect(page.locator('main').getByRole('link', { name: 'Register', exact: true })).toHaveAttribute('href', /^\/signin(\?|$)/);
  } finally {
    await launch().set(savedLaunch ?? { comingSoon: false });
  }
});

test('staff choose where people register', async ({ page }) => {
  test.setTimeout(120_000);
  await show(page, { ...REGISTRATION, registerAt: null });
  await signIn(page, ADMIN_EMAIL);
  await endTourAt(page, '/admin/settings');
  const place = page.getByLabel('Where people register', { exact: true });
  await expect(place).toHaveValue('none');
  await expect(page.getByLabel('Register button says', { exact: true })).toHaveCount(0);
  await place.selectOption('link');
  await expect(page.getByLabel(/^Register button link/)).toBeVisible();
  await place.selectOption('site');
  await expect(page.getByLabel(/^Register button link/)).toHaveCount(0);
  await expect(page.getByText('Each new account is a request to attend')).toBeVisible();
  // An older site sends the Owners no email about requests until staff turn it on.
  const emails = page.getByLabel('Email the Owners about new requests', { exact: true });
  await expect(emails).not.toBeChecked();
  await emails.check();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await place.scrollIntoViewIfNeeded();
    await shot(page, 'settings', width);
  }
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(async () => (await event().get()).data().registration.registerAt).toBe('site');
  expect((await event().get()).data().registration.requestEmails).toBe(true);
});

test('staff see the request, decline it and can still approve it', async ({ page }) => {
  test.setTimeout(120_000);
  await show(page, REGISTRATION);
  const email = 'request-to-attend@example.test';
  const uid = await ensureUser(email);
  const account = adminDb().doc(`users/${uid}`);
  await account.set({
    uid, email, displayName: 'Rosa Request', organization: '', registrationStatus: 'pending', approvalSource: null, speakerId: null,
    role: 'attendee', profileComplete: false,
  }, { merge: true });
  await signIn(page, ADMIN_EMAIL);
  await endTourAt(page, '/admin/overview');
  const waiting = page.getByRole('link', { name: /wait(s)? for approval$/ });
  await expect(waiting).toBeVisible();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await shot(page, 'overview', width);
  }
  await waiting.click();
  await expect(page.getByRole('button', { name: /^Waiting for approval/ })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('searchbox', { name: 'Search attendees' }).fill(email);
  // The list is a table at 1280 px and cards at 390 px; one of the two shows.
  const decline = page.getByRole('button', { name: 'Decline', exact: true }).filter({ visible: true });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(decline).toHaveCount(1);
    await decline.scrollIntoViewIfNeeded();
    await shot(page, 'request', width);
    await decline.click();
    await page.getByRole('button', { name: 'Decline this request' }).filter({ visible: true }).scrollIntoViewIfNeeded();
    await shot(page, 'decline', width);
    if (width === 390) await page.getByRole('button', { name: 'Keep it' }).filter({ visible: true }).click();
  }
  await page.getByRole('button', { name: 'Decline this request' }).filter({ visible: true }).click();
  await expect(page.getByText('The request from Rosa Request is declined.')).toBeVisible();
  await expect.poll(async () => (await account.get()).data().revocationReason).toBe('declined');
  await page.getByRole('button', { name: /^Declined or revoked/ }).click();
  await expect(page.getByText('Declined', { exact: true }).filter({ visible: true })).toBeVisible();
  await shot(page, 'declined', 1280);
  await page.getByRole('button', { name: 'Approve Rosa Request' }).filter({ visible: true }).click();
  await page.getByRole('dialog', { name: 'Approve Rosa Request?' }).getByRole('button', { name: 'Confirm approval' }).click();
  await expect.poll(async () => (await account.get()).data().registrationStatus).toBe('approved');
});
