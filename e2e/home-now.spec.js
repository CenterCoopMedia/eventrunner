// On now and next on the home page (#2379), at phone and desktop width in
// light and dark. Nothing may move on load, also when the schedule changed
// after the last deploy: the built snapshot then holds other sessions than
// the live documents. The switch is off until staff turn it on.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, editAsAgent } from './fixtures.mjs';
import { ADMIN_EMAIL, PORTS, adminDb, endTourAt, setBuiltContent, signIn } from './helpers.mjs';

test.use({ trace: 'off', screenshot: 'off' });
test.setTimeout(120_000);

const EVIDENCE = path.join('test-results', 'admin-visual-evidence');
const WIDTHS = [390, 1440];
// A zone where it is about noon now, so the sessions around this minute are
// all on one event day, whenever the test runs.
const offset = 12 - new Date().getUTCHours();
const TIMEZONE = offset === 0 ? 'UTC' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
const local = (minutes) => new Date(Date.now() + (offset * 60 + minutes) * 60_000).toISOString();
const clock = (minutes) => local(minutes).slice(11, 16);
const SETTINGS = {
  timezone: TIMEZONE, announcedAt: '2020-01-01T00:00', archivedAt: null, historicalDemo: false,
  contentLanguages: { default: 'en', available: ['en', 'es'] },
  days: [{ id: 'now-day', label: 'Event day', date: local(0).slice(0, 10), startTime: '00:00', endTime: '23:59' }],
};
const session = (id, title, from, to, more = {}) => ({
  id, title, dayId: 'now-day', startTime: clock(from), endTime: clock(to), type: 'session', visible: true, order: 0, ...more,
});
const LIVE = [
  session('now-records', 'How three local newsrooms won public records fights without a lawyer', -20, 40, { location: 'Harbor room, second floor' }),
  session('now-budget', 'Budget basics', -20, 40, { location: 'Library' }),
  session('now-off', 'A session that staff cancelled', -20, 40, { cancelled: true }),
  ...['Covering a school board', 'Audio on a phone', 'Reader surveys that get answers', 'Working with freelancers']
    .map((title, order) => session(`next-${order}`, title, 50, 95, { order, location: `Room ${order + 1}` })),
];
// The site was built when the day held fewer sessions, with other titles.
const OLD = [session('now-budget', 'Budget', -20, 40), ...LIVE.slice(3).map((one) => ({ ...one, title: 'To come' }))];

function watchShift() {
  globalThis.__shift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) globalThis.__shift += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
}

const event = () => adminDb().doc('config/event');
const theme = () => adminDb().doc('config/theme');
const home = () => adminDb().doc('cmsPages/home');
let putContentBack;
const saved = {};
const extra = [];

test.beforeAll(async () => {
  putContentBack = await setBuiltContent();
  for (const [name, ref] of Object.entries({ event: event(), theme: theme(), home: home() })) saved[name] = (await ref.get()).data();
  await event().set({ ...saved.event, ...SETTINGS });
  for (const { id, ...data } of LIVE) {
    const ref = adminDb().doc(`cmsSchedule/${id}`);
    extra.push(ref);
    await ref.set(data);
  }
});
test.afterAll(async () => {
  await Promise.all(extra.map((ref) => ref.delete()));
  await putContentBack?.();
  await event().set(saved.event);
  await theme().set(saved.theme);
  await home().set(saved.home);
});

/** The built snapshot holds the same settings, and these sessions. */
async function build(page, sessions) {
  const append = (file, code) => page.route(`**/src/generated/${file}*`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\n${code}` });
  });
  await append('eventConfig.js', `Object.assign(eventConfig, ${JSON.stringify(SETTINGS)});`);
  await append('scheduleData.js', `scheduleData.push(...${JSON.stringify(sessions)});`);
}

const cell = (page, name) => page.getByRole('region', { name, exact: true });

for (const [state, sessions] of [['current', LIVE], ['older', OLD]]) {
  test(`the home page shows what is on now and next, with ${state} built content`, async ({ page }) => {
    await page.addInitScript(watchShift);
    await build(page, sessions);
    // On a slow connection. With current content the code for this part comes
    // last. With older content the live schedule does, so the page draws the
    // built sessions first.
    let live = Promise.resolve();
    await page.route(state === 'older' ? `http://127.0.0.1:${PORTS.firestore}/**` : '**/components/OnNow.jsx*', async (route) => {
      if (state === 'older') await live;
      else await new Promise((resolve) => { setTimeout(resolve, 700); });
      await route.continue().catch(() => {});
    });
    for (const width of WIDTHS) {
      await theme().set({ ...saved.theme, mode: 'light' });
      // Tall enough to show what stands under this part, where a shift counts.
      await page.setViewportSize({ width, height: 1600 });
      let answer;
      live = new Promise((resolve) => { answer = resolve; });
      await page.goto('/');
      const now = cell(page, 'On now');
      const next = cell(page, 'Next');
      if (state === 'older') await expect(next.getByRole('link', { name: 'To come' })).toHaveCount(3);
      answer();
      await expect(now.getByRole('link', { name: LIVE[0].title })).toHaveAttribute('href', /^\/schedule\/now-records/);
      await expect(now.getByRole('listitem')).toHaveCount(2);
      await expect(next.getByRole('listitem')).toHaveCount(3);
      await expect(next.getByText('3 of 4')).toBeVisible();
      await expect(page.getByText('A session that staff cancelled')).toHaveCount(0);
      await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
      const shift = await page.evaluate(() => globalThis.__shift);
      console.log(`[home-now] ${state} ${width}: shift ${shift.toFixed(4)}`);
      expect(shift, `load shift at ${width} px`).toBeLessThan(0.005);
      expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth - globalThis.innerWidth)).toBeLessThanOrEqual(0);
      if (state === 'older') continue;
      fs.mkdirSync(EVIDENCE, { recursive: true });
      for (const mode of ['light', 'dark']) {
        await theme().set({ ...saved.theme, mode });
        await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
        await page.screenshot({ path: path.join(EVIDENCE, `home-now-${width}-${mode}.png`), animations: 'disabled', fullPage: true });
      }
    }
  });
}

test('the Spanish home page says it in Spanish', async ({ page }) => {
  await theme().set({ ...saved.theme, mode: 'light' });
  await page.addInitScript(watchShift);
  await build(page, LIVE);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/?lang=es');
    await expect(cell(page, 'En curso').getByRole('listitem')).toHaveCount(2);
    await expect(cell(page, 'A continuación').getByText('3 de 4')).toBeVisible();
    await expect(page.getByText('Este evento está en curso.')).toBeVisible();
    await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
    expect(await page.evaluate(() => globalThis.__shift), `load shift at ${width} px`).toBeLessThan(0.005);
    await page.screenshot({ path: path.join(EVIDENCE, `home-now-es-${width}.png`), animations: 'disabled', fullPage: true });
  }
});

test('a site from before this feature shows it when staff turn it on', async ({ page, context }) => {
  const { showNow: _on, ...older } = saved.home;
  await home().set(older);
  await adminDb().doc('cmsPages_drafts/home').delete();
  await editAsAgent(context);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, ADMIN_EMAIL);
  await endTourAt(page, '/admin/pages/home');
  await page.getByText('Page settings', { exact: true }).click();
  const box = page.getByRole('checkbox', { name: 'Show what is on now and next' });
  await expect(box).not.toBeChecked();
  await box.check();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await box.scrollIntoViewIfNeeded();
    for (const mode of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: mode });
      await page.screenshot({ path: path.join(EVIDENCE, `home-now-switch-${width}-${mode}.png`), animations: 'disabled' });
    }
  }
});
