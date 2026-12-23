// An organization site (ADR 0012): the organizer's profile and small events.
// One read answers the header, the front page and the event list, so moving
// between them loads nothing. The shell is the organizer's own: no event
// navigation, and staff sign in from the footer.
import { useCallback, useEffect, useRef, useState } from 'react';
import { matchPath, useLocation } from 'react-router';
import { organizerName } from 'shared/organizer';
import AnnouncementBanners from '../../components/AnnouncementBanners.jsx';
import EmptyState from '../../components/EmptyState.jsx';
import FooterPageLinks, { footerPageItems } from '../../components/FooterPageLinks.jsx';
import LoadingState from '../../components/LoadingState.jsx';
import LanguageChoice from '../../components/LanguageChoice.jsx';
import { PublicLink } from '../../components/PublicLink.jsx';
import { primaryActionClass, secondaryActionClass } from '../../components/controlClasses.js';
import AssetImage from '../../components/media/AssetImage.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { mayHaveSpanish, usePublicContent } from '../../contexts/PublicLanguageProvider.jsx';
import { useComingSoon } from '../../lib/launchSource.js';
import { useDocumentSite } from '../../lib/useDocumentTitle.js';
import { storedImageSize } from '../../lib/storedImageSize.js';
import { fetchEventList } from '../../lib/organizerEvents.js';
import { RETRY_DELAY_MS } from '../../lib/retrySubscription.js';
import { useRouteResult } from '../../lib/routeResult.js';
import { buildNavItems } from '../../lib/siteNavigation.js';
import OrganizerEvents from './OrganizerEvents.jsx';
import OrganizerHome from './OrganizerHome.jsx';
import SmallEvent from './SmallEvent.jsx';
import './organizer.css';

/** The soonest a list is read again, so a visitor's fast clock cannot ask without end. */
const REREAD_MIN_MS = 60_000;
const REREAD_MAX_MS = 24 * 60 * 60 * 1000;

const FOOTER_LINK = 'footer-link underline underline-offset-2 hover:text-text-primary';

function Header({ organizer, logoSize, home }) {
  const { eventConfig } = useEventConfig();
  const { text } = usePublicLanguage();
  const name = organizerName({ organizer, event: eventConfig });
  const Name = home ? 'h1' : 'p';
  const brand = (
    <>
      {organizer?.logo ? (
        <AssetImage path={organizer.logo} decorative priority size={logoSize}
          className={`organizer-header__logo${logoSize || storedImageSize(organizer.logo) ? '' : ' organizer-header__logo--unsized'}`} />
      ) : null}
      <Name className="organizer-header__name">{name}</Name>
    </>
  );
  return (
    <div className="stage organizer-header">
      {home ? <div className="organizer-header__brand">{brand}</div> : <PublicLink to="/" className="organizer-header__brand">{brand}</PublicLink>}
      {home && organizer?.summary ? <p className="organizer-header__summary">{organizer.summary}</p> : null}
      {home
        ? organizer?.website ? <a href={organizer.website} rel="noreferrer" className={secondaryActionClass}>{text('Website', 'Sitio web')}</a> : null
        : <PublicLink to="/events" className={secondaryActionClass}>{text('All events', 'Todos los eventos')}</PublicLink>}
    </div>
  );
}

function Footer({ organizer }) {
  const { eventConfig, features } = useEventConfig();
  const { pages } = usePublicContent();
  const { text } = usePublicLanguage();
  const menu = buildNavItems(pages, features);
  const items = [
    ...footerPageItems({ pages, defaultItems: menu, footerPageGroup: eventConfig.footerPageGroup, features }),
    // This shell has no menu, so the links the organizer added to it are here.
    ...menu.filter((item) => item.custom),
  ];
  return (
    <footer id="site-footer" className="mt-auto">
      <div className="stage">
        <div className="section-rule pb-xl pt-md font-data text-caption text-text-secondary">
          <p className="font-heading text-body font-semibold text-text-primary">{organizerName({ organizer, event: eventConfig })}</p>
          <FooterPageLinks items={items} linkClass={FOOTER_LINK} />
          <p className="mt-sm"><PublicLink to="/signin" className={FOOTER_LINK}>{text('Staff sign in', 'Acceso del personal')}</PublicLink></p>
        </div>
      </div>
    </footer>
  );
}

export default function OrganizerSite() {
  const { text } = usePublicLanguage();
  const { eventConfig } = useEventConfig();
  const { pathname } = useLocation();
  const [answer, setAnswer] = useState(null);
  // The error itself, so each failed read is a new value and arms the next one.
  const [failed, setFailed] = useState(null);
  // LaunchGate opens this page early for the team only.
  const comingSoon = useComingSoon();
  const { user } = useAuth();
  const team = comingSoon ? user : null;
  const fetchPage = useCallback((query, signal) => fetchEventList(query, signal, team), [team]);
  // One read at a time: a new one ends the last, so an older answer never replaces a newer one.
  const reading = useRef(null);
  const load = useCallback(() => {
    reading.current?.abort();
    const { signal } = reading.current = new AbortController();
    fetchPage({}, signal).then((list) => { if (!signal.aborted) setAnswer(list); }, (error) => {
      if (signal.aborted) return;
      console.warn('The events could not be loaded.', error);
      setFailed(error);
    });
  }, [fetchPage]);
  useEffect(() => {
    load();
    return () => reading.current?.abort();
  }, [load]);
  // With no list yet, the page tries again by itself, and at once when the
  // signal is back. The message stays while it does.
  useEffect(() => {
    if (answer || !failed) return undefined;
    const timer = setTimeout(load, RETRY_DELAY_MS);
    globalThis.addEventListener('online', load);
    return () => { clearTimeout(timer); globalThis.removeEventListener('online', load); };
  }, [answer, failed, load]);
  // The server moves an event to the past ones at its end, so a page left
  // open reads the list again then. A failed read keeps the list it has and
  // is tried again.
  useEffect(() => {
    const next = Math.min(...[answer?.flagship, answer?.upcoming[0]].filter(Boolean).map((event) => Date.parse(event.endsAt)));
    if (!Number.isFinite(next)) return undefined;
    const timer = setTimeout(load, Math.min(REREAD_MAX_MS, Math.max(REREAD_MIN_MS, next - Date.now())));
    return () => clearTimeout(timer);
  }, [answer, failed, load]);
  const slug = matchPath('/events/:slug', pathname)?.params.slug;
  const home = pathname === '/';
  useRouteResult(Boolean(answer));
  // The server names these pages the same way (functions/src/public/og.cjs).
  useDocumentSite(answer || failed ? answer?.organizer?.name ?? null : undefined);

  if (!answer) {
    return (
      <main id="main-content" tabIndex={-1} className="stage organizer-band flex-1">
        {failed ? (
          <EmptyState page title={text('The events could not be loaded', 'No se pudieron cargar los eventos')}
            description={text('Check your connection. The page tries again by itself.', 'Comprueba tu conexión. La página lo intenta de nuevo.')}
            action={<button type="button" className={primaryActionClass} onClick={() => { setFailed(null); load(); }}>{text('Try again', 'Inténtalo de nuevo')}</button>} />
        ) : <LoadingState pageLoad label={text('Loading the events…', 'Cargando los eventos…')} />}
      </main>
    );
  }
  const { organizer, logoSize } = answer;
  return (
    <>
      <a href="#main-content" className="skip-link">{text('Skip to main content', 'Saltar al contenido principal')}</a>
      <header>
        <Header organizer={organizer} logoSize={logoSize} home={home} />
        {/* The row holds its height before the language code has loaded. */}
        {mayHaveSpanish(eventConfig) ? <div className="stage no-print pb-md"><div className="touch-target"><LanguageChoice /></div></div> : null}
      </header>
      <AnnouncementBanners />
      <main id="main-content" tabIndex={-1} className="organizer flex-1">
        {home ? <OrganizerHome organizer={organizer} list={answer} />
          : slug ? <SmallEvent key={slug} id={slug} organizer={organizer} /> : <OrganizerEvents organizer={organizer} list={answer} fetchPage={fetchPage} />}
      </main>
      <Footer organizer={organizer} />
    </>
  );
}
