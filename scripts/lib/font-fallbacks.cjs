'use strict';

const { FONT_SETS } = require('./theme.cjs');

// Measured from the bundled font files and the matching local faces.
// A local face is one that iPhones and most computers have, so a condensed or a
// handwritten family has plain Arial at its own width.
// Each family lists its local counterpart and glyph range, followed by one
// tuple per measured face: weight, size, ascent, descent and optional line gap.
const LATIN = 'U+20-7E,U+A0-AC,U+AE-FF,U+2013-2014,U+2018-2019,U+201C-201D,U+2026';
const BAGNARD = 'U+20-21,U+24,U+26,U+28-29,U+2C-3B,U+3F-5A,U+60-7A,U+A8,U+AB,U+B4,U+B8,U+BB,U+C0-CF,U+D1-D6,U+D9-DD,U+E0-EF,U+F1-F6,U+F9-FD,U+FF,U+152-153,U+2018-2019,U+201C-201D,U+20AC';
const AVARA = 'U+20-7E,U+A1-A3,U+A5-A9,U+AB,U+AE,U+B0-B1,U+B4,U+B6,U+B8,U+BB-CF,U+D1-DD,U+E0-EF,U+F1-FD,U+FF,U+2013-2014,U+2018-2019,U+201C-201D,U+2026';

const FONT_FALLBACKS = {
  'serif-editorial': ['serif', LATIN, [400, 117.1, 88.47, 28.61], [700, 114.41, 90.55, 29.28]],
  'sans-humanist': ['sans', LATIN, [400, 92.09, 111.19, 43.43], [700, 90.61, 113.01, 44.14]],
  'script-casual': ['sans', LATIN, [400, 74.46, 128.93, 40.29]],
  'caslon-display': ['serif', LATIN, [400, 92.11, 105.3, 28.88]],
  'caslon-text': ['serif', LATIN, [400, 117.08, 82.85, 22.21], [700, 120.6, 80.43, 21.56]],
  'baskerville': ['serif', LATIN, [400, 125.93, 77.03, 21.44], [700, 122.63, 79.1, 22.02]],
  'spectral': ['serif', LATIN, [600, 106.02, 99.88, 43.67]],
  'fraunces': ['serif', LATIN, [400, 114.43, 85.46, 22.28], [700, 116.31, 84.09, 21.92]],
  'newsreader': ['serif', LATIN, [400, 104.6, 70.27, 25.33], [700, 106.63, 68.93, 24.85]],
  'plex-sans': ['sans', LATIN, [400, 100.17, 102.33, 27.45], [700, 97.8, 104.81, 28.12]],
  'plex-mono': ['mono', LATIN, [400, 99.98, 102.52, 27.5], [600, 99.98, 102.52, 27.5]],
  'archivo-condensed': ['sans', LATIN, [400, 77.86, 112.77, 26.98], [700, 77.88, 112.73, 26.96]],
  'cabin': ['sans', LATIN, [400, 92.98, 103.79, 26.89], [700, 88.61, 108.9, 28.21]],
  'merriweather': ['serif', LATIN, [400, 117.62, 83.66, 23.21], [700, 114.85, 85.67, 23.77]],
  'public-sans': ['sans', LATIN, [400, 103.03, 92.2, 21.84], [700, 98.35, 96.59, 22.88]],
  'karrik': ['sans', LATIN, [400, 97.17, 92.62, 20.58]],
  'bagnard': ['serif', BAGNARD, [400, 117.69, 63.73, 21.24]],
  'avara': ['serif', AVARA, [700, 117.1, 71.73, 27.33, 6.83]],
  'fragment-mono': ['mono', LATIN, [400, 102.98, 92.25, 24.28]],
  'besley': ['serif', LATIN, [400, 123.04, 101.6, 34.54], [700, 126.14, 99.1, 33.69]],
  'vollkorn': ['serif', LATIN, [400, 106.67, 89.24, 41.34], [700, 109.05, 87.3, 40.44]],
  'overpass': ['sans', LATIN, [400, 98.88, 89.3, 38.73], [700, 96.5, 91.51, 39.69]],
  'overpass-mono': ['mono', LATIN, [400, 102.65, 86.02, 37.31], [700, 102.65, 86.02, 37.31]],
  'libre-franklin': ['sans', LATIN, [400, 103.05, 93.74, 23.87], [700, 98.95, 97.63, 24.86]],
  'young-serif': ['serif', LATIN, [400, 123.92, 84.41, 29.53]],
  'playfair': ['serif', LATIN, [600, 106.47, 101.63, 23.57]],
};

// Android has Roboto, Noto Serif and Droid Sans Mono in place of those faces.
// Regular Roboto is as wide as Arial, and Droid Sans Mono is as wide as Courier
// New, so they share its row. Noto Serif and bold Roboto have other widths:
// this is the size for each weight, measured in the same way.
const ANDROID_SIZES = {
  'serif-editorial': { 400: 99.49, 700: 96.06 },
  'sans-humanist': { 700: 96.4 },
  'caslon-display': { 400: 78.07 },
  'caslon-text': { 400: 99.69, 700: 101.16 },
  'baskerville': { 400: 107.11, 700: 103.26 },
  'spectral': { 600: 88.89 },
  'fraunces': { 400: 97.38, 700: 97.62 },
  'newsreader': { 400: 88.82, 700: 89.61 },
  'plex-sans': { 700: 104.1 },
  'archivo-condensed': { 700: 82.96 },
  'cabin': { 700: 94.48 },
  'merriweather': { 400: 99.68, 700: 96.51 },
  'public-sans': { 700: 105.24 },
  'bagnard': { 400: 100.16 },
  'avara': { 700: 98.43 },
  'besley': { 400: 104.05, 700: 106.23 },
  'vollkorn': { 400: 90.7, 700: 91.55 },
  'overpass': { 700: 102.75 },
  'libre-franklin': { 700: 105.52 },
  'young-serif': { 400: 103.9 },
  'playfair': { 600: 89.38 },
};

const LOCAL_FACES = {
  serif: ['Times New Roman', 'Liberation Serif'],
  sans: ['Arial', 'Liberation Sans'],
  mono: ['Courier New', 'Liberation Mono'],
};
const ANDROID_FACES = { serif: 'Noto Serif', sans: 'Roboto', mono: 'Droid Sans Mono' };

/**
 * The weight a fallback row declares. One static file that claims a weight
 * range has one measured row: bold text in it is its regular glyphs, so a
 * single fallback covers the whole range with the regular metrics.
 */
function declaredWeight(setId, rows, weight) {
  const faces = FONT_SETS[setId]?.faces ?? [];
  const range = faces.length === 1 && rows.length === 1 && faces[0].weight.includes(' ');
  return range ? faces[0].weight : String(weight);
}

/**
 * @param {string[]} lines the stylesheet so far
 * @param {string[]} siteSetIds the font sets this site paints with. Only these
 *   get an Android rule of their own, because each rule is in the first
 *   stylesheet of every page.
 */
function appendFontFallbacks(lines, siteSetIds) {
  lines.push('', '/* Local fallbacks for the Latin glyphs covered by the bundled faces. */');
  for (const [setId, [kind, range, ...faces]] of Object.entries(FONT_FALLBACKS)) {
    const android = ANDROID_FACES[kind];
    for (const [weight, size, ascent, descent, gap = 0] of faces) {
      const rule = (names, scale = 1) => {
        const percent = (value) => `${Number((value * scale).toFixed(2))}%`;
        lines.push(
          '@font-face {',
          `  font-family: '${setId} fallback';`,
          `  font-weight: ${declaredWeight(setId, faces, weight)};`,
          `  src: ${names.map((name) => `local('${name}')`).join(', ')};`,
          `  size-adjust: ${Number((size / scale).toFixed(2))}%;`,
          `  ascent-override: ${percent(ascent)};`,
          `  descent-override: ${percent(descent)};`,
          `  line-gap-override: ${percent(gap)};`,
          `  unicode-range: ${range};`,
          '}',
        );
      };
      const bold = weight >= 600;
      const androidSize = ANDROID_SIZES[setId]?.[weight];
      // Of two rules for one face the browser tries the last one first, so a
      // device that has the usual local face never reads the Android rule.
      // Android 12 has bold Roboto only inside the variable file, whose name is
      // plain Roboto, and the rule's weight sets it.
      if (androidSize && siteSetIds.includes(setId)) {
        rule(bold ? [`${android} Bold`, android] : [android], size / androidSize);
      }
      // Safari on iOS matches no "<family> Bold" full name, but a family name
      // in a bold face loads the true bold there. Chromium loads the regular
      // face for a family name, so the family names come after the full names.
      const local = LOCAL_FACES[kind];
      const names = bold ? [...local.map((name) => `${name} Bold`), ...local] : local;
      rule(androidSize ? names : [...names, android]);
    }
  }
}

module.exports = { appendFontFallbacks };
