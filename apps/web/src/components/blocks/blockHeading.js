// The heading a block draws inside a section (issue #2018).
//
// A block's own heading sits one level under its section's heading, so it
// is an h3 by default. A section whose title is hidden has no heading of
// its own: its blocks' headings move up to h2, and a banner that opens such
// a section is the section's heading and carries its id.
import { createContext, useContext } from 'react';

export const BlockHeadingContext = createContext({ level: 3, id: undefined });

/** @returns {{ level: 2 | 3, id?: string }} */
export function useBlockHeading() {
  return useContext(BlockHeadingContext);
}
