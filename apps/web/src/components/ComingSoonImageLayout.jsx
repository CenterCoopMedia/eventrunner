// The coming-soon page with an image beside the text or behind the page
// (ComingSoon.jsx). It loads only for a page that has an image, so the public
// bundle carries no image layout for the pages that do not.
import { useRef } from 'react';
import { useOverlayOpacity } from '../lib/useOverlayOpacity.js';
import { useDecodedReveal, useSizedImageSources } from '../lib/useImageSizeSrcSet.js';
import { imageLoading } from '../lib/imageLoading.js';

export default function ComingSoonImageLayout({ page, image, details, footer }) {
  const layout = page.imageLayout;
  const background = layout === 'background';
  const focus = { objectPosition: `${page.imageFocusX}% ${page.imageFocusY}%` };
  const rootRef = useRef(null);
  const overlay = useOverlayOpacity(rootRef, page.imageFade, background);
  // The library's display sizes, not the original upload (#333, #1997). It
  // loads first; behind the page it shows only whole.
  const art = useSizedImageSources(page.image);
  const reveal = useDecodedReveal(`${art.src}|${art.srcSet}`);
  const sized = {
    // A library path waits for its manifest (src undefined until then); any
    // other value keeps the URL ComingSoon resolved.
    src: art.path ? art.src : image,
    srcSet: art.srcSet,
    onError: () => {
      reveal.onError();
      art.onError();
    },
    ref: reveal.ref,
    onLoad: reveal.onLoad,
    alt: page.alt,
    ...imageLoading(true),
  };
  // Behind the page only; a picture beside the text is the main picture.
  const hidden = reveal.shown ? null : { opacity: 0 };

  return (
    <div ref={rootRef} className={`coming-soon ${background ? 'relative isolate ' : ''}flex min-h-screen min-h-svh flex-col bg-surface text-text-primary`}>
      {background ? (
        <>
          <img {...sized} sizes={art.srcSet ? '100vw' : undefined} className="absolute inset-0 -z-10 h-full w-full object-cover" style={{ ...focus, ...hidden }} />
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-surface" style={{ opacity: overlay }} />
        </>
      ) : null}
      <main id="main-content" className="flex flex-1 items-center px-md py-2xl">
        <div className="mx-auto w-full max-w-stage">
          {background ? details : (
            <div className="grid items-center gap-xl md:grid-cols-2">
              {/* First in reading order, so it stacks above the text on a phone. */}
              <img
                {...sized}
                sizes={art.srcSet ? '(min-width: 768px) 50vw, 100vw' : undefined}
                className={`aspect-video w-full rounded-brand bg-surface-alt object-cover md:aspect-[4/5]${layout === 'right' ? ' md:order-last' : ''}`}
                style={focus}
              />
              <div className="min-w-0">{details}</div>
            </div>
          )}
        </div>
      </main>
      {footer}
    </div>
  );
}
