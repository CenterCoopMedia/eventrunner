// A button pressed in a tab that shows an older state (#2265), against the
// real functions and Firestore: nothing changes, and the screen says what is
// stored now. Also takes the review pictures at desktop and phone width.
// Ticket sales need a Stripe deploy: stripe-ticketing-ui.spec.js has their
// screen, and tests/old-tab-saves.rules.test.js runs their server.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, adminIdToken, callFunction, signIn } from './helpers.mjs';

const EVIDENCE = 'test-results/admin-visual-evidence';
const DESK = 'old-tab-desk@example.test';
const STALE = 'Someone changed this since you opened it, so nothing was changed.';

async function endTour(page) {
  const button = page.getByRole('button', { name: 'End tour', exact: true });
  if (await button.isVisible().catch(() => false)) await button.click();
}

async function pictures(page, name, target) {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await target.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${EVIDENCE}/old-tab-${name}-${width}.png`, animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1280, height: 844 });
}

test.describe.serial('a button pressed in an old tab', () => {
  let bootstrap;
  let launch;

  test.beforeAll(async () => {
    bootstrap = (await adminDb().doc('config/bootstrap').get()).data();
    launch = await adminDb().doc('config/launch').get();
  });

  test.afterAll(async () => {
    await adminDb().doc('config/bootstrap').set(bootstrap);
    if (launch.exists) await launch.ref.set(launch.data());
    else await launch.ref.delete();
  });

  test('does not give back access that someone removed', async ({ page }) => {
    const token = await adminIdToken();
    const granted = await callFunction('setAdminAccess', { email: DESK, tier: 'staff', expected: { tier: null, expiresAt: null } }, token);
    expect(granted.status).toBe(200);
    await page.setViewportSize({ width: 1280, height: 844 });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/access');
    await endTour(page);
    const row = page.getByRole('row').filter({ hasText: DESK });
    await row.getByRole('button', { name: /Change to operator/ }).click();
    const question = page.getByRole('region', { name: `Change ${DESK} to operator` });
    await expect(question).toBeVisible();

    const removed = await callFunction('setAdminAccess', { email: DESK, tier: 'none', expected: { tier: 'staff', expiresAt: null } }, token);
    expect(removed.status).toBe(200);

    await question.getByRole('button', { name: 'Change to operator' }).click();
    await expect(question.getByText(`${STALE} ${DESK} has no access now.`)).toBeVisible();
    await expect(row).toHaveCount(0);
    expect((await adminDb().doc('config/bootstrap').get()).data().adminEmails).not.toContain(DESK);
    await pictures(page, 'access', question);
  });

  test('does not open a site that someone opened and closed again', async ({ page }) => {
    await launch.ref.set({ comingSoon: true, updatedAt: new Date(Date.now() - 60_000) });
    await page.setViewportSize({ width: 1280, height: 844 });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/unpublished');
    await endTour(page);
    await page.getByRole('button', { name: 'Open the site', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Open the site to visitors?' });
    await launch.ref.set({ comingSoon: true, updatedAt: new Date() });
    await dialog.getByRole('button', { name: 'Open the site', exact: true }).click();
    await expect(dialog.getByText(`${STALE} Visitors see the coming-soon page now. Go back, then try again.`)).toBeVisible();
    expect((await launch.ref.get()).data().comingSoon).toBe(true);
    await pictures(page, 'site', dialog);

    // Asked again, the question is about the state as it is now.
    await dialog.getByRole('button', { name: 'Go back' }).click();
    await page.getByRole('button', { name: 'Open the site', exact: true }).click();
    await dialog.getByRole('button', { name: 'Open the site', exact: true }).click();
    await expect(page.getByText('The site is open. Visitors now see the full site.').first()).toBeVisible();
    expect((await launch.ref.get()).data().comingSoon).toBe(false);
  });
});
