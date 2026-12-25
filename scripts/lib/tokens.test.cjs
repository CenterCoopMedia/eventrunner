'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  buildTokenCss,
  loadTokens,
  resolveAdminTokens,
  resolveColorTokens,
  resolveStateTokens,
  resolveFonts,
  modePolicy,
  TOKENS_DIR,
  TOKEN_FILES,
} = require('./tokens.cjs');
const { defaultTheme, FONT_SETS } = require('./theme.cjs');
const { PRESET_REMAPS } = require('shared/presetRemaps');
const {
  DARK_GROUND_RGB,
  THEME_FONT_ROLES,
  THEME_FONT_SET_IDS,
  THEME_MOTIF_SET_IDS,
  THEME_PRESET_IDS,
  getPreset,
  recommendedConfiguration,
  resolvePresetTokens,
} = require('shared/theme');

const THEME = defaultTheme();

test('the token files load, and a missing one fails the build by name', () => {
  const tokens = loadTokens();
  assert.deepEqual(Object.keys(tokens).sort(), Object.keys(TOKEN_FILES).sort());
  assert.ok(tokens.semantic.color['--brand-primary-rgb']);

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'tokens-'));
  assert.throws(() => loadTokens(empty), /primitives\.json could not be read/);

  const broken = fs.mkdtempSync(path.join(os.tmpdir(), 'tokens-'));
  for (const file of Object.values(TOKEN_FILES)) {
    fs.writeFileSync(path.join(broken, file), file === 'semantic.json' ? '{oops' : '{}');
  }
  assert.throws(() => loadTokens(broken), /semantic\.json is not valid JSON/);
});

test('the dark ground in primitives.json matches the code that derives dark mode', () => {
  // Two places carry these numbers: the token JSON (the design source of
  // truth) and packages/shared/src/theme.cjs (the derivation the browser
  // runtime also runs). This test is the reason they cannot drift.
  const { primitives } = loadTokens();
  assert.deepEqual(primitives.color.ground['900'], [...DARK_GROUND_RGB.surface]);
  assert.deepEqual(primitives.color.ground['800'], [...DARK_GROUND_RGB.surfaceAlt]);
  assert.deepEqual(primitives.color.bone['100'], [...DARK_GROUND_RGB.ink]);
  assert.deepEqual(primitives.color.bone['300'], [...DARK_GROUND_RGB.inkMuted]);
});

test('the design token JSON files carry no color literal', () => {
  for (const file of Object.values(TOKEN_FILES)) {
    const raw = fs.readFileSync(path.join(TOKENS_DIR, file), 'utf8');
    assert.doesNotMatch(raw, /#[0-9a-fA-F]{3,8}\b/, `${file} carries a hex color`);
  }
});

test('every color token resolves in both modes, and none is left behind in dark', () => {
  const { names, values } = resolveColorTokens(THEME, loadTokens());
  assert.ok(names.length > 20, 'the palette is not nearly empty');
  for (const name of names) {
    assert.match(name, /-rgb$/, `${name} is a color token, so its name ends in -rgb`);
    assert.ok(values.light[name], `${name} has a light value`);
    assert.ok(values.dark[name], `${name} has a dark value`);
  }
});

test('the seed palette spelling and the admin spelling both resolve', () => {
  // The seed writes brandPrimary; the Branding tab writes primary. Both
  // reach the same token on a document that has no preset — the shape every
  // deployment made before presets existed still has.
  const legacy = { colors: { brandPrimary: THEME.colors.primary } };
  const fromAdmin = { colors: { primary: THEME.colors.primary } };
  assert.equal(
    resolveColorTokens(legacy, loadTokens()).values.light['--brand-primary-rgb'],
    resolveColorTokens(fromAdmin, loadTokens()).values.light['--brand-primary-rgb'],
  );
});

test('a document with no preset and no colors emits no color token at all', () => {
  const { names } = resolveColorTokens({ colors: {} }, loadTokens());
  assert.deepEqual(names, []);
});

test('naming a preset is enough: the palette needs no stored colors', () => {
  // Brief §5.2. A client who runs a preset with no overrides stores no
  // colors, and the stylesheet must still be complete.
  const { names, values } = resolveColorTokens({ preset: 'zine' }, loadTokens());
  assert.ok(names.length > 20);
  const zine = getPreset('zine');
  assert.equal(values.light['--brand-surface-rgb'], zine.palette.light.surface.join(' '));
  assert.equal(values.dark['--brand-surface-rgb'], zine.palette.dark.surface.join(' '));
});

test('for a preset document, stored colors are an output and never an input', () => {
  // Otherwise a stale colors map from the previous preset would pin the new
  // one, and switching presets would do nothing (brief §5.2).
  const stale = { preset: 'atlas', colors: { surface: `#${'ff00ff'}` } };
  const { values } = resolveColorTokens(stale, loadTokens());
  assert.equal(values.light['--brand-surface-rgb'], getPreset('atlas').palette.light.surface.join(' '));
});

test('a document from before the data role still resolves every font role', () => {
  const legacy = { fonts: { heading: 'serif-editorial', body: 'sans-humanist' } };
  const { stacks, faces } = resolveFonts(legacy);
  // Only the roles the document names resolve to a stack here.
  assert.deepEqual(Object.keys(stacks).sort(), ['body', 'heading']);
  assert.deepEqual(
    [...new Set(faces.map((f) => f.family))].sort(),
    ['Source Sans 3', 'Source Serif 4'],
  );

  // The alias list covers the rest, so the stylesheet still defines all four.
  const css = buildTokenCss(legacy);
  for (const role of THEME_FONT_ROLES) {
    assert.match(css, new RegExp(`--font-${role}:`), `--font-${role} is defined`);
  }
  assert.match(css, /--font-data: var\(--font-body\);/);
  assert.match(css, /--font-mono: var\(--font-data\);/);
});

test('the mode policy defaults to light and refuses an unknown value', () => {
  assert.equal(modePolicy({ mode: 'dark' }), 'dark');
  assert.equal(modePolicy({ mode: 'system' }), 'system');
  assert.equal(modePolicy({}), 'light');
  assert.equal(modePolicy({ mode: 'sepia' }), 'light');
});

test('the stylesheet carries a baseline, both mode blocks, and no hex', () => {
  const css = buildTokenCss(THEME);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  // The attribute-free baseline is what first paint renders before the
  // runtime writes data-mode.
  assert.match(css, /\n:root \{\n {2}--brand-primary-rgb/);
  assert.match(css, /:root\[data-mode='light'\] \{/);
  assert.match(css, /:root\[data-mode='dark'\] \{/);
  assert.match(css, /--rule-hairline-width: var\(--er-width-hairline\);/);
  assert.match(css, /--text-nameplate: clamp\(/);
  assert.match(css, /--space-3xl: var\(--er-space-3xl\);/);
  assert.match(css, /--motif-set: none;/);
  assert.doesNotMatch(css, /--font-accent/, 'PR2 removed the retired role (brief §7)');
});

test("a light deployment gets no first-paint override; dark and system do", () => {
  assert.doesNotMatch(buildTokenCss({ ...THEME, mode: 'light' }), /:root:not\(\[data-mode\]\)/);

  const dark = buildTokenCss({ ...THEME, mode: 'dark' });
  assert.match(dark, /:root:not\(\[data-mode\]\) \{/);
  assert.doesNotMatch(dark, /prefers-color-scheme/);

  const system = buildTokenCss({ ...THEME, mode: 'system' });
  assert.match(system, /@media \(prefers-color-scheme: dark\) \{/);
  assert.match(system, /:root:not\(\[data-mode\]\) \{/);
});

test('a fixed mode policy sets the boot screen color scheme; system leaves it to the device', () => {
  assert.match(buildTokenCss({ ...THEME, mode: 'light' }), /\n:root #app-boot \{ color-scheme: light; \}\n/);
  assert.match(buildTokenCss({ ...THEME, mode: 'dark' }), /\n:root #app-boot \{ color-scheme: dark; \}\n/);
  assert.doesNotMatch(buildTokenCss({ ...THEME, mode: 'system' }), /#app-boot/);
  // The rule must outrank the inline `#app-boot { color-scheme: light dark }`.
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'apps', 'web', 'index.html'), 'utf8');
  assert.match(html, /\n\s+#app-boot \{[^}]*color-scheme: light dark;/);
});

test('the admin set gets the first-paint block too, on the same policy', () => {
  // The admin renders on the same page and paints the same first frame. Its
  // only attribute-free baseline is the LIGHT one, so without this block a
  // dark or system deployment flashed the light room before React wrote
  // data-mode — the public palette had the fix and the admin did not.
  const { names, values } = resolveAdminTokens(THEME, loadTokens());
  const marker = names[0];
  const firstPaint = (css) =>
    [...css.matchAll(/:root:not\(\[data-mode\]\) \{([^}]*)\}/g)].map((m) => m[1]);

  // Light: no first-paint block at all, admin or palette.
  assert.deepEqual(firstPaint(buildTokenCss({ ...THEME, mode: 'light' })), []);

  for (const mode of ['dark', 'system']) {
    const blocks = firstPaint(buildTokenCss({ ...THEME, mode }));
    const adminBlock = blocks.find((block) => block.includes(`${marker}:`));
    assert.ok(adminBlock, `the ${mode} policy gives the admin set a first-paint block`);
    for (const name of names) {
      assert.ok(
        adminBlock.includes(`${name}: ${values.dark[name]};`),
        `${name} paints its DARK value before data-mode lands`,
      );
    }
    // The palette keeps its own block: two sets, two blocks, one policy.
    assert.equal(blocks.length, 2, `${mode} emits one first-paint block per token set`);
  }

  // Under 'system' both ordinary blocks sit inside the media query. The
  // public contrast preference has its own nested dark-scheme query below.
  const system = buildTokenCss({ ...THEME, mode: 'system' });
  const ordinary = system.replace(/@media screen and \(prefers-contrast: more\) \{[\s\S]*?\n\}/, '');
  const queries = [...ordinary.matchAll(/@media \(prefers-color-scheme: dark\) \{([\s\S]*?)\n\}/g)];
  assert.equal(queries.length, 2);
  assert.ok(queries.some((q) => q[1].includes(`${marker}:`)), 'the admin block is inside the query');
});

test('printing from dark mode gets the light edition', () => {
  // Paper has no backlight. The print rules in apps/web/src/index.css read
  // the ink and rule tokens and nothing else, so the print block re-points
  // those tokens at the light values and no print rule asks about modes.
  //
  // These values are frozen at build time, so this block is the FALLBACK:
  // what a reader with no JavaScript, or one printing before config/theme
  // arrives, gets. A running page's live palette is printed by the matching
  // block buildRuntimeThemeCss writes (apps/web/src/lib/themeRuntime.js),
  // which names this same selector list and wins on document order.
  const { names, values } = resolveColorTokens(THEME, loadTokens());
  const css = buildTokenCss(THEME);
  const query = css.match(/@media print \{([\s\S]*?)\n\}/);
  assert.ok(query, 'the stylesheet carries a print block');

  // An alias that reads the same in both modes is declared by the screen
  // block that matches the same element, so paper needs no copy of it.
  const aliases = names.filter((name) =>
    values.light[name] === values.dark[name] && values.light[name].startsWith('var('));
  assert.ok(aliases.length > 20, 'the shared aliases are not nearly empty');
  for (const name of names) {
    const printed = query[1].includes(`${name}: ${values.light[name]};`);
    assert.equal(printed, !aliases.includes(name), `${name} prints its LIGHT value`);
  }

  // Every selector leads with the `html` type selector, which is what beats
  // the screen block it overrides. Document order cannot do it: the runtime
  // <style id="event-theme-runtime"> is appended after this stylesheet and
  // writes :root[data-theme][data-mode='dark'] itself, so at equal
  // specificity the runtime's dark values would win inside print media too.
  for (const selector of [
    'html:root',
    "html:root\\[data-mode='dark'\\]",
    "html:root\\[data-theme\\]\\[data-mode='dark'\\]",
  ]) {
    assert.match(query[1], new RegExp(`${selector}[,\\s]`), `${selector} is overridden in print`);
  }

  // The first-paint block is named only on the policies that emit one, so a
  // light deployment's stylesheet never carries the selector at all.
  assert.doesNotMatch(query[1], /:not\(\[data-mode\]\)/);
  for (const mode of ['dark', 'system']) {
    const other = buildTokenCss({ ...THEME, mode }).match(/@media print \{([\s\S]*?)\n\}/);
    assert.match(other[1], /html:root:not\(\[data-mode\]\),/, `${mode} prints over its first paint`);
  }

  // The admin is a screen tool and no print rule reads its tokens.
  assert.doesNotMatch(query[1], /--admin-/);
});


// ------------------------------------------------------- presets (brief §4)

test('the active preset gets a block per mode, no other preset is shipped, and none introduces a property name', () => {
  for (const id of THEME_PRESET_IDS) {
    const css = buildTokenCss({ ...THEME, preset: id });
    const baseline = new Set(
      [...css.matchAll(/(--[\w-]+):/g)].map((m) => m[1]),
    );
    const shipped = new Set([...css.matchAll(/\[data-theme='([\w-]+)'\]/g)].map((m) => m[1]));
    assert.deepEqual([...shipped], [id], `${id} ships only its own blocks`);
    for (const mode of ['light', 'dark']) {
      const block = new RegExp(
        `\\[data-theme='${id}'\\]\\[data-mode='${mode}'\\] \\{([^}]*)\\}`,
      );
      const found = css.match(block);
      assert.ok(found, `${id} has a ${mode} block`);
      const names = [...found[1].matchAll(/(--[\w-]+):/g)].map((m) => m[1]);
      assert.ok(names.length > 20, `${id} ${mode} is not nearly empty`);
      for (const name of names) {
        assert.ok(baseline.has(name), `${name} is already declared: a theme remaps, never adds`);
      }
    }
  }
});

test('the active preset adds selectors to the mode blocks, not a second copy of the palette', () => {
  // Each copy cost every page of every site about 3 KB of its first stylesheet.
  const css = buildTokenCss(THEME);
  const bare = css.replace(/@media[^{]*\{[\s\S]*?\n\}/g, '');
  const copies = [...bare.matchAll(/--session-card-surface-rgb:/g)].length;
  assert.equal(copies, 3, 'the first-paint baseline, light and dark');
  for (const [mode, other] of [['light', 'dark'], ['dark', 'light']]) {
    assert.ok(css.includes([
      `:root[data-mode='${other}'] .tone-band`, `:root[data-mode='${mode}']`, `[data-mode='${mode}']`,
      `:root[data-theme='${THEME.preset}'][data-mode='${other}'] .tone-band`,
      `:root[data-theme='${THEME.preset}'][data-mode='${mode}']`, `[data-theme='${THEME.preset}'][data-mode='${mode}'] {`,
    ].join(',\n')), `${mode} lists the plain and the active preset's selectors`);
  }
});

test('a theme with no known preset ships no preset block and keeps its palette in the mode blocks', () => {
  for (const theme of [{ ...THEME, preset: undefined }, { ...THEME, preset: 'no-such-style' }]) {
    const css = buildTokenCss(theme);
    assert.doesNotMatch(css, /\[data-theme='/);
    for (const mode of ['light', 'dark']) {
      const block = css.match(new RegExp(`:root\\[data-mode='${mode}'\\],\\n[^{]*\\{([^}]*)\\}`));
      assert.ok(block, `${mode} block`);
      assert.match(block[1], /--brand-surface-rgb: \d+ \d+ \d+;/);
    }
  }
});

test('every palette block matches a scoped element as well as :root', () => {
  // The admin's live-preview frame renders the client's real pages inside a
  // hairline chase on the admin ground (brief §5.2). It carries data-theme,
  // data-mode, and data-motif-set itself, so each palette block has to match
  // an element that is not the root — otherwise the frame would inherit the
  // room's values and the preview would be a lie. The admin blocks stay
  // root-only, which is what keeps "emitted once per mode" narrow.
  const css = buildTokenCss({ ...THEME, preset: 'zine' });
  for (const attributes of [
    "[data-mode='light']",
    "[data-mode='dark']",
    "[data-theme='zine'][data-mode='dark']",
    "[data-motif-set='botanical']",
  ]) {
    assert.ok(css.includes(`:root${attributes},\n${attributes} {`), `${attributes} is scoped`);
  }
  const adminBlock = css.match(/Admin identity — dark[^{]*\{/);
  assert.ok(adminBlock, 'the admin dark block exists');
  assert.match(adminBlock[0], /:root\[data-mode='dark'\] \{/);
});

test("the active preset's block carries this deployment's overrides", () => {
  // A [data-theme][data-mode] block outranks the attribute-free baselines,
  // so the active pair has to carry the same resolved palette they do.
  const override = `#${'123456'}`;
  const css = buildTokenCss({ preset: 'civic', tokens: { light: { surface: override } } });
  const active = css.match(/\[data-theme='civic'\]\[data-mode='light'\] \{([^}]*)\}/);
  assert.match(active[1], /--brand-surface-rgb: 18 52 86;/);
  // The more-contrast twin is the active preset's too, and no other style
  // is shipped (the runtime stylesheet brings one a site switches to).
  assert.match(css, /prefers-contrast: more[\s\S]*\[data-theme='civic'\]\[data-mode='light'\]:not\(:has\(\.admin-room\)\)/);
  assert.doesNotMatch(css, /\[data-theme='atlas'\]/);
});

test('more contrast follows the existing first-paint mode policy without changing ordinary values', () => {
  const preferenceBlock = (policy) => {
    const css = buildTokenCss({ ...THEME, mode: policy });
    const start = css.indexOf('@media screen and (prefers-contrast: more)');
    assert.ok(start >= 0);
    return css.slice(start, css.indexOf('/* Print palette', start));
  };
  const selector = ':root:not([data-mode]):not(:has(.admin-room))';
  assert.ok(!preferenceBlock('light').includes(selector));
  assert.ok(preferenceBlock('dark').includes(`${selector} {`));
  assert.ok(!preferenceBlock('dark').includes('prefers-color-scheme'));
  assert.match(preferenceBlock('system'), /@media \(prefers-color-scheme: dark\) \{/);
  assert.ok(preferenceBlock('system').includes(`${selector} {`));
});

test('the stage is declared once and read by name, with no text measure', () => {
  // The width every page is built on (2026-09-10 vocabulary expansion).
  // Tier 1 holds the value, tier 2 names the family, and the page contract
  // is what a style retunes — so a preset that wants a wider stage moves
  // --stage-max and never mints a width of its own. Running text fills the
  // stage (issue #1469), so no narrower measure is declared at any tier.
  const css = buildTokenCss(THEME);
  for (const [name, value] of [
    ['--er-stage-frame', 'min(95%, 72rem)'],
    ['--stage-frame', 'var(--er-stage-frame)'],
    ['--stage-max', 'var(--stage-frame)'],
  ]) {
    assert.match(css, new RegExp(`${name}: ${value.replace(/[()\\-]/g, '\\$&')};`), name);
  }
  // It is declared exactly once. A second declaration is a second answer,
  // and the one that wins would depend on the order of the file.
  const declared = css.match(/--stage-max:/g) || [];
  assert.equal(declared.length, 1, '--stage-max is declared once');
  assert.doesNotMatch(css, /(?<!admin-)measure-text|stage-measure/);
  // The public frame retains its responsive margin.
  const { primitives } = loadTokens();
  assert.deepEqual(primitives.scalar.stage, { frame: 'min(95%, 72rem)' });
});

test('a style may retune the stage from its own preset file', () => {
  // The contract is what a preset moves, so a remap has to reach the block
  // the style renders under and has to keep the name the components read.
  const css = buildTokenCss({ preset: 'broadsheet' });
  const block = css.match(/\[data-theme='broadsheet'\]\[data-mode='light'\] \{([^}]*)\}/);
  assert.ok(block, 'the preset block exists');
  const declared = new Set([...css.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
  assert.ok(declared.has('--stage-max'), '--stage-max is declarable, so a preset may remap it');
});

test('every option a preset offers remaps a token the contracts already declare', () => {
  // Brief §3.4: an option remaps existing tier 2 and tier 3 tokens. It never
  // adds a property name, never adds a class, never adds a component type.
  // A contract whose default is `initial` is declared and written nowhere.
  const contracts = JSON.parse(fs.readFileSync(path.join(TOKENS_DIR, 'components.json'), 'utf8'));
  const declared = new Set([
    ...[...buildTokenCss(THEME).matchAll(/(--[\w-]+):/g)].map((m) => m[1]),
    ...Object.values(contracts).flatMap((contract) => Object.keys(contract)),
  ]);
  for (const id of THEME_PRESET_IDS) {
    const preset = PRESET_REMAPS.presets[id] || {};
    const remaps = [
      ...Object.keys(preset.tokens || {}),
      ...Object.values(preset.options || {}).flatMap(
        (group) => Object.values(group).flatMap((choice) => Object.keys(choice.tokens || {})),
      ),
    ];
    for (const name of remaps) {
      assert.ok(declared.has(name), `${id} remaps ${name}, which no contract declares`);
    }
  }
});

test('the bundled library retains 23 families and adds Cabin, Young Serif and Playfair Display', () => {
  // Owner calibration, 2026-08-27: "Keep the full 23-family font library
  // (licensing/loading/fallback/performance verified)". The library is the
  // repo's, not the reader's — a deployed site loads two to four families —
  // so the thing to hold is that every family is accounted for in writing.
  const readme = fs.readFileSync(
    path.join(__dirname, '..', '..', 'apps', 'web', 'public', 'fonts', 'README.md'),
    'utf8',
  );
  assert.equal(THEME_FONT_SET_IDS.length, 26, 'the original 23 set ids plus Cabin, Young Serif and Playfair Display');
  assert.ok(THEME_FONT_SET_IDS.includes('cabin'), 'NC Local controls use the requested Cabin family');
  assert.ok(THEME_FONT_SET_IDS.includes('young-serif'), 'Young Serif is a bundled set any role can pick');
  assert.ok(THEME_FONT_SET_IDS.includes('playfair'), 'Playfair Display is the Sketchbook heading face');

  // LICENSING. Every set has a row in the README table, and every row states
  // a licence. Six faces carry their licence text beside the binary.
  for (const setId of THEME_FONT_SET_IDS) {
    const row = readme.split('\n').find((line) => line.includes(`\`${setId}\``));
    assert.ok(row, `${setId} has a row in apps/web/public/fonts/README.md`);
    assert.match(row, /SIL OFL 1\.1/, `${setId} states its licence`);
  }
  for (const file of ['karrik', 'bagnard', 'avara', 'fragment-mono', 'young-serif', 'playfair-display']) {
    assert.ok(
      fs.existsSync(path.join(
        __dirname, '..', '..', 'apps', 'web', 'public', 'fonts', 'licenses', `${file}-OFL.txt`,
      )),
      `${file} travels with its licence text`,
    );
  }

  // LOADING. Every file in the directory is a family the system can reach,
  // and every file is recorded. A file nobody names is dead weight in the
  // repo; a set naming a file that is not there renders a fallback.
  const dir = path.join(__dirname, '..', '..', 'apps', 'web', 'public', 'fonts');
  const bundled = fs.readdirSync(dir).filter((name) => name.endsWith('.woff2'));
  const named = new Set(
    THEME_FONT_SET_IDS.flatMap((setId) => FONT_SETS[setId].faces.map((face) => `${face.file}.woff2`)),
  );
  for (const file of bundled) {
    assert.ok(named.has(file), `${file} is named by a bundled set`);
    assert.ok(readme.includes(file), `${file} has a README row`);
  }
  assert.equal(named.size, bundled.length, 'every named face has a file');

  // FALLBACK. Every stack names more than one family, so a face that has not
  // arrived degrades to something rather than to nothing.
  for (const setId of THEME_FONT_SET_IDS) {
    const families = FONT_SETS[setId].stack.split(',');
    assert.ok(families.length > 1, `${setId} declares a fallback after its own family`);
  }
});

test('Young Serif is a bundled single-file set that only Playbill defaults to', () => {
  assert.ok(THEME_FONT_SET_IDS.includes('young-serif'));
  // One static file claims 400 700, so a bold heading uses its glyphs, never a synthesized bold.
  assert.deepEqual(FONT_SETS['young-serif'].faces, [{ file: 'young-serif-latin', weight: '400 700' }]);
  assert.match(FONT_SETS['young-serif'].stack, /^'Young Serif', .*Georgia, serif$/);
  const css = buildTokenCss(THEME);
  const faces = [...css.matchAll(/@font-face \{([^}]+)\}/g)].map(([, body]) => body);
  const bundled = faces.filter((body) => body.includes("font-family: 'Young Serif';"));
  assert.equal(bundled.length, 1, 'one @font-face for the one file');
  assert.match(bundled[0], /font-weight: 400 700;/);
  const fallback = faces.filter((body) => body.includes("font-family: 'young-serif fallback';"));
  assert.equal(fallback.length, 1, 'one fallback with the regular metrics covers the range');
  assert.match(fallback[0], /font-weight: 400 700;[^]*size-adjust: 123\.92%;/);
  assert.match(fallback[0], /src: local\('Times New Roman'\), local\('Liberation Serif'\);/);
  assert.match(bundled[0], /src: url\('\/fonts\/young-serif-latin\.woff2'\) format\('woff2'\);/);
  const file = path.join(__dirname, '..', '..', 'apps', 'web', 'public', 'fonts', 'young-serif-latin.woff2');
  assert.ok(fs.statSync(file).size < 60 * 1024, 'the Latin subset is under 60KB');
  assert.deepEqual(THEME_PRESET_IDS.filter((id) => Object.values(getPreset(id).fonts || {}).includes('young-serif')), ['playbill']);
});

test('every face a preset or an option names is a bundled set with a real file', () => {
  for (const id of THEME_PRESET_IDS) {
    const preset = getPreset(id);
    const moved = PRESET_REMAPS.presets[id] || {};
    const named = [
      ...Object.values(preset.fonts || {}),
      ...Object.values(moved.componentFonts || {}),
      ...Object.values(moved.options || {}).flatMap(
        (group) => Object.values(group).flatMap((choice) => [
          ...Object.values(choice.fonts || {}),
          ...Object.values(choice.componentFonts || {}),
        ]),
      ),
    ];
    for (const setId of named) {
      assert.ok(THEME_FONT_SET_IDS.includes(setId), `${id} names the font set ${setId}`);
      const set = FONT_SETS[setId];
      assert.ok(set && set.faces.length > 0, `${setId} has at least one face`);
      for (const face of set.faces) {
        const file = path.join(
          __dirname, '..', '..', 'apps', 'web', 'public', 'fonts', `${face.file}.woff2`,
        );
        assert.ok(fs.existsSync(file), `${face.file}.woff2 is bundled`);
        assert.ok(
          fs.statSync(file).size < 60 * 1024,
          `${face.file}.woff2 subsets to a Latin woff2 under 60KB (brief §9, test 2)`,
        );
      }
    }
  }
});

/**
 * Whether a bundled woff2 carries an `fvar` table, read from its table
 * directory, which WOFF2 stores uncompressed. Known tag index 47 is fvar.
 */
function woff2HasFvar(file) {
  const buf = fs.readFileSync(path.join(__dirname, '..', '..', 'apps', 'web', 'public', 'fonts', `${file}.woff2`));
  assert.equal(buf.toString('latin1', 0, 4), 'wOF2', `${file} is a woff2`);
  let at = 48;
  const base128 = () => {
    let value = 0;
    for (;;) {
      const byte = buf[at++];
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
  };
  for (let i = buf.readUInt16BE(12); i > 0; i -= 1) {
    const flags = buf[at++];
    const index = flags & 0x3f;
    const tag = index === 63 ? buf.toString('latin1', at, (at += 4)) : null;
    if (index === 47 || tag === 'fvar') return true;
    base128();
    const version = flags >> 6;
    if ((index === 10 || index === 11) ? version === 0 : version !== 0) base128();
  }
  return false;
}

test('woff2HasFvar tells a variable face from a static one', () => {
  assert.equal(woff2HasFvar('source-serif-4-latin'), true);
  assert.equal(woff2HasFvar('young-serif-latin'), false);
  assert.equal(woff2HasFvar('merriweather-700-latin'), false);
});

test('the admin faces name the local fallback that takes the same room while the font loads', () => {
  const css = buildTokenCss({});
  assert.match(css, /--admin-font-ui: 'Source Sans 3', 'sans-humanist fallback', /);
  assert.match(css, /--admin-font-data: 'IBM Plex Mono', 'plex-mono fallback', /);
});

// A rule that only an Android phone uses: its first name is one of the system's own fonts.
const ANDROID_RULE = /src: local\('(?:Noto Serif|Roboto)/;

test('an Android phone gets stand-ins of its own size, for the fonts of the site only', () => {
  const rules = (theme) => [...buildTokenCss(theme).matchAll(/@font-face \{([^}]+)\}/g)].map(([, body]) => body).filter((body) => body.includes(" fallback';"));
  const read = (body, name) => parseFloat(body.match(new RegExp(`${name}: ([\\d.]+)%`))[1]);
  const key = (body) => body.match(/font-family: [^]*?font-weight: [^;]+;/)[0];
  for (const [preset, expected] of [
    ['mosaic', ["'archivo-condensed fallback';\n  font-weight: 700", "'libre-franklin fallback';\n  font-weight: 700"]],
    ['playbill', ["'serif-editorial fallback';\n  font-weight: 400", "'serif-editorial fallback';\n  font-weight: 700", "'young-serif fallback';\n  font-weight: 400 700"]],
  ]) {
    const all = rules({ preset });
    const android = all.filter((body) => ANDROID_RULE.test(body));
    assert.deepEqual(android.map((body) => key(body).replace(/^font-family: |;$/g, '')).sort(), expected);
    for (const body of android) {
      const usual = all.filter((other) => key(other) === key(body) && other !== body);
      assert.equal(usual.length, 1);
      // The browser tries the last rule first, so the usual local face wins where there is one.
      assert.ok(all.indexOf(body) < all.indexOf(usual[0]), 'the Android rule comes first');
      assert.equal(body.match(/unicode-range: .*/)[0], usual[0].match(/unicode-range: .*/)[0]);
      // Both rules draw a line box of the same height.
      for (const name of ['ascent-override', 'descent-override']) {
        const height = (rule) => read(rule, 'size-adjust') * read(rule, name);
        assert.ok(Math.abs(height(body) / height(usual[0]) - 1) < 0.001, `${key(body)} ${name}`);
      }
    }
  }
  // These have the width of the usual face, so they are in its rule.
  const regular = (name) => rules({}).find((body) => body.includes(`'${name} fallback'`));
  assert.match(regular('libre-franklin'), /local\('Liberation Sans'\), local\('Roboto'\);/);
  assert.match(regular('overpass-mono'), /local\('Liberation Mono'\), local\('Droid Sans Mono'\);/);
});

test('every face a live switch can reach is declared, whatever the build-time preset', () => {
  // config/theme arrives over onSnapshot, so the type map is LIVE: publishing
  // a preset, picking a heading-face option, naming a role outright in
  // config/theme.fonts, or opening the admin's theme preview all route
  // through buildRuntimeThemeCss, which writes a --font-* stack. A stack
  // naming a family this stylesheet never declared renders the FALLBACK. So
  // the declarations cover every bundled set, not just the one the build
  // happened to start on.
  const css = buildTokenCss({ preset: 'zine' });
  const declared = new Set([...css.matchAll(/font-family: '([^']+)'/g)].map((m) => m[1]));
  for (const setId of THEME_FONT_SET_IDS) {
    const set = FONT_SETS[setId];
    assert.ok(set, `${setId} is a bundled set`);
    assert.ok(declared.has(set.family), `${set.family} is declared, so a live switch to it renders`);
    const adjustedFaces = [...css.matchAll(/@font-face \{([^}]+)\}/g)]
      .map(([, body]) => body)
      .filter((body) => body.includes(`font-family: '${setId} fallback';`))
      .filter((body) => !ANDROID_RULE.test(body));
    const fallbackWeights = adjustedFaces.map((face) => face.match(/font-weight: ([\d ]+);/)?.[1]);
    // One static file claiming a range draws its regular glyphs across it, so
    // one fallback covers that range. Every other face needs both endpoints.
    const [only] = set.faces;
    const staticRange = set.faces.length === 1 && only.weight.includes(' ') && !woff2HasFvar(only.file);
    const bundledWeights = staticRange ? [only.weight] : set.faces.flatMap(({ weight }) => weight.split(' '));
    assert.deepEqual(fallbackWeights, bundledWeights, `${setId} has local fallbacks at its bundled weight endpoints`);
    for (const face of adjustedFaces) {
      assert.match(face, /src: local\(/);
      assert.match(face, /size-adjust: [\d.]+%;/);
      assert.doesNotMatch(face, /url\(/);
    }
  }
  // Including the families a document could never have named at build time.
  assert.match(css, /src: url\('\/fonts\/overpass-latin\.woff2'\)/);
  assert.match(css, /src: url\('\/fonts\/merriweather-700-latin\.woff2'\)/);

  // Brief §4 — "a deployed site loads only the faces its active preset and
  // its picked options use" — is a statement about DOWNLOADS, and this test
  // cannot measure a download. What keeps it true is that @font-face is lazy
  // by specification: the browser fetches the file only when a rendered
  // element resolves to the family. So the two facts the generator can be
  // held to are the ones asserted here — every reachable family is declared,
  // and each declaration points at a bundled file and nothing else.
  const files = [...css.matchAll(/src: url\('\/fonts\/([^']+)\.woff2'\)/g)].map((m) => m[1]);
  assert.equal(new Set(files).size, files.length, 'no file is declared twice');
  for (const file of files) {
    const bundled = path.join(
      __dirname, '..', '..', 'apps', 'web', 'public', 'fonts', `${file}.woff2`,
    );
    assert.ok(fs.existsSync(bundled), `${file}.woff2 is bundled, so no request 404s`);
  }
  assert.doesNotMatch(css, /src: url\('https?:/, 'no font CDN at runtime (ADR 0001, decision 10)');
});

test('a picked heading option changes the face the heading role resolves to', () => {
  const css = buildTokenCss({ preset: 'zine', optionPicks: { headingFace: 'avara' } });
  assert.match(css, /--font-heading: 'Avara'/);
  assert.match(css, /src: url\('\/fonts\/avara-latin\.woff2'\)/);
  // Karrik stays DECLARED — the operator can pick it back without a rebuild —
  // but nothing resolves to it, so nothing renders it and nothing fetches it.
  assert.match(css, /src: url\('\/fonts\/karrik-latin\.woff2'\)/);
  assert.doesNotMatch(css, /--font-heading: 'Karrik'/);
});

// ------------------------------------------------- the admin set (brief §8.2)

test('the admin set is emitted once per mode and never inside a theme block', () => {
  // THEME is the light default, so the two occurrences are exactly the two
  // modes. A dark or system deployment repeats the dark values once more
  // under :root:not([data-mode]) — the first-paint block above — and that
  // repeat is per POLICY, still never per theme.
  const css = buildTokenCss(THEME);
  const { names } = resolveAdminTokens(THEME, loadTokens());
  assert.ok(names.length > 20, 'the admin set is not nearly empty');
  for (const name of names) {
    const occurrences = [...css.matchAll(new RegExp(`${name}:`, 'g'))].length;
    assert.equal(occurrences, 2, `${name} is declared once per mode, not once per theme`);
  }
  // The mechanical statement of "the admin ignores data-theme".
  for (const block of css.matchAll(/:root\[data-theme='[\w-]+'\]\[data-mode='\w+'\] \{([^}]*)\}/g)) {
    assert.doesNotMatch(block[1], /--admin-/, 'no admin token rides a theme block');
  }
});

test('the admin takes the event\'s colours: the brand colour by default, or a house scheme', () => {
  // The default: the rail and the action family derive from the resolved
  // brand primary per mode. Civic's own primary already reads under white
  // text, so it is the action colour as given.
  const css = buildTokenCss(THEME);
  const light = css.match(/Admin identity — light[^{]*\{([^}]*)\}/);
  const dark = css.match(/Admin identity — dark[^{]*\{([^}]*)\}/);
  assert.match(light[1], /--admin-action-rgb: 26 82 150;/);
  assert.match(light[1], /--admin-rail-ground-rgb: \d+ \d+ \d+;/);
  assert.doesNotMatch(light[1], /--admin-rail-ground-rgb: 17 29 48;/, 'the authored navy rail gave way');
  assert.match(dark[1], /--admin-action-rgb: \d+ \d+ \d+;/);

  // A house scheme: the same derivation from the scheme's own seed.
  const forest = buildTokenCss({ ...THEME, adminScheme: 'forest' });
  const forestLight = forest.match(/Admin identity — light[^{]*\{([^}]*)\}/);
  assert.match(forestLight[1], /--admin-action-rgb: 30 96 62;/);

  // The scheme never reaches a theme block: the admin still ignores data-theme.
  for (const block of forest.matchAll(/:root\[data-theme='[\w-]+'\]\[data-mode='\w+'\] \{([^}]*)\}/g)) {
    assert.doesNotMatch(block[1], /--admin-/);
  }
});

// ------------------------------------------------ the motif layer (brief §3.8)

test('every motion step has one job, and the two moments share one curve', () => {
  // The owner added public-site movement (issue 2055): it settles on its own
  // named curve, --motion-settle. Enter and exit still share --motion-ease.
  // Expansion record §2.2 gives each duration step a job: fast is the exit,
  // base is the enter, slow is the press, signature is the one signature a
  // surface owns. There is one curve. An enter must never open on ease-in,
  // which would delay the response at the one moment the reader is watching,
  // and an exit that used a second curve would make the two moments read as
  // two systems — so the asymmetry is carried by DURATION alone.
  const css = buildTokenCss(THEME);
  assert.match(css, /--motion-fast: var\(--er-duration-fast\);/);
  assert.match(css, /--motion-base: var\(--er-duration-base\);/);
  assert.match(css, /--motion-slow: var\(--er-duration-slow\);/);
  assert.match(css, /--motion-signature: var\(--er-duration-signature\);/);
  assert.match(css, /--motion-ease: var\(--er-easing-out\);/);

  const { primitives, semantic } = loadTokens();
  assert.deepEqual(Object.keys(primitives.scalar.easing), ['out', 'settle'], 'one curve for enter and exit, one for movement to settle');
  assert.equal(
    Object.keys(semantic.motion).filter((step) => step.startsWith('ease')).length,
    1,
    'tier 2 offers one easing token for enter and exit',
  );
  assert.match(primitives.scalar.easing.out, /^cubic-bezier\(0, 0, /, 'the curve decelerates');
  // The settle curve decelerates too: it starts fast and never overshoots.
  const [x1, y1, x2, y2] = primitives.scalar.easing.settle.match(/[\d.]+/g).map(Number);
  assert.ok(y1 >= x1 && y2 <= 1 && x2 <= 1, 'the settle curve decelerates without overshoot');

  // The exit is faster than the enter that brought the element in.
  const ms = (value) => Number(String(value).replace('ms', ''));
  assert.ok(ms(primitives.scalar.duration.fast) < ms(primitives.scalar.duration.base));
});

test('the focus ring is its own token pair, never a rule weight', () => {
  // Expansion record §2.1: one ring on every public control, 3px, outside
  // the element. It reads its own family so a retune of the rule scale
  // cannot thin the one signal that answers "where am I".
  const css = buildTokenCss(THEME);
  assert.match(css, /--focus-ring-width: var\(--er-width-focus-ring\);/);
  assert.match(css, /--focus-ring-offset: var\(--er-width-focus-offset\);/);

  const { primitives } = loadTokens();
  assert.equal(primitives.scalar.width['focus-ring'], '3px');
  assert.ok(
    parseFloat(primitives.scalar.width['focus-ring'])
      > parseFloat(primitives.scalar.width.strong),
    'the ring outweighs the strong rule, so it is never read as structure',
  );
  assert.ok(parseFloat(primitives.scalar.width['focus-offset']) > 0, 'the ring sits outside');
});

test('the state shares resolve in both modes, and dark carries the higher share', () => {
  // Expansion record §2.1. A state tint is ink mixed into the ground at a
  // fixed share, so the share is a number and not a colour: it never lands
  // in a palette block, and it is emitted per mode because the same amount
  // of ink reads as a smaller step on a dark ground.
  const tokens = loadTokens();
  const { names, values } = resolveStateTokens(tokens);
  assert.deepEqual(names, [
    '--state-hover-share',
    '--state-pressed-share',
    '--state-selected-share',
  ]);

  const share = (mode, name) => {
    const ref = values[mode][name].match(/^var\((--er-state-[\w-]+)\)$/);
    assert.ok(ref, `${name} in ${mode} reads a tier 1 primitive`);
    const step = ref[1].replace('--er-state-', '');
    const raw = tokens.primitives.scalar.state[step];
    assert.ok(raw !== undefined, `${ref[1]} is declared in tier 1`);
    return Number(raw);
  };

  for (const name of names) {
    const light = share('light', name);
    const dark = share('dark', name);
    assert.ok(light > 0 && light < 1, `${name} light is a share`);
    assert.ok(dark > 0 && dark < 1, `${name} dark is a share`);
    assert.ok(dark > light, `${name} carries more ink in dark mode`);
  }

  // A press is the firmest tint and a hover the lightest, in both modes, so
  // the three states never read as the same state.
  for (const mode of ['light', 'dark']) {
    assert.ok(share(mode, '--state-hover-share') < share(mode, '--state-selected-share'));
    assert.ok(share(mode, '--state-selected-share') < share(mode, '--state-pressed-share'));
  }

  // Both mode blocks carry the whole family, and neither is a colour block.
  const css = buildTokenCss(THEME);
  for (const mode of ['light', 'dark']) {
    const block = css.match(
      new RegExp(`:root\\[data-mode='${mode}'\\],\\n\\[data-mode='${mode}'\\] \\{([^}]*--state-[^}]*)\\}`),
    );
    assert.ok(block, `the ${mode} state block exists`);
    for (const name of names) assert.match(block[1], new RegExp(`${name}: `));
  }
});

test('the held-up figure inlines its drawings and falls back to the ampersand', () => {
  const { motifs } = loadTokens();
  for (const [setId, set] of Object.entries(motifs.sets)) {
    const css = buildTokenCss({ ...THEME, motifSet: setId });
    const block = css.match(new RegExp(`\\[data-motif-set='${setId}'\\] \\{([^}]*)\\}`))[1];
    if (!set.wait) {
      assert.match(block, /--motif-wait-glyph: inline-block;/, `${setId} shows the ampersand`);
      assert.match(block, /--motif-wait-drawn: none;/);
      assert.doesNotMatch(block, /--motif-wait-body/);
      continue;
    }
    assert.match(block, /--motif-wait-glyph: none;/, `${setId} shows its drawing`);
    // A stalled load must not have to fetch the drawing that explains it.
    for (const layer of ['body', 'part']) {
      assert.match(block, new RegExp(`--motif-wait-${layer}: url\\("data:image/svg\\+xml,%3Csvg `), `${setId} inlines its ${layer}`);
    }
    // Another site's first stylesheet names the files instead.
    const other = buildTokenCss({ ...THEME, motifSet: 'none' }).match(new RegExp(`\\[data-motif-set='${setId}'\\] \\{([^}]*)\\}`))[1];
    for (const layer of ['body', 'part']) {
      assert.ok(other.includes(`--motif-wait-${layer}: url('/motifs/${set.assetDir}/${set.wait[layer]}');`), `${setId} names its ${layer}`);
    }
    assert.match(block, new RegExp(`--motif-wait-pivot: ${set.wait.pivot};`));
    assert.match(block, new RegExp(`--motif-wait-swing: ${set.wait.swing};`));
  }
});

test('every motif set gets a slot-resolution block, and its assets exist', () => {
  const css = buildTokenCss(THEME);
  const { motifs } = loadTokens();
  assert.deepEqual(Object.keys(motifs.sets).sort(), [...THEME_MOTIF_SET_IDS].sort());
  for (const [setId, set] of Object.entries(motifs.sets)) {
    const block = css.match(new RegExp(`\\[data-motif-set='${setId}'\\] \\{([^}]*)\\}`));
    assert.ok(block, `${setId} has a slot-resolution block`);
    assert.match(block[1], new RegExp(`--motif-set: ${setId};`));
    for (const slot of motifs.slots) {
      assert.match(block[1], new RegExp(`--motif-${slot}:`), `${setId} resolves ${slot}`);
      const asset = set.slots[slot];
      if (!asset) continue;
      const file = path.join(
        __dirname, '..', '..', 'apps', 'web', 'public', 'motifs', set.assetDir, asset,
      );
      assert.ok(fs.existsSync(file), `${setId}/${asset} is shipped`);
      const svg = fs.readFileSync(file, 'utf8');
      // A motif inherits theme ink and carries no color of its own (§2.3).
      assert.doesNotMatch(svg, /#[0-9a-fA-F]{3,8}\b/, `${setId}/${asset} carries no color literal`);
      assert.doesNotMatch(svg, /rgb\(/, `${setId}/${asset} carries no color literal`);
    }
  }
});

test('a preset that ships a motif set on gets it as the baseline too', () => {
  const css = buildTokenCss({ preset: 'field-guide' });
  assert.match(css, /--motif-set: botanical;/);
  assert.match(css, /--motif-nameplate-mark: url\('\/motifs\/botanical\/nameplate-mark\.svg'\);/);
  // A client may switch a set or turn motifs off (brief §3.8).
  assert.match(buildTokenCss({ preset: 'field-guide', motifSet: 'none' }), /--motif-set: none;/);
});

test('every component token has a rule that draws it', () => {
  // design/tokens/components.json states the rule itself, in its scope note:
  // "Every token here is read by a rule in a stylesheet under apps/web/src.
  // Add a new contract with the rule that draws it."
  //
  // That sentence held for the schedule row and stopped holding for the
  // masthead: eighteen Header styles were each setting a metadata placement
  // and a double-rule width, and nothing read either one. An operator picked
  // an option and the page did not move. This test is why that cannot come
  // back — a name added to the contract file without a rule fails the build,
  // by name, here.
  const { components } = loadTokens();
  // Comments are stripped first. A token named in a note explaining why it
  // is not drawn yet would otherwise pass this test by being talked about.
  const webSrc = path.join(__dirname, '..', '..', 'apps', 'web', 'src');
  const stylesheet = fs.readdirSync(webSrc, { recursive: true })
    .filter((file) => file.endsWith('.css') && !file.startsWith('generated' + path.sep))
    .map((file) => fs.readFileSync(path.join(webSrc, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' '))
    .join('\n');
  const names = [];
  const walk = (node) => {
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith('--')) names.push(key);
      else if (value && typeof value === 'object') walk(value);
    }
  };
  walk(components);
  assert.ok(names.length > 40, 'the contract file was read');
  for (const name of names) {
    // A rule reads a token with var(), and a style query reads one by name.
    const read = stylesheet.includes(`var(${name}`) || stylesheet.includes(`style(${name}`);
    assert.ok(read, `${name} is declared in components.json but no rule draws it`);
  }
});

test('a home look value a style does not state is written nowhere, and a style change clears it', () => {
  const contract = Object.keys(JSON.parse(fs.readFileSync(path.join(TOKENS_DIR, 'components.json'), 'utf8'))['home-look']);
  for (const id of THEME_PRESET_IDS) {
    const own = Object.keys(PRESET_REMAPS.presets[id]?.tokens ?? {}).filter((name) => name.startsWith('--home-'));
    assert.deepEqual(own.length > 0, id !== 'sketchbook', id);
    const css = buildTokenCss({ preset: id });
    for (const name of contract) assert.equal(css.includes(`${name}:`), own.includes(name), `${id} ${name}`);
  }
  const sketchbook = resolvePresetTokens({ preset: 'sketchbook' }, { resetComponents: true });
  for (const name of contract) assert.equal(sketchbook[name], 'initial', name);
});

test('every style shows an urgent notice and a held-over dropzone by more than colour', () => {
  // Adversarial review of the 2026-09-10 wave: Zine set the notice bar's
  // rest rule to the strong width, which is the urgent width, and Zine and
  // Atlas drew the dropzone solid at rest, which is the drag-over style. A
  // level or a state shown by colour alone is what brief §2.4 forbids, so
  // the resolved tokens of every style, in its recommended configuration,
  // must differ between the two states on a width or a style.
  const contracts = JSON.parse(fs.readFileSync(path.join(TOKENS_DIR, 'components.json'), 'utf8'));
  const defaults = {};
  for (const [name, contract] of Object.entries(contracts)) {
    if (name.startsWith('$')) continue;
    for (const [token, value] of Object.entries(contract)) {
      if (!token.startsWith('$')) defaults[token] = value;
    }
  }
  for (const id of THEME_PRESET_IDS) {
    const resolved = {
      ...defaults,
      ...resolvePresetTokens(recommendedConfiguration(id), { resetComponents: true }),
    };
    assert.notEqual(
      resolved['--notice-bar-rule-width'],
      resolved['--notice-bar-urgent-rule-width'],
      `${id}: an urgent notice takes a different rule weight from a plain one`,
    );
    const rest = `${resolved['--dropzone-rule-style']} ${resolved['--dropzone-rule-width']}`;
    const held = `solid ${resolved['--dropzone-drag-rule-width']}`;
    assert.notEqual(rest, held, `${id}: a held-over dropzone changes its rule, not only its colour`);
  }
});

test('every style and every quote choice draws quotation marks, and never two sets', () => {
  // The editor tells operators not to type quotation marks because the page
  // draws them (adversarial review of the 2026-09-10 wave: four of six
  // styles drew none). Two devices: the large opening mark above the
  // sentence and the inline pair around it. Every configuration turns on
  // exactly one.
  const contracts = JSON.parse(fs.readFileSync(path.join(TOKENS_DIR, 'components.json'), 'utf8'));
  const quote = Object.fromEntries(
    Object.entries(contracts['pull-quote']).filter(([token]) => !token.startsWith('$')),
  );
  for (const id of THEME_PRESET_IDS) {
    const preset = getPreset(id);
    const choices = (preset.options.quote?.choices ?? []).map((choice) => choice.id);
    for (const choice of [undefined, ...choices]) {
      const theme = { ...recommendedConfiguration(id) };
      if (choice) theme.optionPicks = { ...theme.optionPicks, quote: choice };
      const resolved = { ...quote, ...resolvePresetTokens(theme, { resetComponents: true }) };
      const large = resolved['--pull-quote-mark-display'] !== 'none';
      const inline = resolved['--pull-quote-quotes-display'] !== 'none';
      assert.equal(
        large || inline,
        true,
        `${id} ${choice ?? '(recommended)'}: the quote draws its marks`,
      );
      assert.equal(large && inline, false, `${id} ${choice ?? '(recommended)'}: not both sets of marks`);
    }
  }
});

test('only a site with a look writes the look colors', () => {
  const plain = buildTokenCss({ preset: 'nclocal', homeLook: 'plain' });
  const centered = buildTokenCss({ preset: 'nclocal', homeLook: 'centered' });
  const looks = Object.entries(loadTokens().semantic.color).filter(([, spec]) => spec.look);
  assert.equal(looks.length, 5);
  for (const [name] of looks) {
    assert.ok(!plain.includes(`${name}:`), `${name} is left out of a plain site`);
    assert.ok(centered.includes(`${name}:`), `${name} is written for a site with a look`);
  }
});
