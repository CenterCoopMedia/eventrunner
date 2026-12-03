import { useRevisionPair } from './useRevisionPair.js';
import { useMemo } from 'react';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { mergeSessionRevisions } from './sessionDoc.js';

export function useAdminSessions() {
  const { eventConfig } = useEventConfig();
  const { live, drafts, error, ready, lastServerRead, stale } = useRevisionPair('cmsSchedule', 'cmsSchedule_drafts');

  const groups = useMemo(
    () => mergeSessionRevisions(live, drafts, eventConfig.days ?? [], eventConfig.timezone),
    [live, drafts, eventConfig.days, eventConfig.timezone],
  );
  const rows = useMemo(() => groups.flatMap((group) => group.rows), [groups]);

  return {
    groups,
    rows,
    loading: !ready && !error,
    ready,
    error,
    lastServerRead,
    stale,
    findRow: (id) => rows.find((row) => row.id === id) ?? null,
  };
}
