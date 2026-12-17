'use strict';

// Argument handling for the static demo build (scripts/build-demo.cjs).
// The build itself is a vite invocation and is exercised by running it; what
// is worth pinning here is the two guards that make the script safe to run
// unattended — the trailing-slash normalization Vite silently depends on, and
// the refusal to delete anything outside the repository — plus the pure
// directory-diff logic --check uses to prove two builds are identical
// (issue #94), and the rule that docs/demo/ is build output git never
// tracks. The build and the budget are exercised by running the CLI for
// real; see the ci.yml `demo` job and .github/workflows/pages.yml.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  parseArgs,
  buildCommand,
  normalizeLineEndings,
  resolveOutDir,
  compareDirs,
  listFilesRecursive,
  DEFAULT_BASE,
  DEFAULT_OUT,
  DEMO_ORIGIN,
  DEMO_FIREBASE_ENV,
  UsageError,
  main,
  demoHeadMetadata,
} = require('./build-demo.cjs');

const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

test('docs/demo is build output: git ignores it and tracks none of it', () => {
  const git = (...args) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.match(git('check-ignore', '-v', '--no-index', 'docs/demo/index.html'), /^\.gitignore:\d+:docs\/demo\//);
  assert.equal(git('ls-files', '--', 'docs/demo').trim(), '');
});

test('static demo metadata identifies the historical fixture and escapes source text', () => {
  const html = '<head><title>Event site</title><link rel="icon" href="/branding/favicon.svg" /></head>';
  const snapshot = { event: { name: 'NC News & Information Summit', seo: { description: 'Historical "2026" program', defaultOgImagePath: 'branding/nclocal-og.png' } }, theme: { logos: { favicon: 'branding/nclocal-favicon.svg' } } };
  const result = demoHeadMetadata(html, snapshot, 'https://example.org/demo');
  assert.match(result, /NC News &amp; Information Summit · Past-event demo/);
  assert.match(result, /Historical &quot;2026&quot; program/);
  assert.match(result, /content="https:\/\/example.org\/demo\/branding\/nclocal-og.png"/);
  assert.match(result, /href="https:\/\/example.org\/demo\/branding\/nclocal-favicon.svg"/);
  assert.match(result, /property="og:image:width" content="1200"/);
  assert.match(result, /property="og:image:height" content="630"/);
  assert.match(result, /name="twitter:description" content="Historical &quot;2026&quot; program"/);
});

test('defaults target the custom domain and docs/demo', () => {
  const options = parseArgs([], {});
  assert.equal(DEFAULT_BASE, '/demo/');
  assert.equal(options.base, '/demo/');
  assert.equal(options.origin, 'https://eventrunner.org');
  assert.equal(options.out, DEFAULT_OUT);
  assert.equal(options.dryRun, false);
  assert.ok(DEFAULT_BASE.endsWith('/'));
});

test('the base and origin follow the Pages site address for both bases', () => {
  // A custom domain serves the site from `/`, so the demo sits at /demo/.
  const custom = parseArgs([], { PAGES_BASE_URL: 'https://docs.eventrunner.org/' });
  assert.equal(custom.base, '/demo/');
  assert.equal(custom.origin, 'https://docs.eventrunner.org');
  const project = parseArgs([], { PAGES_BASE_URL: 'https://centercoopmedia.github.io/eventrunner/' });
  assert.equal(project.base, '/eventrunner/demo/');
  assert.equal(project.origin, 'https://centercoopmedia.github.io');
  // --base still wins over the address's own demo path.
  assert.equal(parseArgs(['--base', '/x/'], { PAGES_BASE_URL: 'https://docs.eventrunner.org/' }).base, '/x/');
  assert.throws(() => parseArgs([], { PAGES_BASE_URL: 'http://docs.eventrunner.org/' }), UsageError);
});

test('a base without a trailing slash is normalized', () => {
  assert.equal(parseArgs(['--base', '/eventrunner/demo']).base, '/eventrunner/demo/');
  assert.equal(parseArgs(['--base=/x']).base, '/x/');
});

test('uses the bundled npm CLI without a Windows shell', () => {
  assert.deepEqual(
    buildCommand('/eventrunner/demo/', {
      platform: 'win32',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
    }),
    {
      command: 'C:\\Program Files\\nodejs\\node.exe',
      args: [
        path.win32.join('C:\\Program Files\\nodejs', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        'run', 'build', '-w', 'apps/web', '--', '--base', '/eventrunner/demo/',
      ],
    },
  );
});

test('normalizes generated text output to LF line endings', () => {
  assert.equal(normalizeLineEndings('first\r\nsecond\rthird\n'), 'first\nsecond\nthird\n');
});

test('--out and --dry-run parse in both forms', () => {
  assert.equal(parseArgs(['--out', 'docs/preview']).out, 'docs/preview');
  assert.equal(parseArgs(['--out=docs/preview']).out, 'docs/preview');
  assert.equal(parseArgs(['--dry-run']).dryRun, true);
});

test('unknown arguments and missing values are usage errors', () => {
  assert.throws(() => parseArgs(['--nope']), UsageError);
  assert.throws(() => parseArgs(['--out']), UsageError);
  assert.throws(() => parseArgs(['--base', '--dry-run']), UsageError);
});

test('the output directory must be inside the repository', () => {
  assert.equal(resolveOutDir('docs/demo'), path.join(REPO_ROOT, 'docs', 'demo'));
  assert.throws(() => resolveOutDir('/tmp/anywhere'), UsageError);
  assert.throws(() => resolveOutDir('../outside'), UsageError);
  // The repository root itself would be an rm -rf of the checkout.
  assert.throws(() => resolveOutDir('.'), UsageError);
});

test('the placeholder Firebase env carries no real credential', () => {
  const values = Object.values(DEMO_FIREBASE_ENV).join(' ');
  assert.match(values, /demo/);
  assert.doesNotMatch(values, /AIza/); // shape of a real web API key
  assert.equal(DEMO_FIREBASE_ENV.VITE_FIREBASE_PROJECT_ID, 'demo-run-of-show');
});

test('--check parses as a boolean flag, off by default', () => {
  assert.equal(parseArgs([]).check, false);
  assert.equal(parseArgs(['--check']).check, true);
  assert.equal(parseArgs(['--check', '--dry-run']).check, true);
});

function withTempDirs(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'build-demo-compare-test-'));
  const a = path.join(root, 'a');
  const b = path.join(root, 'b');
  fs.mkdirSync(a, { recursive: true });
  fs.mkdirSync(b, { recursive: true });
  try {
    fn(a, b);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('compareDirs: identical trees (incl. nested dirs) drift-free', () => {
  withTempDirs((a, b) => {
    fs.mkdirSync(path.join(a, 'assets'));
    fs.mkdirSync(path.join(b, 'assets'));
    fs.writeFileSync(path.join(a, 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(b, 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(a, 'assets', 'app-abc123.js'), 'console.log(1)');
    fs.writeFileSync(path.join(b, 'assets', 'app-abc123.js'), 'console.log(1)');

    const result = compareDirs(a, b);
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.extra, []);
    assert.deepEqual(result.differing, []);
    assert.deepEqual(result.drifted, []);
  });
});

test('compareDirs: detects a changed file (edited source, stale commit)', () => {
  withTempDirs((a, b) => {
    fs.writeFileSync(path.join(a, 'index.html'), 'old content');
    fs.writeFileSync(path.join(b, 'index.html'), 'new content');

    const result = compareDirs(a, b);
    assert.deepEqual(result.differing, ['index.html']);
    assert.equal(result.drifted.length, 1);
    assert.match(result.drifted[0], /^changed:\s+index\.html$/);
  });
});

test('compareDirs: detects a renamed content-hashed asset as missing + extra', () => {
  withTempDirs((a, b) => {
    fs.mkdirSync(path.join(a, 'assets'));
    fs.mkdirSync(path.join(b, 'assets'));
    fs.writeFileSync(path.join(a, 'assets', 'app-oldhash.js'), 'console.log(1)');
    fs.writeFileSync(path.join(b, 'assets', 'app-newhash.js'), 'console.log(2)');

    const result = compareDirs(a, b);
    assert.deepEqual(result.missing, ['assets/app-oldhash.js']);
    assert.deepEqual(result.extra, ['assets/app-newhash.js']);
    assert.equal(result.drifted.length, 2);
  });
});

test('compareDirs: binary-safe (does not compare as utf8 text)', () => {
  withTempDirs((a, b) => {
    const bytes = Buffer.from([0x00, 0xff, 0x10, 0x80]);
    fs.writeFileSync(path.join(a, 'font.woff2'), bytes);
    fs.writeFileSync(path.join(b, 'font.woff2'), Buffer.from(bytes));

    const result = compareDirs(a, b);
    assert.deepEqual(result.drifted, []);
  });
});

test('listFilesRecursive: nested paths use forward slashes, missing dir is empty', () => {
  withTempDirs((a) => {
    fs.mkdirSync(path.join(a, 'nested', 'deeper'), { recursive: true });
    fs.writeFileSync(path.join(a, 'nested', 'deeper', 'f.txt'), 'x');

    assert.deepEqual(listFilesRecursive(a), ['nested/deeper/f.txt']);
    assert.deepEqual(listFilesRecursive(path.join(a, 'does-not-exist')), []);
  });
});

// --- site files (scripts/write-site-files.cjs) -------------------------------
//
// The demo needs a real public URL — GitHub Pages serves it under a
// subpath, not a domain of its own — so its sitemap/robots/manifest can
// carry working absolute URLs. Whether the write actually happens, and
// produces correct output, is exercised by running the real CLI (`npm run
// build:demo` / `node scripts/build-demo.cjs --check`), the same as every
// other end-to-end demo-build behavior this file's own header describes.

test('the demo public URL is derived from the committed site address', () => {
  assert.equal(DEMO_ORIGIN, 'https://eventrunner.org');
});

test('main is exported as an async function, for the site-files write it now awaits', () => {
  assert.equal(typeof main, 'function');
  assert.equal(main.constructor.name, 'AsyncFunction');
});

test('an unknown flag is still refused before any build or site-files write is attempted', async () => {
  const code = await main(['--bogus']);
  assert.equal(code, 2);
});
