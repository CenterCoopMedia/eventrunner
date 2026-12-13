// Every session's aggregate bookmark count, shared (issue #165). One
// listener per mount, ref-counted underneath by lib/bookmarkCountsSource.js
// — the schedule page, the most-saved sort, the counts figure, and the
// admin's Most saved panel (issue #182) all read this instead of each owning
// a subscription.
import { useEffect, useState } from 'react';
import { savedCounts } from '@generated/scheduleData.js';
import { subscribeBookmarkCounts } from '../lib/bookmarkCountsSource.js';

// The counts as published draw first, so a row's "N saved" line is there on
// the first paint and only its figure changes when the listener answers (#1966).
const publishedCounts = new Map(Object.entries(savedCounts ?? {}));

// A row that drew a count line keeps it: a published session the listener
// reports at zero (or not at all) carries an explicit 0, which SavedCount
// still draws. Every other zero is left out, so no row gains a line from it.
const keepPublishedLines = (live) => {
  const counts = new Map([...live].filter(([, count]) => count > 0));
  for (const id of publishedCounts.keys()) if (!counts.has(id)) counts.set(id, 0);
  return counts;
};

/**
 * @returns {{ countsById: Map<string, number>, ready: boolean, error: unknown }}
 *   `countsById` holds the published counts until the first snapshot arrives; a failed
 *   listener leaves the last-known map in place (the fail-soft rule
 *   bookmarkCountsSource owns). `ready` turns true with the first map and
 *   stays true. `error` is the listener's last failure, cleared by the next
 *   map, so a reader can tell "none saved" from "not heard yet" and from
 *   "could not hear".
 */
export function useBookmarkCounts() {
  const [state, setState] = useState(() => ({ countsById: publishedCounts, ready: false, error: null }));
  useEffect(
    () => subscribeBookmarkCounts(
      (countsById) => setState({ countsById: keepPublishedLines(countsById), ready: true, error: null }),
      (error) => setState((current) => ({ ...current, error: error ?? new Error('unknown') })),
    ),
    [],
  );
  return state;
}
