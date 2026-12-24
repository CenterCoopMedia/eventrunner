'use strict';

const {
  THEME_MODE_POLICIES,
  DEFAULT_MODE_POLICY,
  THEME_TEXTURES,
  DEFAULT_TEXTURE,
  THEME_HEADERS,
  DEFAULT_HEADER,
  resolveHeader,
  THEME_HEADER_LOGOS,
  THEME_SECTION_BANDS,
  THEME_IMAGE_TREATMENTS,
  THEME_AVATAR_STYLES,
  THEME_LOOK_SWITCHES,
  THEME_SITE_STYLE_FIELDS,
  resolveSiteStyle,
  THEME_ACCENT_WORDS_MAX,
  THEME_HERO_LOGOS,
  THEME_HERO_LAYOUTS,
  THEME_PHONE_HEADERS,
  THEME_HOME_LOOKS,
  resolveHeaderLogo,
  resolveFooterLogo,
  THEME_RADIUS_IDS,
  THEME_DENSITIES,
  THEME_NAV_PLACEMENTS,
  DEFAULT_NAV_PLACEMENT,
  resolveMode,
  THEME_PRESET_IDS,
  recommendedConfiguration,
  DEFAULT_PRESET_ID,
  THEME_MOTIF_SET_IDS,
  themePresetId,
  resolveShape,
  resolveNavPlacement,
  resolveMotifSet,
} = require('./themeAppearance.cjs');
const { registerPresetRemaps, presetRemapsLoaded, loadedRemaps } = require('./presetRemapState.cjs');
const { BUTTON_TEXT_COLORS_FOR, TICKET_BUTTON_STYLES, TICKET_BUTTON_STYLE_COLORS } = require('./buttonStyle.cjs');

/**
 * Theme vocabulary and color math (design brief §3.2, §3.3, §3.7).
 *
 * One module, three readers: the token generator (`scripts/lib/tokens.cjs`),
 * the config validator (`packages/shared/src/config/schema.cjs`), and the
 * browser runtime (`apps/web/src/lib/themeRuntime.js`). Both sides of the
 * wire read the same lists, so the admin panel can never offer a mode or a
 * font role the server rejects.
 *
 * No hex color literal appears here. The repo lint bans them outside the
 * hex allowlist, and this file is not on it, so every channel is a
 * number.
 */

/** The two rendered modes. `data-mode` on <html> carries one of these. */
const THEME_MODES = Object.freeze(['light', 'dark']);

/**
 * Font roles (brief §3.2). Tokens name a role, never a family.
 *
 * `data` carries tabular data and captions. `mono` carries figures,
 * timestamps, and code. They are two roles, not one: A preset normally
 * pairs a sans for captions with a mono for numbers, and one token cannot
 * say both. All six presets name a mono face; a document that names none
 * falls the role through to the data face.
 *
 * `accent` is NOT a role. PR2 removed the `--font-accent` alias and the
 * grandfathered `accent` key with it (brief §3.2, §7). Zine's handwritten
 * callout runs on the component token `--callout-font` instead, which is a
 * component contract, not a fifth role.
 */
const THEME_FONT_ROLES = Object.freeze(['heading', 'body', 'data', 'mono']);

/**
 * The bundled font-set ids (ADR 0001, decision 10). A client names a set id. A client
 * never supplies a font URL, so anything outside this list is rejected at
 * the validator rather than ignored downstream.
 *
 * `apps/web/public/fonts/README.md` records the file, the weights, the
 * designer, and the licence behind each id. `scripts/lib/theme.cjs` holds
 * the stacks and the faces; `themeRuntime.parity.test.js` fails if the
 * three lists drift.
 */
const THEME_FONT_SET_IDS = Object.freeze([
  'serif-editorial', 'sans-humanist', 'script-casual',
  'caslon-display', 'caslon-text', 'baskerville', 'spectral',
  'fraunces', 'newsreader', 'plex-sans', 'plex-mono', 'archivo-condensed',
  'merriweather', 'public-sans', 'cabin',
  'karrik', 'bagnard', 'avara', 'fragment-mono',
  'besley', 'vollkorn', 'overpass', 'overpass-mono', 'libre-franklin',
  'young-serif',
  'playfair',
]);

/**
 * Font set id → the CSS stack every surface writes for it: the site
 * generator, the browser runtime and email headings. The first family is the
 * bundled face; the rest is what a reader sees without it.
 */
const THEME_FONT_STACKS = Object.freeze({
  'serif-editorial':
    "'Source Serif 4', 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif",
  'sans-humanist':
    "'Source Sans 3', 'Segoe UI', 'Helvetica Neue', Arial, ui-sans-serif, system-ui, sans-serif",
  'script-casual': "'Caveat', 'Segoe Script', 'Bradley Hand', cursive",
  'caslon-display':
    "'Libre Caslon Display', 'Libre Caslon Text', Georgia, 'Times New Roman', serif",
  'caslon-text': "'Libre Caslon Text', Georgia, 'Times New Roman', serif",
  baskerville: "'Libre Baskerville', Baskerville, Georgia, 'Times New Roman', serif",
  spectral: "'Spectral', 'Source Serif 4', Georgia, serif",
  fraunces: "'Fraunces', 'Source Serif 4', Georgia, serif",
  newsreader: "'Newsreader', 'Source Serif 4', Georgia, serif",
  'plex-sans':
    "'IBM Plex Sans', 'Segoe UI', 'Helvetica Neue', Arial, ui-sans-serif, system-ui, sans-serif",
  'plex-mono': "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  'archivo-condensed': "'Archivo Condensed', 'Arial Narrow', 'Helvetica Neue', Arial, sans-serif",
  merriweather: "'Merriweather', Georgia, 'Times New Roman', serif",
  cabin: "'Cabin', Arial, sans-serif",
  'public-sans':
    "'Public Sans', 'Helvetica Neue', Helvetica, Arial, ui-sans-serif, system-ui, sans-serif",
  karrik: "'Karrik', 'Arial Black', Impact, sans-serif",
  bagnard: "'Bagnard', Georgia, 'Times New Roman', serif",
  avara: "'Avara', Georgia, 'Times New Roman', serif",
  'fragment-mono': "'Fragment Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  besley: "'Besley', 'Clarendon', Georgia, 'Times New Roman', serif",
  vollkorn: "'Vollkorn', Georgia, 'Times New Roman', serif",
  overpass:
    "'Overpass', 'Helvetica Neue', Helvetica, Arial, ui-sans-serif, system-ui, sans-serif",
  'overpass-mono': "'Overpass Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  'libre-franklin':
    "'Libre Franklin', 'Franklin Gothic', 'Helvetica Neue', Helvetica, Arial, sans-serif",
  'young-serif': "'Young Serif', Georgia, serif",
  playfair: "'Playfair Display', Georgia, 'Times New Roman', serif",
});

/**
 * What each density step is worth, as a multiplier the stylesheet can do
 * arithmetic with.
 *
 * `--density` is the word, and a word is not something CSS can measure: a
 * custom property holding `tight` cannot set a padding. So the generator
 * emits this beside it, and the public devices multiply their own spacing
 * contract by it — one step for the whole page, rather than a per-component
 * table nobody can keep in step.
 *
 * The spread is deliberately small. A style already states its own spacing
 * in its tier-3 tokens (Broadsheet sets a smaller session-card padding than
 * Institutional does), so this is the reader's adjustment ON TOP of the
 * style's, not a second design. A wider spread would either crush a tight
 * style or let a loose one drift off the page.
 *
 * The ADMIN never reads this. The room has one fixed identity and a client
 * does not get to set its measure (brief §5.2), which is why the step is
 * applied at the public device rules in index.css rather than to the shared
 * `--space-*` scale both surfaces draw on.
 */
const THEME_DENSITY_STEPS = Object.freeze({
  tight: '0.85',
  comfortable: '1',
  loose: '1.15',
});

/** The branding slots `config/theme.logos` may fill (ADR 0001, decision 10). */
const THEME_LOGO_SLOTS = Object.freeze(['primary', 'mark', 'footer', 'ogDefault', 'favicon']);

/**
 * The motif slots an owner may fill with their own art (`config/theme.motifArt`).
 * Each holds an uploaded media-library path; an empty slot keeps the motif
 * set's bundled drawing. These are the three slots the site renders.
 */
const THEME_MOTIF_ART_SLOTS = Object.freeze(['nameplate-mark', 'divider', 'empty-state']);

/**
 * Every top-level field a `config/theme` document may carry.
 *
 * PR2 adds four (brief §4, §5.2): `preset` names the base look, `optionPicks`
 * records which curated option the operator chose in each group, `tokens`
 * carries the advanced per-mode token overrides, and `motifSet` names the
 * motif set the root element switches to.
 *
 * `brandColor` is the owner review's one colour decision: the client's main
 * brand colour, from which the supporting brand steps are DERIVED in both
 * modes (`deriveBrandSteps`). `adminAccent` is gone with the same change —
 * the admin position marker now derives from the resolved brand colour and
 * keeps its legibility floor, so there is no second colour to pick and no
 * way to pick one that renders as nothing.
 */
const THEME_DOC_KEYS = Object.freeze([
  'colors', 'fonts', 'hyphenateWords', 'texture', 'radius', 'density', 'mode', 'header',
  'logos', 'motifArt', 'placeholderLogos', 'preset', 'optionPicks', 'tokens', 'motifSet',
  'brandColor', 'navPlacement', 'adminScheme', 'headerLogo', 'footerLogo', 'logoAlt', 'heroLogo',
  'heroLayout', 'heroFade', 'phoneHeader', 'homeLook',
  'nameplateMark', 'sectionBand', 'imageTreatment', 'hideHeroMark', 'fullWidthHeadlines', 'motifMotion', 'setDividers',
  'avatarStyle', 'avatarMotion', 'grayscalePortraits',
  // The public-site style of #2055 (shared/themeAppearance THEME_SITE_STYLE_FIELDS).
  ...Object.keys(THEME_SITE_STYLE_FIELDS), 'headlineAccentWords', 'headlineAccentOwnLine',
]);

/** The longest logo description a theme may store. */
const THEME_LOGO_ALT_MAX = 150;

/**
 * The `config/theme.colors` keys the dark derivation covers. Order is the
 * order the generator emits.
 */
const THEME_COLOR_KEYS = Object.freeze([
  'primary', 'primaryDark', 'primaryLight', 'accent',
  'surface', 'surfaceAlt', 'ink', 'inkMuted',
  'success', 'warning', 'danger', 'highlight', 'keynote',
]);

/**
 * The second spelling `config/theme.colors` is written in, mapped to the
 * canonical role key above.
 *
 * The seed path (`scripts/lib/theme.cjs`, `scripts/lib/demo-event.cjs`)
 * writes `brandPrimary`; the admin Branding tab writes `primary`. Both
 * reach the same stored document, so anything that reads the palette has
 * to accept both. Normalizing here means one list serves the generator and
 * the browser runtime alike.
 */
const THEME_COLOR_KEY_ALIASES = Object.freeze({
  brandPrimary: 'primary',
  brandPrimaryDark: 'primaryDark',
  brandPrimaryLight: 'primaryLight',
  brandAccent: 'accent',
  brandSurface: 'surface',
  brandSurfaceAlt: 'surfaceAlt',
  brandInk: 'ink',
  brandInkMuted: 'inkMuted',
  semanticSuccess: 'success',
  semanticWarning: 'warning',
  semanticDanger: 'danger',
  semanticHighlight: 'highlight',
  semanticKeynote: 'keynote',
});

/**
 * @param {string} key a `config/theme.colors` key in either spelling
 * @returns {string} the canonical role key
 */
function canonicalColorKey(key) {
  return Object.prototype.hasOwnProperty.call(THEME_COLOR_KEY_ALIASES, key)
    ? THEME_COLOR_KEY_ALIASES[key]
    : key;
}

/**
 * Read one canonical color role from either stored spelling. A canonical
 * field always wins when a transitional document contains both forms.
 *
 * @param {unknown} colors config/theme.colors
 * @param {string} key canonical color role
 * @returns {string} the configured value, or an empty string
 */
function configuredThemeColor(colors, key) {
  if (!isPlainObject(colors)) return '';
  if (Object.prototype.hasOwnProperty.call(colors, key)) {
    const direct = colors[key];
    return typeof direct === 'string' ? direct : '';
  }
  for (const [storedKey, value] of Object.entries(colors)) {
    if (
      canonicalColorKey(storedKey) === key &&
      typeof value === 'string' &&
      value
    ) {
      return value;
    }
  }
  return '';
}

/**
 * Canonical color role → the tier 2 custom property it writes.
 *
 * This is the map the advanced per-mode override path edits: an operator
 * naming a raw token in `config/theme.tokens` names one of these property
 * names, and the validator resolves it back to the role. Naming the role
 * directly works too, so both spellings reach the same token.
 */
const THEME_COLOR_PROPERTIES = Object.freeze({
  primary: '--brand-primary-rgb',
  primaryDark: '--brand-primary-dark-rgb',
  primaryLight: '--brand-primary-light-rgb',
  accent: '--brand-accent-rgb',
  surface: '--brand-surface-rgb',
  surfaceAlt: '--brand-surface-alt-rgb',
  ink: '--brand-ink-rgb',
  inkMuted: '--brand-ink-muted-rgb',
  success: '--semantic-success-rgb',
  warning: '--semantic-warning-rgb',
  danger: '--semantic-danger-rgb',
  highlight: '--semantic-highlight-rgb',
  keynote: '--semantic-keynote-rgb',
});

/** The reverse map: custom property name → canonical color role. */
const THEME_PROPERTY_COLOR_KEYS = Object.freeze(
  Object.fromEntries(Object.entries(THEME_COLOR_PROPERTIES).map(([role, prop]) => [prop, role])),
);

/**
 * Resolve either spelling of an overridable color token to its role.
 *
 * @param {string} name a canonical role, a stored alias, or a `--…-rgb` name
 * @returns {string|null} the canonical role, or null when it names nothing
 */
function overrideTokenKey(name) {
  if (typeof name !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(THEME_PROPERTY_COLOR_KEYS, name)) {
    return THEME_PROPERTY_COLOR_KEYS[name];
  }
  const role = canonicalColorKey(name);
  return Object.prototype.hasOwnProperty.call(THEME_COLOR_PROPERTIES, role) ? role : null;
}

/**
 * The dark ground and the ink that sits on it (brief §3.3: "Dark mode is
 * its own palette").
 *
 * These four are DESIGNED, not derived. A dark ground computed from a
 * client's light surface would land wherever that surface happened to be —
 * a warm tan surface would give a brown ground. So one neutral dark ground
 * is pinned here, slightly cool and never pure black, with a warm off-white
 * ink on it. Every preset authors its own dark palette and never reaches
 * this; it is the ground a document that names no preset falls back to.
 *
 * Measured against each other: ink on surface is 14.6:1, muted ink on
 * surface is 7.9:1, and both clear the bar on the alternate surface too.
 * `theme.test.cjs` re-measures them so a retune cannot quietly drop below
 * the bar.
 */
const DARK_GROUND_RGB = Object.freeze({
  surface: Object.freeze([24, 27, 32]),
  surfaceAlt: Object.freeze([35, 39, 45]),
  ink: Object.freeze([238, 236, 231]),
  inkMuted: Object.freeze([170, 176, 184]),
});

/** The contrast a derived dark color must reach against the dark ground. */
const DARK_MIN_CONTRAST = 4.5;

/**
 * How much ink each rule weight carries (brief §3.7). A rule is structure,
 * so its color is ink mixed into the surface rather than a palette entry of
 * its own — that keeps a rule readable in both modes with no extra tokens.
 *
 * The hairline is deliberately low contrast: it separates without drawing
 * the eye. The strong rule is a section divider a reader should see, so it
 * carries enough ink to clear the 3:1 non-text bar on either ground.
 *
 * `control` is not a rule at all — no component draws a border at this
 * width — but it shares the same "ink mixed into the surface" derivation, so
 * it rides the same table. A form control's boundary (WCAG 1.4.11) needs
 * that same 3:1 non-text bar, and the hairline share is nowhere near it
 * (~1.3:1 to ~1.5:1 across the two grounds and both modes). `control` mixes
 * in enough ink to clear 3:1 against BOTH `surface` and `surfaceAlt`, in
 * both modes, with a margin — a plain `border` swaps its background often
 * enough that the hairline share, tuned only for the section-divider case,
 * cannot be trusted to still clear the bar underneath it.
 */
const RULE_INK_SHARE = Object.freeze({
  hairline: 0.14,
  control: 0.52,
  strong: 0.55,
  nameplate: 1,
});

/** @param {unknown} v @returns {boolean} true for three 0-255 numbers */
function isRgb(v) {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((c) => typeof c === 'number' && Number.isFinite(c) && c >= 0 && c <= 255)
  );
}

/** @param {number} c @returns {number} channel rounded into 0-255 */
function clampChannel(c) {
  return Math.max(0, Math.min(255, Math.round(c)));
}

/**
 * WCAG relative luminance of an sRGB color.
 *
 * @param {readonly number[]} rgb `[r, g, b]`, each 0-255
 * @returns {number} 0 (black) to 1 (white)
 */
function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map((channel) => {
    const c = clampChannel(channel) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * WCAG contrast ratio between two sRGB colors. Symmetric: the order of the
 * arguments does not matter.
 *
 * @param {readonly number[]} a
 * @param {readonly number[]} b
 * @returns {number} 1 to 21
 */
function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Blend `from` toward `to`.
 *
 * @param {readonly number[]} from
 * @param {readonly number[]} to
 * @param {number} amount 0 keeps `from`, 1 returns `to`
 * @returns {number[]}
 */
function mixRgb(from, to, amount) {
  const t = Math.max(0, Math.min(1, amount));
  return from.map((channel, i) => clampChannel(channel + (to[i] - channel) * t));
}

/**
 * Lighten a color until it holds the wanted contrast on a ground.
 *
 * The blend runs toward white in small, fixed steps and stops at the first
 * step that clears the bar, so the result is deterministic and the color
 * keeps as much of its own chroma as the bar allows. A color that already
 * clears the bar comes back unchanged.
 *
 * @param {readonly number[]} rgb the color to lift
 * @param {readonly number[]} ground the background it must read on
 * @param {number} [minContrast]
 * @returns {number[]}
 */
function liftToContrast(rgb, ground, minContrast = DARK_MIN_CONTRAST) {
  const white = [255, 255, 255];
  const start = rgb.map(clampChannel);
  if (contrastRatio(start, ground) >= minContrast) return start;
  for (let step = 1; step <= 200; step += 1) {
    const candidate = mixRgb(start, white, step / 200);
    if (contrastRatio(candidate, ground) >= minContrast) return candidate;
  }
  return white;
}

/**
 * The contrast a color that only ever decorates must reach. Non-text user
 * interface holds the 3:1 bar, not the 4.5:1 text bar.
 */
const DARK_MIN_CONTRAST_UI = 3;

/** How far the emphasis step lifts off the brand color on a dark ground. */
const DARK_EMPHASIS_STEP = 0.22;

/** How far the soft step settles back toward the dark ground. */
const DARK_SOFT_STEP = 0.35;

/**
 * Derive the dark palette from the light one (brief §3.3, PR1 rule).
 *
 * Grounds and ink are replaced with the designed dark set above. Every
 * other role keeps its hue and is lifted until it clears
 * DARK_MIN_CONTRAST on the dark ground, so a client's brand color still
 * reads as their brand color in dark mode and still passes contrast.
 *
 * The three brand steps are derived as a ladder rather than one at a time,
 * because lifting each of them on its own scrambles their order: a light
 * palette's darkest step needs the biggest lift and can end up the
 * brightest. So `primary` is lifted first, and the other two are steps off
 * it. The ladder mirrors on a dark ground, which is what it should do —
 * `primaryDark` means "more emphasis", and more emphasis on a dark ground
 * is brighter, not darker.
 *
 * Every preset ships a hand-designed dark palette, so this derivation runs
 * only for a document that names no preset — one written before presets
 * existed, or a palette an operator set by hand under Advanced. It is the
 * conservative path that keeps dark mode complete for those.
 *
 * @param {Record<string, readonly number[]>} light role → `[r, g, b]`
 * @returns {Record<string, number[]>} the same roles, dark values
 */
function deriveDarkColors(light) {
  const ground = DARK_GROUND_RGB.surface;
  const white = [255, 255, 255];
  const dark = {};

  const primary = isRgb(light?.primary) ? liftToContrast(light.primary, ground) : null;

  for (const key of THEME_COLOR_KEYS) {
    const source = light?.[key];
    if (!isRgb(source)) continue;
    if (Object.prototype.hasOwnProperty.call(DARK_GROUND_RGB, key)) {
      dark[key] = [...DARK_GROUND_RGB[key]];
    } else if (key === 'primaryDark' && primary) {
      dark[key] = liftToContrast(mixRgb(primary, white, DARK_EMPHASIS_STEP), ground);
    } else if (key === 'primaryLight' && primary) {
      dark[key] = liftToContrast(
        mixRgb(primary, ground, DARK_SOFT_STEP),
        ground,
        DARK_MIN_CONTRAST_UI,
      );
    } else {
      dark[key] = liftToContrast(source, ground);
    }
  }
  return dark;
}

/* -------------------------------------------------------------------------
 * The brand colour and the supporting steps derived from it (owner review,
 * 2026-08-27).
 * ---------------------------------------------------------------------- */

/**
 * How far the emphasis step moves further from the ground than `primary`.
 * Small on purpose: `primaryDark` is a hover state and a link, so it has to
 * read as the same colour with more weight, not as a different colour.
 */
const BRAND_EMPHASIS_STEP = 0.22;

/** How far the soft step settles back toward the ground. */
const BRAND_SOFT_STEP = 0.42;

/** The bar a brand step that carries TEXT must clear on its own ground. */
const BRAND_MIN_CONTRAST = 4.5;

/**
 * The bar the soft step must clear. It never carries text — it is a fill, a
 * chart band, a hairline tint — so it holds the WCAG 1.4.11 non-text bar.
 */
const BRAND_MIN_CONTRAST_UI = 3;

/**
 * The direction that ADDS contrast on a ground: toward black on a light
 * ground, toward white on a dark one.
 *
 * @param {readonly number[]} ground
 * @returns {number[]}
 */
function contrastDirection(ground) {
  return relativeLuminance(ground) > 0.5 ? [0, 0, 0] : [255, 255, 255];
}

/**
 * Move a colour away from a ground, in fixed steps, until it clears a bar.
 *
 * The general form of `liftToContrast`, which only ever lightens: this one
 * picks its direction from the ground, so the same call works on a light
 * page and on a dark one. A colour that already clears the bar comes back
 * untouched, so a brand colour that is already legible is used exactly as
 * the client gave it.
 *
 * @param {readonly number[]} rgb
 * @param {readonly number[]} ground
 * @param {number} minContrast
 * @returns {number[]}
 */
function stepToContrast(rgb, ground, minContrast) {
  const start = rgb.map(clampChannel);
  if (contrastRatio(start, ground) >= minContrast) return start;
  const target = contrastDirection(ground);
  for (let step = 1; step <= 200; step += 1) {
    const candidate = mixRgb(start, target, step / 200);
    if (contrastRatio(candidate, ground) >= minContrast) return candidate;
  }
  return target;
}

/**
 * The three brand steps a client's main brand colour resolves to on one
 * ground — CONTRAST-SAFE BY CONSTRUCTION.
 *
 * A client picks one colour. Asking them to pick three more that hold
 * against each other in two modes is asking them to do colour science, and
 * what actually happened is that they picked three and one of them failed
 * the publish gate. So the supporting steps are derived:
 *
 *   1. `primary` is the brand colour itself, moved away from the ground only
 *      as far as the 4.5:1 text bar requires. A legible brand colour is
 *      returned unchanged, so a client who picked well sees their own value.
 *   2. `primaryDark` is one emphasis step further from the ground, then held
 *      at the same 4.5:1 bar. It is the hover fill under a `surface` label
 *      and it is a link on `surface`, and contrast is symmetric, so one bar
 *      covers both readings.
 *   3. `primaryLight` settles back toward the ground and is then pushed out
 *      until it clears the 3:1 non-text bar. It carries no text.
 *
 * Every step ends at least at its bar, and moving away from a ground can
 * only raise contrast, so the loop cannot leave a value below its bar: the
 * extreme is pure black on white or pure white on black. That is what
 * "safe by construction" means here — `findThemeContrastFailures` cannot
 * report a brand pair for a derived palette, and `theme.test.cjs` measures
 * every style against a set of deliberately awful brand colours to say so.
 *
 * The hue is never rotated and the chroma is never boosted. Blending toward
 * black or white only, in fixed steps, keeps the result the client's colour.
 *
 * @param {readonly number[]} brand the client's main brand colour
 * @param {readonly number[]} ground the surface it must read on
 * @returns {{ primary: number[], primaryDark: number[], primaryLight: number[] }}
 */
function deriveBrandSteps(brand, ground) {
  const away = contrastDirection(ground);
  const primary = stepToContrast(brand, ground, BRAND_MIN_CONTRAST);
  return {
    primary,
    primaryDark: stepToContrast(
      mixRgb(primary, away, BRAND_EMPHASIS_STEP),
      ground,
      BRAND_MIN_CONTRAST,
    ),
    primaryLight: stepToContrast(
      mixRgb(primary, ground, BRAND_SOFT_STEP),
      ground,
      BRAND_MIN_CONTRAST_UI,
    ),
  };
}

/**
 * A palette with its three brand steps replaced by the ones derived from a
 * client brand colour. Returns the palette untouched when the document names
 * no brand colour, or when the palette has no ground to measure against.
 *
 * The accent and the five semantic roles are NOT derived. They belong to the
 * style — Field Guide's clay, Newsroom's desk blue, the one red that means
 * danger — and deriving them from a client's brand would make the six styles
 * one style in six hues.
 *
 * @param {Record<string, number[]>} palette
 * @param {readonly number[]|null} brand
 * @returns {Record<string, number[]>}
 */
/** The palette keys `deriveBrandSteps` writes, in both modes. */
const BRAND_STEP_KEYS = Object.freeze(['primary', 'primaryDark', 'primaryLight']);

function withBrandSteps(palette, brand) {
  if (!isRgb(brand) || !isRgb(palette?.surface)) return palette;
  return { ...palette, ...deriveBrandSteps(brand, palette.surface) };
}

/**
 * The rule colors for one mode (brief §3.7), one per `RULE_INK_SHARE`
 * weight — the three named rules plus `control`, the form-control border
 * share.
 *
 * @param {{ ink: readonly number[], surface: readonly number[] }} palette
 * @returns {Record<string, number[]>} weight → `[r, g, b]`
 */
function deriveRuleColors({ ink, surface }) {
  const colors = {};
  for (const [weight, share] of Object.entries(RULE_INK_SHARE)) {
    colors[weight] = mixRgb(surface, ink, share);
  }
  return colors;
}

/** Public reading preference: raise five existing roles on both grounds. */
function deriveMoreContrastColors(palette) {
  const grounds = [palette.surface, palette.surfaceAlt].filter(isRgb);
  if (grounds.length === 0) return {};
  const colors = isRgb(palette.ink) && isRgb(palette.surface) ? deriveRuleColors(palette) : {};
  if (isRgb(palette.inkMuted)) colors.secondary = [...palette.inkMuted];
  const score = (rgb) => Math.min(...grounds.map((ground) => contrastRatio(rgb, ground)));
  // Choose the direction from both actual grounds, including Advanced overrides.
  const black = [0, 0, 0];
  const white = [255, 255, 255];
  const target = score(black) >= score(white) ? black : white;
  for (const name in colors) {
    const rgb = colors[name];
    const minimum = { hairline: 3, strong: 4.5, control: 4.5 }[name] || 7;
    if (score(target) <= score(rgb)) continue;
    for (let step = 1; step <= 200 && score(colors[name]) < minimum; step += 1) {
      colors[name] = mixRgb(rgb, target, step / 200);
    }
  }
  return colors;
}

/* -------------------------------------------------------------------------
 * Presets (brief §4) and the one publish-time resolver (brief §5.2).
 * ---------------------------------------------------------------------- */

const { PRESETS, ADMIN_TOKENS } = require('./presetCatalog.cjs');

/**
 * The full design data of one style: palettes, type map, shape, motif
 * default and option ids.
 *
 * @param {string} id
 * @returns {object|null} the preset design data, frozen
 */
function getPreset(id) {
  return Object.prototype.hasOwnProperty.call(PRESETS, id) ? PRESETS[id] : null;
}

/** Hex digits, so a hex string is computed and never written (ADR 0001, decision 10). */
const HEX_DIGITS = '0123456789abcdef';

/** @param {unknown} hex `#rgb`, `#rrggbb`, or the same without the hash @returns {number[]|null} */
function hexToRgb(hex) {
  if (typeof hex !== 'string') return null;
  let body = hex.trim().toLowerCase().replace(/^#/, '');
  if (body.length === 3) body = body.split('').map((c) => c + c).join('');
  if (body.length === 8) body = body.slice(0, 6);
  if (body.length !== 6) return null;
  const channels = [];
  for (let i = 0; i < 6; i += 2) {
    const hi = HEX_DIGITS.indexOf(body[i]);
    const lo = HEX_DIGITS.indexOf(body[i + 1]);
    if (hi === -1 || lo === -1) return null;
    channels.push(hi * 16 + lo);
  }
  return channels;
}

/** @param {readonly number[]} rgb @returns {string} `#rrggbb`, computed digit by digit */
function rgbToHex(rgb) {
  const digits = rgb.map(clampChannel).map((c) => HEX_DIGITS[Math.floor(c / 16)] + HEX_DIGITS[c % 16]);
  return `#${digits.join('')}`;
}

/** @param {unknown} v @returns {boolean} */
function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Which curated option is picked in each of a preset's option groups
 * (brief §4). A group the document does not name, or names with an id the
 * preset does not offer, resolves to that group's default — so a stale pick
 * degrades to the designed look rather than to nothing.
 *
 * @param {object} theme
 * @returns {Record<string, string>} group id → choice id
 */
function resolveOptionPicks(theme) {
  const preset = getPreset(themePresetId(theme));
  if (!preset) return {};
  const stored = isPlainObject(theme?.optionPicks) ? theme.optionPicks : {};
  const picks = {};
  for (const [group, spec] of Object.entries(preset.options || {})) {
    const offered = (spec.choices || []).map((choice) => choice.id);
    picks[group] = offered.includes(stored[group]) ? stored[group] : spec.default;
  }
  return picks;
}

/**
 * The picked choice objects, in the preset's group order, each carrying
 * what it moves. A document that names no preset has no picks and needs no
 * remaps to say so.
 */
function pickedChoices(theme) {
  const preset = getPreset(themePresetId(theme));
  if (!preset) return [];
  const bodies = loadedRemaps('resolving a picked choice').presets[preset.id]?.options ?? {};
  const picks = resolveOptionPicks(theme);
  const chosen = [];
  for (const [group, spec] of Object.entries(preset.options || {})) {
    const id = picks[group];
    if (!(spec.choices || []).some((choice) => choice.id === id)) continue;
    chosen.push({ id, ...(bodies[group]?.[id] ?? {}) });
  }
  return chosen;
}

/**
 * The bundled font-set id each role resolves to.
 *
 * Three layers, each winning over the one before it: the preset's type map,
 * then the picked options (a heading-face option remaps the heading role),
 * then any role `config/theme.fonts` names outright — the advanced path,
 * and the only path a pre-preset document has.
 *
 * @param {object} theme
 * @returns {Record<string, string>} role → font-set id
 */
function resolveFontRoles(theme) {
  const preset = getPreset(themePresetId(theme));
  const roles = {};
  if (preset) {
    for (const role of THEME_FONT_ROLES) {
      if (THEME_FONT_SET_IDS.includes(preset.fonts?.[role])) roles[role] = preset.fonts[role];
    }
    for (const choice of pickedChoices(theme)) {
      for (const [role, setId] of Object.entries(choice.fonts || {})) {
        if (THEME_FONT_ROLES.includes(role) && THEME_FONT_SET_IDS.includes(setId)) {
          roles[role] = setId;
        }
      }
    }
  }
  for (const role of THEME_FONT_ROLES) {
    const setId = theme?.fonts?.[role];
    if (THEME_FONT_SET_IDS.includes(setId)) roles[role] = setId;
  }
  return roles;
}

function fontStackWithFallback(setId, stack) {
  return stack.replace(',', `, '${setId} fallback',`);
}

/**
 * Component-token font faces the preset asks for, beyond the four roles.
 * Zine's `--callout-font` is the only one at launch (brief §4.3).
 *
 * @param {object} theme
 * @returns {Record<string, string>} custom property → font-set id
 */
function resolveComponentFonts(theme) {
  const preset = getPreset(themePresetId(theme));
  const fonts = {};
  if (!preset) return fonts;
  const own = loadedRemaps("resolving a style's component faces").presets[preset.id] ?? {};
  for (const [name, setId] of Object.entries(own.componentFonts || {})) {
    if (THEME_FONT_SET_IDS.includes(setId)) fonts[name] = setId;
  }
  // A picked option may move a component face too (2026-09-10 record, §4):
  // Zine's Quote device option drops the script face for a toner block by
  // pointing --callout-font at the heading set. The same allowlist applies.
  for (const choice of pickedChoices(theme)) {
    for (const [name, setId] of Object.entries(choice.componentFonts || {})) {
      if (THEME_FONT_SET_IDS.includes(setId)) fonts[name] = setId;
    }
  }
  return fonts;
}

/**
 * Non-color token remaps: the preset's own, then the picked options'. Every
 * name here already exists in `design/tokens/components.json`, because an
 * option remaps tokens and never adds a property name (brief §3.4).
 *
 * @param {object} theme
 * @returns {Record<string, string>} custom property → CSS value
 */
function resolvePresetTokens(theme, { resetComponents = false } = {}) {
  const preset = getPreset(themePresetId(theme));
  if (!preset) return {};
  // A complete preset must reset the generated baseline before its remaps.
  // Otherwise switching from Newsroom retains its hero border in Atlas.
  const remaps = loadedRemaps("resolving a style's token remaps");
  const tokens = {
    ...(resetComponents ? remaps.componentDefaults : {}),
    ...(remaps.presets[preset.id]?.tokens || {}),
  };
  for (const choice of pickedChoices(theme)) Object.assign(tokens, choice.tokens || {});
  return tokens;
}

/**
 * Read a stored palette map (either spelling of the keys, hex values) into
 * canonical roles.
 *
 * @param {unknown} colors
 * @returns {Record<string, number[]>}
 */
function readPaletteMap(colors) {
  const palette = {};
  if (!isPlainObject(colors)) return palette;
  for (const [key, hex] of Object.entries(colors)) {
    const role = overrideTokenKey(key);
    const rgb = hexToRgb(hex);
    if (
      role &&
      canonicalColorKey(key) !== key &&
      Object.prototype.hasOwnProperty.call(colors, role)
    ) {
      continue;
    }
    if (role && rgb) palette[role] = rgb;
  }
  return palette;
}

/**
 * THE resolver (brief §5.2: "One resolver serves the browser runtime, the
 * generator, and the publish path. Never add a second.").
 *
 * Resolve one `config/theme` document down to the palette that renders in
 * each mode.
 *
 * WHICH FIELD IS THE PALETTE depends on one thing: whether the document
 * names a preset.
 *
 *   - **A document that names a preset.** The preset's two authored
 *     palettes are the base, and `tokens.light` / `tokens.dark` — the
 *     advanced per-mode override path from the theme editor (brief §5.2) —
 *     are the only overrides. `colors` is IGNORED on the way in: for a
 *     preset document it is an OUTPUT, the materialized legacy map that
 *     `resolveLegacyColors` writes back on publish so email and PDF keep
 *     rendering. Reading it back in would pin a client to whatever palette
 *     their previous preset happened to leave behind, and switching presets
 *     would do nothing. Nothing is derived here: both palettes are designed.
 *
 *   - **A document that names no preset.** This is a deployment made before
 *     presets existed, and it keeps exactly the behavior it has: `colors`
 *     is the light palette, `colors.dark` writes the dark mode where the
 *     document uses the per-mode shape, and anything the dark mode does not
 *     name is DERIVED from the resolved light palette. `tokens` still
 *     overrides last, so the advanced path works there too.
 *
 * @param {object} theme config/theme
 * @returns {{ light: Record<string, number[]>, dark: Record<string, number[]> }}
 */
function resolveThemePalettes(theme) {
  const preset = getPreset(themePresetId(theme));
  const overrides = isPlainObject(theme?.tokens) ? theme.tokens : {};
  const brand = hexToRgb(theme?.brandColor);

  if (preset) {
    return {
      light: { ...withBrandSteps(preset.palette.light, brand), ...readPaletteMap(overrides.light) },
      dark: { ...withBrandSteps(preset.palette.dark, brand), ...readPaletteMap(overrides.dark) },
    };
  }

  const stored = isPlainObject(theme?.colors) ? theme.colors : {};
  const perMode = isPlainObject(stored.light) || isPlainObject(stored.dark);
  const light = {
    // A pre-preset document takes the brand steps too, on its own stored
    // ground. Its dark palette is derived from the resolved light one, so
    // the brand colour reaches dark mode through that same path.
    ...withBrandSteps(readPaletteMap(perMode ? stored.light : stored), brand),
    ...readPaletteMap(overrides.light),
  };
  const dark = {
    ...deriveDarkColors(light),
    ...readPaletteMap(perMode ? stored.dark : null),
    ...readPaletteMap(overrides.dark),
  };
  return { light, dark };
}

/**
 * The foreground/background pairs a published theme must clear (brief §5.2,
 * §8.1).
 *
 * "Where a defined token pair names a foreground and a background, the pair
 * must clear the §8.1 bar in both modes." These are those pairs. Text holds
 * 4.5:1. A form control's boundary is non-text user interface under WCAG
 * 1.4.11, so it holds 3:1 — against every ground an input actually renders
 * on, which is why it appears twice.
 *
 * Contrast is measured against the actual rendered background, not the page
 * background (interface guidelines, Colors), so each text role is measured
 * on both surfaces it can sit on.
 *
 * `primaryDark` is here for the same reason `primary` is: it is a rendered
 * text pair, not a decoration. Two components put it against `surface` and
 * they pull in opposite directions —
 *
 *   - `CtaBlock` paints it as the HOVER BACKGROUND of a filled button whose
 *     label is `surface`, so the pair is surface-on-primaryDark;
 *   - `LinkGroupBlock` (and the admin's own links, and
 *     `SessionMaterialsList`) render it as TEXT on `surface`.
 *
 * Contrast is symmetric, so one pair covers both, and it has to hold at the
 * 4.5:1 text bar in both directions. Without it a client could publish a
 * palette whose emphasis step read fine as a background and vanished as a
 * link — the publish gate measured `primary` and let `primaryDark` through.
 */
const THEME_CONTRAST_PAIRS = Object.freeze([
  Object.freeze({ foreground: 'ink', background: 'surface', min: 4.5 }),
  Object.freeze({ foreground: 'ink', background: 'surfaceAlt', min: 4.5 }),
  Object.freeze({ foreground: 'inkMuted', background: 'surface', min: 4.5 }),
  Object.freeze({ foreground: 'inkMuted', background: 'surfaceAlt', min: 4.5 }),
  Object.freeze({ foreground: 'primary', background: 'surface', min: 4.5 }),
  Object.freeze({ foreground: 'primaryDark', background: 'surface', min: 4.5 }),
  Object.freeze({ foreground: 'control', background: 'surface', min: 3 }),
  Object.freeze({ foreground: 'control', background: 'surfaceAlt', min: 3 }),
]);

/** The words for each side of a contrast pair. */
const CONTRAST_WORDS = Object.freeze({
  ink: 'text', inkMuted: 'muted text', primary: 'the primary color', primaryDark: 'the dark primary color',
  control: 'control borders', surface: 'the page background', surfaceAlt: 'the alternate background',
});

/**
 * Every contrast failure in a `config/theme` document, in both modes.
 *
 * A contrast failure is an ERROR at publish, not a warning (brief §5.2). The
 * message starts with the token to change (`theme.tokens.light.ink: …`), so
 * the form marks it, and names the pair, the mode, and the measured ratio. `updateTheme` rejects
 * the write; the theme editor shows the same failure inline in the control
 * that caused it, and keeps rendering the preview.
 *
 * A draft may hold a failing value. A published document may not.
 *
 * @param {object} theme config/theme
 * @returns {Array<{ foreground: string, background: string, mode: string,
 *                   min: number, ratio: number, field: string, message: string }>}
 */
function findThemeContrastFailures(theme) {
  const palettes = resolveThemePalettes(theme);
  const failures = [];
  for (const mode of THEME_MODES) {
    const palette = palettes[mode];
    if (!isRgb(palette.ink) || !isRgb(palette.surface)) continue;
    const rules = deriveRuleColors({ ink: palette.ink, surface: palette.surface });
    const read = (role) => (role === 'control' ? rules.control : palette[role]);
    const failing = new Set();
    for (const pair of THEME_CONTRAST_PAIRS) {
      const fg = read(pair.foreground);
      const bg = read(pair.background);
      if (!isRgb(fg) || !isRgb(bg)) continue;
      const ratio = contrastRatio(fg, bg);
      if (ratio >= pair.min) continue;
      // The pairs on the page background come first. A color that is readable
      // there and not on the alternate background makes that background the
      // one to change. Control borders have no token of their own.
      const role = pair.foreground === 'control' || (pair.background === 'surfaceAlt' && !failing.has(pair.foreground))
        ? pair.background : pair.foreground;
      if (pair.background === 'surface') failing.add(pair.foreground);
      const field = `theme.tokens.${mode}.${role}`;
      failures.push({
        foreground: pair.foreground,
        background: pair.background,
        mode,
        min: pair.min,
        ratio,
        field,
        message:
          `${field}: ${CONTRAST_WORDS[pair.foreground]} on ${CONTRAST_WORDS[pair.background]} in ${mode} mode ` +
          `measures ${ratio.toFixed(2)}:1. Use at least ${pair.min}:1`,
      });
    }
  }
  return failures;
}

/**
 * The legacy `config/theme.colors` map, materialized (brief §5.2).
 *
 * `functions/src/email/render.cjs` and `functions/src/schedule/pdf.cjs`
 * render outside a browser and read `config/theme.colors` directly. A
 * client running a preset with no overrides stores no colors, so those two
 * consumers would render from nothing. `updateTheme` calls this on publish
 * and writes the result into the stored document.
 *
 * The map is the LIGHT palette: email and PDF are light-mode surfaces, and
 * that is the mode `colors` has always meant.
 *
 * @param {object} theme config/theme
 * @returns {Record<string, string>} canonical role → `#rrggbb`
 */
function resolveLegacyColors(theme) {
  const { light } = resolveThemePalettes(theme);
  const colors = {};
  for (const key of THEME_COLOR_KEYS) {
    if (isRgb(light[key])) colors[key] = rgbToHex(light[key]);
  }
  return colors;
}

/**
 * The fixed admin token set (admin story part 6). Emitted once per mode,
 * never once per (theme, mode) pair.
 */
const ADMIN_TOKEN_SET = ADMIN_TOKENS;

/* -------------------------------------------------------------------------
 * The admin colour scheme (desk amendment, 2026-09-10).
 *
 * The admin's rail and action family are no longer one fixed navy. By
 * default they take the event's own colour: the resolved brand primary for
 * the mode is the SEED, and every step — the filled control, its hover and
 * pressed states, the soft grounds, the link ink, the focus ring, the rail
 * and its lifted steps, the current rail item — is derived from that seed
 * and held to its contrast bar by construction, the way `deriveBrandSteps`
 * holds the site's steps. An operator may instead pick a house scheme
 * (`config/theme.adminScheme`), which is one seed per mode in
 * `design/tokens/admin.json`, run through the same derivation.
 *
 * What a scheme never touches: the canvas, the panels, the inks, the rules,
 * the state colours. Green, amber and red keep their meanings on every
 * deployment, and a red-brand event does not get red Live badges.
 * ---------------------------------------------------------------------- */

/** The house schemes, one seed per mode. */
const ADMIN_SCHEMES = ADMIN_TOKENS.schemes || {};

/** What `config/theme.adminScheme` may say: the brand colour, or a house scheme. */
const ADMIN_SCHEME_IDS = Object.freeze(['brand', ...Object.keys(ADMIN_SCHEMES)]);

/** A document that names no scheme follows the brand colour. */
const DEFAULT_ADMIN_SCHEME = 'brand';

/** The admin tokens a scheme rewrites, and only these. */
const ADMIN_SCHEME_TOKENS = Object.freeze([
  '--admin-action-rgb',
  '--admin-action-hover-rgb',
  '--admin-action-pressed-rgb',
  '--admin-action-soft-rgb',
  '--admin-action-soft-hover-rgb',
  '--admin-ink-link-rgb',
  '--admin-focus-ring-rgb',
  '--admin-rail-ground-rgb',
  '--admin-rail-ground-raised-rgb',
  '--admin-rail-ground-hover-rgb',
  '--admin-rail-rule-rgb',
  '--admin-rail-current-rgb',
]);

/** One authored admin colour for a mode. */
function adminFixed(name, mode) {
  return ADMIN_TOKENS.colors[name][mode];
}

/**
 * The admin's rail and action family for one mode, from one seed —
 * CONTRAST-SAFE BY CONSTRUCTION.
 *
 * Every derived value is a blend of the seed toward black or white only, so
 * the hue stays the client's, and every value that carries text or marks a
 * control is then moved away from its ground until it clears its bar:
 *
 *   - the action colour holds the inverse ink at 4.5:1, which also clears
 *     the 3:1 non-text bar on the canvas, the panel and the input ground;
 *   - the link ink holds 4.5:1 on the darkest soft ground, so it holds on
 *     the panel too;
 *   - the rail ground is held until the MUTED rail ink reads on its lifted
 *     hover step, so it reads on the rail itself and on the raised step;
 *   - the current rail item holds the rail ink at 4.5:1.
 *
 * In dark mode the rail is also capped below the canvas, so the frame stays
 * a step darker than the work whatever the seed.
 *
 * @param {readonly number[]} seed
 * @param {'light'|'dark'} mode
 * @returns {Record<string, number[]>} token name → `[r, g, b]`
 */
function deriveAdminScheme(seed, mode) {
  const black = [0, 0, 0];
  const white = [255, 255, 255];
  const light = mode === 'light';
  const raised = adminFixed('--admin-ground-raised-rgb', mode);
  const canvas = adminFixed('--admin-ground-rgb', mode);
  const inverse = adminFixed('--admin-ink-inverse-rgb', mode);
  const railInk = adminFixed('--admin-rail-ink-rgb', mode);
  const railMuted = adminFixed('--admin-rail-ink-muted-rgb', mode);
  const start = seed.map(clampChannel);

  const action = stepToContrast(start, inverse, BRAND_MIN_CONTRAST);
  const hover = light
    ? stepToContrast(mixRgb(action, black, 0.14), inverse, BRAND_MIN_CONTRAST)
    : mixRgb(action, white, 0.12);
  const pressed = light
    ? mixRgb(action, black, 0.28)
    : stepToContrast(mixRgb(action, black, 0.12), inverse, BRAND_MIN_CONTRAST);
  const soft = mixRgb(action, raised, light ? 0.9 : 0.82);
  const softHover = mixRgb(action, raised, light ? 0.84 : 0.74);
  const link = stepToContrast(action, softHover, BRAND_MIN_CONTRAST);

  const hoverLift = light ? 0.12 : 0.14;
  let railGround = mixRgb(start, black, light ? 0.78 : 0.9);
  if (!light) railGround = railGround.map((c, i) => Math.min(c, canvas[i] - 4));
  let railHover = mixRgb(railGround, white, hoverLift);
  for (let i = 0; i < 100 && contrastRatio(railMuted, railHover) < BRAND_MIN_CONTRAST; i += 1) {
    railGround = mixRgb(railGround, black, 0.06);
    railHover = mixRgb(railGround, white, hoverLift);
  }
  const railRaised = mixRgb(railGround, white, light ? 0.08 : 0.1);
  const railRule = mixRgb(railGround, white, 0.22);
  const railCurrent = stepToContrast(
    light ? action : mixRgb(action, black, 0.3),
    railInk,
    BRAND_MIN_CONTRAST,
  );

  return {
    '--admin-action-rgb': action,
    '--admin-action-hover-rgb': hover,
    '--admin-action-pressed-rgb': pressed,
    '--admin-action-soft-rgb': soft,
    '--admin-action-soft-hover-rgb': softHover,
    '--admin-ink-link-rgb': link,
    '--admin-focus-ring-rgb': action,
    '--admin-rail-ground-rgb': railGround,
    '--admin-rail-ground-raised-rgb': railRaised,
    '--admin-rail-ground-hover-rgb': railHover,
    '--admin-rail-rule-rgb': railRule,
    '--admin-rail-current-rgb': railCurrent,
  };
}

/**
 * The admin colour scheme a document resolves to, per mode.
 *
 * `brand` (the default) seeds from the resolved brand primary for the mode,
 * which is the same value the site paints. A document that resolves no
 * primary at all returns no tokens, so the authored navy in
 * `design/tokens/admin.json` stays in force. A house scheme seeds from its
 * own entry there. An unknown id is read as the default; the validator is
 * what refuses it at the write.
 *
 * @param {object} theme config/theme
 * @param {'light'|'dark'} mode
 * @returns {{ id: string, seed: number[]|null, tokens: Record<string, number[]> }}
 */
function resolveAdminScheme(theme, mode) {
  const id = ADMIN_SCHEME_IDS.includes(theme?.adminScheme)
    ? theme.adminScheme
    : DEFAULT_ADMIN_SCHEME;
  let seed = null;
  if (id === DEFAULT_ADMIN_SCHEME) {
    const palette = resolveThemePalettes(theme)[mode];
    seed = isRgb(palette?.primary) ? palette.primary.map(clampChannel) : null;
  } else if (isRgb(ADMIN_SCHEMES[id]?.[mode])) {
    seed = [...ADMIN_SCHEMES[id][mode]];
  }
  if (!seed) return { id, seed: null, tokens: {} };
  return { id, seed, tokens: deriveAdminScheme(seed, mode) };
}

/** Button role names (brief §3.1) to config/theme color keys. */
const THEME_KEY_FOR_ROLE = Object.freeze({
  accent: 'primary',
  'accent-strong': 'primaryDark',
  ink: 'ink',
  surface: 'surface',
  'surface-alt': 'surfaceAlt',
  'accent-secondary': 'accent',
});

/**
 * The worst ratio of one label on one ground across both modes, or the
 * first mode where the palette leaves either role unset.
 */
function worstContrast(palettes, ground, text) {
  let worst = null;
  for (const mode of ['light', 'dark']) {
    const palette = palettes[mode];
    if (!palette?.[ground] || !palette?.[text]) return { ratio: null, mode, ok: false, missing: true };
    const ratio = contrastRatio(palette[text], palette[ground]);
    if (!worst || ratio < worst.ratio) worst = { ratio, mode, ok: ratio >= 4.5 };
  }
  return worst;
}

/** The label candidates on the secondary color, as config/theme color keys. */
const SECONDARY_LABEL_KEYS = Object.freeze(['ink', 'surface']);

/**
 * The label for a button on the secondary color (issue #1668), measured on
 * resolved palettes. The publish gate does not hold the theme's `accent`
 * key against any text, so in each mode the candidate with the higher ratio
 * on that mode's secondary color is the label: a bright secondary takes
 * dark ink in light mode and the dark surface in dark mode. `labels` holds
 * the key per mode when both reach 4.5:1, and is null otherwise. `ratio`
 * and `mode` name the weaker mode, for the editors' reason.
 *
 * @param {{ light: Record<string, number[]>, dark: Record<string, number[]> }} palettes
 * @returns {{ labels: { light: string, dark: string }|null, ratio: number|null, mode: string, ok: boolean, missing?: true }}
 */
function measureSecondaryLabel(palettes) {
  const labels = {};
  let worst = null;
  for (const mode of ['light', 'dark']) {
    const palette = palettes[mode];
    let best = null;
    for (const key of SECONDARY_LABEL_KEYS) {
      if (!isRgb(palette?.accent) || !isRgb(palette?.[key])) return { labels: null, ratio: null, mode, ok: false, missing: true };
      const ratio = contrastRatio(palette[key], palette.accent);
      if (!best || ratio > best.ratio) best = { key, ratio };
    }
    labels[mode] = best.key;
    if (!worst || best.ratio < worst.ratio) worst = { ratio: best.ratio, mode, ok: best.ratio >= 4.5 };
  }
  return { ...worst, labels: worst.ok ? labels : null };
}

/**
 * The secondary label measured on a `config/theme` document, for the
 * editors: whether the choice reads, and if not, the mode that fails.
 *
 * @param {object} theme config/theme
 */
function secondaryButtonText(theme) {
  return measureSecondaryLabel(resolveThemePalettes(theme));
}

/**
 * What a secondary color button draws in each mode, as the theme
 * stylesheet writes it (SECONDARY_BUTTON_PROPERTIES): the secondary color
 * under its measured label, or, when no label reads, the site's primary
 * action (primary under surface), so the button is never unreadable. The
 * edge is the fill where the fill holds 3:1 against both page grounds, and
 * the control boundary where it does not (WCAG 1.4.11), so a fill close to
 * the page still reads as a button. A mode whose palette lacks a color is
 * null; the stylesheet then writes the fallbacks, the primary action's own
 * tokens.
 *
 * @param {{ light: Record<string, number[]>, dark: Record<string, number[]> }} palettes
 * @returns {Record<'light'|'dark', { ground: number[], label: number[], edge: number[] }|null>}
 */
function secondaryButtonColors(palettes) {
  const { labels } = measureSecondaryLabel(palettes);
  const result = {};
  for (const mode of ['light', 'dark']) {
    const palette = palettes[mode] ?? {};
    const ground = labels ? palette.accent : palette.primary;
    const label = labels ? palette[labels[mode]] : palette.surface;
    if (!isRgb(ground) || !isRgb(label) || !isRgb(palette.ink) || !isRgb(palette.surface)) {
      result[mode] = null;
      continue;
    }
    const pages = [palette.surface, palette.surfaceAlt].filter(isRgb);
    const distinct = pages.every((page) => contrastRatio(ground, page) >= 3);
    const edge = distinct ? ground : deriveRuleColors({ ink: palette.ink, surface: palette.surface }).control;
    result[mode] = { ground, label, edge };
  }
  return result;
}

/**
 * The custom properties a secondary color button reads, and what each one
 * says when the palette cannot be measured: the primary action's tokens.
 */
const SECONDARY_BUTTON_PROPERTIES = Object.freeze({
  ground: Object.freeze({ property: '--color-button-secondary-rgb', fallback: 'var(--color-accent-rgb)' }),
  label: Object.freeze({ property: '--color-on-button-secondary-rgb', fallback: 'var(--color-surface-rgb)' }),
  edge: Object.freeze({ property: '--color-button-secondary-edge-rgb', fallback: 'var(--color-accent-rgb)' }),
});

/**
 * What a drawn or shadowed card (#2055) paints, per mode: its ground and its
 * muted text. The ground follows the palette, not the mode's name: where the
 * ink is darker than the page the card is the page mixed 35% into white,
 * lighter than the page; where the ink is lighter it is the band mixed 88%
 * with the ink, a lifted panel. A ground on which the ink would fall below
 * 4.5:1 is the page itself. The muted ink stands where it holds
 * LOOK_CARD_MUTED_CONTRAST on that ground, and is moved toward the ink in
 * fixed steps only where it does not, so a palette that already reads keeps
 * its colour. The panel is the brand's light step, for a style whose cards
 * are filled with it (NC Local). That step carries no text by its own rule
 * (deriveBrandSteps), so it is moved toward the page until the ink holds 7:1,
 * the brand ink 4.5:1 (links) and the accent ink 3:1 (large figures) on it.
 * A link on a card is the brand ink, moved toward the ink until it holds
 * 4.5:1. A mode whose palette lacks a color is null; the stylesheet then
 * keeps the page and the muted ink.
 *
 * @param {{ light: Record<string, number[]>, dark: Record<string, number[]> }} palettes
 * @returns {Record<'light'|'dark', { surface: number[], muted: number[], accent: number[], panel: number[], link: number[] }|null>}
 */
const LOOK_CARD_MUTED_CONTRAST = 4.6;
function lookColors(palettes) {
  const result = {};
  for (const mode of ['light', 'dark']) {
    const palette = palettes[mode] ?? {};
    const { surface, ink, inkMuted } = palette;
    if (!isRgb(surface) || !isRgb(ink) || !isRgb(inkMuted)) {
      result[mode] = null;
      continue;
    }
    const band = isRgb(palette.surfaceAlt) ? palette.surfaceAlt : surface;
    let card = relativeLuminance(ink) < relativeLuminance(surface)
      ? mixRgb(surface, [255, 255, 255], 0.65)
      : mixRgb(band, ink, 0.12);
    if (contrastRatio(ink, card) < 4.5) card = surface;
    let muted = inkMuted;
    for (let step = 1; step <= 20 && contrastRatio(muted, card) < LOOK_CARD_MUTED_CONTRAST; step += 1) {
      muted = mixRgb(inkMuted, ink, step / 20);
    }
    // The handwritten headline words (siteLook.css) are large text on the
    // page or the hero band: the mode's brand ink where it holds 3:1 on
    // both, otherwise the heading ink.
    const brand = mode === 'light' ? palette.primaryDark : palette.primary;
    const accent = isRgb(brand) && [surface, band].every((ground) => contrastRatio(brand, ground) >= 3) ? brand : ink;
    const soft = isRgb(palette.primaryLight) ? palette.primaryLight : surface;
    const inks = [[ink, 7], [palette.primary, 4.5], [palette.accent, 3]].filter(([rgb]) => isRgb(rgb));
    let panel = soft;
    for (let step = 1; step <= 20 && inks.some(([rgb, bar]) => contrastRatio(rgb, panel) < bar); step += 1) {
      panel = mixRgb(soft, surface, step / 20);
    }
    const start = isRgb(palette.primary) ? palette.primary : ink;
    let link = start;
    for (let step = 1; step <= 20 && contrastRatio(link, card) < 4.5; step += 1) link = mixRgb(start, ink, step / 20);
    result[mode] = { surface: card, muted, accent, panel, link };
  }
  return result;
}

/** The custom properties the look reads, and what each says unmeasured. */
const LOOK_PROPERTIES = Object.freeze({
  surface: Object.freeze({ property: '--look-card-surface-rgb', fallback: 'var(--color-surface-rgb)' }),
  muted: Object.freeze({ property: '--look-card-muted-rgb', fallback: 'var(--color-text-secondary-rgb)' }),
  accent: Object.freeze({ property: '--look-accent-ink-rgb', fallback: 'var(--color-text-primary-rgb)' }),
  panel: Object.freeze({ property: '--look-panel-rgb', fallback: 'var(--color-surface-alt-rgb)' }),
  link: Object.freeze({ property: '--look-card-link-rgb', fallback: 'var(--color-accent-rgb)' }),
});

/**
 * Each ticket button style's label contrast on a theme, measured in both
 * modes. The theme publish gate holds every pair at 4.5:1 for a palette
 * published since the gate, so a failure here names an older palette; the
 * editor offers that style disabled, with the reason, instead of saving it.
 * A palette that leaves either role unset in a mode cannot be measured here
 * (the page fills it from the build stylesheet), so that style is not
 * offered either: `missing` says so. Measuring the rendered stylesheet
 * instead was considered and rejected (#1619 review): every theme with a
 * preset resolves every role, a preset-less legacy document gains a preset
 * on its next Branding save, and "As now" stays available meanwhile.
 *
 * @param {object} theme config/theme
 * @returns {Record<string, { ratio: number|null, mode: string, ok: boolean, missing?: true }>}
 */
function ticketButtonContrast(theme) {
  const palettes = resolveThemePalettes(theme);
  const result = {};
  for (const style of TICKET_BUTTON_STYLES) {
    const color = TICKET_BUTTON_STYLE_COLORS[style];
    result[style] = color === 'accent-secondary' ? measureSecondaryLabel(palettes) : worstContrast(palettes, THEME_KEY_FOR_ROLE[color], THEME_KEY_FOR_ROLE[BUTTON_TEXT_COLORS_FOR[color][0]]);
  }
  return result;
}

module.exports = {
  ticketButtonContrast,
  secondaryButtonText,
  secondaryButtonColors,
  SECONDARY_BUTTON_PROPERTIES,
  lookColors,
  LOOK_PROPERTIES,
  THEME_MODES,
  THEME_MODE_POLICIES,
  DEFAULT_MODE_POLICY,
  THEME_FONT_ROLES,
  THEME_FONT_SET_IDS,
  THEME_FONT_STACKS,
  THEME_TEXTURES,
  DEFAULT_TEXTURE,
  THEME_HEADERS,
  DEFAULT_HEADER,
  resolveHeader,
  THEME_RADIUS_IDS,
  THEME_DENSITIES,
  THEME_DENSITY_STEPS,
  THEME_LOGO_SLOTS,
  THEME_MOTIF_ART_SLOTS,
  THEME_DOC_KEYS,
  THEME_HEADER_LOGOS,
  THEME_SECTION_BANDS,
  THEME_IMAGE_TREATMENTS,
  THEME_AVATAR_STYLES,
  THEME_LOOK_SWITCHES,
  THEME_SITE_STYLE_FIELDS,
  resolveSiteStyle,
  THEME_ACCENT_WORDS_MAX,
  THEME_HERO_LOGOS,
  THEME_HERO_LAYOUTS,
  THEME_PHONE_HEADERS,
  THEME_HOME_LOOKS,
  THEME_LOGO_ALT_MAX,
  resolveHeaderLogo,
  resolveFooterLogo,
  THEME_NAV_PLACEMENTS,
  DEFAULT_NAV_PLACEMENT,
  THEME_COLOR_KEYS,
  THEME_COLOR_KEY_ALIASES,
  THEME_COLOR_PROPERTIES,
  THEME_PROPERTY_COLOR_KEYS,
  canonicalColorKey,
  configuredThemeColor,
  overrideTokenKey,
  THEME_PRESET_IDS,
  recommendedConfiguration,
  DEFAULT_PRESET_ID,
  THEME_MOTIF_SET_IDS,
  PRESETS,
  ADMIN_TOKEN_SET,
  getPreset,
  registerPresetRemaps,
  presetRemapsLoaded,
  themePresetId,
  resolveOptionPicks,
  pickedChoices,
  resolveFontRoles,
  fontStackWithFallback,
  resolveComponentFonts,
  resolvePresetTokens,
  resolveShape,
  resolveNavPlacement,
  resolveMotifSet,
  resolveThemePalettes,
  resolveLegacyColors,
  THEME_CONTRAST_PAIRS,
  findThemeContrastFailures,
  ADMIN_SCHEME_IDS,
  DEFAULT_ADMIN_SCHEME,
  ADMIN_SCHEME_TOKENS,
  deriveAdminScheme,
  resolveAdminScheme,
  hexToRgb,
  rgbToHex,
  BRAND_EMPHASIS_STEP,
  BRAND_SOFT_STEP,
  BRAND_MIN_CONTRAST,
  BRAND_MIN_CONTRAST_UI,
  stepToContrast,
  deriveBrandSteps,
  BRAND_STEP_KEYS,
  withBrandSteps,
  DARK_GROUND_RGB,
  DARK_MIN_CONTRAST,
  DARK_MIN_CONTRAST_UI,
  RULE_INK_SHARE,
  isRgb,
  clampChannel,
  relativeLuminance,
  contrastRatio,
  mixRgb,
  liftToContrast,
  deriveDarkColors,
  deriveRuleColors,
  deriveMoreContrastColors,
  resolveMode,
};
