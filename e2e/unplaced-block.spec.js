// A block on no page (#2060): the setup step's link opens its row on the
// Pages list, and Delete asks first. The server refuses the delete when the
// block's section came back to a page before the press reached it.
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, signIn } from './helpers.mjs';

const SECTION = 'e2e_removed';
const BLOCK = `cmsContent/${SECTION}__note`;
const PAGE_DRAFT = 'cmsPages_drafts/e2e-unplaced';

test('the setup list leads to an unplaced block, and only an unplaced block is deleted there', async ({ page }) => {
  test.setTimeout(120_000);
  const db = adminDb();
  await db.doc(BLOCK).set({
    section: SECTION, field: 'note', blockType: 'text', value: '[Replace] The unplaced note', order: 1,
    visible: true, seeded: true, revision: 1, updatedAt: new Date(),
  });
  try {
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/setup/text');
    const end = page.getByRole('button', { name: 'End tour', exact: true });
    await page.getByText(/^Show the \d+ blocks?$/).waitFor();
    if (await end.isVisible()) await end.click();
    await page.getByText(/^Show the \d+ blocks?$/).click();
    const listed = page.getByRole('list', { name: 'Blocks with placeholder text' }).getByRole('listitem').filter({ hasText: 'The unplaced note' });
    await expect(listed).toContainText('Not on any page');
    await listed.getByRole('link').click();

    const row = page.getByRole('region', { name: 'Not on any page' }).getByRole('listitem').filter({ hasText: 'The unplaced note' });
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport();
    await expect(row.getByRole('combobox', { name: 'Destination section' })).toBeVisible();

    // The section comes back while the delete is on its way.
    await page.route('**/cmsDeleteContent', async (route) => {
      await db.doc(PAGE_DRAFT).set({ title: 'E2E unplaced', path: '/e2e-unplaced', visible: false, status: 'clean', sections: [{ id: SECTION, label: 'Back' }] });
      await route.continue();
    }, { times: 1 });
    await row.getByRole('button', { name: 'Delete this block…' }).click();
    await expect(row.getByText(/Visitors see no change, because it is on no page\./)).toBeVisible();
    const refused = page.waitForResponse((response) => response.url().endsWith('/cmsDeleteContent') && response.request().method() === 'POST');
    await row.getByRole('button', { name: 'Delete this block', exact: true }).click();
    expect((await refused).status()).toBe(409);
    expect((await db.doc(BLOCK).get()).exists).toBe(true);
    // The block has a place again, so it left the list.
    await expect(row).toHaveCount(0);

    await db.doc(PAGE_DRAFT).delete();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Delete this block…' }).click();
    await row.getByRole('button', { name: 'Delete this block', exact: true }).dblclick();
    await expect(page.getByText('Deleted “[Replace] The unplaced note”.')).toBeVisible();
    await expect(row).toHaveCount(0);
    expect((await db.doc(BLOCK).get()).exists).toBe(false);
  } finally {
    await Promise.all([db.doc(BLOCK).delete(), db.doc(PAGE_DRAFT).delete()]);
  }
});
