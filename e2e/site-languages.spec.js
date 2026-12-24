// The Languages choice in Settings (#2556), in a real browser against the
// emulators: an organizer offers Spanish, the public site follows, and turning
// it off keeps the Spanish text.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { FieldValue } from 'firebase-admin/firestore';
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, signIn } from './helpers.mjs';
import { expectPageFits } from './reflow.mjs';

const evidence = path.resolve('test-results/admin-visual-evidence');
const doc = (name) => adminDb().doc(name);
const EVENT = 'cmsEvents/e2e-site-languages';
const spanish = { title: 'Taller de datos' };
let savedLanguages;
let savedEvents;

test.beforeAll(async () => {
  await mkdir(evidence, { recursive: true });
  savedLanguages = (await doc('config/event').get()).get('contentLanguages');
  savedEvents = (await doc('config/features').get()).get('events');
  await doc('config/event').update({ contentLanguages: FieldValue.delete() });
  const startsAt = new Date(Date.now() + 5 * 86_400_000);
  await doc(EVENT).set({
    title: 'Data workshop', subtitle: null, image: null, alt: null, timezone: 'America/New_York', format: 'online',
    venueName: null, venueAddress: null, description: '<p>Bring a laptop.</p>', people: [], cancelled: false,
    linkUrl: null, flagship: false, eventType: 'Workshop', color: null, startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(), visible: true, translations: { es: spanish },
  });
});

test.afterAll(async () => {
  await doc('config/event').update({ contentLanguages: savedLanguages ?? FieldValue.delete() });
  await doc('config/features').update({ events: savedEvents ?? FieldValue.delete() });
  await doc(EVENT).delete();
});

async function save(page) {
  await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Saved. The site picks the change up live.')).toBeVisible();
}

for (const events of [false, true]) {
  test(`${events ? 'an organization' : 'a conference'} offers its site in Spanish and takes it back`, async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000);
    await doc('config/features').update({ events });
    const kind = events ? 'organization' : 'conference';
    const visitorContext = await browser.newContext({ baseURL, locale: 'en-US' });
    const visitor = await visitorContext.newPage();
    await visitor.goto('/');
    const choice = visitor.getByRole('button', { name: 'Español' });

    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/settings');
    const tour = page.getByRole('button', { name: 'End tour', exact: true });
    const offer = page.getByRole('checkbox', { name: 'Offer the site in Spanish too' });
    await expect(offer).not.toBeChecked();
    if (await tour.isVisible()) await tour.click();
    await expect(page.getByLabel('Language for a new visitor')).toHaveCount(0);
    await expect(choice).toHaveCount(0);
    const picture = async (state) => {
      for (const [width, height] of [[390, 844], [1280, 900]]) {
        await page.setViewportSize({ width, height });
        await page.locator('#languages').scrollIntoViewIfNeeded();
        await expectPageFits(page);
        await page.screenshot({ path: path.join(evidence, `site-languages-${kind}-${state}-${width}.png`) });
      }
    };
    await picture('off');

    await offer.check();
    await expect(page.getByLabel('Language for a new visitor')).toHaveValue('en');
    await picture('on');
    await save(page);
    expect((await doc('config/event').get()).get('contentLanguages')).toEqual({ default: 'en', available: ['en', 'es'] });

    // The open public page follows.
    await expect(choice).toBeVisible();
    await choice.click();
    await expect(visitor.locator('html')).toHaveAttribute('lang', 'es');
    if (events) {
      await visitor.goto('/events?lang=es');
      await expect(visitor.getByRole('link', { name: spanish.title })).toBeVisible();
    }

    await offer.uncheck();
    await save(page);
    expect((await doc('config/event').get()).get('contentLanguages')).toEqual({ default: 'en', available: ['en'] });
    await expect(choice).toHaveCount(0);
    await expect(visitor.locator('html')).toHaveAttribute('lang', 'en');
    expect((await doc(EVENT).get()).get('translations')).toEqual({ es: spanish });
    await visitorContext.close();
  });
}
