'use strict';

require('shared/presetRemaps');
const {
  THEME_FONT_STACKS,
  contrastRatio,
  relativeLuminance,
  resolveFontRoles,
  resolveMode,
  resolveThemePalettes,
  rgbToHex,
} = require('shared/theme');

/**
 * The colors and fonts of a designed email (templates/designs.cjs), from the
 * published site theme. Every text color is chosen for the ground it sits on
 * and holds 4.5:1 there, whatever the theme is.
 */

const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const TEXT_CONTRAST = 4.5;
// Below this a filled button or header is hard to tell from the card.
const FILL_CONTRAST = 1.5;
// Below this a tinted ground looks white.
const TINT_CONTRAST = 1.08;

const isRgb = (rgb) => Array.isArray(rgb);
const mix = (from, to, share) => from.map((channel, i) => Math.round(channel + (to[i] - channel) * share));

/** The first candidate that reads on the ground, else black or white. One of those two always holds 4.5:1. */
function textOn(ground, candidates = []) {
  return [...candidates, WHITE].filter(isRgb).find((rgb) => contrastRatio(rgb, ground) >= TEXT_CONTRAST) ?? BLACK;
}

/** @param {object|null|undefined} theme config/theme */
function emailLook(theme) {
  const palettes = resolveThemePalettes(theme);
  const mode = resolveMode(theme?.mode, false);
  const palette = palettes[mode];
  const other = palettes[mode === 'dark' ? 'light' : 'dark'];
  const grounds = [palette.ink, palette.surface].filter(isRgb)
    .sort((a, b) => relativeLuminance(a) - relativeLuminance(b));
  const ink = textOn(WHITE, [grounds[0]]);
  // The brand color as the site shows it, and the one that reads on white.
  const brand = palette.primary ?? ink;
  const solid = textOn(WHITE, [brand, palette.primaryDark, other.primary, other.primaryDark, ink]);
  const accent = palette.accent ?? brand;
  const tint = [palettes.light.surface, palettes.light.surfaceAlt].filter(isRgb)
    .find((rgb) => relativeLuminance(rgb) >= 0.75 && contrastRatio(rgb, WHITE) >= TINT_CONTRAST)
    ?? [0.1, 0.2, 0.35, 0.5].map((share) => mix(WHITE, brand, share)).find((rgb) => contrastRatio(rgb, WHITE) >= TINT_CONTRAST)
    ?? mix(WHITE, ink, 0.08);
  const fill = (rgb, ground) => (contrastRatio(rgb, ground) >= FILL_CONTRAST ? rgb : solid);

  /** The colors of text on one ground. */
  const on = (ground) => ({
    ground,
    text: textOn(ground, [ink]),
    link: textOn(ground, [solid, ink]),
    muted: textOn(ground, [mix(ink, ground, 0.3), ink]),
  });
  const block = (ground, lead) => ({ ground, text: textOn(ground, [ink]), lead: textOn(ground, lead) });
  const button = (ground) => ({ ground, text: textOn(ground, mode === 'dark' ? [ink] : [WHITE, ink]) });

  const looks = {
    color: {
      head: { ground: brand, text: textOn(brand, [WHITE, ink]) },
      body: on(WHITE),
      date: block(tint, [solid, ink]),
      button: button(fill(accent, WHITE)),
      foot: on(ink),
    },
    picture: {
      head: { ground: WHITE, text: solid },
      body: on(WHITE),
      date: { ...block(brand, [accent, WHITE, ink]), text: textOn(brand, [WHITE, ink]) },
      button: button(fill(brand, WHITE)),
      foot: on(tint),
    },
    ticket: {
      head: { ground: tint, text: textOn(tint, [solid, ink]) },
      body: on(tint),
      card: on(WHITE),
      date: block(tint, [solid, ink]),
      button: button(ink),
      foot: on(brand),
      rule: mix(tint, ink, 0.25),
    },
    plain: {
      head: { ground: WHITE, text: solid },
      body: on(WHITE),
      foot: on(tint),
    },
  };
  const roles = resolveFontRoles(theme);
  return {
    brand: rgbToHex(brand),
    canvas: rgbToHex(mix(tint, ink, 0.06)),
    heading: THEME_FONT_STACKS[roles.heading] || THEME_FONT_STACKS.merriweather,
    text: THEME_FONT_STACKS[roles.body] || THEME_FONT_STACKS['public-sans'],
    ...toHex(looks),
  };
}

function toHex(value) {
  if (isRgb(value)) return rgbToHex(value);
  return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, toHex(part)]));
}

module.exports = { emailLook };
