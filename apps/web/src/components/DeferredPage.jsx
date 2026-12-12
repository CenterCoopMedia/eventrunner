import { Suspense, useContext, useMemo } from 'react';
import LoadingState from './LoadingState.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import ContentContext from '../contexts/ContentContext.jsx';
import { loadBlockRenderers } from './blocks/registry.jsx';
import { STAGES, createLoadingClock } from '../lib/useLoadingStage.js';
import { reloadPage } from '../lib/pageReload.js';

// The page's lazy block code starts in the same render as its route code,
// and the page's own loader holds until each renderer has loaded or failed.
// A block drawn into a placeholder that did not match its height moved the
// footer late (NC Summit /sponsors, #1580). Past the loader's prolonged
// stage the page draws anyway, with per-block placeholders. Blocks added by
// a live edit after the reveal keep the per-block placeholder too.
function startBlocks(content, pagePath) {
  const page = pagePath && content?.getPage(pagePath.replace(/\/+$/, '') || '/');
  const blocks = loadBlockRenderers((page?.sections ?? [])
    .flatMap((section) => content.getSectionBlocks(section.id).map((block) => block.blockType)));
  if (!blocks) return {};
  const gate = {};
  const clock = createLoadingClock(true);
  let timer;
  const prolonged = new Promise((resolve) => { timer = setTimeout(resolve, STAGES.at(-1)[0] - (performance.now() - clock.startedAt)); });
  gate.wait = Promise.race([blocks, prolonged]).then(() => { gate.wait = null; clearTimeout(timer); });
  return gate;
}

function BlocksReady({ gate }) {
  if (gate.wait) throw gate.wait;
  return null;
}

export default function DeferredPage({ component: Component, label, shape = 'rows', routeKey, figure, recover, pagePath }) {
  const { text } = usePublicLanguage();
  const content = useContext(ContentContext);
  // Content is read once per page: a later live edit does not hold the page.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const gate = useMemo(() => startBlocks(content, pagePath), [pagePath]);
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
