// The shell's unpublished count as pages read it. Kept apart from
// PendingChangesContext.jsx, whose provider calls the count endpoint, so a
// page that only reads the count does not appear to make that call
// (adminWarmup.test.js follows imports to list each section's writes).
import { createContext, useContext } from 'react';

export const PendingChangesContext = createContext(null);
const NO_HOLD = () => () => {};
const OUTSIDE = { ready: false, total: 0, quiet: false, speakOnRelease: false, holdCountAnnouncements: NO_HOLD };

/** The shell's unpublished count; outside a provider it is never ready. */
export function usePendingChanges() {
  return useContext(PendingChangesContext) ?? OUTSIDE;
}
