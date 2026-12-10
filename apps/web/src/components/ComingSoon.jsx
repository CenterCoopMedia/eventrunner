// The page a new site shows visitors until its team opens the site
// (lib/launchSource.js). It states what is already true from setup — the
// event's name, its dates, its place — and the one action a visitor can
// take, so a client's link is never a page of starter text. An Owner or
// Editor can change its label, headline, message, image and buttons
// (config/event.comingSoonPage, admin Coming-soon page); each field left
// blank shows the built-in text below.
import { PublicLink as Link } from './PublicLink.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import { usePitchCallOpen } from '../lib/usePitchCallOpen.js';
import { useRegistrationLink } from '../lib/useRegistrationLink.js';
import { assetUrl, brandingSrc } from '../lib/mediaSource.js';
import {
  COMING_SOON_DEFAULT_MESSAGE, backgroundOverlayOpacity, minimumBackgroundOverlay, resolveComingSoonPage,
} from 'shared/comingSoonPage';
import { useLayoutEffect, useRef, useState } from 'react';
import PublicRichText from './PublicRichText.jsx';
import { formatEventDateRange } from '../lib/eventTime.js';
import { RegistrationLink } from './RegistrationAction.jsx';
import { TICKET_ROW_ALIGN_CLASSES, secondaryActionClass } from './controlClasses.js';

// The text colors drawn over a background image, links included.
const TEXT_TOKENS = ['--color-text-primary-rgb', '--color-text-secondary-rgb', '--color-accent-rgb', '--color-accent-strong-rgb'];

function tokenRgb(style, name) {
  const parts = style.getPropertyValue(name).trim().split(/[\s,/]+/).map(Number);
  return parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n)) ? parts.slice(0, 3) : null;
}

/**
 * The surface layer's opacity over a background image. It starts opaque and
 * drops to the fade setting once the page's own colors are read, so the
 * text never draws below AA (shared/comingSoonPage). It reads again when
 * the theme or the light or dark mode changes.
 */
function useOverlayOpacity(ref, fade, active) {
  const [minimum, setMinimum] = useState(1);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!active || !node) return undefined;
    const view = node.ownerDocument.defaultView;
    const read = () => {
      const style = view.getComputedStyle(node);
      const surface = tokenRgb(style, '--color-surface-rgb');
      const texts = TEXT_TOKENS.map((name) => tokenRgb(style, name)).filter(Boolean);
      setMinimum(surface && texts.length ? minimumBackgroundOverlay(surface, texts) : 1);
    };
    read();
    const scheme = view.matchMedia?.('(prefers-color-scheme: dark)');
    scheme?.addEventListener?.('change', read);
    // Theme colors change on the root's attributes, or in a stylesheet the
    // live theme rewrites in the head (event-theme-runtime).
    const themeChange = new view.MutationObserver(read);
    const doc = node.ownerDocument;
    themeChange.observe(doc.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    if (doc.head) themeChange.observe(doc.head, { childList: true, subtree: true, characterData: true });
    return () => {
      scheme?.removeEventListener?.('change', read);
      themeChange.disconnect();
    };
  }, [ref, active]);
  return backgroundOverlayOpacity(minimum, fade);
}

function text(value) {
  return typeof value === 'string' && value.trim() && !value.includes('[Replace]') ? value.trim() : '';
}

export default function ComingSoon() {
  const { eventConfig, theme } = useEventConfig();
  const name = text(eventConfig?.name) || 'Event site';
  const page = resolveComingSoonPage(eventConfig?.comingSoonPage, name);
  const linked = useRegistrationLink();
  const registration = page.showRegistration ? linked : null;
  const pitchOpen = usePitchCallOpen() && page.showPitch;
  useDocumentTitle(page.label);
  const image = page.image ? assetUrl(page.image) : null;
  const layout = image ? page.imageLayout : null;
  const focus = { objectPosition: `${page.imageFocusX}% ${page.imageFocusY}%` };
  const rootRef = useRef(null);
  const overlay = useOverlayOpacity(rootRef, page.imageFade, layout === 'background');

  const days = Array.isArray(eventConfig?.days) ? eventConfig.days : [];
  const dates = days.length ? formatEventDateRange(days, eventConfig?.timezone) : null;
  const venue = text(eventConfig?.venue?.name);
  const city = text(eventConfig?.venue?.city);
  const place = [venue, city].filter(Boolean).join(', ');
  const tagline = text(eventConfig?.tagline);
  const organizer = text(eventConfig?.legal?.operatorName);
  const primary = typeof theme?.logos?.primary === 'string' ? theme.logos.primary.trim() : '';
  const logo = primary.split('/').length > 2 ? brandingSrc(primary) : null;

  const details = (
    <>
      {logo ? <img src={logo} alt={organizer || name} className="mb-xl h-12 w-auto max-w-[12rem] object-contain" /> : null}
      <p className="font-data text-caption font-semibold uppercase tracking-wide text-text-secondary">
        {page.label}
      </p>
      <h1 className="mt-sm font-heading text-nameplate font-semibold text-text-primary text-balance">{page.headline}</h1>
      {dates || place ? (
        <p className="mt-md border-t-hairline border-t-rule-hairline pt-md font-data text-lead text-text-primary">
          {dates ? <time>{dates}</time> : null}
          {dates && place ? <span aria-hidden="true" className="px-xs text-text-secondary">·</span> : null}
          {place ? <span>{place}</span> : null}
        </p>
      ) : null}
      {tagline ? <p className="mt-lg text-lead text-text-secondary text-pretty">{tagline}</p> : null}
      {page.message ? (
        <PublicRichText value={page.message} className="rich-text mt-lg text-body text-text-secondary text-pretty" />
      ) : (
        <p className="mt-lg text-body text-text-secondary text-pretty">{COMING_SOON_DEFAULT_MESSAGE}</p>
      )}
      {registration || pitchOpen ? (
        <div className={`mt-xl flex flex-wrap gap-sm ${TICKET_ROW_ALIGN_CLASSES[registration?.button?.align] ?? ''}`.trimEnd()}>
          {registration ? <RegistrationLink action={registration} placement="lead" /> : null}
          {pitchOpen ? <Link to="/pitch" className={secondaryActionClass}>Pitch a session</Link> : null}
        </div>
      ) : null}
    </>
  );
  const inline = layout === 'left' || layout === 'right';

  return (
    <div ref={rootRef} className={`coming-soon ${layout === 'background' ? 'relative isolate ' : ''}flex min-h-screen min-h-svh flex-col bg-surface text-text-primary`}>
      {layout === 'background' ? (
        <>
          <img src={image} alt={page.alt} className="absolute inset-0 -z-10 h-full w-full object-cover" style={focus} />
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-surface" style={{ opacity: overlay }} />
        </>
      ) : null}
      <main id="main-content" className="flex flex-1 items-center px-md py-2xl">
        <div className="mx-auto w-full max-w-stage">
          {inline ? (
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
          ) : details}
        </div>
      </main>
      <footer className="border-t-hairline border-t-rule-hairline px-md py-md">
        <div className="mx-auto flex w-full max-w-stage flex-wrap items-center justify-between gap-sm font-data text-caption text-text-secondary">
          <span>{organizer ? `Presented by ${organizer}` : name}</span>
          <Link to="/admin" className="underline underline-offset-2">Organizer sign-in</Link>
        </div>
      </footer>
    </div>
  );
}
