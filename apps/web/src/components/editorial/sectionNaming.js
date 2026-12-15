// How a page section is named for assistive technology (issue #2018).
//
// A visible title is the section's heading. A hidden title must not become
// a heading nobody can see: screen readers announced the organizer's
// internal section name as an h2 before the visitor copy. So a section with
// a hidden title has no heading of its own:
//
// - when it opens with a banner, the banner's heading is the section's
//   heading: an h2 that carries the section's id, so #section-… links and
//   aria-labelledby still find it;
// - otherwise the section keeps its name as aria-label, and the section
//   itself carries the id and tabIndex -1, so a #section-… link still has a
//   place to move focus to.
//
// Either way the blocks' own headings move up one level, to h2, because no
// h2 stands above them.
import { bannerFields } from '../blocks/bannerBlockFields.js';

/**
 * @param {{ id: string, title: string, hidden?: boolean, blocks?: object[] }} section
 * @returns {{
 *   section: Record<string, unknown>,          // props for the <section>
 *   head: boolean,                             // whether to draw SectionHead
 *   blocks: { headingLevel?: 2, leadHeadingId?: string }, // props for SectionBlocks
 * }}
 */
export function sectionNaming({ id, title, hidden = false, blocks = [] }) {
  if (!hidden) return { section: { 'aria-labelledby': id }, head: true, blocks: {} };
  const first = blocks[0];
  if (first?.blockType === 'banner' && bannerFields(first)) {
    return { section: { 'aria-labelledby': id }, head: false, blocks: { headingLevel: 2, leadHeadingId: id } };
  }
  return { section: { id, 'aria-label': title, tabIndex: -1 }, head: false, blocks: { headingLevel: 2 } };
}
