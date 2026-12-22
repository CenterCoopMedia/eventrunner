import { useMemo } from 'react';
import { mergeSmallEventRevisions } from './smallEventDoc.js';
import { useRevisionPair } from './useRevisionPair.js';

/** The events of an organization site, live and draft (#685). */
export function useAdminEvents() {
  const { live, drafts, ...pair } = useRevisionPair('cmsEvents', 'cmsEvents_drafts');
  const rows = useMemo(() => mergeSmallEventRevisions(live, drafts), [live, drafts]);
  return { ...pair, rows, findRow: (id) => rows.find((row) => row.id === id) ?? null };
}
