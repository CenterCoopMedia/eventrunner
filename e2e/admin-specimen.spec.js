// Hosted acceptance for the Admin specimen. The before view uses the PR base's
// shared presentation inside the same synthetic specimen. The owners are shared
// with the real pages; no authenticated page or provider is mounted here.
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test, expect } from './fixtures.mjs';
import { PORTS } from './helpers.mjs';

const ROOT = process.cwd();
const COMPONENTS = path.join(ROOT, 'apps/web/src/admin/components');
const EVIDENCE = path.join(ROOT, 'test-results/admin-visual-evidence');
const FAMILIES = ['materials', 'queue', 'figures', 'email', 'versions', 'pending', 'access', 'invoices', 'rich-text', 'form-kit', 'record-list', 'feedback'];
const BASE_OWNERS = ['adminChrome.jsx', 'AdminTableScroll.jsx', 'AdminAccessList.jsx', 'EmailLogTable.jsx', 'VersionEntry.jsx'];
const loadedBaseOwners = new Set();
let server;
let beforeOrigin;
let base;
const unexpectedRequests = new WeakMap();

/** The names a module source exports, read from its export statements. */
function exportNames(source) {
  const names = new Set();
  if (/export\s+default\b/.test(source)) names.add('default');
  for (const [, name] of source.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([\w$]+)/g)) names.add(name);
  for (const [, list] of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of list.split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name);
    }
  }
  return names;
}

/**
 * The names the web source imports from each owner file, keyed by its path.
 * Only these must exist in the base's owners for the before view to mount.
 */
async function importedNames(ownerFiles) {
  const owners = [...ownerFiles];
  const wanted = new Map(owners.map((file) => [file.replace(/\.jsx?$/, ''), new Set()]));
  const files = (await fs.readdir(path.join(ROOT, 'apps/web/src'), { recursive: true }))
    .filter((file) => /\.jsx?$/.test(file) && !/\.test\.jsx?$/.test(file));
  for (const file of files) {
    const full = path.join(ROOT, 'apps/web/src', file);
    const source = await fs.readFile(full, 'utf8');
    for (const [, clause, from] of source.matchAll(/(?:import|export)\s+([^;]*?)\s+from\s+['"](\.[^'"]+)['"]/g)) {
      const names = wanted.get(path.resolve(path.dirname(full), from).replace(/\.jsx?$/, ''));
      if (!names) continue;
      const [first, list] = clause.split('{');
      if (/^[\w$]+/.test(first.trim()) && !clause.startsWith('{')) names.add('default');
      for (const part of (list ?? '').split('}')[0].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0];
        if (name) names.add(name);
      }
    }
  }
  return new Map(owners.map((file) => [file, wanted.get(file.replace(/\.jsx?$/, ''))]));
}

// What the evidence compares; PR only when the run has no before view.
const COMPARISON = () => (base
  ? 'Base shared presentation and PR shared presentation in the same synthetic specimen'
  : 'PR shared presentation only; no before view');

test.use({ timezoneId: 'UTC' });
test.beforeAll(async () => {
  const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(await fs.readFile(process.env.GITHUB_EVENT_PATH, 'utf8')) : null;
  base = event?.pull_request?.base?.sha;
  const baseline = base ? new Map(BASE_OWNERS.map((file) => [path.join(COMPONENTS, file),
    execFileSync('git', ['show', `${base}:apps/web/src/admin/components/${file}`], { encoding: 'utf8' })])) : new Map();
  // A base whose owners lack a name the web source imports from them predates
  // this specimen (the redesign's own PR into main), so its presentation
  // cannot mount here; the run then has no before view, as a local run has
  // none, and its evidence says it compares nothing.
  const missing = [];
  const imported = await importedNames(baseline.keys());
  for (const [file, source] of baseline) {
    const have = exportNames(source);
    for (const name of imported.get(file)) if (!have.has(name)) missing.push(`${path.basename(file)} ${name}`);
  }
  if (missing.length > 0) {
    test.info().annotations.push({ type: 'no before view', description: `the base lacks ${missing.join(', ')}` });
    base = undefined;
  }
  if (base) {
    // The before server gets the app server's client config (VITE_*), which
    // playwright.config.js gives only to that server's process. Without it, a
    // specimen example whose imports start Firebase fails on an empty API key.
    Object.assign(process.env, test.info().config.webServer?.env);
    const { createServer } = await import('vite');
    const { default: tailwindcss } = await import('tailwindcss');
    const { default: autoprefixer } = await import('autoprefixer');
    const { default: tailwind } = await import('../apps/web/tailwind.config.js');
    const { default: configureWeb } = await import('../apps/web/vite.config.js');
    const webConfig = configureWeb({ command: 'serve', mode: 'development', isSsrBuild: false });
    server = await createServer({ ...webConfig, configFile: false, root: path.join(ROOT, 'apps/web'), base: '/',
      plugins: [{ name: 'admin-specimen-base-presentation', enforce: 'pre', resolveId(from, importer) {
        // A base owner can import a module this PR deletes: that one comes from the base too.
        // Vite asks again by its address, so a file already taken resolves to itself.
        const taken = [from, path.join(ROOT, 'apps/web', from)].find((file) => baseline.has(file.split('?')[0]));
        if (taken) return taken;
        const owner = importer?.split('?')[0];
        if (!from.startsWith('.') || !baseline.has(owner)) return null;
        const file = path.resolve(path.dirname(owner), from);
        if (existsSync(file)) return null;
        if (!baseline.has(file)) baseline.set(file, execFileSync('git', ['show', `${base}:${path.relative(ROOT, file)}`], { encoding: 'utf8' }));
        return file;
      }, load(id) {
        const file = id.split('?')[0];
        const source = baseline.get(file);
        if (BASE_OWNERS.includes(path.basename(file)) && source !== undefined) loadedBaseOwners.add(path.basename(file));
        return source ?? null;
      } }, ...webConfig.plugins],
      css: { postcss: { plugins: [tailwindcss({ ...tailwind,
        content: [path.join(ROOT, 'apps/web/index.html'), path.join(ROOT, 'apps/web/src/**/*.{js,jsx}'), `!${path.join(ROOT, 'apps/web/src/**/*.test.{js,jsx}')}`],
      }), autoprefixer()] } },
      optimizeDeps: webConfig.optimizeDeps,
      // Its own dependency cache. The default cache under apps/web is the one
      // the main dev server is serving; re-optimizing it here rewrites the
      // shared chunks, and a dependency a later test loads for the first time
      // (firebase/firestore/lite) then registers with a second Firebase app copy.
      cacheDir: path.join(ROOT, 'apps/web/node_modules/.vite-admin-specimen'),
      server: { ...webConfig.server, host: '127.0.0.1', port: 0, strictPort: false },
    });
    await server.listen();
    beforeOrigin = `http://127.0.0.1:${server.httpServer.address().port}`;
  }
  await fs.mkdir(EVIDENCE, { recursive: true });
});
test.afterAll(async () => { await server?.close(); });
test.afterEach(async ({ page }) => { expect(unexpectedRequests.get(page) ?? []).toEqual([]); });

async function openSpecimen(page, url) {
  if (!unexpectedRequests.has(page)) {
    const unexpected = [];
    unexpectedRequests.set(page, unexpected);
    const allowed = new Set([new URL(test.info().project.use.baseURL).origin, ...(beforeOrigin ? [beforeOrigin] : [])]);
    await page.route('**/*', (route) => {
      const request = route.request();
      const target = new URL(request.url());
      if (!allowed.has(target.origin) || request.method() !== 'GET' || target.pathname.startsWith('/api/')
        || /\/(?:google\.firestore|identitytoolkit|v1\/projects)/.test(target.href) || target.port === String(PORTS.functions)) {
        unexpected.push(`${request.method()} ${target.origin}${target.pathname}`);
        return route.abort();
      }
      return route.continue();
    });
  }
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1, name: 'Admin devices' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Example introduction' })).toBeVisible();
  await page.evaluate(() => globalThis.document.fonts.ready);
  expect(await page.locator('main').ariaSnapshot()).toContain('Admin devices');
}

for (const width of [1440, 390]) {
  for (const mode of ['light', 'dark']) {
    test(`all Admin families at ${width} in ${mode}`, async ({ page, baseURL }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const metrics = [];
      for (const source of beforeOrigin ? ['before', 'after'] : ['after']) {
        const origin = source === 'before' ? beforeOrigin : baseURL;
        await openSpecimen(page, `${origin}/specimen/admin?mode=${mode}`);
        for (const id of FAMILIES) await expect(page.locator(`[data-admin-specimen="${id}"]`)).toBeVisible();
        await expect(page.locator('meta[name="robots"][data-specimen="true"]')).toHaveAttribute('content', 'noindex');
        const measurement = await page.locator('main').evaluate((main) => {
          const live = main.querySelector('[data-record-state="live"]');
          const draft = main.querySelector('[data-record-state="draft"]');
          const dirty = main.querySelector('[data-record-state="dirty"]');
          const header = main.querySelector('.admin-job-line');
          // The page's sentence sits in the header's status line; a build from
          // before the page anatomy set it after the header.
          const description = header.querySelector('.admin-job-line__status p') ?? header.nextElementSibling;
          const style = (node) => globalThis.getComputedStyle(node);
          const bounds = (node) => {
            const rect = node.getBoundingClientRect();
            return { width: rect.width, right: rect.right, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
          };
          const escapesViewport = (node) => {
            if (node.getBoundingClientRect().right <= globalThis.innerWidth) return false;
            for (let ancestor = node.parentElement; ancestor && ancestor !== main; ancestor = ancestor.parentElement) {
              if (['auto', 'scroll', 'hidden', 'clip'].includes(style(ancestor).overflowX)
                && (style(node).position !== 'absolute' || ancestor.contains(node.offsetParent))) return false;
            }
            return true;
          };
          return {
            mode: globalThis.document.documentElement.dataset.mode,
            viewport: globalThis.innerWidth, scrollWidth: globalThis.document.documentElement.scrollWidth,
            liveWeight: style(live).fontWeight, draftWeight: style(draft).fontWeight, dirtyWeight: style(dirty).fontWeight,
            descriptionWrap: style(description).textWrapStyle,
            font: style(main).fontFamily, dataFont: style(main.querySelector('.font-admin-data')).fontFamily,
            descriptionHeight: description.getBoundingClientRect().height,
            descriptionWidth: description.getBoundingClientRect().width,
            families: [...main.querySelectorAll('[data-admin-specimen]')].map((node) => ({ family: node.dataset.adminSpecimen, ...bounds(node) })),
            overflow: [...globalThis.document.querySelectorAll('body *')].filter(escapesViewport).slice(0, 20).map((node) => ({
              family: node.closest('[data-admin-specimen]')?.dataset.adminSpecimen ?? 'document',
              element: node.tagName, className: node.getAttribute('class'), ...bounds(node),
            })),
          };
        });
        metrics.push({ source, ...measurement });
        await fs.writeFile(path.join(EVIDENCE, `admin-specimen--${mode}--${width}.json`), JSON.stringify({
          base, baseOwners: BASE_OWNERS, comparison: COMPARISON(), width, mode, metrics,
        }, null, 2));
        await page.screenshot({ path: path.join(EVIDENCE, `admin-specimen--${source}--${mode}--${width}.png`), fullPage: true, animations: 'disabled' });
        if (source === 'before') {
          expect([...loadedBaseOwners].sort()).toEqual([...BASE_OWNERS].sort());
          continue;
        }
        expect(measurement.mode).toBe(mode);
        expect(measurement.liveWeight).toBe('400');
        expect(measurement.draftWeight).toBe('600');
        expect(measurement.dirtyWeight).toBe('600');
        expect(measurement.descriptionWrap).toBe('pretty');
        expect(measurement.font).toContain('Source Sans 3');
        expect(measurement.dataFont).toContain('IBM Plex Mono');
        expect(measurement.scrollWidth).toBeLessThanOrEqual(width);
        for (const id of FAMILIES) {
          await page.locator(`[data-admin-specimen="${id}"]`).screenshot({ path: path.join(EVIDENCE, `admin-specimen--${mode}--${width}--${id}.png`), animations: 'disabled' });
        }
        await page.getByRole('button', { name: 'Show short description' }).click();
        await expect(page.getByText('Real Admin devices with synthetic data and local example actions.')).toBeVisible();
        if (width === 390) {
          // The invoice list stacks as cards at 390, so it has nothing to
          // scroll sideways; it must fit the page instead.
          const invoices = page.getByRole('list', { name: 'Invoices, newest first', exact: true });
          await expect(invoices).toBeVisible();
          expect(await invoices.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
          expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        }
      }
      const evidence = JSON.stringify({ base, baseOwners: BASE_OWNERS, comparison: COMPARISON(), width, mode, metrics }, null, 2);
      await fs.writeFile(path.join(EVIDENCE, `admin-specimen--${mode}--${width}.json`), evidence);
      await testInfo.attach('admin-specimen-geometry', { body: evidence, contentType: 'application/json' });
    });
  }
}

test('table sort, partial selection, filters, busy archive and result keep their real controls', async ({ page }) => {
  await openSpecimen(page, '/specimen/admin');
  const specimen = page.locator('[data-admin-specimen="materials"]');
  const material = specimen.getByRole('button', { name: /^Material/ });
  await material.focus();
  await page.keyboard.press('Enter');
  await expect(material.locator('..')).toHaveAttribute('aria-sort', 'ascending');
  await page.keyboard.press('Enter');
  await expect(material.locator('..')).toHaveAttribute('aria-sort', 'descending');
  await specimen.getByRole('checkbox', { name: 'Select Dataset.csv', exact: true }).check();
  const all = specimen.getByRole('checkbox', { name: 'Select all files shown' });
  expect(await all.evaluate((node) => node.indeterminate)).toBe(true);
  await all.check();
  await expect(specimen.getByRole('status')).toHaveText('2 files selected');
  await specimen.getByLabel('Review', { exact: true }).selectOption('pending');
  await expect(specimen.getByRole('status')).toHaveText('No files selected');
  await specimen.getByRole('checkbox', { name: 'Select Dataset.csv', exact: true }).check();
  const archive = specimen.getByRole('button', { name: /^(Download as archive|Preparing archive…)/ });
  await archive.focus();
  await page.keyboard.press('Enter');
  await expect(archive).toBeFocused();
  await expect(archive).toHaveAttribute('aria-busy', 'true');
  await specimen.getByRole('button', { name: 'Finish archive example' }).click();
  await expect(specimen.getByText('The example archive is ready.')).toBeVisible();
  await specimen.getByLabel('Materials example state').selectOption('error');
  await specimen.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(specimen.getByRole('region', { name: 'Materials', exact: true })).toBeVisible();
});

test('email preview stays isolated and version disclosures show stored text', async ({ page }) => {
  await openSpecimen(page, '/specimen/admin');
  const log = page.locator('[data-admin-specimen="email"]');
  const preview = log.locator('iframe');
  await expect(preview).toHaveAttribute('sandbox', '');
  await expect(preview).toHaveAttribute('referrerpolicy', 'no-referrer');
  const previewDocument = preview.contentFrame();
  await expect(previewDocument.locator('a[href], area[href]')).toHaveCount(0);
  await expect(previewDocument.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', /default-src 'none'; img-src data:/);
  // Stored images remain in the document. CSP blocks their remote fetch;
  // the page request guard also fails if a request escapes that boundary.
  await expect(previewDocument.getByAltText('Example image')).toHaveAttribute('src', 'https://example.test/image.png');
  expect(await previewDocument.getByAltText('Example image').evaluate((image) => image.naturalWidth)).toBe(0);
  await log.getByLabel('Email preview example state').selectOption('error');
  await log.getByRole('button', { name: 'Retry preview' }).click();
  await expect(log.locator('iframe')).toBeVisible();
  await log.getByLabel('Email preview example state').selectOption('private');
  await expect(log.getByText('This message is private. Its body is not stored in the email log.')).toBeVisible();
  await expect(log.locator('iframe')).toHaveCount(0);
  const versions = page.locator('[data-admin-specimen="versions"]');
  const disclosure = versions.getByText(/^Show all \d+ characters$/);
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(disclosure.locator('..')).toHaveAttribute('open', '');
  await expect(versions.getByText('First published.', { exact: true })).toBeVisible();
});

test('limited rich-text formatting restores focus from its link panel', async ({ page }) => {
  await openSpecimen(page, '/specimen/admin');
  const specimen = page.locator('[data-admin-specimen="rich-text"]');
  const editor = specimen.getByRole('textbox', { name: 'Example introduction', exact: true });
  await editor.fill('An example introduction');
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await specimen.getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(editor.locator('strong')).toHaveText('An example introduction');
  const link = specimen.getByRole('button', { name: 'Link', exact: true });
  await link.click();
  const address = specimen.getByRole('textbox', { name: 'Link address', exact: true });
  await expect(address).toBeFocused();
  await address.fill('javascript:example');
  await specimen.getByRole('button', { name: 'Apply link' }).click();
  await expect(address).toHaveAttribute('aria-invalid', 'true');
  await address.press('Escape');
  await expect(link).toBeFocused();
  await expect(address).toHaveCount(0);
  await expect(specimen.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
});

test('publish, access and pending examples cover held, failed, empty and completed states', async ({ page }) => {
  await openSpecimen(page, '/specimen/admin');
  const queue = page.locator('[data-admin-specimen="queue"]');
  await queue.getByLabel('Publish queue example state').selectOption('loading');
  await expect(queue.getByText('Loading publish runs…', { exact: true })).toBeVisible();
  await queue.getByLabel('Publish queue example state').selectOption('empty');
  await expect(queue.getByRole('heading', { name: 'No recent publishes' })).toBeVisible();
  await queue.getByLabel('Publish queue example state').selectOption('error');
  await queue.getByRole('button', { name: 'Try again', exact: true }).click();
  const resume = queue.getByRole('button', { name: /^(Resume publish|Resuming the publish…)/ });
  await resume.focus();
  await page.keyboard.press('Enter');
  await expect(resume).toBeFocused();
  await expect(resume).toHaveAttribute('aria-busy', 'true');
  await queue.getByRole('button', { name: 'Show publish error' }).click();
  await expect(queue.getByText('The example publish stopped. Try again.')).toBeVisible();
  await resume.click();
  await queue.getByRole('button', { name: 'Finish publish example' }).click();
  await expect(queue.getByText('3 of 3 published.', { exact: true })).toHaveCount(2);

  const access = page.locator('[data-admin-specimen="access"]');
  await access.getByLabel('Access list example state').selectOption('loading');
  await expect(access.getByText('Loading admin access…', { exact: true })).toBeVisible();
  await access.getByLabel('Access list example state').selectOption('error');
  await access.getByRole('button', { name: 'Try again', exact: true }).click();
  await access.getByLabel('Access list example state').selectOption('busy');
  await expect(access.getByRole('button', { name: 'Remove access for operator@example.test', exact: true })).toBeDisabled();
  await access.getByLabel('Access list example state').selectOption('ready');
  await access.getByRole('button', { name: 'Send sign-in instructions to support@example.test', exact: true }).click();
  await expect(access.getByText(/Example request for support@example\.test:/)).toBeVisible();
  await access.getByLabel('Access list example state').selectOption('empty');
  await expect(access.getByRole('heading', { name: 'No admin accounts' })).toBeVisible();

  const pending = page.locator('[data-admin-specimen="pending"]');
  await pending.getByLabel('Pending count example state').selectOption('single');
  const count = pending.getByRole('link', { name: '1 unpublished change' });
  await expect(count).toHaveAttribute('data-pending-total', '1');
  await expect(count).toHaveAttribute('href', '/admin/unpublished');
  await pending.getByLabel('Pending count example state').selectOption('none');
  await expect(pending.getByRole('link', { name: /unpublished/ })).toHaveCount(0);
});

test('invoice fields use real arithmetic, errors, row controls and busy disabling', async ({ page }) => {
  await openSpecimen(page, '/specimen/admin');
  const invoice = page.locator('[data-admin-specimen="invoices"]');
  await expect(invoice.getByTestId('invoice-total')).toContainText('Total: $245.00');
  await invoice.getByLabel('Line 1 quantity', { exact: true }).fill('3');
  await expect(invoice.getByTestId('invoice-total')).toContainText('Total: $370.00');
  await invoice.getByRole('button', { name: 'Add a line', exact: true }).click();
  await invoice.getByLabel('Line 2 description', { exact: true }).fill('Example extra');
  await invoice.getByLabel('Line 2 unit price', { exact: true }).fill('5.00');
  await expect(invoice.getByTestId('invoice-total')).toContainText('Total: $375.00');
  await invoice.getByLabel('Invoices example state').selectOption('busy');
  await expect(invoice.getByLabel('Name to bill', { exact: true })).toBeDisabled();
  await invoice.getByLabel('Invoices example state').selectOption('invalid');
  await expect(invoice.getByLabel('Name to bill', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await invoice.getByLabel('Name to bill', { exact: true }).fill('Example updated name');
  await expect(invoice.getByLabel('Name to bill', { exact: true })).not.toHaveAttribute('aria-invalid', 'true');
  await invoice.getByLabel('Invoices example state').selectOption('error');
  await invoice.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(invoice.getByRole('table', { name: 'Invoices, newest first' })).toBeVisible();
});

test('form kit, record list, side panel and feedback examples keep their real controls', async ({ page }) => {
  await openSpecimen(page, '/specimen/admin');
  const form = page.locator('[data-admin-specimen="form-kit"]');
  await form.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(form.getByRole('alert').filter({ hasText: 'Fix 1 thing before saving.' })).toBeFocused();
  await form.getByRole('button', { name: 'Enter the event name.' }).click();
  await expect(form.getByLabel('Event name', { exact: true })).toBeFocused();
  await expect(form.getByLabel('Event name', { exact: true })).toHaveAccessibleDescription(/Enter the event name\./);
  await form.getByLabel('Event name', { exact: true }).fill('Example summit');
  await form.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(form.getByRole('status')).toHaveText('Example saved. Nothing was stored.');
  const sales = form.getByRole('switch', { name: 'Ticket sales' });
  await sales.uncheck();
  await expect(sales).not.toBeChecked();
  await form.getByRole('button', { name: 'Remove day two' }).focus();
  await page.keyboard.press('Enter');
  await expect(form.getByText('Day two', { exact: true })).toHaveCount(0);
  await expect(form.getByRole('button', { name: 'Remove day one' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(form.getByRole('button', { name: 'Add day' })).toBeFocused();

  const list = page.locator('[data-admin-specimen="record-list"]');
  await list.getByRole('searchbox').fill('Radio');
  await expect(list.getByRole('button', { name: /^Example Speaker Three/ })).toBeVisible();
  await expect(list.getByRole('button', { name: /^Example Speaker One/ })).toHaveCount(0);
  await list.getByRole('searchbox').fill('');
  const opener = list.getByRole('button', { name: /^Example Speaker Two/ });
  await opener.click();
  const panel = page.getByRole('dialog', { name: 'Example Speaker Two' });
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(opener).toBeFocused();

  const feedback = page.locator('[data-admin-specimen="feedback"]');
  await expect(feedback.getByText('Not saved.')).toBeVisible();
  await feedback.getByRole('button', { name: 'Make a change' }).click();
  const bar = page.getByRole('region', { name: 'Unsaved changes' });
  await expect(bar).toContainText('1 unsaved change');
  await bar.getByRole('button', { name: 'Discard' }).click();
  await expect(bar).toHaveCount(0);
  await feedback.getByRole('button', { name: 'Show a toast' }).click();
  const toasts = page.getByRole('region', { name: 'Notifications' });
  await expect(toasts.getByText('Example speaker hidden.')).toBeVisible();
  await toasts.getByRole('button', { name: 'Dismiss' }).click();
  await expect(toasts.getByText('Example speaker hidden.')).toHaveCount(0);
  await expect(feedback.getByRole('link', { name: 'Go to the overview' })).toBeVisible();
});

// NC Summit Attendees, Dec. 9, 2026: the action column shrank to one letter,
// "Approve" broke as "Approv / e" and the revoke button fell past the table.
test('record list row actions show on every row on one line inside the table', async ({ page }) => {
  for (const width of [800, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await openSpecimen(page, '/specimen/admin');
    const table = page.locator('[data-admin-specimen="record-list"] .admin-record-list__table');
    const buttons = table.locator('.admin-record-list__actions button');
    await expect(buttons).toHaveCount(5);
    const box = await table.boundingBox();
    for (const button of await buttons.all()) {
      await expect(button).toBeVisible();
      const fit = await button.evaluate((node) => {
        const range = node.ownerDocument.createRange();
        range.selectNodeContents(node);
        const lineTops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
        return { right: node.getBoundingClientRect().right, lines: lineTops.size };
      });
      expect(fit.lines, `${await button.textContent()} at ${width}px is one line`).toBe(1);
      expect(fit.right, `${await button.textContent()} at ${width}px ends inside the table`).toBeLessThanOrEqual(box.x + box.width);
    }
  }
});

test('the phone save bar leaves the end of the specimen clear', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSpecimen(page, '/specimen/admin');
  await page.locator('[data-admin-specimen="feedback"]').getByRole('button', { name: 'Make a change' }).click();
  const bar = page.getByRole('region', { name: 'Unsaved changes' });
  await expect(bar).toBeVisible();
  const content = page.locator('#admin-content');
  await content.evaluate((node) => node.ownerDocument.defaultView.scrollTo(0, node.ownerDocument.documentElement.scrollHeight));
  const barTop = (await bar.boundingBox()).y;
  const lastBottom = await content.evaluate((node) => node.getBoundingClientRect().bottom);
  expect(lastBottom).toBeLessThanOrEqual(barTop + 1);
});

test('the public book contains an interactive separate document and keeps its own style', async ({ page }) => {
  await page.goto('/specimen');
  await expect(page.getByRole('heading', { level: 2, name: 'Admin devices' })).toBeVisible();
  const frame = page.getByTitle('Interactive Admin device specimens', { exact: true });
  await frame.scrollIntoViewIfNeeded();
  await expect(frame.contentFrame().getByRole('heading', { level: 1, name: 'Admin devices' })).toBeVisible();
  expect(await page.locator('main').ariaSnapshot()).toContain('Admin devices');
  await expect(page.locator('.admin-room')).toHaveCount(0);
  const parentMode = await page.locator('html').getAttribute('data-mode');
  await expect(frame).not.toHaveAttribute('tabindex', '-1');
  await expect(frame).not.toHaveAttribute('inert', '');
  await frame.contentFrame().getByRole('button', { name: 'Dark mode', exact: true }).click();
  await expect(frame.contentFrame().locator('html')).toHaveAttribute('data-mode', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-mode', parentMode);
});

async function textLines(locator) {
  return locator.evaluate((element) => {
    const lines = new Set();
    const walker = globalThis.document.createTreeWalker(element, globalThis.NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const range = globalThis.document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width && rect.height) lines.add(Math.round(rect.top));
      }
    }
    return lines.size;
  });
}

async function scrollWithKeyboard(page, region) {
  await region.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => region.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
}

async function detailBounds(log, region) {
  const detail = log.locator('tbody tr[id] > td > div');
  await detail.scrollIntoViewIfNeeded();
  const viewport = await region.boundingBox();
  const box = await detail.boundingBox();
  expect(box.width).toBeGreaterThan(280);
  expect(box.x).toBeGreaterThanOrEqual(viewport.x);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.x + viewport.width);
  const scrollLeft = await region.evaluate((node) => node.scrollLeft);
  expect(scrollLeft).toBeGreaterThan(0);
  return { viewport, detail: box, scrollLeft };
}

for (const mode of ['light', 'dark']) {
  test(`phone Admin tables keep words, comparison values and scrolled previews readable in ${mode}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openSpecimen(page, `/specimen/admin?mode=${mode}`);
    const proof = { mode, width: 390, emailStates: [] };

    const access = page.locator('[data-admin-specimen="access"]');
    const account = access.getByText('operator@example.test', { exact: true });
    const instructions = access.getByRole('button', { name: 'Send sign-in instructions to operator@example.test', exact: true });
    proof.addressLines = await textLines(account);
    proof.actionLines = await textLines(instructions);
    expect(proof.addressLines).toBe(1);
    expect(proof.actionLines).toBe(1);
    // On a phone each account is a card with its actions under it, so the
    // table needs no sideways scroll and every action is on screen.
    const accounts = access.getByRole('region', { name: 'Admin accounts and their roles', exact: true });
    expect(await accounts.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await expect(instructions).toBeVisible();
    await accounts.focus();
    // Change to staff, then Send sign-in instructions.
    for (let index = 0; index < 2; index += 1) await page.keyboard.press('Tab');
    await expect(instructions).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(access.getByText(/Example request for operator@example\.test:/)).toBeVisible();
    await expect(instructions).toBeFocused();
    await access.screenshot({ path: path.join(EVIDENCE, `admin-specimen--${mode}--390--access-actions.png`), animations: 'disabled' });

    const versions = page.locator('[data-admin-specimen="versions"]');
    const comparison = versions.getByRole('region', { name: 'What changed in version 3', exact: true });
    proof.versionTitleLines = await textLines(comparison.getByRole('cell', { name: 'Reporting workshop', exact: true }));
    expect(proof.versionTitleLines).toBe(1);
    await scrollWithKeyboard(page, comparison);
    await page.keyboard.press('Tab');
    const disclosure = comparison.getByText(/^Show all \d+ characters$/);
    await expect(disclosure).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(disclosure.locator('..')).toHaveAttribute('open', '');
    await versions.screenshot({ path: path.join(EVIDENCE, `admin-specimen--${mode}--390--version-values.png`), animations: 'disabled' });

    const log = page.locator('[data-admin-specimen="email"]');
    const messages = log.getByRole('region', { name: 'Sent messages', exact: true });
    proof.recipientLines = await textLines(log.getByRole('cell', { name: 'reader@example.test', exact: true }));
    proof.subjectLines = await textLines(log.getByRole('cell', { name: 'Example event information', exact: true }));
    expect(proof.recipientLines).toBe(1);
    expect(proof.subjectLines).toBeLessThanOrEqual(2);
    await scrollWithKeyboard(page, messages);
    await page.keyboard.press('Tab');
    const toggle = log.getByRole('button', { name: /^(Hide preview|Preview)$/ }).first();
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(log.locator('iframe')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(log.locator('iframe')).toBeVisible();
    await expect(toggle).toBeFocused();
    proof.emailStates.push({ state: 'ready', ...await detailBounds(log, messages) });
    const frame = log.locator('iframe');
    await expect(frame).toHaveAttribute('sandbox', '');
    await expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
    const mailWidth = await frame.contentFrame().locator('html').evaluate((html) => html.scrollWidth);
    expect(mailWidth).toBeLessThanOrEqual(await frame.evaluate((element) => element.clientWidth));
    proof.mailWidth = mailWidth;
    await log.screenshot({ path: path.join(EVIDENCE, `admin-specimen--${mode}--390--email-preview-actions.png`), animations: 'disabled' });

    for (const state of ['loading', 'error', 'retrying', 'private', 'text', 'truncated']) {
      await log.getByLabel('Email preview example state').selectOption(state);
      if (state === 'loading' || state === 'retrying') await expect(log.getByText('Loading the message…', { exact: true })).toBeVisible();
      if (state === 'error') {
        proof.emailStates.push({ state, ...await detailBounds(log, messages) });
        await log.getByRole('button', { name: 'Retry preview', exact: true }).click();
        await expect(log.locator('iframe')).toBeVisible();
        proof.emailStates.push({ state: 'retry-result', ...await detailBounds(log, messages) });
        continue;
      }
      if (state === 'private') {
        await expect(log.getByText('This message is private. Its body is not stored in the email log.')).toBeVisible();
        await expect(log.locator('iframe')).toHaveCount(0);
      }
      if (state === 'text') {
        const plainText = log.getByRole('button', { name: 'Text preview', exact: true });
        if (await plainText.getAttribute('aria-expanded') === 'false') await plainText.click();
        await expect(log.getByText('The example event opens at nine. Read the example information at https://example.test/info.', { exact: true })).toBeVisible();
      }
      if (state === 'truncated') await expect(log.getByText('Only part of this message is available.')).toBeVisible();
      proof.emailStates.push({ state, ...await detailBounds(log, messages) });
    }
    proof.documentWidth = await page.evaluate(() => globalThis.document.documentElement.scrollWidth);
    expect(proof.documentWidth).toBe(390);
    const evidence = JSON.stringify(proof, null, 2);
    await fs.writeFile(path.join(EVIDENCE, `admin-specimen--table-interactions--${mode}--390.json`), evidence);
    await testInfo.attach('phone-table-interactions', { body: evidence, contentType: 'application/json' });
  });
}
