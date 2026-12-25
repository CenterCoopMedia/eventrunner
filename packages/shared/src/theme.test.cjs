'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
// The preset remaps register themselves with the resolver when required; a
// style's tokens and picks cannot be resolved until they are (2026-09-10
// vocabulary expansion).
require('./presetRemaps.cjs');

const {
  THEME_MODES,
  THEME_MODE_POLICIES,
  DEFAULT_MODE_POLICY,
  THEME_FONT_ROLES,
  THEME_COLOR_KEYS,
  THEME_COLOR_KEY_ALIASES,
  canonicalColorKey,
  configuredThemeColor,
  hexToRgb,
  DARK_GROUND_RGB,
  DARK_MIN_CONTRAST,
  DARK_MIN_CONTRAST_UI,
  THEME_CONTRAST_PAIRS,
  THEME_PRESET_IDS,
  ADMIN_TOKEN_SET,
  THEME_DOC_KEYS,
  ADMIN_SCHEME_IDS,
  ADMIN_SCHEME_TOKENS,
  DEFAULT_ADMIN_SCHEME,
  resolveAdminScheme,
  DEFAULT_PRESET_ID,
  recommendedConfiguration,
  THEME_SITE_STYLE_FIELDS,
  deriveBrandSteps,
  BRAND_STEP_KEYS,
  resolveThemePalettes,
  findThemeContrastFailures,
  getPreset,
  presetRemapsLoaded,
  registerPresetRemaps,
  resolveComponentFonts,
  resolveFontRoles,
  resolveMotifSet,
  resolvePresetTokens,
  resolveShape,
  rgbToHex,
  contrastRatio,
  relativeLuminance,
  mixRgb,
  liftToContrast,
  deriveDarkColors,
  deriveRuleColors,
  deriveMoreContrastColors,
  resolveMode,
  THEME_HEADERS,
  DEFAULT_HEADER,
  resolveHeader,
  isRgb,
} = require('./theme.cjs');

/** WCAG 1.4.11: the non-text bar a form-control boundary must clear. */
const CONTROL_BORDER_MIN_CONTRAST = 3;

/** The demo event's light palette, as RGB triples (no hex literals here). */
const LIGHT = {
  primary: [21, 94, 117],
  primaryDark: [12, 66, 82],
  primaryLight: [79, 147, 166],
  accent: [154, 52, 18],
  surface: [247, 247, 245],
  surfaceAlt: [236, 236, 234],
  ink: [22, 33, 44],
  inkMuted: [71, 82, 94],
  success: [22, 101, 52],
  warning: [180, 83, 9],
  danger: [185, 28, 28],
  highlight: [161, 98, 7],
  keynote: [109, 40, 217],
};

test('relative luminance runs from black to white', () => {
  assert.equal(relativeLuminance([0, 0, 0]), 0);
  assert.equal(Math.round(relativeLuminance([255, 255, 255]) * 1000) / 1000, 1);
});

test('contrast is symmetric and tops out at 21:1', () => {
  const white = [255, 255, 255];
  const black = [0, 0, 0];
  assert.equal(Math.round(contrastRatio(white, black)), 21);
  assert.equal(contrastRatio(white, black), contrastRatio(black, white));
  assert.equal(contrastRatio(white, white), 1);
});

test('mixRgb blends between the two ends', () => {
  assert.deepEqual(mixRgb([0, 0, 0], [100, 200, 40], 0), [0, 0, 0]);
  assert.deepEqual(mixRgb([0, 0, 0], [100, 200, 40], 1), [100, 200, 40]);
  assert.deepEqual(mixRgb([0, 0, 0], [100, 200, 40], 0.5), [50, 100, 20]);
});

test('liftToContrast leaves a color alone once it already clears the bar', () => {
  const ground = [...DARK_GROUND_RGB.surface];
  const alreadyBright = [255, 255, 255];
  assert.deepEqual(liftToContrast(alreadyBright, ground), alreadyBright);
});

test('the designed dark ground clears the contrast bar in every text pair', () => {
  const { surface, surfaceAlt, ink, inkMuted } = DARK_GROUND_RGB;
  for (const [textName, text] of [['ink', ink], ['inkMuted', inkMuted]]) {
    for (const [groundName, ground] of [['surface', surface], ['surfaceAlt', surfaceAlt]]) {
      const ratio = contrastRatio(text, ground);
      assert.ok(
        ratio >= DARK_MIN_CONTRAST,
        `${textName} on ${groundName} is ${ratio.toFixed(2)}:1`,
      );
    }
  }
});

test('every derived dark color clears the contrast bar on the dark ground', () => {
  const dark = deriveDarkColors(LIGHT);
  assert.deepEqual(Object.keys(dark).sort(), [...THEME_COLOR_KEYS].sort());
  for (const key of THEME_COLOR_KEYS) {
    if (key === 'surface' || key === 'surfaceAlt') continue;
    // primaryLight is the soft fill step — non-text user interface, so it
    // holds the 3:1 bar rather than the 4.5:1 text bar.
    const bar = key === 'primaryLight' ? DARK_MIN_CONTRAST_UI : DARK_MIN_CONTRAST;
    const ratio = contrastRatio(dark[key], DARK_GROUND_RGB.surface);
    assert.ok(ratio >= bar, `${key} on the dark ground is ${ratio.toFixed(2)}:1`);
  }
});

test('the three brand steps stay in order in dark mode, mirrored', () => {
  const dark = deriveDarkColors(LIGHT);
  // On a dark ground more emphasis is brighter, so the ladder mirrors:
  // the soft step is dimmest and the emphasis step is brightest.
  const soft = relativeLuminance(dark.primaryLight);
  const base = relativeLuminance(dark.primary);
  const emphasis = relativeLuminance(dark.primaryDark);
  assert.ok(soft < base, 'the soft step sits below the brand color');
  assert.ok(base < emphasis, 'the emphasis step sits above the brand color');
});

test('the dark ground and ink are designed, not taken from the light palette', () => {
  const dark = deriveDarkColors(LIGHT);
  for (const key of ['surface', 'surfaceAlt', 'ink', 'inkMuted']) {
    assert.deepEqual(dark[key], [...DARK_GROUND_RGB[key]]);
    assert.notDeepEqual(dark[key], LIGHT[key]);
  }
});

test('a derived dark color keeps its own hue rather than turning grey', () => {
  const dark = deriveDarkColors(LIGHT);
  // The blue-teal brand color stays blue-dominant; the rust accent stays
  // red-dominant. A lift that flattened hue would break both.
  assert.ok(dark.primary[2] > dark.primary[0], 'primary stays blue-dominant');
  assert.ok(dark.accent[0] > dark.accent[2], 'accent stays red-dominant');
});

test('a malformed light palette entry is skipped, not guessed at', () => {
  const dark = deriveDarkColors({ ...LIGHT, primary: 'teal', keynote: undefined });
  assert.equal(dark.primary, undefined);
  assert.equal(dark.keynote, undefined);
  assert.ok(dark.accent);
});

test('rule colors are ink mixed into the surface, hairline lightest', () => {
  const light = deriveRuleColors({ ink: LIGHT.ink, surface: LIGHT.surface });
  assert.deepEqual(Object.keys(light).sort(), ['control', 'hairline', 'nameplate', 'strong']);
  assert.deepEqual(light.nameplate, [...LIGHT.ink]);
  const onSurface = (rgb) => contrastRatio(rgb, LIGHT.surface);
  assert.ok(onSurface(light.hairline) < onSurface(light.control));
  assert.ok(onSurface(light.control) < onSurface(light.strong));
  assert.ok(onSurface(light.strong) < onSurface(light.nameplate));
});

test('the control border clears the 3:1 non-text bar against surface and surfaceAlt, in both modes', () => {
  // WCAG 1.4.11: a form control's boundary needs 3:1 against the ground it
  // actually renders on. Every input in the repo sits on either `surface`
  // or `surfaceAlt` (design brief §3.3's two grounds), so both are checked,
  // and both modes get their own designed ground — dark mode is its own
  // palette, never light mode reversed.
  const light = deriveRuleColors({ ink: LIGHT.ink, surface: LIGHT.surface });
  const lightAlt = deriveRuleColors({ ink: LIGHT.ink, surface: LIGHT.surfaceAlt });
  const dark = deriveRuleColors({ ink: DARK_GROUND_RGB.ink, surface: DARK_GROUND_RGB.surface });
  const darkAlt = deriveRuleColors({
    ink: DARK_GROUND_RGB.ink,
    surface: DARK_GROUND_RGB.surfaceAlt,
  });

  const cases = [
    ['light on surface', light.control, LIGHT.surface],
    ['light on surfaceAlt', lightAlt.control, LIGHT.surfaceAlt],
    ['dark on surface', dark.control, DARK_GROUND_RGB.surface],
    ['dark on surfaceAlt', darkAlt.control, DARK_GROUND_RGB.surfaceAlt],
  ];
  for (const [label, border, ground] of cases) {
    const ratio = contrastRatio(border, ground);
    assert.ok(
      ratio >= CONTROL_BORDER_MIN_CONTRAST,
      `${label}: control border is ${ratio.toFixed(2)}:1, needs >= ${CONTROL_BORDER_MIN_CONTRAST}:1`,
    );
  }
});

test('rule colors invert with the mode, so a rule reads on either ground', () => {
  const dark = deriveRuleColors({
    ink: DARK_GROUND_RGB.ink,
    surface: DARK_GROUND_RGB.surface,
  });
  // On a dark ground the hairline is LIGHTER than the surface it sits on.
  assert.ok(
    relativeLuminance(dark.hairline) > relativeLuminance(DARK_GROUND_RGB.surface),
    'dark hairline lifts off the ground',
  );
});

// ------------------------------------- the publish-time contract (brief §5.2)

test('more contrast meets the public reading targets in every style and mode', () => {
  for (const preset of THEME_PRESET_IDS) {
    for (const brandColor of [undefined, rgbToHex([245, 220, 130])]) {
      const palettes = resolveThemePalettes({ preset, brandColor });
      const before = JSON.stringify(palettes);
      for (const mode of THEME_MODES) {
        const palette = palettes[mode];
        const colors = deriveMoreContrastColors(palette);
        assert.deepEqual(Object.keys(colors).sort(), [
          'secondary', 'hairline', 'strong', 'nameplate', 'control',
        ].sort());
        for (const ground of [palette.surface, palette.surfaceAlt]) {
          assert.ok(contrastRatio(palette.ink, ground) >= 7, `${preset} ${mode}: body`);
          assert.ok(contrastRatio(colors.secondary, ground) >= 7, `${preset} ${mode}: secondary`);
          assert.ok(contrastRatio(colors.control, ground) >= 4.5, `${preset} ${mode}: control`);
          const weights = ['hairline', 'strong', 'nameplate'].map((weight) => contrastRatio(colors[weight], ground));
          assert.ok(weights[0] >= 3 && weights[0] <= weights[1] && weights[1] <= weights[2], `${preset} ${mode}: rule order`);
        }
      }
      assert.equal(JSON.stringify(palettes), before, 'the preference never changes stored palette values');
    }
  }
});

test('more contrast uses Advanced grounds and preserves an already readable override', () => {
  const palette = resolveThemePalettes({ preset: 'civic', tokens: { light: {
    surface: rgbToHex([180, 180, 180]), surfaceAlt: rgbToHex([175, 175, 175]),
    ink: rgbToHex([0, 0, 0]), inkMuted: rgbToHex([60, 60, 60]),
  } } }).light;
  const colors = deriveMoreContrastColors(palette);
  for (const ground of [palette.surface, palette.surfaceAlt]) {
    assert.ok(contrastRatio(colors.secondary, ground) >= 7);
    assert.ok(contrastRatio(colors.control, ground) >= 4.5);
  }
  const readable = { ...palette, inkMuted: [0, 0, 0] };
  assert.deepEqual(deriveMoreContrastColors(readable).secondary, readable.inkMuted);
});

test('more contrast keeps the better ink when opposed Advanced grounds cannot meet its target', () => {
  const palette = { ink: [117, 117, 117], inkMuted: [117, 117, 117], surface: [0, 0, 0], surfaceAlt: [255, 255, 255] };
  const colors = deriveMoreContrastColors(palette);
  assert.deepEqual(colors.secondary, palette.inkMuted);
  assert.deepEqual(deriveMoreContrastColors({}), {});
});

test('more contrast reaches a rule target between opposed grounds before the endpoint', () => {
  const palette = { ink: [30, 30, 30], inkMuted: [30, 30, 30], surface: [30, 30, 30], surfaceAlt: [220, 220, 220] };
  const colors = deriveMoreContrastColors(palette);
  for (const ground of [palette.surface, palette.surfaceAlt]) {
    assert.ok(contrastRatio(colors.hairline, ground) >= 3);
  }
});

test('the contrast contract measures primaryDark on surface, in both directions', () => {
  // CtaBlock paints primaryDark as the hover BACKGROUND under a surface
  // label; LinkGroupBlock and SessionMaterialsList render it as TEXT on
  // surface. Contrast is symmetric, so the one pair covers both — and it is
  // the text bar, because one of the two really is text.
  const pair = THEME_CONTRAST_PAIRS.find(
    (p) => p.foreground === 'primaryDark' && p.background === 'surface',
  );
  assert.ok(pair, 'primaryDark on surface is part of the contract');
  assert.equal(pair.min, 4.5);
});

test('a primaryDark that cannot be read on the surface fails the publish gate', () => {
  // A pre-preset document: its stored colors ARE the light palette, so the
  // failure lands in light mode. The dark mode is derived and lifted, so it
  // clears the bar on its own — which is the point of measuring both.
  const failing = {
    colors: {
      ...Object.fromEntries(
        Object.entries(LIGHT).map(([role, rgb]) => [role, rgbToHex(rgb)]),
      ),
      // Two steps off the surface: fine as a tint, unreadable as a link.
      primaryDark: rgbToHex(mixRgb(LIGHT.surface, LIGHT.primary, 0.2)),
    },
  };
  const failures = findThemeContrastFailures(failing);
  const named = failures.filter((f) => f.foreground === 'primaryDark');
  assert.equal(named.length, 1, 'the pair fails once, in the mode that fails');
  assert.equal(named[0].mode, 'light');
  assert.equal(named[0].background, 'surface');
  // The message starts with the token the branding form marks (#2622).
  assert.match(named[0].message, /^theme\.tokens\.light\.primaryDark: the dark primary color on the page background in light mode measures \d\.\d\d:1\. Use at least 4\.5:1$/);
  assert.ok(named[0].ratio < 4.5);

  // The same document with its real emphasis step publishes clean.
  const passing = {
    colors: Object.fromEntries(
      Object.entries(LIGHT).map(([role, rgb]) => [role, rgbToHex(rgb)]),
    ),
  };
  assert.deepEqual(findThemeContrastFailures(passing), []);
});

test('a contrast failure names the token to change (issue 2622)', () => {
  const light = Object.fromEntries(Object.entries(LIGHT).map(([role, rgb]) => [role, rgbToHex(rgb)]));
  const fields = (colors) => [...new Set(findThemeContrastFailures({ colors: { ...light, ...colors } })
    .filter((failure) => failure.mode === 'light').map((failure) => failure.field))];
  // Text that is unreadable on both backgrounds is the text's own fault.
  assert.deepEqual(fields({ inkMuted: light.surface }), ['theme.tokens.light.inkMuted']);
  // Text that is unreadable only on the alternate background is that background's.
  assert.deepEqual(fields({ surfaceAlt: light.ink }), ['theme.tokens.light.surfaceAlt']);
});

test('every preset passes the whole contract, primaryDark included', () => {
  // A designed palette must pass BY CONSTRUCTION (brief §8.1), so extending
  // the contract has to be checked against the six palettes before it can
  // ship. None of them needed retuning: the emphasis step is darker than the
  // brand color it steps off, and the brand color already clears 4.5:1.
  for (const id of THEME_PRESET_IDS) {
    assert.deepEqual(findThemeContrastFailures({ preset: id }), [], `${id} publishes clean`);
    const preset = getPreset(id);
    for (const mode of ['light', 'dark']) {
      const palette = preset.palette[mode];
      const ratio = contrastRatio(palette.primaryDark, palette.surface);
      assert.ok(
        ratio >= 4.5,
        `${id} ${mode}: primaryDark on surface is ${ratio.toFixed(2)}:1`,
      );
      // And it really is the emphasis step, not a second name for primary.
      assert.notDeepEqual(palette.primaryDark, palette.primary);
    }
  }
});

test('resolveMode reads the policy, and an unknown policy falls back to the default', () => {
  assert.equal(resolveMode('light', true), 'light');
  assert.equal(resolveMode('dark', false), 'dark');
  assert.equal(resolveMode('system', true), 'dark');
  assert.equal(resolveMode('system', false), 'light');
  assert.equal(resolveMode(undefined, true), DEFAULT_MODE_POLICY);
  assert.equal(resolveMode('sepia', true), DEFAULT_MODE_POLICY);
  assert.ok(THEME_MODE_POLICIES.includes(DEFAULT_MODE_POLICY));
});

test('the four headers are the whole vocabulary, and standard is the base', () => {
  assert.deepEqual([...THEME_HEADERS], ['standard', 'masthead', 'compact', 'minimal']);
  assert.equal(DEFAULT_HEADER, 'standard');
  assert.equal(THEME_HEADERS[0], DEFAULT_HEADER);
});

test('the theme states the default header and a page may override it', () => {
  assert.equal(resolveHeader('masthead'), 'masthead');
  assert.equal(resolveHeader('masthead', 'minimal'), 'minimal');
  // A theme that names none, and a page that names none, both fall to the
  // base rather than to no header at all.
  assert.equal(resolveHeader(undefined), DEFAULT_HEADER);
  assert.equal(resolveHeader('masthead', undefined), 'masthead');
  assert.equal(resolveHeader('letterpress'), DEFAULT_HEADER);
  assert.equal(resolveHeader('masthead', 'letterpress'), 'masthead');
  assert.equal(resolveHeader('constructor'), DEFAULT_HEADER);
});

test('the font roles are heading, body, data, and mono — accent is not one of them', () => {
  assert.deepEqual([...THEME_FONT_ROLES], ['heading', 'body', 'data', 'mono']);
  assert.ok(!THEME_FONT_ROLES.includes('accent'));
});

test('all eight styles are first-class, in picker order, led by the default', () => {
  // Owner calibration, 2026-08-27. The stability tier is withdrawn: no style
  // carries a tier, nothing is labelled experimental, and the catalog is one
  // flat ordered list. Order is a recommendation, and Institutional leads it
  // because a fresh deployment starts there.
  assert.deepEqual(
    [...THEME_PRESET_IDS],
    ['civic', 'newsroom', 'broadsheet', 'atlas', 'field-guide', 'zine', 'sketchbook', 'gallery', 'listings', 'playbill', 'mosaic', 'nclocal'],
  );
  assert.equal(THEME_PRESET_IDS[0], DEFAULT_PRESET_ID);
  assert.equal(DEFAULT_PRESET_ID, 'civic');
  for (const id of THEME_PRESET_IDS) {
    assert.ok(!('tier' in getPreset(id)), `${id} states no tier`);
  }
});

test('every style ships one recommended configuration that clears contrast in both modes', () => {
  // "Each has one excellent recommended configuration that works
  // immediately" (owner calibration). The recommended configuration is what
  // picking the style hands the operator, so it has to be publishable as it
  // stands — a failing pair is a publish error, not a warning.
  for (const id of THEME_PRESET_IDS) {
    const configuration = recommendedConfiguration(id);
    assert.equal(configuration.preset, id);
    const groups = Object.keys(getPreset(id).options || {});
    assert.deepEqual(Object.keys(configuration.optionPicks).sort(), groups.sort());
    for (const group of groups) {
      const offered = getPreset(id).options[group].choices.map((choice) => choice.id);
      assert.ok(
        offered.includes(configuration.optionPicks[group]),
        `${id}.${group} recommends a choice it offers`,
      );
    }
    // A fresh pick writes every site style field (#2055), so leaving a style
    // that turned one on turns it off again.
    for (const [field, allowed] of Object.entries(THEME_SITE_STYLE_FIELDS)) {
      assert.ok(allowed.includes(configuration[field]), `${id} writes an allowed ${field}`);
    }
    assert.deepEqual(
      findThemeContrastFailures(configuration),
      [],
      `${id} publishes clean as recommended`,
    );
  }
  assert.equal(recommendedConfiguration('not-a-style'), null);
  // Only Sketchbook turns the site style on; every other style writes
  // today's look, each field's first value. Gallery, Listings, Playbill
  // and Mosaic have session cards too, because each draws its own schedule
  // (issue 550). Gallery has Save at the top of a session's page (issue 2745).
  const cards = { scheduleLayout: 'cards' };
  const picks = { gallery: { ...cards, sessionPage: 'save-first' }, listings: cards, playbill: cards, mosaic: cards };
  for (const id of THEME_PRESET_IDS.filter((presetId) => presetId !== 'sketchbook')) {
    for (const [field, allowed] of Object.entries(THEME_SITE_STYLE_FIELDS)) {
      const own = picks[id]?.[field] ?? allowed[0];
      assert.equal(recommendedConfiguration(id)[field], own, `${id} keeps today's ${field}`);
    }
  }
});

test('each style keeps its own conviction in its recommended configuration', () => {
  // "Do not homogenize the themes" (owner calibration, 2026-08-27). Refining
  // a default is allowed; sanding a style down to a neutral one is not. Each
  // assertion below is the one thing that makes that style recognisable
  // BEFORE anyone opens Advanced, so a future retune that removes it fails
  // here and has to argue for itself.
  const configuration = (id) => ({
    ...recommendedConfiguration(id),
    // The picker writes no texture of its own: the style's own shape is what
    // renders, which is exactly what resolveShape answers for this document.
  });

  // Zine is handmade: a copier ground, hand-cut display lettering, a
  // handwritten callout, and strong rules where the others use hairlines.
  assert.equal(resolveShape(configuration('zine')).texture, 'paper');
  assert.equal(resolveShape(configuration('zine')).density, 'loose');
  assert.equal(resolveFontRoles(configuration('zine')).heading, 'karrik');
  assert.equal(resolveComponentFonts(configuration('zine'))['--callout-font'], 'script-casual');
  assert.equal(
    resolvePresetTokens(configuration('zine'))['--session-card-rule-width'],
    'var(--rule-strong-width)',
  );

  // Sketchbook is a warm, handmade gathering: a paper ground, the display
  // serif, the handwritten callout, and the #2055 site style switched on.
  assert.equal(resolveShape(configuration('sketchbook')).texture, 'paper');
  assert.equal(resolveFontRoles(configuration('sketchbook')).heading, 'playfair');
  assert.equal(resolveComponentFonts(configuration('sketchbook'))['--callout-font'], 'script-casual');
  assert.deepEqual(
    Object.fromEntries(Object.keys(THEME_SITE_STYLE_FIELDS).map((field) => [field, configuration('sketchbook')[field]])),
    { movement: 'gentle', loadingScreen: 'logo', cards: 'sketch', buttons: 'offset', headlineAccent: 'handwritten', scheduleLayout: 'cards', sessionPage: 'save-first', attendeesPage: 'feed-first' },
  );

  // Field Guide is observational: plate linework on by default, and the
  // opening page framed as a frontispiece.
  assert.equal(resolveMotifSet(configuration('field-guide')), 'botanical');
  assert.equal(recommendedConfiguration('field-guide').optionPicks.nameplate, 'framed-title-page');
  assert.equal(
    resolvePresetTokens(configuration('field-guide'))['--specimen-label-key-display'],
    'inline',
  );

  // Atlas is cartographic: survey linework on by default, the coordinate
  // grid drawn under the timetable, and the departure board as the
  // recommended way to read it.
  assert.equal(resolveMotifSet(configuration('atlas')), 'cartographic');
  assert.equal(recommendedConfiguration('atlas').optionPicks.component, 'departure-board');
  assert.notEqual(resolvePresetTokens(configuration('atlas'))['--map-grid-size'], '0');
  // The traced line down the forward column, which is Atlas's alone: every
  // other style holds a zero width there and paints nothing. The transfer
  // line is NOT on this list any more — it is not preset-gated, because a
  // surveyed walking time is a fact and a fact five styles hide is a fact
  // withheld from the reader who needed it most.
  assert.notEqual(resolvePresetTokens(configuration('atlas'))['--schedule-trace-width'], '0');

  // Broadsheet is authoritative: the Caslon masthead across the full
  // measure, set tight.
  assert.equal(resolveFontRoles(configuration('broadsheet')).heading, 'caslon-display');
  assert.equal(resolveShape(configuration('broadsheet')).density, 'tight');
  assert.equal(recommendedConfiguration('broadsheet').optionPicks.nameplate, 'full-measure');

  // Newsroom names its sections with a strong rule; Institutional stays
  // plain and roomy, which is its whole argument.
  assert.equal(
    resolvePresetTokens(configuration('newsroom'))['--section-rule-width'],
    'var(--rule-strong-width)',
  );
  assert.equal(resolveShape(configuration('civic')).texture, 'flat');
  assert.equal(resolveShape(configuration('civic')).density, 'comfortable');
  assert.equal(resolveMotifSet(configuration('civic')), 'none');
});

test('both spellings of a palette key normalize to the same role', () => {
  assert.equal(canonicalColorKey('brandPrimary'), 'primary');
  assert.equal(canonicalColorKey('semanticKeynote'), 'keynote');
  assert.equal(canonicalColorKey('primary'), 'primary');
  assert.equal(canonicalColorKey('constructor'), 'constructor');
  for (const role of Object.values(THEME_COLOR_KEY_ALIASES)) {
    assert.ok(THEME_COLOR_KEYS.includes(role), `${role} is a known role`);
  }
});

test('canonical palette keys win over aliases in all shared readers', () => {
  const canonical = rgbToHex([17, 34, 51]);
  const alias = rgbToHex([171, 205, 239]);
  const colors = { accent: canonical, brandAccent: alias };

  assert.equal(configuredThemeColor(colors, 'accent'), canonical);
  assert.deepEqual(resolveThemePalettes({ colors }).light.accent, [17, 34, 51]);
});

test('hexToRgb reads 3, 6 and 8 digit hex with or without the hash and rejects the rest', () => {
  const hex = (digits) => `#${digits}`;
  assert.deepEqual(hexToRgb(hex('2A9D8F')), [42, 157, 143]);
  assert.deepEqual(hexToRgb(`  ${hex('2C3E50')}  `), [44, 62, 80]);
  assert.deepEqual(hexToRgb('c84b31'), [200, 75, 49]);
  assert.deepEqual(hexToRgb(hex('09c')), [0, 153, 204]);
  assert.deepEqual(hexToRgb(hex('2A9D8FCC')), [42, 157, 143]);
  for (const bad of [null, undefined, 42, '', hex('12'), hex('GGGGGG'), 'teal']) assert.equal(hexToRgb(bad), null);
});

test('configuredThemeColor reads the seeded spelling and ignores unknown or empty values', () => {
  const color = rgbToHex([18, 52, 86]);
  assert.equal(configuredThemeColor({ brandPrimary: color }, 'primary'), color);
  assert.equal(configuredThemeColor({ brandSurface: color }, 'surface'), color);
  assert.equal(configuredThemeColor({ unknownRole: color }, 'primary'), '');
  assert.equal(configuredThemeColor({ brandPrimary: '' }, 'primary'), '');
});

/* -------------------------------------------------------------------------
 * The brand colour and the steps derived from it (owner review, 2026-08-27).
 * ---------------------------------------------------------------------- */

/**
 * Brand colours chosen to be hostile, not representative. Every one of them
 * is something a client has actually handed an operator: a logo colour that
 * is nearly white, one that is nearly black, a fluorescent, a mid grey with
 * no useful contrast anywhere, and a saturated blue that is fine in light
 * and invisible in dark. Written as channels, because the repo lint bans hex
 * literals in this file.
 */
const HOSTILE_BRAND_RGB = Object.freeze([
  [255, 255, 255],
  [0, 0, 0],
  [255, 240, 0],
  [128, 128, 128],
  [10, 20, 200],
  [255, 0, 128],
  [0, 255, 200],
  [120, 90, 60],
]);

test('a brand colour that already reads is used exactly as the client gave it', () => {
  // Nothing is "corrected" for its own sake. The derivation only moves a
  // value that would otherwise fail, so a client who picked well sees their
  // own colour on the page.
  const ground = getPreset('civic').palette.light.surface;
  const brand = getPreset('civic').palette.light.primary;
  assert.ok(contrastRatio(brand, ground) >= 4.5, 'the fixture is already legible');
  assert.deepEqual(deriveBrandSteps(brand, ground).primary, [...brand]);
});

test('the derived steps are ordered, and each one clears the bar written for it', () => {
  for (const brand of HOSTILE_BRAND_RGB) {
    for (const id of THEME_PRESET_IDS) {
      for (const mode of ['light', 'dark']) {
        const ground = getPreset(id).palette[mode].surface;
        const steps = deriveBrandSteps(brand, ground);

        // The two text-carrying steps hold the 4.5:1 bar; the soft step
        // carries no text and holds the 3:1 non-text bar.
        assert.ok(
          contrastRatio(steps.primary, ground) >= 4.5,
          `${id}/${mode}: primary from ${brand.join(',')}`,
        );
        assert.ok(
          contrastRatio(steps.primaryDark, ground) >= 4.5,
          `${id}/${mode}: primaryDark from ${brand.join(',')}`,
        );
        assert.ok(
          contrastRatio(steps.primaryLight, ground) >= 3,
          `${id}/${mode}: primaryLight from ${brand.join(',')}`,
        );

        // The ladder points the right way on both grounds: emphasis is
        // FURTHER from the ground than primary, and the soft step is nearer.
        // "Darker" on a light ground and "brighter" on a dark one are the
        // same instruction stated as contrast.
        assert.ok(
          contrastRatio(steps.primaryDark, ground) >= contrastRatio(steps.primary, ground),
          `${id}/${mode}: emphasis reads stronger`,
        );
        assert.ok(
          contrastRatio(steps.primaryLight, ground) <= contrastRatio(steps.primary, ground) + 0.01,
          `${id}/${mode}: the soft step reads softer`,
        );
      }
    }
  }
});

test('a brand colour publishes clean on every style, in both modes', () => {
  // THE CONTRAST PROOF. `findThemeContrastFailures` is what `updateTheme`
  // rejects a publish on. A client brand colour must never be able to
  // produce a document that fails it, because the whole point of deriving
  // the supporting steps is that the client stops being asked to get colour
  // science right. Eight hostile brand colours across six styles and two
  // modes is 96 published documents.
  for (const brand of HOSTILE_BRAND_RGB) {
    for (const id of THEME_PRESET_IDS) {
      const theme = { ...recommendedConfiguration(id), brandColor: rgbToHex(brand) };
      assert.deepEqual(
        findThemeContrastFailures(theme),
        [],
        `${id} with brand ${rgbToHex(brand)}`,
      );
    }
  }
});

test('the brand colour moves the brand steps and leaves the style alone', () => {
  // Deriving the accent and the semantics from a client's brand would make
  // the six styles one style in six hues. The ground, the ink, the style's
  // own accent, and the five semantic roles are untouched.
  const base = resolveThemePalettes(recommendedConfiguration('field-guide'));
  const branded = resolveThemePalettes({
    ...recommendedConfiguration('field-guide'),
    brandColor: rgbToHex([10, 20, 200]),
  });
  for (const mode of ['light', 'dark']) {
    for (const role of ['primary', 'primaryDark', 'primaryLight']) {
      assert.notDeepEqual(branded[mode][role], base[mode][role], `${mode}.${role} moved`);
    }
    for (const role of ['surface', 'surfaceAlt', 'ink', 'inkMuted', 'accent',
      'success', 'warning', 'danger', 'highlight', 'keynote']) {
      assert.deepEqual(branded[mode][role], base[mode][role], `${mode}.${role} held`);
    }
  }
});

test('an expert per-token override still wins over the derived value', () => {
  // The derivation is the default, not a cage. The Advanced path keeps the
  // last word — and a failing override is still a publish error, which is
  // what the live contrast check in the editor is there to catch first.
  const chosen = rgbToHex([26, 82, 150]);
  const theme = {
    ...recommendedConfiguration('newsroom'),
    brandColor: rgbToHex([255, 0, 128]),
    tokens: { light: { primary: chosen } },
  };
  const palettes = resolveThemePalettes(theme);
  assert.equal(rgbToHex(palettes.light.primary), chosen);
  // The mode the override does not name keeps the derived value.
  assert.notEqual(rgbToHex(palettes.dark.primary), chosen);
});

test('the theme document accepts the brand colour', () => {
  // The config schema rejects any theme field this list does not name, and
  // the Branding tab publishes brandColor.
  assert.ok(THEME_DOC_KEYS.includes('brandColor'));
});

// ------------------------------------------- the admin colour scheme (desk amendment)

/** Every pair a derived admin scheme must hold, per mode, against the fixed admin set. */
function assertAdminSchemeHolds(tokens, mode, label) {
  const fixed = (name) => ADMIN_TOKEN_SET.colors[name][mode];
  const text = 4.5;
  const ui = 3;
  const pairs = [
    ['--admin-ink-inverse-rgb', '--admin-action-rgb', text],
    ['--admin-ink-inverse-rgb', '--admin-action-hover-rgb', text],
    ['--admin-ink-inverse-rgb', '--admin-action-pressed-rgb', text],
    ['--admin-action-rgb', '--admin-ground-rgb', ui],
    ['--admin-action-rgb', '--admin-ground-raised-rgb', ui],
    ['--admin-action-rgb', '--admin-ground-input-rgb', ui],
    ['--admin-focus-ring-rgb', '--admin-ground-rgb', ui],
    ['--admin-focus-ring-rgb', '--admin-ground-raised-rgb', ui],
    ['--admin-focus-ring-rgb', '--admin-ground-input-rgb', ui],
    ['--admin-ink-link-rgb', '--admin-ground-raised-rgb', text],
    ['--admin-ink-link-rgb', '--admin-action-soft-rgb', text],
    ['--admin-ink-link-rgb', '--admin-action-soft-hover-rgb', text],
    ['--admin-ink-rgb', '--admin-action-soft-rgb', text],
    ['--admin-ink-rgb', '--admin-action-soft-hover-rgb', text],
    ['--admin-rail-ink-rgb', '--admin-rail-ground-rgb', text],
    ['--admin-rail-ink-rgb', '--admin-rail-ground-raised-rgb', text],
    ['--admin-rail-ink-rgb', '--admin-rail-ground-hover-rgb', text],
    ['--admin-rail-ink-rgb', '--admin-rail-current-rgb', text],
    ['--admin-rail-ink-muted-rgb', '--admin-rail-ground-rgb', text],
    ['--admin-rail-ink-muted-rgb', '--admin-rail-ground-raised-rgb', text],
    ['--admin-rail-ink-muted-rgb', '--admin-rail-ground-hover-rgb', text],
    ['--admin-focus-ring-rail-rgb', '--admin-rail-ground-rgb', ui],
    ['--admin-focus-ring-rail-rgb', '--admin-rail-current-rgb', ui],
  ];
  for (const [fg, bg, bar] of pairs) {
    const a = tokens[fg] ?? fixed(fg);
    const b = tokens[bg] ?? fixed(bg);
    const ratio = contrastRatio(a, b);
    assert.ok(ratio >= bar, `${label} ${mode}: ${fg} on ${bg} is ${ratio.toFixed(2)}:1, wants ${bar}`);
  }
  // The rail stays a frame: darker than the canvas in both modes.
  assert.ok(
    relativeLuminance(tokens['--admin-rail-ground-rgb']) < relativeLuminance(fixed('--admin-ground-rgb')),
    `${label} ${mode}: the rail sits below the canvas`,
  );
  // A scheme rewrites exactly its own tokens.
  assert.deepEqual(Object.keys(tokens).sort(), [...ADMIN_SCHEME_TOKENS].sort());
}

test('the admin follows the brand colour by default, safe by construction, in every style', () => {
  assert.equal(DEFAULT_ADMIN_SCHEME, 'brand');
  assert.ok(ADMIN_SCHEME_IDS.includes('brand'));
  // White, black, mid grey, yellow, lime, the canvas grey, the dark canvas
  // and orange: colours a client might set that no button could take as-is.
  const awful = [
    [255, 255, 255],
    [0, 0, 0],
    [128, 128, 128],
    [255, 255, 0],
    [0, 255, 0],
    [244, 246, 249],
    [11, 13, 16],
    [255, 136, 0],
  ].map(rgbToHex);
  for (const id of THEME_PRESET_IDS) {
    for (const brand of [null, ...awful]) {
      const theme = brand
        ? { ...recommendedConfiguration(id), brandColor: brand }
        : recommendedConfiguration(id);
      for (const mode of THEME_MODES) {
        const scheme = resolveAdminScheme(theme, mode);
        assert.equal(scheme.id, 'brand');
        assert.ok(isRgb(scheme.seed), `${id} ${brand} ${mode} seeds from the brand primary`);
        assertAdminSchemeHolds(scheme.tokens, mode, `${id} ${brand ?? 'own primary'}`);
      }
    }
  }
});

test('every house scheme holds the same bars in both modes', () => {
  const house = ADMIN_SCHEME_IDS.filter((id) => id !== 'brand');
  assert.ok(house.length >= 5, 'a handful of house schemes ship');
  for (const id of house) {
    for (const mode of THEME_MODES) {
      const scheme = resolveAdminScheme({ ...recommendedConfiguration('civic'), adminScheme: id }, mode);
      assert.equal(scheme.id, id);
      assertAdminSchemeHolds(scheme.tokens, mode, id);
    }
  }
});

test('a house scheme ignores the brand colour, and a stranger reads as the default', () => {
  const branded = { ...recommendedConfiguration('civic'), brandColor: rgbToHex([122, 31, 61]) };
  const forest = resolveAdminScheme({ ...branded, adminScheme: 'forest' }, 'light');
  const plain = resolveAdminScheme({ ...recommendedConfiguration('civic'), adminScheme: 'forest' }, 'light');
  assert.deepEqual(forest.tokens, plain.tokens, 'the brand colour does not reach a house scheme');
  assert.equal(resolveAdminScheme({ ...branded, adminScheme: 'purple' }, 'light').id, 'brand');
});

test('a document that resolves no primary leaves the authored navy in force', () => {
  const none = resolveAdminScheme({}, 'light');
  assert.equal(none.id, 'brand');
  assert.equal(none.seed, null);
  assert.deepEqual(none.tokens, {});
});

test('a legible brand colour is used as the action colour exactly as given', () => {
  // The seed moves only as far as its bar requires; a colour that already
  // reads under white text is the client's own value on the button.
  const scheme = resolveAdminScheme(
    { ...recommendedConfiguration('civic'), brandColor: rgbToHex([122, 31, 61]) },
    'light',
  );
  assert.deepEqual(scheme.tokens['--admin-action-rgb'], [122, 31, 61]);
});


test('each preset resets component values left by the generated baseline', () => {
  const newsroom = resolvePresetTokens({ preset: 'newsroom' }, { resetComponents: true });
  const atlas = resolvePresetTokens({ preset: 'atlas' }, { resetComponents: true });
  const civic = resolvePresetTokens({ preset: 'civic' }, { resetComponents: true });
  assert.notEqual(newsroom['--hero-copy-border-inline-start'], atlas['--hero-copy-border-inline-start']);
  assert.equal(atlas['--hero-copy-border-inline-start'], '0 solid transparent');
  assert.equal(atlas['--hero-route-display'], 'block');
  assert.equal(civic['--hero-route-display'], 'none');
  assert.equal(civic['--hero-sign-display'], 'none');
});

test('the remaps register once required, and a style resolves its picks in full', () => {
  // The catalog carries what every path reads; the remaps arrive with
  // shared/presetRemaps (2026-09-10 vocabulary expansion). Requiring that
  // module above registered them, so every resolver here answers in full:
  // a picked choice moves its tokens and its component face, and the style
  // change resets the defaults of every token a style can move.
  assert.equal(presetRemapsLoaded(), true);
  const toner = { preset: 'zine', optionPicks: { quote: 'toner-block' } };
  assert.equal(resolveComponentFonts(toner)['--callout-font'], 'karrik');
  assert.equal(resolveComponentFonts(recommendedConfiguration('zine'))['--callout-font'], 'script-casual');
  const reset = resolvePresetTokens({ preset: 'civic' }, { resetComponents: true });
  const own = resolvePresetTokens({ preset: 'civic' });
  assert.ok(Object.keys(reset).length > Object.keys(own).length, 'the reset adds the component defaults');
  // A document naming no style needs no remaps to say it moves nothing.
  assert.deepEqual(resolvePresetTokens({}), {});
  assert.deepEqual(resolveComponentFonts({}), {});
  // The registry takes the generated shape and nothing else.
  assert.throws(() => registerPresetRemaps({}), TypeError);
  assert.throws(() => registerPresetRemaps({ presets: {} }), TypeError);
  assert.equal(presetRemapsLoaded(), true);
});

test('a resolver asked for a style before the remaps load throws, naming the module; a document with no style never does', () => {
  // A fresh copy of the resolver, with nothing registered: what a first
  // paint sees before the lazy chunk lands. The public path asks it for no
  // style (the generated stylesheet already carries the look), and a
  // document that names no preset resolves to nothing without the remaps.
  const keys = [require.resolve('./theme.cjs'), require.resolve('./presetRemapState.cjs')];
  const cached = keys.map((key) => require.cache[key]);
  for (const key of keys) delete require.cache[key];
  try {
    const fresh = require('./theme.cjs');
    assert.equal(fresh.presetRemapsLoaded(), false);
    assert.deepEqual(fresh.resolvePresetTokens({}), {});
    assert.deepEqual(fresh.resolveComponentFonts({}), {});
    assert.deepEqual(fresh.resolveFontRoles({ fonts: { heading: 'karrik' } }), { heading: 'karrik' });
    assert.deepEqual(fresh.pickedChoices({}), []);
    assert.throws(() => fresh.resolvePresetTokens({ preset: 'civic' }), /shared\/presetRemaps/);
    assert.throws(() => fresh.resolveComponentFonts({ preset: 'zine' }), /shared\/presetRemaps/);
    assert.throws(() => fresh.resolveFontRoles({ preset: 'zine' }), /shared\/presetRemaps/);
  } finally {
    keys.forEach((key, index) => { require.cache[key] = cached[index]; });
  }
});

test('BRAND_STEP_KEYS names every key a brand colour derives', () => {
  assert.deepEqual(Object.keys(deriveBrandSteps([122, 31, 92], [255, 255, 255])).sort(), [...BRAND_STEP_KEYS].sort());
});

test('resolveSiteStyle gives today\'s look for any field a site never set (issue 2055)', () => {
  const { resolveSiteStyle } = require('./theme.cjs');
  const today = { movement: 'off', loadingScreen: 'off', cards: 'ruled', buttons: 'flat', headlineAccent: 'none', scheduleLayout: 'list', sessionPage: 'save-last', attendeesPage: 'feed-first' };
  assert.deepEqual(resolveSiteStyle(undefined), today);
  // A site that picked its style before a field existed keeps its look.
  assert.equal(resolveSiteStyle({ preset: 'sketchbook', scheduleLayout: 'cards' }).sessionPage, 'save-last');
  assert.deepEqual(resolveSiteStyle({ movement: 'fast', loadingScreen: 'yes' }), today);
  assert.deepEqual(resolveSiteStyle({ movement: 'gentle', loadingScreen: 'logo' }), { ...today, movement: 'gentle', loadingScreen: 'logo' });
});

test('the handwritten words match whole words in order, else fall back to the last word', () => {
  const { accentWordRange } = require('./themeAppearance.cjs');
  const words = ['Harbor', 'Valley', 'Open', 'Press', 'Day'];
  assert.deepEqual(accentWordRange(words, 'harbor valley'), [0, 1]);
  assert.deepEqual(accentWordRange(words, '  PRESS   day '), [3, 4]);
  assert.deepEqual(accentWordRange(['Hello,', 'world!'], 'hello'), [0, 0]);
  // A word of punctuation alone still matches, at the headline's own indexes.
  const arts = ['Arts', '&', 'Culture', 'Summit'];
  assert.deepEqual(accentWordRange(arts, 'Arts & Culture'), [0, 2]);
  assert.deepEqual(accentWordRange(arts, 'culture summit'), [2, 3]);
  assert.deepEqual(accentWordRange(arts, 'Arts & Culture Summit'), [3, 3]);
  assert.deepEqual(accentWordRange(words, ''), [4, 4]);
  assert.deepEqual(accentWordRange(words, undefined), [4, 4]);
  assert.deepEqual(accentWordRange(words, 'Vall'), [4, 4]);
  assert.deepEqual(accentWordRange(words, 'Valley Harbor'), [4, 4]);
  // Naming every word would leave no plain headline, so the last word is used.
  assert.deepEqual(accentWordRange(words, words.join(' ')), [4, 4]);
  assert.equal(accentWordRange(['Summit'], 'Summit'), null);
  const { findAccentWords } = require('./themeAppearance.cjs');
  assert.deepEqual(findAccentWords(words, 'open press'), [2, 3]);
  assert.equal(findAccentWords(words, 'Brooklyn'), null);
  assert.equal(findAccentWords(words, ''), null);
});

test('highlighted words at an end of the headline take their own line unless the organizer says otherwise', () => {
  const { accentOwnLine } = require('./themeAppearance.cjs');
  const words = ['Harbor', 'Valley', 'Open', 'Press', 'Day'];
  assert.equal(accentOwnLine(words, 'Harbor Valley'), true);
  assert.equal(accentOwnLine(words, 'Press Day'), true);
  assert.equal(accentOwnLine(words, 'Open Press'), false);
  assert.equal(accentOwnLine(words, 'Open Press', true), true);
  assert.equal(accentOwnLine(words, 'Harbor Valley', false), false);
  // The last-word fallback stays inline, as the accent always was.
  assert.equal(accentOwnLine(words, ''), false);
  assert.equal(accentOwnLine(words, 'Brooklyn', true), false);
});

test('the look stylesheet is in use only when a look option differs from today\'s', () => {
  const { siteLookInUse } = require('./themeAppearance.cjs');
  assert.equal(siteLookInUse({}), false);
  assert.equal(siteLookInUse(undefined), false);
  assert.equal(siteLookInUse({ preset: 'gallery' }), true, 'its header mark is in the look stylesheet');
  assert.equal(siteLookInUse({ preset: 'listings' }), true);
  assert.equal(siteLookInUse({ preset: 'playbill' }), true);
  assert.equal(siteLookInUse({ preset: 'mosaic' }), true);
  assert.equal(siteLookInUse({ preset: 'civic' }), false);
  assert.equal(siteLookInUse({ movement: 'lively', loadingScreen: 'logo', texture: 'paper' }), false);
  for (const theme of [{ cards: 'sketch' }, { cards: 'soft-shadow' }, { buttons: 'offset' }, { headlineAccent: 'handwritten' }, { scheduleLayout: 'cards' }, { texture: 'parchment' }, { texture: 'grid' }]) {
    assert.equal(siteLookInUse(theme), true, JSON.stringify(theme));
  }
});

test('a drawn card keeps its ink and muted text readable in every style and mode, and keeps a muted ink that already reads', () => {
  const { lookColors, contrastRatio, resolveThemePalettes, THEME_PRESET_IDS } = require('./theme.cjs');
  const hex = (digits) => `#${digits}`;
  // A dark page under the light policy, which Branding accepts.
  const inverted = { preset: 'civic', tokens: { light: { surface: hex('101010'), surfaceAlt: hex('202020'), ink: hex('f0f0f0'), inkMuted: hex('cccccc'), primary: hex('eeeeee'), primaryDark: hex('dddddd') } } };
  for (const theme of [...THEME_PRESET_IDS.map((preset) => ({ preset })), inverted]) {
    const palettes = resolveThemePalettes(theme);
    const colors = lookColors(palettes);
    for (const mode of ['light', 'dark']) {
      const { surface, muted } = colors[mode];
      const label = `${theme.preset} ${mode}`;
      assert.ok(contrastRatio(palettes[mode].ink, surface) >= 4.5, label);
      assert.ok(contrastRatio(muted, surface) >= 4.5, label);
      if (contrastRatio(palettes[mode].inkMuted, surface) >= 4.6) assert.deepEqual(muted, palettes[mode].inkMuted, label);
      const { accent, panel, link } = colors[mode];
      assert.ok(contrastRatio(link, surface) >= 4.5, `${label} link`);
      if (contrastRatio(palettes[mode].primary, surface) >= 4.5) assert.deepEqual(link, palettes[mode].primary, label);
      assert.ok(contrastRatio(palettes[mode].ink, panel) >= 7 || panel.join() === palettes[mode].surface.join(), `${label} panel`);
      for (const ground of [palettes[mode].surface, palettes[mode].surfaceAlt]) assert.ok(contrastRatio(accent, ground) >= 3, `${label} accent`);
    }
  }
  // A light step that reads stays as authored; one derived from a client's brand gives way to the ink.
  const ncLocal = resolveThemePalettes({ preset: 'nclocal' });
  for (const mode of ['light', 'dark']) assert.deepEqual(lookColors(ncLocal)[mode].panel, ncLocal[mode].primaryLight);
  const own = resolveThemePalettes({ preset: 'nclocal', brandColor: hex('c2410c') });
  for (const mode of ['light', 'dark']) {
    const { panel, link, surface } = lookColors(own)[mode];
    assert.ok(contrastRatio(own[mode].ink, panel) >= 7 && contrastRatio(own[mode].primary, panel) >= 4.5, mode);
    assert.ok(contrastRatio(link, surface) >= 4.5, mode);
  }
  // A brand ink too close to the hero band falls back to the heading ink.
  const grey = { preset: 'civic', tokens: { dark: { surface: hex('000000'), surfaceAlt: hex('323232'), ink: hex('ffffff'), inkMuted: hex('ffffff'), primary: hex('757575'), primaryDark: hex('757575') } } };
  const greyPalettes = resolveThemePalettes(grey);
  assert.deepEqual(lookColors(greyPalettes).dark.accent, greyPalettes.dark.ink);
  assert.deepEqual(lookColors({ light: {}, dark: {} }), { light: null, dark: null });
});
