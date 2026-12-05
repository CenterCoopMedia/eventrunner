'use strict';

/**
 * The two raster app icons the web manifest lists (#218): 192 and 512
 * pixels square, the sizes Chrome and Android need before a site can be
 * installed. Node only (`node:zlib` through ./png.cjs).
 *
 * The source is the square icon slot, `config/theme.logos.mark`. When it
 * names an uploaded PNG (`branding/{assetId}/{name}.png`, the shape
 * functions/src/media/upload.cjs gives every upload), that object is
 * fetched over its public download URL and resampled to both sizes. Two
 * callers read it: the `appIcon` function (functions/src/public/appIcon.cjs)
 * serves the icons from the live slot, and the deploy scripts write the
 * same icons beside the build (scripts/lib/app-icons.cjs) as the fallback
 * the function redirects to.
 */

const { PngError, encodePng, decodePng, resizeSquare } = require('./png.cjs');

const APP_ICON_SIZES = Object.freeze([192, 512]);

/** Path of one icon file in the build, relative to the site root. */
function appIconPath(size) {
  return `branding/app-icon-${size}.png`;
}

/**
 * Path the manifest lists for one icon. No build file sits there, so
 * Hosting sends the request to the `appIcon` function (firebase.json),
 * which answers from the live square icon slot.
 */
function liveAppIconPath(size) {
  return `app-icon-${size}.png`;
}

const MIN_MARK_SIDE = 512;
const MAX_MARK_SIDE = 4096;
const MAX_MARK_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

const REASONS = Object.freeze({
  placeholder: 'the square icon slot is empty or still the placeholder',
  notUploaded: 'the square icon is not an uploaded file in the branding folder',
  notPng: 'the square icon is an SVG, JPEG, or WebP file; app icons need a PNG',
  noBucket: 'no storage bucket was given',
  tooManyBytes: 'the square icon is larger than 5 MB',
  'not-png': 'the square icon is not a PNG file',
  unsupported: 'the square icon uses a PNG format this build cannot read',
  damaged: 'the square icon file is damaged',
});

/** A reason the icons cannot come from the square icon slot. */
class AppIconError extends Error {}

/**
 * The public download URL of an uploaded square icon, or the reason there
 * is none. Only `branding/{assetId}/{name}.png` qualifies: a flat
 * `branding/x` path is a bundled placeholder, and anything outside
 * `branding/` is not a file the storage rules make public. The host is
 * fixed, so the slot cannot point the fetch anywhere else.
 *
 * @param {{ mark: unknown, bucket: unknown, placeholders?: Set<string> }} args
 * @returns {{ url: string } | { reason: string }}
 */
function markObjectUrl({ mark, bucket, placeholders = new Set() }) {
  const value = typeof mark === 'string' ? mark.trim() : '';
  if (!value || placeholders.has(value)) return { reason: REASONS.placeholder };
  // Starting with `branding/` already rules out a leading `/` and a scheme.
  if (!value.startsWith('branding/') || value.includes('..') || value.split('/').length <= 2) {
    return { reason: REASONS.notUploaded };
  }
  if (!/\.png$/i.test(value)) {
    return { reason: /\.(svg|jpe?g|webp)$/i.test(value) ? REASONS.notPng : REASONS.notUploaded };
  }
  if (typeof bucket !== 'string' || !bucket.trim()) return { reason: REASONS.noBucket };
  return {
    url: `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket.trim())}`
      + `/o/${encodeURIComponent(value)}?alt=media`,
  };
}

/**
 * Both icon sizes from an uploaded PNG. The output is re-encoded from
 * pixels, so no ancillary chunk of the upload (eXIf, tEXt) ships.
 *
 * @param {Buffer} bytes
 * @returns {Array<{ size: number, path: string, bytes: Buffer }>}
 * @throws {AppIconError}
 */
function iconsFromMark(bytes) {
  let image;
  try {
    image = decodePng(bytes, { maxSide: MAX_MARK_SIDE });
  } catch (err) {
    if (!(err instanceof PngError)) throw err;
    // The size limit applies to each side, so the reason names both.
    throw new AppIconError(err.reason === 'too-large'
      ? `the square icon is ${err.width} by ${err.height} pixels; each side must be ${MAX_MARK_SIDE} or less`
      : REASONS[err.reason]);
  }
  if (image.width !== image.height) {
    throw new AppIconError(`the square icon is ${image.width} by ${image.height} pixels; it must be square`);
  }
  if (image.width < MIN_MARK_SIDE) {
    throw new AppIconError(`the square icon is ${image.width} pixels wide; it must be at least ${MIN_MARK_SIDE}`);
  }
  return APP_ICON_SIZES.map((size) => ({
    size,
    path: appIconPath(size),
    bytes: encodePng(resizeSquare({ side: image.width, rgba: image.rgba }, size)),
  }));
}

/** Why a fetch did not return a body, in a few words. */
function downloadFailure(detail) {
  return new AppIconError(`the square icon could not be downloaded (${detail})`);
}

/**
 * GET the mark with a time limit, no redirects, and a byte cap enforced
 * while the body streams, so an oversized file is never held whole.
 */
async function downloadMark(url, { fetchImpl, maxBytes, timeoutMs }) {
  try {
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw downloadFailure(`HTTP ${response.status}`);
    const parts = [];
    let total = 0;
    for await (const part of response.body ?? []) {
      total += part.byteLength;
      if (total > maxBytes) throw new AppIconError(REASONS.tooManyBytes);
      parts.push(Buffer.from(part));
    }
    return Buffer.concat(parts, total);
  } catch (err) {
    if (err instanceof AppIconError) throw err;
    if (err?.name === 'TimeoutError') throw downloadFailure(`no answer in ${timeoutMs / 1000} seconds`);
    throw downloadFailure(err?.cause?.message || err?.message || String(err));
  }
}

/**
 * The icons the square icon slot gives, or the reason it gives none.
 *
 * @param {{ mark: unknown, bucket: unknown, placeholders?: Set<string>,
 *           fetchImpl?: typeof fetch, maxBytes?: number, timeoutMs?: number }} args
 * @returns {Promise<{ mark: string, files: Array<{ size: number, path: string, bytes: Buffer }> }
 *                   | { reason: string }>}
 */
async function iconsForMark({
  mark,
  bucket,
  placeholders,
  fetchImpl = globalThis.fetch,
  maxBytes = MAX_MARK_BYTES,
  timeoutMs = FETCH_TIMEOUT_MS,
}) {
  const target = markObjectUrl({ mark, bucket, placeholders });
  if (!target.url) return { reason: target.reason };
  try {
    const bytes = await downloadMark(target.url, { fetchImpl, maxBytes, timeoutMs });
    return { mark: mark.trim(), files: iconsFromMark(bytes) };
  } catch (err) {
    if (err instanceof AppIconError) return { reason: err.message };
    throw err;
  }
}

module.exports = {
  APP_ICON_SIZES,
  REASONS,
  appIconPath,
  liveAppIconPath,
  markObjectUrl,
  iconsFromMark,
  iconsForMark,
};
