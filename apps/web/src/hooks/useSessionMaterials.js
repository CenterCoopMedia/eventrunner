// The approved-materials list (and count) for one session (issue #23).
// One listener per mount over `session_materials_public`,
// shared by session/MaterialsLink.jsx (count only) and SessionDetail's
// materials list (the full rows) — same "shared subscription hook" shape
// as useMyBookmarks.js.
import { useEffect, useLayoutEffect, useState } from 'react';
import { materialCounts } from '@generated/scheduleData.js';
import { subscribeSessionMaterials } from '../lib/materialsSource.js';

/**
 * @param {string|undefined} sessionId
 * @returns {{ materials: Array<{id: string, sessionId: string, type: string,
 *   filename: string, reviewStatus: string}>, loading: boolean, answered: boolean }}
 *   `loading` ends with an answer or a failure, `answered` only with an answer
 */
export function useSessionMaterials(sessionId) {
  const [materials, setMaterials] = useState([]);
  const [loading, setLoading] = useState(Boolean(sessionId));
  const [answered, setAnswered] = useState(false);

  // Before paint, so a row that mounts after the answer draws its link at once.
  useLayoutEffect(() => {
    // Clear immediately on a sessionId change (same class of bug the
    // reactions hook fixes): without this, switching from session A to B
    // keeps rendering A's rows until B's first snapshot arrives — usually
    // instant off the shared listener's in-memory grouping
    // (materialsSource.js), but not guaranteed. Fail-soft retention
    // (subscribeSessionMaterials keeping last-known values on a listener
    // error) still applies AFTER this reset, so it only ever retains data
    // for the CURRENT session, never a stale previous one.
    setMaterials([]);
    setLoading(Boolean(sessionId));
    setAnswered(false);
    const unsubscribe = subscribeSessionMaterials(
      sessionId,
      (rows) => {
        setMaterials(rows);
        setLoading(false);
        setAnswered(true);
      },
      () => setLoading(false),
    );
    return unsubscribe;
  }, [sessionId]);

  return { materials, loading, answered };
}

/** How long after the page opens its rows may wait for the counts. */
const COUNTS_WAIT_MS = 1000;

/**
 * Start the shared read with the page, and say when the rows can be drawn:
 * after the answer, a failure or one second, whichever is first. The counts
 * are then in the rows from the start, and a late link does not add a line
 * to one (#2368). The second is the limit because a weak connection must not
 * hide the reader's schedule.
 *
 * @param {boolean} enabled
 * @returns {boolean}
 */
export function useMaterialsSettled(enabled) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    const settle = () => setSettled(true);
    const timer = setTimeout(settle, COUNTS_WAIT_MS);
    const unsubscribe = subscribeSessionMaterials('page', settle, settle);
    return () => {
      clearTimeout(timer);
      unsubscribe();
      setSettled(false);
    };
  }, [enabled]);
  return !enabled || settled;
}

/**
 * Materials count for a session, or null when there are none — the shape
 * session/MaterialsLink.jsx (`if (!count) return null`) expects. The
 * published count draws until the live one answers, so the link is in its
 * row on the first paint and does not add a line to it later (#2368).
 *
 * @param {{ id?: string }} [session]
 * @returns {number|null}
 */
export function useSessionMaterialsCount(session) {
  const { materials, answered } = useSessionMaterials(session?.id);
  return (answered ? materials.length : materialCounts?.[session?.id]) || null;
}
