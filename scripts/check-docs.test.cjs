'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { checkMarkdownLinks, checkPages, checkRepository, localTargetPath } = require('./check-docs.cjs');
const { parsePagesBaseUrl } = require('./lib/pages-site.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');

function withTempRoot(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-docs-test-'));
  try {
    fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const SITE = 'https://centercoopmedia.github.io/eventrunner/';
// The two site addresses #514 moves between: the github.io project path, and
// a custom domain that serves from `/`.
const PROJECT_PATH_SITE = parsePagesBaseUrl(SITE);
const CUSTOM_DOMAIN_SITE = parsePagesBaseUrl('https://docs.eventrunner.org/');

// A generated page carrying the full public-metadata set, for the cases where
// its presence is scaffolding rather than the thing under test.
function generatedPage(title, canonical, prefix = '../..', site = SITE) {
  return [
    '<!doctype html><html lang="en"><head>',
    '<meta name="viewport" content="width=device-width">',
    `<meta name="description" content="${title}"><title>${title}</title>`,
    `<link rel="icon" type="image/svg+xml" href="${prefix}/favicon.svg">`,
    `<link rel="canonical" href="${canonical}">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${title}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:url" content="${canonical}">`,
    `<meta property="og:image" content="${site}og-default.png">`,
    '<meta property="og:image:type" content="image/png">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    `<meta property="og:image:alt" content="${title}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${title}">`,
    `<meta name="twitter:description" content="${title}">`,
    `<meta name="twitter:image" content="${site}og-default.png">`,
    `<meta name="twitter:image:alt" content="${title}">`,
    '</head><body>',
  ].join('');
}

// A landing page that satisfies every check, so a test about something else
// is not also re-asserting the metadata list. It brings the documentation hub
// its entry-point link has to reach.
function writeLanding(root, body = '', site = SITE) {
  fs.mkdirSync(path.join(root, 'docs', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.writeFileSync(
    path.join(root, 'docs', 'docs', 'index.html'),
    `${generatedPage('Documentation', `${site}docs/`, '..', site)}</body></html>`,
  );
  fs.writeFileSync(path.join(root, 'docs', 'index.html'), [
    '<!doctype html><html lang="en"><head>',
    '<meta name="viewport" content="width=device-width">',
    '<meta name="description" content="Event CMS"><title>Docs</title>',
    '<link rel="icon" type="image/svg+xml" href="favicon.svg">',
    `<link rel="canonical" href="${site}">`,
    '<meta property="og:type" content="website">',
    '<meta property="og:title" content="Event Runner">',
    '<meta property="og:description" content="Event CMS">',
    `<meta property="og:url" content="${site}">`,
    `<meta property="og:image" content="${site}og-default.png">`,
    '<meta property="og:image:type" content="image/png">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta property="og:image:alt" content="Event Runner">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="Event Runner">',
    '<meta name="twitter:description" content="Event CMS">',
    `<meta name="twitter:image" content="${site}og-default.png">`,
    '<meta name="twitter:image:alt" content="Event Runner">',
    '</head><body><a href="./docs/">Documentation</a>',
    body,
    '</body></html>',
  ].join(''));
}

test('the repository documentation passes link and Pages checks', () => {
  assert.deepEqual(checkRepository(REPO_ROOT), []);
});

test('missing relative Markdown targets are reported', () => {
  withTempRoot((root) => {
    fs.writeFileSync(path.join(root, 'README.md'), '[missing](missing.md)\n');
    assert.deepEqual(checkMarkdownLinks(root), ['README.md: missing missing.md']);
  });
});

test('missing reference-style Markdown targets are reported through their definitions', () => {
  withTempRoot((root) => {
    fs.writeFileSync(
      path.join(root, 'README.md'),
      'Read the [staff guide][guide].\n\n[guide]: handbook/missing.md\n',
    );

    assert.deepEqual(checkMarkdownLinks(root), ['README.md: missing handbook/missing.md']);
  });
});

test('local task and agent-state notes are outside the published documentation scope', () => {
  withTempRoot((root) => {
    for (const directory of ['tasks', '.claude']) {
      fs.mkdirSync(path.join(root, directory));
      fs.writeFileSync(path.join(root, directory, 'private.md'), '[missing](missing.md)\n');
    }

    assert.deepEqual(checkMarkdownLinks(root), []);
  });
});

test('Pages markup checks report missing required metadata', () => {
  withTempRoot((root) => {
    fs.mkdirSync(path.join(root, 'docs'));
    fs.writeFileSync(
      path.join(root, 'docs', 'index.html'),
      '<html><head><title>Example</title></head><body></body></html>',
    );
    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), [
      'docs/index.html: missing doctype',
      'docs/index.html: missing language',
      'docs/index.html: missing viewport',
      'docs/index.html: missing description',
      'docs/index.html: missing favicon',
      'docs/index.html: missing canonical',
      'docs/index.html: missing og:title',
      'docs/index.html: missing og:description',
      'docs/index.html: missing og:type',
      'docs/index.html: missing og:url',
      'docs/index.html: missing og:image',
      'docs/index.html: missing og:image:type',
      'docs/index.html: missing og:image:width',
      'docs/index.html: missing og:image:height',
      'docs/index.html: missing og:image:alt',
      'docs/index.html: missing twitter:card',
      'docs/index.html: missing twitter:title',
      'docs/index.html: missing twitter:description',
      'docs/index.html: missing twitter:image',
      'docs/index.html: missing twitter:image:alt',
      'docs/index.html: missing documentation entry point',
    ]);
  });
});

test('Pages checks map the Eventrunner base and scan generated HTML', () => {
  withTempRoot((root) => {
    const generated = path.join(root, 'docs', 'docs', 'admin-guide', 'index.html');
    const asset = path.join(root, 'docs', 'demo', 'assets', 'app.js');
    fs.mkdirSync(path.dirname(generated), { recursive: true });
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    fs.writeFileSync(asset, '');
    writeLanding(root, '<a href="/eventrunner/docs/admin-guide/">Guide</a>');
    fs.writeFileSync(
      generated,
      `${generatedPage('Guide', `${SITE}docs/admin-guide/`)}<script src="/eventrunner/demo/assets/app.js"></script></body></html>`,
    );

    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), []);
    const resolved = localTargetPath(generated, '/eventrunner/docs/admin-guide/', root, PROJECT_PATH_SITE.base);
    assert.equal(resolved.error, undefined);
    assert.equal(resolved.path, path.join(root, 'docs', 'docs', 'admin-guide'));
  });
});

test('Pages checks map both site bases: the project path and a custom domain at /', () => {
  for (const site of [PROJECT_PATH_SITE, CUSTOM_DOMAIN_SITE]) {
    withTempRoot((root) => {
      const generated = path.join(root, 'docs', 'docs', 'admin-guide', 'index.html');
      const asset = path.join(root, 'docs', 'demo', 'assets', 'app.js');
      fs.mkdirSync(path.dirname(generated), { recursive: true });
      fs.mkdirSync(path.dirname(asset), { recursive: true });
      fs.writeFileSync(asset, '');
      writeLanding(root, `<a href="${site.docsBase}admin-guide/">Guide</a><a href="${site.base}">Home</a>`, site.url);
      fs.writeFileSync(
        generated,
        `${generatedPage('Guide', `${site.docsUrl}admin-guide/`, '../..', site.url)}` +
        `<script src="${site.demoBase}assets/app.js"></script></body></html>`,
      );

      assert.deepEqual(checkPages(root, site), [], site.url);
      const resolved = localTargetPath(generated, `${site.docsBase}admin-guide/`, root, site.base);
      assert.equal(resolved.error, undefined, site.url);
      assert.equal(resolved.path, path.join(root, 'docs', 'docs', 'admin-guide'), site.url);
      assert.equal(localTargetPath(generated, site.base, root, site.base).path, path.join(root, 'docs'), site.url);
      assert.equal(
        localTargetPath(generated, `${site.demoBase}assets/app.js`, root, site.base).path,
        asset,
        site.url,
      );
    });
  }
});

test('a site built for one address fails the checks for the other', () => {
  withTempRoot((root) => {
    writeLanding(root, '<a href="/eventrunner/docs/">Docs</a>');

    assert.deepEqual(checkPages(root, CUSTOM_DOMAIN_SITE), [
      'docs/index.html: missing canonical',
      'docs/index.html: missing og:url',
      'docs/index.html: missing og:image',
      'docs/index.html: missing twitter:image',
      'docs/docs/index.html: missing canonical under the site address',
      'docs/docs/index.html: missing og:url under the site address',
      'docs/docs/index.html: missing og:image under the site address',
      // Under `/`, the old project path is an ordinary path, and docs/ has no eventrunner/.
      'docs/index.html: missing /eventrunner/docs/',
    ]);
  });
  withTempRoot((root) => {
    writeLanding(root, '<a href="/docs/">Docs</a>', CUSTOM_DOMAIN_SITE.url);

    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), [
      'docs/index.html: missing canonical',
      'docs/index.html: missing og:url',
      'docs/index.html: missing og:image',
      'docs/index.html: missing twitter:image',
      'docs/docs/index.html: missing canonical under the site address',
      'docs/docs/index.html: missing og:url under the site address',
      'docs/docs/index.html: missing og:image under the site address',
      'docs/index.html: /docs/ (unsupported root-relative path (expected /eventrunner/))',
    ]);
  });
});

test('links into the deploy-built demo are checked only once a local build exists', () => {
  withTempRoot((root) => {
    writeLanding(root, '<a href="./demo/">Demo</a><a href="./demo/#/specimen">Specimen</a><a href="./missing/">Missing</a>');
    // The Pages workflow builds docs/demo; a clean checkout has none.
    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), ['docs/index.html: missing ./missing/']);

    fs.mkdirSync(path.join(root, 'docs', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'demo', 'index.html'), '<html><body><script src="./assets/app.js"></script></body></html>');
    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), [
      'docs/demo/index.html: missing ./assets/app.js',
      'docs/index.html: missing ./missing/',
    ]);
  });
});

test('generated documentation pages require complete public metadata while the issue 109 demo remains excluded', () => {
  withTempRoot((root) => {
    fs.mkdirSync(path.join(root, 'docs', 'docs', 'guide'), { recursive: true });
    fs.mkdirSync(path.join(root, 'docs', 'demo'), { recursive: true });
    writeLanding(root);
    fs.writeFileSync(path.join(root, 'docs', 'demo', 'index.html'), '<html><body>Demo metadata is owned by issue 109.</body></html>');
    fs.writeFileSync(
      path.join(root, 'docs', 'docs', 'guide', 'index.html'),
      '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><meta name="description" content="Guide"><title>Guide</title><link rel="icon" type="image/svg+xml" href="../../favicon.svg"></head><body></body></html>',
    );

    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), [
      'docs/docs/guide/index.html: missing canonical',
      'docs/docs/guide/index.html: missing og:title',
      'docs/docs/guide/index.html: missing og:description',
      'docs/docs/guide/index.html: missing og:type',
      'docs/docs/guide/index.html: missing og:url',
      'docs/docs/guide/index.html: missing og:image',
      'docs/docs/guide/index.html: missing og:image:type',
      'docs/docs/guide/index.html: missing og:image:width',
      'docs/docs/guide/index.html: missing og:image:height',
      'docs/docs/guide/index.html: missing og:image:alt',
      'docs/docs/guide/index.html: missing twitter:card',
      'docs/docs/guide/index.html: missing twitter:title',
      'docs/docs/guide/index.html: missing twitter:description',
      'docs/docs/guide/index.html: missing twitter:image',
      'docs/docs/guide/index.html: missing twitter:image:alt',
      'docs/docs/guide/index.html: missing canonical under the site address',
      'docs/docs/guide/index.html: missing og:url under the site address',
      'docs/docs/guide/index.html: missing og:image under the site address',
    ]);
  });
});

test('documentation checks reject unsafe and unsupported URL schemes', () => {
  withTempRoot((root) => {
    writeLanding(root, '<a href="javascript:alert(1)">Bad</a><a href="data:text/plain,unsafe">Data</a><a href="vbscript:msgbox(1)">VB</a><a href="ftp://example.test/file">FTP</a>');

    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), [
      'docs/index.html: javascript:alert(1) (unsupported URL scheme: javascript:)',
      'docs/index.html: data:text/plain,unsafe (unsupported URL scheme: data:)',
      'docs/index.html: vbscript:msgbox(1) (unsupported URL scheme: vbscript:)',
      'docs/index.html: ftp://example.test/file (unsupported URL scheme: ftp:)',
    ]);
    assert.equal(localTargetPath(path.join(root, 'docs', 'index.html'), 'https://example.test/', root), null);
    assert.equal(localTargetPath(path.join(root, 'docs', 'index.html'), 'mailto:ops@example.test', root), null);
  });
});

test('Pages checks reject unsupported root-relative paths', () => {
  withTempRoot((root) => {
    writeLanding(root, '<script src="/other-site/app.js"></script>');
    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), [
      'docs/index.html: /other-site/app.js (unsupported root-relative path (expected /eventrunner/))',
    ]);
  });
});

test('Pages checks require index.html for relative directory links', () => {
  withTempRoot((root) => {
    fs.mkdirSync(path.join(root, 'docs', 'guide'), { recursive: true });
    writeLanding(root, '<a href="guide/">Guide</a>');

    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), ['docs/index.html: missing guide/']);
  });
});

test('Pages checks refuse a site link into the folders Pages does not serve', () => {
  withTempRoot((root) => {
    for (const dir of ['plans', 'pr-evidence/pr-1']) {
      fs.mkdirSync(path.join(root, 'docs', dir), { recursive: true });
    }
    fs.writeFileSync(path.join(root, 'docs', 'plans', 'plan.md'), '# Plan\n');
    fs.writeFileSync(path.join(root, 'docs', 'pr-evidence', 'pr-1', 'index.html'), '<a href="../../plans/plan.md">Plan</a>');
    writeLanding(root, [
      '<a href="./plans/plan.md">Plan</a>',
      '<a href="/eventrunner/pr-evidence/pr-1/">Evidence</a>',
      '<a href="https://github.com/CenterCoopMedia/eventrunner/blob/main/docs/plans/plan.md">Plan on GitHub</a>',
    ].join(''));

    // The files stay in the repository, so only the link is wrong. A page
    // inside those folders is not served, so its own links are not refused.
    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), [
      'docs/index.html: ./plans/plan.md (Pages does not serve docs/plans; link to the file on GitHub)',
      'docs/index.html: /eventrunner/pr-evidence/pr-1/ (Pages does not serve docs/pr-evidence; link to the file on GitHub)',
    ]);
  });
});

test('Pages checks refuse raw source links even when the file is present in the checkout', () => {
  withTempRoot((root) => {
    fs.mkdirSync(path.join(root, 'docs', 'adr'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'adr', 'decision.md'), '# Decision\n');
    fs.writeFileSync(path.join(root, 'docs', 'DEPLOY_RUNBOOK.md'), '# Deploy\n');
    fs.writeFileSync(path.join(root, 'README.md'), '# Repository\n');
    writeLanding(root, [
      '<a href="./adr/decision.md">Decision</a>',
      '<a href="./DEPLOY_RUNBOOK.md">Deploy</a>',
      '<a href="../README.md">Repository overview</a>',
      '<a href="https://github.com/CenterCoopMedia/eventrunner/blob/main/docs/adr/decision.md">Decision on GitHub</a>',
    ].join(''));
    assert.deepEqual(checkPages(root, PROJECT_PATH_SITE), [
      'docs/index.html: ./adr/decision.md (Pages does not serve docs/adr/decision.md; link to the file on GitHub)',
      'docs/index.html: ./DEPLOY_RUNBOOK.md (Pages does not serve docs/DEPLOY_RUNBOOK.md; link to the file on GitHub)',
      'docs/index.html: ../README.md (Pages does not serve README.md; link to the file on GitHub)',
    ]);
  });
});
