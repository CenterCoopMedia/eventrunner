// Every device class survives the build (design brief §3.4).
//
// Tailwind TREE-SHAKES anything written into `@layer components`: a rule
// whose class name it cannot find as a literal string in the files it scans
// is deleted from the stylesheet. A class assembled from a template literal
// — `motif--${slot}` — is not a literal string, so the rule that carries the
// mask disappears while the element still renders. A `.motif` with no mask
// paints as a SOLID RECTANGLE OF INK, and a wayfinding icon with no mask
// paints as a solid square, which is the worst possible way for a
// decorative device to fail: it is loud, it is wrong, and no unit test that
// renders markup can see it.
//
// So the check is made against the BUILT stylesheet of the demo build
// (scripts/build-demo.cjs), which this file builds into a scratch directory
// before it runs: docs/demo is build output and is not committed. If a
// device class is missing there, it was purged, and this test says which one.
//
// THIS FILE MUST NOT BE SCANNED BY TAILWIND, OR IT CANNOT FAIL. The list
// below is a list of class names as literal strings, which is exactly what
// Tailwind looks for. While `content` included `src/**/*.test.jsx`, naming a
// class here was enough to keep its rule in the build — so every assertion
// passed because the assertion itself was the reason. tailwind.config.js now
// excludes the test files, and the build reflects the app alone.
import fs from 'node:fs';
import os from 'node:os';
import process from 'node:process';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import publicTailwind from '../../../tailwind.config.js';
import adminTailwind from '../../../tailwind.admin.config.js';
import specimenTailwind from '../../../tailwind.specimen.config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..', '..', '..', '..');
const require = createRequire(import.meta.url);
const { buildCommand, DEFAULT_BASE, DEMO_FIREBASE_ENV } = require(path.join(REPO_ROOT, 'scripts', 'build-demo.cjs'));
const { measureBundle } = require(path.join(REPO_ROOT, 'scripts', 'ci', 'bundle-budget.cjs'));

/**
 * Stylesheets from the same Vite build scripts/build-demo.cjs runs, written
 * to a scratch directory so it never touches apps/web/dist or docs/demo.
 */
function buildDemoStylesheets(outDir) {
  const env = { ...process.env, ...DEMO_FIREBASE_ENV, VITE_DEMO_MODE: '1' };
  for (const key of Object.keys(env)) {
    if (key === 'NODE_ENV' || key === 'GENERATED_DIR' || key.startsWith('VITEST')) delete env[key];
  }
  const { command, args } = buildCommand(DEFAULT_BASE);
  const result = spawnSync(command, [...args, '--outDir', outDir, '--emptyOutDir'], {
    cwd: REPO_ROOT, env, encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`demo build failed:\n${result.stdout}\n${result.stderr}`);
  const assets = path.join(outDir, 'assets');
  return fs
    .readdirSync(assets)
    .filter((file) => file.endsWith('.css'))
    .map((file) => ({ file: `assets/${file}`, css: fs.readFileSync(path.join(assets, file), 'utf8') }));
}

/**
 * Every class the preset devices draw with, including every modifier.
 *
 * Every modifier, because a family that is only half listed is a family the
 * next person can break in the half nobody checks: the session block was
 * pinned down to `__title` while the masthead beside it was pinned at one
 * class out of six.
 */
const DEVICE_CLASSES = [
  '.motif',
  '.motif--section-mark',
  '.motif--divider',
  '.motif--nameplate-mark',
  '.motif--nameplate-tail',
  '.motif-mark',
  '.motif--empty-state',
  '.marginalia',
  '.marginalia--pencil',
  '.marginalia--squiggle',
  '.marginalia--circle',
  '.marginalia-ring',
  '.wayfinding-icon',
  '.wayfinding-icon--venue',
  '.wayfinding-icon--transit',
  '.wayfinding-icon--walk',
  '.wayfinding-icon--step-free',
  '.route-mark',
  '.map-grid',
  '.plate',
  '.plate-number',
  '.specimen-label',
  '.specimen-label__key',
  '.session-block',
  '.session-block--lead',
  '.session-block__face',
  '.session-block__data',
  '.session-block__text',
  '.session-block__number',
  '.session-block__title',
  '.section-head',
  '.section-rule',
  // The transfer line: a RECORDED move between two places (brief §4.6).
  // Not preset-gated any more — a surveyed walking time is a fact, and a
  // fact five presets hide is a fact withheld from the reader who needed
  // it. So it has to survive the build in every preset.
  '.transfer-line',
  '.callout',
  '.folio',
  '.folio-line',
  '.folio__rule',
  '.nameplate',
  '.nameplate--compact',
  '.nameplate__name',
  '.nameplate__lockup',
  '.nameplate__meta',
  '.nameplate__coordinate',
  // The hybrid page shell and its density variant (brief §6.1, §6.2).
  '.page-section',
  // FOUR DIRECTORIES, FOUR COMPOSITIONS (brief §5.1). Each one is built
  // from the shared tokens and each one carries its own device classes;
  // a purged rule here does not paint a solid rectangle, it collapses the
  // composition back into an undifferentiated stack, which is the state
  // these classes exist to leave behind.
  '.portrait-shelf__plate',
  '.portrait-shelf__frame',
  '.attendee-index__letter',
  '.attendee-index__entry',
  '.logo-wall',
  '.logo-wall__mark',
  '.update-feed__entry',
  // The schedule grid, its signature interaction, and the calling points
  // under a parent session (brief §2.1, §2.2, §4.6).
  '.schedule-grid',
  '.schedule-grid__head',
  '.schedule-grid__time',
  '.schedule-grid__cell',
  '.schedule-grid__corner',
  '.schedule-grid__entry',
  '.calling-points__item',
  '.calling-points__marker',
  // The archival treatment (brief §2.1).
  '.back-issue',
  // The phone rows of the Speakers page (#1737).
  '.portrait-shelf--over',
  '.portrait-shelf--beside',
  // The printed programme (brief §2.1, every visual story part 2).
  '.schedule-print',
  '.schedule-print__row',
  '.schedule-print__time',
  '.schedule-print__day-head',
  '.schedule-print__calls',
  '.no-print',
  '.nameplate__coordinate--start',
  '.nameplate__coordinate--end',
  // Wave 2 of the vocabulary expansion (record §3): the text, feedback and
  // input devices. Each one is a contract class the component names as a
  // literal string, and a purged rule here would leave the device as an
  // unruled list, an unlabelled bar, or a native progress element painted
  // by the operating system.
  '.definition-list',
  '.definition-list__pair',
  '.sponsor-packages',
  '.definition-list__term',
  '.pull-quote',
  '.pull-quote__mark',
  '.pull-quote__attribution',
  '.timeline__entry',
  '.timeline__date',
  '.progress-bar',
  '.progress-label',
  '.notice-bar',
  '.notice-bar--urgent',
  '.notice-bar__word',
  '.ruled-table',
  '.ruled-table__sort',
  '.avatar',
  '.avatar--sm',
  '.avatar--md',
  '.avatar--lg',
  '.dropzone',
  '.dropzone__sent',
  '.repeater__row',
  '.count__figure',
  '.count__label',
  '.figure-sentence',
  '.figure-sentence__figure',
  '.legend',
  '.state-marker',
  '.state-marker--live',
  '.state-marker--next',
  '.state-marker--past',
  '.standfirst',
  '.byline',
  '.long-read-opening',
  '.section-head__folio',
];

describe('the built stylesheet', () => {
  let scratch;
  let bundled = '';
  let startup = '';
  let sheets;
  beforeAll(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-demo-build-'));
    sheets = buildDemoStylesheets(scratch);
    bundled = sheets.map(({ css }) => css).join('\n');
    const { initialCss } = measureBundle(scratch);
    const initialFiles = new Set(initialCss.files.map(({ file }) => file));
    startup = sheets.filter(({ file }) => initialFiles.has(file)).map(({ css }) => css).join('\n');
    for (const sheet of sheets) {
      sheet.initial = initialFiles.has(sheet.file);
      sheet.tree = postcss.parse(sheet.css);
    }
  }, 180_000);
  afterAll(() => {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  });

  it('keeps every device class Tailwind could otherwise tree-shake', () => {
    expect(bundled.length).toBeGreaterThan(1000);
    for (const selector of DEVICE_CLASSES) {
      expect(bundled, `${selector} survived the build`).toContain(selector);
    }
  });

  it('keeps block and admin styles out of the first-paint CSS', () => {
    expect(startup.length).toBeGreaterThan(0);
    for (const selector of [
      '.pull-quote__mark', '.long-read-opening', '.venue-map__frame', '.ruled-table__sort',
      '.dropzone__sent', '.repeater__row', '.specimen-motif-row', '.admin-rich-text',
      '.admin-proof-row', '.bg-admin-ground-proof', '.progress-bar', '.standfirst',
      '.byline', '.public-dialog', '.site-account-sheet',
    ]) {
      expect(bundled).toContain(selector);
      expect(startup).not.toContain(selector);
    }
  });

  it('never leaves a masked device without its mask', () => {
    // The failure mode this file exists for: a `.motif--*` or
    // `.wayfinding-icon--*` rule purged while the base class — which paints
    // the ink — survives. A specimen override can mention the same class
    // before its standalone rule, so match the selectors on the mask rule.
    const maskedSelectors = new Set();
    for (const { tree } of sheets) {
      tree.walkDecls('mask-image', (declaration) => {
        const rule = declaration.parent;
        if (rule.type === 'rule' && declaration.value !== 'none') {
          rule.selectors.forEach((selector) => maskedSelectors.add(selector));
        }
      });
    }
    for (const selector of DEVICE_CLASSES.filter(
      (name) => name.startsWith('.motif--') || name.startsWith('.wayfinding-icon--'),
    )) {
      expect(maskedSelectors, `${selector} still carries a mask`).toContain(selector);
    }
  });

  it('keeps shared responsive utilities after base utilities in deferred styles', () => {
    for (const [scope, base, variant] of [
      [':where(html:has(.admin-room))', 'grid-cols-2', 'sm\\:grid-cols-3'],
      [':where(html:has(.specimen-book))', 'flex-col', 'lg\\:flex-row'],
    ]) {
      const order = [];
      for (const { file, initial, tree } of sheets) {
        if (initial) continue;
        tree.walkRules((rule) => {
          const { selectors } = rule;
          if (selectors.includes(`.${base}`)) order.push(`${file} has an unscoped ${base}`);
          if (selectors.includes(`${scope} .${base}`)) order.push(base);
          if (selectors.includes(`${scope} .${variant}`) && rule.parent.name === 'media') order.push(variant);
        });
      }
      expect(order, scope).toEqual([base, variant]);
    }
  });

  it('keeps the floating menu shadow in the admin styles and out of the first-paint CSS', () => {
    const holders = sheets.filter(({ tree }) => {
      let found = false;
      tree.walkRules((rule) => { found ||= rule.selector.includes('.shadow-admin-float'); });
      return found;
    });
    expect(holders.map(({ initial }) => initial)).toEqual([false]);
  });

  it('is measuring the app, not this file', () => {
    // The check above is only worth anything while Tailwind cannot see the
    // list it checks. Put the test files back in `content` and every name
    // here keeps its own rule alive, and both assertions pass for a class
    // no component renders. So the exclusion is asserted, not assumed.
    for (const config of [publicTailwind, adminTailwind, specimenTailwind]) {
      expect(config.content, 'the test files are excluded from what Tailwind scans')
        .toContain('!./src/**/*.test.{js,jsx}');
    }
  });
});
