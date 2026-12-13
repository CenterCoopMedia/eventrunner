// The display sizes for one image, as React state (issue #333).
//
// `pending` is true while the page reads the image's manifest. A caller
// holds the src back until then: a src set first would start the full
// original download that the sizes exist to avoid. The answer is kept per
// path (lib/mediaSource.js), so an image seen before renders at once.
//
// The publish reads each public image's manifest and ships the copies in
// the bundle (scripts/generate-content.cjs readPublishedImages). An image it
// read has its src and srcset at the first render, so the page's first
// visible picture starts its request with the page instead of after a
// manifest round trip (#1938). An image uploaded since the publish, or one
// the publish did not reach, still reads its manifest here.
//
// A size that fails to load (a copy removed after the manifest was read,
// or a browser without WebP) calls `onError`, which drops the srcset; the
// original then loads as the src.
import { useEffect, useState } from 'react';
import { imageSizes } from '@generated/siteContent.js';
import { imageSizeCopyPath } from 'shared/imageSizes';
import { storageObjectPath } from 'shared/venueFields';
import { formatImageSizeSrcSet, imageBlockSources, imageSizeSrcSet, peekImageSizeSrcSet } from './mediaSource.js';

/** The srcset the publish read for a path, or null when it read none. */
function publishedSrcSet(path) {
  const object = storageObjectPath(path);
  // Own keys only: a stored path can be any text, `constructor` included.
  if (!object || !Object.hasOwn(imageSizes, object)) return null;
  const published = imageSizes[object];
  // A copy whose path cannot be rebuilt names no file, so the whole set is
  // dropped (formatImageSizeSrcSet) and the manifest is read instead.
  return formatImageSizeSrcSet(object, {
    width: published.width,
    sizes: published.copies.map(([target, width]) => ({
      width,
      path: imageSizeCopyPath(object, published.generation, target),
    })),
  });
}

/**
 * @param {unknown} path the original's object path
 * @param {boolean} enabled false for a caller that wants the original only
 * @returns {{ pending: boolean, srcSet: string|undefined, onError: () => boolean }}
 *   onError answers true when it dropped the srcset, false when the
 *   original itself failed
 */
export function useImageSizeSrcSet(path, enabled = true) {
  const known = enabled ? publishedSrcSet(path) ?? peekImageSizeSrcSet(path) : null;
  const [loaded, setLoaded] = useState(() => ({ path, srcSet: known }));
  const [failedFor, setFailedFor] = useState(null);

  useEffect(() => {
    if (!enabled || known !== undefined) return undefined;
    let live = true;
    imageSizeSrcSet(path).then((srcSet) => {
      if (live) setLoaded({ path, srcSet });
    });
    return () => {
      live = false;
    };
  }, [path, enabled, known]);

  const answer = known !== undefined ? known : loaded.path === path ? loaded.srcSet : undefined;
  const offer = typeof answer === 'string' && failedFor !== path;
  return {
    pending: enabled && answer === undefined,
    srcSet: offer ? answer : undefined,
    onError: () => {
      if (!offer) return false;
      setFailedFor(path);
      return true;
    },
  };
}

/** Where the crop centres when the block states no focal point. */
const CENTRE = 50;

/**
 * The `object-position` for one image block. A stored coordinate is CMS data
 * and may be any type or out of range, so each axis is clamped to a
 * percentage and anything unusable falls back to the centre.
 *
 * @param {object} block a cmsContent image block
 * @returns {string} an `object-position` value
 */
export function focalPosition(block) {
  const axis = (value) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.min(100, value))
      : CENTRE;
  return `${axis(block?.focalX)}% ${axis(block?.focalY)}%`;
}

/**
 * The src, srcset and error handler for an image block's url (issue #333).
 *
 * A picked library path resolves to the bucket and offers its display
 * sizes at the real widths its manifest states. Published sizes can be used
 * immediately. Otherwise the src waits for the manifest, so the original
 * is not downloaded first. If a size fails to load, the original loads.
 *
 * @param {unknown} url a block's url, already through isSafeHref
 * @returns {{ path: string|null, src: unknown, srcSet: string|undefined, pending: boolean, onError: () => void }}
 */
export function useSizedImageSources(url) {
  const { src, path } = imageBlockSources(url);
  const display = useImageSizeSrcSet(path, Boolean(path));
  return {
    path,
    src: display.pending ? undefined : src,
    srcSet: display.srcSet,
    pending: display.pending,
    onError: () => {
      display.onError();
    },
  };
}
