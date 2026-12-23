// An email about a ticket order that the mail provider refuses (#2446), end
// to end: the order page says so, and staff send the email again. The suite's
// functions run the manual ticketing provider, so the order endpoint runs here
// in the test process, as itself: its own handler, the emulator's database and
// sign-in, and the console mail provider, which refuses refused.example.test
// and writes other mail to a file. No Stripe account and no real email.
import { createRequire } from 'node:module';
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, APP_BASE_URL, adminAuth, adminDb, endTourAt, mailFileSize, signIn, taggedMailSince, waitForTaggedMail } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { createTicketingCommerceAdminHandler } = require('../functions/src/ticketing/commerceAdmin.cjs');
const { sendCancellationNotice, sendPaymentNotice } = require('../functions/src/ticketing/commerceEmail.cjs');

const SCOPE = { eventId: 'e2e-notice-event', stripeAccountId: 'acct_synthetic', livemode: false };
const env = { ...process.env, EVENT_TICKETING_PROVIDER: 'stripe', EVENT_TICKETING_EVENT_ID: SCOPE.eventId, EVENT_STRIPE_ACCOUNT_ID: SCOPE.stripeAccountId, EVENT_STRIPE_MODE: 'test' };
const provider = {
  name: 'stripe', externalEventId: SCOPE.eventId, stripeAccountId: SCOPE.stripeAccountId, livemode: false,
  reconcileOrder: async () => ({ complete: true }),
};
const HEADERS = { 'access-control-allow-origin': APP_BASE_URL, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck, idempotency-key' };
const [CANCELLED, UNPAID] = ['e2e-notice-cancelled', 'e2e-notice-unpaid'];
const TICKET = `${CANCELLED}-1`;
const doc = (path) => adminDb().doc(path);

async function getConfig() {
  const [event, bootstrap] = await adminDb().getAll(doc('config/event'), doc('config/bootstrap'));
  return { event: event.data(), bootstrap: bootstrap.data(), features: {}, tierA: { publicUrl: env.EVENT_PUBLIC_URL } };
}

async function useOrderEndpoint(page) {
  const handler = createTicketingCommerceAdminHandler({ db: adminDb(), auth: adminAuth(), provider, getConfig, env });
  // The page asks the server which provider sells the tickets. That is a
  // setting of the running functions, which no stored document can change.
  await page.route('**/getTicketingStatus**', (route) => route.fulfill(route.request().method() === 'OPTIONS'
    ? { status: 204, headers: HEADERS }
    : { status: 200, headers: HEADERS, json: { provider: 'stripe', webhookSupported: true, webhookRegisteredAt: null, lastDeliveryAt: null, queue: { pending: 0, exhausted: 0 } } }));
  await page.route('**/ticketingCommerceAdmin**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: HEADERS });
    const answer = { status: 200, json: null };
    const res = { set() { return res; }, status(code) { answer.status = code; return res; }, json(value) { answer.json = value; return res; } };
    await handler({ method: 'POST', headers: await request.allHeaders(), body: request.postDataJSON() }, res);
    return route.fulfill({ ...answer, headers: HEADERS });
  });
}

const openOrder = (page, id) => page.getByRole('button', { name: new RegExp(`^View order ${id} `) }).first().click();

test.describe.serial('an email about a ticket order that fails', () => {
  test.beforeEach(async ({ page }) => {
    const order = { ...SCOPE, provider: 'stripe', currency: 'usd', subtotalAmount: 2500, totalAmount: 2500, createdAt: new Date(), refundStatus: 'none', refundedAmount: 0, lines: [] };
    await doc(`ticket_orders/${CANCELLED}`).set({ ...order, id: CANCELLED, status: 'paid', paymentStatus: 'succeeded', inventoryState: 'sold', purchaserEmail: 'buyer-notice@example.test', ticketIds: [TICKET] });
    await doc(`tickets/${TICKET}`).set({ provider: 'stripe', externalId: TICKET, orderId: CANCELLED, status: 'cancelled', ticketTypeId: 'general', ticketClass: 'General admission', firstName: 'Ada', lastName: 'Lin', email: 'ada@refused.example.test', createdAt: new Date() });
    await doc(`ticket_orders/${UNPAID}`).set({ ...order, id: UNPAID, status: 'failed', paymentStatus: 'failed', inventoryState: 'released', stripeSessionId: 'cs_test_e2e_notice', purchaserEmail: 'bo@refused.example.test', ticketIds: [] });
    await useOrderEndpoint(page);
  });

  test.afterEach(async () => {
    for (const orderId of [CANCELLED, UNPAID]) {
      for (const row of (await adminDb().collection('admin_logs').where('orderId', '==', orderId).get()).docs) await row.ref.delete();
      await doc(`ticket_orders/${orderId}`).delete();
    }
    await doc(`tickets/${TICKET}`).delete();
    // A retry of the test sends the same emails, so their send-once claims go too.
    for (const key of [`ticket-cancelled:${TICKET}`, `ticket-payment:${UNPAID}:`]) {
      const claims = await adminDb().collection('email_claims').where('onceKey', '>=', key).where('onceKey', '<=', `${key}\uf8ff`).get();
      for (const claim of claims.docs) await claim.ref.delete();
    }
  });

  test('staff see that the cancellation email failed, and send it again', async ({ page }) => {
    test.setTimeout(180_000);
    const failed = await sendCancellationNotice({ db: adminDb(), getConfig, ticketId: TICKET, before: { status: 'valid' }, env });
    expect(failed).toEqual({ sent: false, failed: true, unknown: false });

    await signIn(page, ADMIN_EMAIL);
    await endTourAt(page, '/admin/ticketing');
    await openOrder(page, CANCELLED);
    const mark = page.getByText(/^An email about this order may not have arrived\./);
    const again = page.getByRole('button', { name: /^Send again to / });
    for (const [width, height] of [[390, 844], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await expect(mark).toBeVisible();
      await expect(page.getByText('Cancellation email needs attention')).toBeVisible();
      await expect(again).toHaveAccessibleName('Send again to ada@refused.example.test');
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: `test-results/admin-visual-evidence/ticket-notice-failed-${width}-${colorScheme}.png`, fullPage: true });
      }
      expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
    }

    await again.press('Enter');
    await expect(page.getByText(/^The email to ada@refused\.example\.test was refused again\./)).toBeVisible({ timeout: 30_000 });
    await expect(mark).toBeVisible();

    await doc(`tickets/${TICKET}`).update({ email: 'ada-ticket@example.test' });
    await page.getByRole('button', { name: 'Refresh order' }).click();
    await expect(again).toHaveAccessibleName('Send again to ada-ticket@example.test');
    const before = mailFileSize();
    await again.press('Enter');
    await expect(page.getByText('The email to ada-ticket@example.test was sent.')).toBeVisible({ timeout: 30_000 });
    await waitForTaggedMail(before, 'ada-ticket@example.test', 'ticket.cancelled');
    expect(taggedMailSince(before, 'ada-ticket@example.test', 'ticket.cancelled')).toHaveLength(1);
    await expect(mark).toHaveCount(0);
    await expect(again).toHaveCount(0);
    await expect(page.getByText('Cancellation email sent')).toBeVisible();
  });

  test('staff see that the email about a refused bank payment failed, and send it again', async ({ page }) => {
    test.setTimeout(120_000);
    const failed = await sendPaymentNotice({ db: adminDb(), getConfig, orderId: UNPAID, env });
    expect(failed).toEqual({ notice: 'failed', sent: false, failed: true, unknown: false });

    await signIn(page, ADMIN_EMAIL);
    await endTourAt(page, '/admin/ticketing');
    await openOrder(page, UNPAID);
    await expect(page.getByText('Bank payment email needs attention')).toBeVisible();
    await doc(`ticket_orders/${UNPAID}`).update({ purchaserEmail: 'bo-ticket@example.test' });
    await page.getByRole('button', { name: 'Refresh order' }).click();
    const again = page.getByRole('button', { name: 'Send again to bo-ticket@example.test' });
    const before = mailFileSize();
    await again.press('Enter');
    await expect(page.getByText('The email to bo-ticket@example.test was sent.')).toBeVisible({ timeout: 30_000 });
    await waitForTaggedMail(before, 'bo-ticket@example.test', 'ticket.payment_failed');
    await expect(again).toHaveCount(0);
  });
});
