import { Suspense, useMemo, useRef, useState } from 'react';
import LoadingState from './LoadingState.jsx';
import PageShape, { PAGE_SHAPES } from './PageShape.jsx';
import { InFrame } from './routeFrames.jsx';
import { COMPLETION_DELAY_MS } from './LoadingAnnouncement.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { createLoadingClock } from '../lib/useLoadingStage.js';
import { reloadPage } from '../lib/pageReload.js';
import { RouteLoadingContext, RouteLoadingSettle, RouteWaitContext, createRouteAttempt } from '../lib/routeLoading.jsx';

// Each navigation is one attempt. The chunk's fallback and the page's own
// page-level waits share its clock, and the route says its result once, in
// a region outside the boundary that stays in place from the first render.
export default function DeferredPage({ component: Component, label, shape = 'rows', frame, routeKey, figure, recover }) {
  const { text } = usePublicLanguage();
  const [spoken, setSpoken] = useState({ attempt: null, line: '' });
  const ready = useRef('');
  ready.current = text(`Finished loading ${label}.`, 'Carga terminada.');
  const attempt = useMemo(() => {
    if (!routeKey) return null;
    const next = createRouteAttempt(createLoadingClock(true));
    // Only a page that showed its content says it finished. A wait whose own
    // region said a stage line says the result there; otherwise this region
    // does, and a load faster than the completion delay says nothing: the
    // reader heard no wait.
    next.onSettle = ({ clock, result, speaker }) => {
      if (!result) return;
      const line = result.words || ready.current;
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
  const shaped = PAGE_SHAPES.has(shape);
  const wait = (words, more) => {
    const status = <LoadingState pageLoad label={words} shape={shape} {...more} inline={shaped || frame?.inline} rows={shaped ? 0 : frame?.rows} />;
    return shaped ? <PageShape shape={shape} status={status} /> : <InFrame frame={frame}>{status}</InFrame>;
  };

  return (
    <RouteLoadingContext.Provider value={attempt}>
      <RouteWaitContext.Provider value={wait}>
        <Suspense
          key={attempt ? 'route' : undefined}
          fallback={wait(text(`Loading ${label}…`, 'Cargando…'), { figure, phase: Component, recover, onRetry: recover ? reloadPage : undefined })}
        >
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
