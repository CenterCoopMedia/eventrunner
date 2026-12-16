// THE PAGE'S ONE ORNAMENT. With the set's divider switched on, or a divider
// uploaded, a page draws the drawing once: where the opening (the hero or
// the page title, with any intro under it) gives way to the content, above
// the first block that renders a section heading, across that block's full
// width. Every other section boundary
// keeps the hairline rule (SectionHead.jsx).
//
// Which block is first is a fact of the rendered page, not of any one
// section component: sections can be hidden, reordered, drawn by a page's
// own renderer, or come from the page's core. So the page shell decides it
// once (Layout.jsx), from the DOM it rendered, before the browser paints:
// a layout effect on the first commit, then a mutation or resize observer
// callback, both of which run before the next frame. The marks only add
// a padding and a pseudo-element the shell's CSS draws (index.css), so the
// first frame a reader sees is already the final one.

import { useLayoutEffect } from 'react';

const BOUNDARY = '.section-boundary';
export const OPENING = 'data-opening';
export const OPENING_BOUNDARY = 'data-opening-boundary';

function drawn(element) {
  return element.getBoundingClientRect().height > 1;
}

/**
 * A block that is content: a section boundary, or a block that draws one. A
 * section with no boundary of its own (a page header, an introduction whose
 * heading is hidden) is still part of the opening, so the ornament goes where
 * the first section heading opens, as the first of the old per-section
 * dividers did.
 */
function isContent(element) {
  if (!drawn(element)) return false;
  if (element.matches(BOUNDARY)) return true;
  return [...element.querySelectorAll(BOUNDARY)].some(drawn);
}

/**
 * The first content block after the page's opening, or null.
 *
 * The opening is the block that holds the page's h1. From the h1, each
 * ancestor's later siblings are tried in turn, so the answer is the first
 * content at the level where the opening ends, whether that is the next
 * section of an article or the row after a hero. A page with no h1 opens on
 * its first section boundary, taken at its row.
 *
 * @param {Element} main
 * @returns {Element | null}
 */
export function openingBlock(main) {
  const heading = main.querySelector('h1');
  for (let node = heading; node && node !== main; node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      if (isContent(next)) return next;
    }
  }
  if (heading) return null;
  const first = [...main.querySelectorAll(BOUNDARY)].find(drawn);
  if (!first) return null;
  return first.closest('.stage-row') ?? first.closest('section') ?? first;
}

/**
 * The boundaries the ornament stands for: the block's first boundary and
 * any other that starts on the same line, such as the second column of a
 * two-column row. Their own rules give way to the ornament.
 *
 * @param {Element} block
 * @returns {Element[]}
 */
export function openingBoundaries(block) {
  const boundaries = [...(block.matches(BOUNDARY) ? [block] : []), ...block.querySelectorAll(BOUNDARY)].filter(drawn);
  if (boundaries.length === 0) return [];
  const top = boundaries[0].getBoundingClientRect().top;
  return boundaries.filter((boundary) => Math.abs(boundary.getBoundingClientRect().top - top) < 1);
}

/**
 * Mark the page's opening block and the boundaries it stands for, and clear
 * any mark left on another element. Touches the DOM only where a mark
 * changes, so a pass over a page that is already right writes nothing.
 *
 * @param {Element} main
 */
export function markOpening(main) {
  const block = openingBlock(main);
  const boundaries = new Set(block ? openingBoundaries(block) : []);
  for (const element of main.querySelectorAll(`[${OPENING}]`)) {
    if (element !== block) element.removeAttribute(OPENING);
  }
  for (const element of main.querySelectorAll(`[${OPENING_BOUNDARY}]`)) {
    if (!boundaries.has(element)) element.removeAttribute(OPENING_BOUNDARY);
  }
  if (block && !block.hasAttribute(OPENING)) block.setAttribute(OPENING, '');
  for (const boundary of boundaries) {
    if (!boundary.hasAttribute(OPENING_BOUNDARY)) boundary.setAttribute(OPENING_BOUNDARY, '');
  }
}

/** Remove every mark, for a site that turns the divider off. */
export function clearOpening(main) {
  for (const element of main.querySelectorAll(`[${OPENING}], [${OPENING_BOUNDARY}]`)) {
    element.removeAttribute(OPENING);
    element.removeAttribute(OPENING_BOUNDARY);
  }
}

/**
 * Keep the marks on the page in `mainRef` while `active`. A site with no
 * divider runs nothing and writes nothing, so its pages are unchanged.
 *
 * The observers watch only the tree's shape and size, never attributes, so
 * the marks this writes do not wake them again.
 *
 * @param {{ current: Element | null }} mainRef
 * @param {boolean} active
 * @param {unknown} [mount] changes when the element in `mainRef` is replaced
 */
export function useOpeningDivider(mainRef, active, mount) {
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main || !active) return undefined;
    const mark = () => markOpening(main);
    mark();
    const mutations = new MutationObserver(mark);
    mutations.observe(main, { childList: true, subtree: true });
    // A two-column row stacks on a phone, which changes which boundaries
    // share the first line.
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(mark) : null;
    sizes?.observe(main);
    return () => {
      mutations.disconnect();
      sizes?.disconnect();
      clearOpening(main);
    };
  }, [mainRef, active, mount]);
}
