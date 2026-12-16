// The coming-soon page with an image beside the text or behind the page
// (ComingSoon.jsx). It loads only for a page that has an image, so the public
// bundle carries no image layout for the pages that do not.
import { useRef } from 'react';
import './comingSoonNight.css';
import { useOverlayOpacity } from '../lib/useOverlayOpacity.js';
import { useDecodedReveal, useModePicture } from '../lib/useImageSizeSrcSet.js';
import { imageAspect } from '../lib/mediaSource.js';

// The original upload (the srcset's last candidate, #333) leaves the list
// when a copy at least 1280 px wide exists: a cover picture on a tall phone
// asks for more pixels than its width, and would otherwise pick a 3 MB
// original over the 200 KB copy (#1997). The original stays the src, the
// last resort when no size loads.
const LARGEST_COPY_KEPT = 1280;
function withoutOriginal(srcSet) {
  if (!srcSet) return srcSet;
  const candidates = srcSet.split(', ');
  const copies = candidates.slice(0, -1);
  const wide = copies.some((candidate) => Number.parseInt(candidate.split(' ').pop(), 10) >= LARGEST_COPY_KEPT);
  return wide ? copies.join(', ') : srcSet;
}

export default function ComingSoonImageLayout({ page, image, details, footer, look = false, modePolicy }) {
  const layout = page.imageLayout;
  const background = layout === 'background';
  const focus = { objectPosition: `${page.imageFocusX}% ${page.imageFocusY}%` };
  const rootRef = useRef(null);
  const overlay = useOverlayOpacity(rootRef, page.imageFade, background);
  // The library's display sizes, not the original upload (#333, #1997);
  // behind the page it shows only whole. No fetch priority: the Firebase
  // SDK, and with it a staff member opening the site, waits for such a
  // picture (lib/firebaseLoader.js).
  // On a dark page the picture made for dark takes its place (#2055).
  const { day: art, source: night } = useModePicture(page.image, page.imageDark, modePolicy);
  const reveal = useDecodedReveal(`${art.src}|${art.srcSet}|${night?.srcSet ?? ''}`);
  const sized = {
    // A library path waits for its manifest (src undefined until then); any
    // other value keeps the URL ComingSoon resolved.
    src: art.path ? art.src : image,
    srcSet: withoutOriginal(art.srcSet),
    onError: () => {
      reveal.onError();
      art.onError();
    },
    ref: reveal.ref,
    onLoad: reveal.onLoad,
    alt: page.alt,
  };
  // object-cover fills the box, so a wide picture in a tall box needs the
  // box's height times its aspect in width, not just the box width. Behind
  // the page the box is at least the screen (100vh); beside the text it is
  // 16:9 on a phone and 4:5 at half width from md. Without a known aspect
  // the box width stands.
  const aspect = art.srcSet ? imageAspect(page.image) : undefined;
  const behindSizes = aspect ? `max(100vw, ${(100 * aspect).toFixed(1)}vh)` : '100vw';
  const besideSizes = aspect
    ? `(min-width: 768px) max(50vw, ${(62.5 * aspect).toFixed(1)}vw), max(100vw, ${(56.25 * aspect).toFixed(1)}vw)`
    : '(min-width: 768px) 50vw, 100vw';
  // Behind the page only; a picture beside the text is the main picture.
  const hidden = reveal.shown ? null : { opacity: 0 };
  const shown = (img, sizes) => night ? (
    <picture className="contents">
      <source media={night.media} srcSet={withoutOriginal(night.srcSet)} sizes={sizes} />
      {img}
    </picture>
  ) : img;

  return (
    <div ref={rootRef} className={`coming-soon ${background ? `coming-soon--behind ${look ? 'coming-soon--look ' : ''}relative isolate ` : ''}flex min-h-screen min-h-svh flex-col bg-surface text-text-primary`}>
      {background ? (
        <>
          {shown(<img {...sized} sizes={art.srcSet ? behindSizes : undefined} className="absolute inset-0 -z-10 h-full w-full object-cover" style={{ ...focus, ...hidden }} />, behindSizes)}
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-surface" style={{ opacity: overlay }} />
        </>
      ) : null}
      <main id="main-content" className="flex flex-1 items-center px-md py-2xl">
        <div className="mx-auto w-full max-w-stage">
          {background ? details : (
            <div className="grid items-center gap-xl md:grid-cols-2">
              {/* First in reading order, so it stacks above the text on a phone. */}
              {shown(<img
                {...sized}
                sizes={art.srcSet ? besideSizes : undefined}
                className={`${night ? 'coming-soon__night' : 'bg-surface-alt'} aspect-video w-full rounded-brand object-cover md:aspect-[4/5]${layout === 'right' ? ' md:order-last' : ''}`}
                style={focus}
              />, besideSizes)}
              <div className="min-w-0">{details}</div>
            </div>
          )}
        </div>
      </main>
      {footer}
    </div>
  );
}
