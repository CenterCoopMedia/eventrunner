// How a page section is named for assistive technology (issue #2018).
//
// A visible title is the section's heading. A hidden title must not become
// a heading nobody can see: screen readers announced the organizer's
// internal section name as an h2 before the visitor copy. So a section with
// a hidden title has no heading of its own. It is named by its title in a
// hidden element, which keeps the title's own language and is there while
// any block is still loading, and the section itself carries the id and
// tabIndex -1, so a #section-… link always has a place to move focus to.
// The blocks' headings move up a level, because no h2 stands above them:
//
// - when it opens with a banner, the banner's heading is an h2, with the
//   blocks after it a level under it;
// - otherwise every block heading is an h2. That includes a section above
//   the page title, where a banner's heading is plain text (BannerBlock,
//   AboveTitleContext), so the blocks after it have no h2 above them.
//
// The hidden name's id is built from the caller's useId, never from the
// section id: a section labelled "Sponsor name" has the anchor
// section-sponsor-name, which a suffixed id could repeat.
import { bannerFields } from './blocks/bannerBlockFields.js';

/**
 * @param {{ id: string, title: string, lang?: string, hidden?: boolean, blocks?: object[], aboveTitle?: boolean }} section
 * @param {string} uid the calling component's useId(); one per component is enough
 * @returns {{
 *   section: Record<string, unknown>,   // props for the <section>
 *   head: boolean,                      // whether to draw SectionHead
 *   name: import('react').ReactNode,    // draw inside the <section>
 *   blocks: { headingLevel?: 2 | 3, leadHeading?: true }, // props for SectionBlocks
 *   headingLevel: 2 | 3,                // for block headings drawn outside SectionBlocks
 * }}
 */
export function sectionNaming({ id, title, lang, hidden = false, blocks = [], aboveTitle = false }, uid) {
  if (!hidden) return { section: { 'aria-labelledby': id }, head: true, name: null, blocks: {}, headingLevel: 3 };
  const nameId = `${uid}${id}`;
  const first = blocks[0];
  const banner = !aboveTitle && first?.blockType === 'banner' && Boolean(bannerFields(first));
  return {
    section: { id, tabIndex: -1, 'aria-labelledby': nameId },
    head: false,
    name: <span id={nameId} lang={lang} hidden>{title}</span>,
    blocks: banner ? { headingLevel: 3, leadHeading: true } : { headingLevel: 2 },
    headingLevel: banner ? 3 : 2,
  };
}
