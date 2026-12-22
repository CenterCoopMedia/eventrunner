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

  test('does not delete a page that someone edited, and offers the newer version', async ({ page }) => {
    const id = 'old-tab-page';
    const live = adminDb().doc(`cmsPages/${id}`);
    const draft = adminDb().doc(`cmsPages_drafts/${id}`);
    const stored = { id, label: 'Scholarships', path: id, visible: true, systemPage: false, order: 900, sections: [] };
    try {
      await live.set({ ...stored, revision: 1, publishedAt: new Date() });
      await draft.set({ ...stored, status: 'clean', basedOnRevision: 1, draftRevision: 'opened', updatedAt: new Date(), updatedBy: ADMIN_EMAIL });
      await page.setViewportSize({ width: 1280, height: 844 });
      await signIn(page, ADMIN_EMAIL);
      await page.goto(`/admin/pages/${id}`);
      await endTour(page);
      await page.getByRole('button', { name: 'Delete this page' }).click();
      const question = page.getByRole('region', { name: 'Delete Scholarships' });
      await expect(question).toBeVisible();
      await draft.update({ label: 'Travel grants', status: 'dirty', draftRevision: 'newer', updatedAt: new Date(), updatedBy: 'second@example.test' });

      await question.getByRole('button', { name: 'Delete this page' }).click();
      const refusal = page.getByText(`${STALE} “Scholarships” is published now and has changes that are not published yet, last saved by second@example.test. Check it, then try again.`);
      await expect(refusal).toBeVisible();
      expect((await live.get()).exists).toBe(true);
      await pictures(page, 'page', refusal);

      await page.getByRole('button', { name: 'Load newer version' }).click();
      await expect(page.getByLabel('Navigation label', { exact: true })).toHaveValue('Travel grants');
      await page.getByRole('region', { name: 'Delete Travel grants' }).getByRole('button', { name: 'Delete this page' }).click();
      await expect.poll(async () => (await live.get()).exists).toBe(false);
    } finally {
      await live.delete();
      await draft.delete();
    }
  });

  test('does not delete a session that someone edited before the question opened', async ({ page }) => {
    const live = adminDb().doc('cmsSchedule/old-tab-session');
    const draft = adminDb().doc('cmsSchedule_drafts/old-tab-session');
    const { days } = (await adminDb().doc('config/event').get()).data();
    const stored = { title: 'Records clinic', type: 'panel', dayId: days[0].id, startTime: '10:00', endTime: '10:45', speakerIds: [], visible: true, order: 900 };
    try {
      await live.set({ ...stored, revision: 1, publishedAt: new Date() });
      await draft.set({ ...stored, status: 'clean', basedOnRevision: 1, updatedAt: new Date(), updatedBy: ADMIN_EMAIL });
      await page.setViewportSize({ width: 1280, height: 844 });
      await signIn(page, ADMIN_EMAIL);
      await page.goto('/admin/sessions/old-tab-session');
      await endTour(page);
      const title = page.getByLabel('Public title', { exact: true });
      await expect(title).toHaveValue('Records clinic');

      // The panel hears about the other person's edit and still shows the
      // title it opened with, so a delete is about that older version.
      await draft.update({ title: 'Open records clinic', status: 'dirty', updatedAt: new Date(), updatedBy: 'second@example.test' });
      await expect(page.getByRole('dialog', { name: 'Records clinic' }).getByText('Live with unpublished changes', { exact: true })).toBeVisible();
      await expect(title).toHaveValue('Records clinic');
      await page.getByRole('button', { name: 'Delete this session' }).click();
      const question = page.getByRole('region', { name: /^Delete .*clinic/ });
      await question.getByRole('button', { name: 'Delete this session' }).click();
      await expect(page.getByText(`${STALE} “Records clinic” is published now and has changes that are not published yet, last saved by second@example.test. Check it, then try again.`)).toBeVisible();
      expect((await live.get()).exists).toBe(true);

      // The refusal said what is stored now, so the next press is about that.
      await question.getByRole('button', { name: 'Delete this session' }).click();
      await expect.poll(async () => (await live.get()).exists).toBe(false);
    } finally {
      await live.delete();
      await draft.delete();
    }
  });

  test('deletes an update that this person has just saved and published', async ({ page }) => {
    const live = adminDb().doc('cmsUpdates/old-tab-update');
    const draft = adminDb().doc('cmsUpdates_drafts/old-tab-update');
    const stored = { title: 'Parking', body: 'Use lot 4.', category: 'Travel', visible: true, publishAt: new Date(Date.now() - 86_400_000) };
    try {
      await live.set({ ...stored, revision: 1, publishedAt: new Date() });
      await draft.set({ ...stored, status: 'clean', basedOnRevision: 1, updatedAt: new Date(), updatedBy: ADMIN_EMAIL });
      await page.setViewportSize({ width: 1280, height: 844 });
      await signIn(page, ADMIN_EMAIL);
      await page.goto('/admin/updates/old-tab-update');
      await endTour(page);
      await page.getByLabel('Title', { exact: true }).fill('Parking and transit');
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await expect.poll(async () => (await live.get()).data()?.revision).toBe(2);
      await expect(page.getByText('Published.', { exact: true }).first()).toBeVisible();
      await page.getByRole('button', { name: 'Delete this update' }).click();
      await page.getByRole('region', { name: /^Delete/ }).getByRole('button', { name: 'Delete this update' }).click();
      await expect.poll(async () => (await live.get()).exists).toBe(false);
    } finally {
      await live.delete();
      await draft.delete();
    }
  });

  test('does not delete a speaker who was published while the question was open', async ({ page }) => {
    const speaker = adminDb().doc('speakers/old-tab-speaker');
    try {
      await speaker.set({
        firstName: 'Rae', lastName: 'Example', slug: 'old-tab-speaker', status: 'draft', uid: null, updatedAt: new Date(), updatedBy: ADMIN_EMAIL,
      });
      await page.setViewportSize({ width: 1280, height: 844 });
      await signIn(page, ADMIN_EMAIL);
      await page.goto('/admin/speakers/old-tab-speaker');
      await endTour(page);
      await page.getByRole('button', { name: 'Delete this speaker' }).click();
      const question = page.getByRole('region', { name: /^Delete/ });
      await speaker.update({ status: 'approved', updatedAt: new Date(), updatedBy: 'second@example.test' });
      await question.getByRole('button', { name: 'Delete this speaker' }).click();
      const refusal = page.getByText(`${STALE} Rae Example is published now, last saved by second@example.test. Check the record, then try again.`);
      await expect(refusal).toBeVisible();
      expect((await speaker.get()).exists).toBe(true);
      await pictures(page, 'speaker', refusal);

      // The person has read what is stored now, so the next press is about that.
      await question.getByRole('button', { name: 'Delete this speaker' }).click();
      await expect.poll(async () => (await speaker.get()).exists).toBe(false);
    } finally {
      await speaker.delete();
    }
  });
});
