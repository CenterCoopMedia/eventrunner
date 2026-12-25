// Synthetic HTTP contracts around the real attendee/admin pages and emulator
// sign-in. No Stripe account, card data, or live payment is involved here.
/* global document, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, APP_BASE_URL, adminAuth, adminDb, signIn } from './helpers.mjs';

const TYPE = { id: 'general', name: 'General admission', description: 'Full-event admission.', unitAmount: 2500, capacity: 20, active: true, available: true, visibility: 'public', remaining: 20, minPerOrder: 1, maxPerOrder: 4, salesStartAt: null, salesEndAt: null };
const CATALOG = { schemaVersion: 1, revision: 1, published: true, salesPaused: false, currency: 'usd', capacity: 20, maxPerOrder: 4, refundPolicy: 'Contact the organizer before the event to request a refund.', taxTreatment: 'inclusive', commercialTermsConfirmed: true, salesStartAt: null, salesEndAt: null, ticketTypes: [TYPE] };
const PUBLIC = { provider: 'stripe', mode: 'test', salesEnabled: true, catalogRevision: CATALOG.revision, currency: 'usd', maxPerOrder: 4, refundPolicy: CATALOG.refundPolicy, taxTreatment: 'inclusive', ticketTypes: [TYPE] };
const TICKET = { externalId: 'opaque-browser-seat-1', id: 'opaque-browser-seat-1', orderId: 'browser-order-1', ticketTypeId: 'general', ticketClass: 'General admission', firstName: 'Synthetic', lastName: 'Attendee', email: 'browser-attendee@example.test', status: 'valid', claimedByUid: null, claimedByMe: false, checkedInAt: null };
const ORDER = { id: 'browser-order-1', orderId: 'browser-order-1', purchaserEmail: ADMIN_EMAIL, status: 'paid', paymentStatus: 'succeeded', currency: 'usd', subtotalAmount: 2500, totalAmount: 2500, createdAt: '2026-01-01T12:00:00Z', refundStatus: 'none', refundedAmount: 0, lines: [{ ticketTypeId: 'general', name: TYPE.name, quantity: 1, unitAmount: 2500, lineAmount: 2500 }] };
// The registration questions the purchase walks through (ADR 0008 §5).
const REGISTRATION_FORM = { standard: { organization: { enabled: true, required: true } }, custom: [], revision: 7 };
const ORGANIZATION = 'Synthetic Newsroom';
const BILINGUAL = { default: 'en', available: ['en', 'es'] };
const EVIDENCE = path.resolve('test-results/admin-visual-evidence');
const HEADERS = { 'access-control-allow-origin': APP_BASE_URL, 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck' };

async function mockEndpoint(page, name, handler) {
  await page.route(`**/${name}**`, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: HEADERS });
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() : {};
    const result = await handler(body, route);
    if (result === null) return;
    await route.fulfill({ status: 200, headers: HEADERS, json: result });
  });
}

/** Every check-in carries the phone's id and the age of the scan (#2687). */
const SCAN = { scanId: expect.stringMatching(/^[0-9a-f]{32}$/), secondsAgo: 0 };

async function screenshot(page, name, target = null) {
  await fs.mkdir(EVIDENCE, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  if (target) await target.screenshot({ path: path.join(EVIDENCE, `${name}.png`), animations: 'disabled' });
  else await page.screenshot({ path: path.join(EVIDENCE, `${name}.png`), animations: 'disabled' });
}

async function assertPageFits(page, label) {
  const width = await page.evaluate(() => ({ viewport: document.documentElement.getBoundingClientRect().width, page: document.documentElement.scrollWidth }));
  expect(width.page, `${label} stays inside the viewport`).toBeLessThanOrEqual(width.viewport + 1);
}

// The suite's functions run the manual provider (scripts/dev/run-e2e.sh), so
// the seeded snapshot says so. These contracts are for a Stripe deploy, a
// build-time fact no seeded document can set.
async function useStripeDeploy(page, { spanish = false } = {}) {
  await page.route(/\/generated\/eventConfig\.js/, async (route) => {
    const response = await route.fetch();
    let body = (await response.text()).replace(/(export const ticketing = \{\s*provider: )"manual"/, '$1"stripe"');
    // A bilingual site is built with its languages, so its header holds their row.
    if (spanish) body = body.replace('export const eventConfig = {', `$& contentLanguages: ${JSON.stringify(BILINGUAL)},`);
    await route.fulfill({ response, body });
  });
}

test.describe.serial('Stripe ticketing browser contracts', () => {
  let originalEvent;
  let originalForm;
  test.beforeEach(({ page }) => useStripeDeploy(page));
  test.beforeAll(async () => {
    originalEvent = (await adminDb().doc('config/event').get()).data();
    await adminDb().doc('config/event').set({ ...originalEvent, historicalDemo: false });
    originalForm = (await adminDb().doc('config/registration_form').get()).data() ?? null;
    await adminDb().doc('config/registration_form').set(REGISTRATION_FORM);
  });
  test.afterAll(async () => {
    if (originalEvent) await adminDb().doc('config/event').set(originalEvent);
    if (originalForm) await adminDb().doc('config/registration_form').set(originalForm);
    else await adminDb().doc('config/registration_form').delete();
  });

  test('the header and home lead offer tickets only once a catalog is published', async ({ page }) => {
    const headerAction = page.getByRole('banner').getByRole('link', { name: 'Get tickets' });
    const leadAction = page.getByRole('region')
      .filter({ has: page.getByRole('heading', { level: 1 }) })
      .getByRole('link', { name: 'Get tickets' });
    // The shape the public catalog read answers before staff publish a catalog.
    const UNPUBLISHED = { provider: 'stripe', mode: 'test', salesEnabled: false, catalogRevision: null, currency: null, ticketTypes: [], closedReason: 'Tickets are not on sale yet.' };
    let response = UNPUBLISHED;
    let reads = 0;
    await mockEndpoint(page, 'ticketingCatalog', async () => { reads += 1; return response; });
    await page.goto('/');
    await expect.poll(() => reads).toBeGreaterThan(0);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Get tickets' })).toHaveCount(0);
    await expect(page.locator('a[href="/tickets"]')).toHaveCount(0);
    await screenshot(page, 'stripe-action-before-catalog', page.locator('header').first());

    // Paused sales keep the action, so a visitor can read when sales open.
    response = { ...PUBLIC, salesEnabled: false, closedReason: 'Ticket sales are paused.' };
    await page.reload();
    await expect(headerAction).toBeVisible();
    await expect(leadAction).toBeVisible();
    for (const link of await page.getByRole('link', { name: 'Get tickets' }).all()) await expect(link).toHaveAttribute('href', '/tickets');
    await screenshot(page, 'stripe-action-after-catalog', page.locator('header').first());
    await headerAction.click();
    await expect(page.getByRole('heading', { name: 'Ticket sales are closed' })).toBeVisible();
    await expect(page.getByText('Ticket sales are paused.')).toBeVisible();
  });

  // Refs #2296: the catalog answers before the registration questions do, and
  // the ticket form then pushed the lines drawn in between down the page.
  for (const signedIn of [true, false]) for (const width of [390, 1440]) test(`the ticket page stays still while it loads, signed ${signedIn ? 'in' : 'out'} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await mockEndpoint(page, 'ticketingCatalog', async () => ({ ...PUBLIC, showBeforeSignIn: true }));
    if (signedIn) await signIn(page, ADMIN_EMAIL);
    await page.addInitScript(() => {
      window.shifts = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.goto('/tickets');
    await expect(signedIn ? page.getByLabel('Quantity — General admission') : page.getByRole('heading', { name: 'Sign in to buy tickets' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Claim an existing ticket' })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const shifts = await page.evaluate(() => new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(() => done(window.shifts))); }));
    expect(shifts.reduce((sum, { value }) => sum + value, 0), JSON.stringify(shifts)).toBeLessThan(0.01);
    if (signedIn) return;
    // The links stay right under the sign-in form: only the sign-in page keeps room for the code step (#2606).
    const gap = await page.getByRole('link', { name: 'Claim an existing ticket' }).evaluate((link) => link.parentElement.getBoundingClientRect().top - document.querySelector('#signin-email').closest('form').parentElement.getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThan(64);
  });

  // Refs #2216: the purchase page in Spanish, by keyboard, with a slow catalog.
  for (const width of [390, 1440]) test(`a buyer reads the ticket steps in Spanish at ${width}px`, async ({ page }) => {
    await adminDb().doc('config/event').set({ contentLanguages: BILINGUAL }, { merge: true });
    try {
      await useStripeDeploy(page, { spanish: true });
      await page.setViewportSize({ width, height: 844 });
      await mockEndpoint(page, 'ticketingCatalog', async () => {
        await new Promise((done) => { setTimeout(done, 1500); });
        return { ...PUBLIC, salesEndAt: '2030-06-03T20:00:00.000Z' };
      });
      await signIn(page, ADMIN_EMAIL);
      await page.addInitScript(() => {
        window.shifts = [];
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, moved: entry.sources.map(({ node }) => node?.outerHTML?.slice(0, 80)) });
        }).observe({ type: 'layout-shift', buffered: true });
      });
      await page.goto('/tickets?lang=es');
      const add = page.getByRole('button', { name: 'Agregar 1 entrada de General admission' });
      await expect(add).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Obtén entradas', level: 1 })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const shifts = await page.evaluate(() => new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(() => done(window.shifts))); }));
      const moved = shifts.reduce((sum, { value }) => sum + value, 0);
      test.info().annotations.push({ type: 'layout-shift', description: String(moved) });
      await fs.mkdir(EVIDENCE, { recursive: true });
      await fs.writeFile(path.join(EVIDENCE, `tickets-es-${width}-shift.txt`), String(moved));
      expect(moved, JSON.stringify(shifts)).toBeLessThan(0.005);

      const pressKey = async (control) => { await control.focus(); await page.keyboard.press('Enter'); };
      await pressKey(add);
      await assertPageFits(page, 'Spanish ticket choice');
      await screenshot(page, `tickets-es-${width}-1-choose`);
      await pressKey(page.getByRole('button', { name: 'Siguiente: Asistentes' }));
      await expect(page.getByRole('heading', { name: 'Escribe el nombre de cada asistente' })).toBeFocused();
      await pressKey(page.getByRole('button', { name: 'Siguiente: Preguntas' }));
      await expect(page.getByLabel('Nombre', { exact: true })).toBeFocused();
      await assertPageFits(page, 'Spanish attendee errors');
      await screenshot(page, `tickets-es-${width}-2-attendees`);
      await page.keyboard.type('Ana');
      await page.keyboard.press('Tab');
      await page.keyboard.type('Prueba');
      await page.keyboard.press('Tab');
      await page.keyboard.type('ana@example.test');
      await pressKey(page.getByRole('button', { name: 'Siguiente: Preguntas' }));
      await page.getByLabel('Organización (obligatoria)').fill(ORGANIZATION);
      await screenshot(page, `tickets-es-${width}-3-questions`);
      await pressKey(page.getByRole('button', { name: 'Siguiente: Resumen' }));
      await expect(page.getByRole('checkbox', { name: 'He leído y acepto la política de reembolsos' })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Continuar a Stripe/ })).toBeVisible();
      await assertPageFits(page, 'Spanish review');
      await screenshot(page, `tickets-es-${width}-4-review`);
    } finally {
      await adminDb().doc('config/event').set({ ...originalEvent, historicalDemo: false });
    }
  });

  test('selection, lost handoff recovery, authoritative status, and printable ticket reflow', async ({ page }) => {
    test.setTimeout(180_000);
    let status = 'pending';
    const checkoutBodies = [];
    await mockEndpoint(page, 'ticketingCatalog', async () => PUBLIC);
    await mockEndpoint(page, 'ticketingCheckout', async (body, route) => {
      checkoutBodies.push(body);
      if (checkoutBodies.length === 1) { await route.abort('failed'); return null; }
      return { orderId: ORDER.orderId, status: 'pending', paymentStatus: 'pending', checkoutUrl: null, expiresAt: '2030-01-01T12:00:00Z' };
    });
    await mockEndpoint(page, 'ticketingOrderStatus', async () => ({ ...ORDER, status, paymentStatus: status === 'paid' ? 'succeeded' : 'pending', tickets: status === 'paid' ? [TICKET] : [] }));
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/tickets');
    await expect(page.getByLabel('Quantity — General admission')).toBeVisible();
    await page.getByRole('button', { name: 'Add 1 General admission ticket' }).click();
    await page.getByRole('button', { name: 'Next: Attendees' }).click();
    await expect(page).toHaveURL(/\/tickets\?step=attendees$/);
    // Next stays usable. Its validation gives keyboard focus to the first
    // attendee field rather than leaving a silent disabled control.
    await page.getByRole('button', { name: 'Next: Questions' }).click();
    await expect(page.getByLabel('First name', { exact: true })).toBeFocused();
    await page.getByLabel('First name', { exact: true }).fill(TICKET.firstName);
    await page.getByLabel('Last name', { exact: true }).fill(TICKET.lastName);
    await page.getByLabel('Attendee email', { exact: true }).fill(TICKET.email);
    await page.getByRole('button', { name: 'Next: Questions' }).click();
    await expect(page.getByRole('group', { name: `Ticket 1: ${TYPE.name} for ${TICKET.firstName} ${TICKET.lastName}` })).toBeVisible();
    await page.getByRole('button', { name: 'Next: Review' }).click();
    await expect(page.getByLabel('Organization (required)')).toBeFocused();
    await page.getByLabel('Organization (required)').fill(ORGANIZATION);
    await assertPageFits(page, 'Questions step');
    await screenshot(page, 'stripe-purchase-questions');
    await page.getByRole('button', { name: 'Next: Review' }).click();
    await expect(page.getByText(ORGANIZATION, { exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: 'I have read and accept the refund policy' }).check();
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['mobile', { width: 390, height: 844 }], ['narrow', { width: 320, height: 800 }]]) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => window.scrollTo(0, 0));
      await assertPageFits(page, `Purchase at ${viewport.width}px`);
      await screenshot(page, `stripe-purchase-${name}`);
    }
    await page.getByRole('button', { name: 'Continue to Stripe — $25' }).click();
    await expect(page.getByRole('button', { name: 'Resume existing checkout' })).toBeVisible();
    await expect(page.getByText(/We could not reach ticketing/)).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Resume existing checkout' }).click();
    await page.waitForURL(`**/tickets/status?orderId=${ORDER.orderId}`);
    await expect(page.getByRole('heading', { name: 'We are confirming your order' })).toBeVisible();
    expect(checkoutBodies).toHaveLength(2);
    expect(checkoutBodies[0].catalogRevision).toBe(CATALOG.revision);
    expect(checkoutBodies[0].formRevision).toBe(REGISTRATION_FORM.revision);
    expect(checkoutBodies[0].lines[0].attendees).toEqual([{ firstName: TICKET.firstName, lastName: TICKET.lastName, email: TICKET.email, answers: { organization: ORGANIZATION } }]);
    expect(checkoutBodies[1]).toEqual({ requestId: checkoutBodies[0].requestId, resume: true });
    expect(checkoutBodies[0]).not.toHaveProperty('unitAmount');
    expect(checkoutBodies[0].lines[0]).not.toHaveProperty('unitAmount');
    await expect(page.getByText(TICKET.externalId, { exact: true })).toHaveCount(0);
    status = 'paid';
    await page.getByRole('button', { name: 'Check payment status', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your order is confirmed' })).toBeVisible();
    await expect(page.getByText(TICKET.externalId, { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Claim this ticket with the attendee’s account' })).toHaveAttribute('href', `/ticket/claim?order=${ORDER.orderId}`);
    await assertPageFits(page, 'Confirmation at 320px');
    await screenshot(page, 'stripe-ticket-confirmation-mobile', page.locator('.ticket-document'));
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByRole('button', { name: 'Print tickets' })).toBeHidden();
    await expect(page.getByText(TICKET.externalId, { exact: true })).toBeVisible();
    await screenshot(page, 'stripe-ticket-print', page.locator('.ticket-document'));
  });

  // Refs #2667: a saved order held the page until the buyer opened it, also
  // after the order had ended.
  for (const width of [390, 1280]) test(`a saved order that ended gives way to a new one at ${width}px`, async ({ page }) => {
    let answer = { status: 'pending', paymentStatus: 'unpaid' };
    await mockEndpoint(page, 'ticketingCatalog', async () => PUBLIC);
    await mockEndpoint(page, 'ticketingOrderStatus', async () => ({ ...ORDER, tickets: [], ...answer }));
    await page.setViewportSize({ width, height: 844 });
    await signIn(page, ADMIN_EMAIL);
    const uid = (await adminAuth().getUserByEmail(ADMIN_EMAIL)).uid;
    await page.evaluate(([key, orderId]) => sessionStorage.setItem(key, JSON.stringify({ orderId })), [`eventrunner.ticket-checkout.${uid}`, ORDER.orderId]);

    await page.goto('/tickets');
    await expect(page.getByRole('button', { name: 'Resume existing checkout' })).toBeVisible();

    answer = { status: 'paid', paymentStatus: 'succeeded' };
    await page.reload();
    await expect(page.getByText('Your earlier order is confirmed and its tickets are issued.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Resume existing checkout' })).toHaveCount(0);
    await assertPageFits(page, 'A finished earlier order');
    await screenshot(page, `stripe-earlier-order-paid-${width}`);

    answer = { status: 'expired', paymentStatus: 'expired' };
    await page.reload();
    await expect(page.getByText('Your earlier order expired. Nothing was charged.')).toBeVisible();
    const add = page.getByRole('button', { name: 'Add 1 General admission ticket' });
    await expect(add).toBeVisible();
    await assertPageFits(page, 'A new order after an expired one');
    await screenshot(page, `stripe-earlier-order-expired-${width}`);
    // Nothing is left of the old order after a reload.
    await page.reload();
    await expect(add).toBeVisible();
    await expect(page.getByText('Your earlier order expired. Nothing was charged.')).toHaveCount(0);
  });

  // Refs #2673: a first purchase read "Continue your existing order" while its
  // order was made and while Stripe's page loaded.
  for (const width of [390, 1280]) test(`a first purchase says what it waits for until Stripe opens at ${width}px`, async ({ page }) => {
    const payment = 'https://checkout.stripe.com/c/pay/synthetic';
    let answerCheckout;
    let stripeOpens = false;
    const checkoutHeld = new Promise((resolve) => { answerCheckout = resolve; });
    await mockEndpoint(page, 'ticketingCatalog', async () => PUBLIC);
    await mockEndpoint(page, 'ticketingOrderStatus', async () => ({ ...ORDER, status: 'pending', paymentStatus: 'unpaid', checkoutUrl: payment, tickets: [] }));
    await mockEndpoint(page, 'ticketingCheckout', async () => { await checkoutHeld; return { orderId: ORDER.orderId, status: 'pending', paymentStatus: 'unpaid', checkoutUrl: payment }; });
    await page.route(`${payment}**`, (route) => route.fulfill(stripeOpens ? { contentType: 'text/html', body: '<h1>Stripe stand-in</h1>' } : { status: 204 }));
    await page.setViewportSize({ width, height: 844 });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/tickets');
    await page.getByRole('button', { name: 'Add 1 General admission ticket' }).click();
    await page.getByRole('button', { name: 'Next: Attendees' }).click();
    await page.getByLabel('First name', { exact: true }).fill(TICKET.firstName);
    await page.getByLabel('Last name', { exact: true }).fill(TICKET.lastName);
    await page.getByLabel('Attendee email', { exact: true }).fill(TICKET.email);
    await page.getByRole('button', { name: 'Next: Questions' }).click();
    await page.getByLabel('Organization (required)').fill(ORGANIZATION);
    await page.getByRole('button', { name: 'Next: Review' }).click();
    await page.getByRole('checkbox', { name: 'I have read and accept the refund policy' }).check();
    await page.getByRole('button', { name: 'Continue to Stripe — $25' }).click();

    const making = page.getByRole('heading', { name: 'Making your order' });
    await expect(making).toBeFocused();
    await expect(making).toBeInViewport();
    await assertPageFits(page, 'While the order is made');
    await screenshot(page, `stripe-making-order-${width}`);

    // An empty answer leaves the browser here, as a page that does not open does.
    answerCheckout();
    await expect(page.getByRole('heading', { name: 'Opening Stripe’s payment page' })).toBeFocused();
    await expect(page.getByRole('link', { name: 'Open the payment page' })).toHaveAttribute('href', payment);
    await expect(page.getByRole('button', { name: 'Resume existing checkout' })).toHaveCount(0);
    await assertPageFits(page, 'While Stripe opens');
    await screenshot(page, `stripe-opening-payment-${width}`);

    stripeOpens = true;
    await page.getByRole('link', { name: 'Open the payment page' }).click();
    await expect(page.getByRole('heading', { name: 'Stripe stand-in' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Continue your existing order' })).toBeVisible();
  });

  // Refs #676. The console and Stripe are stand-ins: Stripe's page sends the
  // browser back as the console's return page does.
  for (const width of [390, 1280]) test(`an Owner connects Stripe again and sees each state at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    let connection = { connectionEnded: true, reconnect: null };
    const calls = [];
    const stripeAccount = { chargesEnabled: false, name: 'Synthetic Newsroom', missing: ['identity', 'bank'] };
    await mockEndpoint(page, 'getTicketingStatus', async () => ({ provider: 'stripe', stripeAccount: connection.reconnect ? stripeAccount : null, webhookSupported: true, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } }));
    await mockEndpoint(page, 'ticketingCommerceAdmin', async (body) => {
      if (body.action === 'orders') return { orders: [], nextCursor: null };
      if (body.action === 'tickets') return { tickets: [], nextCursor: null };
      if (body.action === 'startStripe') { calls.push(body); return { url: 'https://connect.stripe.com/oauth/authorize?state=site_x' }; }
      if (body.action === 'finishStripe') { calls.push(body); connection = { connectionEnded: true, reconnect: 'moving' }; }
      return { provider: 'stripe', mode: 'test', catalog: CATALOG, inventory: { held: 0, sold: 0 }, connected: true, ...connection };
    });
    await page.route('https://connect.stripe.com/**', (route) => route.fulfill({
      contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(`${APP_BASE_URL}/admin/ticketing#state=site_x&code=ac_browser`)})</script>`,
    }));
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/ticketing');
    const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Stripe sales', exact: true }) });
    const again = page.getByRole('button', { name: 'Connect Stripe again' });
    await expect(again).toBeVisible();
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    await assertPageFits(page, 'the ended state');
    await screenshot(page, `stripe-reconnect-ended-${width}`, panel);
    await again.click();
    await expect(page.getByText(/Paid ticket sales stay closed while we check the account/)).toBeVisible();
    await expect(page).toHaveURL(`${APP_BASE_URL}/admin/ticketing`);
    expect(calls[1]).toMatchObject({ action: 'finishStripe', state: 'site_x', code: 'ac_browser' });
    const hash = await page.evaluate(async (text) => [...new Uint8Array(await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
      .map((byte) => byte.toString(16).padStart(2, '0')).join(''), calls[1].verifier);
    expect(calls[0]).toEqual({ action: 'startStripe', verifierHash: hash, returnUrl: `${APP_BASE_URL}/admin/ticketing` });
    await screenshot(page, `stripe-reconnect-moving-${width}`, panel);
    for (const [reconnect, text] of [['waiting', /cannot take payments yet.*a bank account for payouts/], ['failed', /we could not finish/]]) {
      connection = { connectionEnded: true, reconnect, missing: ['identity', 'bank'] };
      await page.reload();
      await expect(page.getByText(text)).toBeVisible();
      await assertPageFits(page, reconnect);
      await screenshot(page, `stripe-reconnect-${reconnect}-${width}`, panel);
    }
  });

  // Refs #1804. The same stand-ins, on a site that imports its tickets.
  for (const width of [390, 1440]) test(`an Owner connects a first Stripe account and sees each state at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.unroute(/\/generated\/eventConfig\.js/);
    let provider = 'manual';
    let start = null;
    let connection = { connectionEnded: true, reconnect: 'waiting', missing: ['identity', 'bank'] };
    const stripeAccount = { chargesEnabled: false, name: 'Synthetic Newsroom', missing: ['identity', 'bank'] };
    await mockEndpoint(page, 'getTicketingStatus', async () => ({ provider, ...(provider === 'stripe' ? { stripeAccount } : {}), webhookSupported: false, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } }));
    await mockEndpoint(page, 'ticketingListTickets', async () => ({ tickets: [], nextCursor: null }));
    await mockEndpoint(page, 'ticketingCommerceAdmin', async (body) => {
      if (body.action === 'startStripe') return { url: 'https://connect.stripe.com/oauth/authorize?state=site_x' };
      if (body.action === 'finishStripe') start = { state: 'moving', displayName: 'Synthetic Newsroom' };
      if (body.action === 'orders') return { orders: [], nextCursor: null };
      if (body.action === 'tickets') return { tickets: [], nextCursor: null };
      if (body.action === 'catalog') return { provider: 'stripe', mode: 'test', catalog: null, inventory: { held: 0, sold: 0 }, importedTickets: 120, ...connection };
      return { provider, start, ...(body.action === 'finishStripe' ? { connected: true } : {}) };
    });
    await page.route('https://connect.stripe.com/**', (route) => route.fulfill({
      contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(`${APP_BASE_URL}/admin/ticketing#state=site_x&code=ac_browser`)})</script>`,
    }));
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/ticketing');
    const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Sell tickets with Stripe', exact: true }) });
    const connect = panel.getByRole('button', { name: 'Connect Stripe', exact: true });
    await expect(connect).toBeVisible();
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    await assertPageFits(page, 'before the connection');
    await screenshot(page, `stripe-first-before-${width}`, panel);
    await connect.click();
    const question = page.getByRole('dialog', { name: 'Change to Stripe ticket sales?' });
    await expect(question).toBeVisible();
    await screenshot(page, `stripe-first-question-${width}`);
    await question.getByRole('button', { name: 'Continue to Stripe' }).click();
    await expect(panel.getByText(/The Stripe account Synthetic Newsroom is connected\. The site is changing/)).toBeVisible();
    await expect(page).toHaveURL(`${APP_BASE_URL}/admin/ticketing`);
    await screenshot(page, `stripe-first-moving-${width}`, panel);
    for (const [state, text] of [['saved', /with its next update/], ['ended', /^Stripe is not connected\. Paid ticket sales are closed\./], ['failed', /We could not finish/]]) {
      start = { state, changes: true, displayName: 'Synthetic Newsroom' };
      await page.reload();
      await expect(panel.getByText(text)).toBeVisible();
      await assertPageFits(page, state);
      await screenshot(page, `stripe-first-${state}-${width}`, panel);
    }
    provider = 'stripe';
    start = null;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const sales = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Stripe sales', exact: true }) });
    await expect(sales.getByText('Imported tickets, not in the capacity')).toBeVisible();
    await expect(panel).toHaveCount(0);
    // The list stays usable after the change.
    await expect(page.getByRole('heading', { name: 'Import tickets from a CSV' })).toBeVisible();
    await expect(page.getByLabel('CSV file')).toBeEnabled();
    // Paid sales begin closed, and nothing promises that they open by themselves while ticket sales are off.
    await expect(sales.getByText(/cannot take payments yet.*a bank account for payouts\. Add this in your Stripe Dashboard\.$/)).toBeVisible();
    await expect(sales.getByText('Stripe account: Synthetic Newsroom')).toBeVisible();
    await expect(sales.getByRole('button', { name: 'Pause sales' })).toHaveCount(0);
    await assertPageFits(page, 'after the change');
    await screenshot(page, `stripe-first-after-${width}`, sales);
    connection = { connectionEnded: false, reconnect: null, missing: [] };
    stripeAccount.chargesEnabled = true;
    await page.reload();
    await expect(sales.getByText('Imported tickets, not in the capacity')).toBeVisible();
    await expect(sales.getByText(/cannot take payments yet/)).toHaveCount(0);
    await screenshot(page, `stripe-first-open-${width}`, sales);
    await page.getByText('Ticket settings', { exact: true }).click();
    await expect(page.getByText('Imported tickets (120) are not counted here. Enter the places that are left for this site to sell.')).toBeVisible();
    await screenshot(page, `stripe-first-settings-${width}`, page.locator('.planner-fields').first());
  });

  test('reopening sales updates an unedited catalog editor without an unsaved-edits warning', async ({ page }) => {
    test.setTimeout(120_000);
    let saved = { ...CATALOG, salesPaused: true };
    const writes = [];
    await mockEndpoint(page, 'getTicketingStatus', async () => ({ provider: 'stripe', webhookSupported: true, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } }));
    await mockEndpoint(page, 'ticketingCommerceAdmin', async (body) => {
      if (body.action === 'pauseSales') saved = { ...saved, revision: saved.revision + 1, salesPaused: body.paused };
      if (body.action === 'saveCatalog') { writes.push(body); saved = { ...body.catalog, revision: saved.revision + 1 }; }
      if (body.action === 'orders') return { orders: [], nextCursor: null };
      if (body.action === 'tickets') return { tickets: [], nextCursor: null };
      return { provider: 'stripe', mode: 'test', catalog: saved, inventory: { held: 0, sold: 0 } };
    });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/ticketing');
    await expect(page.getByRole('heading', { name: 'Stripe sales', exact: true })).toBeVisible();
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    await page.getByText('Ticket settings', { exact: true }).click();
    const sales = page.getByRole('switch', { name: 'Ticket sales' });
    await expect(sales).not.toBeChecked();
    await page.getByRole('button', { name: 'Reopen sales', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Reopen new ticket sales?' });
    await dialog.getByLabel('Reason for changing sales').fill('Launch approved.');
    await dialog.getByRole('button', { name: 'Reopen new sales' }).click();
    await expect(page.getByText('New sales enabled')).toBeVisible();
    await expect(sales).toBeChecked();
    await expect(page.getByText(/The saved catalog has changed/)).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'The editor now shows the current saved catalog.' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Discard unsaved edits and reload catalog' })).toHaveCount(0);
    await screenshot(page, 'stripe-catalog-after-reopen', page.locator('form').filter({ hasText: 'Ticket types' }));
    await page.locator('form').filter({ hasText: 'Ticket types' }).getByRole('button', { name: 'Save ticket settings', exact: true }).click();
    await expect(page.getByText('Catalog saved. Existing orders keep the prices they were issued with.')).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0].expectedRevision).toBe(CATALOG.revision + 1);
    expect(writes[0].catalog.salesPaused).toBe(false);
  });

  test('reopening sales from an old tab says they are paused and changes nothing', async ({ page }) => {
    const message = 'Someone changed this since you opened it, so nothing was changed. Ticket sales are paused now. Go back and check the ticket settings, then try again.';
    const pressed = [];
    await mockEndpoint(page, 'getTicketingStatus', async () => ({ provider: 'stripe', webhookSupported: true, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } }));
    await mockEndpoint(page, 'ticketingCommerceAdmin', async (body, route) => {
      if (body.action === 'pauseSales') {
        pressed.push(body);
        await route.fulfill({ status: 409, headers: HEADERS, json: { error: { code: 'stale-confirmation', message } } });
        return null;
      }
      if (body.action === 'orders') return { orders: [], nextCursor: null };
      if (body.action === 'tickets') return { tickets: [], nextCursor: null };
      return { provider: 'stripe', mode: 'test', catalog: { ...CATALOG, salesPaused: true }, inventory: { held: 0, sold: 0 } };
    });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/ticketing');
    await expect(page.getByRole('heading', { name: 'Stripe sales', exact: true })).toBeVisible();
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    await page.getByRole('button', { name: 'Reopen sales', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Reopen new ticket sales?' });
    await dialog.getByLabel('Reason for changing sales').fill('Launch approved.');
    await dialog.getByRole('button', { name: 'Reopen new sales' }).click();
    await expect(dialog.getByText(message)).toBeVisible();
    expect(pressed).toEqual([expect.objectContaining({ paused: false, expectedRevision: CATALOG.revision })]);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await assertPageFits(page, `Refused reopen at ${width}px`);
      await screenshot(page, `old-tab-sales-${width}`);
    }
  });

  test('an empty cart asks for a ticket choice instead of offering a free reservation', async ({ page }) => {
    await mockEndpoint(page, 'ticketingCatalog', async () => PUBLIC);
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/tickets');
    await expect(page.getByLabel('Quantity — General admission')).toBeVisible();
    await expect(page.getByText('Choose a ticket to continue')).toBeVisible();
    await expect(page.getByText(/No payment is required/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Reserve tickets|Continue to Stripe/ })).toHaveCount(0);
    await screenshot(page, 'stripe-empty-cart-mobile', page.locator('section').filter({ hasText: 'Choose your tickets' }));
    await page.getByRole('button', { name: 'Next: Attendees' }).click();
    await expect(page.getByRole('alert')).toHaveText('Choose at least one ticket.');
    await expect(page.getByRole('alert')).toBeFocused();
    await page.getByRole('button', { name: 'Add 1 General admission ticket' }).click();
    await expect(page.getByText('Choose a ticket to continue')).toHaveCount(0);
    await expect(page.getByText('Choose at least one ticket.', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Total for 1 ticket', { exact: true })).toBeVisible();
    // The buy bar holds the total and the button at the bottom of a phone
    // screen, over no part of the footer at the end of the page.
    const bar = page.locator('.ticket-buy-bar');
    await expect(bar).toContainText('$25');
    // Large text wraps the bar. The page then keeps the taller bar's height free.
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
    await expect.poll(async () => {
      await page.evaluate(() => window.scrollTo(0, 1e6));
      const [tall, footer] = [await bar.boundingBox(), await page.getByRole('contentinfo').boundingBox()];
      return tall.height > 100 && footer.y + footer.height <= tall.y + 1;
    }).toBe(true);
    // At 320 px with large text, the counter still fits beside or under the name.
    await page.setViewportSize({ width: 320, height: 844 });
    await expect.poll(async () => { const box = await page.getByRole('button', { name: 'Add 1 General admission ticket' }).boundingBox(); return box.x + box.width; }).toBeLessThanOrEqual(320);
    for (const name of ['Next: Attendees', 'Remove 1 General admission ticket']) {
      const box = await page.getByRole('button', { name }).boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
    expect(await page.locator('.ticket-buy-bar').evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    for (const end of [0, 1e6]) {
      await page.evaluate((top) => window.scrollTo(0, top), end);
      await expect.poll(async () => { const box = await bar.boundingBox(); return Math.round(box.y + box.height); }).toBe(844);
    }
    const [barBox, footerBox] = [await bar.boundingBox(), await page.getByRole('contentinfo').boundingBox()];
    expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(barBox.y + 1);
    for (const name of ['Add 1 General admission ticket', 'Remove 1 General admission ticket']) {
      const box = await page.getByRole('button', { name }).boundingBox();
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    // A wide window that is shorter than the list also keeps the total in view.
    await page.setViewportSize({ width: 1280, height: 560 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(async () => { const box = await bar.boundingBox(); return Math.round(box.y + box.height); }).toBe(560);
    // At the end of the page the bar rests under the list, above the footer.
    await page.evaluate(() => window.scrollTo(0, 1e6));
    await expect.poll(async () => { const [rest, foot] = [await bar.boundingBox(), await page.getByRole('contentinfo').boundingBox()]; return rest.y + rest.height <= foot.y; }).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Next: Attendees' }).click();
    await page.getByLabel('First name', { exact: true }).fill(TICKET.firstName);
    await page.getByLabel('Last name', { exact: true }).fill(TICKET.lastName);
    await page.getByLabel('Attendee email', { exact: true }).fill(TICKET.email);
    await page.getByRole('button', { name: 'Next: Questions' }).click();
    await page.getByLabel('Organization (required)').fill(ORGANIZATION);
    await page.getByRole('button', { name: 'Next: Review' }).click();
    await expect(page.getByRole('button', { name: 'Continue to Stripe — $25' })).toBeVisible();
  });

  test('promo codes: staff add a code, and a buyer sees the lower total on Review', async ({ page }) => {
    test.setTimeout(180_000);
    let codes = [];
    const checkoutBodies = [];
    await mockEndpoint(page, 'getTicketingStatus', async () => ({ provider: 'stripe', webhookSupported: true, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } }));
    await mockEndpoint(page, 'ticketingCommerceAdmin', async (body) => {
      if (body.action === 'catalog') return { provider: 'stripe', mode: 'test', catalog: CATALOG, inventory: { held: 0, sold: 0 } };
      if (body.action === 'orders') return { orders: [], nextCursor: null };
      if (body.action === 'tickets') return { tickets: [], nextCursor: null };
      if (body.action === 'savePromoCode') codes = [{ ...body.promo, code: body.promo.code.toUpperCase(), used: 0 }];
      return { codes };
    });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/ticketing');
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    await page.getByText('Promo codes', { exact: true }).first().click();
    await page.getByRole('button', { name: 'New promo code' }).click();
    await page.getByLabel('Code', { exact: true }).fill('early');
    await page.getByLabel('Percent off', { exact: true }).fill('20');
    await page.getByLabel('Use limit (tickets)', { exact: true }).fill('50');
    await page.getByRole('button', { name: 'Save promo code', exact: true }).click();
    await expect(page.getByText('Promo code saved.')).toBeVisible();
    await expect(page.getByRole('listitem', { name: 'EARLY' })).toContainText('20% off each ticket');
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['mobile', { width: 390, height: 844 }]]) {
      await page.setViewportSize(viewport);
      await assertPageFits(page, `Promo codes at ${viewport.width}px`);
      await screenshot(page, `stripe-promo-admin-${name}`, page.getByRole('listitem', { name: 'EARLY' }).locator('xpath=ancestor::section[1]'));
    }

    await page.setViewportSize({ width: 1440, height: 1000 });
    await mockEndpoint(page, 'ticketingCatalog', async () => PUBLIC);
    await mockEndpoint(page, 'ticketingPromoPreview', async (body) => {
      expect(body).toEqual({ code: 'early', catalogRevision: CATALOG.revision, lines: [{ ticketTypeId: 'general', quantity: 2 }] });
      return { code: 'EARLY', subtotalAmount: 4000, totalAmount: 4000, discountAmount: 1000, lines: [{ ticketTypeId: 'general', name: TYPE.name, quantity: 2, unitAmount: 2000, lineAmount: 4000, listUnitAmount: 2500 }] };
    });
    await mockEndpoint(page, 'ticketingCheckout', async (body) => {
      checkoutBodies.push(body);
      return { orderId: ORDER.orderId, status: 'pending', paymentStatus: 'pending', checkoutUrl: null, expiresAt: '2030-01-01T12:00:00Z' };
    });
    await mockEndpoint(page, 'ticketingOrderStatus', async () => ({ ...ORDER, status: 'pending', paymentStatus: 'pending', tickets: [] }));
    await page.goto('/tickets');
    await page.getByRole('button', { name: 'Add 1 General admission ticket' }).click({ clickCount: 2 });
    await page.getByRole('button', { name: 'Next: Attendees' }).click();
    for (const [index, field] of ['First name', 'Last name', 'Attendee email'].entries()) {
      const inputs = page.getByLabel(field, { exact: true });
      await inputs.nth(0).fill(['Synthetic', 'Attendee', 'promo-one@example.test'][index]);
      await inputs.nth(1).fill(['Second', 'Attendee', 'promo-two@example.test'][index]);
    }
    await page.getByRole('button', { name: 'Next: Questions' }).click();
    await page.getByLabel('Organization (required)').nth(0).fill(ORGANIZATION);
    await page.getByLabel('Organization (required)').nth(1).fill(ORGANIZATION);
    await page.getByRole('button', { name: 'Next: Review' }).click();
    // Enter applies the code; it must not submit the review form, whose submit is Pay.
    await page.getByLabel('Promo code').fill('early');
    await page.getByLabel('Promo code').press('Enter');
    await expect(page.getByText('Promo code EARLY', { exact: true })).toBeVisible();
    expect(checkoutBodies).toHaveLength(0);
    await page.getByRole('checkbox', { name: 'I have read and accept the refund policy' }).check();
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['mobile', { width: 390, height: 844 }]]) {
      await page.setViewportSize(viewport);
      await assertPageFits(page, `Review with a code at ${viewport.width}px`);
      await screenshot(page, `stripe-promo-review-${name}`, page.locator('dl').filter({ hasText: 'Promo code EARLY' }).locator('xpath=ancestor::div[1]'));
    }
    await page.getByRole('button', { name: 'Continue to Stripe — $40' }).click();
    await expect(page).toHaveURL(/\/tickets\/status/);
    expect(checkoutBodies[0].promoCode).toBe('EARLY');
  });

  test('organizer review dialog traps focus, preserves cancellation meaning, and fits desktop/mobile', async ({ page }) => {
    test.setTimeout(180_000);
    const actions = [];
    let ticket = { ...TICKET };
    const detail = () => ({ order: ORDER, tickets: [ticket], audit: actions.filter((action) => action.action === 'cancelTickets').map((action, index) => ({ id: `audit-${index}`, action: 'cancelTickets', at: '2026-01-02T12:00:00Z', actorUid: 'synthetic-operator', reason: action.reason, ticketIds: action.ticketIds })), stripeDashboardUrl: 'https://dashboard.stripe.com/acct_synthetic/test/payments/pi_synthetic' });
    await mockEndpoint(page, 'getTicketingStatus', async () => ({ provider: 'stripe', webhookSupported: true, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } }));
    await mockEndpoint(page, 'ticketingCommerceAdmin', async (body) => {
      actions.push(body);
      if (body.action === 'catalog') return { provider: 'stripe', mode: 'test', catalog: CATALOG, inventory: { held: 0, sold: 1 } };
      if (body.action === 'orders') return { orders: [ORDER], nextCursor: null };
      if (body.action === 'tickets') return { tickets: [ticket], nextCursor: null };
      if (body.action === 'cancelTickets') ticket = { ...ticket, status: 'cancelled' };
      return detail();
    });
    await mockEndpoint(page, 'ticketingCheckIn', async () => ({ result: 'already_checked_in', ticket: { ...ticket, checkedInAt: '2026-01-02T10:00:00Z' } }));
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/ticketing');
    await expect(page.getByRole('heading', { name: 'Stripe sales', exact: true })).toBeVisible();
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    await page.getByRole('region', { name: 'Orders', exact: true }).getByRole('button', { name: /^View order / }).first().click();
    await expect(page.getByRole('heading', { name: 'Order details', exact: true })).toBeVisible();
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['mobile', { width: 390, height: 844 }], ['narrow', { width: 320, height: 800 }]]) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => window.scrollTo(0, 0));
      await assertPageFits(page, `Organizer ticketing at ${viewport.width}px`);
      await screenshot(page, `stripe-organizer-${name}`);
    }
    await page.getByRole('checkbox', { name: /Select Synthetic Attendee/ }).check();
    const opener = page.getByRole('button', { name: 'Review ticket cancellation' });
    await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Cancel the selected admission tickets?' });
    await expect(dialog).toBeVisible();
    expect(actions.filter((action) => action.action === 'cancelTickets')).toHaveLength(0);
    await expect(dialog.getByText(/No refund payment is created/)).toBeVisible();
    await expect(dialog.getByText(/Sold seats will not be returned/)).toBeVisible();
    // Opening focuses the heading; reverse navigation starts at the final
    // control, and repeated Tab navigation stays inside in both directions.
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: 'Go back' })).toBeFocused();
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let index = 0; index < 8; index += 1) {
        await page.keyboard.press(key);
        const focus = await dialog.evaluate((element) => ({ inside: element.contains(document.activeElement), tag: document.activeElement?.tagName }));
        expect(focus.inside, `${key} stays inside the review dialog (active element: ${focus.tag})`).toBe(true);
      }
    }
    await screenshot(page, 'stripe-cancel-review-mobile', dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await opener.click();
    await dialog.getByLabel('Reason for this action', { exact: true }).fill('The attendee cannot attend.');
    await dialog.getByRole('button', { name: 'Cancel 1 admission tickets' }).click();
    await expect(page.getByText('Selected tickets cancelled. No money was refunded and no seats were restocked.')).toBeVisible();
    expect(actions.filter((action) => action.action === 'cancelTickets')).toEqual([{ action: 'cancelTickets', orderId: ORDER.orderId, ticketIds: [TICKET.externalId], reason: 'The attendee cannot attend.', confirmed: true }]);
    await expect(page.getByRole('link', { name: /Open this payment in Stripe Dashboard/ })).toHaveAttribute('href', 'https://dashboard.stripe.com/acct_synthetic/test/payments/pi_synthetic');
  });

  // #2454: the door page stays still when the day line arrives and at every size.
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }, { width: 1920, height: 1080 }]) test(`the door stops a ticket for another day and records why it was let in, at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const FRIDAY = { ...TICKET, ticketClass: 'Friday pass', dayIds: ['day-2'], arrivals: [], wrongDays: [], confirmationVersion: 'seen' };
    const at = '2027-05-15T13:12:00.000Z';
    const reason = 'The Friday workshop was full.';
    const requests = [];
    let ticket = FRIDAY;
    await mockEndpoint(page, 'getTicketingStatus', async () => ({ provider: 'stripe', webhookSupported: true, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } }));
    await mockEndpoint(page, 'ticketingCommerceAdmin', async (body) => {
      if (body.action === 'catalog') return { provider: 'stripe', mode: 'test', catalog: { ...CATALOG, ticketTypes: [{ ...TYPE, name: 'Friday pass', dayIds: ['day-2'] }] }, inventory: { held: 0, sold: 1 } };
      if (body.action === 'orders') return { orders: [ORDER], nextCursor: null };
      if (body.action === 'tickets') return { tickets: [ticket], nextCursor: null };
      return { order: ORDER, tickets: [ticket], stripeDashboardUrl: null, audit: [{ id: 'log', action: 'ticketing.admitted-wrong-day', at, actorEmail: ADMIN_EMAIL, reason, ticketIds: [TICKET.id], dayIds: ['day-2'], day: 'day-3' }] };
    });
    let answerToday;
    const todayAsked = new Promise((resolve) => { answerToday = resolve; });
    await mockEndpoint(page, 'ticketingCheckIn', async (body) => {
      if (body.action === 'today') { await todayAsked; return { today: 'day-3' }; }
      requests.push(body);
      if (!body.reason) return { result: 'wrong_day', today: 'day-3', ticket, otherTicket: { id: 'saturday-seat', ticketClass: 'Saturday pass' } };
      ticket = { ...FRIDAY, arrivals: [at], checkedInAt: at, wrongDays: [{ at, day: 'day-3', reason: body.reason }] };
      return { result: 'checked_in', today: 'day-3', ticket };
    });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/door');
    const code = page.getByLabel('Name or ticket code');
    await expect(code).toBeVisible();
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    const before = await code.boundingBox();
    answerToday();
    await expect(page.getByText('Today counts as Saturday, May 15.')).toBeVisible();
    expect((await code.boundingBox()).y).toBe(before.y);

    await code.fill(TICKET.externalId);
    await code.press('Enter');
    await expect(page.getByText(/Wrong day. This ticket is not valid today/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check in with Saturday pass' })).toBeVisible();
    await assertPageFits(page, `Wrong day at ${viewport.width}px`);
    await page.getByText('Today counts as').evaluate((line) => line.scrollIntoView({ block: 'center' }));
    await page.evaluate((top) => window.scrollBy(0, top), viewport.height / 2 - 200);
    await screenshot(page, `day-ticket-door-${viewport.width}`);
    await page.getByRole('button', { name: 'Admit with this reason' }).click();
    const field = page.getByLabel('Reason to admit on the wrong day');
    await expect(field).toBeFocused();
    await field.fill(reason);
    await page.getByRole('button', { name: 'Admit with this reason' }).click();
    await expect(page.getByText('Checked in. Admit this attendee.')).toBeVisible();
    await expect(code).toBeFocused();
    expect(requests).toEqual([
      { ...SCAN, action: 'checkIn', ticketId: TICKET.externalId },
      { ...SCAN, action: 'checkIn', ticketId: TICKET.externalId, reason, expectedVersion: 'seen' },
    ]);
    await page.getByRole('link', { name: 'Look up, change or cancel a ticket' }).click();
    await expect(page.getByRole('region', { name: 'Admission tickets', exact: true }).getByText('May 15 (wrong day)')).toBeAttached();
    await page.getByRole('region', { name: 'Orders', exact: true }).getByRole('button', { name: /^View order / }).first().click();
    const entry = page.getByText('Valid on Friday, May 14. Admitted for Saturday, May 15.');
    await entry.scrollIntoViewIfNeeded();
    await expect(entry).toBeVisible();
    await assertPageFits(page, `Order with a wrong day at ${viewport.width}px`);
    await screenshot(page, `day-ticket-order-${viewport.width}`);
  });

  // #2687: a person without a ticket, on the phone of a volunteer.
  for (const viewport of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) test(`the door finds a person by name and checks in only the chosen one, at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const requests = [];
    const row = { ticketClass: 'General admission', status: 'valid', arrivedAt: null, validToday: true };
    await page.route('**/ticketingCommerceAdmin**', () => { throw new Error('the door page reads no lists'); });
    await mockEndpoint(page, 'ticketingCheckIn', async (body) => {
      if (body.action === 'today') return { today: 'day-1' };
      requests.push(body);
      if (body.action === 'findAtDoor') return { today: 'day-1', more: false, people: [
        { ...row, id: 'seat-a', firstName: 'Ana', lastName: 'Núñez', emailStart: 'ana' },
        { ...row, id: 'seat-b', firstName: 'Ana', lastName: 'Núñez de la Fuente-Montgomery', emailStart: 'nun' },
        { ...row, id: 'seat-c', firstName: 'Ana', lastName: 'Núñez', emailStart: 'an', arrivedAt: '2027-05-13T13:05:00Z' },
      ] };
      return { result: 'checked_in', today: 'day-1', ticket: { ...TICKET, externalId: 'seat-b', firstName: 'Ana', lastName: 'Núñez de la Fuente-Montgomery', checkedInAt: '2027-05-13T13:12:00Z', arrivals: ['2027-05-13T13:12:00Z'], wrongDays: [] } };
    });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/door');
    const field = page.getByLabel('Name or ticket code');
    await expect(field).toBeVisible();
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    expect((await field.boundingBox()).y, 'the field is on the first screen').toBeLessThan(viewport.height / 2);
    await field.fill('nunez ana');
    await field.press('Enter');
    await expect(page.getByText('3 people found.')).toBeVisible();
    await assertPageFits(page, `People at the door at ${viewport.width}px`);
    const button = page.getByRole('button', { name: /^Check in Ana Núñez de la Fuente/ });
    if (viewport.width === 390) expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await screenshot(page, `door-people-${viewport.width}`);
    await button.click();
    await expect(page.getByText('Checked in. Admit this attendee.')).toBeVisible();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('');
    expect(requests).toEqual([{ action: 'findAtDoor', search: 'nunez ana' }, { ...SCAN, ticketId: 'seat-b', action: 'checkIn' }]);
  });

  // #2687: the camera is a canvas that shows QR codes, so the real reader works on real frames.
  test('the door reads QR codes with the camera only after a tap, and closes it', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { encode } = await import('uqr');
    const other = 'IMP-77120';
    const codes = Object.fromEntries([TICKET.externalId, other, 'https://example.test/menu'].map((text) => [text, encode(text, { ecc: 'M', border: 4 }).data]));
    await page.addInitScript(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 640; canvas.height = 480;
      const context = canvas.getContext('2d');
      let grid = null;
      setInterval(() => {
        context.fillStyle = 'silver'; context.fillRect(0, 0, 640, 480);
        if (!grid) return;
        const cell = Math.floor(320 / grid.length);
        grid.forEach((line, y) => line.forEach((dark, x) => { context.fillStyle = dark ? 'black' : 'white'; context.fillRect(160 + x * cell, 80 + y * cell, cell, cell); }));
      }, 50);
      window.doorCamera = { asked: 0, tracks: [], show: (next) => { grid = next; } };
      navigator.mediaDevices.getUserMedia = async () => {
        window.doorCamera.asked += 1;
        if (window.doorCamera.block) throw new DOMException('no', 'NotAllowedError');
        const stream = canvas.captureStream(20);
        window.doorCamera.tracks.push(...stream.getTracks());
        return stream;
      };
    });
    const scans = [];
    await mockEndpoint(page, 'ticketingCheckIn', async (body) => {
      if (body.action === 'today') return { today: 'day-1' };
      scans.push(body.ticketId);
      return { result: 'checked_in', today: 'day-1', ticket: { ...TICKET, externalId: body.ticketId, firstName: body.ticketId === other ? 'Imani' : 'Ana', wrongDays: [] } };
    });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/door');
    const field = page.getByLabel('Name or ticket code');
    await expect(field).toBeVisible();
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    await expect(page.getByText(/The camera picture stays on this phone and is never saved/)).toBeVisible();
    expect(await page.evaluate(() => window.doorCamera.asked), 'no camera before the tap').toBe(0);
    await page.getByRole('button', { name: 'Scan with the camera' }).click();
    await expect(page.getByText('Hold the QR code in front of the camera.')).toBeVisible();
    const show = (text) => page.evaluate((grid) => window.doorCamera.show(grid), codes[text]);
    await show(TICKET.externalId);
    await expect(page.getByText('Ana Attendee')).toBeVisible();
    await assertPageFits(page, 'The door camera at 390px');
    await expect(page.getByText('Checked in. Admit this attendee.')).toBeInViewport();
    await screenshot(page, 'door-camera-390');
    // The code stays in view and is not sent again; the next person's code is.
    await show(other);
    await expect(page.getByText('Imani Attendee')).toBeVisible();
    await show('https://example.test/menu');
    await expect(page.getByText('This QR code is not a ticket for this event. Nobody is checked in.')).toBeVisible();
    expect(scans).toEqual([TICKET.externalId, other]);
    await page.getByRole('button', { name: 'Close the camera and type' }).click();
    await expect(field).toBeFocused();
    // Development mode opens it twice; no picture may stay on.
    expect(await page.evaluate(() => [...new Set(window.doorCamera.tracks.map((track) => track.readyState))])).toEqual(['ended']);
    // A blocked camera says one sentence, and the field is ready.
    await page.evaluate(() => { window.doorCamera.block = true; });
    await page.getByRole('button', { name: 'Scan with the camera' }).click();
    await expect(page.getByText('The camera is blocked for this site, so type the ticket code or a name.')).toBeVisible();
    await expect(field).toBeFocused();
    await screenshot(page, 'door-camera-blocked-390');
  });

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }, { width: 1920, height: 1080 }]) test(`an operator chooses the days of a ticket type, at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const saves = [];
    let catalog = { ...CATALOG, ticketTypes: [{ ...TYPE, name: 'Friday pass' }] };
    const inventory = { held: 0, sold: 12, types: { [TYPE.id]: { held: 0, sold: 12 } } };
    await mockEndpoint(page, 'getTicketingStatus', async () => ({ provider: 'stripe', webhookSupported: true, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } }));
    await mockEndpoint(page, 'ticketingCheckIn', async () => ({ today: 'day-1' }));
    await mockEndpoint(page, 'ticketingCommerceAdmin', async (body) => {
      if (body.action === 'saveCatalog') { saves.push(body.catalog.ticketTypes[0].dayIds); catalog = { ...body.catalog, revision: body.expectedRevision + 1 }; }
      if (['catalog', 'saveCatalog'].includes(body.action)) return { provider: 'stripe', mode: 'test', catalog, inventory };
      return body.action === 'orders' ? { orders: [], nextCursor: null } : { tickets: [], nextCursor: null };
    });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/ticketing');
    const settings = page.getByText('Ticket settings', { exact: true });
    await expect(settings).toBeVisible();
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    await settings.click();
    const validOn = page.getByRole('group', { name: 'Valid on' });
    await validOn.getByRole('radio', { name: 'Only these days' }).check();
    await page.getByRole('button', { name: 'Save ticket settings' }).click();
    await expect(validOn.getByText('Choose at least one event day, or the whole event.')).toBeVisible();
    expect(saves).toEqual([]);
    await validOn.getByRole('checkbox', { name: 'Friday, May 14' }).check();
    await expect(validOn.getByText(/The 12 tickets sold so far keep the days they were sold with/)).toBeVisible();
    const left = async (locator) => (await locator.boundingBox()).x;
    expect(await left(validOn.getByRole('radio').first())).toBe(await left(validOn.locator('legend')));
    await assertPageFits(page, `Days of a ticket type at ${viewport.width}px`);
    await page.getByRole('button', { name: 'Save ticket settings' }).click();
    await expect.poll(() => saves).toEqual([['day-2']]);
    await expect(validOn.getByRole('checkbox', { name: 'Friday, May 14' })).toBeChecked();
    await expect(validOn.getByText('Choose at least one event day, or the whole event.')).toHaveCount(0);
    await validOn.evaluate((field) => field.scrollIntoView({ block: 'center' }));
    await screenshot(page, `day-ticket-form-${viewport.width}`);
  });

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }, { width: 1920, height: 1080 }]) test(`a moved event day names its tickets and offers an email to their holders, at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const saved = (await adminDb().doc('config/event').get()).data();
    const audiences = [{ id: 'registered', label: 'Registered attendees', description: 'Everybody.' }, { id: 'day:day-2', label: 'Day tickets: Friday, June 4', description: 'Everybody with a valid ticket for this day.' }];
    await mockEndpoint(page, 'ticketingCommerceAdmin', async () => ({ count: 12 }));
    await mockEndpoint(page, 'listAnnouncementSends', async () => ({ sends: [], nextCursor: null, audiences, channel: { canSend: true, blocker: null, mode: 'app' } }));
    try {
      const third = saved.days.map((day) => (day.id === 'day-3' ? { ...day, date: '2027-06-05' } : day));
      await adminDb().doc('config/event').set({ days: third }, { merge: true });
      await signIn(page, ADMIN_EMAIL);
      await page.goto('/admin/settings');
      const date = page.getByLabel('Day 2 date');
      await expect(date).toHaveValue('2027-05-14');
      const endTour = page.getByRole('button', { name: 'End tour', exact: true });
      if (await endTour.isVisible()) await endTour.click();
      await date.fill('2027-06-04');
      await expect(page.getByText(/^12 day tickets for this day will move to Friday, June 4, 2027 when you save/)).toBeVisible();
      await assertPageFits(page, `A moved day at ${viewport.width}px`);
      await page.getByRole('button', { name: 'Save changes' }).click();
      const write = page.getByRole('link', { name: 'Write to these ticket holders' });
      await expect(write).toBeVisible();
      await write.evaluate((link) => link.scrollIntoView({ block: 'center' }));
      await screenshot(page, `day-ticket-moved-${viewport.width}`);
      await write.click();
      await expect(page.getByLabel('Audience')).toHaveValue('day:day-2');
      await expect(page.getByLabel('Subject', { exact: true })).toHaveValue('New date for your ticket: Friday, June 4, 2027');
      await assertPageFits(page, `The email for a moved day at ${viewport.width}px`);
      await screenshot(page, `day-ticket-moved-email-${viewport.width}`);
    } finally {
      await adminDb().doc('config/event').set({ days: saved.days }, { merge: true });
    }
  });

  // #2454: a buyer and an attendee read the days, on a small and a large screen, in both languages and schemes.
  for (const { width, height, language, colorScheme } of [
    { width: 390, height: 844, language: 'en', colorScheme: 'light' }, { width: 390, height: 844, language: 'es', colorScheme: 'dark' },
    { width: 1280, height: 900, language: 'es', colorScheme: 'light' }, { width: 1920, height: 1080, language: 'en', colorScheme: 'dark' },
  ]) test(`a day ticket says its days, ${language} ${colorScheme} at ${width}px`, async ({ page }) => {
    const spanish = language === 'es';
    const say = (english, words) => (spanish ? words : english);
    const savedTheme = (await adminDb().doc('config/theme').get()).data() ?? {};
    await adminDb().doc('config/event').set({ contentLanguages: BILINGUAL }, { merge: true });
    await adminDb().doc('config/theme').set({ mode: 'system' }, { merge: true });
    try {
      await useStripeDeploy(page, { spanish: true });
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height });
      const types = [{ ...TYPE, id: 'full', name: 'Full pass', dayIds: null }, { ...TYPE, id: 'friday', name: 'Friday pass', description: 'Main day.', dayIds: ['day-2'] }, { ...TYPE, id: 'two', name: 'Workshops and Saturday', description: '', dayIds: ['day-1', 'day-3'] }];
      await mockEndpoint(page, 'ticketingCatalog', async () => { await new Promise((done) => { setTimeout(done, 1500); }); return { ...PUBLIC, ticketTypes: types }; });
      await mockEndpoint(page, 'ticketingOrderStatus', async () => ({ ...ORDER, tickets: [{ ...TICKET, ticketClass: 'Friday pass', dayIds: ['day-2'] }] }));
      await page.addInitScript(() => {
        window.shifts = [];
        new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push(entry.value); }).observe({ type: 'layout-shift', buffered: true });
      });
      await signIn(page, ADMIN_EMAIL);
      await page.goto(`/tickets?lang=${language}`);
      await expect(page.getByText(say('Valid only on Friday, May 14', 'Acceso solo el viernes 14 de mayo'))).toBeVisible();
      await expect(page.getByText(say('Valid only on Thursday, May 13 and Saturday, May 15', 'Acceso solo el jueves 13 de mayo y el sábado 15 de mayo'))).toBeVisible();
      await expect(page.getByText(say('Valid on all event days', 'Acceso todos los días del evento'))).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const moved = await page.evaluate(() => new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(() => done(window.shifts.reduce((sum, value) => sum + value, 0)))); }));
      test.info().annotations.push({ type: 'layout-shift', description: String(moved) });
      expect(moved).toBeLessThan(0.005);
      await assertPageFits(page, `Day tickets at ${width}px`);
      await screenshot(page, `day-ticket-buy-${language}-${colorScheme}-${width}`);
      await page.goto(`/tickets/status?orderId=${ORDER.orderId}&lang=${language}`);
      const ticket = page.locator('.ticket-document');
      await expect(ticket.getByText(say('Valid on', 'Días de acceso'), { exact: true })).toBeVisible();
      await expect(ticket.getByText(say('Friday, May 14', 'viernes 14 de mayo'), { exact: true })).toBeVisible();
      await assertPageFits(page, `Ticket with days at ${width}px`);
      await ticket.evaluate((node) => node.scrollIntoView({ block: 'center' }));
      await screenshot(page, `day-ticket-mine-${language}-${colorScheme}-${width}`);
    } finally {
      await adminDb().doc('config/theme').set(savedTheme);
      await adminDb().doc('config/event').set({ ...originalEvent, historicalDemo: false });
    }
  });

  for (const [width, language, payment, heading] of [
    [390, 'es', 'Confirmando el pago', 'Estamos confirmando tu pedido'], [1280, 'en', 'Confirming payment', 'We are confirming your order'],
  ]) test(`a buyer back from Stripe reads that the payment is being confirmed, ${language} at ${width}px`, async ({ page }) => {
    await adminDb().doc('config/event').set({ contentLanguages: BILINGUAL }, { merge: true });
    try {
      await useStripeDeploy(page, { spanish: true });
      await page.setViewportSize({ width, height: 900 });
      await mockEndpoint(page, 'ticketingOrderStatus', async () => ({ ...ORDER, status: 'pending', paymentStatus: 'unpaid', checkoutUrl: 'https://checkout.stripe.com/c/pay/synthetic', tickets: [] }));
      await signIn(page, ADMIN_EMAIL);
      await page.goto(`/tickets/status?orderId=${ORDER.orderId}&completed=1&lang=${language}`);
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
      await expect(page.getByText(payment, { exact: true })).toBeVisible();
      await expect(page.locator('a[href^="https://checkout.stripe.com"]')).toHaveCount(0);
      await assertPageFits(page, `Return from Stripe at ${width}px`);
      await screenshot(page, `stripe-return-confirming-${language}-${width}`);
    } finally {
      await adminDb().doc('config/event').set({ ...originalEvent, historicalDemo: false });
    }
  });

  test('staff read an order whose names were deleted a year after the event', async ({ page }) => {
    const deleted = { ...ORDER, purchaserEmail: '', purchaser: { email: '' }, namesDeletedAt: '2028-03-12T05:00:00.000Z' };
    const orders = [deleted, ...[1, 2, 3].map((n) => ({ ...deleted, id: `${ORDER.orderId}-${n}`, orderId: `${ORDER.orderId}-${n}` }))];
    await mockEndpoint(page, 'getTicketingStatus', async () => ({ provider: 'stripe', webhookSupported: true, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } }));
    await mockEndpoint(page, 'ticketingCommerceAdmin', async (body) => {
      if (body.action === 'catalog') return { provider: 'stripe', mode: 'test', catalog: CATALOG, inventory: { held: 0, sold: 4 } };
      if (body.action === 'orders') return { orders, nextCursor: null };
      if (body.action === 'tickets') return { tickets: [], nextCursor: null };
      return { order: deleted, tickets: [], audit: [], stripeDashboardUrl: 'https://dashboard.stripe.com/acct_synthetic/test/payments/pi_synthetic' };
    });
    await signIn(page, ADMIN_EMAIL);
    const theme = adminDb().doc('config/theme');
    const before = (await theme.get()).data();
    await theme.set({ mode: 'system' }, { merge: true });
    try {
      await page.goto('/admin/ticketing');
      const list = page.getByRole('region', { name: 'Orders', exact: true });
      await expect(list.getByText('Deleted on Mar 12, 2028').first()).toBeVisible();
      const endTour = page.getByRole('button', { name: 'End tour', exact: true });
      if (await endTour.isVisible()) await endTour.click();
      await list.getByRole('button', { name: /for a deleted purchaser$/ }).first().click();
      const text = page.getByText(/deleted the names, answers, and tickets of this order/);
      await expect(text).toBeVisible();
      await expect(page.getByRole('button', { name: 'Resend ticket confirmation' })).toHaveCount(0);
      for (const [width, height] of [[390, 844], [1280, 800], [1920, 1080]]) for (const colorScheme of ['light', 'dark']) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme });
        await expect(page.locator('html')).toHaveAttribute('data-mode', colorScheme);
        await assertPageFits(page, `An order without names at ${width}px`);
        await text.evaluate((node) => node.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: `${EVIDENCE}/order-names-deleted-${width}-${colorScheme}.png` });
      }
    } finally {
      await (before ? theme.set(before) : theme.delete());
    }
  });

  // Refs #1804: a site that sells its own tickets can still change the ones it imported.
  test('staff correct and cancel an imported ticket', async ({ page }) => {
    let imported = { ...TICKET, externalId: 'SHEET-7', id: 'SHEET-7', orderId: 'SHEET-7', imported: true, ticketClass: 'Member', email: 'ida@example.test', firstName: 'Ida', lastName: 'Import', createdAt: '2026-01-01T12:00:00Z' };
    const audit = [];
    const change = (action, reason) => audit.unshift({ id: `audit-${audit.length}`, action: `ticketing.${action}`, at: '2026-01-02T12:00:00Z', actorEmail: 'staff@example.test', reason, ticketIds: ['SHEET-7'] });
    await mockEndpoint(page, 'getTicketingStatus', async () => ({ provider: 'stripe', webhookSupported: true, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } }));
    await mockEndpoint(page, 'ticketingCommerceAdmin', async (body) => {
      if (body.action === 'catalog') return { provider: 'stripe', mode: 'test', catalog: CATALOG, inventory: { held: 0, sold: 1 } };
      if (body.action === 'orders') return { orders: [ORDER], nextCursor: null };
      if (body.action === 'tickets') return { tickets: [imported, TICKET], nextCursor: null };
      if (body.action === 'updateAttendee') { imported = { ...imported, email: body.email }; change('attendee-corrected', body.reason); }
      if (body.action === 'cancelImportedTicket') { imported = { ...imported, status: 'cancelled' }; change('tickets-cancelled', body.reason); }
      return { confirmationVersion: `v${audit.length}`, ticket: imported, audit };
    });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/ticketing');
    const open = page.getByRole('button', { name: 'View imported ticket SHEET-7' });
    await expect(open).toBeVisible();
    const endTour = page.getByRole('button', { name: 'End tour', exact: true });
    if (await endTour.isVisible()) await endTour.click();
    const sizes = [[390, 844], [1440, 900]];
    const shoot = async (name, target) => {
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await assertPageFits(page, `${name} at ${width}px`);
        await target.evaluate((node) => node.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: `${EVIDENCE}/imported-ticket-${name}-${width}.png`, animations: 'disabled' });
      }
    };
    await fs.mkdir(EVIDENCE, { recursive: true });
    await shoot('list', open);
    await open.click();
    await page.getByRole('button', { name: 'Correct attendee' }).click();
    await page.getByLabel('Corrected attendee email').fill('new@example.test');
    await page.getByLabel('Reason for this action').fill('Ticket sold on.');
    await shoot('correct', page.getByRole('dialog'));
    await page.getByRole('button', { name: 'Save attendee correction' }).click();
    await expect(page.getByText('Attendee details corrected.')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel ticket', exact: true }).click();
    await page.getByLabel('Reason for this action').fill('Refunded by the old shop.');
    await shoot('cancel', page.getByRole('dialog'));
    await page.getByRole('button', { name: 'Cancel this ticket' }).click();
    const heading = page.getByRole('heading', { name: 'SHEET-7' });
    await expect(page.getByText('Ticket cancelled. Check-in now refuses it.')).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(page.getByRole('button', { name: 'Cancel ticket', exact: true })).toHaveCount(0);
    await shoot('cancelled', heading);
  });
});
