import { useRevisionPair } from './useRevisionPair.js';
import { useMemo } from 'react';
import { mergeOrganizationRevisions } from './organizationDoc.js';

/** The organizations, live and draft, in the order the sponsors page draws them (issue #192). */
export function useAdminOrganizations() {
  const { live, drafts, error, ready, lastServerRead, stale } = useRevisionPair('cmsOrganizations', 'cmsOrganizations_drafts');

  const rows = useMemo(() => mergeOrganizationRevisions(live, drafts), [live, drafts]);

  return {
    rows,
    // Both server snapshots have arrived. They arrive in no fixed order, and a row
    // built before the drafts arrive is the live doc alone.
    ready,
    loading: !ready && !error,
    error,
    lastServerRead,
    stale,
    findRow: (id) => rows.find((row) => row.id === id) ?? null,
  };
}
