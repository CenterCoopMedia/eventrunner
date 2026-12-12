// The shell reads one server-maintained count document. The Unpublished
// changes page loads its own rows only while it is open.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAdminApi } from './adminApi.js';
import { COLLECTION_CHOICES, pendingSentence } from './collectionWords.js';
import { subscribePendingCounts } from './pendingCountsSource.js';
import { isClientErrorReportingEnabled, reportClientError } from '../lib/errorReporting.js';

// A count that keeps failing is ours to fix, not the organizer's: the page
// shows nothing for it and reports it once per browser session. One failure
// can be a blip the retry heals, so the report waits for a second one in a
// row with no count between them. A report that does not arrive leaves the
// session free to report the next lasting failure; one in flight holds back
// a second.
let reportState = 'idle'; // 'idle' | 'sending' | 'sent'

/** For tests: forget that this session already reported. */
export function resetPendingCountReportForTest() {
  reportState = 'idle';
}

function reportLastingFailure(error) {
  if (reportState !== 'idle' || !isClientErrorReportingEnabled()) return;
  reportState = 'sending';
  void reportClientError({
    message: 'The unpublished changes count keeps failing to load.',
    url: globalThis.location?.pathname ?? null,
    context: { source: 'pending-count', code: typeof error?.code === 'string' ? error.code : null },
  }).then((delivered) => { reportState = delivered ? 'sent' : 'idle'; });
}

const PendingChangesContext = createContext(null);
const NO_HOLD = () => () => {};
const OUTSIDE = { ready: false, total: 0, quiet: false, speakOnRelease: false, holdCountAnnouncements: NO_HOLD };

export function PendingChangesProvider({ children }) {
  const call = useAdminApi();
  const [state, setState] = useState({ counts: null, error: null });

  useEffect(() => {
    setState({ counts: null, error: null });
    let failuresInARow = 0;
    return subscribePendingCounts(
      () => call('cmsEnsurePendingCounts', {}),
      (counts) => {
        failuresInARow = 0;
        setState({ counts, error: null });
      },
      (error) => {
        failuresInARow += 1;
        if (failuresInARow >= 2) reportLastingFailure(error);
        setState((current) => ({ ...current, error }));
      },
    );
  }, [call]);

  // While this tab's own publish runs, its progress line speaks for each
  // chunk, so the count line stays quiet (#1866). Each hold is released once;
  // `speak` asks the count line to say the total it ends on, for a caller
  // whose result line does not say it.
  const [hold, setHold] = useState({ count: 0, speakOnRelease: false });
  const holdCountAnnouncements = useCallback(() => {
    setHold((current) => ({ count: current.count + 1, speakOnRelease: current.count > 0 && current.speakOnRelease }));
    let released = false;
    return ({ speak = false } = {}) => {
      if (released) return;
      released = true;
      setHold((current) => ({ count: current.count - 1, speakOnRelease: current.speakOnRelease || speak }));
    };
  }, []);

  // Stable across holds, so a recount timer is not restarted by one.
  const recount = useCallback(() => call('cmsEnsurePendingCounts', { force: true }), [call]);

  const value = useMemo(() => ({
    quiet: hold.count > 0,
    speakOnRelease: hold.speakOnRelease,
    holdCountAnnouncements,
    ready: state.counts !== null,
    counts: state.counts,
    recount,
    error: state.error,
    total: COLLECTION_CHOICES.reduce((total, { id }) => total + (state.counts?.[id] ?? 0), 0),
    sentence: pendingSentence(state.counts),
  }), [state, recount, hold, holdCountAnnouncements]);

  return <PendingChangesContext.Provider value={value}>{children}</PendingChangesContext.Provider>;
}

/** The shell's unpublished count; outside a provider it is never ready. */
export function usePendingChanges() {
  return useContext(PendingChangesContext) ?? OUTSIDE;
}

// Long enough for the count document and the draft listeners, which change
// in one server transaction, to both deliver.
const RECOUNT_SETTLE_MS = 3000;

/**
 * The Unpublished changes page holds the live draft rows. When their counts
 * still differ from the stored count after the settle time, the server
 * recounts once. The stored count drifts only through writes outside the CMS
 * functions (an older function during a deploy, a direct database edit), and
 * the server repairs only a count that would go below zero, so without this
 * an overcount stays on the count mark. Pass null until the rows are complete.
 */
export function useRecountWhenDrifted(liveCounts) {
  const { counts, recount } = usePendingChanges();
  const recounted = useRef(null);
  const drift = liveCounts && counts
    && COLLECTION_CHOICES.some(({ id }) => liveCounts[id] !== counts[id])
    ? JSON.stringify([liveCounts, counts])
    : null;
  useEffect(() => {
    if (!drift) {
      // Agreement clears the guard, so a later drift of the same shape is repaired too.
      recounted.current = null;
      return undefined;
    }
    if (!recount || recounted.current === drift) return undefined;
    const timer = setTimeout(() => {
      recounted.current = drift;
      Promise.resolve(recount()).catch((error) => {
        // A failed recount retries on the next observation (a new count or rows), never on a re-render.
        recounted.current = null;
        console.warn('Unpublished count recount failed.', error);
      });
    }, RECOUNT_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [drift, recount]);
}
