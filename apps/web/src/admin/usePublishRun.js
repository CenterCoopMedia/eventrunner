import { useEffect, useRef, useState } from 'react';
import { publishRunCounts } from './publishRunWords.js';
import { subscribePublishRun } from './publishRunsSource.js';
import { usePendingChanges } from './PendingChangesContext.jsx';

/**
 * Track only the row named by this bulk publish or the row it resumes.
 *
 * While the run is this tab's own, the shell's count line stays quiet and
 * the progress line speaks for each chunk (#1866). A chunk commits its row
 * progress and the count document in one batch, and the row turns `done`
 * only after the last chunk, so a server snapshot of the `done` row comes
 * with the count the run ends on. The hold lasts until that snapshot, or
 * until the listener loses the server, the call fails, or the caller
 * unmounts; never on a timer.
 *
 * `settled` names how the last run ended: `final` when the count it ends on
 * has arrived, `lost` when the listener lost the server first. At that point
 * `statesRemaining(outcome)` asks the caller whether its result line will
 * state what remains; `settled.remaining` records the answer. When it does
 * not, the count line says the count the run ends on.
 *
 * @param {Function} call
 * @param {{ statesRemaining?: (outcome: 'final' | 'lost') => boolean }} [options]
 */
export default function usePublishRun(call, { statesRemaining } = {}) {
  const { holdCountAnnouncements } = usePendingChanges();
  const [run, setRun] = useState(null);
  const [settled, setSettled] = useState(null);
  const tracked = run && (run.pending || run.settling) ? run.attempt : null;
  const release = useRef(null);

  useEffect(() => {
    if (!tracked) return undefined;
    const end = holdCountAnnouncements();
    release.current = end;
    // A failure, a new run or leaving the page: the count line says where
    // the count stands, so nothing is lost.
    return () => end({ speak: true });
  }, [tracked, holdCountAnnouncements]);

  useEffect(() => {
    if (!tracked) return undefined;
    return subscribePublishRun(tracked.id, (row) => {
      const counts = publishRunCounts(row);
      const receivedAt = performance.now();
      setRun((current) => {
        if (current?.attempt !== tracked) return current;
        const changed = counts.published !== (current.counts?.published ?? 0)
          || counts.skipped !== (current.counts?.skipped ?? 0);
        return { ...current, counts, countChangedAt: changed ? receivedAt : current.countChangedAt, done: row.status === 'done' };
      });
    }, () => setRun((current) => (current?.attempt === tracked && !current.lost ? { ...current, lost: true } : current)),
    (unconfirmed) => setRun((current) => (current?.attempt === tracked && current.unconfirmed !== unconfirmed
      ? { ...current, unconfirmed }
      : current)));
  }, [tracked]);

  // The call has answered; the run ends when its last count has arrived or
  // the listener can no longer bring it. A listener that has given only a
  // cache snapshot when the call answers is offline (see subscribePublishRun),
  // whichever of the two came first.
  useEffect(() => {
    if (!run?.settling) return;
    const outcome = run.done || run.nothing ? 'final' : run.lost || run.unconfirmed ? 'lost' : null;
    if (!outcome) return;
    const remaining = Boolean(statesRemaining?.(outcome));
    release.current?.({ speak: !remaining });
    setSettled({ attempt: run.attempt, outcome, remaining });
    setRun(null);
  }, [run, statesRemaining]);

  async function publish(body, resumeRow) {
    const { queueId } = body;
    const id = queueId ?? globalThis.crypto.randomUUID();
    const attempt = { id, startedAt: performance.now() };
    setSettled(null);
    setRun((current) => {
      const previous = queueId && current?.attempt.id === queueId ? current.counts : null;
      return {
        attempt,
        pending: true,
        counts: previous ?? (resumeRow ? publishRunCounts(resumeRow) : null),
        countChangedAt: attempt.startedAt,
      };
    });
    try {
      const response = await call('cmsPublish', queueId ? body : { ...body, requestId: id });
      // With no queue row nothing was published, so no count is coming.
      setRun((current) => (current?.attempt === attempt
        ? { ...current, pending: false, settling: true, nothing: !response?.queueId }
        : current));
      return response;
    } catch (error) {
      setRun((current) => {
        if (current?.attempt !== attempt) return current;
        return error?.queueId === id ? { ...current, pending: false } : null;
      });
      throw error;
    }
  }

  // A settling run has finished its work, so it shows no progress.
  return { publish, run: run?.settling ? null : run, settled, holding: Boolean(tracked) };
}
