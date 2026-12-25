'use strict';

/**
 * The token generator (design brief 2026-08-27, §3.5 and §3.6).
 *
 * Reads the JSON under `design/tokens/` — the one source of truth for the
 * design system — and writes the CSS custom properties that
 * `apps/web/src/generated/theme.css` carries. `scripts/lib/emit.cjs` calls
 * `buildTokenCss()`; nothing else in the repo mints a token.
 *
 * The chain this sits in (brief §3.6):
 *
 *   design/tokens/*.json
 *      → scripts/lib/tokens.cjs        (this file)
 *      → config/theme                  (Firestore: preset, palette, fonts,
 *                                       options, overrides, motif set, mode)
 *      → generated/theme.css           (build-time custom properties)
 *      → <style id="event-theme-runtime">   (runtime override)
 *      → data-theme + data-mode + data-motif-set on <html>
 *      → tailwind.config.js maps utilities to var(--…)
 *
 * Three rules bind every value this file writes:
 *
 *   1. Colors stay space-separated RGB triples, so Tailwind's
 *      `rgb(var(--…-rgb) / <alpha-value>)` utilities keep their opacity
 *      modifiers working (ADR 0001, decision 10).
 *   2. No hex literal appears in this source. `scripts/**` is not on the
 *      hex allowlist, so every channel arrives as a number — from
 *      the token JSON (data, not linted source) or from `config/theme`.
 *   3. Every resolution of `config/theme` down to a palette, a type map, or
 *      an option pick runs through `packages/shared/src/theme.cjs`. That is
 *      the ONE resolver (brief §5.2), shared with the browser runtime and
 *      the publish path.
 *
 * WHICH FONTS SHIP: every bundled set, plus the two fixed admin faces. An
 * `@font-face` block is lazy, so declaring a family nothing renders costs
 * bytes and not a request — and the type map is live, so any set can become
 * the one a page renders without a rebuild. Declaring less means a live
 * switch silently falls back. The reasoning is in
 * `docs/interface-guidelines.md`, Typography.
 */

const fs = require('node:fs');
const path = require('node:path');

const {
  THEME_FONT_ROLES,
  THEME_MODES,
  THEME_MODE_POLICIES,
  THEME_DENSITY_STEPS,
  DEFAULT_MODE_POLICY,
  DEFAULT_PRESET_ID,
  deriveRuleColors,
  deriveMoreContrastColors,
  getPreset,
  themePresetId,
  resolveAdminScheme,
  resolveComponentFonts,
  resolveFontRoles,
  fontStackWithFallback,
  resolveMotifSet,
  resolvePresetTokens,
  resolveShape,
  resolveThemePalettes,
  secondaryButtonColors,
  SECONDARY_BUTTON_PROPERTIES,
  lookColors,
  LOOK_PROPERTIES,
  isRgb,
} = require('./shared-theme.cjs');
const { siteLookInUse } = require('../../packages/shared/src/themeAppearance.cjs');
const { FONT_SETS, RADIUS_SCALES } = require('./theme.cjs');
const { appendFontFallbacks } = require('./font-fallbacks.cjs');

const TOKENS_DIR = path.resolve(__dirname, '..', '..', 'design', 'tokens');

/** The five token files, in tier order. */
const TOKEN_FILES = Object.freeze({
  primitives: 'primitives.json',
  semantic: 'semantic.json',
  components: 'components.json',
  motifs: 'motifs.json',
  admin: 'admin.json',
});

/** Tier 1 property prefix (brief §3.1: `--er-<family>-<step>`). */
const PRIMITIVE_PREFIX = '--er';


/**
 * Read the token JSON. A file that is missing or unparseable fails the
 * build by name (brief §3.5) rather than producing a stylesheet with a
 * silently empty tier.
 *
 * @param {string} [dir] token directory, for tests
 * @returns {{ primitives: object, semantic: object, components: object,
 *             motifs: object, admin: object }}
 */
function loadTokens(dir = TOKENS_DIR) {
  const loaded = {};
  for (const [key, file] of Object.entries(TOKEN_FILES)) {
    const target = path.join(dir, file);
    let raw;
    try {
      raw = fs.readFileSync(target, 'utf8');
    } catch (err) {
      throw new Error(`design token file ${file} could not be read: ${err.message}`);
    }
    try {
      loaded[key] = JSON.parse(raw);
    } catch (err) {
      throw new Error(`design token file ${file} is not valid JSON: ${err.message}`);
    }
  }
  return loaded;
}

/** A `$`-prefixed key is a note for a human reader, never a token. */
function tokenEntries(obj) {
  return Object.entries(obj || {}).filter(([key]) => !key.startsWith('$'));
}

/** @param {readonly number[]} rgb @returns {string} `r g b` */
function triple(rgb) {
  return rgb.join(' ');
}

/**
 * @param {object} primitives primitives.json
 * @param {string} ref `family.step`
 * @returns {number[]|null}
 */
function primitiveColor(primitives, ref) {
  const [family, step] = String(ref).split('.');
  const rgb = primitives?.color?.[family]?.[step];
  return isRgb(rgb) ? rgb : null;
}

/**
 * Resolve every tier 2 and tier 3 color token, for both modes, from one
 * pair of palettes.
 *
 * @param {{ light: Record<string, number[]>, dark: Record<string, number[]> }} palettes
 * @param {object} tokens loadTokens() result
 * @returns {{ names: string[], values: Record<string, Record<string, string>> }}
 *   `values[mode][token]` is the CSS value to write.
 */
function colorTokensFromPalettes(palettes, tokens) {
  const rules = {};
  for (const mode of THEME_MODES) {
    const { ink, surface } = palettes[mode];
    rules[mode] = isRgb(ink) && isRgb(surface) ? deriveRuleColors({ ink, surface }) : {};
  }

  const secondaryButton = secondaryButtonColors(palettes);
  const look = lookColors(palettes);
  const names = [];
  const values = { light: {}, dark: {} };
  const emitted = new Set();

  const record = (name, perMode) => {
    names.push(name);
    emitted.add(name);
    for (const mode of THEME_MODES) values[mode][name] = perMode[mode];
  };

  for (const [name, spec] of tokenEntries(tokens.semantic.color)) {
    if (spec.themeKey) {
      if (!isRgb(palettes.light[spec.themeKey]) || !isRgb(palettes.dark[spec.themeKey])) continue;
      record(name, {
        light: triple(palettes.light[spec.themeKey]),
        dark: triple(palettes.dark[spec.themeKey]),
      });
    } else if (spec.rule) {
      if (!isRgb(rules.light[spec.rule]) || !isRgb(rules.dark[spec.rule])) continue;
      record(name, { light: triple(rules.light[spec.rule]), dark: triple(rules.dark[spec.rule]) });
    } else if (spec.secondaryButton) {
      // A palette that cannot be measured draws the primary action
      // (SECONDARY_BUTTON_PROPERTIES fallbacks). A document with no colors
      // writes none, and the utilities' own fallbacks draw the same.
      if (!THEME_MODES.some((mode) => Object.keys(palettes[mode] ?? {}).length > 0)) continue;
      const { fallback } = SECONDARY_BUTTON_PROPERTIES[spec.secondaryButton];
      const value = (mode) => (secondaryButton[mode] ? triple(secondaryButton[mode][spec.secondaryButton]) : fallback);
      record(name, { light: value('light'), dark: value('dark') });
    } else if (spec.look) {
      // The look's measured colours: the card's ground and muted text and
      // the handwritten headline ink (lookColors). A document with no
      // colors writes none, and the look stylesheet keeps its fallbacks.
      if (!THEME_MODES.some((mode) => Object.keys(palettes[mode] ?? {}).length > 0)) continue;
      const { fallback } = LOOK_PROPERTIES[spec.look];
      const value = (mode) => (look[mode] ? triple(look[mode][spec.look]) : fallback);
      record(name, { light: value('light'), dark: value('dark') });
    } else if (spec.alias) {
      if (!emitted.has(spec.alias)) continue;
      record(name, { light: `var(${spec.alias})`, dark: `var(${spec.alias})` });
    } else if (spec.primitive) {
      const rgb = primitiveColor(tokens.primitives, spec.primitive);
      if (!rgb) continue;
      record(name, { light: triple(rgb), dark: triple(rgb) });
    }
  }

  // Tier 3 colors are contracts over tier 2, so they ride in the mode
  // blocks too. A component that reads one gets the mode's value without
  // knowing the mode exists (brief §3.1).
  for (const [, contract] of tokenEntries(tokens.components)) {
    for (const [name, target] of tokenEntries(contract)) {
      if (!name.endsWith('-rgb')) continue;
      if (!emitted.has(target)) continue;
      record(name, { light: `var(${target})`, dark: `var(${target})` });
    }
  }

  return { names, values };
}

/**
 * The color tokens for one `config/theme` document — its preset, its stored
 * palette, and its per-mode overrides, resolved through the shared resolver.
 *
 * @param {object} theme config/theme
 * @param {object} tokens loadTokens() result
 */
function resolveColorTokens(theme, tokens) {
  const colors = colorTokensFromPalettes(resolveThemePalettes(theme), tokens);
  // A style's remap of a tier 3 colour replaces its alias in the mode
  // blocks. Written on :root, it lost to them (#2080).
  for (const [name, value] of Object.entries(resolvePresetTokens(theme))) {
    if (!isColorToken(name) || !colors.names.includes(name)) continue;
    for (const mode of THEME_MODES) colors.values[mode][name] = value;
  }
  return colors;
}

/** A colour token: its value is an RGB triple or an alias of one, set per mode. */
function isColorToken(name) {
  return name.endsWith('-rgb');
}

/**
 * The `admin-*` color tokens, per mode (admin story part 6).
 *
 * @param {object} theme config/theme
 * @param {object} tokens loadTokens() result
 * @returns {{ names: string[], values: Record<string, Record<string, string>> }}
 */
function resolveAdminTokens(theme, tokens) {
  const admin = tokens.admin;
  const names = [];
  const values = { light: {}, dark: {} };

  for (const [name, spec] of tokenEntries(admin.colors)) {
    if (!isRgb(spec.light) || !isRgb(spec.dark)) continue;
    names.push(name);
    values.light[name] = triple(spec.light);
    values.dark[name] = triple(spec.dark);
  }

  for (const [name, target] of tokenEntries(admin.components)) {
    names.push(name);
    for (const mode of THEME_MODES) values[mode][name] = `var(${target})`;
  }

  // The floating-layer shadow differs by mode, so it rides the mode blocks.
  for (const [name, spec] of tokenEntries(admin.shadows)) {
    names.push(name);
    for (const mode of THEME_MODES) values[mode][name] = spec[mode];
  }

  // The event's colours reach the admin (desk amendment): the rail and the
  // action family are rewritten per mode from the resolved brand colour, or
  // from the house scheme the document names. A document that resolves no
  // seed leaves the authored navy above in force.
  for (const mode of THEME_MODES) {
    for (const [name, rgb] of Object.entries(resolveAdminScheme(theme, mode).tokens)) {
      if (names.includes(name)) values[mode][name] = triple(rgb);
    }
  }

  return { names, values };
}

/**
 * The `state` family, per mode (expansion record §2.1).
 *
 * A state tint is ink mixed into the ground a control already sits on, at a
 * fixed share, so one rule paints hover on the surface, on the alternate
 * surface, and on a filled ground alike. The share is the only part that
 * changes with the mode: the same amount of ink reads as a smaller step on
 * a dark ground than on a light one, so the dark share is the higher of the
 * pair.
 *
 * These are scalars, not colours, so they carry no `-rgb` suffix and they
 * take no place in the palette blocks. They are still mode-scoped, which is
 * why they get their own pair of blocks rather than a line in `:root`.
 *
 * @param {object} tokens loadTokens() result
 * @returns {{ names: string[], values: Record<string, Record<string, string>> }}
 */
function resolveStateTokens(tokens) {
  const names = [];
  const values = { light: {}, dark: {} };
  for (const [step, spec] of tokenEntries(tokens.semantic.state)) {
    const name = `--state-${step}`;
    names.push(name);
    for (const mode of THEME_MODES) values[mode][name] = spec[mode];
  }
  return { names, values };
}

/**
 * The font stacks each role resolves to, and the faces those stacks need.
 *
 * A role nothing names is NOT resolved here. It falls through to the alias
 * list in `semantic.json` instead — `--font-data` follows `--font-body`,
 * `--font-mono` follows `--font-data` — so a deployment made before the data
 * and mono roles existed still resolves every role.
 *
 * @param {object} theme
 * @returns {{ stacks: Record<string, string>,
 *             componentStacks: Record<string, string>,
 *             faces: Array<{family: string, file: string, weight: string}> }}
 */
function resolveFonts(theme) {
  const stacks = {};
  const componentStacks = {};
  const faces = [];
  const seenFiles = new Set();

  const take = (setId) => {
    const set = FONT_SETS[setId];
    if (!set) return null;
    for (const face of set.faces || []) {
      if (seenFiles.has(face.file)) continue;
      seenFiles.add(face.file);
      faces.push({ family: set.family, file: face.file, weight: face.weight });
    }
    return fontStackWithFallback(setId, set.stack);
  };

  const roles = resolveFontRoles(theme);
  for (const role of THEME_FONT_ROLES) {
    if (!roles[role]) continue;
    const stack = take(roles[role]);
    if (stack) stacks[role] = stack;
  }

  for (const [name, setId] of Object.entries(resolveComponentFonts(theme))) {
    const stack = take(setId);
    if (stack) componentStacks[name] = stack;
  }

  return { stacks, componentStacks, faces };
}

/**
 * Every bundled face a running deployment can reach.
 *
 * The union of `FONT_SETS`, because `buildRuntimeThemeCss` can resolve a
 * role to any of them — through a published preset change, a picked
 * heading-face option, a `config/theme.fonts` role named outright, or the
 * admin's live theme preview. A declaration is lazy, so the browser fetches
 * only the families a rendered element actually resolves to; what this list
 * decides is which families CAN be resolved at all, not what downloads.
 *
 * @returns {Array<{family: string, file: string, weight: string}>}
 */
function resolveSelectableFaces() {
  const faces = [];
  const seenFiles = new Set();
  for (const set of Object.values(FONT_SETS)) {
    for (const face of set.faces || []) {
      if (seenFiles.has(face.file)) continue;
      seenFiles.add(face.file);
      faces.push({ family: set.family, file: face.file, weight: face.weight });
    }
  }
  return faces;
}

/**
 * The two fixed admin faces. They ship on every deployment, whatever preset
 * the client runs, because `--admin-font-*` is never writable from
 * `config/theme` (admin story part 6g).
 *
 * @param {object} tokens loadTokens() result
 * @returns {{ stacks: Record<string, string>,
 *             faces: Array<{family: string, file: string, weight: string}> }}
 */
function resolveAdminFonts(tokens) {
  const stacks = {};
  const faces = [];
  for (const [name, setId] of tokenEntries(tokens.admin.fonts)) {
    const set = FONT_SETS[setId];
    if (!set) continue;
    stacks[name] = fontStackWithFallback(setId, set.stack);
    for (const face of set.faces || []) {
      faces.push({ family: set.family, file: face.file, weight: face.weight });
    }
  }
  return { stacks, faces };
}

/** The mode policy this document asks for (brief §3.3). */
function modePolicy(theme) {
  return THEME_MODE_POLICIES.includes(theme?.mode) ? theme.mode : DEFAULT_MODE_POLICY;
}

/**
 * One motif set's slot values (brief §3.8). A slot the set leaves empty
 * resolves to `none`; its display rule removes the decorative element.
 *
 * @param {object} motifs motifs.json
 * @param {string} setId
 * @returns {Array<[string, string]>} property, value
 */
function motifSlotValues(motifs, setId) {
  const set = motifs.sets?.[setId];
  const lines = [['--motif-set', setId]];
  for (const slot of motifs.slots || []) {
    const asset = set?.slots?.[slot];
    lines.push([
      `--motif-${slot}`,
      asset && set.assetDir ? `url('/motifs/${set.assetDir}/${asset}')` : 'none',
    ]);
  }
  return lines;
}

const MOTIFS_DIR = path.resolve(__dirname, '..', '..', 'apps', 'web', 'public', 'motifs');

/** One wait drawing as a data URI, so a stalled load never has to fetch it. */
function inlineSvg(assetDir, file) {
  let svg = fs.readFileSync(path.join(MOTIFS_DIR, assetDir, file), 'utf8');
  // Removing one comment can join the text around it into another.
  for (let previous; previous !== svg;) {
    previous = svg;
    svg = svg.replace(/<!--[\s\S]*?-->/g, '');
  }
  svg = svg
    .replace(/\s+/g, ' ')
    .replace(/> </g, '><')
    .trim()
    .replace(/"/g, "'")
    .replace(/[%#<>{}]/g, encodeURIComponent);
  return `url("data:image/svg+xml,${svg}")`;
}

/**
 * The held-up figure's values (motifs.json $wait-note). A set without a wait
 * drawing shows the ampersand, so the drawn layers leave the layout. Only the
 * [data-motif-set] blocks carry them, so no drawing is inlined twice: the
 * figure first shows a second into a wait, after the runtime has written the
 * attribute, and without one the CSS fallbacks show the ampersand.
 *
 * Only the site's own set is inline. A site that picks another set after its
 * build reads that drawing from its file until the next build, so the first
 * stylesheet does not hold three drawings that no reader of the site sees.
 */
function waitFigureValues(set, inline) {
  const wait = set?.wait;
  if (!wait) {
    return [
      ['--motif-wait-glyph', 'inline-block'],
      ['--motif-wait-drawn', 'none'],
    ];
  }
  const drawing = (file) => (inline ? inlineSvg(set.assetDir, file) : `url('/motifs/${set.assetDir}/${file}')`);
  return [
    ['--motif-wait-glyph', 'none'],
    ['--motif-wait-drawn', 'block'],
    ['--motif-wait-body', drawing(wait.body)],
    ['--motif-wait-part', drawing(wait.part)],
    ['--motif-wait-pivot', wait.pivot],
    ['--motif-wait-swing', wait.swing],
  ];
}

/**
 * The nameplate mark's tail layer (motifs.json $nameplate-tail-note). A set
 * without one hides the layer, so its mark is the one-file drawing.
 */
function nameplateTailValues(set) {
  const tail = set?.nameplateTail;
  if (!tail) return [['--motif-nameplate-tail-display', 'none']];
  return [
    ['--motif-nameplate-tail-display', 'block'],
    ['--motif-nameplate-tail', `url('/motifs/${set.assetDir}/${tail.part}')`],
    ['--motif-nameplate-tail-pivot', tail.pivot],
    ['--motif-nameplate-tail-swing', tail.swing],
  ];
}

/**
 * The `:root` block: every token that does not change with the mode.
 *
 * @param {object} theme
 * @param {object} tokens
 * @returns {string[]} CSS lines
 */
function rootBlock(theme, tokens) {
  const lines = [];
  const push = (name, value) => lines.push(`  ${name}: ${value};`);
  const group = (comment) => {
    if (lines.length > 0) lines.push('');
    lines.push(`  /* ${comment} */`);
  };

  group('Tier 1 — primitives (brief §3.1). Raw values. Tier 2 reads these.');
  for (const [family, steps] of tokenEntries(tokens.primitives.color)) {
    for (const [step, rgb] of tokenEntries(steps)) {
      if (isRgb(rgb)) push(`${PRIMITIVE_PREFIX}-${family}-${step}`, triple(rgb));
    }
  }
  for (const [family, steps] of tokenEntries(tokens.primitives.scalar)) {
    for (const [step, value] of tokenEntries(steps)) {
      push(`${PRIMITIVE_PREFIX}-${family}-${step}`, value);
    }
  }

  group('Tier 2 — fluid type scale (brief §3.7). Eight steps, size + line height + tracking.');
  for (const [step, spec] of tokenEntries(tokens.semantic.text)) {
    push(`--text-${step}`, spec.size);
    push(`--text-${step}-leading`, spec.leading);
    push(`--text-${step}-tracking`, spec.tracking);
  }

  group('Tier 2 — spacing scale (brief §3.7).');
  for (const [step, value] of tokenEntries(tokens.semantic.space)) push(`--space-${step}`, value);

  group(
    'Tier 2 — the stage. Every page is built on it: the stage is the frame ' +
    'the header, the grid, the directories, the wall, the footer and the ' +
    'running text run to. The page contract below is what a style retunes.',
  );
  for (const [step, value] of tokenEntries(tokens.semantic.stage)) push(`--stage-${step}`, value);

  group('Tier 2 — rule widths (brief §3.7). The matching colors are mode-scoped below.');
  for (const [weight, spec] of tokenEntries(tokens.semantic.rule)) {
    push(`--rule-${weight}-width`, spec.width);
  }

  group(
    'Tier 2 — the focus ring (expansion record §2.1). Its own family, not a ' +
    'rule weight: a rule is structure a reader passes over, and a ring is the ' +
    'answer to "where am I".',
  );
  for (const [step, value] of tokenEntries(tokens.semantic.focus)) push(`--focus-${step}`, value);

  const presetId = themePresetId(theme);
  const preset = getPreset(presetId);
  const { stacks, componentStacks } = resolveFonts(theme);
  group(
    'Tier 2 — font roles (brief §3.2). The active preset\'s type map, then its ' +
    'picked heading-face option, then any role config/theme.fonts names ' +
    'outright — all resolved to a bundled set id (ADR 0001, decision 10).' +
    (preset ? ` Preset: ${preset.id}.` : ' No preset: config/theme.fonts only.'),
  );
  for (const role of THEME_FONT_ROLES) {
    if (stacks[role]) push(`--font-${role}`, stacks[role]);
  }
  for (const [name, value] of tokenEntries(tokens.semantic.font)) {
    const role = name.replace(/^--font-/, '');
    if (stacks[role]) continue;
    push(name, value);
  }

  const shape = resolveShape(theme);
  const radius = RADIUS_SCALES[shape.radius] || RADIUS_SCALES.soft;
  group(
    `Tier 2 — radius scale: '${shape.radius}'. ` +
    "('sharp' → 0 / 2px, 'small' → 2px / 4px, 'soft' → 8px / 16px, 'round' → 16px / 28px.)",
  );
  push('--radius-base', radius.base);
  push('--radius-large', radius.large);

  group(
    "Tier 2 — texture treatment: config/theme.texture = 'flat' | 'paper'. " +
    'Flat is the base; a texture is a theme opt-in, painted by the ' +
    '.page-surface layer in index.css.',
  );
  push('--texture', shape.texture);

  group(
    "Tier 2 — density: 'tight' | 'comfortable' | 'loose' (brief §4). The preset " +
    'states its own; a page may still set its own layout density in PR3. ' +
    '--density is the word, for anything that has to name the step; ' +
    '--density-step is what it is worth, so the public devices in index.css ' +
    'can multiply their own spacing by it. The admin never reads either.',
  );
  push('--density', shape.density);
  push('--density-step', THEME_DENSITY_STEPS[shape.density] || THEME_DENSITY_STEPS.comfortable);

  group('Tier 2 — motion (brief §2.2). Functional 120–200ms; one signature under 600ms.');
  for (const [step, value] of tokenEntries(tokens.semantic.motion)) push(`--motion-${step}`, value);

  group('Tier 2 — named weights, so a component never writes a raw number.');
  for (const [step, value] of tokenEntries(tokens.semantic.weight)) push(`--weight-${step}`, value);

  const activeSet = resolveMotifSet(theme);
  group(
    `Motif layer (brief §3.8) — the active set, '${activeSet}', as the ` +
    'attribute-free baseline. The [data-motif-set] blocks below carry every set.',
  );
  for (const [name, value] of motifSlotValues(tokens.motifs, activeSet)) push(name, value);

  for (const [component, contract] of tokenEntries(tokens.components)) {
    // `initial` is a property nobody set, so there is nothing to write.
    const nonColor = tokenEntries(contract).filter(([name, value]) => !name.endsWith('-rgb') && value !== 'initial');
    if (nonColor.length === 0) continue;
    group(`Tier 3 — ${component} contract (brief §3.1).`);
    for (const [name, value] of nonColor) push(name, value);
  }

  const presetTokens = resolvePresetTokens(theme);
  if (Object.keys(presetTokens).length > 0 || Object.keys(componentStacks).length > 0) {
    group(
      `Preset remaps — ${preset ? preset.id : 'none'} and its picked options. ` +
      'An option remaps existing tier 2 and tier 3 tokens and never adds a ' +
      'property name (brief §3.4), so every name here is declared above.',
    );
    // Colour remaps ride in the mode blocks (resolveColorTokens).
    for (const [name, value] of Object.entries(presetTokens)) if (!isColorToken(name)) push(name, value);
    for (const [name, value] of Object.entries(componentStacks)) push(name, value);
  }

  const adminFonts = resolveAdminFonts(tokens);
  group(
    'Admin identity — fixed type and shape (admin story part 6g). Never ' +
    'writable from config/theme: the pairing is the identity.',
  );
  for (const [name, value] of Object.entries(adminFonts.stacks)) push(name, value);
  for (const [name, value] of tokenEntries(tokens.admin.scalars)) push(name, value);

  return lines;
}

/**
 * A block's selector list.
 *
 * Every palette block matches TWO ways: on `:root`, which is what a whole
 * page renders from, and on any element carrying the same attributes, which
 * is what the admin's live-preview frame renders from (brief §5.2 — the
 * client's design is contained inside the frame, and the room around it
 * never adopts it). A scoped element's own declarations beat the values it
 * inherits from `:root`, so the frame gets the whole set — the tier-2
 * aliases and the tier-3 contracts included — with no second resolver and
 * no duplicated token list.
 *
 * The `admin-*` blocks deliberately do NOT get this treatment: the admin
 * never renders inside the frame, and keeping them root-only keeps "emitted
 * once per mode" exactly as narrow as it reads.
 *
 * @param {string} attributes e.g. "[data-mode='dark']"
 * @returns {string}
 */
function scopedSelector(attributes) {
  return `:root${attributes},\n${attributes}`;
}

/**
 * A mode block's selector: the inverse band, then the scoped pair.
 *
 * An element with `.tone-band` (shared/themeAppearance THEME_SECTION_BANDS)
 * takes the OTHER mode's block: on a dark page it carries the light
 * palette, on a light page the dark one. So every pair inside a band is a
 * pair the other mode already passes, and a band needs no colour of its
 * own. The band selector mirrors the root one, `:root[data-theme]` included,
 * so a preset's band outranks the base band the way its page block
 * outranks the base page block.
 *
 * @param {string} attributes e.g. "[data-theme='civic'][data-mode='light']"
 * @returns {string}
 */
function modeSelector(attributes) {
  const inverse = attributes.replace(/data-mode='(light|dark)'/, (match, mode) =>
    `data-mode='${mode === 'light' ? 'dark' : 'light'}'`);
  return `:root${inverse} .tone-band,\n${scopedSelector(attributes)}`;
}

/**
 * One mode's selectors, for the plain attribute and for the active style.
 *
 * The runtime stylesheet and the admin's preview frame can carry another
 * style's `[data-theme][data-mode]` rules, so the active style keeps its own
 * selectors at that weight. Its values are this deployment's resolved ones,
 * the same as the plain block's, so one rule states them once.
 *
 * @param {'light' | 'dark'} mode
 * @param {string | null} activePreset
 * @returns {string}
 */
function paletteSelector(mode, activePreset) {
  const plain = modeSelector(`[data-mode='${mode}']`);
  return activePreset
    ? `${plain},\n${modeSelector(`[data-theme='${activePreset}'][data-mode='${mode}']`)}`
    : plain;
}

/**
 * One block of custom properties.
 *
 * @param {string} selector
 * @param {string[]} names token order
 * @param {Record<string, string>} values
 * @param {string} comment
 * @returns {string[]} CSS lines
 */
function colorBlock(selector, names, values, comment) {
  const lines = [`/* ${comment} */`, `${selector} {`];
  for (const name of names) lines.push(`  ${name}: ${values[name]};`);
  lines.push('}');
  return lines;
}

/**
 * The first-paint dark block a non-light deployment needs, for one token set.
 *
 * The attribute-free baseline carries the LIGHT values, because that is what
 * a light deployment renders and what an unstyled page should fall back to.
 * On a dark or system deployment that baseline is wrong for the moment
 * between first paint and the runtime writing `data-mode`, and the reader
 * sees a flash of the other mode. So the dark values are repeated under
 * `:root:not([data-mode])`, which stops matching the instant the attribute
 * lands.
 *
 * Every token set that has a light baseline needs this — the palette and the
 * admin set alike. The admin ships on the same page as the public tokens and
 * paints the same first frame; leaving it out meant an admin on a dark
 * deployment flashed the light room before React mounted.
 *
 * @param {string} policy the mode policy (`light` | `dark` | `system`)
 * @param {string[]} names token order
 * @param {Record<string, string>} dark the dark values
 * @param {string} comment
 * @returns {string[]} CSS lines, empty under the `light` policy
 */
function firstPaintDarkBlock(policy, names, dark, comment, selector = ':root:not([data-mode])') {
  if (policy === 'dark') {
    return ['', ...colorBlock(selector, names, dark, comment)];
  }
  if (policy === 'system') {
    return [
      '',
      `/* ${comment} */`,
      '@media (prefers-color-scheme: dark) {',
      ...colorBlock(selector, names, dark, 'Dark until data-mode lands.')
        .map((line) => `  ${line}`),
      '}',
    ];
  }
  return [];
}

const MORE_CONTRAST_PROPS = {
  secondary: '--color-text-secondary-rgb',
  hairline: '--rule-hairline-rgb',
  strong: '--rule-strong-rgb',
  nameplate: '--rule-nameplate-rgb',
  control: '--color-border-control-rgb',
};

function moreContrastValues(palette) {
  return Object.fromEntries(Object.entries(deriveMoreContrastColors(palette))
    .map(([name, rgb]) => [MORE_CONTRAST_PROPS[name], triple(rgb)]));
}

/** The preference belongs to public pages and their framed previews. */
function moreContrastBlock(selector, palette) {
  const values = moreContrastValues(palette);
  const publicSelector = selector.split(',\n').map((part) => `${part}:not(:has(.admin-room))`).join(',\n');
  return colorBlock(publicSelector, Object.keys(values), values, 'More contrast for public reading.');
}

/**
 * The print palette: the light edition, whatever mode the screen is in.
 *
 * Paper has no backlight and no dark mode. A reader who prints the schedule
 * handout (`components/SchedulePrint.jsx`, the `@media print` block in
 * `apps/web/src/components/schedulePrint.css`) from a dark screen should get the light
 * edition, not dark ink boxes on a white sheet. The print rules name the
 * rule and ink tokens and nothing else, so re-pointing those tokens at the
 * light values is the whole fix — no print rule has to know about modes.
 *
 * The selector list names every block that can be carrying dark values:
 *
 *   html:root                                   the attribute-free baseline.
 *   html:root:not([data-mode])                  the first-paint dark block,
 *                                               named only on the policies
 *                                               that emit one, so a light
 *                                               deployment's stylesheet stays
 *                                               free of the selector.
 *   html:root[data-mode='dark']                 the generated mode block.
 *   html:root[data-theme][data-mode='dark']     every generated (preset,
 *                                               mode) block, and the same
 *                                               selector buildRuntimeThemeCss
 *                                               writes into
 *                                               <style id="event-theme-runtime">.
 *
 * Each one leads with the `html` type selector, which is what puts this
 * block above its screen twin. Document order could not do it: the runtime
 * <style> element is appended AFTER the generated stylesheet, so at equal
 * specificity the runtime's dark values would win even inside print media.
 *
 * That last point is also why this block is only the no-JavaScript FALLBACK.
 * The values here are frozen at build time; a running page's live palette is
 * printed by the `@media print` block `buildRuntimeThemeCss` writes, which
 * names this same selector list and, being appended later, wins on document
 * order.
 *
 * The admin set stays out. The admin is a screen tool, its own tokens are
 * emitted once per mode (admin story part 6), and nothing in `@media print`
 * reads them.
 *
 * @param {string} policy the mode policy (`light` | `dark` | `system`)
 * @param {string[]} names the tokens paper needs restated, in token order
 * @param {Record<string, string>} light the light values
 * @returns {string[]} CSS lines
 */
function printPaletteBlock(policy, names, light) {
  const selectors = [
    'html:root',
    ...(policy === 'light' ? [] : ['html:root:not([data-mode])']),
    "html:root[data-mode='dark']",
    "html:root[data-theme][data-mode='dark']",
    // An inverse band on a light page carries the dark palette on screen;
    // on paper it prints the light edition like everything else.
    'html:root[data-mode] .tone-band',
    'html:root[data-theme][data-mode] .tone-band',
  ];
  return [
    '',
    '/* Print palette (brief §2.1, §3.3). Paper has no dark mode: a reader who',
    '   prints from a dark screen gets the light edition. Every print rule reads',
    '   these tokens, so re-pointing them here is the whole switch. */',
    '@media print {',
    ...colorBlock(selectors.join(',\n  '), names, light, 'The light edition, whatever the screen is in.')
      .map((line) => `  ${line}`),
    '}',
  ];
}

/**
 * Every custom property `config/theme` resolves to, as CSS text.
 *
 * The color blocks follow brief §3.3 with one addition: an attribute-free
 * `:root` baseline carrying the light values. Without it a page would
 * paint unstyled until JavaScript wrote `data-mode`. The baseline is the
 * light palette; `:root[data-mode='light']` repeats it so the two blocks
 * stay symmetrical and the dark-mode completeness test (brief §8.2) can
 * compare them; `:root[data-mode='dark']` carries the dark palette.
 *
 * A deployment whose mode policy is not `light` also gets a first-paint
 * block scoped to `:root:not([data-mode])`, so the ground is right before
 * the runtime writes the attribute. Once the attribute lands the block
 * stops matching.
 *
 * On top of that, the active preset's (preset, mode) selectors join the two
 * mode blocks (brief §3.4), and PR2 emits one block per motif set (brief §3.8), and the `admin-*` set once per mode
 * — never once per (theme, mode) pair, which is the mechanical statement of
 * "the admin ignores data-theme" (brief §8.2).
 *
 * @param {object} theme config/theme
 * @param {{ tokensDir?: string }} [options]
 * @returns {string}
 */
function buildTokenCss(theme, { tokensDir } = {}) {
  const tokens = loadTokens(tokensDir);
  const colors = resolveColorTokens(theme, tokens);
  // Only the look stylesheet reads the look's measured colours, and a site
  // that keeps the plain look never downloads it. A site that turns a look
  // on before its next build gets them from the runtime stylesheet.
  const names = siteLookInUse(theme)
    ? colors.names
    : colors.names.filter((name) => !tokens.semantic.color[name]?.look);
  const { values } = colors;
  const policy = modePolicy(theme);
  const activePreset = themePresetId(theme);

  const lines = [];
  lines.push(':root {');
  lines.push(...rootBlock(theme, tokens));
  lines.push('}');

  // The boot screen in apps/web/index.html paints system colors with
  // `color-scheme: light dark`, so it follows the device. A fixed policy
  // gives it the site's scheme instead; :root outranks the inline rule.
  if (policy !== 'system') {
    lines.push('', `/* config/theme.mode is '${policy}', so the boot screen is ${policy} too. */`);
    lines.push(`:root #app-boot { color-scheme: ${policy}; }`);
  }

  // Admin scalars that change with the pointer: 36px controls with a mouse,
  // 44px wherever touch is available, even when a trackpad is the primary
  // pointer, and on any phone-width screen (design/tokens/admin.json, coarse).
  const coarse = tokenEntries(tokens.admin.coarse);
  if (coarse.length > 0) {
    lines.push('', '@media (any-pointer: coarse), (max-width: 639px) {', '  :root {');
    for (const [name, value] of coarse) lines.push(`    ${name}: ${value};`);
    lines.push('  }', '}');
  }

  if (names.length > 0) {
    lines.push('');
    lines.push(
      ...colorBlock(
        ':root',
        names,
        values.light,
        'Light palette, attribute-free baseline — what first paint renders before ' +
        'the runtime writes data-mode.',
      ),
    );
    lines.push('');
    lines.push(
      ...colorBlock(
        paletteSelector('light', activePreset),
        names,
        values.light,
        'Light palette (brief §3.3). Every color token is defined in both mode blocks.',
      ),
    );
    lines.push('');
    lines.push(
      ...colorBlock(
        paletteSelector('dark', activePreset),
        names,
        values.dark,
        'Dark palette (brief §3.3). Its own palette, never light mode reversed.',
      ),
    );

    lines.push(
      ...firstPaintDarkBlock(
        policy,
        names,
        values.dark,
        policy === 'dark'
          ? "config/theme.mode is 'dark', so first paint is dark too."
          : "config/theme.mode is 'system': first paint follows the reader's setting.",
      ),
    );

    // The active preset (brief §3.4) rides in the two mode blocks above
    // (paletteSelector). The other styles are not written here: a site that
    // changes its style before the next build gets the new one's palette
    // from the runtime stylesheet (apps/web/src/lib/themeCss.js), which is
    // installed before the root's data-theme changes, and so do the demo's
    // style switch and Branding's preview. Shipping all of them cost every
    // site about 7 KB a style.
    //
    // A document with no preset can store a sparse palette, and then its
    // blocks above skip every alias whose colour it lacks. The runtime
    // stylesheet writes a switched-on style's colours but not those aliases,
    // so they ride here, under any data-theme: a site with no preset has no
    // such attribute, so this matches nothing until a style is switched on.
    if (!activePreset) {
      const full = colorTokensFromPalettes(getPreset(DEFAULT_PRESET_ID).palette, tokens);
      const have = new Set(names);
      const aliases = full.names.filter((name) => !have.has(name) && full.values.light[name].startsWith('var('));
      for (const mode of aliases.length ? THEME_MODES : []) {
        lines.push('');
        lines.push(
          ...colorBlock(
            modeSelector(`[data-theme][data-mode='${mode}']`),
            aliases,
            full.values[mode],
            `Aliases a style switched on before the next build needs — ${mode}.`,
          ),
        );
      }
    }
    const palettes = resolveThemePalettes(theme);
    const contrastValues = moreContrastValues(palettes.dark);
    const contrastLines = [
      ...moreContrastBlock(':root', palettes.light),
      ...moreContrastBlock(paletteSelector('light', activePreset), palettes.light),
      ...moreContrastBlock(paletteSelector('dark', activePreset), palettes.dark),
      ...firstPaintDarkBlock(policy, Object.keys(contrastValues), contrastValues,
        'More contrast before data-mode lands.', ':root:not([data-mode]):not(:has(.admin-room))'),
    ];
    lines.push('', '@media screen and (prefers-contrast: more) {', ...contrastLines.flatMap((line) => line.split('\n').map((part) => `  ${part}`)), '}');
    // An alias that reads the same in both modes is already right on paper:
    // the screen block declared it on the same element, so it resolves to
    // the light values printed there.
    const printed = names.filter((name) =>
      values.light[name] !== values.dark[name] || !values.light[name].startsWith('var('));
    lines.push(...printPaletteBlock(policy, printed, values.light));
  }

  // The state shares (expansion record §2.1). They sit beside the palette
  // rather than inside it: a share is a number, so it never belongs in a
  // block the dark-mode colour test reads as colour. They take the same
  // scoped selectors the palette takes, so the admin's preview frame tints
  // its controls with the mode it is rendering rather than the room's.
  //
  // There is no first-paint block. A state tint renders only once a reader
  // hovers, presses, or selects, and by then the runtime has written
  // data-mode — so the light baseline below is never the value that paints.
  const stateTokens = resolveStateTokens(tokens);
  if (stateTokens.names.length > 0) {
    lines.push('');
    lines.push(
      ...colorBlock(
        ':root',
        stateTokens.names,
        stateTokens.values.light,
        'State tint shares — light, attribute-free baseline (expansion record §2.1).',
      ),
    );
    lines.push('');
    lines.push(
      ...colorBlock(
        modeSelector("[data-mode='light']"),
        stateTokens.names,
        stateTokens.values.light,
        'State tint shares — light. Ink mixed into the control\'s own ground.',
      ),
    );
    lines.push('');
    lines.push(
      ...colorBlock(
        modeSelector("[data-mode='dark']"),
        stateTokens.names,
        stateTokens.values.dark,
        'State tint shares — dark. The higher share: ink reads as a smaller ' +
        'step on a dark ground.',
      ),
    );
  }

  // The admin set, emitted ONCE PER MODE — plus the same first-paint block
  // the palette gets, because the admin renders on the same page and paints
  // the same first frame. It never appears inside a [data-theme] block, and
  // that is the testable form of "the admin ignores data-theme" (admin story
  // part 6, brief §8.2).
  const adminTokens = resolveAdminTokens(theme, tokens);
  if (adminTokens.names.length > 0) {
    lines.push('');
    lines.push(
      ...colorBlock(
        ":root,\n:root[data-mode='light']",
        adminTokens.names,
        adminTokens.values.light,
        'Admin identity — light (admin story part 6). Emitted once per mode, never ' +
        'once per theme: the admin obeys data-mode and ignores data-theme.',
      ),
    );
    lines.push('');
    lines.push(
      ...colorBlock(
        ":root[data-mode='dark']",
        adminTokens.names,
        adminTokens.values.dark,
        'Admin identity — dark, the night side. Authored value by value.',
      ),
    );
    lines.push(
      ...firstPaintDarkBlock(
        policy,
        adminTokens.names,
        adminTokens.values.dark,
        policy === 'dark'
          ? "Admin identity — first paint. config/theme.mode is 'dark', so the room " +
            'is dark before React writes data-mode.'
          : "Admin identity — first paint. config/theme.mode is 'system', so the room " +
            "follows the reader's setting until data-mode lands.",
      ),
    );
  }

  // One block per motif set (brief §3.8). A custom property cannot rewrite
  // the asset a second custom property points at, so the set switch is an
  // attribute, exactly like data-theme and data-mode.
  const setIds = Object.keys(tokens.motifs.sets || {});
  if (setIds.length > 0) {
    lines.push('');
    lines.push('/* Motif sets (brief §3.8). Each block resolves every slot token to that');
    lines.push('   set\'s asset. Render a slot as a mask-image painted with');
    lines.push('   background-color: rgb(var(--color-ink-motif-rgb)), or inline the SVG as a');
    lines.push('   symbol reading currentColor. Never an <img>, never a url() fill. */');
    for (const setId of setIds) {
      const slots = [
        ...motifSlotValues(tokens.motifs, setId),
        ...waitFigureValues(tokens.motifs.sets[setId], setId === resolveMotifSet(theme)),
        ...nameplateTailValues(tokens.motifs.sets[setId]),
      ];
      lines.push('');
      lines.push(`${scopedSelector(`[data-motif-set='${setId}']`)} {`);
      for (const [name, value] of slots) lines.push(`  ${name}: ${value};`);
      lines.push('}');
    }
  }

  const adminFaces = resolveAdminFonts(tokens).faces;
  const seen = new Set();
  const declared = [];
  for (const face of [...resolveSelectableFaces(), ...adminFaces]) {
    if (seen.has(face.file)) continue;
    seen.add(face.file);
    declared.push(face);
  }
  if (declared.length > 0) {
    lines.push('');
    lines.push('/* Self-hosted font faces (ADR 0001, decision 10): woff2 only, no font CDN at runtime.');
    lines.push('   Files live in apps/web/public/fonts/. Every bundled face is DECLARED,');
    lines.push('   because config/theme arrives live and buildRuntimeThemeCss can resolve');
    lines.push('   a role to any bundled set — a preset published from the admin, a picked');
    lines.push('   heading-face option, a role named outright, or the theme preview. A');
    lines.push('   family with no block here renders the fallback stack instead.');
    lines.push('');
    lines.push('   Declaring is not downloading: @font-face is lazy, so a browser fetches');
    lines.push('   a file only when a rendered element resolves to that family. A reader');
    lines.push('   still downloads only the faces this deployment actually paints with');
    lines.push('   (brief §4) — the cost of the rest is these CSS bytes, not bandwidth. */');
    for (const { family, file, weight } of declared) {
      lines.push('@font-face {');
      lines.push(`  font-family: '${family}';`);
      lines.push(`  font-weight: ${weight};`);
      lines.push('  font-display: swap;');
      lines.push(`  src: url('/fonts/${file}.woff2') format('woff2');`);
      lines.push('}');
    }
  }

  appendFontFallbacks(lines, [
    ...Object.values(resolveFontRoles(theme)),
    ...Object.values(resolveComponentFonts(theme)),
  ]);

  return lines.join('\n');
}

module.exports = {
  buildTokenCss,
  loadTokens,
  resolveColorTokens,
  resolveAdminTokens,
  resolveStateTokens,
  resolveFonts,
  resolveSelectableFaces,
  resolveAdminFonts,
  modePolicy,
  TOKENS_DIR,
  TOKEN_FILES,
  internals: { tokenEntries, primitiveColor, colorTokensFromPalettes, motifSlotValues },
};
