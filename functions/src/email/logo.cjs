'use strict';

const { imageSizePaths, imageSizeSource, readImageSizeManifest } = require('shared/imageSizes');

/**
 * The upload the email header shows: the uploaded primary logo, else the
 * uploaded square mark, the order the site header uses. Only a branding
 * upload with an email copy counts (shared/imageSizes imageEmailCopyPath):
 * a seeded placeholder, an SVG or a GIF has none.
 *
 * @param {object|null|undefined} theme config/theme
 * @returns {string|null} the original's object path
 */
function emailLogoSource(theme) {
  return [theme?.logos?.primary, theme?.logos?.mark]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .find((value) => imageSizeSource(value)?.folder === 'branding') ?? null;
}

/**
 * The email copy of the theme's logo, read from the size manifest the upload
 * trigger wrote (functions/src/media/imageSizes.cjs). The copy is made once,
 * at upload; this only reads where it is. With no ready copy the email shows
 * no logo rather than the full-size original.
 *
 * @param {object|null|undefined} theme config/theme
 * @param {() => { file: (name: string) => { download: () => Promise<[Buffer]> } }} getBucket
 * @returns {Promise<{ path: string, width: number, height: number }|null>}
 */
async function loadEmailLogo(theme, getBucket) {
  const source = emailLogoSource(theme);
  if (!source) return null;
  try {
    const [buffer] = await getBucket().file(imageSizePaths(source).manifest).download();
    return readImageSizeManifest(source, JSON.parse(buffer.toString('utf8')))?.email ?? null;
  } catch {
    return null;
  }
}

module.exports = { emailLogoSource, loadEmailLogo };
