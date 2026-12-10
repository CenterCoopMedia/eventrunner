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
import { COMING_SOON_DEFAULT_MESSAGE, resolveComingSoonPage } from 'shared/comingSoonPage';
import { useEffect, useRef, useState } from 'react';
import PublicRichText from './PublicRichText.jsx';
import { formatEventDateRange } from '../lib/eventTime.js';
import { RegistrationLink } from './RegistrationAction.jsx';
import { TICKET_ROW_ALIGN_CLASSES, secondaryActionClass } from './controlClasses.js';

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
    let stop = null;
    let cancelled = false;
    import('../lib/comingSoonOverlay.js').then(({ watchMinimumOverlay }) => {
      if (!cancelled) stop = watchMinimumOverlay(node, setMinimum);
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [ref, active]);
  return minimum + (1 - minimum) * (fade / 100);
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
