'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkBudget, hashedNameRewriter, measureBundle, parseStaticImports } = require('./bundle-budget.cjs');

test('parseStaticImports excludes dynamic imports', () => {
  assert.deepEqual(
    parseStaticImports(
      'import"./side.js";import{a}from"./shared.js";export{b}from"./export.js";import("./lazy.js");',
    ),
    ['./side.js', './shared.js', './export.js'],
  );
});

test('only the named deferred SDK chunk gets its own measured ceiling', () => {
  const measurement = {
    initial: { raw: 1, gzip: 1 }, initialCss: { raw: 1, gzip: 1 },
    lazyChunks: [
      { file: 'assets/firebase-sdk-abc.js', raw: 300000, gzip: 80000 },
      { file: 'assets/another-sdk-abc.js', raw: 180001, gzip: 50001 },
    ],
  };
  const budget = {
    initial: { raw: 2, gzip: 2 }, initialCss: { raw: 2, gzip: 2 },
    lazyChunk: { raw: 180000, gzip: 50000 }, firebaseSdkChunk: { raw: 300000, gzip: 80000 },
  };
  assert.deepEqual(checkBudget(measurement, budget), [
    'assets/another-sdk-abc.js raw: 180001 > 180000',
    'assets/another-sdk-abc.js gzip: 50001 > 50000',
  ]);
});

test('measureBundle follows only the initial static graph', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-budget-'));
  fs.mkdirSync(path.join(root, 'assets'));
  fs.writeFileSync(
    path.join(root, 'index.html'),
    '<script type="module" src="./assets/index.js"></script>',
  );
  fs.writeFileSync(path.join(root, 'assets/index.js'), 'import"./shared.js"; import("./route.js");');
  fs.writeFileSync(path.join(root, 'assets/shared.js'), 'export const shared = true;');
  fs.writeFileSync(path.join(root, 'assets/route.js'), 'export default 1;');

  const measured = measureBundle(root);
  assert.deepEqual(
    measured.initial.files.map((item) => item.file).sort(),
    ['assets/index.js', 'assets/shared.js'],
  );
  assert.deepEqual(measured.lazyChunks.map((item) => item.file), ['assets/route.js']);
  assert.equal(checkBudget(measured, {
    initial: { raw: 1, gzip: 1 },
    initialCss: { raw: 1, gzip: 1 },
    lazyChunk: { raw: 1, gzip: 1 },
  }).length > 0, true);
});

test('measureBundle counts only the stylesheets index.html names', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-budget-'));
  fs.mkdirSync(path.join(root, 'assets'));
  fs.writeFileSync(
    path.join(root, 'index.html'),
    '<script type="module" src="./assets/index.js"></script><link rel="stylesheet" href="./assets/initial.css">',
  );
  fs.writeFileSync(path.join(root, 'assets/index.js'), 'export default 1;');
  fs.writeFileSync(path.join(root, 'assets/initial.css'), 'body{color:red}');
  fs.writeFileSync(path.join(root, 'assets/route.css'), 'p{color:blue}'.repeat(100));

  const measured = measureBundle(root);
  assert.deepEqual(measured.initialCss.files.map((item) => item.file), ['assets/initial.css']);
  const roomy = { initial: { raw: 1000, gzip: 1000 }, lazyChunk: { raw: 1000, gzip: 1000 } };
  assert.deepEqual(checkBudget(measured, { ...roomy, initialCss: { raw: 1000, gzip: 1000 } }), []);
  assert.deepEqual(checkBudget(measured, { ...roomy, initialCss: { raw: 1, gzip: 1000 } }), [
    `initial CSS raw: ${measured.initialCss.raw} > 1`,
  ]);
});

function writeHashedBuild(lazyNames, extraSource = '') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-budget-'));
  fs.mkdirSync(path.join(root, 'assets'));
  fs.writeFileSync(path.join(root, 'index.html'), '<script type="module" src="./assets/initial-Ab3_x-9Z.js"></script>');
  const imports = lazyNames.map((name) => `()=>import("./${name}")`).join(',');
  fs.writeFileSync(
    path.join(root, 'assets/initial-Ab3_x-9Z.js'),
    `const m=["assets/${lazyNames.join('","assets/')}"];export const r=[${imports}];${extraSource}`,
  );
  for (const name of lazyNames) fs.writeFileSync(path.join(root, 'assets', name), 'export default 1;');
  return root;
}

const LAZY = Array.from({ length: 40 }, (_, index) => `Route${index}`);
const hashed = (seed) => LAZY.map((name, index) => {
  const hash = Buffer.from(`${seed}:${index}`).toString('base64url').padEnd(8, 'q').slice(-8);
  return `${name}-${hash}.js`;
});

test('renamed lazy chunks leave the initial gzip measure unchanged', () => {
  const before = measureBundle(writeHashedBuild(hashed('a')));
  const after = measureBundle(writeHashedBuild(hashed('b')));
  assert.notDeepEqual(hashed('a'), hashed('b'));
  assert.equal(after.initial.raw, before.initial.raw);
  assert.equal(after.initial.gzip, before.initial.gzip);
  assert.equal(before.initial.gzipAsBuilt > before.initial.gzip, true);
});

test('a new lazy chunk and a real initial byte still count', () => {
  const base = measureBundle(writeHashedBuild(hashed('a')));
  const added = measureBundle(writeHashedBuild([...hashed('a'), 'Extra-Zz09_-Yy.js']));
  assert.equal(added.initial.gzip > base.initial.gzip, true);
  const longer = measureBundle(writeHashedBuild(hashed('a'), 'export const s="a real string";'));
  assert.equal(longer.initial.gzip > base.initial.gzip, true);
});

test('only whole file names from the output list get a fixed hash', () => {
  const rewrite = hashedNameRewriter(['/d/assets/a-12345678.js', '/d/assets/README.md']);
  assert.equal(rewrite('"assets/a-12345678.js"'), '"assets/a-xxxxxxxx.js"');
  assert.equal(rewrite('"./a-12345678.js"'), '"./a-xxxxxxxx.js"');
  assert.equal(rewrite('data-12345678.js b-12345678.js'), 'data-12345678.js b-12345678.js');
  assert.equal(rewrite('README.md'), 'README.md');
});

// --- Source-level guard for the initial graph -------------------------------
// The size check above only fires after a build, and it reports one number:
// it can say the entry chunk grew but not that someone re-attached the
// Firebase Storage SDK to Layout by importing one string helper from the
// wrong module. That regression is a two-character edit and costs ~34 kB, so
// it is pinned here, in source, where the reason is readable.
//
// The walk starts at the web app's entry module and follows STATIC imports
// only, exactly as measureBundle follows them in the built output. A
// `lazy(() => import(...))` route is a dynamic import and is skipped, so
// everything reached below is code that ships in the first paint.
const WEB_SRC = path.resolve(__dirname, '..', '..', 'apps', 'web', 'src');

function resolveSource(importer, specifier) {
  let base;
  if (specifier.startsWith('@/')) base = path.join(WEB_SRC, specifier.slice(2));
  else if (specifier.startsWith('.')) base = path.resolve(path.dirname(importer), specifier);
  else return null; // a bare package specifier, or the @generated alias
  for (const candidate of [base, `${base}.js`, `${base}.jsx`, path.join(base, 'index.js')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function eagerSourceGraph(entry) {
  const seen = new Set([entry]);
  const queue = [entry];
  const packages = new Set();
  while (queue.length > 0) {
    const file = queue.shift();
    for (const specifier of parseStaticImports(fs.readFileSync(file, 'utf8'))) {
      const resolved = resolveSource(file, specifier);
      if (!resolved) {
        if (!specifier.startsWith('@generated')) packages.add(specifier);
        continue;
      }
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      queue.push(resolved);
    }
  }
  return { files: seen, packages };
}

test('the first-paint source graph does not reach the Firebase Storage SDK', () => {
  const { files, packages } = eagerSourceGraph(path.join(WEB_SRC, 'main.jsx'));

  // Sanity: the walk really did reach the shell it is meant to police.
  assert.equal(files.has(path.join(WEB_SRC, 'components', 'Layout.jsx')), true);
  assert.equal(files.has(path.join(WEB_SRC, 'lib', 'mediaSource.js')), true);

  assert.equal(
    [...packages].some((name) => name === 'firebase/storage' || name.startsWith('firebase/storage/')),
    false,
    'firebase/storage is back in the first-paint graph: import the write helpers from lib/photoUpload.js instead',
  );
  assert.equal(
    files.has(path.join(WEB_SRC, 'lib', 'photoUpload.js')),
    false,
    'lib/photoUpload.js must stay behind the lazy /profile route',
  );
});

test('Firebase clients and runtime stay outside the snapshot first-paint graph', () => {
  for (const entry of ['main.jsx', 'pages/Schedule.jsx', 'pages/Speakers.jsx']) {
    const { files, packages } = eagerSourceGraph(path.join(WEB_SRC, entry));
    assert.equal(files.has(path.join(WEB_SRC, 'lib', 'firebaseSettings.js')), true, entry);
    assert.equal(files.has(path.join(WEB_SRC, 'lib', 'firebaseLoader.js')), true, entry);
    assert.equal(files.has(path.join(WEB_SRC, 'firebase.js')), false, entry);
    assert.deepEqual([...packages].filter((name) => name.startsWith('firebase/')), [], entry);
  }
});

// Issue #198: the public site carries one edit link per section for a
// signed-in admin, and nothing of the admin itself. A per-field overlay, or
// an import of an admin helper into the link, would put the admin bundle in
// the first paint; this holds the line in source.
test('the first-paint source graph reaches the section edit link and nothing under src/admin', () => {
  const { files } = eagerSourceGraph(path.join(WEB_SRC, 'main.jsx'));
  assert.equal(files.has(path.join(WEB_SRC, 'components', 'SectionEditLink.jsx')), true);
  const adminFiles = [...files].filter((file) =>
    file.startsWith(path.join(WEB_SRC, 'admin') + path.sep),
  );
  assert.deepEqual(adminFiles, [], 'a file under src/admin is in the first-paint graph');
});

test('only the home first-paint blocks can be statically imported', () => {
  const blocks = path.join(WEB_SRC, 'components', 'blocks');
  const eagerBlocks = new Set([
    'CtaBlock.jsx', 'FactBlock.jsx', 'ImageBlock.jsx', 'ListItemBlock.jsx',
    'RichTextBlock.jsx', 'StatBlock.jsx', 'TextBlock.jsx', 'UnknownBlock.jsx',
  ]);
  for (const entry of [path.join(WEB_SRC, 'main.jsx'), path.join(blocks, 'registry.jsx')]) {
    const { files } = eagerSourceGraph(entry);
    const unexpected = [...files]
      .filter((file) => file.startsWith(blocks + path.sep) && file.endsWith('Block.jsx'))
      .map((file) => path.basename(file))
      .filter((filename) => !eagerBlocks.has(filename));
    assert.deepEqual(unexpected, [], `Use a dynamic import for block renderers reached from ${path.basename(entry)}`);
  }
});

test('first paint leaves runtime theme rendering and venue floor plans unloaded', () => {
  const { files, packages } = eagerSourceGraph(path.join(WEB_SRC, 'main.jsx'));
  assert.equal(files.has(path.join(WEB_SRC, 'lib', 'themeAttributes.js')), true);
  assert.equal(files.has(path.join(WEB_SRC, 'lib', 'themeCss.js')), false);
  assert.equal(packages.has('shared/theme'), false);
  assert.equal(packages.has('shared/venue'), false);
});

test('the demo settings panel and style descriptions load only after the disclosure opens', () => {
  const { files } = eagerSourceGraph(path.join(WEB_SRC, 'main.jsx'));
  assert.equal(files.has(path.join(WEB_SRC, 'components', 'DemoBanner.jsx')), true);
  assert.equal(files.has(path.join(WEB_SRC, 'components', 'demoStyleIds.js')), true);
  for (const file of ['DemoSettings.jsx', 'demoStyleOptions.js']) {
    assert.equal(
      files.has(path.join(WEB_SRC, 'components', file)),
      false,
      `${file} must stay behind the demo settings disclosure`,
    );
  }
});

test('the performance observer library and histogram reporting stay outside the first paint', () => {
  const { files, packages } = eagerSourceGraph(path.join(WEB_SRC, 'main.jsx'));
  assert.equal(files.has(path.join(WEB_SRC, 'lib', 'fieldVitals.js')), true);
  assert.equal(files.has(path.join(WEB_SRC, 'lib', 'fieldVitalsReporter.js')), false);
  assert.equal([...packages].some((name) => name === 'web-vitals' || name.startsWith('web-vitals/')), false);
  assert.equal(packages.has('shared/webVitals'), false);
});
