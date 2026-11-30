// Read-only evidence for a section's block list in the page editor (issue
// #1153) against the seeded emulator. The page editor owns a page's blocks;
// the old Content page and section indexes are gone. No page, section,
// block, or publication state is changed.
import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { ADMIN_EMAIL, adminDb, signIn } from './helpers.mjs';
import { expectPageFits, setReflowProfile } from './reflow.mjs';

test('a section link opens its blocks in the page editor, and they fit at desktop and narrow widths', async ({ page }) => {
  test.setTimeout(120_000);
  const [live, draft] = await Promise.all([
    adminDb().doc('cmsPages/home').get(),
    adminDb().doc('cmsPages_drafts/home').get(),
  ]);
  const home = draft.exists ? draft.data() : live.data();
  expect(home?.sections?.length, 'the synthetic home page has authored sections').toBeGreaterThan(0);
  const section = home.sections[0];
  const sectionRoute = `/admin/pages/home?section=${encodeURIComponent(section.id)}`;
  const evidenceDir = path.resolve('test-results/admin-visual-evidence');
  await fs.mkdir(evidenceDir, { recursive: true });
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/pages');
  await expect(page.getByRole('heading', { level: 1, name: 'Pages', exact: true })).toBeVisible();
  const endTour = page.getByRole('button', { name: 'End tour', exact: true });
  if (await endTour.isVisible()) await endTour.click();

  const sectionItem = page.locator(`li[data-section-id=${JSON.stringify(section.id)}]`);
  const blocks = sectionItem.getByRole('region', { name: 'Blocks', exact: true });
  for (const viewport of [
    { width: 1440, height: 1080 },
    { width: 390, height: 844 },
    { width: 320, height: 740 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(sectionRoute);
    await expect(page.getByRole('heading', { level: 1, name: home.label || 'Page', exact: true })).toBeVisible();
    // The named section opens by itself, with its blocks listed.
    await expect(sectionItem.locator('.admin-editor-disclosure__toggle').first()).toHaveAttribute('aria-expanded', 'true');
    await expect(blocks).toBeVisible();
    await expect(sectionItem.getByText('Counting blocks…', { exact: true })).toHaveCount(0);
    await expectPageFits(page);
    await page.screenshot({
      path: path.join(evidenceDir, `cms-section-blocks-${viewport.width}.png`),
      fullPage: true,
      animations: 'disabled',
    });
  }

  await setReflowProfile(page, { width: 320, rootSize: 32 });
  const moveDown = blocks.getByRole('button', { name: /^Move .+ down$/ }).first();
  await expect(moveDown).toBeEnabled();
  const blockRow = moveDown.locator('xpath=ancestor::li[1]');
  const reorderButtons = blockRow.getByRole('button', { name: /^(Drag|Move) / });
  await expect(reorderButtons).toHaveCount(3);
  const outOfBounds = await reorderButtons.evaluateAll((buttons) => buttons.flatMap((button) => {
    const row = button.closest('li').getBoundingClientRect();
    const target = button.getBoundingClientRect();
    return target.left < row.left - 1 || target.right > row.right + 1
      || target.width < 44 || target.height < 44 ? [button.getAttribute('aria-label')] : [];
  }));
  expect(outOfBounds, 'all three block reorder buttons fit inside the row at 200% text').toEqual([]);
  await expectPageFits(page);
  await blockRow.screenshot({ path: path.join(evidenceDir, 'cms-content-block-320-enlarged.png'), animations: 'disabled' });
  await moveDown.click();
  await expect(page.getByText(/moved to position 2 of/)).toBeAttached();
  await blocks.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText(/moved to position 2 of/)).toHaveCount(0);
});
