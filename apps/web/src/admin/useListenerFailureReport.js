// A background read that fails while its rows are on screen blocks nothing,
// so the organizer sees nothing and we report it (docs/COPY_STYLE.md, Errors
// the admin shows). One failure can be a blip that the retry heals, so the
// report waits for a second failure in a row, or for the failure to last
// LISTENER_REPORT_DELAY_MS. Each source reports once per browser session,
// counted only when the server accepted the report.
import { useEffect, useRef, useState } from 'react';
import { useLastAdminWrite } from './adminWriteClock.js';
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

/** What a page shows when its list missed the organizer's own change. */
export const CATCH_UP_MESSAGE = 'The list has not caught up with your change yet.';

/**
 * @param {string} source the reportClientError context.source name
 * @param {{ error: unknown, hasRows?: boolean, lastServerRead?: number, stale?: boolean }} state
 *   the listener's current failure (any truthy value; a new value counts as a
 *   new failure, a falsy one as a recovery), whether rows are on screen, and
 *   the readStamp() of the last read the server answered: taken when a
 *   one-shot read started, or when a listener delivery that isServerDelivery
 *   arrived. Without one, no server read is known, so every write counts as
 *   newer than the rows: cached rows can be older than a write made before
 *   the page opened. stale: from a list fed by several listeners, true
 *   while any of them failed and has not come back from the server; without
 *   it, a list counts as stale from a failure until its server read moves.
 * @returns {false | 'blocked' | 'behind'} which failure notice to show:
 *   'blocked' when the read failed with nothing on screen; 'behind' when it
 *   failed after the organizer's own write (adminWriteClock) and no server
 *   read since, so the rows may miss their change; false otherwise. A
 *   'behind' failure stays shown until a server read, even if a cached
 *   delivery clears the error.
 */
export function useListenerFailureReport(source, { error, hasRows = false, lastServerRead, stale: staleGiven }) {
  const failuresInARow = useRef(0);
  const lastError = useRef(null);
  const read = lastServerRead ?? 0;
  // Only a server read ends a run of failures: a retry that delivers cached
  // rows and fails again is the same lasting failure, and it must still be
  // reported.
  const failedAtRead = useRef(null);

  useEffect(() => {
    if (!error) {
      const recovered = staleGiven === undefined ? read !== failedAtRead.current : !staleGiven;
      if (failedAtRead.current !== null && recovered) {
        failuresInARow.current = 0;
        failedAtRead.current = null;
      }
      lastError.current = null;
      return undefined;
    }
    failedAtRead.current = read;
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
  }, [error, source, read, staleGiven]);

  const behind = useLastAdminWrite() > read;
  // A failure seen while the rows are behind stays shown until they are not:
  // a cached delivery that clears the error does not end it, nor does a
  // server read that still predates the write; only a server read after it.
  const [failedBehind, setFailedBehind] = useState(false);
  useEffect(() => {
    if (error && behind) setFailedBehind(true);
    else if (!behind) setFailedBehind(false);
  }, [error, behind]);
  // A list that failed stays stale until its server read moves on, even if a
  // cached delivery cleared the error first: a write made in that window
  // finds old rows, so it shows the warning too.
  const [staleAtRead, setStaleAtRead] = useState(null);
  useEffect(() => {
    if (error) setStaleAtRead(read);
    else if (staleAtRead !== null && read !== staleAtRead) setStaleAtRead(null);
  }, [error, read, staleAtRead]);
  // A list fed by several listeners says itself whether it is stale: its
  // merged read can move while one listener is still stale.
  const stale = staleGiven ?? (staleAtRead !== null && staleAtRead === read);

  if (error && !hasRows) return 'blocked';
  if (behind && (error || failedBehind || stale)) return 'behind';
  return false;
}
