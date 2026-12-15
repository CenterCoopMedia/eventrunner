// The heading a block draws inside a section (issue #2018).
//
// A block's own heading sits one level under its section's heading, so it
// is an h3 by default. A section whose title is hidden has no heading of
// its own: its blocks' headings move up to h2, or a banner that opens such
// a section is its h2 and the blocks after it stay h3.
import { createContext, useContext } from 'react';

export const BlockHeadingContext = createContext({ level: 3 });

/** @returns {{ level: 2 | 3 }} */
export function useBlockHeading() {
  return useContext(BlockHeadingContext);
}
