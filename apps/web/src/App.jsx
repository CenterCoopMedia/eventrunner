// The Router wraps the providers in main.jsx (tests use MemoryRouter).
// ProfileProvider subscribes to the signed-in account inside AuthProvider.
import { Suspense, useEffect } from 'react';
import { useLocation, useRoutes, useSearchParams } from 'react-router';
import { EventConfigProvider, useEventConfig } from './contexts/EventConfigContext.jsx';
import { AuthProvider, useAuth } from './contexts/AuthContext.jsx';
import { ContentProvider, useContent } from './contexts/ContentContext.jsx';
import { mayHaveSpanish, PublicLanguageProvider } from './contexts/PublicLanguageProvider.jsx';
import { ProfileProvider } from './contexts/ProfileContext.jsx';
import { ToastProvider } from './contexts/ToastContext.jsx';
import Layout from './components/Layout.jsx';
import LaunchGate from './components/LaunchGate.jsx';
import ProfileSetupRedirect from './components/ProfileSetupRedirect.jsx';
import VenuePages from './components/VenuePages.jsx';
import RouteTitle from '@route-title';
import ScrollReset from './components/ScrollReset.jsx';
import Home from './pages/Home.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import DeferredPage from './components/DeferredPage.jsx';
import MyTicketsRoute from './components/MyTicketsRoute.jsx';
import { BlockRecoveryContext } from './components/blocks/registry.jsx';
import { adminRoute, organizerSite, publicRoutes, prefetchRoutes } from './routes.jsx';
import { getEventPhase } from 'shared/config/lifecycle';
import { siteHasRoute } from 'shared/routing';
import { useEventClock } from './hooks/useEventClock.js';
import { installDeferredRoutePrefetch } from './lib/deferredRoutePrefetch.js';
import { IS_DEMO } from './lib/demoMode.js';
import FieldVitals from './components/FieldVitals.jsx';
import { primaryActionClass } from './components/controlClasses.js';
import { needsNetworkDocument } from './lib/offlineRoutes.js';
import { readSavedPublicBuild } from './lib/savedPublicBuild.js';
import { endOldCopyWait, OldCopyWait } from './lib/oldCopy.js';
import LoadingState from './components/LoadingState.jsx';
import { usePublicLanguage } from './contexts/PublicLanguageContext.jsx';

function HomePage() {
  const { text } = usePublicLanguage();
  return (
    <Suspense fallback={<LoadingState pageLoad label={text('Loading the home page…', 'Cargando…')} />}>
      <OldCopyWait page="/" />
      <Home />
    </Suspense>
  );
}

export function AppRoutes() {
  const { pathname } = useLocation();
  const { features } = useEventConfig();
  useEffect(() => installDeferredRoutePrefetch(document, prefetchRoutes, IS_DEMO), []);
  return useRoutes([
    {
      path: adminRoute.path,
      element: (
        <ErrorBoundary appearance="admin" title="Admin could not open">
          <DeferredPage component={adminRoute.Component} label="admin" routeKey={pathname} figure="ring" />
        </ErrorBoundary>
      ),
    },
    {
      element: <LaunchGate />,
      children: [...(features.events === true ? [{
        // An organization site (ADR 0012): the profile and its small events
        // take the front page and /events. Its other pages keep the shell below.
        element: (
          <div className="page-surface flex min-h-svh flex-col">
            <ErrorBoundary>
              <DeferredPage component={organizerSite.Component} label="events" routeKey={pathname} recover />
            </ErrorBoundary>
          </div>
        ),
        children: ['/', 'events', 'events/:slug'].map((path) => ({ path, element: null })),
      }] : []), {
        element: <BlockRecoveryContext.Provider value><Layout /></BlockRecoveryContext.Provider>,
        children: [
          ...(features.events === true ? [] : [{ index: true, element: <HomePage /> }]),
          ...publicRoutes.filter(({ path }) => siteHasRoute(path, features)).map(({ path, Component, label, name, shape, frame }) => {
            const Page = path === 'tickets/mine' ? MyTicketsRoute : DeferredPage;
            // A key per route gives each its own Suspense boundary, so a link
            // to another route shows its loading state at the click. With
            // one shared boundary React kept the old page up until the code
            // arrived, and the late swap moved the footer (CLS 0.30, #1835).
            // The pathname starts each navigation's clock; the page's own
            // page-level waits continue it (#957).
            return {
              path, element: <Page key={path} component={Component} shape={shape} frame={frame} label={label} name={name}
                recover={path === '*' || /^(schedule|speakers|sponsors|updates|pitch|tickets?|registration|attendees)(\/|$)/.test(path)}
                routeKey={pathname} />,
            };
          }),
        ],
      }],
    },
  ]);
}

// Signing out with ?preview=1 must also stop draft reads. Firestore rules
// enforce access; this gate selects which source ContentProvider requests.
function ContentGate({ children }) {
  const { pathname, search } = useLocation();
  const [searchParams] = useSearchParams();
  const { isAdmin } = useAuth();
  const { eventConfig, features } = useEventConfig();
  const now = useEventClock();
  const readSource =
    searchParams.get('preview') === '1' && isAdmin ? 'draft' : 'published';

  return (
    <ContentProvider readSource={readSource} pathname={pathname} search={search} publicTools={IS_DEMO || features.webmcpPublic === true}
      languageNeedsSchedule={features.schedule && mayHaveSpanish(eventConfig)}
      eventRunning={features.schedule && getEventPhase(eventConfig, now) === 'in_progress'}>
      <LiveDataSignal />
      {/* The demo sends no measurements (lib/fieldVitals.js). */}
      {IS_DEMO ? null : <FieldVitals />}
      {children}
    </ContentProvider>
  );
}

function LiveDataSignal() {
  const { pathname, search } = useLocation();
  const { liveDataReady: configReady } = useEventConfig();
  const { liveDataReady: contentReady } = useContent();
  // While rendering, so a page that is drawn after this one, from documents
  // that already answered, never shows its loading frame.
  if (configReady && contentReady) endOldCopyWait(pathname);
  useEffect(() => {
    if (!configReady || !contentReady) return undefined;
    const root = document.documentElement;
    const frame = requestAnimationFrame(() => { root.dataset.liveData = 'ready'; });
    return () => {
      cancelAnimationFrame(frame);
      root.dataset.liveData = 'pending';
    };
  }, [pathname, search, configReady, contentReady]);
  return null;
}

function NetworkOnlySavedRoute() {
  useEffect(() => {
    if (navigator.onLine) location.replace(location.href);
  }, []);
  return (
    <main className="stage py-xl">
      <h1 className="font-heading text-h2">This page needs a connection</h1>
      <a href={location.href} className={primaryActionClass}>Open this page online</a>{' '}
      <a href={import.meta.env.BASE_URL} className={primaryActionClass}>Open saved home</a>
    </main>
  );
}

export default function App() {
  const { pathname, search, key } = useLocation();
  if (readSavedPublicBuild() && needsNetworkDocument(pathname, search)) {
    return <NetworkOnlySavedRoute key={key} />;
  }
  return (
    <EventConfigProvider pathname={pathname} search={search}>
      <AuthProvider>
        <ProfileProvider>
          <ContentGate>
            <PublicLanguageProvider>
              <ToastProvider>
                <ScrollReset />
                {/* The demo has no accounts (lib/demoMode.js). */}
                {IS_DEMO ? null : <><ProfileSetupRedirect /><VenuePages routes={publicRoutes} /></>}
                <RouteTitle />
                <AppRoutes />
              </ToastProvider>
            </PublicLanguageProvider>
          </ContentGate>
        </ProfileProvider>
      </AuthProvider>
    </EventConfigProvider>
  );
}
