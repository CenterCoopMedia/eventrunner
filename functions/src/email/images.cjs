'use strict';

const { imageSizePaths, imageSizeSource, readImageSizeManifest } = require('shared/imageSizes');
const { storageObjectPath } = require('shared/venue');

/**
 * The pictures an email shows: the logo and the header picture. An email
 * never shows an original. It shows the small copy that the upload trigger
 * made (functions/src/media/imageSizes.cjs), and with no ready copy it shows
 * nothing.
 */

/**
 * The upload the email header shows: the logo an organizer chose for email,
 * else the uploaded primary logo, else the uploaded square mark, the order
 * the site header uses. Only an upload with an email copy counts
 * (shared/imageSizes imageEmailCopyPath): a seeded placeholder, an SVG or a
 * GIF has none.
 *
 * @param {object|null|undefined} theme config/theme
 * @param {object|null} [email] config/email
 * @returns {string|null} the original's object path
 */
function emailLogoSource(theme, email) {
  if (email?.logo) return email.logo;
  return [theme?.logos?.primary, theme?.logos?.mark]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .find((value) => imageSizeSource(value)?.folder === 'branding') ?? null;
}

/**
 * One email copy of an upload, from the size manifest beside it, or null.
 *
 * @param {string|null} source the original's object path
 * @param {'email'|'emailPicture'} copy the manifest entry
 * @param {() => object} getBucket
 * @returns {Promise<{ path: string, width: number, height: number }|null>}
 */
async function loadCopy(source, copy, getBucket) {
  const paths = imageSizePaths(source);
  if (!paths) return null;
  try {
    const [buffer] = await getBucket().file(paths.manifest).download();
    return readImageSizeManifest(source, JSON.parse(buffer.toString('utf8')))?.[copy] ?? null;
  } catch {
    return null;
  }
}

/** The picture at the top of the published home page, or null. */
async function homePicture(db) {
  const snap = await db.collection('cmsContent').where('section', '==', 'hero').get();
  const block = snap.docs.map((doc) => doc.data())
    .filter((data) => data.blockType === 'image' && data.visible !== false)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0];
  const path = storageObjectPath(block?.url);
  return path ? { path, alt: typeof block.alt === 'string' ? block.alt.trim() : '' } : null;
}

/**
 * The header picture of an email that is not about one event: the one an
 * organizer chose for email, else the picture of the home page. Only the
 * picture design shows one, so any other choice reads nothing.
 */
async function loadSitePicture({ db, email, getBucket }) {
  if (email?.design !== 'picture') return null;
  try {
    const picture = email.headerImage ? { path: email.headerImage, alt: email.alt } : await homePicture(db);
    const copy = await loadCopy(picture?.path ?? null, 'emailPicture', getBucket);
    return copy && { ...copy, alt: picture.alt };
  } catch {
    return null; // The email goes out with the color header.
  }
}

/**
 * The logo and the header picture of the site's emails.
 *
 * @param {{ db: object, theme: object|null, email: object|null, getBucket: () => object }} site
 * @returns {Promise<{ emailLogo: object|null, emailPicture: object|null }>}
 */
async function loadEmailImages({ db, theme, email, getBucket }) {
  const [emailLogo, emailPicture] = await Promise.all([
    loadCopy(emailLogoSource(theme, email), 'email', getBucket),
    loadSitePicture({ db, email, getBucket }),
  ]);
  return { emailLogo, emailPicture };
}

/**
 * The header picture of one event, with the alternative text its page has.
 *
 * @returns {Promise<{ path: string, width: number, height: number, alt: string }|null>}
 */
async function loadEventPicture({ config, event, getBucket }) {
  if (config?.email?.design !== 'picture' || !event?.image) return null;
  const copy = await loadCopy(event.image, 'emailPicture', getBucket);
  return copy && { ...copy, alt: event.alt || '' };
}

/** The public address of an email copy, or '' for none. */
function emailImageUrl(config, image) {
  const bucket = config?.tierA?.storageBucket;
  if (!bucket || typeof image?.path !== 'string' || !image.path) return '';
  return `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(image.path)}?alt=media`;
}

/** The template values of a header picture. */
function pictureTokens(config, picture) {
  return { header_image_url: emailImageUrl(config, picture), header_image_alt: picture?.alt ?? '' };
}

module.exports = { emailLogoSource, loadEmailImages, loadEventPicture, emailImageUrl, pictureTokens };
