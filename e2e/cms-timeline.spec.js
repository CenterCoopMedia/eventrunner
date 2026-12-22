// The timeline editor and the home page's History section (issue #194), on
// the real surface.
//
// "an entry published from the admin appears on the page without a
// rebuild": the seeded operator signs in through the sign-in page, adds an
// entry in the timeline editor, saves a draft, then publishes it from the
// editor. A signed-out browser that already has the home page open sees
// nothing while the entry is a draft, and then sees it as the first History
// entry with no reload: the runtime cmsTimeline listener delivers it.
//
// "the snapshot still renders on first paint": with every Firestore listen
// channel held open and unanswered, the first DOM commit shows the historical
// demo snapshot with no invented prior editions, on the build-time snapshot
// (`data-content-source="snapshot"`). A mutation observer installed before
// the page loads records that commit, so nothing that arrives later, a
// listener result or a chunk, can satisfy the check.
import { test, expect } from './fixtures.mjs';
import seed from '../scripts/lib/seed.cjs';
import { ADMIN_EMAIL, adminDb, adminIdToken, callFunction, signIn, shownRecord } from './helpers.mjs';

const { defaultPages } = seed;

/**
 * Runs in the page before its scripts. Records the History titles and the
 * content source at the first DOM commit that holds the home page's article,
 * then stops watching. Self-contained: Playwright serializes it.
 */
function recordFirstHomeCommit() {
  const observer = new globalThis.MutationObserver(() => {
    const article = globalThis.document.querySelector('article[data-content-source]');
    if (!article) return;
    observer.disconnect();
    const heading = globalThis.document.getElementById('section-history');
    const section = heading ? heading.closest('section') : null;
    globalThis.__firstHomeCommit = {
      source: article.getAttribute('data-content-source'),
      titles: section ? [...section.querySelectorAll('ol > li h3')].map((h) => h.textContent.trim()) : [],
    };
  });
  observer.observe(globalThis.document, { childList: true, subtree: true });
}

/** The History section's entry titles, in the order the page draws them. */
function historyTitles(page) {
  return page.getByRole('region', { name: 'History', exact: true }).locator('ol > li h3');
}

test.describe.serial('timeline: admin editor -> publish -> the home page History section', () => {
  const title = `E2E edition ${Date.now()}`;
  let entryId = null;
  let originalHome;

  test.beforeAll(async () => {
    // Enable the normal client History section only in this emulator test.
    // The historical demo deliberately has no invented edition timeline.
    const home = adminDb().doc('cmsPages/home');
    originalHome = (await home.get()).data();
    const history = defaultPages().find((page) => page.id === 'home').sections.find((section) => section.id === 'history');
    await home.set({ ...originalHome, sections: [...originalHome.sections, history] });
  });

  test.afterAll(async () => {
    if (entryId) {
      const idToken = await adminIdToken();
      await callFunction('cmsDeleteContent', { collection: 'cmsTimeline', docId: entryId, expected: await shownRecord('cmsTimeline', entryId) }, idToken);
    }
    if (originalHome) await adminDb().doc('cmsPages/home').set(originalHome);
  });

  test('the first render holds the historical snapshot without invented editions while listeners are held (issue 194)', async ({ page }) => {
    // Hold every Firestore listen channel: no request is answered, so no
    // runtime result can arrive and the page can only be drawing the
    // committed snapshot.
    let held = 0;
    await page.route('**/google.firestore.v1.Firestore/Listen/**', () => {
      held += 1;
    });
    await page.addInitScript(recordFirstHomeCommit);
    try {
      await page.goto('/');
      // The first commit of the home page already lists the snapshot.
      await expect.poll(() => page.evaluate(() => globalThis.__firstHomeCommit ?? null)).not.toBeNull();
      expect(await page.evaluate(() => globalThis.__firstHomeCommit)).toEqual({
        source: 'snapshot',
        titles: [],
      });
      await expect(page.locator('article[data-content-source="snapshot"]')).toBeVisible();
      await expect(page.getByRole('region', { name: 'History', exact: true })).toHaveCount(0);
      // The listeners did ask, and nothing answered: the page is still on the
      // snapshot after the listen channel opened.
      await expect.poll(() => held).toBeGreaterThan(0);
      await expect(page.locator('article[data-content-source="snapshot"]')).toBeVisible();
      await expect(page.getByRole('region', { name: 'History', exact: true })).toHaveCount(0);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  test('an entry published from the editor appears on the open home page without a reload (issue 194)', async ({ page, browser }) => {
    const visitor = await browser.newContext();
    try {
      const home = await visitor.newPage();
      await home.goto('/');
      await expect(home.locator('article[data-content-source="live"]')).toBeVisible();
      await expect(home.getByRole('region', { name: 'History', exact: true })).toHaveCount(0);

      // The operator adds the entry and saves a draft.
      await signIn(page, ADMIN_EMAIL);
      await page.goto('/admin/timeline/new/entry');
      await expect(page.getByRole('dialog', { name: 'New entry' })).toBeVisible();
      await page.getByLabel('Year', { exact: true }).fill('2023');
      await page.getByLabel('Title', { exact: true }).fill(title);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForURL((url) => /^\/admin\/timeline\/[0-9a-f-]{36}$/.test(url.pathname));
      entryId = new URL(page.url()).pathname.split('/').at(-1);
      await expect(page.locator('.admin-side-panel__head [data-record-state]')).toHaveText('Draft');

      // A draft is not on the site: a fresh load still has no editions.
      await home.reload();
      await expect(home.locator('article[data-content-source="live"]')).toBeVisible();
      await expect(home.getByRole('region', { name: 'History', exact: true })).toHaveCount(0);

      // Published from the editor.
      await page.getByRole('button', { name: 'Publish', exact: true }).click();
      await expect(page.getByText('Published.', { exact: true }).first()).toBeVisible();
      await expect(page.locator('.admin-side-panel__head [data-record-state]')).toHaveText('Live');

      // The open page picks it up with no reload: 2023 is the oldest, so it
      // leads the list. The list draws no counter.
      await expect(historyTitles(home)).toHaveText([title]);
      const list = home.getByRole('region', { name: 'History', exact: true }).locator('ol');
      await expect(list).toHaveCSS('list-style-type', 'none');
      await expect(list.locator('li').first().locator('time')).toHaveAttribute('datetime', '2023');
    } finally {
      await visitor.close();
    }
  });
});
