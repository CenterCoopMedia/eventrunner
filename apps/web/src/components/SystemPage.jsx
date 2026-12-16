// SystemPage — the hybrid page shell (design brief §6.1, §6.2).
//
// A system page keeps its core feature component and gains two things
// around it: composable sections, and a layout it states in its own data.
// This component owns both, so every system page renders them the same way
// and no page invents its own order.
//
// THE ORDER DOWN THE PAGE IS FIXED (brief §6.2):
//
//   nameplate (the shell)  →  `above` sections  →  core  →  `main` sections
//   →  `below` sections
//
// `main` is the default slot, and that is what keeps stored data working: a
// section written before this schema existed carries no `slot`, reads as
// `main`, and renders immediately after the core — exactly where it always
// did. No migration runs.
//
// DENSITY IS STATED, NEVER ASSUMED. The active preset states its own
// density (brief §4), so the attribute below is written from
// `statedPageLayout` and not from `resolvePageLayout`: a page that never
// chose a density must not silently override the preset's. A page that DID
// choose one sets `data-density` on its own subtree, and the custom
// properties under that attribute win for everything inside it.
//
// A custom page has no core component, so it ignores `slot` entirely and
// keeps full block composition (ContentPage.jsx). Nothing here reaches it.
import { Fragment, useEffect, useId, useState } from 'react';
import { usePublicContent } from '../contexts/PublicLanguageProvider.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePageSectionBlocks } from '../lib/usePageSectionBlocks.js';
import SectionBlocks from './blocks/SectionBlocks.jsx';
import { AboveTitleContext, useAboveTitle } from './blocks/blockHeading.js';
import { blocksDrawNow, loadBlockRenderers } from './blocks/registry.jsx';
import { PullQuoteBudget } from './blocks/pullQuoteBudget.jsx';
import SectionHead from './editorial/SectionHead.jsx';
import { sectionNaming } from './sectionNaming.jsx';
import SectionEditLink from './SectionEditLink.jsx';
import { resolvePageLayout, sectionLayoutOf, sectionsBySlot, statedPageLayout } from '../lib/pageLayout.js';

/**
 * One slot's sections, each opened by a section boundary and rendered
 * through the block registry.
 *
 * A section with no visible blocks renders nothing at all — a heading over
 * an empty section is a boundary the reader cannot cross, and the page
 * already reads without it.
 *
 * A PAGE MAY DRAW ONE OF ITS OWN SECTIONS ITSELF, and it stays in the
 * operator's order when it does. Some sections are not a list of blocks the
 * registry can draw — the home page's key facts group is an arrangement of
 * its blocks, and its sponsor strip reads a different collection entirely —
 * and the way that used to be done was to exclude the section here and
 * render it at a fixed point in the core. That silently took the section
 * out of the ordering: an operator could drag it anywhere in the admin, or
 * move it to another slot, and nothing on the page moved. `renderSection`
 * keeps the section in this list and only replaces what is drawn inside its
 * place. Exactly three answers, and the third is the only one that draws:
 *
 *   undefined     this page has nothing to say about the section, so the
 *                 default above applies, including the empty-section skip.
 *                 It is the ONE value that means "not mine" — a renderer
 *                 that falls off its own end returns it by accident and
 *                 gets the default, which is the safe accident to have.
 *   any other
 *   falsy value   draw nothing at all for it (null, false, '', 0). React
 *                 renders all of them as nothing anyway, so treating them
 *                 differently from each other would only be a trap for a
 *                 renderer that ended a `&&` chain on a falsy left side.
 *   a node        draw that instead; the node owns its own <section>.
 *
 * A custom renderer also decides for itself what "empty" means, because the
 * blocks are not where its content comes from.
 *
 * EVERY DRAWN SECTION CARRIES ONE EDIT LINK (issue #198), which renders only
 * for a signed-in admin. The default draw puts it in the section's head; a
 * custom draw receives it as the third argument and puts it in its own head.
 * A section that draws nothing has no link.
 *
 * @param {{
 *   pageId?: string,
 *   sections: object[],
 *   getSectionBlocks: (id: string) => object[],
 *   renderSection?: (section: object, blocks: object[], editLink: import('react').ReactNode) => import('react').ReactNode | undefined,
 * }} props
 */
function SlotSections({ pageId, sections, getSectionBlocks, renderSection }) {
  const uid = useId();
  const aboveTitle = useAboveTitle();
  const drawn = sections
    .map((section) => {
      const blocks = getSectionBlocks(section.id);
      const editLink = <SectionEditLink pageId={pageId} sectionId={section.id} label={section.label} />;
      const custom = renderSection ? renderSection(section, blocks, editLink) : undefined;
      if (custom !== undefined) return { section, node: custom };
      if (blocks.length === 0) return { section, node: null };
      const naming = sectionNaming({ id: `section-${section.id}`, title: section.label, lang: section.publicLanguage, hidden: section.hideLabel === true, blocks, aboveTitle }, uid);
      return {
        section,
        node: (
          <section {...naming.section} className="page-section">
            {naming.name}
            {/* The head runs to the stage: a section boundary is the
                width of the page it opens. */}
            {naming.head ? <SectionHead level={2} id={`section-${section.id}`} title={section.label} lang={section.publicLanguage} action={editLink} /> : null}
            {/* The blocks fill the same width as the head's rule
                (issue #1469). */}
            <div className="mt-md">
              <SectionBlocks blocks={blocks} layout={sectionLayoutOf(section)} {...naming.blocks} />
            </div>
            {/* A hidden heading takes its edit link along; the link comes
                after the content instead (issue #1461). */}
            {naming.head ? null : <div className="mt-sm">{editLink}</div>}
          </section>
        ),
      };
    })
    // Every falsy answer means the same thing: draw nothing here.
    .filter(({ node }) => Boolean(node));
  if (drawn.length === 0) return null;
  return drawn.map(({ section, node }) => <Fragment key={section.id}>{node}</Fragment>);
}

/**
 * @param {{
 *   pageId: string | string[],         // the cmsPages id, e.g. 'schedule',
 *                                      // or ids/paths to try in order
 *   exclude?: string[],                // section ids the core renders itself
 *   renderSection?: (section: object, blocks: object[], editLink: import('react').ReactNode) => import('react').ReactNode | undefined,
 *                                      // draw one section differently, in
 *                                      // its own place in the order
 *   aboveOnly?: boolean,               // a loading shape draws only the
 *                                      // sections above its core
 *   children: import('react').ReactNode
 *     | ((layout: ReturnType<typeof resolvePageLayout>) => import('react').ReactNode),
 * }} props the remaining props land on the <article>.
 */
export default function SystemPage({
  pageId,
  exclude = [],
  renderSection,
  children,
  aboveOnly = false,
  ...articleProps
}) {
  const { getPage } = usePublicContent();
  const { features } = useEventConfig();
  // Every system route now seeds a cmsPages document (scripts/lib/seed.cjs,
  // held by a test that reads every <SystemPage pageId="…"> in this app).
  // A route can still find nothing — an operator deleted the page, or the
  // content has not loaded yet — and `null` reads as the default layout and
  // no sections, which is what the route rendered before layouts existed.
  const page = [pageId].flat().map((key) => getPage(key)).find(Boolean) ?? null;
  const layout = resolvePageLayout(page);
  const stated = statedPageLayout(page);
  const sections = (page?.sections ?? []).filter((section) => !exclude.includes(section.id));
  const getSectionBlocks = usePageSectionBlocks(sections, features);
  const slots = sectionsBySlot(sections);
  // The core may need the layout it renders under — `arrangement` on a
  // directory, most of all — so it may arrive as a function of it.
  const core = typeof children === 'function' ? children(layout) : children;
  // A loading shape draws its above sections only if every block in them
  // draws at its real height from the shape's first frame. A placeholder that
  // grew inside the shape would push its heading and wait down (#1580, NC
  // Summit /sponsors: a banner 416 → 813 px). Decided once, so code that
  // arrives later cannot add the sections above a drawn heading either; the
  // page then draws them when it takes over.
  const [shapeDrawsAbove] = useState(() => !aboveOnly
    || slots.above.every((section) => blocksDrawNow(getSectionBlocks(section.id))));
  // A withheld section's code still starts now, so a block added live (not in
  // the snapshot withPageBlocks reads) is ready when the page takes over.
  const withheldTypes = shapeDrawsAbove ? '' : [...new Set(slots.above
    .flatMap((section) => getSectionBlocks(section.id).map((block) => block.blockType)))].join(' ');
  useEffect(() => {
    if (withheldTypes) loadBlockRenderers(withheldTypes.split(' '))?.catch(() => {});
  }, [withheldTypes]);

  // The page's one pull quote (expansion record §3.1) goes to the first
  // quote block in READING order — above, then main, then below — which is
  // not the operator's section order once slots are stated.
  const readingOrder = [...slots.above, ...slots.main, ...slots.below];

  return (
    <PullQuoteBudget sections={readingOrder} getSectionBlocks={getSectionBlocks}>
      <article {...(stated.density ? { 'data-density': stated.density } : null)} {...articleProps}>
        {shapeDrawsAbove ? (
          <AboveTitleContext.Provider value>
            <SlotSections
              pageId={page?.id}
              sections={slots.above}
              getSectionBlocks={getSectionBlocks}
              renderSection={renderSection}
            />
          </AboveTitleContext.Provider>
        ) : null}
        {core}
        {aboveOnly ? null : (
          <>
            <SlotSections
              pageId={page?.id}
              sections={slots.main}
              getSectionBlocks={getSectionBlocks}
              renderSection={renderSection}
            />
            <SlotSections
              pageId={page?.id}
              sections={slots.below}
              getSectionBlocks={getSectionBlocks}
              renderSection={renderSection}
            />
          </>
        )}
      </article>
    </PullQuoteBudget>
  );
}
