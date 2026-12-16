// The heading a block draws inside a section (issue #2018).
//
// A block's own heading sits one level under its section's heading, so it
// is an h3 by default. A section whose title is hidden has no heading of
// its own: its blocks' headings move up to h2, or a banner that opens such
// a section is its h2 and the blocks after it stay h3.
import { createContext, useContext } from 'react';

export const BlockHeadingContext = createContext({ level: 3 });

// Sections in a system page's `above` slot sit before the page's h1
// (SystemPage.jsx). A banner there keeps its title as visible text, not a
// heading, so the h1 still opens the page outline (#2018). Every system
// page core draws that h1.
export const AboveTitleContext = createContext(false);

/** @returns {boolean} */
export function useAboveTitle() {
  return useContext(AboveTitleContext);
}

/** @returns {{ level: 2 | 3 }} */
export function useBlockHeading() {
  return useContext(BlockHeadingContext);
}
