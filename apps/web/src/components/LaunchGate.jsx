// Holds a new site's public pages behind its coming-soon page until the
// team opens the site from the admin (lib/launchSource.js). Signed-in staff and admins
// see the real site, with a note that visitors do not yet. The pages a
// visitor acts on — signing in, pitching a session, tickets and
// registration, a speaker's invitation, an account — stay open, because a
// link the organizers sent must work before the site is announced.
import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router';
import { PublicLink as Link } from './PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useContent } from '../contexts/ContentContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { CONTACT_PATH, contactInbox } from '../lib/contactRoute.js';
import { snapshotComingSoon, useLaunchState } from '../lib/launchSource.js';
import { routePage } from '../lib/routePage.jsx';
import DeferredPage from './DeferredPage.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';
import LoadingState from './LoadingState.jsx';
import { endOldCopyWait, OldCopyWait, WHOLE_SITE } from '../lib/oldCopy.js';

// An open site's first paint never shows the coming-soon page, so its code
// is a separate chunk (#1870). A site built while coming soon starts that
// chunk now, beside the initial chunk, instead of after the first render.
const comingSoonPage = routePage(() => import('./ComingSoon.jsx'), { chunkName: 'ComingSoon' });
if (snapshotComingSoon()) comingSoonPage.prefetch();

const OPEN_PREFIXES = Object.freeze([
  'signin', 'pitch', 'tickets', 'ticket', 'registration', 'speaker', 'profile', 'dashboard',
  // What those pages link to: the legal pages, and a speaker's resources.
  'privacy', 'terms', 'guidelines', 'travel',
]);

/**
 * Whether a path is one of the pages that stay open while the site is coming
 * soon. The Contact page also stays open on an event with a contact form
 * (#2099): the open pages' footers lead there, and so does an organizer's
 * "write to us" before launch.
 */
function staysOpen(pathname, hasContactForm) {
  const first = String(pathname ?? '').split('/').filter(Boolean)[0] ?? '';
  if (hasContactForm && `/${first}` === CONTACT_PATH) return true;
  return OPEN_PREFIXES.includes(first);
}

/**
 * After a settings change that the built-in copy does not have, the header,
 * the colors and the launch state may all be wrong, so the whole site waits
 * for them (lib/oldCopy.js).
 */
export default function LaunchGate() {
  const { comingSoon, answered } = useLaunchState();
  const { liveDataReady: configReady } = useEventConfig();
  const { liveDataReady: contentReady } = useContent();
  const { text } = usePublicLanguage();
  if (answered && configReady && contentReady) endOldCopyWait(WHOLE_SITE);
  return (
    <Suspense fallback={<main className="stage py-xl"><LoadingState pageLoad rows={0} label={text('Loading the site…', 'Cargando…')} /></main>}>
      <OldCopyWait page={WHOLE_SITE} />
      <LaunchedSite comingSoon={comingSoon} />
    </Suspense>
  );
}

function LaunchedSite({ comingSoon }) {
  const { isAdmin } = useAuth();
  const { pathname } = useLocation();
  const { eventConfig } = useEventConfig();
  if (!comingSoon) return <Outlet />;
  if (isAdmin) {
    return (
      <>
        <p role="note" className="no-print border-b-hairline border-b-rule-hairline bg-surface-alt px-md py-xs text-center font-data text-caption text-text-primary">
          Visitors see a coming-soon page until you open the site on the{' '}
          <Link to="/admin/unpublished" className="underline underline-offset-2">Unpublished changes</Link> page.
        </p>
        <Outlet />
      </>
    );
  }
  if (staysOpen(pathname, Boolean(contactInbox(eventConfig)))) return <Outlet />;
  return (
    <ErrorBoundary>
      <DeferredPage component={comingSoonPage.Component} label="the coming-soon page" routeKey={pathname} recover />
    </ErrorBoundary>
  );
}
