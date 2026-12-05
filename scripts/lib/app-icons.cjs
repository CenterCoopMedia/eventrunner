'use strict';

/**
 * The app icon files the deploy scripts write beside the build (#218):
 * scripts/publish-site.cjs (the Cloud Run job, live config/theme) and
 * scripts/write-site-files.cjs (the deploy build job, the generated
 * snapshot's theme). The manifest does not list these files. It lists the
 * paths the `appIcon` function serves from the live square icon slot
 * (shared/appIcons, functions/src/public/appIcon.cjs), and the function
 * redirects to these files when the slot holds no usable upload, so they
 * are the fallback.
 *
 * When the square icon slot names an uploaded PNG, both files are
 * resampled from it. In every other case the two committed neutral
 * placeholders ship instead, byte for byte: an empty slot, the seeded
 * placeholder, an SVG, JPEG, or WebP, or an upload that fails to download
 * or decode. An icon is cosmetic, so a problem with it logs its reason and
 * never fails a publish or a deploy. Only a failed file write throws.
 *
 * The placeholder is drawn in code from the default mark's own numbers
 * (apps/web/public/branding/mark.svg), full bleed so the ground fills the
 * square, and committed as two PNGs by scripts/dev/build-app-icons.mjs. The
 * scripts copy those committed bytes and never re-encode them:
 * scripts/build-demo.cjs `--check` compares two demo builds byte for byte,
 * and deflate output may change between zlib builds.
 */

const fs = require('node:fs');
const path = require('node:path');

const { APP_ICON_SIZES, appIconPath, iconsForMark } = require('shared/appIcons');
const { PLACEHOLDER_LOGOS } = require('./theme.cjs');

/** Where the committed placeholder icons live (Vite copies them into dist). */
const PLACEHOLDER_DIR = path.resolve(__dirname, '..', '..', 'apps', 'web', 'public', 'branding');

/**
 * The default mark (apps/web/public/branding/mark.svg) as numbers on its
 * 64 grid. The rounded ground rect is not used: the icon fills the square,
 * and a launcher applies its own mask.
 */
const PLACEHOLDER_MARK = Object.freeze({
  grid: 64,
  ground: Object.freeze([91, 93, 97]),
  ink: Object.freeze([250, 250, 249]),
  ring: Object.freeze({ radius: 17, width: 4 }),
  dot: Object.freeze({ radius: 6 }),
});

/** The seeded logo paths, which name bundled files rather than uploads. */
const PLACEHOLDER_PATHS = new Set(Object.values(PLACEHOLDER_LOGOS));

/**
 * Draw the placeholder icon: the default mark's ring and dot, centred on a
 * ground that fills the square. Each pixel is the share of a 4 by 4 grid of
 * samples that lands on ink. Used by the dev script and the tests only.
 *
 * @param {number} size
 * @returns {{ width: number, height: number, rgba: Buffer }}
 */
function renderPlaceholderIcon(size) {
  const { grid, ground, ink, ring, dot } = PLACEHOLDER_MARK;
  const unit = size / grid;
  const centre = size / 2;
  const outer = (ring.radius + ring.width / 2) * unit;
  const inner = (ring.radius - ring.width / 2) * unit;
  const dotRadius = dot.radius * unit;
  const samples = 4;
  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let hits = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const d = Math.hypot(x + (sx + 0.5) / samples - centre, y + (sy + 0.5) / samples - centre);
          if (d <= dotRadius || (d >= inner && d <= outer)) hits += 1;
        }
      }
      const share = hits / (samples * samples);
      const at = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        rgba[at + channel] = Math.round(ground[channel] + (ink[channel] - ground[channel]) * share);
      }
      rgba[at + 3] = 255;
    }
  }
  return { width: size, height: size, rgba };
}

/**
 * The committed placeholder icons, as the bytes to write.
 *
 * @param {string} [dir]
 * @returns {Array<{ path: string, bytes: Buffer }>}
 */
function readPlaceholderIcons(dir = PLACEHOLDER_DIR) {
  return APP_ICON_SIZES.map((size) => ({
    path: appIconPath(size),
    bytes: fs.readFileSync(path.join(dir, path.basename(appIconPath(size)))),
  }));
}

/**
 * Decide the two icon files for one deployment.
 *
 * @param {{ theme?: object, bucket?: string, fetchImpl?: typeof fetch,
 *           placeholderDir?: string, maxBytes?: number, timeoutMs?: number }} args
 * @returns {Promise<{ source: 'mark'|'placeholder', reason: string|null, mark: string|null,
 *                     files: Array<{ path: string, bytes: Buffer }> }>}
 */
async function resolveAppIcons({ theme, bucket, fetchImpl, placeholderDir = PLACEHOLDER_DIR, maxBytes, timeoutMs } = {}) {
  const icons = await iconsForMark({
    mark: theme?.logos?.mark, bucket, placeholders: PLACEHOLDER_PATHS, fetchImpl, maxBytes, timeoutMs,
  });
  if (icons.files) {
    return { source: 'mark', reason: null, mark: icons.mark, files: icons.files };
  }
  return { source: 'placeholder', reason: icons.reason, mark: null, files: readPlaceholderIcons(placeholderDir) };
}

/**
 * Resolve the icons and write both under `distDir/branding/`, with one log
 * line saying which source was used and, for the placeholder, why.
 *
 * @param {{ distDir: string, theme?: object, bucket?: string,
 *           fetchImpl?: typeof fetch, placeholderDir?: string, log?: Console }} args
 * @returns {Promise<{ source: string, reason: string|null }>}
 */
async function writeAppIcons({ distDir, theme, bucket, fetchImpl, placeholderDir, log = console }) {
  const icons = await resolveAppIcons({ theme, bucket, fetchImpl, placeholderDir });
  fs.mkdirSync(path.join(distDir, 'branding'), { recursive: true });
  for (const file of icons.files) fs.writeFileSync(path.join(distDir, file.path), file.bytes);
  log.log(icons.source === 'mark'
    ? `app icons: from the square icon slot (${icons.mark})`
    : `app icons: neutral placeholder: ${icons.reason}`);
  return icons;
}

module.exports = {
  PLACEHOLDER_DIR,
  PLACEHOLDER_MARK,
  PLACEHOLDER_PATHS,
  renderPlaceholderIcon,
  readPlaceholderIcons,
  resolveAppIcons,
  writeAppIcons,
};
