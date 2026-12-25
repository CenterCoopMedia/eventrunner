import WayfindingIcon from './editorial/WayfindingIcon.jsx';
import { focalPosition, useModePicture } from '../lib/useImageSizeSrcSet.js';
import { isSafeHref } from '../lib/sanitizeHtml.js';
import { useImageRetry } from '../lib/useImageRetry.js';
import ImageFigure from './media/ImageFigure.jsx';
import { imageLoading } from '../lib/imageLoading.js';
import { Suspense, lazy, useRef } from 'react';
import { useOverlayOpacity } from '../lib/useOverlayOpacity.js';
import { revealWords } from './WordReveal.jsx';
import { accentOwnLine as takesOwnLine, findAccentWords } from 'shared/themeAppearance';

import ScrollCue from './ScrollCue.jsx';
import { NIGHT_EDGE_CSS } from './eventHeroNight.js';

// The specks of a lively site, loaded only for one (#2055). They sit out of
// the flow, so their arrival moves nothing; the scroll cue takes room, so it
// is drawn with the hero.
const Specks = lazy(() => import('./Specks.jsx'));


// Written out whole: Tailwind keeps a layered rule only for a class name it
// finds in the source (tailwind.config.js content).
const LAYOUT_CLASSES = Object.freeze({
  image: 'event-hero--image',
  banner: 'event-hero--band event-hero--banner',
  stacked: 'event-hero--band event-hero--stacked',
});

// One live content contract; each preset composes its own artwork and marks.
// Home owns the h1. Schedule's compact treatment supplies artwork only;
// its page introduction owns the event dateline. A Banner block (#1453)
// draws further down a page, so it passes `lazy` and its picture waits.
export default function EventHero({
  name,
  dates,
  place,
  tagline,
  image,
  compact = false,
  lazy = false,
  nameAs: Name = 'p',
  nameId,
  logo = null,
  logoSize,
  logoPlacement = 'off',
  layout = 'split',
  fade = 50,
  // The site style (#2055): movement draws the word reveal, the specks
  // (lively) and the scroll cue to `scrollCueTarget`; the handwritten
  // accent sets `accentWords` of the name, or its last word. Absent, the
  // hero is as it was.
  siteStyle = null,
  accentWords = '',
  accentOwnLine,
  scrollCueTarget = null,
  // A style's own arrangement (#550). 'wall-label', Gallery: the name and dates
  // stand above the picture, and the rest hangs beside it on a label that names
  // the event again, for the eye only. 'lower-third', Listings: the name and
  // dates stand on solid plates at the picture's foot, the rest under them.
  // 'title-page', Playbill: all the words are on a page of their own beside the
  // picture, as in an open program.
  // 'tiles', Mosaic: the words stand on a color beside the picture. Where there
  // is none, a wall of tiles has its place (siteLookMosaic.css), and the name's
  // length picks one of the twelve walls.
  form = null,
  // config/theme.mode: a dark page shows the block's darkUrl (#2055).
  modePolicy,
  children,
}) {
  const movement = siteStyle?.movement ?? 'off';
  const accent = siteStyle?.headlineAccent === 'handwritten';
  // With the highlighted words on a line of their own, the rest of the
  // name is a shorter line, so the title is sized to that line's length
  // (siteLook.css) and not to the panel's usual share.
  const nameText = typeof name === 'string' ? name : typeof name?.props?.children === 'string' ? name.props.children : '';
  const nameWords = nameText.trim().split(/\s+/).filter(Boolean);
  const ownLine = accent && takesOwnLine(nameWords, accentWords, accentOwnLine);
  const found = ownLine ? findAccentWords(nameWords, accentWords) : null;
  const lineChars = found
    ? Math.max(nameWords.slice(0, found[0]).join(' ').length, nameWords.slice(found[1] + 1).join(' ').length)
    : 0;
  // The organizer's logo above the name, or in its place (#1167). The name
  // stays in the document as the heading either way, so assistive tech and
  // search read the event name. A logo that fails twice leaves the name in
  // view (lib/useImageRetry.js).
  const logoRetry = useImageRetry(logo, { holdOffline: logoPlacement !== 'instead' });
  const showLogo = Boolean(logo) && logoPlacement !== 'off' && !logoRetry.failed;
  const nameHidden = showLogo && logoPlacement === 'instead';
  const alt = typeof image?.alt === 'string' ? image.alt.trim() : '';
  const src = image?.url && isSafeHref(image.url) && alt ? image.url : null;
  // On a dark page a picture made for dark takes the day one's place in
  // the same box, so a mode switch moves nothing. The caption and alt
  // stay the day picture's: both show one scene.
  const { day: art, source: night } = useModePicture(src, image?.darkUrl && isSafeHref(image.darkUrl) ? image.darkUrl : null, modePolicy);
  // Where the picture sits (shared/themeAppearance THEME_HERO_LAYOUTS):
  // beside the copy, behind it, in a band above it, or below it. The image
  // layout covers the picture with the surface-colored layer the
  // coming-soon page uses, so the text reads at AA in light and dark
  // whatever the photograph (lib/backgroundOverlay.js).
  const shownLayout = src && !compact ? layout : 'split';
  const fullImage = shownLayout === 'image';
  const label = form === 'wall-label' && shownLayout === 'split';
  const third = form === 'lower-third' && shownLayout === 'split';
  const titlePage = form === 'title-page' && shownLayout === 'split';
  const tiles = form === 'tiles' && shownLayout === 'split';
  // Over a full-width photo a caption is plain text below it: hover and
  // overlay captions stay with the split layout.
  const placement = (shownLayout !== 'split' || third || titlePage) && ['hover', 'overlay'].includes(image?.captionMode)
    ? { ...image, captionMode: 'below' } : image;
  const rootRef = useRef(null);
  const scrim = useOverlayOpacity(rootRef, fade, fullImage);
  // The artwork can fill the whole hero on a phone, and a style can give it
  // the full width at any size, so the slot is stated as the viewport.
  const artImage = <img className="event-hero__art" src={art.src} srcSet={art.srcSet} sizes={art.srcSet ? '100vw' : undefined} onError={art.onError} alt={alt} style={{ objectPosition: focalPosition(image), ...(art.pending ? { visibility: 'hidden' } : null) }} {...imageLoading(!lazy)} />
  const figure = src ? <ImageFigure
    placement={placement}
    assetPath={art.path}
    className="event-hero__figure"
    mediaClassName="event-hero__media"
    legacyCaptionClass="event-hero__caption"
  >
      {night ? (
        <picture className="contents">
          <source media={night.media} srcSet={night.srcSet} sizes="100vw" />
          {artImage}
        </picture>
      ) : artImage}
      {image.demoTransitSign ? (
        <div className="event-hero__sign" aria-hidden="true">
          <WayfindingIcon name="transit" /><span>→</span>
        </div>
      ) : null}
      <svg className="event-hero__route" viewBox="0 0 1200 110" preserveAspectRatio="none" fill="none" aria-hidden="true">
        <path d="M-10 82H675C722 82 720 30 767 30H1210" />
        <circle cx="185" cy="82" r="9" /><circle cx="545" cy="82" r="9" /><circle cx="1040" cy="30" r="9" />
      </svg>
      <svg className="event-hero__press" viewBox="0 0 100 100" fill="none" aria-hidden="true">
        <circle cx="50" cy="50" r="35" /><path d="M50 4V22M50 78V96M4 50H22M78 50H96M35 50H65M50 35V65" />
      </svg>
  </ImageFigure> : null;
  if (compact) return figure ? (
    <div className="event-hero event-hero--illustrated event-hero--compact">{figure}</div>
  ) : null;
  const words = movement !== 'off' || accent ? revealWords(name, { accent, accentWords, ownLine: accentOwnLine }) : name;
  const details = (
    <>
      {typeof tagline === 'string' && tagline.trim() ? <p className="event-hero__tagline font-body">{tagline}</p> : null}
      {children}
    </>
  );
  // The wall's title is as large as its one line allows. It gets smaller for
  // its longest word, but not below a readable size (siteLook.css).
  const wordStyle = label ? { '--hero-title-chars': Math.max(8, nameText.trim().length), '--hero-title-word-chars': Math.max(4, ...nameWords.map((word) => word.length)) }
    : tiles ? { '--tile-wall': nameText.length } : undefined;
  return (
    <div
      ref={rootRef}
      style={wordStyle}
      className={[
        'event-hero',
        src ? 'event-hero--illustrated' : '',
        night ? 'event-hero--night' : '',
        LAYOUT_CLASSES[shownLayout] ?? '',
        label ? 'event-hero--label' : '',
        third ? 'event-hero--third' : '',
        titlePage ? 'event-hero--page' : '',
        tiles ? 'event-hero--tiles' : '',
      ].filter(Boolean).join(' ')}
    >
      {fullImage ? <div className="event-hero__scrim" aria-hidden="true" style={{ opacity: scrim }} />
        : shownLayout === 'split' && src ? <div className="event-hero__veil" aria-hidden="true" /> : null}
      {night ? <style>{NIGHT_EDGE_CSS}</style> : null}
      {figure}
      {movement === 'lively' ? <Suspense fallback={null}><Specks /></Suspense> : null}
      <div className="event-hero__copy">
        {showLogo ? (
          <img key={logoRetry.attempt} className="event-hero__logo mb-sm block" src={logo} width={logoSize?.width} height={logoSize?.height} alt="" style={logoRetry.held ? { visibility: 'hidden' } : undefined} onError={logoRetry.onError} />
        ) : null}
        {name ? <Name id={nameId} className={`event-hero__title font-heading${lineChars ? ' event-hero__title--fit-line' : ''}${nameHidden ? ' sr-only' : ''}`} style={lineChars ? { '--hero-title-line-chars': lineChars } : undefined}>{third ? <span>{words}</span> : words}</Name> : null}
        {dates || place ? (
          <p className="event-hero__dateline font-data">
            {dates ? <span>{dates}</span> : null}
            {dates && place ? <span aria-hidden="true">·</span> : null}
            {place ? <span>{place}</span> : null}
          </p>
        ) : null}
        {label ? (
          <div className="event-hero__label">
            <div aria-hidden="true">
              {nameHidden ? null : <p className="font-heading text-h3 font-semibold">{name}</p>}
              {[dates, place].filter(Boolean).map((fact) => <p key={fact} className="text-text-secondary">{fact}</p>)}
            </div>
            {details}
          </div>
        ) : third ? <div className="event-hero__under">{details}</div> : details}
        {movement !== 'off' && scrollCueTarget ? <ScrollCue target={scrollCueTarget} /> : null}
      </div>
    </div>
  );
}
