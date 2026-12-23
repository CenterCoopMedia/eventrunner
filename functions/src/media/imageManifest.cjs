'use strict';

const { imageSizePaths, readImageSizeManifest } = require('shared/imageSizes');

/** A page waits this long for a logo's size, then draws its box at full width. */
const SIZE_WAIT_MS = 1000;

/**
 * The size manifest that the upload trigger writes beside an upload
 * (imageSizes.cjs), or null when there is none yet or it cannot be read.
 *
 * @param {unknown} source the original's object path
 * @param {() => object} getBucket
 */
async function loadImageManifest(source, getBucket) {
  const paths = imageSizePaths(source);
  if (!paths) return null;
  try {
    const [buffer] = await getBucket().file(paths.manifest).download();
    return readImageSizeManifest(source, JSON.parse(buffer.toString('utf8')));
  } catch {
    return null;
  }
}

/**
 * The width and height of an upload, or null when they are not known in time.
 *
 * @returns {Promise<{ width: number, height: number }|null>}
 */
async function loadImageSize(source, getBucket, waitMs = SIZE_WAIT_MS) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs, null); });
  const { width, height } = await Promise.race([loadImageManifest(source, getBucket), late]) ?? {};
  clearTimeout(timer);
  return width && height ? { width, height } : null;
}

module.exports = { loadImageManifest, loadImageSize };
