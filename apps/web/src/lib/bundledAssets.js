/** Demo images ship with every build and never need a Storage request. */
export function bundledDemoAssetUrl(value) {
  if (typeof value !== 'string') return null;
  const path = value.trim();
  if (!/^(?:demo\/(?:speakers\/|sponsors\/)?[a-z0-9-]+\.webp|branding\/demo-venue-plan\.svg)$/.test(path)) {
    return null;
  }
  return `${import.meta.env.BASE_URL}${path}`;
}

/**
 * The size of the demo's Recap picture. No publish reads it, because the file
 * is not in Storage. `fromFile` as in readPublishedImages: it has no copies.
 */
export const BUNDLED_IMAGE_SIZES = { 'hero/nclocal-summit.jpg': { width: 950, height: 535, fromFile: true } };
