// The two card looks of the home page (#2055): a load that moves nothing below the hero,
// nothing off the side, whole words at 200% text, and controls to tap.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from './fixtures.mjs';
import { adminDb, setBuiltContent } from './helpers.mjs';
import tokens from '../scripts/lib/tokens.cjs';

test.use({ trace: 'off', screenshot: 'off' });

const UNSET = Object.keys(tokens.loadTokens().components['home-look']).map((name) => `${name}: initial;`).join(' ');
const EVIDENCE = path.join('test-results', 'admin-visual-evidence');
const event = () => adminDb().doc('config/event');
const theme = () => adminDb().doc('config/theme');
let saved;
let savedTheme;
let putContentBack;

test.beforeAll(async () => {
  putContentBack = await setBuiltContent();
  saved = (await event().get()).data();
  // The seeded event is a past demo, which does not read the live theme.
  await event().set({ ...saved, historicalDemo: false });
  savedTheme = (await theme().get()).data();
});
test.afterAll(async () => {
  await putContentBack?.();
  await event().set(saved);
  await theme().set(savedTheme);
});

// The card edges of the look itself, which Sketchbook has, and of each style that states its own.
const EDGES = { sketchbook: ['2px'], broadsheet: ['1px', '0px'], atlas: ['1px'], zine: ['3px'], civic: ['1px 0px', '0px 0px 1px', '1px'], newsroom: ['1px', '0px'], 'field-guide': ['1px'], nclocal: ['0px', '1px'], gallery: ['0px'], listings: ['0px'], playbill: ['0px'], mosaic: ['0px'] };
// A style with a home arrangement of its own draws one look for both card looks.
const OWN_FORM = { gallery: 'left', listings: 'left', playbill: 'centered', mosaic: 'left' };
// The styles with a stylesheet of their own (siteLookSheet.js).
const OWN_SHEET = { listings: 'siteLookListings', playbill: 'siteLookPlaybill', mosaic: 'siteLookMosaic' };
const RUNS = [['centered', 1440, 3600], ['centered', 390, 5200], ['left', 1440, 3600], ['left', 390, 5200]].flatMap((run) => (
  [...(run[0] === 'centered' ? Object.keys(EDGES).filter((style) => !OWN_FORM[style]) : ['sketchbook']),
    ...Object.keys(OWN_FORM).filter((style) => OWN_FORM[style] === run[0])].map((style) => [...run, style])));
for (const [look, width, height, style] of RUNS) {
  test(`${look} in ${style} stands still while it loads and fits at ${width}px`, async ({ page }) => {
    await event().set({ ...saved, historicalDemo: false });
    const styled = { preset: style, optionPicks: {}, cards: '' };
    await theme().set({ ...savedTheme, ...styled, homeLook: look, mode: 'light' });
    await page.addInitScript(() => {
      globalThis.__shift = 0;
      new PerformanceObserver((list) => {
        for (const change of list.getEntries()) if (!change.hadRecentInput) globalThis.__shift += change.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    // A build has the choice in its snapshot.
    await page.route('**/src/generated/eventConfig.js*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: `${await response.text()}\neventConfig.historicalDemo = false;\nObject.assign(theme, ${JSON.stringify({ ...styled, homeLook: look })});` });
    });

    // The build writes the style's own values and fonts in its theme.css, and
    // none of the seeded style's. It links the style's own stylesheet as well.
    await page.addInitScript(([css, sheet]) => {
      new globalThis.MutationObserver((_, watcher) => {
        if (!globalThis.document.head) return;
        watcher.disconnect();
        globalThis.document.head.append(Object.assign(globalThis.document.createElement('style'), { textContent: css }));
        if (sheet) {
          const link = Object.assign(globalThis.document.createElement('link'), { rel: 'stylesheet', href: `/src/components/${sheet[1]}.css?direct` });
          link.dataset.siteLook = sheet[0];
          globalThis.document.head.append(link);
        }
      }).observe(globalThis.document, { childList: true, subtree: true });
    }, [`:root:root { ${UNSET} }\n${tokens.buildTokenCss({ ...savedTheme, ...styled }).replaceAll(':root', ':root:root')}`, OWN_SHEET[style] ? [style, OWN_SHEET[style]] : null]);

    // Tall enough that every section is on screen, so each one is measured.
    await page.setViewportSize({ width, height });
    await page.goto('/');
    const home = page.locator(`article[data-home-look="${look}"]`);
    await expect(home.locator('.home-day').first()).toBeVisible();
    await expect(home.locator('.logo-wall .site-card').first()).toBeVisible();
    await page.evaluate(() => globalThis.document.fonts.ready.then(() => null));
    await expect(page.locator('html')).toHaveAttribute('data-live-data', 'ready');
    await page.waitForTimeout(1000);
    const shift = await page.evaluate(() => globalThis.__shift);
    test.info().annotations.push({ type: 'load shift', description: String(shift) });
    expect(shift, 'load shift').toBeLessThan(0.005);

    // A fact's label is above its text; on a wide program it is before it.
    const [term, value] = await Promise.all(['dt', 'dd'].map((tag) => home.locator(`.info-cards ${tag}`).first().boundingBox()));
    if (style === 'playbill' && width > 390) expect(value.x).toBeGreaterThanOrEqual(term.x + term.width);
    else expect(value.y).toBeGreaterThanOrEqual(term.y + term.height);
    // "left" puts the figures beside the heading, and on a phone under it.
    const top = async (selector) => Math.round((await home.locator(selector).boundingBox()).y);
    const [heading, figures, days] = [await top('#event-days'), await top('.home-figures'), await top('.home-days')];
    if (look === 'centered' || ['gallery', 'mosaic'].includes(style)) expect(figures).toBeGreaterThan(days);
    else expect(figures).toBeLessThan(days);
    if (look === 'left' && width === 390) expect(figures).toBeGreaterThan(heading);
    // Each card has its whole edge, the first of a list too.
    const edges = await home.locator('.site-card').evaluateAll((cards) => cards.map((card) => globalThis.getComputedStyle(card).borderWidth));
    expect([...new Set(edges)]).toEqual(EDGES[style]);
    const more = home.getByRole('link', { name: /^Read more/ }).first();
    expect((await more.boundingBox()).height).toBeGreaterThanOrEqual(44);
    // The grounds reach the window's edges and make no sideways scroll.
    expect(await page.evaluate(() => { globalThis.scrollTo(500, 0); return globalThis.scrollX; })).toBe(0);
    if (width === 390) {
      // On a phone every card ends at the column's edge. In Mosaic the facts
      // are inside one tile, which is the element at the edge.
      const short = await page.evaluate(() => {
        const edge = globalThis.document.querySelector('.site-header-bar').getBoundingClientRect().right;
        return [...globalThis.document.querySelectorAll('[data-home-look] .site-card, .event-hero__label')]
          .map((card) => card.closest("[data-home-form='tiles'] .stage-row > section:has(.info-cards)") ?? card)
          .filter((card) => card.checkVisibility() && card.getBoundingClientRect().right < edge - 2)
          .map((card) => card.textContent.slice(0, 40));
      });
      expect(short).toEqual([]);
    }
    fs.mkdirSync(EVIDENCE, { recursive: true });
    const shot = (state) => page.screenshot({ path: path.join(EVIDENCE, `home-look-${look}-${style}-${width}-${state}.png`), animations: 'disabled' });
    await shot('light');
    await theme().set({ ...savedTheme, homeLook: look, mode: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
    await shot('dark');

    // A key date is a whole date: it wraps, and nothing cuts it off.
    await event().update({ milestones: [{ date: '2026-09-23', label: 'Registration closes' }, { date: '2026-12-01', label: 'Program published' }] });
    await expect(home.locator('.timeline time').first()).toHaveText('Wednesday, September 23, 2026');
    await shot('key-dates');

    if (width > 390) return;
    for (const [narrow, text] of [[320, '100%'], [390, '200%']]) {
      await page.setViewportSize({ width: narrow, height });
      await page.evaluate((size) => { globalThis.document.documentElement.style.fontSize = size; }, text);
      const beyond = await home.evaluate((root) => [...root.querySelectorAll('.page-section *, .timeline *')]
        .filter((node) => node.getBoundingClientRect().right > globalThis.innerWidth + 1 && !node.closest('.sr-only')).map((node) => node.className));
      expect(beyond, `${narrow}px at ${text}`).toEqual([]);
    }
    // At 200% text the only sponsor in a tier stacks its logo and its words too.
    const columns = await home.locator('.logo-wall').first().evaluate((wall) => {
      const card = [...wall.children].find((item) => item.querySelector(':scope > .logo-wall__mark'));
      if (!card) return null;
      wall.replaceChildren(card);
      return globalThis.getComputedStyle(card).gridTemplateColumns.split(' ').length;
    });
    expect(columns).toBe(1);
  });
}
