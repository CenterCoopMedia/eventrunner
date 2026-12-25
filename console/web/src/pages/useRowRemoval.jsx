import { useEffect, useRef, useState } from 'react';
import { ActionResult } from '../ActionFeedback.jsx';

/**
 * Taking a row off a list on the Team page: the row that asks first, focus
 * back on its button after Cancel, and the result, focused, in the place of
 * the row that went away. `outcome` is useTeam's; its key is the row's id.
 */
export function useRowRemoval(outcome) {
  const [confirming, setConfirming] = useState(null);
  const [refocus, setRefocus] = useState(null);
  const [removed, setRemoved] = useState(null);
  const buttons = useRef(new Map());
  const resultRef = useRef(null);

  useEffect(() => {
    if (refocus) {
      buttons.current.get(refocus)?.focus();
      setRefocus(null);
    }
  }, [refocus]);

  useEffect(() => {
    if (outcome?.kind === 'success' && removed?.id === outcome.key) resultRef.current?.focus();
  }, [outcome, removed]);

  return {
    confirming,
    ask: setConfirming,
    cancel(id) {
      setConfirming(null);
      setRefocus(id);
    },
    /** `run` sends the change and answers true when it is saved. */
    async remove(id, index, run) {
      setRemoved({ id, index });
      if (await run()) setConfirming(null);
    },
    /** Another change to a row: its result does not take focus. */
    forget: () => setRemoved(null),
    buttonRef: (id) => (node) => { if (node) buttons.current.set(id, node); else buttons.current.delete(id); },
    resultRef,
    /** `rows` (each keyed by its id), with the result of a removed row where that row was. */
    withResult(rows, feedback) {
      if (!removed || outcome?.key !== removed.id || rows.some((row) => row.key === removed.id)) return rows;
      const at = Math.min(removed.index, rows.length);
      return [
        ...rows.slice(0, at),
        <li key={`removed-${removed.id}`} className="card console-feedback-row">
          <ActionResult result={outcome} focusRef={resultRef} {...feedback} />
        </li>,
        ...rows.slice(at),
      ];
    },
  };
}
