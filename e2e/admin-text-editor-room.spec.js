// The formatted text editor loads after the form that shows it (#2318). Its
// frame, with the stored text, holds the same room until then, so nothing under
// it moves. The test holds the editor's file back and compares the two. The
// features are put back and the records deleted at the end.
import { editAsAgent, test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, signIn } from './helpers.mjs';

// The built bundle, as staff get it.
test.use({ bundled: true });

const doc = (path) => adminDb().doc(path);
const TEXT = '<p>Bring a request that got stuck. We read it together and find the part of the law that fits, then write the next letter.</p>'
  + '<h2>Before you come</h2><ul><li>A copy of your request</li><li>Every answer from the agency, with its date</li></ul>'
  + '<p>In the room we do three things.</p><ol><li>Read</li><li>Sort</li><li>Write</li></ol><blockquote>Ask early.</blockquote><p>See <a href="/faq">the questions</a> first.</p>';
const CODE = '<p>Send this:</p><pre>\nline 1\nline 2\nline 3\n4. Name the record, its date and the office that keeps it, then ask for the format that you need.\nline 5\nline 6\nline 7\n8. Name the record, its date and the office that keeps it, then ask for the format that you need.\nline 9\nline 10\nline 11\n12. Name the record, its date and the office that keeps it, then ask for the format that you need.\n</pre><p>Then wait.</p>';
const EVENT = {
  title: 'Room check', subtitle: null, image: null, alt: null, startsAt: '2030-01-17T19:00:00.000Z', endsAt: '2030-01-17T20:30:00.000Z',
  timezone: 'America/New_York', format: 'online', venueName: null, venueAddress: null, eventType: 'Workshop', people: [],
  cancelled: false, linkUrl: null, flagship: false, color: null, visible: true,
};
const FORMS = [
  { name: 'an event with no description', path: '/admin/events/e2e-room-empty', field: 'Description' },
  { name: 'an event with a description', path: '/admin/events/e2e-room-text', field: 'Description' },
  { name: 'an event with a code block', path: '/admin/events/e2e-room-code', field: 'Description' },
  { name: 'a question of a page', path: '/admin/content/e2e-room/questions/first', field: 'Answer' },
];
let savedFeatures;

test.beforeAll(async () => {
  savedFeatures = (await doc('config/features').get()).data();
  await doc('config/features').set({ events: true }, { merge: true });
  await doc('cmsEvents/e2e-room-empty').set({ ...EVENT, description: null });
  await doc('cmsEvents/e2e-room-text').set({ ...EVENT, description: TEXT });
  await doc('cmsEvents/e2e-room-code').set({ ...EVENT, description: CODE });
  await doc('cmsPages/e2e-room').set({ path: '/e2e-room', label: 'Room check', title: 'Room check', visible: true, sections: [{ id: 'questions', label: 'Questions' }] });
  await doc('cmsContent/e2e-room__first').set({ section: 'questions', field: 'first', blockType: 'faq_item', order: 0, visible: true, question: 'What do I bring?', answer: TEXT });
});

test.afterAll(async () => {
  await (savedFeatures ? doc('config/features').set(savedFeatures) : doc('config/features').delete());
  for (const path of ['cmsEvents/e2e-room-empty', 'cmsEvents/e2e-room-text', 'cmsEvents/e2e-room-code', 'cmsPages/e2e-room', 'cmsContent/e2e-room__first']) await doc(path).delete();
});

/** The whole field: its label, frame and the lines under it. */
const height = (locator) => locator.evaluate((element) => element.closest('.flex-col').getBoundingClientRect().height);

for (const [width, viewportHeight] of [[390, 844], [1440, 900]]) {
  for (const { name, path, field } of FORMS) {
    test(`${name} does not move when its text editor loads at ${width} pixels`, async ({ page, context }) => {
      await editAsAgent(context);
      await page.setViewportSize({ width, height: viewportHeight });
      let load;
      const held = new Promise((resolve) => { load = resolve; });
      await page.route(/\/RichTextEditor[^/]*\.js/, async (route) => { await held; await route.continue(); });
      await signIn(page, ADMIN_EMAIL);
      await page.goto(path);
      const loading = page.getByText('Loading formatted text editor…').first();
      await loading.scrollIntoViewIfNeeded();
      // The form's own entrance and late rows are not the subject here.
      await page.waitForTimeout(1500);
      const before = await height(loading);
      await page.screenshot({ path: `test-results/admin-visual-evidence/text-editor-room-${path.split('/').pop()}-${width}.png` });
      await page.evaluate(() => {
        globalThis.__shift = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
        }).observe({ type: 'layout-shift' });
      });
      load();
      const editor = page.getByRole('textbox', { name: field, exact: true });
      await expect(editor).toBeVisible();
      await page.waitForTimeout(1000);
      const shift = await page.evaluate(() => globalThis.__shift);
      const after = await height(editor);
      await page.screenshot({ path: `test-results/admin-visual-evidence/text-editor-loaded-${path.split('/').pop()}-${width}.png` });
      console.log(`${name} at ${width}: ${before} to ${after} px, layout shift ${shift.toFixed(4)}`);
      expect(Math.abs(after - before)).toBeLessThan(1);
      expect(shift).toBeLessThan(0.005);
    });
  }
}
