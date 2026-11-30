// Block renderer registry — the frontend half of the BLOCK_TYPES contract
// (functions/src/cms/blockTypes.cjs, spec §5.2). One renderer per registry
// id; the parity test in registry.test.jsx imports the backend registry and
// asserts the two sets match exactly, so adding a block type is a two-file
// change that cannot silently ship half-done.
import { createContext, lazy, Suspense, useContext } from 'react';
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

export const loadLatestUpdatesBlock = () => import('./LatestUpdatesBlock.jsx');
export const BlockRecoveryContext = createContext(false);

export const BLOCK_RENDERERS = Object.freeze({
  // Keep the Home hero, information cards and opening copy ready for first
  // paint. Add new block types with a dynamic import.
  text: TextBlock,
  richtext: RichTextBlock,
  image: ImageBlock,
  cta: CtaBlock,
  stat: StatBlock,
  fact: FactBlock,
  list_item: ListItemBlock,
  map: lazy(() => import('./MapBlock.jsx')),
  quote: lazy(() => import('./QuoteBlock.jsx')),
  faq_item: lazy(() => import('./FaqItemBlock.jsx')),
  link_group: lazy(() => import('./LinkGroupBlock.jsx')),
  latest_updates: lazy(loadLatestUpdatesBlock),
  sponsor_package: lazy(() => import('./SponsorPackageBlock.jsx')),
  gallery: lazy(() => import('./GalleryBlock.jsx')),
  timeline: lazy(() => import('./TimelineBlock.jsx')),
  banner: lazy(() => import('./BannerBlock.jsx')),
});

function MapPlaceholder({ address }) {
  return (
    <div aria-hidden="true" className="invisible w-full max-w-prose space-y-xs">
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
    <Suspense fallback={recover && placeholder ? (
      <LoadingState recover onRetry={reloadPage} phase={Renderer} placeholder={placeholder} />
    ) : placeholder}>
      <Renderer block={block} run={run} />
    </Suspense>
  );
}

export { UnknownBlock };
