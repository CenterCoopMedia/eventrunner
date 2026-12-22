import { useEffect, useRef, useState } from 'react';
import BusyLabel from '../components/BusyLabel.jsx';
import { Notice, secondaryButtonClass } from './components/formControls.jsx';

const CONFLICT_CODES = ['edit-conflict', 'settings-conflict'];
const CHANGED_SINCE = 'Someone else changed this after your save, so Undo changed nothing.';

/**
 * The result of a save that changed the public site at once, with its Undo
 * (#1815). `undo` sends the values the save wrote as the expected ones, so
 * the server refuses an Undo over a later change by someone else. The result
 * stays until the page replaces it; give each save its own `key`.
 *
 * Put it after the save button: the button must not move under the pointer,
 * or a second press would land on Undo.
 *
 * @param {{ message: string, undo?: () => Promise<unknown>, undone: string }} props
 *   undo: absent when the earlier values cannot be put back
 */
export default function SavedUndo({ message, undo, undone }) {
  const [phase, setPhase] = useState('saved');
  const [problem, setProblem] = useState('');
  const running = useRef(false);
  const resultRef = useRef(null);

  // The pressed button leaves with the Undo, so focus goes to the result.
  useEffect(() => { if (phase === 'undone') resultRef.current?.focus({ preventScroll: true }); }, [phase]);

  async function run() {
    if (running.current) return;
    running.current = true;
    setPhase('undoing');
    setProblem('');
    try {
      await undo();
      setPhase('undone');
    } catch (error) {
      setProblem(CONFLICT_CODES.includes(error?.code) ? CHANGED_SINCE : `Undo did not finish. ${error.message}`);
      setPhase(CONFLICT_CODES.includes(error?.code) ? 'refused' : 'saved');
    } finally {
      running.current = false;
    }
  }

  const busy = phase === 'undoing';
  return (
    <div ref={resultRef} tabIndex={-1}>
      <Notice tone={problem ? 'caution' : 'ok'} message={phase === 'undone' ? undone : problem || message}>
        {undo && phase !== 'undone' && phase !== 'refused' ? (
          <>
            {' '}
            <button type="button" className={secondaryButtonClass} onClick={run} aria-disabled={busy || undefined} aria-busy={busy || undefined}>
              <BusyLabel busy={busy} pending="Undoing your change…">Undo</BusyLabel>
            </button>
          </>
        ) : null}
      </Notice>
    </div>
  );
}
