import { Suspense, useContext, useMemo } from 'react';
import LoadingState from './LoadingState.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import ContentContext from '../contexts/ContentContext.jsx';
import { withoutSwitchedOffLinks } from '../lib/linkTargets.js';
import { loadBlockRenderers } from './blocks/registry.jsx';
import { STAGES, createLoadingClock } from '../lib/useLoadingStage.js';
import { reloadPage } from '../lib/pageReload.js';

// The page's lazy block code starts in the same render as its route code,
// and the page's own loader holds until each renderer has loaded or failed.
// A block drawn into a placeholder that did not match its height moved the
// footer late (NC Summit /sponsors, #1580). Past the loader's prolonged
// stage the page draws anyway, with per-block placeholders. Only blocks the
// page draws count, under the link filter usePageSectionBlocks applies. Content
// that changes before the release (published content replacing the
// snapshot) starts a new wait for the blocks it has; after the release, a
// live edit keeps the per-block placeholder.
let released; // the path whose wait last ended

function startBlocks(content, features, pagePath) {
  const page = pagePath && content?.getPublicPage(pagePath, features);
  const blocks = loadBlockRenderers((page?.sections ?? []).flatMap((section) =>
    withoutSwitchedOffLinks(content.getSectionBlocks(section.id), features, content.pages)
      .map((block) => block.blockType)));
  if (!blocks) return (released = pagePath, null);
  // The timer is the loader's prolonged stage. If the blocks settle first,
  // it later resolves a promise nothing waits on.
  const clock = createLoadingClock(true);
  const gate = {
    wait: Promise.race([blocks, new Promise((resolve) => setTimeout(resolve, STAGES.at(-1)[0] - (performance.now() - clock.startedAt)))])
      .then(() => { gate.wait = null; released = pagePath; }),
  };
  return gate;
}

function BlocksReady({ gate }) {
  if (gate?.wait) throw gate.wait;
  return null;
}

export default function DeferredPage({ component: Component, label, shape = 'rows', routeKey, figure, recover, pagePath, features }) {
  const { text } = usePublicLanguage();
  const content = useContext(ContentContext);
  const gate = useMemo(() => released !== pagePath && startBlocks(content, features, pagePath), [content, features, pagePath]);
  const attempt = useMemo(() => routeKey ? { clock: createLoadingClock(true) } : null, [routeKey]);
  // A scoped route shows its fallback while switching from a revealed page.
  return (
    <Suspense
      key={attempt ? 'route' : undefined}
      fallback={(
        <LoadingState pageLoad label={text(`Loading ${label}…`, 'Cargando…')} shape={shape} routeAttempt={attempt} figure={figure} phase={Component}
          recover={recover} onRetry={recover ? reloadPage : undefined} />
      )}
    >
      <BlocksReady gate={gate} />
      <Component routeAttempt={attempt} />
    </Suspense>
  );
}
