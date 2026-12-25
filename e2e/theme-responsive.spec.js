// Responsive theme proof and mobile admin regressions (issue #316).
//
// The proof must own a real browsing context. A fixed-width element cannot
// activate viewport media queries, and a scoped variable block cannot reset
// color inherited from the surrounding admin. These checks run in Chromium
// because jsdom does not implement iframe viewport geometry or CSS layout.
/* global document, getComputedStyle */
import { test, expect } from './fixtures.mjs';
import { ADMIN_EMAIL, adminDb, signIn, openAdminGroups } from './helpers.mjs';

const THEMES = ['civic', 'newsroom', 'broadsheet', 'atlas', 'field-guide', 'zine'];

function rgbFromChannels(channels) {
  const values = channels.trim().split(/\s+/).map(Number);
  return `rgb(${values.join(', ')})`;
}

function contrastRatio(foreground, background) {
  const luminance = (color) => {
    const channels = color.match(/[\d.]+/g).slice(0, 3).map(Number);
    const linear = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

async function openPhoneProof(page) {
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/branding');
  await expect(page.getByRole('heading', { level: 1, name: 'Branding' })).toBeVisible();
  // The editor first paints from the committed snapshot, then adopts the
  // live config/theme document. Measure only after that adoption so the
  // candidate and the public page are the same saved document.
  await expect(page.getByLabel('Site style')).toHaveValue('civic');
  await page.getByRole('button', { name: 'Page style', exact: true }).click();
  await expect(page.getByLabel('Site style')).toBeVisible();
  await page.getByRole('button', { name: 'Phone', exact: true }).click();
  const iframe = page.locator('iframe[title="Home preview, light mode, 390px wide"]');
  await expect(iframe).toBeVisible();
  return iframe;
}

test('phone public Menu supports repeated Escape and closes after navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('article[data-content-source="live"]')).toBeVisible();

  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const nav = page.getByRole('navigation', { name: 'Main', includeHidden: true });
  const scheduleLink = nav.locator('a[href="/schedule"]');
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(nav).toBeHidden();
  await expect(menu).toHaveAttribute('aria-controls', await nav.getAttribute('id'));

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await menu.press('Enter');
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(nav).toBeVisible();
    await scheduleLink.press('Escape');
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(nav).toBeHidden();
  }

  await menu.press('Enter');
  await scheduleLink.press('Enter');
  await expect(page).toHaveURL(/\/schedule$/);
  await expect(page.locator('.session-block').first()).toBeVisible();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(nav).toBeHidden();

  // Searching and clearing remain available without revealing the facets.
  const search = page.getByRole('searchbox', { name: 'Search this day', exact: true });
  const filters = page.getByRole('button', { name: 'Filters', exact: true });
  await expect(search).toBeVisible();
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.schedule-facets')).toBeHidden();
  await search.fill('e2e-no-session-match-398399');
  await expect(page.getByText(/No sessions on .+ match “e2e-no-session-match-398399”/)).toBeVisible();
  await expect(page.locator('.session-block')).toHaveCount(0);
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(page.locator('.session-block').first()).toBeVisible();
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.schedule-facets')).toBeHidden();
});

test('phone proof uses its own viewport and public inheritance for every theme and mode', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  let iframe = await openPhoneProof(page);
  const renderedContrast = [];

  for (const theme of THEMES) {
    await page.getByLabel('Site style').selectOption(theme);
    for (const mode of ['light', 'dark']) {
      await page.getByLabel('Mode', { exact: true }).selectOption(mode);
      iframe = page.locator(
        `iframe[title="Home preview, ${mode} mode, 390px wide"]`,
      );
      await expect(iframe).toBeVisible();
      const frame = page.frameLocator(`iframe[title="Home preview, ${mode} mode, 390px wide"]`);
      await expect(frame.locator('.event-hero__title')).toBeVisible();

      const metrics = await iframe.evaluate((element) => {
        const view = element.contentWindow;
        const doc = element.contentDocument;
        const rootStyle = view.getComputedStyle(doc.documentElement);
        const surface = doc.querySelector('.page-surface');
        return {
          innerWidth: view.innerWidth,
          clientWidth: doc.documentElement.getBoundingClientRect().width,
          scrollWidth: doc.documentElement.scrollWidth,
          theme: doc.documentElement.dataset.theme,
          mode: doc.documentElement.dataset.mode,
          surfaceColor: view.getComputedStyle(surface).color,
          surfaceBackground: view.getComputedStyle(surface).backgroundColor,
          primaryChannels: rootStyle.getPropertyValue('--color-text-primary-rgb'),
          titleSize: Number.parseFloat(
            view.getComputedStyle(doc.querySelector('.event-hero__title')).fontSize,
          ),
        };
      });

      expect(metrics.innerWidth).toBe(390);
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
      expect(metrics.theme).toBe(theme);
      expect(metrics.mode).toBe(mode);
      expect(metrics.surfaceColor).toBe(rgbFromChannels(metrics.primaryChannels));
      expect(metrics.titleSize).toBeLessThanOrEqual(54);
      const ratio = contrastRatio(metrics.surfaceColor, metrics.surfaceBackground);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      renderedContrast.push({
        theme,
        mode,
        foreground: metrics.surfaceColor,
        background: metrics.surfaceBackground,
        ratio: Number(ratio.toFixed(2)),
      });

      // The long title and dense schedule are the preview's two hostile
      // fixtures. Exercise both while every theme/mode pair is active so a
      // preset cannot pass on the short demo copy alone.
      await page.getByRole('checkbox', { name: 'Stress test' }).check();
      const stressedHome = page.frameLocator(
        `iframe[title="Home preview, ${mode} mode, 390px wide"]`,
      );
      await expect(stressedHome.locator('.event-hero__title')).toContainText(
        'The Fifteenth Annual Regional Convening',
      );
      expect(await iframe.evaluate((element) => ({
        clientWidth: element.contentDocument.documentElement.getBoundingClientRect().width,
        scrollWidth: element.contentDocument.documentElement.scrollWidth,
      }))).toEqual({ clientWidth: 390, scrollWidth: 390 });

      await page.getByLabel('Page', { exact: true }).selectOption('schedule');
      const stressedSchedule = page.frameLocator(
        `iframe[title="Schedule preview, ${mode} mode, 390px wide"]`,
      );
      await expect(stressedSchedule.locator('header').first()).toContainText(
        'The Fifteenth Annual Regional Convening',
      );
      await expect(stressedSchedule.locator('main h1')).toBeVisible();
      await expect(stressedSchedule.locator('.schedule-dateline')).toBeVisible();
      await expect(stressedSchedule.locator('.event-hero__copy')).toHaveCount(0);
      await expect(stressedSchedule.locator('.session-block')).toHaveCount(28);
      const filters = stressedSchedule.getByRole('button', { name: 'Filters', exact: true });
      await expect(stressedSchedule.getByRole('searchbox', { name: 'Search this day', exact: true })).toBeVisible();
      await expect(filters).toHaveAttribute('aria-expanded', 'false');
      await expect(stressedSchedule.locator('.schedule-facets')).toBeHidden();
      await expect(filters).toBeVisible();
      expect((await filters.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await filters.press('Enter');
      await expect(filters).toHaveAttribute('aria-expanded', 'true');
      await expect(stressedSchedule.getByText('Format', { exact: true })).toBeVisible();
      const stressedScheduleFrame = page.locator(
        `iframe[title="Schedule preview, ${mode} mode, 390px wide"]`,
      );
      expect(await stressedScheduleFrame.evaluate((element) => ({
        clientWidth: element.contentDocument.documentElement.getBoundingClientRect().width,
        scrollWidth: element.contentDocument.documentElement.scrollWidth,
      }))).toEqual({ clientWidth: 390, scrollWidth: 390 });

      await page.getByLabel('Page', { exact: true }).selectOption('home');
      await page.getByRole('checkbox', { name: 'Stress test' }).uncheck();
    }
  }

  await testInfo.attach('rendered-phone-preview-contrast.json', {
    body: Buffer.from(`${JSON.stringify(renderedContrast, null, 2)}\n`),
    contentType: 'application/json',
  });
});

test('phone proof matches the public phone geometry and uses the narrow Schedule view', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const iframe = await openPhoneProof(page);
  const previewMetrics = await iframe.evaluate((element) => {
    const view = element.contentWindow;
    const doc = element.contentDocument;
    const title = doc.querySelector('.event-hero__title');
    return {
      titleWidth: title.getBoundingClientRect().width,
      titleSize: view.getComputedStyle(title).fontSize,
      titleFamily: view.getComputedStyle(title).fontFamily,
      titleLineHeight: view.getComputedStyle(title).lineHeight,
      titleColor: view.getComputedStyle(title).color,
      clientWidth: doc.documentElement.getBoundingClientRect().width,
      scrollWidth: doc.documentElement.scrollWidth,
    };
  });

  const publicContext = await browser.newContext({ viewport: { width: 390, height: 606 } });
  try {
    const publicPage = await publicContext.newPage();
    await publicPage.goto('/');
    await expect(publicPage.locator('html')).toHaveAttribute('data-theme', 'civic');
    await expect(publicPage.locator('.event-hero__title')).toBeVisible();
    const publicMetrics = await publicPage.evaluate(() => {
      const title = document.querySelector('.event-hero__title');
      return {
        titleWidth: title.getBoundingClientRect().width,
        titleSize: getComputedStyle(title).fontSize,
        titleFamily: getComputedStyle(title).fontFamily,
        titleLineHeight: getComputedStyle(title).lineHeight,
        titleColor: getComputedStyle(title).color,
        clientWidth: document.documentElement.getBoundingClientRect().width,
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
    expect(previewMetrics).toEqual(publicMetrics);

    await publicPage.goto('/schedule');
    await expect(publicPage.locator('.session-block').first()).toBeVisible();
    await expect(publicPage.getByRole('searchbox', { name: 'Search this day', exact: true })).toBeVisible();
    await expect(publicPage.getByRole('button', { name: 'Filters', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await expect(publicPage.locator('.schedule-facets')).toBeHidden();
    const firstPublicSession = await publicPage.locator('.session-block').first().evaluate(
      (element) => ({
        top: element.getBoundingClientRect().top,
        viewportHeight: element.ownerDocument.defaultView.innerHeight,
      }),
    );
    expect(firstPublicSession.viewportHeight).toBe(606);
    expect(firstPublicSession.top).toBeLessThan(firstPublicSession.viewportHeight);
  } finally {
    await publicContext.close();
  }

  await page.getByRole('button', { name: 'Actual size' }).click();
  expect(await iframe.evaluate((element) => element.contentWindow.innerWidth)).toBe(390);
  await page.getByLabel('Mode', { exact: true }).selectOption('compare');
  for (const mode of ['light', 'dark']) {
    const compared = page.locator(`iframe[title="Home preview, ${mode} mode, 390px wide"]`);
    await expect(compared).toBeVisible();
    expect(await compared.evaluate((element) => ({
      innerWidth: element.contentWindow.innerWidth,
      clientWidth: element.contentDocument.documentElement.getBoundingClientRect().width,
      scrollWidth: element.contentDocument.documentElement.scrollWidth,
    }))).toEqual({ innerWidth: 390, clientWidth: 390, scrollWidth: 390 });
  }
  await page.getByLabel('Mode', { exact: true }).selectOption('light');

  await page.getByLabel('Site style').selectOption('newsroom');
  await page.getByLabel('Page', { exact: true }).selectOption('schedule');
  const scheduleFrame = page.frameLocator(
    'iframe[title="Schedule preview, light mode, 390px wide"]',
  );
  await expect(scheduleFrame.locator('.schedule-screen')).toBeVisible();
  await expect(scheduleFrame.locator('.schedule-grid')).toHaveCount(0);
  await expect(scheduleFrame.locator('main h1')).toBeVisible();
  await expect(scheduleFrame.locator('.schedule-dateline')).toBeVisible();
  await expect(scheduleFrame.locator('.event-hero')).toHaveCount(0);
  await expect(scheduleFrame.getByRole('searchbox', { name: 'Search this day', exact: true })).toBeVisible();
  await expect(scheduleFrame.getByRole('button', { name: 'Filters', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(scheduleFrame.locator('.schedule-facets')).toBeHidden();
  const firstSession = await scheduleFrame.locator('.session-block').first().evaluate(
    (element) => ({
      top: element.getBoundingClientRect().top,
      viewportHeight: element.ownerDocument.defaultView.innerHeight,
    }),
  );
  expect(firstSession.top).toBeLessThan(firstSession.viewportHeight);
});

test('a light proof keeps public inheritance inside a dark admin', async ({ page }) => {
  test.setTimeout(90_000);
  const themeRef = adminDb().doc('config/theme');
  const snapshot = await themeRef.get();
  const saved = snapshot.exists ? snapshot.data() : null;
  try {
    await themeRef.set({ ...saved, mode: 'dark' });
    await signIn(page, ADMIN_EMAIL);
    await page.goto('/admin/branding');
    await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
    await page.getByRole('button', { name: 'Phone', exact: true }).click();
    await page.getByLabel('Mode', { exact: true }).selectOption('light');

    const iframe = page.locator('iframe[title="Home preview, light mode, 390px wide"]');
    await expect(iframe).toBeVisible();
    const preview = await iframe.evaluate((element) => {
      const view = element.contentWindow;
      const doc = element.contentDocument;
      const surface = doc.querySelector('.page-surface');
      const rootStyle = view.getComputedStyle(doc.documentElement);
      return {
        mode: doc.documentElement.dataset.mode,
        color: view.getComputedStyle(surface).color,
        background: view.getComputedStyle(surface).backgroundColor,
        primaryChannels: rootStyle.getPropertyValue('--color-text-primary-rgb'),
      };
    });
    const adminColor = await page.locator('.admin-room').evaluate((element) => getComputedStyle(element).color);

    expect(preview.mode).toBe('light');
    expect(preview.color).toBe(rgbFromChannels(preview.primaryChannels));
    expect(preview.color).not.toBe(adminColor);
    expect(contrastRatio(preview.color, preview.background)).toBeGreaterThanOrEqual(4.5);
  } finally {
    if (saved) await themeRef.set(saved);
    else await themeRef.delete();
  }
});

test('phone admin uses a compact bar and full-width sheet on every page', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 412, height: 844 });
  await signIn(page, ADMIN_EMAIL);
  await page.goto('/admin/branding');
  await expect(page.getByRole('heading', { level: 1, name: 'Branding' })).toBeVisible();

  const docket = page.locator('.admin-mobile-docket');
  const summary = docket.locator('.admin-mobile-docket__toggle');
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#admin-docket')).toHaveCount(0);
  await expect(page.locator('.admin-rail')).toContainText('E2E Summit');
  await expect(summary).toContainText('Branding');
  await expect(summary).toHaveAccessibleName(/, open menu$/);
  await expect(summary.locator('svg')).toBeVisible();

  await summary.click();
  await expect(summary).toHaveAttribute('aria-expanded', 'true');
  // Only the current page's group opens by itself (issue #477).
  await expect(docket.getByRole('button', { name: 'Settings', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(docket.getByRole('button', { name: 'Program', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await openAdminGroups(page);
  const links = docket.getByRole('navigation', { name: 'Admin sections' }).getByRole('link');
  // AdminLayout.test.jsx pins the same number of visible destinations.
  await expect(links).toHaveCount(36);
  await expect(docket.getByRole('link', { name: 'Session pitches', exact: true })).toBeVisible();
  await expect(docket.getByText(ADMIN_EMAIL)).toBeVisible();
  await expect(docket.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.locator('#admin-content')).toHaveAttribute('inert', '');
  const pageScroll = await page.evaluate(() => document.defaultView.scrollY);
  await summary.press('PageDown');
  await expect.poll(() => page.evaluate(() => document.defaultView.scrollY)).toBe(pageScroll);

  const drawerEvidence = await page.evaluate(() => {
    const sheetElement = document.querySelector('.admin-mobile-docket__content');
    const navLinks = [...sheetElement.querySelectorAll('nav a')];
    const box = sheetElement.getBoundingClientRect();
    return {
      position: getComputedStyle(sheetElement).position,
      top: box.top,
      bottom: box.bottom,
      viewportHeight: document.defaultView.innerHeight,
      groupLabels: [...sheetElement.querySelectorAll('.admin-folio')].map((label) => label.textContent),
      rows: navLinks.map((link) => ({
        label: link.textContent.trim(),
        href: link.getAttribute('href'),
        height: link.getBoundingClientRect().height,
        width: link.getBoundingClientRect().width,
        parentWidth: link.parentElement.getBoundingClientRect().width,
      })),
    };
  });
  expect(drawerEvidence.position).toBe('fixed');
  expect(drawerEvidence.top).toBe(56);
  expect(drawerEvidence.bottom).toBe(drawerEvidence.viewportHeight);
  expect(drawerEvidence.groupLabels).toEqual([
    'Content',
    'Program',
    'Registration and tickets',
    'Communications',
    'Operations',
    'Settings',
  ]);
  for (const row of drawerEvidence.rows) {
    expect(row.height, row.label).toBeGreaterThanOrEqual(44);
    expect(row.width, row.label).toBe(row.parentWidth);
  }
  await testInfo.attach('phone-admin-drawer.json', {
    body: Buffer.from(`${JSON.stringify(drawerEvidence, null, 2)}\n`),
    contentType: 'application/json',
  });

  // The page's own name, without the "New" mark beside What's new.
  const destinations = await links.evaluateAll((elements) => elements.map((link) => ({
    label: link.textContent.replace(link.querySelector('.admin-unread-mark')?.textContent ?? '', '').trim(),
    href: link.getAttribute('href'),
  })));
  await docket.getByRole('button', { name: 'Take the tour' }).click();
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#admin-content')).not.toHaveAttribute('inert', '');
  const tour = page.getByRole('complementary', { name: 'Admin tour' });
  await expect(tour).toBeVisible();
  await expect(tour.getByRole('heading', { name: 'Welcome to the admin panel' })).toBeFocused();
  await tour.getByRole('button', { name: 'End tour' }).click();

  await summary.click();
  const overviewLink = docket.getByRole('link', { name: 'Overview', exact: true });
  await overviewLink.focus();
  await overviewLink.press('Enter');
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await expect(summary).toBeFocused();

  const pageEvidence = [];
  for (const destination of destinations) {
    await page.goto(destination.href);
    await expect(page.locator('.admin-room')).toBeVisible();
    const routeToggle = page.locator('.admin-mobile-docket__toggle');
    await expect(routeToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(routeToggle.locator('[title]')).toHaveAttribute('title', destination.label);
    const metrics = await page.evaluate(() => {
      const railBox = document.querySelector('.admin-rail').getBoundingClientRect();
      const mainBox = document.querySelector('#admin-content').getBoundingClientRect();
      return {
        railHeight: railBox.height,
        mainTop: mainBox.top,
        clientWidth: document.documentElement.getBoundingClientRect().width,
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
    expect(metrics.railHeight, destination.label).toBe(56);
    expect(metrics.mainTop, destination.label).toBe(56);
    expect(metrics.scrollWidth, destination.label).toBe(metrics.clientWidth);
    pageEvidence.push({ ...destination, ...metrics });
  }
  await testInfo.attach('phone-admin-pages.json', {
    body: Buffer.from(`${JSON.stringify(pageEvidence, null, 2)}\n`),
    contentType: 'application/json',
  });

  await page.goto('/admin/branding');
  await expect(page.getByRole('heading', { level: 1, name: 'Branding' })).toBeVisible();
  const populatedBrandColor = `#${[18, 52, 86]
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')}`;
  // The brand colour sits in Page style, under the site style (#1192).
  await page.getByRole('button', { name: 'Page style', exact: true }).click();
  await page.getByLabel('Main brand color').fill(populatedBrandColor);
  await expect(page.getByLabel('Main brand color picker')).toBeVisible();
  await page.getByRole('button', { name: 'Identity', exact: true }).click();
  // A picker names its file and keeps the typed address one press away.
  for (const [label, address] of [
    ['Primary logo', 'branding/a-populated-logo-path-with-a-long-unbroken-file-name-for-phone-width.svg'],
    ['Square icon', 'branding/a-populated-square-icon-path-with-a-long-unbroken-file-name.png'],
  ]) {
    await page.getByLabel(label, { exact: true }).locator('../..').getByRole('button', { name: 'Type a file address' }).click();
    await page.getByRole('textbox', { name: label }).fill(address);
  }
  // Each task owns a separate view. Check the populated identity fields as
  // well as the advanced controls, rather than measuring them while hidden.
  for (const task of ['Identity', 'Page style', 'Workspace', 'Advanced']) {
    const taskButton = page.getByRole('button', { name: task, exact: true });
    await taskButton.click();
    await expect(taskButton).toHaveAttribute('aria-pressed', 'true');
    const measurements = await page.evaluate(() => {
      const visibleControls = [...document.querySelectorAll('input, select, button')]
        .filter((element) => element.getClientRects().length > 0);
      return {
        clientWidth: document.documentElement.getBoundingClientRect().width,
        scrollWidth: document.documentElement.scrollWidth,
        railHeight: document.querySelector('.admin-rail').getBoundingClientRect().height,
        jobPosition: getComputedStyle(document.querySelector('.admin-job-line')).position,
        actionPadding: Number.parseFloat(
          getComputedStyle(document.querySelector('.admin-job-line__actions > *')).paddingLeft,
        ),
        controlsInside: visibleControls.every((element) => {
          const box = element.getBoundingClientRect();
          return box.left >= 0 && box.right <= document.documentElement.getBoundingClientRect().width;
        }),
      };
    });

    expect(measurements.scrollWidth, task).toBe(measurements.clientWidth);
    expect(measurements.railHeight, task).toBe(56);
    expect(measurements.jobPosition, task).toBe('static');
    expect(measurements.actionPadding, task).toBe(8);
    expect(measurements.controlsInside, task).toBe(true);
  }
});
