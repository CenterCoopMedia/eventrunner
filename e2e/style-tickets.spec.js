// The ticket types, the sign-in band and a speaker's sessions in the three
// styles that draw them in their own form (#550): the price stands at the end of
// the name's line, large, and nothing covers anything on a phone.
import { test, expect } from './fixtures.mjs';
import { adminDb, brokenWords, ensureUser, setBuiltContent, signIn } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });

const type = (id, more) => ({ id, name: id, description: '', currency: 'usd', active: true, available: true, remaining: 40, maxPerOrder: 4, order: 1, ...more });
const CATALOG = {
  provider: 'stripe', mode: 'live', salesEnabled: true, showBeforeSignIn: true, catalogRevision: 1, currency: 'usd', maxPerOrder: 4, refundPolicy: 'No refunds.', taxTreatment: 'inclusive',
  ticketTypes: [
    type('general', { name: 'Early general admission', unitAmount: 25000, regularAmount: 30000, description: 'Both days, lunch and the evening reception, and one seat in each workshop.' }),
    type('group', { name: 'Representative of a community organization', unitAmount: 12550, available: false, remaining: 0 }),
    type('student', { name: 'Student', unitAmount: 5000, description: 'Bring your school ID to the door.' }),
  ],
};
const SESSION = 'style-tickets-session';
const EMAIL = 'style-tickets@example.test';
const event = () => adminDb().doc('config/event');
const theme = () => adminDb().doc('config/theme');
let saved;
let savedTheme;
let speaker;
let putContentBack;

test.beforeAll(async () => {
  putContentBack = await setBuiltContent();
  saved = (await event().get()).data();
  savedTheme = (await theme().get()).data();
  await event().set({ ...saved, historicalDemo: false, tracks: [], days: [{ id: 'd1', label: 'Day 1', date: '2099-03-15' }] });
  const person = (await adminDb().collection('speakers_public').limit(1).get()).docs[0];
  speaker = person.data().slug;
  await adminDb().doc(`cmsSchedule/${SESSION}`).set({ title: 'Reading a county budget', dayId: 'd1', startTime: '10:00', endTime: '11:00', location: 'Main hall', description: '', speakerIds: [person.id], visible: true, order: 0 });
  await ensureUser(EMAIL);
});
test.afterAll(async () => {
  await adminDb().doc(`cmsSchedule/${SESSION}`).delete();
  await event().set(saved);
  await theme().set(savedTheme);
  await putContentBack?.();
});

const pick = (preset) => theme().set({ ...savedTheme, preset, optionPicks: {}, cards: '', homeLook: 'left', mode: 'light' });
async function open(page, path, width) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(path);
  await expect(page.locator('html')).toHaveAttribute('data-live-data', 'ready');
}
async function sellTickets(page) {
  await page.route('**/src/generated/eventConfig.js*', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/(export const ticketing = \{\s*provider: )"manual"/, '$1"stripe"');
    await route.fulfill({ response, body: `${body}\neventConfig.historicalDemo = false;` });
  });
  await page.route('**/ticketingCatalog**', (route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, json: CATALOG }));
}
/** Each type's words, price and counter, as boxes in the row they stand in. */
const readRows = (page) => page.locator('.ticket-types > li').evaluateAll((rows) => rows.map((row) => {
  const box = (node) => { const { left, right, top, bottom } = node.getBoundingClientRect(); return { left, right, top, bottom, size: parseFloat(globalThis.getComputedStyle(node).fontSize) }; };
  const words = globalThis.document.createRange();
  const name = row.querySelector('h3');
  words.selectNodeContents(name);
  const counter = row.querySelector('.ticket-quantity');
  return { row: box(row), name: { ...box(name), right: words.getBoundingClientRect().right }, price: box(row.querySelector('.tabular-nums')), counter: counter && box(counter), rest: [...row.children].slice(1).filter((node) => node.textContent).map(box) };
}));
const apart = (a, b) => a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;

for (const preset of ['listings', 'playbill', 'mosaic']) {
  test(`${preset} sets a ticket as its name with a large price at the end of the line`, async ({ page }) => {
    await pick(preset);
    await sellTickets(page);
    for (const width of [1280, 390]) {
      await open(page, '/tickets', width);
      await expect(page.locator('html')).toHaveAttribute('data-theme', preset);
      await expect(page.locator('.ticket-types > li')).toHaveCount(3);
      await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
      for (const { row, name, price, rest } of await readRows(page)) {
        const at = `${preset}, ${width}px, ${JSON.stringify({ row, name, price })}`;
        expect(price.top < name.bottom && price.bottom > name.top, `one line: ${at}`).toBe(true);
        expect(price.left, `clear of the name: ${at}`).toBeGreaterThanOrEqual(name.right);
        expect(price.size, `large: ${at}`).toBeGreaterThan(name.size);
        for (const text of rest) expect(apart(price, text), `clear of the words: ${at}`).toBe(true);
      }
      for (const name of await page.locator('.ticket-types h3').all()) expect(await brokenWords(name)).toEqual([]);

      // Signing in is one band as wide as the list: the words, then the form.
      const band = await page.locator('[aria-labelledby="ticket-signin-heading"]').evaluate((section) => {
        const [words, form, all, list] = [section.querySelector('h2'), section.querySelector('.site-card'), section, globalThis.document.querySelector('.ticket-types')].map((node) => node.getBoundingClientRect());
        return { width: all.width - list.width, end: all.right - form.right, beside: form.left >= words.right, under: form.top >= words.bottom, over: globalThis.document.documentElement.scrollWidth - globalThis.innerWidth };
      });
      expect(Math.abs(band.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(band.end)).toBeLessThanOrEqual(1);
      expect(band).toMatchObject(width === 1280 ? { beside: true } : { under: true });
      expect(band.over).toBeLessThanOrEqual(0);
    }
  });

  test(`${preset} keeps the counters clear of the price and the words`, async ({ page }) => {
    await pick(preset);
    await sellTickets(page);
    await signIn(page, EMAIL);
    for (const width of [1280, 390]) {
      await open(page, '/tickets', width);
      await expect(page.locator('.ticket-counter')).toHaveCount(2);
      for (const { row, price, name, counter, rest } of await readRows(page)) {
        if (!counter) continue;
        const at = `${preset}, ${width}px, ${JSON.stringify({ row, price, counter })}`;
        for (const other of [price, name, ...rest]) expect(apart(counter, other), at).toBe(true);
        expect(counter.right, at).toBeLessThanOrEqual(row.right + 1);
      }
    }
  });

  test(`${preset} sets a speaker's session with its day and hours`, async ({ page }) => {
    await pick(preset);
    await open(page, `/speakers/${speaker}`, 1280);
    const row = page.locator('[aria-labelledby="speaker-sessions"] li', { hasText: 'Reading a county budget' });
    await expect(row).toHaveCount(1);
    const at = await row.evaluate((node) => {
      const title = node.querySelector('h3 a').getBoundingClientRect();
      const time = node.querySelector('p').getBoundingClientRect();
      return { before: time.right <= title.left, after: time.left >= title.right && time.top < title.bottom, under: time.top >= title.bottom };
    });
    expect(at).toMatchObject({ listings: { before: true }, playbill: { after: true }, mosaic: { under: true } }[preset]);
  });
}

test('another style keeps the price under the name', async ({ page }) => {
  await pick('institutional');
  await sellTickets(page);
  await open(page, '/tickets', 1280);
  await expect(page.locator('.ticket-types > li')).toHaveCount(3);
  for (const { name, price } of await readRows(page)) expect(price.top).toBeGreaterThanOrEqual(name.bottom);
});
