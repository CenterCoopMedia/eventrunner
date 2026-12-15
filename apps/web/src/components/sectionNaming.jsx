// How a page section is named for assistive technology (issue #2018).
//
// A visible title is the section's heading. A hidden title must not become
// a heading nobody can see: screen readers announced the organizer's
// internal section name as an h2 before the visitor copy. So a section with
// a hidden title has no heading of its own, and the section itself carries
// the id and tabIndex -1, so a #section-… link always has a place to move
// focus to, also while a block is still loading:
//
// - when it opens with a banner, the banner's heading is the section's
//   heading and name: an h2, with the blocks after it a level under it;
// - otherwise the section is named by its title in a hidden element, which
//   keeps the title's own language, and the blocks' headings move up to h2,
//   because no h2 stands above them.
import { bannerFields } from './blocks/bannerBlockFields.js';

/**
 * @param {{ id: string, title: string, lang?: string, hidden?: boolean, blocks?: object[] }} section
 * @returns {{
 *   section: Record<string, unknown>,   // props for the <section>
 *   head: boolean,                      // whether to draw SectionHead
 *   name: import('react').ReactNode,    // draw inside the <section>
 *   blocks: { headingLevel?: 2, leadHeadingId?: string }, // props for SectionBlocks
 *   headingLevel: 2 | 3,                // for block headings drawn outside SectionBlocks
 * }}
 */
export function sectionNaming({ id, title, lang, hidden = false, blocks = [] }) {
  if (!hidden) return { section: { 'aria-labelledby': id }, head: true, name: null, blocks: {}, headingLevel: 3 };
  const target = { id, tabIndex: -1 };
  const first = blocks[0];
  if (first?.blockType === 'banner' && bannerFields(first)) {
    const headingId = `${id}-heading`;
    return { section: { ...target, 'aria-labelledby': headingId }, head: false, name: null, blocks: { leadHeadingId: headingId }, headingLevel: 3 };
  }
  const nameId = `${id}-name`;
  return {
    section: { ...target, 'aria-labelledby': nameId },
    head: false,
    name: <span id={nameId} lang={lang} hidden>{title}</span>,
    blocks: { headingLevel: 2 },
    headingLevel: 2,
  };
}
