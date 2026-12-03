'use strict';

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
 * The secondary color (issue #1668) is the one exception: the publish gate
 * does not measure the theme's `accent` key against any text, so the
 * organizer picks no text color for it. The theme stylesheet measures it
 * instead, per mode, and writes the button's ground and label
 * (shared/theme secondaryButtonColors); `SECONDARY_LABEL` names that label.
 *
 * The first entry of each list is the default: a block that names none of
 * these fields renders as the site's filled primary action, as before.
 */

const BUTTON_SIZES = Object.freeze(['standard', 'small', 'large']);

/** Corners never become a pill (interface guidelines, brief §2.4). */
const BUTTON_CORNERS = Object.freeze(['theme', 'square', 'rounded']);

/**
 * Tier 2 role names (brief §3.1), the same names the public CSS reads.
 * accent-secondary is the theme's `accent` key, the "Accent / secondary
 * colour" on the Branding tab.
 */
const BUTTON_COLORS = Object.freeze(['accent', 'accent-strong', 'ink', 'surface', 'surface-alt', 'accent-secondary']);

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
  // No choice: the theme stylesheet measures the label (SECONDARY_LABEL).
  'accent-secondary': Object.freeze([]),
});

/** The resolved text color of a secondary button: the label the theme measured. */
const SECONDARY_LABEL = 'on-accent-secondary';

const BUTTON_TEXT_COLORS = Object.freeze(['surface', 'surface-alt', 'ink', 'ink-muted', 'accent', 'accent-strong']);

/** @param {unknown} value @param {readonly string[]} list */
function pick(value, list) {
  return list.includes(value) ? value : list[0];
}

/**
 * The style a renderer draws. Unknown or missing values fall back to the
 * default, and a text color the button color cannot carry falls back to
 * that color's default text, so stored data can never draw unreadable text.
 * The secondary color always takes the measured label.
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
    textColor: color === 'accent-secondary' ? SECONDARY_LABEL : pick(block?.textColor, BUTTON_TEXT_COLORS_FOR[color]),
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
  if (allowed.length === 0) return ['textColor: the secondary color sets its own text color; leave it empty.'];
  return [`textColor: on this button color, choose ${allowed.join(', ')}.`];
}

/**
 * The site's ticket button (issue #1619) takes the same sizes, corners and
 * color roles. Its stored style keeps the names it shipped with: `primary`
 * is the accent fill and `outline` the surface ground. Each style carries
 * its color's default text, or the measured label on the secondary color,
 * so a style is one choice, not a pair.
 */
const TICKET_BUTTON_STYLE_COLORS = Object.freeze({
  primary: 'accent',
  'accent-strong': 'accent-strong',
  ink: 'ink',
  outline: 'surface',
  'surface-alt': 'surface-alt',
  secondary: 'accent-secondary',
});
const TICKET_BUTTON_STYLES = Object.freeze(Object.keys(TICKET_BUTTON_STYLE_COLORS));

/** Where the button row sits on the home page lead and the coming-soon page. */
const TICKET_BUTTON_ALIGNS = Object.freeze(['start', 'center', 'end']);

/**
 * The stored ticket button choices, each null when unset or unknown. A null
 * field draws what the site drew before the field existed. `textColor` is
 * the chosen style's label, null when no style is chosen.
 *
 * @param {object} [registration] config/event.registration
 * @returns {{ style: string|null, size: string|null, corners: string|null, align: string|null, textColor: string|null }}
 */
function resolveTicketButtonStyle(registration) {
  const known = (value, list) => (list.includes(value) ? value : null);
  const style = known(registration?.ticketButtonStyle, TICKET_BUTTON_STYLES);
  return {
    style,
    size: known(registration?.ticketButtonSize, BUTTON_SIZES),
    corners: known(registration?.ticketButtonCorners, BUTTON_CORNERS),
    align: known(registration?.ticketButtonAlign, TICKET_BUTTON_ALIGNS),
    textColor: style && resolveButtonStyle({ color: TICKET_BUTTON_STYLE_COLORS[style] }).textColor,
  };
}

module.exports = {
  BUTTON_SIZES,
  BUTTON_CORNERS,
  BUTTON_COLORS,
  BUTTON_TEXT_COLORS,
  BUTTON_TEXT_COLORS_FOR,
  SECONDARY_LABEL,
  TICKET_BUTTON_STYLES,
  TICKET_BUTTON_STYLE_COLORS,
  TICKET_BUTTON_ALIGNS,
  resolveButtonStyle,
  buttonStyleErrors,
  resolveTicketButtonStyle,
};
