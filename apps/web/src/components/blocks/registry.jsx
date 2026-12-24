// Block renderer registry — the frontend half of the BLOCK_TYPES contract
// (shared/blockTypes). One renderer per registry
// id; the parity test in registry.test.jsx imports the registry and
// asserts the two sets match exactly, so adding a block type is a two-file
// change that cannot silently ship half-done.
import { createContext, lazy, Suspense, useContext } from 'react';
import { PageLookContext } from '../homeLook.js';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { mapBlockFields, mapVenueFields } from './mapBlockFields.js';
import { galleryImages, galleryLayout } from './galleryBlockFields.js';
import { bannerFields } from './bannerBlockFields.js';
import { reloadPage } from '../../lib/pageReload.js';
import LoadingState from '../LoadingState.jsx';
import TextBlock from './TextBlock.jsx';
import RichTextBlock from './RichTextBlock.jsx';
import ImageBlock from './ImageBlock.jsx';
import CtaBlock from './CtaBlock.jsx';
import StatBlock from './StatBlock.jsx';
import FactBlock from './FactBlock.jsx';
import ListItemBlock from './ListItemBlock.jsx';
import UnknownBlock from './UnknownBlock.jsx';
import snapshotPages from '@generated/pagesData.js';
import snapshotSiteContent from '@generated/siteContent.js';
import { IS_DEMO } from '../../lib/demoMode.js';

export const loadLatestUpdatesBlock = () => import('./LatestUpdatesBlock.jsx');
export const BlockRecoveryContext = createContext(false);

// One import per lazy renderer, shared by the page's early start
// (loadBlockRenderers) and React.lazy. A fulfilled thenable lets a block
// whose code already arrived render at once, with no placeholder.
const LAZY_BLOCKS = {
  map: () => import('./MapBlock.jsx'),
  quote: () => import('./QuoteBlock.jsx'),
  faq_item: () => import('./FaqItemBlock.jsx'),
  link_group: () => import('./LinkGroupBlock.jsx'),
  sponsor_package: () => import('./SponsorPackageBlock.jsx'),
  gallery: () => import('./GalleryBlock.jsx'),
  timeline: () => import('./TimelineBlock.jsx'),
  banner: () => import('./BannerBlock.jsx'),
};
for (const type in LAZY_BLOCKS) {
  const importer = LAZY_BLOCKS[type];
  let loaded;
  let pending;
  // A failed load is forgotten, so an abandoned route prefetch cannot hand
  // its failure to a later render (routePage clears its speculation alike).
  const load = () => loaded || (pending ||= importer().then(
    (module) => (loaded = module),
    (error) => { pending = null; throw error; },
  ));
  LAZY_BLOCKS[type] = Object.assign(lazy(() => loaded ? { then: (resolve) => resolve(loaded) } : load()), { load, ready: () => Boolean(loaded) });
}

/** True when every block in `blocks` draws at its real height now: its
 * renderer is bundled or its code has arrived. Latest updates draws only once
 * its subscription answers, so it is never ready. */
export function blocksDrawNow(blocks) {
  return blocks.every(({ blockType }) => blockType !== 'latest_updates' && (LAZY_BLOCKS[blockType]?.ready?.() ?? true));
}

export const BLOCK_RENDERERS = Object.freeze({
  // Keep the Home hero, information cards and opening copy ready for first
  // paint. Add new block types to LAZY_BLOCKS.
  text: TextBlock,
  richtext: RichTextBlock,
  image: ImageBlock,
  cta: CtaBlock,
  stat: StatBlock,
  fact: FactBlock,
  list_item: ListItemBlock,
  // Draws only once its updates subscription answers, so the page does not
  // wait for its code.
  latest_updates: lazy(loadLatestUpdatesBlock),
  ...LAZY_BLOCKS,
});

/** Start the code for every lazy renderer in `types` at once. The promise
 * settles when each has loaded or failed (a failed one then goes to the
 * page's chunk recovery, as before); null when no code is outstanding. */
export function loadBlockRenderers(types) {
  const loads = types.map((type) => LAZY_BLOCKS[type]?.load?.()).filter((load) => load?.then);
  return loads.length ? Promise.allSettled(loads) : null;
}

/** A route importer that also waits for the block renderers its page uses
 * in the built snapshot (#1580), so the page's loading state covers them
 * and each block draws at its real height in the first frame. The
 * catch-all route reads the address it opens at; content that arrives live,
 * and a later page through the same importer, keep per-block placeholders.
 * It waits on the snapshot even when a live edit has since removed a block:
 * the renderer chunks ship with the route chunk from the same build and
 * origin, and a failure settles, so it holds no longer than the route chunk
 * could. Reading live content first would hold the route on that read. */
export function withPageBlocks(importer, path) {
  return () => {
    // Named routes read no address (the snapshot renderer has none). The
    // demo routes on the hash (HashRouter), as in /demo/#/faq.
    const at = path !== '*' ? `/${path}`
      : IS_DEMO ? globalThis.location.hash.slice(1).split('?')[0] || '/'
        : globalThis.location.pathname.slice(import.meta.env.BASE_URL.length - 1);
    const sections = new Set(snapshotPages.find((page) => page.path === at)?.sections?.map((section) => section.id));
    return Promise.all([
      importer(),
      loadBlockRenderers(Object.values(snapshotSiteContent).filter((block) => sections.has(block?.section)).map((block) => block.blockType)),
    ]).then(([module]) => module);
  };
}

function MapPlaceholder({ address }) {
  const card = useContext(PageLookContext);
  return (
    <div aria-hidden="true" className={`invisible ${card ? 'map-card site-card' : 'w-full max-w-xl space-y-xs'}`}>
      <div className="aspect-[4/3] min-h-[200px] w-full" />
      {address ? <p className="text-body">{address}</p> : null}
      <span>&nbsp;</span>
    </div>
  );
}

function VenueMapPlaceholder({ address }) {
  const { eventConfig } = useEventConfig();
  const venue = mapVenueFields(eventConfig?.venue);
  return venue ? <MapPlaceholder address={address || venue.address} /> : null;
}

// Hold the gallery's final size while its chunk loads: the same fixed boxes
// as gallery.css, one per picture for a grid, and the control row plus one
// row of slides for a carousel or slideshow.
function GalleryPlaceholder({ block }) {
  const count = galleryImages(block).length;
  if (count === 0) return null;
  const layout = galleryLayout(block);
  if (layout === 'grid') {
    return (
      <div aria-hidden="true" className="invisible grid grid-cols-2 gap-sm sm:grid-cols-3">
        {Array.from({ length: count }, (_, index) => (
          <div key={index} className="aspect-[4/3]" />
        ))}
      </div>
    );
  }
  return (
    <div aria-hidden="true" className="invisible">
      <div className="touch-target mb-xs" />
      <div className={layout === 'slideshow' ? 'aspect-[3/2]' : 'aspect-[4/3] w-4/5 sm:w-[calc((100%-var(--space-sm))/2)] lg:w-[calc((100%-2*var(--space-sm))/3)]'} />
    </div>
  );
}

function BlockPlaceholder({ block }) {
  if (block.blockType === 'banner') {
    // Hold about the banner's height while its chunk loads: the hero's
    // 30rem band on a wide screen; on a phone its 14rem picture over the
    // copy; for a brand color or band, the copy alone.
    const banner = bannerFields(block);
    if (!banner) return null;
    return (
      <div aria-hidden="true" className={banner.image ? 'invisible min-h-[26rem] sm:min-h-[30rem]' : 'invisible min-h-[12rem]'} />
    );
  }
  if (block.blockType === 'map') {
    const fields = mapBlockFields(block);
    if (!fields) return null;
    return block.useEventVenue === true
      ? <VenueMapPlaceholder address={fields.address} />
      : <MapPlaceholder address={fields.address} />;
  }
  if (block.blockType === 'faq_item') {
    return (
      <div aria-hidden="true" className="invisible border-hairline">
        <div className="touch-target flex items-center px-md py-sm font-heading text-lead">
          {typeof block.question === 'string' ? block.question : null}
        </div>
      </div>
    );
  }
  if (block.blockType === 'gallery') {
    return <GalleryPlaceholder block={block} />;
  }
  // Prose and quotations have variable height. Leave room for their first
  // lines while the chunk loads, without adding a wrapper to the final DOM.
  return <div aria-hidden="true" className="min-h-16" />;
}

/** Renderer for an id — UnknownBlock for anything outside the registry.
 * Own-property check so prototype names ('toString') never resolve. */
export function rendererFor(blockType) {
  return typeof blockType === 'string' &&
    Object.prototype.hasOwnProperty.call(BLOCK_RENDERERS, blockType)
    ? BLOCK_RENDERERS[blockType]
    : UnknownBlock;
}

/** Render a block or a run of blocks of its type through the registry. */
export default function BlockRenderer({ block, run }) {
  const Renderer = rendererFor(block?.blockType);
  const recover = useContext(BlockRecoveryContext);
  const placeholder = block ? <BlockPlaceholder block={block} /> : null;
  return (
    <Suspense fallback={(
      <>
        <span hidden aria-hidden="true" data-block-render-pending="" />
        {recover && placeholder
          ? <LoadingState pageLoad recover onRetry={reloadPage} phase={Renderer} placeholder={placeholder} />
          : placeholder}
      </>
    )}>
      <Renderer block={block} run={run} />
    </Suspense>
  );
}

export { UnknownBlock };
