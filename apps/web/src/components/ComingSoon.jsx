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
import { storedImageSize } from '../lib/storedImageSize.js';
import { comingSoonDefaultMessage, resolveComingSoonPage } from 'shared/comingSoonPage';
import { Suspense, lazy, useEffect, useLayoutEffect, useRef } from 'react';
import { resolveSiteStyle, siteLookInUse } from 'shared/themeAppearance';
import { watchSiteMotion } from '../lib/siteMotionWatch.js';
import { revealWords } from './WordReveal.jsx';
import './siteMotion.css';
import { linkSiteLook } from './siteLookSheet.js';
import PublicRichText from './PublicRichText.jsx';
import { formatEventDateRange } from '../lib/eventTime.js';
import { RegistrationLink } from './RegistrationAction.jsx';
import { TICKET_ROW_ALIGN_CLASSES, secondaryActionClass } from './controlClasses.js';

const SHELL = 'coming-soon flex min-h-screen min-h-svh flex-col bg-surface text-text-primary';

function PlainLayout({ details, footer }) {
  return (
    <div className={SHELL}>
      <main id="main-content" className="flex flex-1 items-center px-md py-2xl">
        <div className="mx-auto w-full max-w-stage">{details}</div>
      </main>
      {footer}
    </div>
  );
}

// A page with an image loads its layout on demand. If that file fails to
// load, the page still shows, without the image.
const ImageLayout = lazy(() => import('./ComingSoonImageLayout.jsx').catch(() => ({ default: PlainLayout })));

function text(value) {
  return typeof value === 'string' && value.trim() && !value.includes('[Replace]') ? value.trim() : '';
}

// The label's size and lean (#2090, shared/comingSoonPage). A lean is a
// still turn, never a motion, so reduced motion has nothing to stop. It is
// an inline style, which costs the public stylesheet no bytes.
const LABEL_SIZES = { small: 'text-caption', medium: 'text-body', large: 'text-lead' };
const LABEL_TILTS = { left: '-2deg', right: '2deg' };
// The dates and place line: medium is the size it always had, then the next
// two steps of the type scale.
const DATE_SIZES = { medium: 'text-lead', large: 'text-h3', xlarge: 'text-h2' };

export default function ComingSoon() {
  const { eventConfig, features, theme } = useEventConfig();
  // The site's movement (#2055) plays here too: the headline's words and
  // the page's entrance.
  const headlineRef = useRef(null);
  useEffect(() => watchSiteMotion(headlineRef.current), []);
  const lookInUse = siteLookInUse(theme);
  const preset = theme?.preset;
  useLayoutEffect(() => { if (lookInUse) linkSiteLook(preset); }, [lookInUse, preset]);
  const { movement, headlineAccent } = resolveSiteStyle(theme);
  const accent = headlineAccent === 'handwritten';
  const name = text(eventConfig?.name) || 'Event site';
  const page = resolveComingSoonPage(eventConfig?.comingSoonPage, name);
  const linked = useRegistrationLink();
  // Both buttons belong to a conference. A site that runs only small events (ADR
  // 0012) can still hold their settings from before, and its admin has none of them.
  const conference = features?.events !== true;
  const registration = conference && page.showRegistration ? linked : null;
  const pitchOpen = usePitchCallOpen() && conference && page.showPitch;
  useDocumentTitle(page.label);
  const image = page.image ? assetUrl(page.image) : null;

  const days = Array.isArray(eventConfig?.days) ? eventConfig.days : [];
  const dates = days.length ? formatEventDateRange(days, eventConfig?.timezone) : null;
  const venue = text(eventConfig?.venue?.name);
  const city = text(eventConfig?.venue?.city);
  const place = [venue, city].filter(Boolean).join(', ');
  const tagline = text(eventConfig?.tagline);
  const organizer = text(eventConfig?.legal?.operatorName);
  const primary = typeof theme?.logos?.primary === 'string' ? theme.logos.primary.trim() : '';
  const logo = primary.split('/').length > 2 ? brandingSrc(primary) : null;
  const logoSize = storedImageSize(primary);

  // The one place the buttons show: after the message by default, or under
  // the dates when the organizer puts them first (#2006). No buttons, no row.
  const actions = registration || pitchOpen ? (
    <div className={`${page.actionsFirst ? 'mt-lg' : 'mt-xl'} flex flex-wrap gap-sm ${TICKET_ROW_ALIGN_CLASSES[registration?.button?.align] ?? ''}`.trimEnd()}>
      {registration ? <RegistrationLink action={registration} placement="lead" /> : null}
      {pitchOpen ? <Link to="/pitch" className={secondaryActionClass}>Pitch a session</Link> : null}
    </div>
  ) : null;

  const details = (
    <>
      {logo ? <img src={logo} width={logoSize?.width} height={logoSize?.height} alt={organizer || name} className="mb-xl h-12 w-auto max-w-[min(12rem,100%)] object-contain" /> : null}
      {page.labelStyle === 'hidden' ? null : (
        <p className={`font-data ${LABEL_SIZES[page.labelSize]} font-semibold uppercase tracking-wide ${page.labelStyle === 'tag' ? '' : 'text-text-secondary'}`.trimEnd()}>
          {page.labelStyle === 'tag' ? (
            // The tag takes the filled action's own pair, accent under
            // surface text, which the theme keeps readable in both modes.
            <span className="inline-block rounded-brand bg-accent px-xs py-3xs text-surface" style={{ rotate: LABEL_TILTS[page.labelTilt] }}>{page.label}</span>
          ) : page.label}
        </p>
      )}
      {/* The page's one display title balances its lines even when the site
          runs its headlines the full width (that option's rule outranks a
          class), so it never leaves one word on its last line (#1997). This
          overrides the option for this title by decision; an inline style
          costs no CSS bytes. */}
      <h1 ref={headlineRef} className="mt-sm font-heading text-nameplate font-semibold text-text-primary" style={{ textWrap: 'balance' }}>{movement !== 'off' || accent ? revealWords(page.headline, { accent, accentWords: theme?.headlineAccentWords, ownLine: theme?.headlineAccentOwnLine }) : page.headline}</h1>
      {dates || place ? (
        <p className={`mt-md border-t-hairline border-t-rule-hairline pt-md font-data ${DATE_SIZES[page.dateSize]} text-text-primary`}>
          {dates ? <time>{dates}</time> : null}
          {dates && place ? <span aria-hidden="true" className="px-xs text-text-secondary">·</span> : null}
          {place ? <span>{place}</span> : null}
        </p>
      ) : null}
      {page.actionsFirst ? actions : null}
      {tagline ? <p className="mt-lg text-lead text-text-secondary text-pretty">{tagline}</p> : null}
      {page.message ? (
        <PublicRichText value={page.message} className="rich-text mt-lg text-body text-text-secondary text-pretty" />
      ) : (
        <p className="mt-lg text-body text-text-secondary text-pretty">{comingSoonDefaultMessage(features)}</p>
      )}
      {page.actionsFirst ? null : actions}
    </>
  );
  const footer = (
    <footer className="border-t-hairline border-t-rule-hairline px-md py-md">
      <div className="mx-auto flex w-full max-w-stage flex-wrap items-center justify-between gap-sm font-data text-caption text-text-secondary">
        <span>{organizer ? `Presented by ${organizer}` : name}</span>
        <Link to="/admin" className="underline underline-offset-2">Organizer sign-in</Link>
      </div>
    </footer>
  );

  if (!image) return <PlainLayout details={details} footer={footer} />;
  // Nothing is laid out until the layout arrives, so nothing moves when it does.
  return (
    <Suspense fallback={<div className={SHELL} />}>
      <ImageLayout page={page} image={image} details={details} footer={footer} look={lookInUse} modePolicy={theme?.mode} />
    </Suspense>
  );
}
