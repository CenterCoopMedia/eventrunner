// What's new for organizers: one JSON file per entry in ./whatsNew, written
// in the pull request that ships the feature. CONTRIBUTING.md has the format.
// Only the What's new page imports this file, so the entries stay out of the
// admin entry chunk.
const files = import.meta.glob('./whatsNew/*.json', { eager: true, import: 'default' });

/**
 * Newest first. Entries of one date go in file name order.
 *
 * @type {{ id: string, date: string, title: string, summary: string,
 *   setup?: string, needs?: 'team' | 'stripe', feature?: string, to?: string,
 *   conference?: true }[]} `conference` hides an entry on a site that runs small events, where its page has another use
 */
export const WHATS_NEW = Object.entries(files)
  .map(([path, entry]) => ({ id: path.slice(path.lastIndexOf('/') + 1, -'.json'.length), ...entry }))
  .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
