// The coming-soon page with an image beside the text or behind the page
// (ComingSoon.jsx). It loads only for a page that has an image, so the public
// bundle carries no image layout for the pages that do not.
import { useEffect, useRef, useState } from 'react';
import { watchMinimumOverlay } from '../lib/comingSoonOverlay.js';

/**
 * The surface layer's opacity over a background image. It starts opaque,
 * which always reads at AA, and drops to the fade setting once
 * lib/comingSoonOverlay.js has read the page's own colors.
 */
function useOverlayOpacity(ref, fade, active) {
  const [minimum, setMinimum] = useState(1);
  useEffect(() => {
    const node = ref.current;
    if (!active || !node) return undefined;
    return watchMinimumOverlay(node, setMinimum);
  }, [ref, active]);
  return minimum + (1 - minimum) * (fade / 100);
}

export default function ComingSoonImageLayout({ page, image, details, footer }) {
  const layout = page.imageLayout;
  const background = layout === 'background';
  const focus = { objectPosition: `${page.imageFocusX}% ${page.imageFocusY}%` };
  const rootRef = useRef(null);
  const overlay = useOverlayOpacity(rootRef, page.imageFade, background);

  return (
    <div ref={rootRef} className={`coming-soon ${background ? 'relative isolate ' : ''}flex min-h-screen min-h-svh flex-col bg-surface text-text-primary`}>
      {background ? (
        <>
          <img src={image} alt={page.alt} className="absolute inset-0 -z-10 h-full w-full object-cover" style={focus} />
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-surface" style={{ opacity: overlay }} />
        </>
      ) : null}
      <main id="main-content" className="flex flex-1 items-center px-md py-2xl">
        <div className="mx-auto w-full max-w-stage">
          {background ? details : (
            <div className="grid items-center gap-xl md:grid-cols-2">
              {/* First in reading order, so it stacks above the text on a phone. */}
              <img
                src={image}
                alt={page.alt}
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
