// Mosaic (#1903): the tiles are drawn from the event's palette, so the words on
// them must read with any accent an owner may publish, a photo always wins over
// tiles, and the page has no node for them.
import { test, expect } from './fixtures.mjs';
import { adminDb } from './helpers.mjs';
import tokens from '../scripts/lib/tokens.cjs';
import theme from '../packages/shared/src/theme.cjs';

const doc = () => adminDb().doc('config/theme');
// A color that is still on its way to its value is not the color to measure.
test.use({ contextOptions: { reducedMotion: 'reduce' } });
let saved;
test.beforeAll(async () => { saved = (await doc().get()).data(); });
test.afterAll(async () => { await doc().set(saved); });

/** The words on tiles whose contrast with their own ground is under 4.5:1, read from drawn pixels. */
const faint = (page, tiles, mode) => page.evaluate(([selector, dataMode]) => {
  const { document, getComputedStyle } = globalThis;
  document.documentElement.dataset.mode = dataMode;
  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const pixel = (color) => {
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = color; pen.fillRect(0, 0, 1, 1);
    return [...pen.getImageData(0, 0, 1, 1).data];
  };
  const light = ([r, g, b]) => [r, g, b].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const groundOf = (el) => {
    const color = pixel(getComputedStyle(el).backgroundColor);
    return color[3] === 255 || !el.parentElement ? color : groundOf(el.parentElement);
  };
  const words = [...new Set([...document.querySelectorAll(selector)].flatMap((tile) => [...tile.querySelectorAll('*')]))]
    .filter((el) => [...el.childNodes].some((node) => node.nodeType === 3 && node.data.trim()) && el.checkVisibility({ visibilityProperty: true }));
  const low = words.flatMap((el) => {
    const [ink, ground] = [light(pixel(getComputedStyle(el).color)), light(groundOf(el))];
    const ratio = (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05);
    return ratio < 4.5 ? [`${ratio.toFixed(2)} ${el.textContent.trim().slice(0, 40)}`] : [];
  });
  return { words: words.length, low };
}, [tiles, mode]);

const open = async (page, extra, path = '/') => {
  const cfg = { ...theme.recommendedConfiguration('mosaic'), homeLook: 'left', logos: saved.logos, ...extra };
  await doc().set(cfg);
  await page.addInitScript((css) => {
    new globalThis.MutationObserver((_, watcher) => {
      if (!globalThis.document.head) return;
      watcher.disconnect();
      globalThis.document.head.append(Object.assign(globalThis.document.createElement('style'), { textContent: css }));
    }).observe(globalThis.document, { childList: true, subtree: true });
  }, tokens.buildTokenCss(cfg).replaceAll(':root', ':root:root'));
  await page.goto(path);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'mosaic');
};

const PAGES = [
  ['/', '.home-day', '.event-hero__copy, .home-day, .home-figures > div, .stage-row > section, .logo-wall > li'],
  ['/schedule', '.session-tile', '.session-tile'],
  ['/speakers', '.portrait-shelf__plate', '.portrait-shelf__plate'],
];
for (const brand of [null, [255, 214, 0], [17, 17, 17], [128, 128, 128], [0, 200, 90], [29, 78, 216]]) {
  test(`words on tiles read with ${brand ? `rgb(${brand})` : 'the style’s own accent'}`, async ({ page }) => {
    for (const [path, first, tiles] of PAGES) {
      await open(page, brand ? { brandColor: theme.rgbToHex(brand) } : {}, path);
      await expect(page.locator(first).first()).toBeVisible();
      for (const mode of ['light', 'dark']) {
        expect((await faint(page, tiles, mode)).words, `${path} ${mode}`).toBeGreaterThan(5);
        await expect.poll(async () => (await faint(page, tiles, mode)).low, { message: `${path} ${mode}` }).toEqual([]);
      }
    }
  });
}

test('a session that is on now reads, and so does its saved bookmark', async ({ page }) => {
  const eventDoc = adminDb().doc('config/event');
  const event = (await eventDoc.get()).data();
  const { id, date } = event.days[0];
  const session = (await adminDb().collection('cmsSchedule').get()).docs.map((entry) => ({ ...entry.data(), docId: entry.id }))
    .find((entry) => entry.visible && !entry.parentId && entry.dayId === id && entry.startTime && entry.endTime);
  // A minute after its start by the event's own clock.
  const start = new Date(`${date}T${session.startTime}:00Z`);
  const there = new Date(`${start.toLocaleString('sv-SE', { timeZone: event.timezone }).replace(' ', 'T')}Z`);
  await eventDoc.update({ historicalDemo: false });
  try {
    await page.clock.setFixedTime(new Date(2 * start - there + 60_000));
    await open(page, {}, '/schedule');
    const tile = page.locator('.session-tile:has(.state-marker--live)').first();
    await expect(tile).toBeVisible();
    const saves = tile.locator('.icon-action[aria-pressed]');
    for (const mode of ['light', 'dark']) {
      await expect.poll(async () => (await faint(page, '.session-tile:has(.state-marker--live)', mode)).low, { message: mode }).toEqual([]);
      const [pressed, words] = await saves.first().evaluate((node) => {
        node.setAttribute('aria-pressed', 'true');
        return [node, node.closest('.session-tile')].map((el) => globalThis.getComputedStyle(el).color);
      });
      expect(pressed, `${mode} saved bookmark`).toBe(words);
    }
    // Its own page says so too, on a tile in the hero's color.
    for (const brand of [null, [255, 214, 0], [29, 78, 216]]) {
      await open(page, brand ? { brandColor: theme.rgbToHex(brand) } : {}, `/schedule/${session.docId}`);
      await expect(page.locator('.session-head .state-marker--live')).toBeVisible();
      for (const mode of ['light', 'dark']) {
        await expect.poll(async () => (await faint(page, '.session-head', mode)).low, { message: `session page, ${brand}, ${mode}` }).toEqual([]);
      }
    }
  } finally {
    await eventDoc.set(event);
  }
});

test('each tile has an edge where the reader’s own colors replace the tiles', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  for (const [path, tile] of [['/', '.home-day'], ['/schedule', '.session-tile']]) {
    await open(page, {}, path);
    await expect(page.locator(tile).first()).toHaveCSS('border-top-width', '1px');
  }
});

test('all the live updates open as a column of tiles', async ({ page }) => {
  const [db, features] = [adminDb(), adminDb().doc('config/features')];
  const before = (await features.get()).data();
  const posts = ['one', 'two'].map((name) => db.collection('live_updates').doc(`mosaic-${name}`));
  await features.set({ liveUpdates: true }, { merge: true });
  for (const post of posts) await post.set({ message: 'The afternoon workshop is in the main hall. '.repeat(4), category: 'Rooms', audience: 'everyone', pinned: false, postedAt: new Date() });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, {});
    const part = page.getByRole('region', { name: 'Live updates' });
    await part.getByRole('button', { name: /Show all \d+ updates/ }).click();
    const list = part.getByRole('list');
    await expect(list).toBeFocused();
    const boxes = await list.locator('> li').evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
    const { x, width } = await list.boundingBox();
    expect(boxes.length).toBeGreaterThan(1);
    for (const box of boxes) expect([Math.round(box.x), Math.round(box.width)]).toEqual([Math.round(x), Math.round(width)]);
    expect(boxes[1].top, 'an edge between two updates').toBeGreaterThan(boxes[0].bottom);
  } finally {
    await Promise.all(posts.map((post) => post.delete()));
    await features.set(before);
  }
});

test('a day shows its date once, and the hero has one filled action', async ({ page }) => {
  await open(page, {});
  const day = page.locator('.home-day').first();
  const [date, figure] = await day.evaluate((node) => [node.style.getPropertyValue('--day'), globalThis.getComputedStyle(node).counterReset]);
  expect(figure).toBe(`home-day ${date}`);
  expect((await day.locator('time > span').boundingBox()).width).toBeLessThanOrEqual(1);
  const grounds = await page.locator('.event-hero .public-action').evaluateAll((nodes) => nodes.map((node) => globalThis.getComputedStyle(node).backgroundColor));
  expect(grounds.length).toBeGreaterThan(1);
  expect(grounds.slice(1).filter((ground) => ground === grounds[0])).toEqual([]);
});

test('a photo wins over tiles, and a speaker without one has tiles that say nothing', async ({ page }) => {
  const speakers = await adminDb().collection('speakers_public').get();
  const [first, second] = speakers.docs;
  await first.ref.update({ headshotPath: 'cms-images/none/first.webp' });
  await second.ref.update({ headshotPath: null });
  try {
    await open(page, {}, '/speakers');
    const drawn = (frame) => frame.evaluate((node) => globalThis.getComputedStyle(node, '::before').content);
    const photo = page.locator('.portrait-shelf__frame:not([aria-hidden])').first();
    const tiles = page.locator('.portrait-shelf__frame[aria-hidden="true"]').first();
    await expect(tiles).toBeVisible();
    expect(await drawn(photo)).toBe('none');
    expect(await drawn(tiles)).toBe('""');
    await expect(tiles.locator('svg')).toBeHidden();
  } finally {
    await first.ref.set(first.data());
    await second.ref.set(second.data());
  }
});
