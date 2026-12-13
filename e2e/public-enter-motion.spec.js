import { test, expect } from '@playwright/test';

const FIXTURE = '/test-fixtures/public-enter/index.html';

async function observeEnters(page) {
  await page.addInitScript(() => {
    globalThis.enterCount = 0;
    globalThis.document.addEventListener('animationstart', (event) => {
      if (event.animationName !== 'motion-enter') return;
      // Hold the actual first frame so keyboard access and layout are
      // checked before the entrance can finish, even on a slow runner.
      event.target.getAnimations().forEach((animation) => { animation.pause(); animation.currentTime = 0; });
      if (globalThis.enterSelector && event.target.matches(globalThis.enterSelector)) globalThis.enterCount += 1;
    });
  });
}

async function opensTwice(page, trigger, selector, focus, companions = []) {
  const body = page.locator(selector);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.evaluate((value) => { globalThis.enterSelector = value; globalThis.enterCount = 0; }, selector);
    await trigger.press('Enter');
    await expect(body).toBeVisible();
    await expect.poll(() => page.evaluate(() => globalThis.enterCount)).toBe(1);
    await page.evaluate(() => globalThis.document.fonts.ready);
    const paused = await body.evaluate((element) => {
      const style = globalThis.getComputedStyle(element);
      const matrix = new globalThis.DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform);
      return { name: style.animationName, duration: style.animationDuration, height: element.offsetHeight, opacity: style.opacity,
        x: matrix.m41, y: matrix.m42,
        nextTop: element.nextElementSibling?.offsetTop ?? null,
        paused: element.getAnimations().some((animation) => animation.playState === 'paused') };
    });
    expect(paused.name).toBe('motion-enter');
    expect(paused.duration).toBe('0.16s');
    expect(paused.paused).toBe(true);
    expect(paused.opacity).toBe('0');
    expect(paused.x).toBe(0);
    expect(Math.abs(paused.y)).toBeLessThanOrEqual(8);
    for (const companion of companions) {
      expect(await page.locator(companion).evaluate((element) => {
        const style = globalThis.getComputedStyle(element);
        return { name: style.animationName, duration: style.animationDuration };
      })).toEqual({ name: 'motion-enter', duration: '0.16s' });
    }
    for (let tabs = 0; tabs < 12; tabs += 1) {
      await page.keyboard.press('Tab');
      if (await focus.evaluate((element) => element.ownerDocument.activeElement === element)) break;
    }
    await expect(focus).toBeFocused();
    const finished = await body.evaluate((element) => {
      element.getAnimations().forEach((animation) => animation.finish());
      const style = globalThis.getComputedStyle(element);
      return { height: element.offsetHeight, nextTop: element.nextElementSibling?.offsetTop ?? null, opacity: style.opacity,
        identity: style.transform === 'none' || new globalThis.DOMMatrixReadOnly(style.transform).isIdentity };
    });
    expect(finished).toEqual({ height: paused.height, nextTop: paused.nextTop, opacity: '1', identity: true });
    await trigger.press('Enter');
    await expect(body).toBeHidden();
  }
}

// A details disclosure animates its content slot (::details-content). That
// animation fires no animationstart and is not in getAnimations(), so a
// style rule holds it at its first frame instead. Nothing here reads
// animations while the disclosure is closed, because such a read makes
// Chromium update the closed content and hides an entrance that runs on the
// first open only.
const HOLD_SLOT = 'details[open]::details-content { animation-play-state: paused !important; }';
function readSlot(details, selector) {
  return details.evaluate((element, bodySelector) => new Promise((resolve) => {
    globalThis.requestAnimationFrame(() => {
      const slot = globalThis.getComputedStyle(element, '::details-content');
      const matrix = new globalThis.DOMMatrixReadOnly(slot.transform === 'none' ? undefined : slot.transform);
      const body = globalThis.document.querySelector(bodySelector);
      resolve({ name: slot.animationName, duration: slot.animationDuration, opacity: slot.opacity, transform: slot.transform,
        x: matrix.m41, y: matrix.m42, height: body.offsetHeight, nextTop: body.nextElementSibling?.offsetTop ?? null });
    });
  }), selector);
}

async function slotEntersTwice(page, trigger, selector, focus) {
  const body = page.locator(selector);
  const details = body.locator('xpath=ancestor-or-self::details[1]');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const hold = await page.addStyleTag({ content: HOLD_SLOT });
    await trigger.press('Enter');
    const first = await readSlot(details, selector);
    expect(first.name).toBe('motion-enter');
    expect(first.duration).toBe('0.16s');
    expect(first.opacity).toBe('0');
    expect(first.x).toBe(0);
    expect(first.y).toBe(8);
    // Keyboard access while the entrance holds its first frame.
    for (let tabs = 0; tabs < 12; tabs += 1) {
      await page.keyboard.press('Tab');
      if (await focus.evaluate((element) => element.ownerDocument.activeElement === element)) break;
    }
    await expect(focus).toBeFocused();
    expect((await readSlot(details, selector)).opacity).toBe('0');
    await hold.evaluate((element) => element.remove());
    await expect.poll(async () => {
      const { opacity, transform } = await readSlot(details, selector);
      return { opacity, transform };
    }).toEqual({ opacity: '1', transform: 'none' });
    const end = await readSlot(details, selector);
    expect({ height: end.height, nextTop: end.nextTop }).toEqual({ height: first.height, nextTop: first.nextTop });
    await trigger.press('Enter');
    await expect(body).toBeHidden();
  }
}

async function slotStill(details) {
  expect(await details.evaluate((element) => {
    const slot = globalThis.getComputedStyle(element, '::details-content');
    return { name: slot.animationName, opacity: slot.opacity, transform: slot.transform };
  })).toEqual({ name: 'none', opacity: '1', transform: 'none' });
}

test('real component bodies enter on every open, keep first-frame access and leave admin still', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await observeEnters(page);
  await page.goto(FIXTURE);
  await expect(page.getByRole('heading', { name: 'Public enter component fixture' })).toBeVisible();
  const calling = page.locator('#calling ul');
  expect(await calling.evaluate((element) => globalThis.getComputedStyle(element).animationName)).toBe('none');
  await page.locator('#calling button').press('Enter');
  for (const [id, selector, focus] of [
    ['account', '#account .site-account-menu__content', '#account nav a:first-of-type'],
    ['calendar', '#calendar ul', '#calendar ul button'],
    ['calling', '#calling ul', '#calling ul a'],
  ]) {
    await opensTwice(page, page.locator(`#${id}`).locator('summary, button').first(), selector, page.locator(focus).first());
  }
  for (const [id, selector, focus] of [
    ['faq', '#faq .rich-text', '#faq .rich-text a'],
    ['public-steps', '#public-steps ol', '#public-steps ol a:first-of-type'],
  ]) {
    await slotEntersTwice(page, page.locator(`#${id}`).locator('summary').first(), selector, page.locator(focus).first());
  }
  const admin = page.locator('#admin-steps');
  await admin.locator('summary').press('Enter');
  expect(await admin.locator('ol').evaluate((element) => ({ name: globalThis.getComputedStyle(element).animationName, animations: element.getAnimations().length })))
    .toEqual({ name: 'none', animations: 0 });
});

test('the real phone account sheet enters while its native focus is already usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await observeEnters(page);
  await page.goto(FIXTURE);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.evaluate(() => { globalThis.enterSelector = '.site-account-sheet'; globalThis.enterCount = 0; });
    await page.getByRole('button', { name: 'Account', exact: true }).press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Account', exact: true });
    await expect.poll(() => page.evaluate(() => globalThis.enterCount)).toBe(1);
    await expect(sheet.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
    expect(await sheet.evaluate((element) => globalThis.getComputedStyle(element).animationDuration)).toBe('0.16s');
    await sheet.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Account', exact: true })).toBeFocused();
  }
});

test('actual site Menu, More, filters and plain text enter without animating a route', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await observeEnters(page);
  await page.goto('/');
  await expect(page.locator('article[data-content-source="live"]')).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main', includeHidden: true });
  await opensTwice(page, page.getByRole('button', { name: 'Menu', exact: true }), '.site-header-nav > ul:not(.site-header-account-actions)', nav.locator('a').first(), ['.site-header-account-actions']);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(nav).toBeVisible();
  await opensTwice(page, nav.getByRole('button', { name: 'More', exact: true }), '.site-nav-more__links', nav.locator('.site-nav-more__links a').first());
  await page.evaluate(() => { globalThis.enterCount = 0; globalThis.enterSelector = '.motion-enter, .motion-disclosure > :not(summary), .stepper-list'; });
  await nav.locator('a[href="/schedule"]').press('Enter');
  await expect(page.locator('.session-block').first()).toBeVisible();
  expect(await page.evaluate(() => globalThis.enterCount)).toBe(0);
  // Nor does an open disclosure's content slot enter on the route change.
  expect(await page.evaluate(() => [...globalThis.document.querySelectorAll('main details[open]')]
    .map((element) => globalThis.getComputedStyle(element, '::details-content').opacity)
    .filter((opacity) => opacity !== '1'))).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await opensTwice(page, page.getByRole('button', { name: 'Filters', exact: true }), '.schedule-facets', page.locator('.schedule-facets input').first());
  await slotEntersTwice(page, page.getByText('Plain text schedule', { exact: true }), 'details.motion-disclosure > pre', page.getByRole('button', { name: 'Copy the schedule as text', exact: true }));
});

test('reduced motion leaves actual site menu and disclosure bodies instant', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('article[data-content-source="live"]')).toBeVisible();
  async function openStill(trigger, selector) {
    await trigger.press('Enter');
    const body = page.locator(selector);
    await expect(body).toBeVisible();
    expect(await body.evaluate((element) => {
      const style = globalThis.getComputedStyle(element);
      return { name: style.animationName, opacity: style.opacity, transform: style.transform };
    })).toEqual({ name: 'none', opacity: '1', transform: 'none' });
    expect(await page.evaluate(() => globalThis.document.getAnimations().length)).toBe(0);
    const details = body.locator('xpath=ancestor-or-self::details[1]');
    if (await details.count()) await slotStill(details);
    await trigger.press('Enter');
  }
  await openStill(page.getByRole('button', { name: 'Menu', exact: true }), '.site-header-nav > ul:not(.site-header-account-actions)');
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStill(page.getByRole('button', { name: 'More', exact: true }), '.site-nav-more__links');
  await page.getByRole('navigation', { name: 'Main' }).locator('a[href="/schedule"]').press('Enter');
  await expect(page.locator('.session-block').first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await openStill(page.getByRole('button', { name: 'Filters', exact: true }), '.schedule-facets');
  await openStill(page.getByText('Plain text schedule', { exact: true }), 'details.motion-disclosure > pre');
});

test('reduced motion opens the component bodies at their end state with no animations', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(FIXTURE);
  for (const id of ['account', 'calendar', 'faq', 'public-steps', 'admin-steps']) {
    await page.locator(`#${id}`).locator('summary, button').first().press('Enter');
  }
  await page.locator('#calling button').press('Enter');
  await page.locator('#calling button').press('Enter');
  expect(await page.evaluate(() => globalThis.document.getAnimations().length)).toBe(0);
  const states = await page.locator('#account .site-account-menu__content, #calendar ul, #calling ul, #faq .rich-text, .stepper-list').evaluateAll((elements) => elements.map((element) => {
    const style = globalThis.getComputedStyle(element);
    return { opacity: style.opacity, transform: style.transform, name: style.animationName };
  }));
  expect(states).toHaveLength(6);
  expect(states.every((state) => state.opacity === '1' && state.transform === 'none' && state.name === 'none')).toBe(true);
  for (const id of ['faq', 'public-steps']) await slotStill(page.locator(`#${id} details`).first());
});
