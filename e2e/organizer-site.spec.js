// An organization site (#684): with Small events on, the front page shows the
// organizer, the flagship event, the events ahead and the past ones, /events
// pages through them all, and each event has a page with a sign-up form. Layout shift is measured
// on Slow 4G with the cache off. The features and the organizer profile are
// restored and the events deleted at the end, because later specs read them.
import { FieldValue } from 'firebase-admin/firestore';
import { test, expect } from './fixtures.mjs';
import { FUNCTIONS_ORIGIN, adminDb, adminIdToken, callFunction } from './helpers.mjs';

// Slow-network checks run on the built bundle, as visitors get the app.
test.use({ bundled: true });

const DAY = 86_400_000;
const ORGANIZER = {
  name: 'Example Press Club', logo: null, summary: 'We train local reporters and bring them together.',
  description: 'The club is a nonprofit membership group.', website: 'https://club.example.org/',
  links: [{ label: 'Newsletter', url: 'https://club.example.org/news' }], contactEmail: 'hello@club.example.org',
};
const ids = [];
let savedEvent;
let savedFeatures;
let savedOrganizer;

const doc = (path) => adminDb().doc(path);
const restore = (path, saved) => (saved ? doc(path).set(saved) : doc(path).delete());

function event(days, overrides = {}) {
  const startsAt = Date.now() + days * DAY;
  return {
    title: 'An event', subtitle: null, image: null, alt: null, startsAt: new Date(startsAt).toISOString(),
    endsAt: new Date(startsAt + 3_600_000).toISOString(), timezone: 'America/New_York', format: 'online',
    venueName: null, venueAddress: null, description: null, people: [], cancelled: false, linkUrl: null,
    flagship: false, eventType: 'Webinar', color: null, visible: true, ...overrides,
  };
}

async function put(id, fields) {
  ids.push(id);
  await doc(`cmsEvents/${id}`).set(fields);
}

const SUMMIT = event(60, {
  title: 'Example Summit', subtitle: 'Two days of working sessions.', eventType: 'Conference', format: 'in_person',
  venueName: 'Library Hall', flagship: true, endsAt: new Date(Date.now() + 61 * DAY).toISOString(), linkUrl: 'https://summit.example.org/',
});

function watchShift() {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

async function slowNetwork(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
  });
}

test.describe.serial('an organization site', () => {
  test.beforeAll(async () => {
    savedEvent = (await doc('config/event').get()).data();
    savedFeatures = (await doc('config/features').get()).data();
    savedOrganizer = (await doc('config/organizer').get()).data();
    await doc('config/features').set({ events: true }, { merge: true });
    await doc('config/organizer').set(ORGANIZER);
    await put('e2e-summit', { ...SUMMIT, color: `#${'1f4e79'}` });
    await put('e2e-records', event(10, {
      title: 'Records clinic', subtitle: 'Bring a request that got stuck.', description: '<p>Work with a records coach.</p>',
      people: [{ name: 'Ada Lin', role: 'Coach', organization: null, bio: null, photo: null, links: [] }],
    }));
    await put('e2e-full', event(11, { title: 'Budget workshop', subtitle: 'Read a city budget line by line.', signup: true, capacity: 1 }));
    await doc('event_signup_totals/e2e-full').set({ registered: 1 });
    for (let index = 0; index < 26; index += 1) await put(`e2e-past-${index}`, event(-10 - index, { title: `Past webinar ${index}` }));
  });

  test.afterAll(async () => {
    await restore('config/event', savedEvent);
    await restore('config/features', savedFeatures);
    await restore('config/organizer', savedOrganizer);
    for (const id of ids) {
      await doc(`cmsEvents/${id}`).delete();
      await doc(`event_signup_totals/${id}`).delete();
    }
    for (const name of ['event_signups', 'event_signup_rate_limits']) {
      for (const { ref } of (await adminDb().collection(name).get()).docs) await ref.delete();
    }
  });

  for (const [width, height, languages] of [[390, 844, ['en']], [1440, 900, ['en']], [390, 844, ['en', 'es']], [1440, 900, ['en', 'es']]]) {
    test(`the front page in ${languages.join(' and ')} loads with no layout shift at ${width} pixels`, async ({ page }) => {
      // The dev server sends every module by itself, about 80 s of loading on Slow 4G.
      test.setTimeout(240_000);
      await doc('config/event').set({ contentLanguages: { default: 'en', available: languages } }, { merge: true });
      await page.setViewportSize({ width, height });
      await page.addInitScript(watchShift);
      await slowNetwork(page);
      await page.goto('/', { timeout: 150_000 });
      const row = page.getByRole('link', { name: 'Records clinic' });
      await expect(row).toBeVisible({ timeout: 150_000 });
      await expect(page.getByRole('heading', { level: 1, name: ORGANIZER.name })).toBeVisible();
      await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Example Summit', 'Upcoming events', 'Past events', `About ${ORGANIZER.name}`]);
      await expect(page.getByRole('link', { name: 'Go to the event site' })).toHaveAttribute('href', SUMMIT.linkUrl);
      await expect(page.getByRole('listitem').filter({ hasText: 'Budget workshop' })).toContainText('Full');
      await expect(row.locator('xpath=ancestor::li')).not.toContainText('Full');
      await expect(page.getByRole('button', { name: 'Español' })).toHaveCount(languages.length - 1);
      if (width === 1440) await expect(row).toBeInViewport({ ratio: 1 });
      expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
      // Late fonts and pictures get time to land. The page never goes idle: it listens for changes.
      await page.waitForTimeout(4000);
      const shift = await page.evaluate(() => globalThis.__shift);
      await page.screenshot({ path: `test-results/admin-visual-evidence/organizer-site-${languages.join('-')}-${width}.png`, fullPage: true });
      console.log(`organizer front page (${languages.join(' and ')}) layout shift at ${width}: ${shift.toFixed(4)}`);
      expect(shift).toBeLessThan(0.005);
    });
  }

  for (const [width, height] of [[390, 844], [1440, 900]]) {
    test(`the organizer's name stays in place when a new logo arrives at ${width} pixels`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height });
      const data = await page.evaluate(() => {
        const canvas = Object.assign(globalThis.document.createElement('canvas'), { width: 300, height: 300 });
        const paint = canvas.getContext('2d');
        paint.fillStyle = 'navy';
        paint.fillRect(0, 0, 300, 300);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      const token = await adminIdToken();
      const upload = await callFunction('mediaUpload', { folder: 'cms-images', contentType: 'image/png', filename: `club-${width}.png`, data, alt: 'Club logo' }, token);
      expect(upload.status, JSON.stringify(upload.body)).toBe(200);
      const { id, path } = upload.body.asset;
      const profile = (await doc('config/organizer').get()).data();
      try {
        await doc('config/organizer').set({ ...profile, logo: path });
        // The size is read from the upload a moment after it is stored.
        await expect.poll(async () => (await (await fetch(`${FUNCTIONS_ORIGIN}/listEvents`)).json()).logoSize, { timeout: 30_000 })
          .toEqual({ width: 300, height: 300 });
        await page.addInitScript(watchShift);
        // The logo waits until the name has been measured without it.
        let send;
        const measured = new Promise((resolve) => { send = resolve; });
        await page.route((url) => decodeURIComponent(url.href).includes(path), async (route) => { await measured; await route.continue(); });
        await slowNetwork(page);
        await page.goto('/');
        const name = page.getByRole('heading', { level: 1, name: ORGANIZER.name });
        await expect(name).toBeVisible({ timeout: 60_000 });
        await page.waitForTimeout(4000);
        const before = await name.boundingBox();
        send();
        await expect.poll(() => page.locator('.organizer-header__logo').evaluate((image) => image.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0);
        await page.waitForTimeout(1000);
        expect(await name.boundingBox()).toEqual(before);
        const shift = await page.evaluate(() => globalThis.__shift);
        console.log(`organizer logo layout shift at ${width}: ${shift.toFixed(4)}`);
        expect(shift).toBeLessThan(0.005);
        await page.screenshot({ path: `test-results/admin-visual-evidence/organizer-logo-${width}.png` });
      } finally {
        await doc('config/organizer').set(profile);
        expect((await callFunction('mediaDelete', { assetId: id, force: true }, token)).status).toBe(200);
      }
    });
  }

  test('the keyboard reaches an event, the list and its older events', async ({ page }) => {
    await restore('config/event', savedEvent);
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Records clinic' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
    for (const name of ['Website', 'Go to the event site', 'Records clinic']) {
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name })).toBeFocused();
    }
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/events\/e2e-records$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Records clinic' })).toBeVisible();
    await expect(page.getByText('Work with a records coach.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Ada Lin' })).toBeVisible();
    await expect(page).toHaveTitle(`Records clinic · ${ORGANIZER.name}`);

    await page.getByRole('link', { name: 'All events' }).press('Enter');
    await expect(page).toHaveURL(/\/events$/);
    await expect(page).toHaveTitle(`Events · ${ORGANIZER.name}`);
    await expect(page.getByRole('link', { name: 'Example Summit' })).toHaveAttribute('href', SUMMIT.linkUrl);
    await expect(page.getByRole('link', { name: 'Past webinar 25' })).toHaveCount(0);
    const older = page.getByRole('button', { name: 'Show older events' });
    await older.press('Enter');
    await expect(page.getByRole('link', { name: 'Past webinar 25' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'All events are shown' })).toBeFocused();
  });

  for (const [width, height] of [[390, 844], [1440, 900]]) {
    for (const state of ['open', 'full']) {
      test(`the sign-up form of an event that is ${state} has no layout shift at ${width} pixels`, async ({ page }) => {
        // The dev server sends every module by itself, about 80 s of loading on Slow 4G.
        test.setTimeout(240_000);
        const id = `e2e-signup-${state}-${width}`;
        const evidence = (name) => page.screenshot({ path: `test-results/admin-visual-evidence/organizer-signup-${name}-${width}.png`, fullPage: true });
        const settled = async (name) => {
          await page.waitForTimeout(3000);
          const shift = await page.evaluate(() => globalThis.__shift);
          console.log(`sign-up ${name} layout shift at ${width}: ${shift.toFixed(4)}`);
          expect(shift).toBeLessThan(0.005);
        };
        await put(id, event(12, { title: 'Budget clinic', description: '<p>Read a city budget.</p><h2>Before you come</h2><p>Bring a page of your own budget. We read it together and find the numbers that changed.</p>', signup: true, capacity: 1 }));
        if (state === 'full') await doc(`event_signup_totals/${id}`).set({ registered: 1 });
        // The open form is on a site that deletes its sign-ups, and the full one is not.
        await doc('config/event').update({ signupDeletionSince: state === 'open' ? new Date().toISOString() : FieldValue.delete() });
        await page.setViewportSize({ width, height });
        await page.addInitScript(watchShift);
        await slowNetwork(page);
        await page.goto(`/events/${id}`, { timeout: 150_000 });
        const name = page.getByLabel('Name');
        await expect(name).toBeVisible({ timeout: 150_000 });
        await expect(page.getByText('We delete it 365 days after the event.')).toHaveCount(state === 'open' ? 1 : 0);

        if (state === 'full') {
          await expect(page.locator('.organizer-signup').getByRole('status')).toHaveText('This event is full.');
          await settled('full');
          await name.fill('Bo');
          await page.getByLabel('Email').fill('bo@example.org');
          await page.getByRole('button', { name: 'Email me again' }).press('Enter');
          await expect(page.locator('.organizer-signup').getByRole('status')).toHaveText('This event is full. If this address has a place, look for our email in the next few minutes. If it does not come, try again.', { timeout: 30_000 });
          await evidence('full');
          expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
          return;
        }
        await settled('open');
        await evidence('open');
        await name.focus();
        await page.keyboard.type('Ada Lin');
        await page.keyboard.press('Tab');
        await page.keyboard.type('not an address');
        await page.keyboard.press('Enter');
        await expect(page.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
        await expect(page.getByLabel('Email')).toBeFocused();
        await page.getByLabel('Email').fill('ada@example.org');
        await page.keyboard.press('Tab');
        await expect(page.getByRole('main').getByRole('link', { name: 'Privacy policy' })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Sign up' })).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.getByText(/^You are signed up/)).toBeFocused({ timeout: 30_000 });
        await settled('done');
        await evidence('done');
        expect((await doc(`event_signup_totals/${id}`).get()).data()).toEqual({ registered: 1 });
      });
    }
  }

  test('a hidden event and an unknown address have no page', async ({ page }) => {
    await put('e2e-hidden', event(20, { title: 'Hidden event', visible: false }));
    for (const id of ['e2e-hidden', 'e2e-nothing']) {
      await page.goto(`/events/${id}`);
      await expect(page.getByRole('heading', { level: 1, name: 'This event is not available' })).toBeVisible();
      await expect(page.getByText('Hidden event')).toHaveCount(0);
    }
  });

  test('in Spanish an event shows the Spanish words it has, and English ones marked as English', async ({ page }) => {
    await doc('config/event').set({ contentLanguages: { default: 'en', available: ['en', 'es'] } }, { merge: true });
    await put('e2e-spanish', event(12, {
      title: 'Data workshop', subtitle: 'Read a spreadsheet together.', description: '<p>Bring a laptop.</p>', eventType: 'Workshop',
      translations: { es: { title: 'Taller de datos', eventType: 'Taller' } },
    }));
    await page.goto('/events?lang=es');
    const link = page.getByRole('link', { name: 'Taller de datos' });
    await expect(link).toBeVisible();
    const row = link.locator('xpath=ancestor::li');
    await expect(row.getByText('Read a spreadsheet together.')).toHaveAttribute('lang', 'en');
    await expect(row.getByText('Taller', { exact: true })).not.toHaveAttribute('lang');
    await link.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Taller de datos' })).not.toHaveAttribute('lang');
    await expect(page.getByText('Bring a laptop.').locator('xpath=ancestor::*[@lang][1]')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle(/^Taller de datos/);
    await page.goto('/events/e2e-spanish?lang=en');
    await expect(page.getByRole('heading', { level: 1, name: 'Data workshop' })).toBeVisible();
  });

  test('a Spanish browser starts in Spanish when only an event has Spanish words', async ({ browser, baseURL }) => {
    await doc('config/event').set({ contentLanguages: { default: 'en', available: ['en', 'es'] } }, { merge: true });
    await put('e2e-spanish', event(12, { title: 'Data workshop', translations: { es: { title: 'Taller de datos' } } }));
    const context = await browser.newContext({ baseURL, locale: 'es-MX' });
    const page = await context.newPage();
    await page.goto('/events');
    await expect(page.getByRole('link', { name: 'Taller de datos' })).toBeVisible();
    await expect(page).toHaveURL(/[?&]lang=es/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await context.close();
  });

  test('an event opened with no signal is not called missing, and opens when the signal is back', async ({ page, context }) => {
    await put('e2e-no-signal', event(1, { title: 'Signal clinic' }));
    await page.goto('/events');
    const link = page.getByRole('link', { name: 'Signal clinic' });
    await expect(link).toBeVisible();
    await context.setOffline(true);
    await link.click();
    await expect(page.getByRole('heading', { level: 1, name: 'This event could not be loaded' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('This event is not available')).toHaveCount(0);
    await context.setOffline(false);
    await expect(page.getByRole('heading', { level: 1, name: 'Signal clinic' })).toBeVisible({ timeout: 60_000 });
  });

  test('with no flagship the page starts with the events ahead, and says when there are none', async ({ page, browser }) => {
    await doc('cmsEvents/e2e-summit').update({ flagship: false });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText('Upcoming events');
    await expect(page.getByRole('link', { name: 'Example Summit' })).toBeVisible();
    for (const id of ids.filter((name) => !name.startsWith('e2e-past-'))) await doc(`cmsEvents/${id}`).update({ visible: false });
    // A new visitor: this one may reuse the list for a minute.
    const visitor = await browser.newPage();
    await visitor.goto('/');
    await expect(visitor.getByText('No events are scheduled right now.')).toBeVisible();
    await expect(visitor.getByRole('heading', { level: 2, name: 'Past events' })).toBeVisible();
    await visitor.close();
  });

  test('with the switch off the conference home page is back', async ({ page }) => {
    await doc('config/features').set({ events: false }, { merge: true });
    await page.goto('/');
    await expect(page.locator('#site-header, header').first()).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(ORGANIZER.name);
    await expect(page.getByRole('heading', { name: 'Upcoming events' })).toHaveCount(0);
  });
});
