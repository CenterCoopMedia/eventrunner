import { Suspense, useMemo, useRef, useState } from 'react';
import LoadingState from './LoadingState.jsx';
import { COMPLETION_DELAY_MS } from './LoadingAnnouncement.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { createLoadingClock } from '../lib/useLoadingStage.js';
import { useRouteName } from '../lib/useDocumentTitle.js';
import { pageFrames } from '../lib/pageFrames.js';
import { reloadPage } from '../lib/pageReload.js';
import { OldCopyWait, oldCopyWait } from '../lib/oldCopy.js';
import { RouteLoadingContext, RouteLoadingSettle, RouteWaitContext, createRouteAttempt } from '../lib/routeLoading.jsx';

// Each navigation is one attempt. The chunk's fallback and the page's own
// page-level waits share its clock, and the route says its result once, in
// a region outside the boundary that stays in place from the first render.
export default function DeferredPage({ component: Component, label, name, shape = 'rows', frame: frameName, routeKey, figure, recover }) {
  const { text } = usePublicLanguage();
  // The tab names the route from its first render, before auth or data
  // answer (lib/routeNames.js). A page that names its own record wins.
  useRouteName(name ? text(name[0], name[1] ?? name[0]) : null);
  const [spoken, setSpoken] = useState({ attempt: null, line: '' });
  const ready = useRef('');
  ready.current = text(`Finished loading ${label}.`, 'Carga terminada.');
  const signInReady = useRef('');
  signInReady.current = text('Sign-in options are ready.', 'Las opciones de inicio de sesión están listas.');
  const attempt = useMemo(() => {
    if (!routeKey) return null;
    const next = createRouteAttempt(createLoadingClock(true));
    // Only a page that showed its content says it finished, and a page that
    // ended on a way to sign in says that (lib/routeResult.js). A failure
    // says nothing here: its alert speaks. A wait whose own region said a
    // stage line says the result there; otherwise this region does, and a
    // load faster than the completion delay says nothing: the reader heard
    // no wait.
    next.onSettle = ({ clock, result, signIn, speaker }) => {
      const outcome = result ?? signIn;
      if (!outcome) return;
      const line = outcome.words || (result ? ready.current : signInReady.current);
      if (speaker) speaker.say(line);
      else if (performance.now() - clock.startedAt >= COMPLETION_DELAY_MS) setSpoken({ attempt: next, line });
    };
    return next;
  }, [routeKey]);

  // The route's wait with a status line: the chunk fallback here, and the
  // auth check on a signed-in route (AuthGate.jsx, through RouteWaitContext),
  // so the boxes hold still from one to the next. A page shape draws its
  // page's boxes and holds the status in its first item, so the status there
  // drops its own block padding. A route frame (routeFrames.jsx) gives the
  // status its page's own rows and padding.
  // With no words, the wait is the route's own: its words and figure, as a
  // page whose data has not answered draws it (useContentWait.jsx).
  // A page shape draws boxes from the content, so on a page held for its live
  // documents (lib/oldCopy.js) the boxes would move as those arrive.
  const held = useMemo(() => Boolean(routeKey && oldCopyWait(routeKey)), [routeKey]);
  // Read once per navigation: a frame that arrived during the wait would move it.
  const frames = useMemo(pageFrames, [routeKey]);
  const frame = frames?.ROUTE_FRAMES[frameName];
  const shaped = !held && Boolean(frames?.PAGE_SHAPES.has(shape));
  const wait = (words, more) => {
    const status = <LoadingState pageLoad label={words || text(`Loading ${label}…`, 'Cargando…')} figure={words ? undefined : figure} shape={shape} {...more} inline={shaped || frame?.inline} rows={shaped ? 0 : frame?.rows} />;
    return shaped ? <frames.PageShape shape={shape} status={status} /> : frame ? <frames.InFrame frame={frame}>{status}</frames.InFrame> : status;
  };

  return (
    <RouteLoadingContext.Provider value={attempt}>
      <RouteWaitContext.Provider value={wait}>
        <Suspense
          key={attempt ? 'route' : undefined}
          fallback={wait(null, { phase: Component, recover, onRetry: recover ? reloadPage : undefined })}
        >
          {routeKey ? <OldCopyWait page={routeKey} /> : null}
          <Component />
          <RouteLoadingSettle />
        </Suspense>
      </RouteWaitContext.Provider>
      {attempt ? (
        <p className="sr-only" aria-live="polite" aria-atomic="true" data-route-result="">
          {spoken.attempt === attempt ? spoken.line : ''}
        </p>
      ) : null}
    </RouteLoadingContext.Provider>
  );
}
