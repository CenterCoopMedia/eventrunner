import { Suspense, useMemo, useRef, useState } from 'react';
import LoadingState from './LoadingState.jsx';
import { COMPLETION_DELAY_MS } from './LoadingAnnouncement.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { createLoadingClock } from '../lib/useLoadingStage.js';
import { reloadPage } from '../lib/pageReload.js';
import { RouteLoadingContext, RouteLoadingSettle, createRouteAttempt } from '../lib/routeLoading.jsx';

// Each navigation is one attempt. The chunk's fallback and the page's own
// page-level waits share its clock, and the route says its result once, in
// a region outside the boundary that stays in place from the first render.
export default function DeferredPage({ component: Component, label, shape = 'rows', routeKey, figure, recover }) {
  const { text } = usePublicLanguage();
  const [spoken, setSpoken] = useState({ attempt: null, line: '' });
  const ready = useRef('');
  ready.current = text(`Finished loading ${label}.`, 'Carga terminada.');
  const attempt = useMemo(() => {
    if (!routeKey) return null;
    const next = createRouteAttempt(createLoadingClock(true));
    // A load faster than the completion delay says nothing: the reader heard
    // no wait. Only a page that showed its content says it finished.
    next.onSettle = ({ clock, result }) => {
      if (!result || performance.now() - clock.startedAt < COMPLETION_DELAY_MS) return;
      setSpoken({ attempt: next, line: result.words || ready.current });
    };
    return next;
  }, [routeKey]);

  return (
    <RouteLoadingContext.Provider value={attempt}>
      <Suspense
        key={attempt ? 'route' : undefined}
        fallback={(
          <LoadingState pageLoad label={text(`Loading ${label}…`, 'Cargando…')} shape={shape} figure={figure} phase={Component}
            recover={recover} onRetry={recover ? reloadPage : undefined} />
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
