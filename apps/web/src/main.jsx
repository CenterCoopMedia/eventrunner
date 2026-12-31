import React from 'react';
import ReactDOM from 'react-dom/client';
import { useLocation } from 'react-router';
import AppRoot from './AppRoot.jsx';
import EventRouter, { canonicalizeEventHome } from './EventRouter.jsx';
import { IS_DEMO } from './lib/demoMode.js';
// Theme tokens first (ADR 0001, decision 4; the @generated alias honors GENERATED_DIR),
// then the Tailwind layers that consume them.
import '@generated/theme.css';
import './index.css';
// The admin Branding proof copies these initial styles into its iframe.
// Keep Program styling eager so a later preview-route change gets it too.
import './styles/schedule.css';
import { initErrorReporting } from './lib/errorReporting.js';
import { installChunkReload } from './lib/chunkReload.js';
import { isRoutePrefetchPending } from './lib/routePage.jsx';
import { startPasteLimitMessages } from 'shared/pasteLimit';
import { startRecentMessages } from 'shared/recentMessages';
import { initFieldVitals } from './lib/fieldVitals.js';
import { fieldVitalsRoute } from './lib/fieldVitalsRoute.js';
import { isFirebaseLoading } from './lib/firebaseLoader.js';
import { snapshotViewport } from './lib/snapshotViewport.js';
import { publicRoutes } from './routes.jsx';
import { eventAppPath } from './lib/eventPath.js';
import { loadPageFrames } from './lib/pageFrames.js';
import { preloadPublicTools } from './components/Layout.jsx';
import { ADMIN_SPECIMEN_PATH, loadAdminSpecimenPage } from './pages/specimen/specimenRoute.js';
import { LIVE_RELOAD_PARAM, readSavedPublicBuild } from './lib/savedPublicBuild.js';
import { loadSpeakerSnapshot } from './lib/speakerSnapshot.js';

canonicalizeEventHome();
if (!IS_DEMO) {
  const url = new URL(location.href);
  if (url.searchParams.get(LIVE_RELOAD_PARAM) === '1') {
    url.searchParams.delete(LIVE_RELOAD_PARAM);
    history.replaceState(history.state, '', url);
  }
}

// Recent warnings and errors ride along with a "Report a problem" report.
startRecentMessages();
startPasteLimitMessages();

// Client-error telemetry (issue #10): on in production builds by
// default, off in dev/emulator unless VITE_ENABLE_CLIENT_ERROR_REPORTING=true.
initErrorReporting();
initFieldVitals(fieldVitalsRoute);

// Vite's preload event lets a stale tab fetch the current entry bundle once
// per build, even when the import runs outside a React boundary.
installChunkReload(globalThis, { isPrefetching: () => isRoutePrefetchPending() || isFirebaseLoading() });

const AdminSpecimen = loadAdminSpecimenPage ? React.lazy(loadAdminSpecimenPage) : null;

// This review document has no application providers or authenticated pages.
// Its import is folded out beside the existing specimen gate in client builds.
function RouteRoot() {
  const { pathname } = useLocation();
  return (
    <AppRoot>
      {AdminSpecimen && pathname === `/${ADMIN_SPECIMEN_PATH}` ? (
        <React.Suspense fallback={<p role="status">Loading the Admin specimen…</p>}>
          <AdminSpecimen />
        </React.Suspense>
      ) : undefined}
    </AppRoot>
  );
}

// Home draws no page frame, and the admin has its own shell.
const openingPath = IS_DEMO ? location.hash.slice(1).split('?')[0] || '/' : eventAppPath(location.pathname) ?? '/';
const opensWithoutFrames = openingPath === '/' || /^\/admin(\/|$)/.test(openingPath);

const app = (
  <React.StrictMode>
    <EventRouter>
      <RouteRoot />
    </EventRouter>
  </React.StrictMode>
);
const root = document.getElementById('root');
// A reader can follow a static link while the entry is still downloading.
// Hydrate only when the selected snapshot still names this exact route.
const matchesSnapshot = () => IS_DEMO && root.dataset.snapshotRoute === (location.hash.slice(1) || '/')
  && root.dataset.snapshotSearch === location.search && root.dataset.snapshotViewport === snapshotViewport(window);
function mount() {
  if (matchesSnapshot()) ReactDOM.hydrateRoot(root, app);
  else ReactDOM.createRoot(root).render(app);
}
if (matchesSnapshot()) {
  // Resolve only the active lazy branches before hydrating. Provider effects
  // must not update a still-dehydrated route and replace its painted nodes.
  Promise.resolve().then(() => Promise.all([
    publicRoutes.find(({ path }) => `/${path}` === root.dataset.snapshotRoute)?.prefetch(),
    preloadPublicTools(),
  ])).then(mount, mount);
} else if (opensWithoutFrames) {
  mount();
} else {
  // This page's first render is its own wait, inside its frame. Except in
  // the demo, index.html already asked for the frames (vite.config.js).
  // A speaker page from the saved copy carries no record of its speaker, as the
  // served page does, so its frame would hold room for a photo that may not be
  // there. The record is in the copy too, so it comes first.
  const speaker = readSavedPublicBuild() && openingPath.startsWith('/speakers/') ? loadSpeakerSnapshot().catch(() => {}) : null;
  Promise.all([loadPageFrames(), speaker]).then(mount);
}
