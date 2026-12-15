// The page contents list keeps the address in step with the section a reader
// chose (issue #2017), so copy, reload and Back return to that section, and
// a keyboard or pointer activation leaves focus on the section heading.
import { expect, test } from '@playwright/test';
import { adminDb } from './helpers.mjs';

const route = '/section-index-test';
const sections = [
  { id: 'arrival', label: 'Arrival' },
  { id: 'rooms', label: 'Rooms' },
  { id: 'reception', label: 'Reception' },
];
let fixtureRefs = [];

test.beforeAll(async () => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
    throw new Error('The section index fixture requires the loopback Firestore emulator.');
  }
  const db = adminDb();
  const batch = db.batch();
  const create = (collection, id, data) => {
    const ref = db.collection(collection).doc(id);
    fixtureRefs.push(ref);
    batch.set(ref, { visible: true, ...data });
  };
  create('cmsPages', 'section-index-test', {
    path: route, label: 'Section index test', title: 'Visitor guide',
    sections: sections.map(({ id, label }) => ({ id, label })),
  });
  // Enough copy per section that each one starts below the fold.
  const paragraph = '<p>Plan ahead for this part of the visit.</p>'.repeat(40);
  sections.forEach(({ id }, order) => create('cmsContent', `section-index__${id}`, {
    section: id, field: 'body', blockType: 'richtext', order, value: paragraph,
  }));
  // One question makes this a page of questions, which gets the keyword filter.
  create('cmsContent', 'section-index__reception-faq', {
    section: 'reception', field: 'faq', blockType: 'faq_item', order: 9,
    question: 'Is the reception ticketed?', answer: '<p>Every badge admits one.</p>',
  });
  await batch.commit();
});

test.afterAll(async () => {
  const batch = adminDb().batch();
  for (const ref of fixtureRefs) batch.delete(ref);
  await batch.commit();
});

const contents = (page) => page.getByRole('navigation', { name: 'Sections on this page' });
const heading = (page, label) => page.getByRole('heading', { name: label, exact: true });

/** Wait until the heading sits at its scroll-margin offset below the top. */
async function expectScrolledTo(page, label) {
  await expect.poll(async () => Math.abs(await heading(page, label).evaluate(
    (el) => el.getBoundingClientRect().top
      - parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).scrollMarginTop),
  ))).toBeLessThan(1);
}

async function expectLandedOn(page, label) {
  await expect(heading(page, label)).toBeFocused();
  await expectScrolledTo(page, label);
}

test('a mouse click writes the section into the address, and reload and Back follow it', async ({ page }) => {
  await page.goto(`${route}?topic=data`);
  const link = contents(page).getByRole('link', { name: 'Reception' });
  await link.hover();
  await page.mouse.down();
  await page.mouse.up();
  await expect(page).toHaveURL(new RegExp(`${route}\\?topic=data#section-reception$`));
  await expectLandedOn(page, 'Reception');
  await expect(link).toHaveAttribute('aria-current', 'location');

  await contents(page).getByRole('link', { name: 'Rooms' }).click();
  await expect(page).toHaveURL(/#section-rooms$/);
  await expectLandedOn(page, 'Rooms');

  await page.goBack();
  await expect(page).toHaveURL(/#section-reception$/);
  await expectScrolledTo(page, 'Reception');

  await page.reload();
  await expect(page).toHaveURL(/\?topic=data#section-reception$/);
  await expectLandedOn(page, 'Reception');
});

test('Enter on a contents link moves the address and focus to the section; Space does not follow it', async ({ page }) => {
  await page.goto(route);
  const link = contents(page).getByRole('link', { name: 'Reception' });
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`${route}#section-reception$`));
  await expectLandedOn(page, 'Reception');
  // Tab continues from the section, not from the contents list.
  await page.keyboard.press('Tab');
  await expect(contents(page).locator(':focus')).toHaveCount(0);

  // Space on a link scrolls the page in every browser; it is not an
  // activation, so the address must not change.
  const rooms = contents(page).getByRole('link', { name: 'Rooms' });
  await rooms.focus();
  await page.keyboard.press('Space');
  await expect(page).toHaveURL(/#section-reception$/);
});

test('Back to a section the keyword filter hides clears the filter and lands there', async ({ page }) => {
  await page.goto(route);
  await contents(page).getByRole('link', { name: 'Arrival' }).click();
  await expectLandedOn(page, 'Arrival');
  const filter = page.getByRole('searchbox', { name: 'Filter by keyword' });
  await filter.fill('ticketed');
  await expect(heading(page, 'Arrival')).toHaveCount(0);
  await contents(page).getByRole('link', { name: 'Reception' }).click();
  await expect(page).toHaveURL(/#section-reception$/);

  await page.goBack();
  await expect(page).toHaveURL(/#section-arrival$/);
  await expect(filter).toHaveValue('');
  await expectLandedOn(page, 'Arrival');
});
