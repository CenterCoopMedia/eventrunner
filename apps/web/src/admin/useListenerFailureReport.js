// A background read that fails while its rows are on screen blocks nothing,
// so the organizer sees nothing and we report it (docs/COPY_STYLE.md, Errors
// the admin shows). One failure can be a blip that the retry heals, so the
// report waits for a second failure in a row, or for the failure to last
// LISTENER_REPORT_DELAY_MS. Each source reports once per browser session,
// counted only when the server accepted the report.
import { useEffect, useRef } from 'react';
import { isClientErrorReportingEnabled, reportClientError } from '../lib/errorReporting.js';

export const LISTENER_REPORT_DELAY_MS = 30_000;

const reportedSources = new Set();

/** For tests: forget which sources this session already reported. */
export function resetListenerFailureReportsForTest() {
  reportedSources.clear();
}

/** Report a lasting background failure for `source`, once per session. */
export function reportListenerFailure(source, error) {
  if (reportedSources.has(source) || !isClientErrorReportingEnabled()) return;
  // Held while the report is in flight; released if it was not delivered, so
  // a later failure from this source can report again.
  reportedSources.add(source);
  void reportClientError({
    message: `A background read keeps failing (${source}).`,
    url: globalThis.location?.pathname ?? null,
    context: { source, code: typeof error?.code === 'string' ? error.code : null },
  }).then((delivered) => { if (!delivered) reportedSources.delete(source); });
}

/**
 * @param {string} source the reportClientError context.source name
 * @param {{ error: unknown, hasRows?: boolean }} state the listener's current
 *   failure (any truthy value; a new value counts as a new failure, a falsy
 *   one as a recovery) and whether rows are on screen
 * @returns {boolean} true when a failure notice should show: the read failed
 *   and there is nothing on screen, so the organizer's goal is blocked
 */
export function useListenerFailureReport(source, { error, hasRows = false }) {
  const failuresInARow = useRef(0);
  const lastError = useRef(null);

  useEffect(() => {
    if (!error) {
      failuresInARow.current = 0;
      lastError.current = null;
      return undefined;
    }
    if (error !== lastError.current) {
      lastError.current = error;
      failuresInARow.current += 1;
    }
    if (failuresInARow.current >= 2) {
      reportListenerFailure(source, error);
      return undefined;
    }
    const timer = setTimeout(() => reportListenerFailure(source, error), LISTENER_REPORT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [error, source]);

  return Boolean(error) && !hasRows;
}
