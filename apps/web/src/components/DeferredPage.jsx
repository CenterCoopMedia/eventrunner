import { Suspense, useMemo, useRef, useState } from 'react';
import LoadingState from './LoadingState.jsx';
import PageShape, { PAGE_SHAPES } from './PageShape.jsx';
import { InFrame } from './routeFrames.jsx';
import { COMPLETION_DELAY_MS } from './LoadingAnnouncement.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { createLoadingClock } from '../lib/useLoadingStage.js';
import { reloadPage } from '../lib/pageReload.js';
import { RouteLoadingContext, RouteLoadingSettle, createRouteAttempt } from '../lib/routeLoading.jsx';

/**
 * A route's wait before its page: the chunk fallback here, and the auth
 * check on a signed-in route (AuthGate.jsx), so the boxes hold still from
 * one to the next. A page shape draws its page's boxes and holds the status
 * in its first item, so the status there drops its own block padding. A
 * route frame (routeFrames.jsx) gives the status its page's rows and padding.
 */
export function RouteWait({ shape = 'rows', frame, ...status }) {
  const shaped = PAGE_SHAPES.has(shape);
  const line = <LoadingState pageLoad shape={shape} {...status} inline={shaped || frame?.inline} rows={shaped ? 0 : frame?.rows} />;
  return shaped ? <PageShape shape={shape} status={line} /> : <InFrame frame={frame}>{line}</InFrame>;
}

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

  return (
    <RouteLoadingContext.Provider value={attempt}>
      <Suspense
        key={attempt ? 'route' : undefined}
        fallback={(
          <RouteWait shape={shape} frame={frame} label={text(`Loading ${label}…`, 'Cargando…')} figure={figure}
            phase={Component} recover={recover} onRetry={recover ? reloadPage : undefined} />
        )}
      >
        <Component />
        <RouteLoadingSettle />
      </Suspense>
      {attempt ? (
        <p className="sr-only" aria-live="polite" aria-atomic="true" data-route-result="">
          {spoken.attempt === attempt ? spoken.line : ''}
        </p>
      ) : null}
    </RouteLoadingContext.Provider>
  );
}
