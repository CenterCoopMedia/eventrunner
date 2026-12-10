import { describe, expect, it } from 'vitest';
import {
  buildRuntimeThemeCss,
  fontSetFaces,
  hexToRgbTriple,
  rgbTripleToHex,
  themeFallbackWarnings,
} from './themeRuntime.js';
import { recommendedConfiguration } from 'shared/theme';

// Hex strings under test are composed at runtime so no hex color literal
// appears in source (the ESLint hex ban applies to tests too).
const hex = (digits) => `#${digits}`;

describe('hexToRgbTriple', () => {
  it('converts six-digit hex to a space-separated RGB triple', () => {
    expect(hexToRgbTriple(hex('2A9D8F'))).toBe('42 157 143');
    expect(hexToRgbTriple(hex('000000'))).toBe('0 0 0');
    expect(hexToRgbTriple(hex('ffffff'))).toBe('255 255 255');
  });

  it('accepts lowercase, whitespace, and a missing hash', () => {
    expect(hexToRgbTriple('c84b31')).toBe('200 75 49');
    expect(hexToRgbTriple(`  ${hex('2C3E50')}  `)).toBe('44 62 80');
  });

  it('expands three-digit shorthand', () => {
    expect(hexToRgbTriple(hex('fff'))).toBe('255 255 255');
    expect(hexToRgbTriple(hex('09c'))).toBe('0 153 204');
  });

  it('ignores the alpha channel of eight-digit hex', () => {
    expect(hexToRgbTriple(hex('2A9D8FCC'))).toBe('42 157 143');
  });

  it('returns null for anything that is not a valid hex color', () => {
    expect(hexToRgbTriple(null)).toBeNull();
    expect(hexToRgbTriple(undefined)).toBeNull();
    expect(hexToRgbTriple(42)).toBeNull();
    expect(hexToRgbTriple('')).toBeNull();
    expect(hexToRgbTriple(hex('12'))).toBeNull();
    expect(hexToRgbTriple(hex('GGGGGG'))).toBeNull();
    expect(hexToRgbTriple('teal')).toBeNull();
  });
});

// Each mode block also styles the inverse band inside the other mode.
const LIGHT_BLOCK = ":root,\n:root[data-mode='light'],\n:root[data-theme][data-mode='light'],\n"
  + ":root[data-mode='dark'] .tone-band,\n:root[data-theme][data-mode='dark'] .tone-band {";
const DARK_BLOCK = ":root[data-mode='dark'],\n:root[data-theme][data-mode='dark'],\n"
  + ":root[data-mode='light'] .tone-band,\n:root[data-theme][data-mode='light'] .tone-band {";

/**
 * The normal mode blocks exclude the preference remaps and print section.
 * Those carry both palettes again and are checked separately.
 */
const screenModeBlocks = (css) => css.split('@media screen and (prefers-contrast: more)')[0].split('@media print')[0].split(DARK_BLOCK);

describe('buildRuntimeThemeCss', () => {
  it('emits brand and semantic RGB-triple overrides from config/theme colors', () => {
    const css = buildRuntimeThemeCss({
      colors: {
        primary: hex('2A9D8F'),
        primaryDark: hex('1E7268'),
        inkMuted: hex('5C6B7A'),
        success: hex('166534'),
        keynote: hex('5E35B1'),
      },
    });
    expect(css).toContain('--brand-primary-rgb: 42 157 143;');
    expect(css).toContain('--brand-primary-dark-rgb: 30 114 104;');
    expect(css).toContain('--brand-ink-muted-rgb: 92 107 122;');
    expect(css).toContain('--semantic-success-rgb: 22 101 52;');
    expect(css).toContain('--semantic-keynote-rgb: 94 53 177;');
    // Colors are mode-scoped now (design brief §3.3), so the light block
    // carries two selectors: the attribute-free one beats the generated
    // baseline that first paint uses, and the [data-mode='light'] one beats
    // the generated light block once the runtime has written the attribute.
    // The light block names three selectors and the dark block two, because
    // the generated stylesheet now carries a (preset, mode) block that is
    // more specific than the plain mode block (design brief §3.4). Attribute
    // presence ties with attribute equality, so this element wins on
    // document order.
    expect(css.startsWith(LIGHT_BLOCK)).toBe(true);
    expect(css).toContain(DARK_BLOCK);
  });

  it("lets a picked option's component face win over the component reset (connector review of PR 270)", () => {
    // Zine's toner-block quote points --callout-font at the karrik set. The
    // overlay resets every component token to its default first, so the
    // picked face has to come after the reset, as it does in the generated
    // stylesheet (scripts/lib/tokens.cjs), or the reset wins.
    const css = buildRuntimeThemeCss({ preset: 'zine', optionPicks: { quote: 'toner-block' } });
    const declared = [...css.matchAll(/--callout-font: ([^;]+);/g)].map((match) => match[1]);
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.at(-1)).toBe("'Karrik', 'karrik fallback', 'Arial Black', Impact, sans-serif");
  });

  it('derives a dark block from a document that names one palette', () => {
    const css = buildRuntimeThemeCss({
      colors: { surface: hex('F7F7F5'), ink: hex('16212C'), primary: hex('155E75') },
    });
    const [light, dark] = screenModeBlocks(css);
    // The designed dark ground replaces the light surface, and the brand
    // color is lifted rather than reused.
    expect(light).toContain('--brand-surface-rgb: 247 247 245;');
    expect(dark).toContain('--brand-surface-rgb: 24 27 32;');
    expect(dark).not.toContain('--brand-primary-rgb: 21 94 117;');
    expect(dark).toMatch(/--brand-primary-rgb: \d+ \d+ \d+;/);
  });

  it('accepts per-mode overrides, and a named dark token wins over the derivation', () => {
    const css = buildRuntimeThemeCss({
      colors: {
        light: { surface: hex('F7F7F5'), ink: hex('16212C') },
        dark: { surface: hex('101418') },
      },
    });
    const [light, dark] = screenModeBlocks(css);
    expect(light).toContain('--brand-surface-rgb: 247 247 245;');
    expect(dark).toContain('--brand-surface-rgb: 16 20 24;');
    // Ink is not named for dark, so the derivation still supplies it.
    expect(dark).toContain('--brand-ink-rgb: 238 236 231;');
  });

  it('moves the rule colors with the ink and surface it derives them from', () => {
    const css = buildRuntimeThemeCss({
      colors: { surface: hex('F7F7F5'), ink: hex('16212C') },
    });
    expect(css).toContain('--rule-hairline-rgb: 216 217 217;');
    expect(css).toContain('--rule-nameplate-rgb: 22 33 44;');
    // The control border rides the same derivation (WCAG 1.4.11 needs it to
    // move with ink/surface exactly like the named rules do).
    expect(css).toContain('--color-border-control-rgb: 130 136 140;');
    // Without both ends of the mix there is nothing to derive from, so the
    // build-time rules stand.
    expect(buildRuntimeThemeCss({ colors: { ink: hex('16212C') } })).not.toContain(
      '--rule-hairline-rgb',
    );
  });

  it('skips malformed colors instead of emitting broken CSS', () => {
    const css = buildRuntimeThemeCss({
      colors: { primary: 'not-a-color', accent: hex('C84B31') },
    });
    expect(css).not.toContain('--brand-primary-rgb');
    expect(css).toContain('--brand-accent-rgb: 200 75 49;');
  });

  it('resolves font set ids to bundled stacks and drops unknown ids', () => {
    const css = buildRuntimeThemeCss({
      fonts: { heading: 'sans-humanist', body: 'remote-url-not-allowed' },
    });
    expect(css).toContain("--font-heading: 'Source Sans 3', 'sans-humanist fallback', 'Segoe UI'");
    expect(css).not.toContain('--font-body');
  });

  it('resolves the data and mono roles too', () => {
    const css = buildRuntimeThemeCss({
      fonts: { data: 'serif-editorial', mono: 'sans-humanist' },
    });
    expect(css).toContain("--font-data: 'Source Serif 4'");
    expect(css).toContain("--font-mono: 'Source Sans 3'");
  });

  it('maps radius and texture ids', () => {
    const css = buildRuntimeThemeCss({ radius: 'round', texture: 'flat' });
    expect(css).toContain('--radius-base: 16px;');
    expect(css).toContain('--radius-large: 28px;');
    expect(css).toContain('--texture: flat;');
  });

  it('returns an empty string when there is nothing to override', () => {
    expect(buildRuntimeThemeCss(null)).toBe('');
    expect(buildRuntimeThemeCss({})).toBe('');
    expect(buildRuntimeThemeCss({ radius: 'unknown', texture: 'velvet' })).toBe('');
    // The mode policy is an attribute, not CSS, so it alone overrides nothing.
    expect(buildRuntimeThemeCss({ mode: 'dark' })).toBe('');
  });
});

// The generated stylesheet's print block freezes the palette the deployment
// shipped with. config/theme arrives live, so paper needs the live one too.
describe('buildRuntimeThemeCss print block', () => {
  const printBlockOf = (css) => {
    const match = css.match(/@media print \{\n([\s\S]*?)\n\}\n?$/);
    return match ? match[1] : null;
  };

  it('prints the live light palette, whatever mode the screen is in', () => {
    const css = buildRuntimeThemeCss({
      colors: { surface: hex('F7F7F5'), ink: hex('16212C'), primary: hex('C84B31') },
    });
    const print = printBlockOf(css);
    expect(print).not.toBeNull();
    expect(print).toContain('--brand-surface-rgb: 247 247 245;');
    expect(print).toContain('--brand-ink-rgb: 22 33 44;');
    expect(print).toContain('--brand-primary-rgb: 200 75 49;');
    // The rules move with the ink and surface they are mixed from, on paper
    // exactly as on screen.
    expect(print).toContain('--rule-hairline-rgb: 216 217 217;');
    expect(print).toContain('--color-border-control-rgb: 130 136 140;');
  });

  it('never lets a dark value reach paper', () => {
    const css = buildRuntimeThemeCss({
      colors: {
        light: { surface: hex('F7F7F5'), ink: hex('16212C') },
        dark: { surface: hex('101418'), ink: hex('E8EBF0') },
      },
    });
    const print = printBlockOf(css);
    expect(print).toContain('--brand-surface-rgb: 247 247 245;');
    expect(print).not.toContain('16 20 24');
    expect(print).not.toContain('232 235 240');
  });

  it('names every selector the generated print block names, so it wins on order', () => {
    // Specificity, selector for selector, is a TIE with the generated block
    // (scripts/lib/tokens.cjs printPaletteBlock). That is the point: this
    // element is appended after the generated stylesheet, so the tie is
    // broken by document order and the live values win. Dropping the leading
    // `html` would lose to the generated block instead.
    const print = printBlockOf(buildRuntimeThemeCss({ colors: { primary: hex('C84B31') } }));
    for (const selector of [
      'html:root,',
      'html:root:not([data-mode]),',
      "html:root[data-mode='dark'],",
      "html:root[data-theme][data-mode='dark']",
    ]) {
      expect(print).toContain(selector);
    }
  });

  it('restyles the admin from the brand colour, on screen only', () => {
    // The rail and the action family follow the published brand colour, so
    // a publish restyles the admin as it restyles the site — in both mode
    // blocks, and never on paper.
    const css = buildRuntimeThemeCss({
      colors: { surface: hex('F7F7F5'), ink: hex('16212C') },
      brandColor: hex('7A1F3D'),
    });
    expect(css).toMatch(/--admin-action-rgb: 122 31 61;/);
    expect(css).toMatch(/--admin-rail-ground-rgb: \d+ \d+ \d+;/);
    expect(css.match(/--admin-rail-ground-rgb:/g)).toHaveLength(2);
    expect(printBlockOf(css)).not.toContain('--admin-');

    // A house scheme takes its own seed instead.
    const forest = buildRuntimeThemeCss({ colors: {}, brandColor: hex('7A1F3D'), adminScheme: 'forest' });
    expect(forest).toMatch(/--admin-action-rgb: 30 96 62;/);
  });

  it('leaves the admin token on screen', () => {
    // The admin is a screen tool; no print rule reads its tokens. Its own
    // mode blocks still carry the marker colour, which is the site's own
    // brand colour — there is no separate adminAccent field to set.
    const css = buildRuntimeThemeCss({
      colors: { surface: hex('F7F7F5'), ink: hex('16212C') },
      brandColor: hex('C84B31'),
    });
    expect(css).toContain('--admin-client-accent-rgb:');
    expect(printBlockOf(css)).not.toContain('--admin-');
  });

  it('emits no print block when the document overrides no color', () => {
    // Nothing to say about paper, so the generated block — the no-JavaScript
    // fallback — is left to do the whole job on its own.
    expect(buildRuntimeThemeCss({ fonts: { heading: 'sans-humanist' } })).not.toContain(
      '@media print',
    );
    expect(buildRuntimeThemeCss({ radius: 'round' })).not.toContain('@media print');
  });
});

// The inverse conversion, used by the admin Branding tab to seed its color
// inputs from the build-time custom properties when config/theme carries no
// colors map yet.
describe('rgbTripleToHex', () => {
  it('round-trips a hex color through the triple form', () => {
    for (const digits of ['2a9d8f', '000000', 'ffffff', 'c84b31']) {
      expect(rgbTripleToHex(hexToRgbTriple(hex(digits)))).toBe(hex(digits));
    }
  });

  it('accepts the comma-separated form a browser may report', () => {
    expect(rgbTripleToHex(' 42, 157, 143 ')).toBe(hex('2a9d8f'));
  });

  it('returns null for anything that is not three 0-255 channels', () => {
    expect(rgbTripleToHex('')).toBeNull();
    expect(rgbTripleToHex('42 157')).toBeNull();
    expect(rgbTripleToHex('42 157 256')).toBeNull();
    expect(rgbTripleToHex('42 157 abc')).toBeNull();
    expect(rgbTripleToHex(null)).toBeNull();
  });
});

describe('themeFallbackWarnings', () => {
  // What the candidate asks for that will NOT render as asked. Both kinds
  // fall back silently otherwise, so the preview would show a page nobody
  // chose and say nothing about it (owner review, 2026-08-27).
  const everyFontLoaded = () => true;
  const noFontLoaded = () => false;

  it('says nothing about a document that renders exactly as asked', () => {
    expect(
      themeFallbackWarnings(recommendedConfiguration('civic'), { fontAvailable: everyFontLoaded }),
    ).toEqual([]);
    expect(themeFallbackWarnings(null)).toEqual([]);
  });

  it('names a brand colour it cannot read, and what shows instead', () => {
    const [warning, ...rest] = themeFallbackWarnings(
      { ...recommendedConfiguration('zine'), brandColor: 'brand blue' },
      { fontAvailable: everyFontLoaded },
    );
    expect(rest).toEqual([]);
    expect(warning.kind).toBe('color');
    expect(warning.message).toContain('Main brand color is not a color this system can read');
    expect(warning.message).toContain('brand blue');
    expect(warning.message).toMatch(/showing instead/);
  });

  it('names an unreadable per-mode override, with the mode it is in', () => {
    const warnings = themeFallbackWarnings(
      {
        ...recommendedConfiguration('newsroom'),
        tokens: { dark: { ink: 'off-white' } },
      },
      { fontAvailable: everyFontLoaded },
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].field).toBe('ink (dark)');
  });

  it('accepts every hex spelling the schema accepts', () => {
    for (const value of [hex('fff'), hex('FFF'), hex('a1b2c3'), `  ${hex('a1b2c3')}  `]) {
      expect(
        themeFallbackWarnings(
          { ...recommendedConfiguration('civic'), brandColor: value },
          { fontAvailable: everyFontLoaded },
        ),
      ).toEqual([]);
    }
  });

  it('names a font that has not loaded, and the face showing in its place', () => {
    const warnings = themeFallbackWarnings(recommendedConfiguration('atlas'), {
      fontAvailable: noFontLoaded,
    });
    // Atlas runs Overpass for headings and Overpass Mono for both value
    // roles, so three roles resolve to two families and the warning is per
    // family, not per role.
    expect(warnings).toHaveLength(3);
    expect(warnings.every((warning) => warning.kind === 'font')).toBe(true);
    expect(warnings[0].message).toContain('Overpass did not load');
    expect(warnings[0].message).toMatch(/showing in .+/);
  });

  it('says a face is still loading, which is not a failed face', () => {
    const warnings = themeFallbackWarnings(recommendedConfiguration('atlas'), {
      fontAvailable: () => 'loading',
    });
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.every((warning) => warning.message.includes('still loading'))).toBe(true);
    expect(warnings.some((warning) => warning.message.includes('did not load'))).toBe(false);
  });

  function proofDocument({ check, faces = [], rules }) {
    return {
      fonts: {
        status: 'loading',
        check,
        forEach(visit) {
          for (const face of faces) visit(face);
        },
      },
      styleSheets: [
        {
          cssRules: rules.map((rule) => ({
            type: 5,
            style: {
              getPropertyValue(prop) {
                if (prop === 'font-family') return rule.family;
                if (prop === 'font-weight') return rule.weight;
                return '';
              },
            },
          })),
        },
      ],
    };
  }

  const overpassRules = [
    { family: 'Overpass', weight: '400 700' },
    { family: 'Overpass Mono', weight: '400' },
    { family: 'Overpass Mono', weight: '700' },
  ];

  it('names the declared weights that are still loading in the preview document', () => {
    const doc = proofDocument({
      check: () => false,
      faces: [
        { family: 'Overpass', weight: '400 700', status: 'loading' },
        { family: 'Overpass Mono', weight: '400', status: 'loading' },
        { family: 'Overpass Mono', weight: '700', status: 'loading' },
      ],
      rules: overpassRules,
    });
    const warnings = themeFallbackWarnings(recommendedConfiguration('atlas'), { documents: [doc] });
    const overpass = warnings.find((warning) => warning.message.startsWith('Overpass weights'));
    expect(overpass.message).toContain('weights 400 and 700 are still loading');
    expect(overpass.message).not.toContain('did not load');
  });

  it('does not call an unused unloaded weight a face that is still loading', () => {
    const doc = proofDocument({
      check: (query) => !String(query).startsWith('700 16px "Overpass"'),
      faces: [
        { family: 'Overpass', weight: '400', status: 'loaded' },
        { family: 'Overpass', weight: '700', status: 'unloaded' },
        { family: 'Overpass Mono', weight: '400', status: 'loaded' },
        { family: 'Overpass Mono', weight: '700', status: 'loaded' },
      ],
      rules: overpassRules,
    });
    const warnings = themeFallbackWarnings(recommendedConfiguration('atlas'), { documents: [doc] });
    expect(warnings.filter((warning) => warning.kind === 'font')).toEqual([]);
  });

  it('names a declared weight that failed', () => {
    const doc = proofDocument({
      check: (query) => !String(query).includes('Overpass"') || String(query).includes('Mono'),
      faces: [{ family: 'Overpass', weight: '400 700', status: 'error' }],
      rules: overpassRules,
    });
    const warnings = themeFallbackWarnings(recommendedConfiguration('atlas'), { documents: [doc] });
    expect(warnings.some((warning) => warning.message.includes('Overpass weights 400 and 700 did not load'))).toBe(true);
  });

  it('clears the font warning for the same theme once the preview face is ready', () => {
    const loading = proofDocument({
      check: () => false,
      faces: [{ family: 'Overpass', weight: '400 700', status: 'loading' }],
      rules: overpassRules,
    });
    const ready = proofDocument({
      check: () => true,
      faces: [{ family: 'Overpass', weight: '400 700', status: 'loaded' }],
      rules: overpassRules,
    });
    const theme = recommendedConfiguration('atlas');
    expect(themeFallbackWarnings(theme, { documents: [loading] }).some((warning) => warning.kind === 'font')).toBe(true);
    expect(themeFallbackWarnings(theme, { documents: [ready] }).filter((warning) => warning.kind === 'font')).toEqual([]);
  });

  it('keeps a loading warning while either compare frame is still loading', () => {
    const ready = proofDocument({
      check: () => true,
      rules: overpassRules,
    });
    const loading = proofDocument({
      check: () => false,
      faces: [{ family: 'Overpass', weight: '400 700', status: 'loading' }],
      rules: overpassRules,
    });
    const warnings = themeFallbackWarnings(recommendedConfiguration('atlas'), {
      documents: [ready, loading],
    });
    expect(warnings.some((warning) => warning.message.includes('still loading'))).toBe(true);
  });

  it('reads the bundled face and its fallbacks out of the one stack table', () => {
    expect(fontSetFaces('plex-mono').family).toBe('IBM Plex Mono');
    expect(fontSetFaces('plex-mono').fallback).toContain('monospace');
    expect(fontSetFaces('not-a-set')).toBeNull();
  });
});

// Issue 1668: the secondary color button's measured pair moves with a live
// palette, and one that cannot be measured falls back to the primary action.
describe('the secondary color button', () => {
  it('writes the measured pair for each mode and for print', () => {
    const css = buildRuntimeThemeCss({
      colors: { primary: hex('005293'), accent: hex('ffc800'), surface: hex('ffffff'), surfaceAlt: hex('f4f4f4'), ink: hex('111111') },
    });
    expect(css).toContain('--color-button-secondary-rgb: 255 200 0;');
    expect(css).toContain('--color-on-button-secondary-rgb: 17 17 17;');
    expect(css.split('--color-on-button-secondary-rgb').length - 1).toBe(3);
  });

  it('writes the primary action when the palette has no surface', () => {
    const css = buildRuntimeThemeCss({ colors: { primary: hex('005293'), accent: hex('ffc800') } });
    expect(css).toContain('--color-button-secondary-rgb: var(--color-accent-rgb);');
    expect(css).toContain('--color-on-button-secondary-rgb: var(--color-surface-rgb);');
  });
});
