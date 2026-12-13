import { imageDimensions } from '@generated/siteContent.js';
import { storageObjectPath } from 'shared/venueFields';

/**
 * The width and height the publish read for an uploaded image
 * (scripts/generate-content.cjs readPublishedImages), or undefined for an
 * image uploaded since the publish. Given to an <img> as its width and
 * height, they let the page draw the image's final box before the file
 * arrives, so nothing around it moves when it does.
 *
 * @param {unknown} path a Storage object path
 * @returns {{ width: number, height: number } | undefined}
 */
export function storedImageSize(path) {
  const size = imageDimensions[storageObjectPath(path)];
  return size?.width > 0 && size?.height > 0 ? size : undefined;
}

/**
 * The box a loaded image takes in a column, under a height cap: its own size,
 * scaled down to fit the column and the cap, never up. For an image whose
 * width and height are both auto, where the width and height attributes
 * alone do not hold that box before the file arrives. Undefined without a
 * stored size, so the image sizes itself as before.
 *
 * @param {{ width: number, height: number } | undefined} size
 * @param {string} maxHeight the height cap, a CSS length
 */
export function imageBoxStyle(size, maxHeight) {
  if (!(size?.width > 0 && size?.height > 0)) return undefined;
  return {
    width: `min(${size.width}px, 100%, calc(${maxHeight} * ${size.width} / ${size.height}))`,
    aspectRatio: `${size.width} / ${size.height}`,
  };
}
