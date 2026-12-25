// The registration questions, the ticket claim, the order pages, the profile, the dashboard, the saved schedule, the feedback form, change requests and the pitch form in Spanish (Refs #2216):
// by keyboard, at phone and desktop widths, with a slow network.
/* global document, window */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb, ensureUser, signIn } from './helpers.mjs';
import { expectPageFits, setReflowProfile } from './reflow.mjs';

const BILINGUAL = { default: 'en', available: ['en', 'es'] };
const ORDER_READS = /\/ticketingOrderStatus(\?|$)/;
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
  let originalFeatures;
  let originalCall;
  const callRef = () => adminDb().doc('config/pitch_call');
  const tickets = [];
  const sessions = [];
  const readers = [];

  test.beforeAll(async () => {
    originalEvent = (await eventRef().get()).data();
    originalFeatures = (await adminDb().doc('config/features').get()).data();
    originalCall = (await callRef().get()).data() ?? null;
    await callRef().set({ enabled: true, closesAt: '2030-11-30T23:59:59Z', externalFormUrl: null });
    originalForm = (await formRef().get()).data() ?? null;
    await adminDb().doc('config/features').set({ schedule: true, sessionBookmarks: true, sessionMaterials: true, feedbackInbox: true, changeRequests: true, customBadges: true }, { merge: true });
    await eventRef().set({ contentLanguages: BILINGUAL, historicalDemo: false }, { merge: true });
    await formRef().set({ revision: 1, standard: { organization: { enabled: true, required: true }, photoConsent: { enabled: true, required: false } }, custom: [] });
  });
  test.afterAll(async () => {
    if (originalEvent) await eventRef().set(originalEvent);
    if (originalForm) await formRef().set(originalForm);
    else await formRef().delete();
    await Promise.all(tickets.flatMap((id) => [adminDb().doc(`tickets/${id}`).delete(), adminDb().doc(`ticket_answers/${id}`).delete()]));
    await Promise.all(sessions.flatMap(({ id, uid }) => ['cmsSchedule', 'sessionBookmarks', 'session_materials', 'session_materials_public'].map((name) => adminDb().doc(`${name}/${id}`).delete())
      .concat(adminDb().doc(`users/${uid}/bookmarks/${id}`).delete(), adminDb().doc(`schedule_shares/${uid}`).delete())));
    for (const uid of readers) {
      // A pitch left behind would join the queue that another test counts.
      for (const name of ['change_requests', 'session_pitches']) {
        const sent = await adminDb().collection(name).where('uid', '==', uid).get();
        await Promise.all(sent.docs.map(({ ref }) => ref.delete()));
      }
      await adminDb().doc(`session_pitch_rate_limits/${createHash('sha256').update(uid).digest('hex')}`).delete();
      await adminDb().doc(`change_request_rate_limits/${uid}`).delete();
    }
    await adminDb().doc('config/features').set(originalFeatures);
    if (originalCall) await callRef().set(originalCall);
    else await callRef().delete();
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
    test.setTimeout(120_000);
    const stamp = `${width}-${Date.now()}`;
    const email = `es-forms-${stamp}@example.test`;
    const uid = await ensureUser(email);
    readers.push(uid);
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
    // The photo consent reads in the approved Spanish (#2216).
    await page.getByRole('radio', { name: 'Sí' }).check();
    await expect(page.getByRole('group', { name: '¿Autorizas a los organizadores a tomarte fotos y a usarlas?' })).toBeVisible();
    await pressKey(next);
    await expect(page.getByText('Tus respuestas están guardadas. Puedes cambiarlas hasta que cierre la inscripción.')).toBeVisible();
    // The answer keeps the Spanish words the person saw, and their language.
    const answered = await adminDb().doc(`ticket_answers/${ticketId}`).get();
    const photo = answered.data()?.questions.find((question) => question.id === 'photoConsent');
    expect(photo).toMatchObject({ label: '¿Autorizas a los organizadores a tomarte fotos y a usarlas?', language: 'es' });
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

    await page.goto('/tickets/mine?lang=es');
    await expect(page.getByText(ticketId, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Tus entradas' })).toBeVisible();
    await expect(page).toHaveTitle(/^Tus entradas/);
    await expectStill(page, `my-tickets-es-${width}`);
    await assertPageFits(page);
    await screenshot(page, `my-tickets-es-${width}`);
    await pressKey(page.getByRole('button', { name: 'Actualizar entradas' }));
    await expect(page.getByRole('button', { name: 'Actualizando entradas…' })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Actualizar entradas' })).toBeFocused();

    // The card payment itself is Stripe's, so this order comes from the test.
    await page.route(ORDER_READS, async (route) => {
      await new Promise((done) => { setTimeout(done, 1000); });
      const headers = { 'access-control-allow-origin': new URL(page.url()).origin, 'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      return route.fulfill({ headers, json: {
        orderId: `ES-${stamp}`, status: 'pending', paymentStatus: 'failed', currency: 'usd', totalAmount: 2500, refundStatus: 'none', refundedAmount: 0,
        checkoutUrl: 'https://checkout.example.test/session', expiresAt: '2027-05-01T16:00:00.000Z', tickets: [],
        lines: [{ ticketTypeId: 'general', name: 'General', quantity: 1, unitAmount: 2500, lineAmount: 2500 }],
      } });
    });
    await page.goto(`/tickets/status?orderId=ES-${stamp}&lang=es`);
    await expect(page.getByRole('heading', { name: 'Estamos confirmando tu pedido' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Estado del pedido' })).toBeVisible();
    await expectStill(page, `order-es-${width}`);
    await assertPageFits(page);
    await screenshot(page, `order-es-${width}`);
    await page.getByRole('link', { name: 'Continuar tu pago en Stripe' }).focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Comprobar el estado del pago' })).toBeFocused();

    await page.goto('/profile?lang=es');
    const name = page.getByLabel('Nombre', { exact: true });
    await expect(name).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: /^(Completa tu|Tu) perfil$/ })).toBeVisible();
    await expectStill(page, `profile-es-${width}`);
    await assertPageFits(page);
    await screenshot(page, `profile-es-${width}-1-form`);
    // The longest word of a heading must break on a small phone with 200% text.
    const size = page.viewportSize();
    const badges = page.getByRole('heading', { name: 'Insignias personalizadas' });
    await expect(badges).toBeVisible();
    await setReflowProfile(page, { width: 320, rootSize: 32 });
    await expectPageFits(page);
    await badges.scrollIntoViewIfNeeded();
    await screenshot(page, `profile-es-${width}-1-large-text`);
    await setReflowProfile(page, size);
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

    await page.goto('/dashboard?lang=es');
    await expect(page.getByText('Fuera del directorio')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Panel personal' })).toBeVisible();
    await expect(page).toHaveTitle(/^Panel personal/);
    await expectStill(page, `dashboard-es-${width}`);
    await assertPageFits(page);
    await screenshot(page, `dashboard-es-${width}`);
    await pressKey(page.getByRole('link', { name: 'Editar tu perfil' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Tu perfil' })).toBeVisible();

    await adminDb().doc(`users/${uid}`).set({ registrationStatus: 'approved' }, { merge: true });
    // A session that has not started, so the server refuses its material.
    const session = { id: `e2e-es-${stamp}-session`, uid };
    sessions.push(session);
    await adminDb().doc(`cmsSchedule/${session.id}`).set({ title: `Taller ${stamp}`, visible: true, type: 'workshop', dayId: originalEvent.days[0].id, startTime: '16:00', endTime: '16:30', speakerIds: [], order: 900 });
    await adminDb().doc(`session_materials/${session.id}`).set({ sessionId: session.id, type: 'link', url: 'https://example.org/taller', filename: 'Diapositivas', reviewStatus: 'approved' });

    await page.goto('/schedule/mine?lang=es');
    await expect(page.getByRole('heading', { name: 'Todavía no guardaste sesiones' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Mi programa' })).toBeVisible();
    await expectStill(page, `my-schedule-es-${width}-empty`);
    await assertPageFits(page);

    await page.goto(`/schedule/${session.id}?lang=es`);
    await expect(page.getByRole('heading', { level: 1, name: `Taller ${stamp}` })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Materiales' })).toBeVisible();
    await pressKey(page.getByRole('button', { name: /^Diapositivas/ }));
    await expect(page.getByText('Este material todavía no está disponible.')).toBeVisible();
    await assertPageFits(page);
    await screenshot(page, `materials-es-${width}`);
    await pressKey(page.getByRole('button', { name: 'Guardar', exact: true }));
    await expect(page.getByRole('button', { name: 'Guardada', exact: true })).toBeVisible();
    await expect.poll(async () => (await adminDb().doc(`users/${uid}/bookmarks/${session.id}`).get()).exists).toBe(true);

    await page.goto('/schedule/mine?lang=es');
    const note = page.getByLabel('Nota privada');
    await expect(note).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Comparte tu programa' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Materiales (1)' })).toBeVisible();
    await expectStill(page, `my-schedule-es-${width}`);
    await note.focus();
    await page.keyboard.type('Llegar temprano');
    await page.keyboard.press('Tab');
    await expect(page.getByText('Guardada.', { exact: true })).toBeVisible();
    await page.getByRole('radio', { name: /^Nadie/ }).focus();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByRole('group', { name: 'Confirma que más personas podrán ver tu programa' })).toBeVisible();
    await assertPageFits(page);
    await screenshot(page, `my-schedule-es-${width}`);
    await pressKey(page.getByRole('button', { name: /^Compartir con / }));
    await expect.poll(async () => (await adminDb().doc(`schedule_shares/${uid}`).get()).data()?.scheduleVisibility).not.toBe('private');

    await page.goto(`/schedule/user/${uid}?lang=es`);
    await expect(page.getByRole('heading', { level: 1, name: 'Programa de Ana Prueba' })).toBeVisible();
    await expect(page.getByRole('heading', { name: `Taller ${stamp}` })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Materiales (1)' })).toBeVisible();
    await expectStill(page, `shared-schedule-es-${width}`);
    await assertPageFits(page);
    await screenshot(page, `shared-schedule-es-${width}`);

    const footer = page.locator('footer');
    await pressKey(footer.getByRole('button', { name: 'Enviar comentarios' }));
    const feedback = page.getByRole('dialog', { name: 'Envía tus comentarios' });
    await expect(feedback.getByLabel('Mensaje')).toBeFocused();
    await pressKey(feedback.getByRole('button', { name: 'Enviar comentarios' }));
    await expect(feedback.getByText('Escribe un mensaje.')).toBeVisible();
    await expect(feedback.getByLabel('Mensaje')).toBeFocused();
    await screenshot(page, `feedback-es-${width}`);
    await page.keyboard.type('Falta el mapa.');
    await page.keyboard.press('Escape');
    await expect(feedback.getByText('¿Descartar tu borrador?')).toBeVisible();
    await expect(feedback.getByRole('button', { name: 'Seguir escribiendo' })).toBeFocused();
    await screenshot(page, `feedback-es-${width}-draft`);
    await pressKey(feedback.getByRole('button', { name: 'Descartar borrador' }));
    await expect(feedback).toHaveCount(0);

    await pressKey(footer.getByRole('button', { name: 'Pedir un cambio' }));
    const change = page.getByRole('dialog', { name: 'Pide un cambio' });
    await expect(change.getByLabel('¿Qué hay que cambiar?')).toBeFocused();
    await page.keyboard.type(`El mapa está al revés ${stamp}`);
    await screenshot(page, `change-request-es-${width}`);
    await pressKey(change.getByRole('button', { name: /Enviar solicitud/ }));
    await expect(page.getByText('Recibimos tu solicitud. El equipo del evento la leerá.')).toBeVisible();

    await page.goto('/profile/change-requests?lang=es');
    await expect(page.getByText(`El mapa está al revés ${stamp}`)).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Tus solicitudes de cambio' })).toBeVisible();
    await expect(page).toHaveTitle(/^Tus solicitudes de cambio/);
    await expectStill(page, `change-requests-es-${width}`);
    await assertPageFits(page);
    await screenshot(page, `change-requests-es-${width}`);
    await pressKey(page.getByRole('button', { name: /Actualizar/ }));
    await expect(page.getByText('Estado: Recibida')).toBeVisible();

    await page.goto('/pitch?lang=es');
    await expect(page.getByText('La convocatoria está abierta', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Propón una sesión' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Tu sesión' })).toBeVisible();
    await expectStill(page, `pitch-es-${width}`);
    const forward = () => pressKey(page.getByRole('button', { name: /^Siguiente:/ }));
    await forward();
    const title = page.getByLabel('Título de la sesión');
    await expect(title).toBeFocused();
    await expect(page.getByText('Escribe el título de la sesión.')).toBeVisible();
    await assertPageFits(page);
    await screenshot(page, `pitch-es-${width}-1-session`);
    await page.keyboard.type('Datos para redacciones pequeñas');
    await page.getByLabel('Descripción de la sesión').focus();
    await page.keyboard.type('Un taller sobre datos locales.');
    for (const heading of ['Formato', 'Ponentes', 'Accesibilidad y notas', 'Revisar y enviar']) {
      await forward();
      await expect(page.getByRole('heading', { level: 2, name: heading, exact: true })).toBeFocused();
      await assertPageFits(page);
      if (heading === 'Ponentes') {
        await page.getByLabel('Tu nombre').focus();
        await page.keyboard.type('Persona de prueba');
      }
    }
    await expect(page.getByText(`Vas a enviar como ${email}`)).toBeVisible();
    await expect(page.getByText('Tu propuesta se mantiene privada hasta que el equipo organizador cree, edite y publique de forma expresa contenido del evento.')).toBeVisible();
    await page.getByRole('checkbox', { name: /^Acepto que los organizadores guarden mi propuesta/ }).focus();
    await page.keyboard.press('Space');
    await page.screenshot({ path: path.join(EVIDENCE, `pitch-es-${width}-2-review.png`), fullPage: true, animations: 'disabled' });
    await pressKey(page.getByRole('button', { name: 'Enviar propuesta' }));
    await expect(page.getByRole('heading', { name: 'Tu propuesta está guardada' })).toBeVisible();
    // The stored consent keeps the Spanish words the person agreed to (#2216).
    const stored = await adminDb().collection('session_pitches').where('email', '==', email).get();
    expect(stored.docs.map((doc) => doc.data().consent)).toEqual([expect.objectContaining({ version: 'session-pitch-review-v1', language: 'es', words: expect.stringMatching(/^Acepto que los organizadores guarden mi propuesta/) })]);
  });
});
