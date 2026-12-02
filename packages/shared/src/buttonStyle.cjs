'use strict';

const { contrastRatio, resolveThemePalettes } = require('./theme.cjs');

/**
 * How an organizer may style a Button (cta) block (issue #1450).
 *
 * Colors are theme roles, never hex, so a button follows the site's palette
 * and its light and dark modes. A role pair is offered only when the theme
 * publish gate (`THEME_CONTRAST_PAIRS` in theme.cjs) already holds it at the
 * 4.5:1 text bar in both modes. Contrast is symmetric, so a gated
 * text-on-ground pair also holds with the roles swapped. That makes every
 * saved button readable on any palette the site can publish, without the
 * block having to know the palette.
 *
 * The first entry of each list is the default: a block that names none of
 * these fields renders as the site's filled primary action, as before.
 */

const BUTTON_SIZES = Object.freeze(['standard', 'small', 'large']);

/** Corners never become a pill (interface guidelines, brief §2.4). */
const BUTTON_CORNERS = Object.freeze(['theme', 'square', 'rounded']);

/** Tier 2 role names (brief §3.1), the same names the public CSS reads. */
const BUTTON_COLORS = Object.freeze(['accent', 'accent-strong', 'ink', 'surface', 'surface-alt']);

/**
 * The text colors each button color may carry. The first is the default.
 * accent is the theme's primary, accent-strong its primaryDark, ink and
 * ink-muted the text roles: every pair maps to one THEME_CONTRAST_PAIRS row.
 */
const BUTTON_TEXT_COLORS_FOR = Object.freeze({
  accent: Object.freeze(['surface']),
  'accent-strong': Object.freeze(['surface']),
  ink: Object.freeze(['surface', 'surface-alt']),
  surface: Object.freeze(['ink', 'accent', 'accent-strong', 'ink-muted']),
  'surface-alt': Object.freeze(['ink', 'ink-muted']),
});

const BUTTON_TEXT_COLORS = Object.freeze(['surface', 'surface-alt', 'ink', 'ink-muted', 'accent', 'accent-strong']);

/** @param {unknown} value @param {readonly string[]} list */
function pick(value, list) {
  return list.includes(value) ? value : list[0];
}

/**
 * The style a renderer draws. Unknown or missing values fall back to the
 * default, and a text color the button color cannot carry falls back to
 * that color's default text, so stored data can never draw unreadable text.
 *
 * @param {{ size?: unknown, corners?: unknown, color?: unknown, textColor?: unknown }} [block]
 * @returns {{ size: string, corners: string, color: string, textColor: string }}
 */
function resolveButtonStyle(block) {
  const color = pick(block?.color, BUTTON_COLORS);
  return {
    size: pick(block?.size, BUTTON_SIZES),
    corners: pick(block?.corners, BUTTON_CORNERS),
    color,
    textColor: pick(block?.textColor, BUTTON_TEXT_COLORS_FOR[color]),
  };
}

/**
 * Server and editor check: the text color must be one the button color can
 * carry. The registry's own `choices` check covers each value alone.
 *
 * @param {object} fields the block's fields as they will be stored
 * @returns {string[]}
 */
function buttonStyleErrors(fields) {
  if (!fields || fields.blockType !== 'cta' || fields.textColor == null) return [];
  const color = BUTTON_COLORS.includes(fields.color) ? fields.color : BUTTON_COLORS[0];
  const allowed = BUTTON_TEXT_COLORS_FOR[color];
  if (allowed.includes(fields.textColor)) return [];
  return [`textColor: on this button color, choose ${allowed.join(', ')}.`];
}

/**
 * The site's ticket button (issue #1619) takes the same sizes, corners and
 * color roles. Its stored style keeps the names it shipped with: `primary`
 * is the accent fill and `outline` the surface ground. Each style carries
 * its color's default text, so a style is one choice, not a pair.
 */
const TICKET_BUTTON_STYLE_COLORS = Object.freeze({
  primary: 'accent',
  'accent-strong': 'accent-strong',
  ink: 'ink',
  outline: 'surface',
  'surface-alt': 'surface-alt',
});
const TICKET_BUTTON_STYLES = Object.freeze(Object.keys(TICKET_BUTTON_STYLE_COLORS));

/** Where the button row sits on the home page lead and the coming-soon page. */
const TICKET_BUTTON_ALIGNS = Object.freeze(['start', 'center', 'end']);

/**
 * The stored ticket button choices, each null when unset or unknown. A null
 * field draws what the site drew before the field existed.
 *
 * @param {object} [registration] config/event.registration
 * @returns {{ style: string|null, size: string|null, corners: string|null, align: string|null }}
 */
function resolveTicketButtonStyle(registration) {
  const known = (value, list) => (list.includes(value) ? value : null);
  return {
    style: known(registration?.ticketButtonStyle, TICKET_BUTTON_STYLES),
    size: known(registration?.ticketButtonSize, BUTTON_SIZES),
    corners: known(registration?.ticketButtonCorners, BUTTON_CORNERS),
    align: known(registration?.ticketButtonAlign, TICKET_BUTTON_ALIGNS),
  };
}

/** Button role names (brief §3.1) to config/theme color keys. */
const THEME_KEY_FOR_ROLE = Object.freeze({
  accent: 'primary',
  'accent-strong': 'primaryDark',
  ink: 'ink',
  surface: 'surface',
  'surface-alt': 'surfaceAlt',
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
    const ground = THEME_KEY_FOR_ROLE[color];
    const text = THEME_KEY_FOR_ROLE[BUTTON_TEXT_COLORS_FOR[color][0]];
    let worst = null;
    for (const mode of ['light', 'dark']) {
      const palette = palettes[mode];
      if (!palette?.[ground] || !palette?.[text]) {
        worst = { ratio: null, mode, ok: false, missing: true };
        break;
      }
      const ratio = contrastRatio(palette[text], palette[ground]);
      if (!worst || ratio < worst.ratio) worst = { ratio, mode, ok: ratio >= 4.5 };
    }
    result[style] = worst;
  }
  return result;
}

module.exports = {
  BUTTON_SIZES,
  BUTTON_CORNERS,
  BUTTON_COLORS,
  BUTTON_TEXT_COLORS,
  BUTTON_TEXT_COLORS_FOR,
  TICKET_BUTTON_STYLES,
  TICKET_BUTTON_STYLE_COLORS,
  TICKET_BUTTON_ALIGNS,
  resolveButtonStyle,
  buttonStyleErrors,
  resolveTicketButtonStyle,
  ticketButtonContrast,
};
