// The display sizes for one image, as React state (issue #333).
//
// `pending` is true while the page reads the image's manifest. A caller
// holds the src back until then: a src set first would start the full
// original download that the sizes exist to avoid. The answer is kept per
// path (lib/mediaSource.js), so an image seen before renders at once, and
// an image the publish read renders at once on its first visit (#1938).
//
// A size that fails to load (a copy removed after the manifest was read,
// or a browser without WebP) calls `onError`, which drops the srcset; the
// original then loads as the src.
import { useEffect, useState } from 'react';
import { imageBlockSources, imageSizeSrcSet, peekImageSizeSrcSet } from './mediaSource.js';
import { THEME_MODE_POLICIES } from 'shared/themeAppearance';
import { prefersDark } from './modeRuntime.js';

/**
 * @param {unknown} path the original's object path
 * @param {boolean} enabled false for a caller that wants the original only
 * @returns {{ pending: boolean, srcSet: string|undefined, onError: () => boolean }}
 *   onError answers true when it dropped the srcset, false when the
 *   original itself failed
 */
export function useImageSizeSrcSet(path, enabled = true) {
  const known = enabled ? peekImageSizeSrcSet(path) : null;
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

/**
 * Shows a picture only once it is loaded and decoded (issue #1997), so a slow
 * connection never paints it half downloaded, top band first. Only for a
 * picture behind the page: hidden, a picture is no largest-paint candidate
 * until the page's JS runs, so a page's main picture (the home hero, a
 * coming-soon picture beside the text) keeps its progressive paint.
 *
 * `key` names the current source (src and srcset): a new source hides it
 * again until that one is ready. A picture already complete when it mounts
 * (from the cache) shows at once. One that fails shows too, so its alt text
 * reaches the reader; a size that fails hands over to the original, whose
 * new key hides it again until it loads. It is hidden with opacity, so a
 * screen reader still has its description.
 *
 * @param {string} key the current src and srcset
 * @returns {{ shown: boolean, ref: (img: HTMLImageElement|null) => void, onLoad: (event: Event) => void, onError: () => void }}
 */
export function useDecodedReveal(key) {
  const [readyFor, setReadyFor] = useState(null);
  const reveal = (img) => {
    if (readyFor === key) return;
    const done = () => setReadyFor(key);
    if (typeof img.decode === 'function') img.decode().then(done, done);
    else done();
  };
  return {
    shown: readyFor === key,
    ref: (img) => {
      if (img && img.complete && img.naturalWidth > 0) reveal(img);
    },
    onLoad: (event) => reveal(event.currentTarget),
    onError: () => setReadyFor(key),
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

/**
 * A picture with a version made for dark mode (#2055): the day picture's
 * sources, and the `<source>` that shows the night one on a dark page.
 * The page's HTML chooses, so the prerendered page and its preload ask
 * for one picture only, and a site that follows the reader's system
 * switches with it. A site that is always light never names the night
 * picture; one that is always dark always shows it. The shown picture waits
 * for its display sizes, so its original never downloads first.
 *
 * @param {unknown} dayUrl the picture's url
 * @param {unknown} nightUrl the picture for dark, or nothing
 * @param {unknown} modePolicy config/theme.mode
 * @returns {{ day: ReturnType<typeof useSizedImageSources>,
 *   source: { media: string, srcSet: string|undefined }|null }}
 */
export function useModePicture(dayUrl, nightUrl, modePolicy) {
  const policy = THEME_MODE_POLICIES.includes(modePolicy) ? modePolicy : 'light';
  const shown = typeof nightUrl === 'string' && nightUrl.trim() && dayUrl && policy !== 'light' ? nightUrl.trim() : null;
  const day = useSizedImageSources(dayUrl);
  const night = useSizedImageSources(shown);
  if (!shown) return { day, source: null };
  // Only the picture the page shows waits for its sizes. Until they are
  // known neither candidate is named, so the shown picture is the first
  // one asked for; the other joins when its own sizes are known.
  const pending = policy === 'dark' || prefersDark() ? night.pending : day.pending;
  const dayReady = !pending && !day.pending;
  return {
    day: {
      ...day,
      pending,
      src: dayReady ? day.src : undefined,
      srcSet: dayReady ? day.srcSet : undefined,
      onError: () => {
        night.onError();
        day.onError();
      },
    },
    source: {
      media: policy === 'dark' ? 'all' : '(prefers-color-scheme: dark)',
      srcSet: pending || night.pending ? undefined : night.srcSet ?? night.src,
      path: night.path,
    },
  };
}
