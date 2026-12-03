'use strict';

// Issue #1450. A Button block may only pair colors the theme publish gate
// holds at the text bar in both modes, so no published palette can make a
// styled button unreadable. This is the contract that keeps the two lists
// together.

const test = require('node:test');
const assert = require('node:assert/strict');
const { rgbToHex } = require('./theme.cjs');
const { PRESETS } = require('./presetCatalog.cjs');

const {
  BUTTON_COLORS,
  BUTTON_TEXT_COLORS,
  BUTTON_TEXT_COLORS_FOR,
  TICKET_BUTTON_STYLES,
  TICKET_BUTTON_STYLE_COLORS,
  SECONDARY_LABEL,
  resolveButtonStyle,
  resolveTicketButtonStyle,
  buttonStyleErrors,
} = require('./buttonStyle.cjs');
const {
  THEME_CONTRAST_PAIRS, ticketButtonContrast, secondaryButtonText, secondaryButtonColors, resolveThemePalettes,
} = require('./theme.cjs');

// Tier 2 role → the config/theme.colors role the gate measures
// (generated/theme.css maps them one to one).
const THEME_ROLE = {
  accent: 'primary',
  'accent-strong': 'primaryDark',
  ink: 'ink',
  'ink-muted': 'inkMuted',
  surface: 'surface',
  'surface-alt': 'surfaceAlt',
};

function gated(a, b) {
  return THEME_CONTRAST_PAIRS.some((pair) => pair.min >= 4.5
    && ((pair.foreground === a && pair.background === b) || (pair.foreground === b && pair.background === a)));
}

test('every offered pair is one the theme publish gate holds at 4.5:1', () => {
  assert.deepEqual(Object.keys(BUTTON_TEXT_COLORS_FOR), [...BUTTON_COLORS]);
  for (const [color, texts] of Object.entries(BUTTON_TEXT_COLORS_FOR)) {
    for (const text of texts) {
      assert.ok(BUTTON_TEXT_COLORS.includes(text), `${text} is a text color`);
      assert.ok(gated(THEME_ROLE[color], THEME_ROLE[text]), `${text} on ${color}`);
    }
  }
});

test('an unstyled block resolves to the filled primary action', () => {
  assert.deepEqual(resolveButtonStyle({}), { size: 'standard', corners: 'theme', color: 'accent', textColor: 'surface' });
  assert.deepEqual(resolveButtonStyle(undefined), resolveButtonStyle({}));
});

test('stored data that does not fit falls back to a readable style', () => {
  assert.deepEqual(
    resolveButtonStyle({ size: 'huge', corners: 'pill', color: 'surface', textColor: 'surface' }),
    { size: 'standard', corners: 'theme', color: 'surface', textColor: 'ink' },
  );
  assert.equal(resolveButtonStyle({ color: 'ink', textColor: 'surface-alt' }).textColor, 'surface-alt');
});

test('the write check refuses a text color the button color cannot carry', () => {
  assert.deepEqual(buttonStyleErrors({ blockType: 'cta', color: 'surface', textColor: 'accent' }), []);
  assert.deepEqual(buttonStyleErrors({ blockType: 'cta', textColor: 'surface' }), []);
  assert.match(buttonStyleErrors({ blockType: 'cta', textColor: 'ink' })[0], /^textColor: .*surface\.$/);
  assert.match(buttonStyleErrors({ blockType: 'cta', color: 'accent', textColor: 'accent' })[0], /^textColor:/);
  assert.deepEqual(buttonStyleErrors({ blockType: 'text', textColor: 'ink' }), []);
});

// Issue #1619: the ticket button's choices. Unset or unknown is null, which
// draws the button the site drew before the choices existed.
test('ticket button choices resolve to known values or null', () => {
  assert.deepEqual(resolveTicketButtonStyle(undefined), { style: null, size: null, corners: null, align: null, textColor: null });
  assert.deepEqual(
    resolveTicketButtonStyle({ ticketButtonStyle: 'ink', ticketButtonSize: 'small', ticketButtonCorners: 'rounded', ticketButtonAlign: 'end' }),
    { style: 'ink', size: 'small', corners: 'rounded', align: 'end', textColor: 'surface' },
  );
  assert.deepEqual(
    resolveTicketButtonStyle({ ticketButtonStyle: 'red', ticketButtonSize: 'huge', ticketButtonCorners: 'pill', ticketButtonAlign: 'left' }),
    { style: null, size: null, corners: null, align: null, textColor: null },
  );
  for (const style of TICKET_BUTTON_STYLES) assert.ok(BUTTON_COLORS.includes(TICKET_BUTTON_STYLE_COLORS[style]));
});

test('ticket button contrast names the style an older palette cannot carry', () => {
  // A pale yellow brand under white label text, from before the publish gate.
  const colors = Object.fromEntries(Object.entries({
    primary: [255, 238, 0], primaryDark: [51, 51, 51], surface: [255, 255, 255],
    surfaceAlt: [244, 244, 244], ink: [17, 17, 17], inkMuted: [85, 85, 85],
  }).map(([role, rgb]) => [role, rgbToHex(rgb)]));
  const contrast = ticketButtonContrast({ colors });
  assert.equal(contrast.primary.ok, false);
  assert.equal(contrast.primary.mode, 'light');
  assert.ok(contrast.primary.ratio < 4.5);
  for (const style of ['accent-strong', 'ink', 'outline', 'surface-alt']) assert.equal(contrast[style].ok, true, style);
});

test('ticket button contrast refuses a style a sparse palette cannot measure, and offers every style on each preset', () => {
  const sparse = ticketButtonContrast({ colors: { primaryDark: rgbToHex([255, 255, 255]) } });
  assert.equal(sparse.primary.ok, false);
  assert.equal(sparse.primary.missing, true);
  for (const preset of Object.keys(PRESETS)) {
    for (const [style, measured] of Object.entries(ticketButtonContrast({ preset }))) {
      assert.equal(measured.ok, true, `${preset} ${style}`);
    }
  }
});

// Issue #1668: the secondary color (config/theme.colors.accent). The gate
// does not hold it against any text, so its label is measured per theme.
function paletteWithSecondary(accent) {
  return {
    colors: Object.fromEntries(Object.entries({
      primary: [0, 82, 147], primaryDark: [0, 51, 102], accent, surface: [255, 255, 255],
      surfaceAlt: [244, 244, 244], ink: [17, 17, 17], inkMuted: [85, 85, 85],
    }).map(([role, rgb]) => [role, rgbToHex(rgb)])),
    // Both modes stated, so the test does not depend on the dark derivation.
    tokens: { dark: { accent: rgbToHex(accent), surface: rgbToHex([255, 255, 255]), ink: rgbToHex([17, 17, 17]) } },
  };
}

test('the secondary color takes the label that reads in each mode, or draws the primary action', () => {
  const bright = secondaryButtonText(paletteWithSecondary([255, 200, 0]));
  assert.deepEqual(bright.labels, { light: 'ink', dark: 'ink' });
  assert.ok(bright.ratio >= 4.5);
  assert.deepEqual(secondaryButtonText(paletteWithSecondary([90, 0, 120])).labels, { light: 'surface', dark: 'surface' });
  // A bright secondary on a dark-mode palette: the dark surface reads there.
  const flipped = paletteWithSecondary([255, 200, 0]);
  flipped.tokens.dark = { ...flipped.tokens.dark, surface: rgbToHex([0, 28, 40]), ink: rgbToHex([249, 247, 245]) };
  assert.deepEqual(secondaryButtonText(flipped).labels, { light: 'ink', dark: 'surface' });
  const flippedColors = secondaryButtonColors(resolveThemePalettes(flipped));
  assert.deepEqual(flippedColors.light.label, [17, 17, 17]);
  assert.deepEqual(flippedColors.dark, { ground: [255, 200, 0], label: [0, 28, 40], edge: [255, 200, 0] });
  // On a white page the yellow fill is under 3:1, so its edge is the control boundary.
  assert.notDeepEqual(flippedColors.light.edge, [255, 200, 0]);

  // A middle grey: neither label reaches 4.5:1, so the button is the primary action.
  const grey = paletteWithSecondary([120, 120, 120]);
  const middle = secondaryButtonText(grey);
  assert.equal(middle.labels, null);
  assert.equal(middle.ok, false);
  const fallback = secondaryButtonColors(resolveThemePalettes(grey));
  assert.deepEqual(fallback.light, { ground: [0, 82, 147], label: [255, 255, 255], edge: [0, 82, 147] });
  // A palette without a surface cannot be measured: the stylesheet writes the fallbacks.
  assert.deepEqual(secondaryButtonColors({ light: { accent: [255, 200, 0], ink: [17, 17, 17] }, dark: {} }),
    { light: null, dark: null });

  assert.deepEqual(resolveButtonStyle({ color: 'accent-secondary', textColor: 'surface' }),
    { size: 'standard', corners: 'theme', color: 'accent-secondary', textColor: SECONDARY_LABEL });
  assert.deepEqual(buttonStyleErrors({ blockType: 'cta', color: 'accent-secondary' }), []);
  assert.match(buttonStyleErrors({ blockType: 'cta', color: 'accent-secondary', textColor: 'ink' })[0], /^textColor:/);
  assert.deepEqual(resolveTicketButtonStyle({ ticketButtonStyle: 'secondary', ticketButtonSize: 'large' }),
    { style: 'secondary', size: 'large', corners: null, align: null, textColor: SECONDARY_LABEL });
  assert.equal(ticketButtonContrast(grey).secondary.ok, false);
  assert.equal(ticketButtonContrast(paletteWithSecondary([255, 200, 0])).secondary.ok, true);
});
