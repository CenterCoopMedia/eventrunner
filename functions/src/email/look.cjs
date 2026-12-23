'use strict';

require('shared/presetRemaps');
const {
  THEME_FONT_STACKS,
  contrastRatio,
  hexToRgb,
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
// Mail apps that force a dark mode turn dark text light. They darken a light
// ground with it, but leave a middle one, so dark text gets only a light ground.
const LIGHT_GROUND = 205;
// A logo keeps this much contrast with a ground it sits on directly.
const LOGO_CONTRAST = 3;
// The page of a mail app that forces a dark mode, about #121212.
const DARK_PAGE = [18, 18, 18];
// A button darker than this cannot be told from that page by its shape.
const DARK_BUTTON_CONTRAST = 2;
// The edge of such a button keeps this much contrast with that page.
const EDGE_CONTRAST = 3;
// Below this a tinted ground looks white.
const TINT_CONTRAST = 1.08;

const isRgb = (rgb) => Array.isArray(rgb);
const brightness = ([r, g, b]) => (r * 299 + g * 587 + b * 114) / 1000;
const takesWhite = (rgb) => contrastRatio(rgb, WHITE) >= TEXT_CONTRAST;
const mix = (from, to, share) => from.map((channel, i) => Math.round(channel + (to[i] - channel) * share));

/** The first candidate that reads on the ground, else black or white. One of those two always holds 4.5:1. */
function textOn(ground, candidates = []) {
  return [...candidates, WHITE].filter(isRgb).find((rgb) => contrastRatio(rgb, ground) >= TEXT_CONTRAST) ?? BLACK;
}

/** The color, or a darker one of the same hue that takes white text and stays readable when a mail app forces a dark mode. */
function readableGround(rgb) {
  if (takesWhite(rgb) || brightness(rgb) >= LIGHT_GROUND) return rgb;
  return darkEnough(rgb);
}

/** The color, darkened as little as it needs to take white text, or to be read on white. */
function darkEnough(rgb) {
  for (let share = 0; share < 1; share += 0.02) {
    const shade = mix(rgb, BLACK, share);
    if (takesWhite(shade)) return shade;
  }
  return BLACK;
}

/** The color, or a lighter tone of it that shows on a dark page. A middle tone is what a mail app leaves as it is. */
function edgeTone(rgb) {
  let tone = rgb;
  for (let share = 0.02; contrastRatio(tone, DARK_PAGE) < EDGE_CONTRAST; share += 0.02) tone = mix(rgb, WHITE, share);
  return tone;
}

/**
 * @param {object|null|undefined} theme config/theme
 * @param {object|null} [email] config/email, whose colors and fonts replace
 *   the site's in email only (shared/emailDesign)
 */
function emailLook(theme, email) {
  const palettes = resolveThemePalettes(theme);
  const mode = resolveMode(theme?.mode, false);
  const palette = palettes[mode];
  const other = palettes[mode === 'dark' ? 'light' : 'dark'];
  const grounds = [palette.ink, palette.surface].filter(isRgb)
    .sort((a, b) => relativeLuminance(a) - relativeLuminance(b));
  const ink = textOn(WHITE, [grounds[0]]);
  // The brand color as the site shows it, and the one that reads on white.
  const own = email?.brandColor ? hexToRgb(email.brandColor) : null;
  const brand = own ?? palette.primary ?? ink;
  const solid = own ? darkEnough(own) : textOn(WHITE, [brand, palette.primaryDark, other.primary, other.primaryDark, ink]);
  const accent = (own ? null : palette.accent) ?? brand;
  const tint = [palettes.light.surface, palettes.light.surfaceAlt].filter(isRgb)
    .find((rgb) => relativeLuminance(rgb) >= 0.75 && contrastRatio(rgb, WHITE) >= TINT_CONTRAST)
    ?? [0.1, 0.2, 0.35, 0.5].map((share) => mix(WHITE, brand, share)).find((rgb) => contrastRatio(rgb, WHITE) >= TINT_CONTRAST)
    ?? mix(WHITE, ink, 0.08);
  const band = takesWhite(brand) || brightness(brand) >= LIGHT_GROUND ? brand : solid;

  /** The colors of text on one ground. */
  const on = (ground) => ({
    ground,
    text: textOn(ground, [ink]),
    link: textOn(ground, [solid, ink]),
    muted: textOn(ground, [mix(ink, ground, 0.3), ink]),
  });
  const block = (ground, lead) => ({ ground, text: textOn(ground, [ink]), lead: textOn(ground, lead) });
  const chosenButton = email?.buttonColor ? readableGround(hexToRgb(email.buttonColor)) : null;
  const button = (site) => {
    const ground = chosenButton ?? site;
    const faint = contrastRatio(ground, DARK_PAGE) < DARK_BUTTON_CONTRAST;
    return { ground, text: textOn(ground, [WHITE, ink]), ...(faint ? { edge: edgeTone(solid) } : {}) };
  };

  const looks = {
    color: {
      head: { ground: band, text: textOn(band, [WHITE, ink]) },
      body: on(WHITE),
      date: block(tint, [solid, ink]),
      button: button(takesWhite(accent) ? accent : ink),
      foot: on(ink),
    },
    picture: {
      head: { ground: WHITE, text: solid },
      body: on(WHITE),
      date: { ...block(band, [accent, WHITE, ink]), text: textOn(band, [WHITE, ink]) },
      button: button(solid),
      foot: on(tint),
    },
    ticket: {
      head: { ground: tint, text: textOn(tint, [solid, ink]) },
      body: on(tint),
      card: on(WHITE),
      date: block(tint, [solid, ink]),
      button: button(ink),
      foot: on(band),
      rule: mix(tint, ink, 0.25),
    },
    plain: {
      head: { ground: WHITE, text: solid },
      body: on(WHITE),
      foot: on(tint),
    },
  };
  const site = resolveFontRoles(theme);
  const roles = { heading: email?.headingFont ?? site.heading, body: email?.bodyFont ?? site.body };
  return {
    brand: rgbToHex(brand),
    canvas: rgbToHex(mix(tint, ink, 0.06)),
    heading: THEME_FONT_STACKS[roles.heading] || THEME_FONT_STACKS.merriweather,
    text: THEME_FONT_STACKS[roles.body] || THEME_FONT_STACKS['public-sans'],
    ...toHex(looks),
  };
}

/** Whether a logo reads on a ground with no frame. A logo with no `tones` is not known to. */
function logoStandsOut(ground, tones) {
  if (!Array.isArray(tones)) return false;
  if (tones.length === 0) return true;
  const level = relativeLuminance(hexToRgb(ground));
  const [darkest, lightest] = tones;
  return (darkest + 0.05) / (level + 0.05) >= LOGO_CONTRAST || (level + 0.05) / (lightest + 0.05) >= LOGO_CONTRAST;
}

function toHex(value) {
  if (isRgb(value)) return rgbToHex(value);
  return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, toHex(part)]));
}

module.exports = { emailLook, logoStandsOut };
