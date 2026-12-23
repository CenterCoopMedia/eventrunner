// One asset thumbnail. A media_assets row stores an object PATH, not a URL,
// so every rendering site would otherwise repeat the same resolve-and-guard
// dance; this component owns it, including the "the object is gone from the
// bucket while its row survives" case, which arrives as a load error rather
// than a resolve failure now that URLs are built rather than fetched
// (lib/mediaSource.js).
//
// A failed image shows a short message to people who can replace it.
// Decorative images stay silent. Their nearby text supplies the context,
// so a missing sponsor logo does not add a technical message for visitors.
//
// `decorative` is the caller's statement that this image carries no
// information of its own (it is the `alt=""` case, and the two go together).
// A miss then draws nothing at all and says nothing to a screen reader. It
// still occupies the slot, because the layout around it — the sponsor
// wall's mark box, for one — is what sizes that slot, so a silent miss
// leaves an empty frame holding its place instead of collapsing the wall.
//
// DISPLAY SIZES (issue #333). A caller that knows how wide its slot is
// passes `sizes`, and the image then offers the WebP sizes the function
// writes beside an upload, each at the real width its manifest states
// (lib/useImageSizeSrcSet.js). The src waits for the manifest, so the
// original is not downloaded first. The original stays the src. If a size fails to
// load (an upload from before the feature, one still being processed, or
// one the function refused), the image drops the srcset and loads the
// original, and only a failure of the original is a miss. With no `sizes`
// the image is the original alone: an editor's preview shows an upload
// seconds old, before its sizes exist.
import { assetUrl } from '../../lib/mediaSource.js';
import { useImageSizeSrcSet } from '../../lib/useImageSizeSrcSet.js';
import { useImageRetry } from '../../lib/useImageRetry.js';
import { storedImageSize } from '../../lib/storedImageSize.js';
import { imageLoading } from '../../lib/imageLoading.js';

/**
 * THE CALLER'S BOX DECIDES THE SIZE. The <img> carries the width and height
 * the publish read for the upload (lib/storedImageSize.js), so a box that
 * takes the image's own size draws it before the file arrives; a box with a
 * size of its own overrides them. The <span> that stands in for a missing
 * image states no size. The sponsor wall's `.logo-wall__mark` box, for one, sets
 * the size from the tier's own token, and the image and the miss both fill
 * whatever box they land in. A caller that sizes nothing gets a slot that
 * collapses when the object is missing, which is the caller's decision to
 * make and not this component's to guess.
 *
 * @param {{
 *   path: unknown,
 *   alt?: string,
 *   className?: string,
 *   decorative?: boolean,  // the image carries no information; a miss is silent
 *   sizes?: string,        // the slot's width, for the display sizes
 *   style?: object,        // inline size the caller computes, e.g. a box held before load
 *   size?: { width: number, height: number }|null,  // the image's own size, for an upload newer than the publish
 *   priority?: boolean,    // the page's first visible image; loads at once (lib/imageLoading.js)
 * }} props
 */
export default function AssetImage({ path, alt = '', className = '', decorative = false, sizes, style, size: givenSize, priority = false }) {
  const url = assetUrl(path);
  const display = useImageSizeSrcSet(path, Boolean(sizes) && Boolean(url));
  // Once the sizes are exhausted, the original gets one retry before it is a
  // miss (lib/useImageRetry.js). A new path starts fresh, so one missing
  // object does not poison the slot for everything chosen after it.
  const retry = useImageRetry(url, { holdOffline: decorative });
  const size = storedImageSize(path) ?? givenSize;

  if (!url || retry.failed) {
    if (decorative) {
      // The slot, and nothing in it. aria-hidden because there is nothing
      // here to hear either: a decorative image's absence is not content.
      return <span aria-hidden="true" className={`block ${className}`} />;
    }
    return (
      <span
        className={`flex items-center justify-center bg-surface-alt p-2 text-center text-xs text-text-secondary ${className}`}
      >
        This image could not load. Try again.
      </span>
    );
  }
  return (
    <img
      key={retry.attempt}
      src={display.pending ? undefined : url}
      srcSet={display.srcSet}
      sizes={display.srcSet ? sizes : undefined}
      alt={alt}
      width={size?.width}
      height={size?.height}
      {...imageLoading(priority)}
      className={className}
      // Hidden only while the manifest is read, so the alt text does not
      // flash in the slot before the picture.
      // Also with no connection, where the box stays and the file does not come.
      style={display.pending || retry.held ? { ...style, visibility: 'hidden' } : style}
      onError={() => {
        if (!display.onError()) retry.onError();
      }}
    />
  );
}
