'use strict';

/**
 * Tests for the documentation site generator (issue #108).
 *
 * These run in the credential-free documentation CI tier, which uses the
 * runner's Node with no `npm install`, so nothing here may require a
 * dependency or a network call.
 *
 * The freshness case is the important one: it renders the whole site into
 * memory and compares it with the committed `docs/docs/`, the same way
 * `node scripts/generate-content.cjs --demo --check` guards the generated
 * content snapshot.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertLinearTime } = require('./lib/linear-time.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  buildSite,
  buildTokensCss,
  compare,
  compareLandingPages,
  landingSiteUrl,
  linkResolver,
  rebaseLandingPage,
  supportContact,
  withSupportContact,
  themeColorProblems,
  themeColorTags,
  internals,
} = require('./build-pages.cjs');
const { isUnbuiltDeployTarget, localTargetPath } = require('./check-docs.cjs');
const { renderMarkdown, renderInline, slugify, escapeHtml } = require('./lib/markdown-pages.cjs');
const { LEGACY_PAGES, REPO_BLOB, SECTIONS, pagesInOrder, routesBySource } = require('./lib/pages-manifest.cjs');
const { pagesSite, parsePagesBaseUrl } = require('./lib/pages-site.cjs');

const ROOT = path.resolve(__dirname, '..');
const OUTPUT_DIR = internals.OUTPUT_DIR;

// The committed site is built for the committed default address, whatever
// PAGES_BASE_URL the shell running these tests has.
const DEFAULT_SITE = pagesSite({});
const DOCS_BASE = DEFAULT_SITE.docsBase;
// The custom domain #514 moves the site to. It serves from `/`.
const CUSTOM_DOMAIN_SITE = parsePagesBaseUrl('https://docs.eventrunner.org/');

const site = buildSite({ site: DEFAULT_SITE });
const pages = pagesInOrder();
const legacyFiles = new Set(LEGACY_PAGES.map((page) => `${page.route}index.html`));

function textOf(html) {
  return html.replace(/<[^>]+>/g, ' ');
}

function headingsOf(html) {
  return [...html.matchAll(/<h([1-6])\b[^>]*>/g)].map((match) => Number(match[1]));
}

// ---------------------------------------------------------------- manifest

test('every manifest source exists and maps to one unique route', () => {
  const routes = new Set();
  const sources = new Set();
  for (const page of pages) {
    assert.ok(fs.existsSync(path.join(ROOT, page.source)), `missing source: ${page.source}`);
    assert.ok(page.route.endsWith('/'), `route must end in a slash: ${page.route}`);
    assert.ok(!routes.has(page.route), `duplicate route: ${page.route}`);
    assert.ok(!sources.has(page.source), `duplicate source: ${page.source}`);
    routes.add(page.route);
    sources.add(page.source);
    assert.ok(page.title && page.summary, `${page.source} needs a title and a summary`);
  }
});

test('historical plans and PR evidence stay out of the navigation', () => {
  for (const page of pages) {
    assert.ok(!page.source.startsWith('docs/plans/'), `plans must not be published: ${page.source}`);
    assert.ok(!page.source.startsWith('docs/pr-evidence/'), `PR evidence must not be published: ${page.source}`);
  }
});

test('public navigation and guide search omit engineering records', () => {
  const index = site.files.get('index.html');
  const sources = new Set(pages.map((page) => page.source));
  for (const page of LEGACY_PAGES) {
    assert.ok(!sources.has(page.source), `${page.source} is in the public guide manifest`);
    assert.ok(!index.includes(`href="${DOCS_BASE}${page.route}"`), `${page.route} is in the guide index`);
    assert.ok(!routesBySource(DOCS_BASE).has(page.source), `${page.source} rewrites into public guides`);
  }
  assert.equal(pages.find((page) => page.route === 'overview/').source, 'docs/handbook/overview.md');
});

test('old engineering bookmarks provide a noindex handoff to their exact repository source', () => {
  const publicRoutes = new Set(pages.map((page) => page.route));
  const legacyRoutes = new Set();
  for (const page of LEGACY_PAGES) {
    assert.ok(!publicRoutes.has(page.route), `duplicate public and legacy route: ${page.route}`);
    assert.ok(!legacyRoutes.has(page.route), `duplicate legacy route: ${page.route}`);
    legacyRoutes.add(page.route);
    assert.ok(fs.existsSync(path.join(ROOT, page.source)), `missing legacy source: ${page.source}`);
    const html = site.files.get(`${page.route}index.html`);
    assert.ok(html, `missing handoff: ${page.route}`);
    assert.match(html, /<meta name="robots" content="noindex(?:,\s*follow)?">/);
    assert.ok(html.includes(`href="${REPO_BLOB}${page.source}"`), page.route);
    assert.ok(!html.includes('class="docs-nav"'), `${page.route} contains the guide sidebar`);
    assert.ok(!html.includes('aria-label="Documentation pages"'), `${page.route} contains guide pagination`);
    assert.ok(!html.includes('data-guide-entry'), `${page.route} appears as a searchable guide`);
  }
});

test('the generator reports no broken links in the source Markdown', () => {
  assert.deepEqual(site.errors, []);
});

// -------------------------------------------------------------- freshness

test('the committed site matches a fresh render', () => {
  const { differences, unexpected } = compare(site.files, OUTPUT_DIR);
  assert.deepEqual(
    { differences, unexpected },
    { differences: [], unexpected: [] },
    'docs/docs is stale — regenerate with: node scripts/build-pages.cjs',
  );
});

test('every manifest page has a committed output file', () => {
  for (const page of pages) {
    const file = path.join(OUTPUT_DIR, page.route, 'index.html');
    assert.ok(fs.existsSync(file), `missing generated page: ${page.route}`);
  }
  assert.ok(fs.existsSync(path.join(OUTPUT_DIR, 'index.html')));
});

// ------------------------------------------------------------ internal links

test('every internal link resolves to a generated page or an existing asset', () => {
  const known = new Set([...site.files.keys()].map((file) => `${DOCS_BASE}${file}`.replace(/index\.html$/, '')));
  for (const [file, html] of site.files) {
    for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const href = match[1];
      if (!href.startsWith('/')) continue;
      const [target] = href.split('#');
      if (known.has(target)) continue;
      const onDisk = path.join(ROOT, 'docs', target.slice(DEFAULT_SITE.base.length));
      // The Pages workflow builds docs/demo before it deploys; a checkout
      // without that build cannot judge links into it.
      if (isUnbuiltDeployTarget(onDisk, ROOT)) continue;
      assert.ok(
        fs.existsSync(onDisk),
        `${file}: internal link goes nowhere: ${href}`,
      );
    }
  }
});

test('every cross-page fragment points at a heading that exists', () => {
  const headings = new Map();
  for (const page of pages) {
    headings.set(`${DOCS_BASE}${page.route}`, new Set(site.headingsByRoute.get(page.route).map((h) => h.slug)));
  }
  for (const [file, html] of site.files) {
    for (const match of html.matchAll(/href="([^"#]*)#([^"]+)"/g)) {
      const [, route, fragment] = match;
      if (!route.startsWith(DOCS_BASE)) continue;
      if (!headings.has(route)) continue;
      assert.ok(
        headings.get(route).has(fragment),
        `${file}: fragment #${fragment} does not exist on ${route}`,
      );
    }
  }
});

test('same-page fragments point at a heading on that page', () => {
  for (const page of pages) {
    const html = site.files.get(`${page.route}index.html`);
    const slugs = new Set(site.headingsByRoute.get(page.route).map((heading) => heading.slug));
    const article = html.slice(html.indexOf('<article'), html.indexOf('</article>'));
    for (const match of article.matchAll(/href="#([^"]+)"/g)) {
      assert.ok(slugs.has(match[1]), `${page.route}: fragment #${match[1]} does not exist on this page`);
    }
  }
});

test('no link keeps a stale /run-of-show/ path', () => {
  // The repository used to be called run-of-show, and its Pages base was
  // /run-of-show/. Prose and code samples may still mention the old name
  // (an Artifact Registry repository is still called that), so this checks
  // what readers actually follow: links, sources, and canonical URLs.
  for (const [file, html] of site.files) {
    for (const match of html.matchAll(/(?:href|src|content)="([^"]+)"/g)) {
      assert.ok(
        !/(^|\/)run-of-show\//.test(match[1]),
        `${file}: stale run-of-show path in ${match[1]}`,
      );
    }
  }
});

test('the project page separates user guides from contributor resources', () => {
  const landing = fs.readFileSync(path.join(ROOT, 'docs', 'project', 'index.html'), 'utf8');
  assert.match(landing, /href="\.\.\/docs\/"/);
  for (const route of ['handbook/for-clients/']) {
    assert.ok(landing.includes(`../docs/${route}`), `the project page should link to ${route}`);
  }
  assert.ok(
    !/blob\/main\/(docs\/ADMIN_GUIDE|SECURITY)\.md/.test(landing),
    'public guides should use their web routes',
  );
  assert.ok(landing.includes(`${REPO_BLOB}CONTRIBUTING.md`), 'contributor resources belong on GitHub');
});

// ----------------------------------------------------------- demo entry points

test('demo entry points distinguish the historical preview and hosted admin/client demo', () => {
  const entries = [
    ['README', fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')],
    ['FAQ', fs.readFileSync(path.join(ROOT, 'docs/handbook/faq.md'), 'utf8')],
    ['generated overview', site.files.get('overview/index.html')],
    ['generated FAQ', site.files.get('handbook/faq/index.html')],
  ];
  for (const [name, content] of entries) {
    const text = textOf(content).replace(/\s+/g, ' ');
    assert.match(text, /NC Local/, `${name}: identify the historical preview`);
    assert.match(text, /selected historical program/i, `${name}: do not promise the full agenda`);
    assert.match(text, /eight named sessions/i, `${name}: identify the program selection`);
    assert.match(text, /25 public speakers/i, `${name}: identify the historical speaker scope`);
    assert.match(text, /has no admin panel/i, `${name}: the static preview has no admin access`);
    assert.match(text, /static visitor preview/i, `${name}: label the static experience`);
    assert.match(text, /hosted admin\/client demo/i, `${name}: label the separate hosted experience`);
    assert.match(text, /admin (?:screens |access )?require(?:s)? an authorized account/i, `${name}: explain admin access`);
    assert.match(text, /(?:sign-in|registration).*disabled/i, `${name}: explain disabled interactions`);
    assert.match(content, /https:\/\/eventrunner-demo\.web\.app\//, `${name}: link the hosted origin`);
    assert.match(content, /https:\/\/eventrunner-demo\.web\.app\/admin/, `${name}: link the hosted admin route`);
    assert.doesNotMatch(text, /Open a fictional event site|All data is synthetic|Not up yet|pending the operator.s deploy/i,
      `${name}: obsolete demo guidance`);
  }
});

test('the About page distinguishes visitor and authorized admin demonstrations', () => {
  const landing = fs.readFileSync(path.join(ROOT, 'docs/project/index.html'), 'utf8');
  const text = textOf(landing).replace(/\s+/g, ' ');
  assert.match(text, /read-only preview/i);
  assert.match(text, /historical content/i);
  assert.match(text, /not the full program.*official NC Local/i);
  assert.match(text, /sign-in.*registration.*disabled/i);
  assert.match(text, /admin screens require an authorized account/i);
});

test('About and README preserve the appropriate visitor and admin demo destinations', () => {
  const origin = DEFAULT_SITE.url;
  const landing = fs.readFileSync(path.join(ROOT, 'docs/project/index.html'), 'utf8');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const landingLinks = [...landing.matchAll(/href="([^"]+)"/g)].map((match) => new URL(match[1], `${origin}project/`).href);
  const readmeLinks = [...readme.matchAll(/\]\((https:\/\/[^)]+)\)/g)].map((match) => match[1]);
  for (const href of [`${origin}demo/`, 'https://eventrunner-demo.web.app/admin']) {
    assert.ok(landingLinks.includes(href), `landing is missing ${href}`);
    assert.ok(readmeLinks.includes(href), `README is missing ${href}`);
  }
  for (const href of [`${origin}demo/#/specimen`, 'https://eventrunner-demo.web.app/']) {
    assert.ok(readmeLinks.includes(href), `README is missing ${href}`);
  }
});

// -------------------------------------------------------------- page shell

test('every page carries the required metadata', () => {
  const required = [
    /^<!doctype html>/,
    /<html lang="en">/,
    /<meta name="viewport"/,
    /<title>[^<]+<\/title>/,
    /<meta name="description" content="[^"]+">/,
    new RegExp(`<link rel="canonical" href="${DEFAULT_SITE.docsUrl.replaceAll('.', '\\.')}[^"]*">`),
    /<link rel="icon" type="image\/svg\+xml" href="[^"]+\.svg">/,
    /<meta property="og:type" content="[^"]+">/,
    /<meta property="og:title" content="[^"]+">/,
    /<meta property="og:description" content="[^"]+">/,
    /<meta property="og:url" content="[^"]+">/,
    /<meta property="og:image" content="[^"]+">/,
    /<meta name="twitter:card" content="summary_large_image">/,
    /<meta name="twitter:title" content="[^"]+">/,
    /<meta name="twitter:description" content="[^"]+">/,
    /<meta name="twitter:image" content="[^"]+">/,
    /<meta name="theme-color"[^>]*media="\(prefers-color-scheme: light\)"/,
    /<meta name="theme-color"[^>]*media="\(prefers-color-scheme: dark\)"/,
  ];
  for (const [file, html] of site.files) {
    for (const expression of required) {
      assert.match(html, expression, `${file}: missing ${expression}`);
    }
  }
});

test('the theme colors are the palette grounds, on every page', () => {
  const tags = themeColorTags();
  assert.equal(tags.length, 2);
  for (const [, html] of site.files) {
    for (const tag of tags) assert.ok(html.includes(tag));
  }
  // The landing page is written by hand, so its two tags are the last colors
  // on this site a person could get wrong. A stale one fails the build.
  const landing = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
  assert.deepEqual(themeColorProblems(landing), []);
  assert.deepEqual(themeColorProblems('<html></html>'), [
    'docs/index.html declares no theme-color meta tag',
  ]);
  // Composed, so no hex color literal appears in source (ADR 0001, decision 10).
  const stale = landing.replace(/content="#[0-9a-f]{6}"/i, `content="#${'0'.repeat(6)}"`);
  assert.ok(themeColorProblems(stale).some((problem) => /stale ground/.test(problem)));
});

test('every page loads the generated tokens before the handwritten styles', () => {
  // The palette has to be declared before the rules that read it are parsed
  // — and a page that linked only styles.css would render unstyled colors.
  for (const [file, html] of site.files) {
    const tokens = html.indexOf(`${internals.TOKENS_FILE}"`);
    const styles = html.indexOf('styles.css"');
    assert.ok(tokens > 0, `${file} does not load ${internals.TOKENS_FILE}`);
    assert.ok(tokens < styles, `${file} loads ${internals.TOKENS_FILE} after styles.css`);
  }
  const landing = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
  assert.ok(landing.indexOf(`${internals.TOKENS_FILE}"`) < landing.indexOf('styles.css"'));
});

test('every page has one h1, a skip link, and a main landmark', () => {
  for (const [file, html] of site.files) {
    assert.equal((html.match(/<h1\b/g) || []).length, 1, `${file}: expected exactly one h1`);
    assert.ok(html.includes('<a class="skip-link" href="#main">'), `${file}: missing skip link`);
    assert.ok(html.includes('id="main"'), `${file}: missing main landmark`);
    assert.ok(html.includes('aria-label="Breadcrumb"'), `${file}: missing breadcrumbs`);
    if (!legacyFiles.has(file)) assert.ok(html.includes('aria-label="Documentation"'), `${file}: missing section navigation`);
  }
});

test('heading levels never skip a level', () => {
  for (const [file, html] of site.files) {
    const levels = headingsOf(html);
    assert.equal(levels[0], 1, `${file}: the first heading must be the h1`);
    for (let index = 1; index < levels.length; index += 1) {
      assert.ok(
        levels[index] <= levels[index - 1] + 1,
        `${file}: heading jumps from h${levels[index - 1]} to h${levels[index]}`,
      );
    }
  }
});

test('the on-this-page navigation adds no heading before the article h1', () => {
  let withContents = 0;
  for (const [file, html] of site.files) {
    // The "On this page" list sits inside the article, above the prose but
    // below its h1. Labelling it with a heading element would put an h2 (or
    // worse) ahead of the page's only h1, which is the one heading-order
    // mistake this layout could make — so the label is a paragraph.
    assert.equal(html.search(/<h[1-6]\b/), html.indexOf('<h1>'), `${file}: a heading precedes the article h1`);

    const start = html.indexOf('<nav class="contents"');
    if (start === -1) continue;
    withContents += 1;
    const block = html.slice(start, html.indexOf('</nav>', start));
    assert.ok(start > html.indexOf('<h1>'), `${file}: the contents nav sits above the h1`);
    assert.ok(!/<h[1-6]\b/.test(block), `${file}: the contents nav uses a heading element`);
    assert.ok(block.includes('<p class="contents-title" id="contents-title">On this page</p>'), file);
    assert.ok(block.includes('aria-labelledby="contents-title"'), `${file}: the contents nav is unlabelled`);
  }
  assert.ok(withContents > 0, 'no page rendered an on-this-page navigation');
});

test('the on-this-page links match the page own h2 headings', () => {
  for (const page of pages) {
    const html = site.files.get(`${page.route}index.html`);
    const start = html.indexOf('<nav class="contents"');
    if (start === -1) continue;
    const block = html.slice(start, html.indexOf('</nav>', start));
    const linked = [...block.matchAll(/href="#([^"]+)"/g)].map((match) => match[1]);
    const sections = site.headingsByRoute.get(page.route)
      .filter((heading) => heading.level === 2)
      .map((heading) => heading.slug);
    assert.deepEqual(linked, sections, page.route);
    for (const slug of linked) assert.ok(html.includes(`id="${slug}"`), `${page.route}: #${slug} has no target`);
  }
});

test('every page marks its own navigation entry as current', () => {
  for (const page of pages) {
    const html = site.files.get(`${page.route}index.html`);
    const current = [...html.matchAll(/aria-current="page"/g)];
    // One in the breadcrumb trail, one in the section navigation.
    assert.equal(current.length, 2, `${page.route}: expected one current crumb and one current nav item`);
    assert.ok(html.includes(`href="${DOCS_BASE}${page.route}" aria-current="page"`));
  }
});

test('previous and next links follow manifest order', () => {
  for (const page of pages) {
    const html = site.files.get(`${page.route}index.html`);
    if (page.previous) assert.ok(html.includes(`rel="prev" href="${DOCS_BASE}${page.previous.route}"`));
    if (page.next) assert.ok(html.includes(`rel="next" href="${DOCS_BASE}${page.next.route}"`));
  }
  const first = pages[0];
  assert.ok(site.files.get('index.html').includes(`rel="next" href="${DOCS_BASE}${first.route}"`));
});

test('the home page lists every section and page', () => {
  const html = site.files.get('index.html');
  for (const section of SECTIONS) {
    assert.ok(html.includes(`id="${section.id}"`), `home page is missing section ${section.id}`);
    for (const page of section.pages) {
      assert.ok(html.includes(`href="${DOCS_BASE}${page.route}"`), `home page is missing ${page.route}`);
    }
  }
});

test('each guide offers a source link without generator instructions', () => {
  for (const page of pages) {
    const html = site.files.get(`${page.route}index.html`);
    assert.ok(html.includes(`blob/main/${page.source}`), `${page.route}: missing its source link`);
    assert.ok(!html.includes('Edit the Markdown, not the HTML'), `${page.route}: generator instructions leaked into the guide`);
  }
});

// ------------------------------------------------------- link rewriting

test('a link to another published document becomes a route', () => {
  const routes = routesBySource(DOCS_BASE);
  const resolve = linkResolver({ source: 'docs/handbook/faq.md', routes, departures: [], errors: [], site: DEFAULT_SITE });
  assert.equal(resolve('for-clients.md'), `${DOCS_BASE}handbook/for-clients/`);
  assert.equal(resolve('../ROADMAP.md'), `${REPO_BLOB}docs/ROADMAP.md`);
  assert.equal(resolve('../ADMIN_GUIDE.md#speakers'), `${DOCS_BASE}admin-guide/#speakers`);
});

test('a blob URL for a published document becomes a route', () => {
  const routes = routesBySource(DOCS_BASE);
  const resolve = linkResolver({ source: 'README.md', routes, departures: [], errors: [], site: DEFAULT_SITE });
  assert.equal(
    resolve(`${REPO_BLOB}docs/ADMIN_GUIDE.md`),
    `${DOCS_BASE}admin-guide/`,
  );
});

test('engineering source links go straight to GitHub, not the legacy handoff pages', () => {
  const resolve = linkResolver({ source: 'README.md', routes: routesBySource(DOCS_BASE), departures: [], errors: [], site: DEFAULT_SITE });
  for (const page of LEGACY_PAGES) {
    assert.equal(resolve(page.source), `${REPO_BLOB}${page.source}`);
    assert.equal(resolve(`${REPO_BLOB}${page.source}`), `${REPO_BLOB}${page.source}`);
  }
});

test('a link that leaves the manifest is flagged and sent to GitHub', () => {
  const departures = [];
  const resolve = linkResolver({
    source: 'README.md',
    routes: routesBySource(DOCS_BASE),
    departures,
    errors: [],
  });
  assert.equal(
    resolve('LICENSE'),
    'https://github.com/CenterCoopMedia/eventrunner/blob/main/LICENSE',
  );
  assert.equal(
    resolve('e2e/'),
    'https://github.com/CenterCoopMedia/eventrunner/tree/main/e2e',
  );
  assert.deepEqual(departures.map((departure) => departure.repoPath), ['LICENSE', 'e2e/']);
});

test('a link to a file that does not exist is an error, not a silent 404', () => {
  const errors = [];
  const resolve = linkResolver({
    source: 'README.md',
    routes: routesBySource(DOCS_BASE),
    departures: [],
    errors,
  });
  resolve('NOPE.md');
  assert.equal(errors.length, 1);
  assert.match(errors[0], /does not exist/);
});

test('external links, anchors, and site paths are left alone', () => {
  const resolve = linkResolver({
    source: 'README.md',
    routes: routesBySource(DOCS_BASE),
    departures: [],
    errors: [],
  });
  assert.equal(resolve('https://example.org/x'), 'https://example.org/x');
  assert.equal(resolve('mailto:info@eventrunner.org'), 'mailto:info@eventrunner.org');
  assert.equal(resolve('#anchor'), '#anchor');
  assert.equal(resolve('/eventrunner/demo/'), '/eventrunner/demo/');
});

// ----------------------------------------------------------- markdown

test('markdown is escaped, never passed through as HTML', () => {
  const { html } = renderMarkdown('# T\n\nSet `--project=<GCP_PROJECT_ID>` first.\n\n<script>alert(1)</script>\n');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;GCP_PROJECT_ID&gt;'));
});

test('a link label cannot inject markup', () => {
  const html = renderInline('[<b>x</b>](https://example.org/"onload="alert(1))');
  assert.ok(!html.includes('<b>'));
  assert.ok(!html.includes('onload="alert'));
  assert.ok(html.includes('&quot;'));
});

test('headings become GitHub-compatible slugs', () => {
  assert.equal(slugify('Sign your commits (DCO)'), 'sign-your-commits-dco');
  assert.equal(slugify('7.0. Prerequisite check'), '70-prerequisite-check');
  // GitHub keeps underscores, and these docs are full of environment
  // variable names that need them.
  assert.equal(slugify('4. AUTO_DEPLOY_ENVIRONMENTS (push auto-deploy)'), '4-auto_deploy_environments-push-auto-deploy');
  const underscored = renderMarkdown('# T\n\n## 4. AUTO_DEPLOY_ENVIRONMENTS (push)\n');
  assert.equal(underscored.headings[0].text, '4. AUTO_DEPLOY_ENVIRONMENTS (push)');
  assert.ok(underscored.html.includes('>4. AUTO_DEPLOY_ENVIRONMENTS (push)<'));
  const { headings } = renderMarkdown('# T\n\n## Same\n\n## Same\n');
  assert.deepEqual(headings.map((heading) => heading.slug), ['same', 'same-1']);
});

test('the leading h1 becomes the document title and leaves the body', () => {
  const { title, html } = renderMarkdown('# Getting help\n\nBody.\n');
  assert.equal(title, 'Getting help');
  assert.ok(!html.includes('<h1'));
  assert.ok(html.includes('<p>Body.</p>'));
});

test('tables keep escaped pipes inside cells', () => {
  const { html } = renderMarkdown('# T\n\n| Key | Value |\n|---|---|\n| `A` | `x` \\| `y` |\n');
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('<code>x</code> | <code>y</code>'));
  assert.equal((html.match(/<td/g) || []).length, 2);
});

test('setext underlines become headings', () => {
  const { html, title, headings } = renderMarkdown('Document title\n=====\n\nBody.\n\nA section\n---------\n\nMore.\n');
  assert.equal(title, 'Document title');
  assert.ok(html.includes('<h2 id="a-section">A section'), html);
  assert.ok(!html.includes('<hr>'), html);
  assert.deepEqual(headings, [{ level: 2, text: 'A section', slug: 'a-section' }]);
});

test('a thematic break after a blank line stays a thematic break', () => {
  const { html } = renderMarkdown('# T\n\nBody.\n\n---\n\nMore.\n');
  assert.ok(html.includes('<hr>'), html);
  assert.ok(!html.includes('<h2'), html);
});

test('a table delimiter row is never read as a setext underline', () => {
  const { html } = renderMarkdown('# T\n\n| A | B |\n|---|---|\n| 1 | 2 |\n');
  assert.ok(html.includes('<table>'), html);
  assert.ok(!html.includes('<h2'), html);
});

test('escaped pipes inside a table code span render as pipes, in one cell', () => {
  const { html } = renderMarkdown('# T\n\n| State | Rule |\n|---|---|\n| `draft` | `a \\|\\| b` |\n');
  assert.ok(html.includes('<code>a || b</code>'), html);
  assert.ok(!html.includes('\\|'), html);
  assert.equal((html.match(/<td/g) || []).length, 2);
});

test('table alignment is carried through', () => {
  const { html } = renderMarkdown('# T\n\n| A | B |\n|:--|--:|\n| 1 | 2 |\n');
  assert.ok(html.includes('style="text-align:left"'));
  assert.ok(html.includes('style="text-align:right"'));
});

test('fenced code keeps its language and escapes its contents', () => {
  const { html } = renderMarkdown('# T\n\n```sh\necho "<a>" && true\n```\n');
  assert.ok(
    html.includes(
      '<pre data-scroll-region data-scroll-label="Code example (sh)"><code class="language-sh">',
    ),
  );
  assert.ok(html.includes('&lt;a&gt;'));
  assert.ok(html.includes('&amp;&amp;'));
});

test('a code span protects markdown syntax inside it', () => {
  const html = renderInline('Use `a * b` and `**not bold**` here.');
  assert.ok(html.includes('<code>a * b</code>'));
  assert.ok(html.includes('<code>**not bold**</code>'));
  assert.ok(!html.includes('<strong>'));
});

test('an underscore inside a word is not emphasis', () => {
  const html = renderInline('EVENT_EMAIL_PROVIDER and _emphasis_ together.');
  assert.ok(html.includes('EVENT_EMAIL_PROVIDER'));
  assert.ok(html.includes('<em>emphasis</em>'));
});

test('nested lists and wrapped list items stay in one item', () => {
  const { html } = renderMarkdown([
    '# T',
    '',
    '- First item that',
    '  wraps onto a second line',
    '  - Nested child',
    '- Second item',
    '',
  ].join('\n'));
  assert.equal((html.match(/<li>/g) || []).length, 3);
  assert.ok(html.includes('<li>First item that\nwraps onto a second line'), html);
  assert.ok(/<li>First item[\s\S]*<ul>\n<li>Nested child<\/li>\n<\/ul><\/li>/.test(html), html);
  assert.ok(!html.includes('<p>'), 'a tight list item keeps no paragraph wrapper');
});

test('task list items render as disabled checkboxes', () => {
  const { html } = renderMarkdown('# T\n\n- [x] Done\n- [ ] Not done\n');
  assert.ok(html.includes('<li class="task-item"><input type="checkbox" disabled checked> Done</li>'));
  assert.ok(html.includes('<li class="task-item"><input type="checkbox" disabled> Not done</li>'));
});

test('ordered lists keep their numbering', () => {
  const { html } = renderMarkdown('# T\n\n1. One\n2. Two\n');
  assert.ok(html.startsWith('<ol>'));
  assert.equal((html.match(/<li>/g) || []).length, 2);
});

test('html comments never reach the page', () => {
  const { html } = renderMarkdown('# T\n\nBefore.\n\n<!-- OPERATOR NOTE: private -->\n\nAfter.\n');
  assert.ok(!html.includes('OPERATOR NOTE'));
  assert.ok(html.includes('Before.'));
  assert.ok(html.includes('After.'));
});

test('an html comment rebuilt by removing an inner one never reaches the page', () => {
  const { html } = renderMarkdown('# T\n\nBefore <!<!-- -->-- OPERATOR NOTE --> after.\n');
  assert.ok(!html.includes('OPERATOR NOTE'), html);
  assert.ok(!html.includes('&lt;!--'), html);
  assert.equal(html, '<p>Before  after.</p>');
});

test('deeply nested html comments are removed in one pass', async () => {
  // Each removal joins the next comment. A remove-until-stable loop scanned
  // the whole page once per level, which is quadratic in the depth.
  const page = (depth) => `# T\n\nBefore ${'<!'.repeat(depth)}<!-- -->${'-- NOTE -->'.repeat(depth)} after.\n`;
  await assertLinearTime('nested comments', page, (markdown) => {
    assert.equal(renderMarkdown(markdown).html, '<p>Before  after.</p>');
  }, 5000);
});

test('the description reads the first paragraph as the page shows it', () => {
  // The page shows the text "&lt;b&gt;", so the description must too. The
  // earlier decode turned "&amp;lt;" into "<" by decoding "&amp;" first.
  const { html, description } = renderMarkdown('# T\n\nUse &lt;b&gt; for **bold**, and `<x>` & "y".\n');
  assert.equal(html, '<p>Use &amp;lt;b&amp;gt; for <strong>bold</strong>, and <code>&lt;x&gt;</code> &amp; &quot;y&quot;.</p>');
  assert.equal(description, 'Use &lt;b&gt; for bold, and <x> & "y".');
});

test('escapeHtml covers every dangerous character', () => {
  assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
});

// --------------------------------------------------------------- content

test('no rendered page leaks unrendered markdown syntax', () => {
  for (const [file, html] of site.files) {
    const body = html
      .replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/g, '')
      .replace(/<code>[\s\S]*?<\/code>/g, '');
    const text = textOf(body);
    assert.ok(!/\[[^\]\n]+\]\([^)\n]+\)/.test(text), `${file}: unrendered markdown link`);
    assert.ok(!/\*\*\S/.test(text), `${file}: unrendered bold marker`);
    assert.ok(!/^\s*#{1,6}\s/m.test(text), `${file}: unrendered heading marker`);
  }
});

test('every source heading appears in its rendered page', () => {
  for (const page of pages) {
    const markdown = fs.readFileSync(path.join(ROOT, page.source), 'utf8');
    let fence = null;
    let expected = 0;
    for (const line of markdown.split('\n')) {
      const marker = /^(```+|~~~+)/.exec(line);
      if (marker) {
        if (fence === null) fence = marker[1];
        else if (marker[1].length >= fence.length) fence = null;
        continue;
      }
      if (fence === null && /^#{2,6}\s+\S/.test(line)) expected += 1;
    }
    const rendered = site.headingsByRoute.get(page.route).length;
    assert.equal(rendered, expected, `${page.route}: rendered ${rendered} headings, source has ${expected}`);
  }
});

// ------------------------------------------------------------ site assets

test('the documentation social card is a real 1200x630 PNG', () => {
  const preview = fs.readFileSync(path.join(ROOT, 'docs', 'og-default.png'));
  // Magic bytes first: a card that is secretly an SVG or a truncated download
  // fails silently at every preview service rather than at build time.
  assert.deepEqual([...preview.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(preview.subarray(12, 16).toString('ascii'), 'IHDR');
  assert.equal(preview.readUInt32BE(16), 1200);
  assert.equal(preview.readUInt32BE(20), 630);
});

test('every page points its social card at that image, with the declared size', () => {
  for (const [file, html] of site.files) {
    assert.ok(html.includes(`<meta property="og:image" content="${DEFAULT_SITE.url}og-default.png">`), file);
    assert.match(html, /<meta property="og:image:type" content="image\/png">/, file);
    assert.match(html, /<meta property="og:image:width" content="1200">/, file);
    assert.match(html, /<meta property="og:image:height" content="630">/, file);
    assert.match(html, /<meta property="og:image:alt" content="[^"]+">/, file);
    assert.match(html, /<meta name="twitter:image:alt" content="[^"]+">/, file);
  }
});

test('no page on this site asks a font CDN for anything', () => {
  const stylesheets = ['styles.css', 'docs.css'].map((name) => (
    fs.readFileSync(path.join(ROOT, 'docs', name), 'utf8')
  ));
  const landing = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
  for (const text of [...stylesheets, landing, ...site.files.values()]) {
    assert.ok(!/fonts\.(?:googleapis|gstatic)\.com/.test(text), 'a font CDN reference survived');
  }
  // Every self-hosted face has to actually be on disk, or the page silently
  // falls back to the system stack.
  const declared = [...stylesheets[0].matchAll(/url\("fonts\/([^"]+)"\)/g)].map((match) => match[1]);
  assert.ok(declared.length >= 5, `expected the site font faces, found ${declared.length}`);
  for (const file of declared) {
    const font = fs.readFileSync(path.join(ROOT, 'docs', 'fonts', file));
    assert.equal(font.subarray(0, 4).toString('ascii'), 'wOF2', `${file} is not a woff2`);
  }
});

// ------------------------------------------------------------ token palette

/**
 * WCAG 2.x relative luminance and contrast ratio, for `r g b` channel triples.
 *
 * The site stores colors in the same space-separated RGB-triple form the
 * product ships (design brief §3.6), so this reads triples rather than hex.
 *
 * @param {number[]} first
 * @param {number[]} second
 * @returns {number}
 */
function contrastRatio(first, second) {
  const luminance = (channels) => {
    const linear = channels
      .map((channel) => channel / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return (0.2126 * linear[0]) + (0.7152 * linear[1]) + (0.0722 * linear[2]);
  };
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

const TOKENS_CSS = fs.readFileSync(path.join(ROOT, 'docs', internals.TOKENS_FILE), 'utf8');

test('the committed token stylesheet matches design/tokens', () => {
  // The whole point of generating it: a token that moves in design/tokens/
  // and not here is a site wearing last month's palette. Same gate as the
  // committed pages above, and `build-pages --check` enforces it in CI.
  assert.equal(TOKENS_CSS.replace(/\r\n/g, '\n'), buildTokensCss());
});

test('the generated stylesheet declares every token it promises, and no more', () => {
  const declared = new Set([...TOKENS_CSS.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]));
  const promised = [...internals.SITE_COLOR_TOKENS, ...internals.SITE_SCALE_TOKENS];
  assert.deepEqual([...declared].sort(), [...new Set(promised)].sort());
});

test('every text container that can hold an identifier breaks it', () => {
  // A heading like "4. AUTO_DEPLOY_ENVIRONMENTS (push auto-deploy)" has no
  // break opportunity in it, and without this the whole page scrolls
  // sideways at 320px — the one place a documentation site cannot afford it.
  //
  // Two rules cover the whole surface, because `overflow-wrap` inherits:
  // `.prose` carries every container in a generated article (headings at
  // every level, paragraphs, list items, table cells), and the bare heading
  // rule carries the landing page, which has no `.prose`.
  const css = ['styles.css', 'docs.css']
    .map((name) => fs.readFileSync(path.join(ROOT, 'docs', name), 'utf8'))
    .join('\n');
  for (const selector of ['h1,\nh2,\nh3 {', '.prose {']) {
    const start = css.indexOf(selector);
    assert.ok(start > -1, `no rule found for ${selector}`);
    const block = css.slice(start, css.indexOf('}', start));
    assert.match(block, /overflow-wrap:\s*break-word/, `${selector} lets a long word overflow`);
  }
});

test('the handwritten stylesheets declare no token the generated one owns', () => {
  // Two declarations of one name is how a generated value gets quietly
  // overridden by a stale hand copy — the thing generating it removed.
  const owned = new Set([...internals.SITE_COLOR_TOKENS, ...internals.SITE_SCALE_TOKENS]);
  for (const name of ['styles.css', 'docs.css']) {
    const css = fs.readFileSync(path.join(ROOT, 'docs', name), 'utf8');
    for (const [, token] of css.matchAll(/^\s*(--[\w-]+):/gm)) {
      assert.ok(!owned.has(token), `docs/${name} redeclares the generated ${token}`);
    }
  }
});

/**
 * The two mode palettes docs/tokens.css declares, each resolved to channels.
 *
 * A palette block is any `:root { … }` that declares `--brand-surface-rgb`,
 * which skips the scale block above them. Values are either a triple or a
 * `var(--other-rgb)` alias, exactly as apps/web/src/generated/theme.css
 * writes them, so aliases are followed until they reach channels.
 *
 * @param {string} css
 * @returns {Array<Record<string, number[]>>} light first, then dark
 */
function paletteBlocks(css) {
  const blocks = [...css.matchAll(/:root\s*\{([^}]*)\}/g)]
    .map((match) => match[1])
    .filter((block) => block.includes('--brand-surface-rgb'));
  return blocks.map((block) => {
    const declared = Object.fromEntries(
      [...block.matchAll(/(--[\w-]+-rgb):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()]),
    );
    const resolve = (name, seen = new Set()) => {
      const value = declared[name];
      if (value === undefined || seen.has(name)) return null;
      const alias = value.match(/^var\(\s*(--[\w-]+)\s*\)$/);
      if (alias) return resolve(alias[1], new Set([...seen, name]));
      const channels = value.split(/\s+/).map(Number);
      return channels.length === 3 && channels.every(Number.isInteger) ? channels : null;
    };
    return Object.fromEntries(
      Object.keys(declared).map((name) => [name, resolve(name)]).filter(([, value]) => value),
    );
  });
}

test('the two mode palettes declare exactly the same tokens', () => {
  // Design brief §8.2: a half-applied dark mode is a bug, not a polish item.
  // The static site has no runtime to write `data-mode`, so this comparison is
  // what stands in for the product's dark-mode completeness test.
  const [light, dark] = paletteBlocks(TOKENS_CSS);
  assert.ok(Object.keys(light).length > 10, 'the light palette did not parse');
  assert.deepEqual(
    Object.keys(dark).sort(),
    Object.keys(light).sort(),
    'the light and dark palettes are not token-for-token symmetrical',
  );
});

test('printing a page from a dark screen gets the light edition', () => {
  // "Paper has no dark mode" (design-reference.md, Print) binds this site too,
  // and it is the reader on a dark screen who finds out. Every rule here reads
  // the ink, ground, and rule tokens, so re-pointing them under print media is
  // the whole switch.
  const [light, , print] = paletteBlocks(TOKENS_CSS);
  assert.ok(print, 'docs/tokens.css declares no print palette');
  assert.match(
    TOKENS_CSS,
    /@media print \{\n {2}:root \{\n {4}color-scheme: light;/,
    'the print block does not open on a light :root',
  );
  assert.deepEqual(
    Object.keys(print).sort(),
    Object.keys(light).sort(),
    'the print palette is not token-for-token the light one',
  );
  for (const name of Object.keys(light)) {
    assert.deepEqual(print[name], light[name], `${name} does not print its light value`);
  }

  // `prefers-color-scheme` still reports dark while printing, so the dark
  // block still matches and only source order settles it.
  assert.ok(
    TOKENS_CSS.indexOf('@media print') > TOKENS_CSS.indexOf('@media (prefers-color-scheme: dark)'),
    'the print block does not come after the dark block, so dark would win on paper',
  );
});

test('the token palette clears the contrast ratios its roles promise', () => {
  const [light, dark] = paletteBlocks(TOKENS_CSS);

  // Every foreground/background pair this site actually renders. Text pairs
  // clear 4.5:1; the control boundary and the strong rule are non-text UI and
  // clear 3:1 (interface guidelines, Colors).
  const text = [
    ['--color-text-primary-rgb', '--color-surface-rgb'],
    ['--color-text-primary-rgb', '--color-surface-alt-rgb'],
    ['--color-text-secondary-rgb', '--color-surface-rgb'],
    ['--color-text-secondary-rgb', '--color-surface-alt-rgb'],
    ['--folio-text-rgb', '--color-surface-rgb'],
    ['--color-accent-rgb', '--color-surface-rgb'],
    ['--color-accent-rgb', '--color-surface-alt-rgb'],
    ['--semantic-success-rgb', '--color-surface-rgb'],
    ['--semantic-warning-rgb', '--color-surface-rgb'],
    // The primary button inverts the page: surface ink on the ink ground.
    ['--color-surface-rgb', '--color-text-primary-rgb'],
    ['--color-surface-rgb', '--color-accent-rgb'],
  ];
  const nonText = [
    ['--color-border-control-rgb', '--color-surface-rgb'],
    ['--color-border-control-rgb', '--color-surface-alt-rgb'],
    ['--rule-strong-rgb', '--color-surface-rgb'],
    ['--color-accent-rgb', '--color-surface-rgb'],
  ];

  for (const [mode, palette] of [['light', light], ['dark', dark]]) {
    for (const [foreground, background] of text) {
      const ratio = contrastRatio(palette[foreground], palette[background]);
      assert.ok(ratio >= 4.5, `${mode}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1`);
      assert.ok(ratio <= 21, `${mode}: ${foreground} on ${background} exceeds 21:1`);
    }
    for (const [foreground, background] of nonText) {
      const ratio = contrastRatio(palette[foreground], palette[background]);
      assert.ok(ratio >= 3, `${mode}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1`);
    }
  }
});

test('every color the stylesheets use is declared by both palettes', () => {
  // The other half of §8.2: a rule that reads a token no palette declares
  // paints nothing in one mode and something in the other.
  const css = ['styles.css', 'docs.css']
    .map((name) => fs.readFileSync(path.join(ROOT, 'docs', name), 'utf8'))
    .join('\n');
  const [light, dark] = paletteBlocks(TOKENS_CSS);
  const used = new Set([...css.matchAll(/rgb\(var\((--[\w-]+-rgb)\)\)/g)].map((match) => match[1]));
  assert.ok(used.size > 5, 'no color usage parsed');
  for (const name of used) {
    assert.ok(name in light, `light palette does not declare ${name}`);
    assert.ok(name in dark, `dark palette does not declare ${name}`);
  }
});

test('contrastRatio matches the values WCAG defines', () => {
  // The endpoints of the scale, not colors the design uses.
  const black = [0, 0, 0];
  const white = [255, 255, 255];
  assert.equal(contrastRatio(black, white), 21);
  assert.equal(contrastRatio(white, white), 1);
});

// -------------------------------------------------------- write behaviour

test('a write rebuilds the output directory from empty, dropping a renamed route', () => {
  // Into a scratch directory, never docs/docs: other test files read the
  // committed site, and node --test runs files in parallel.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'build-pages-write-'));
  try {
    const stale = path.join(scratch, 'removed-route', 'index.html');
    fs.mkdirSync(path.dirname(stale), { recursive: true });
    fs.writeFileSync(stale, '<!doctype html><html></html>');
    assert.ok(compare(site.files, scratch).unexpected.includes('removed-route/index.html'));

    internals.writeSite(site.files, scratch);

    assert.equal(fs.existsSync(stale), false, 'a stale route survived the rebuild');
    assert.deepEqual(compare(site.files, scratch), { differences: [], unexpected: [] });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('an escaping route is refused with the existing output untouched', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'build-pages-escape-'));
  try {
    const keep = path.join(scratch, 'index.html');
    fs.writeFileSync(keep, 'existing');
    assert.throws(
      () => internals.writeSite(new Map([['../escape.html', 'x']]), scratch),
      /escapes docs\/docs/,
    );
    assert.equal(fs.readFileSync(keep, 'utf8'), 'existing', 'the output was deleted before the check');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('a route that escapes the output directory is refused before anything is deleted', () => {
  const escapes = ['../escape/index.html', '/etc/passwd', ''];
  for (const name of escapes) {
    assert.throws(() => internals.resolveOutputPath(OUTPUT_DIR, name), /escapes docs\/docs/, name);
  }
  assert.equal(
    internals.resolveOutputPath(OUTPUT_DIR, 'overview/index.html'),
    path.join(OUTPUT_DIR, 'overview', 'index.html'),
  );
});

// ------------------------------------------------------------ site address

test('the site renders for both bases: the project path and a custom domain at /', () => {
  for (const address of [DEFAULT_SITE, CUSTOM_DOMAIN_SITE]) {
    const built = buildSite({ site: address });
    assert.deepEqual(built.errors, [], address.url);
    for (const [file, html] of built.files) {
      const label = `${address.url} ${file}`;
      const route = file.replace(/index\.html$/, '');
      assert.ok(html.includes(`<link rel="canonical" href="${address.docsUrl}${route}">`), label);
      assert.ok(html.includes(`<meta property="og:url" content="${address.docsUrl}${route}">`), label);
      assert.ok(html.includes(`<meta property="og:image" content="${address.url}og-default.png">`), label);
      assert.ok(html.includes(`<meta name="twitter:image" content="${address.url}og-default.png">`), label);
      assert.ok(html.includes(`<link rel="icon" type="image/svg+xml" href="${address.base}favicon.svg">`), label);
      assert.ok(html.includes(`href="${address.demoBase}"`), `${label}: missing the demo link`);
      for (const match of html.matchAll(/(?:href|src)="(\/[^"]*)"/g)) {
        const href = match[1];
        assert.ok(href.startsWith(address.base), `${label}: ${href} is outside ${address.base}`);
        // The same mapping the link checker applies on the deployed site.
        const resolved = localTargetPath(path.join(OUTPUT_DIR, file), href, ROOT, address.base);
        assert.equal(resolved.error, undefined, `${label}: ${href}`);
        if (isUnbuiltDeployTarget(resolved.path, ROOT)) continue;
        // Both addresses publish the same routes, so the committed tree answers for either.
        assert.ok(fs.existsSync(resolved.path), `${label}: ${href} goes nowhere`);
      }
    }
    if (address.base === '/') {
      for (const [file, html] of built.files) {
        assert.ok(!/(?:href|src)="\/eventrunner\//.test(html), `${file} still links under /eventrunner/`);
      }
    }
  }
});

test('the landing pages move to the configured address and nothing else changes', () => {
  const custom = buildSite({ site: CUSTOM_DOMAIN_SITE });
  const landing = custom.landingPages.get('index.html');
  assert.equal(landingSiteUrl(landing), CUSTOM_DOMAIN_SITE.url);
  for (const tag of [
    '<link rel="canonical" href="https://docs.eventrunner.org/">',
    '<meta property="og:url" content="https://docs.eventrunner.org/">',
    '<meta property="og:image" content="https://docs.eventrunner.org/social-preview.png">',
    '<meta name="twitter:image" content="https://docs.eventrunner.org/social-preview.png">',
  ]) {
    assert.ok(landing.includes(tag), tag);
  }
  const videos = custom.landingPages.get('videos/index.html');
  assert.ok(videos.includes('<link rel="canonical" href="https://docs.eventrunner.org/videos/">'));
  for (const text of custom.landingPages.values()) {
    assert.ok(!text.includes(DEFAULT_SITE.url), 'a landing page kept the old address');
  }
  // The move changes only the address: every other byte stays as written.
  const committed = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
  assert.equal(rebaseLandingPage(landing, CUSTOM_DOMAIN_SITE.url, DEFAULT_SITE.url), committed);

  // The committed landing pages are already at the committed default address.
  assert.deepEqual(compareLandingPages(site.landingPages, path.join(ROOT, 'docs')), []);
  assert.deepEqual(
    compareLandingPages(custom.landingPages, path.join(ROOT, 'docs')),
    [...internals.LANDING_PAGES],
  );
});

test('the support name and address come from settings, and are refused when incomplete', () => {
  const page = '<span data-support-name>Team</span> <a data-support-email href="mailto:a@b.co">a@b.co</a>';
  assert.deepEqual(supportContact({}), { contact: null, errors: [] });
  assert.equal(supportContact({ PAGES_SUPPORT_NAME: 'A Person' }).errors.length, 1);
  assert.equal(supportContact({ PAGES_SUPPORT_NAME: 'A Person', PAGES_SUPPORT_EMAIL: 'not an address' }).errors.length, 1);
  const { contact } = supportContact({ PAGES_SUPPORT_NAME: 'A & B', PAGES_SUPPORT_EMAIL: 'help@example.org' });
  assert.equal(
    withSupportContact(page, contact),
    '<span data-support-name>A &amp; B</span> <a data-support-email href="mailto:help@example.org">help@example.org</a>',
  );
  assert.equal(withSupportContact(page, null), page);
  for (const [input, expected] of [
    ['<a class="btn" data-support-email href="mailto:a@b.co">Email a@b.co</a>', '<a class="btn" data-support-email href="mailto:help@example.org">Email help@example.org</a>'],
    ['<a href="mailto:a@b.co" data-support-email class="text-link">a@b.co</a>', '<a href="mailto:help@example.org" data-support-email class="text-link">help@example.org</a>'],
  ]) {
    assert.equal(withSupportContact(input, contact), expected);
  }
  for (const name of ['index.html', 'support/index.html', 'privacy/index.html', 'terms-of-service/index.html']) {
    const text = fs.readFileSync(path.join(ROOT, 'docs', name), 'utf8');
    assert.match(text, /data-support-email/, `${name} should take the support address from settings`);
  }
});

test('a landing page without a canonical address is an error', () => {
  assert.equal(landingSiteUrl('<html><head></head></html>'), null);
  assert.equal(landingSiteUrl('<link rel="canonical" href="http://insecure.example/">'), null);
  assert.equal(
    landingSiteUrl('<link rel="canonical" href="https://docs.example.org/">'),
    'https://docs.example.org/',
  );
});

test('a link to the github.io project address follows the configured address', () => {
  const resolveFor = (address) => linkResolver({
    source: 'README.md',
    routes: routesBySource(address.docsBase),
    departures: [],
    errors: [],
    site: address,
  });
  const legacy = 'https://centercoopmedia.github.io/eventrunner/demo/#/specimen';
  const current = 'https://eventrunner.org/demo/#/specimen';
  const projectPath = pagesSite({ PAGES_BASE_URL: 'https://centercoopmedia.github.io/eventrunner/' });
  assert.equal(resolveFor(projectPath)(legacy), legacy);
  assert.equal(resolveFor(projectPath)(current), legacy);
  assert.equal(resolveFor(DEFAULT_SITE)(legacy), current);
  assert.equal(resolveFor(DEFAULT_SITE)(current), current);
  assert.equal(resolveFor(CUSTOM_DOMAIN_SITE)(current), 'https://docs.eventrunner.org/demo/#/specimen');
  assert.equal(resolveFor(CUSTOM_DOMAIN_SITE)(legacy), 'https://docs.eventrunner.org/demo/#/specimen');
  assert.equal(
    resolveFor(CUSTOM_DOMAIN_SITE)('docs/handbook/faq.md'),
    '/docs/handbook/faq/',
  );
});
