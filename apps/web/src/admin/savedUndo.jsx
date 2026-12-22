import { useEffect, useRef, useState } from 'react';
import { useBusyLate } from '../components/BusyLabel.jsx';
import { Notice, linkButtonClass, secondaryButtonClass } from './components/formControls.jsx';

const CONFLICT_CODES = ['edit-conflict', 'settings-conflict'];
const CHANGED_SINCE = 'Someone else changed this after your save, so Undo changed nothing.';

/**
 * The result of a save that changed the public site at once, with its Undo
 * (#1815). `undo` sends the values the save wrote as the expected ones, so
 * the server refuses an Undo over a later change by someone else. The result
 * stays until the page replaces it; give each save its own `key`.
 *
 * Put it after the save button: the button must not move under the pointer,
 * or a second press would land on Undo. This line is the save's only result:
 * a toast would say it twice, and still say "posted" after the Undo.
 *
 * @param {{ message: string, undo?: () => Promise<unknown>, undone: string, inline?: boolean, label?: string }} props
 *   undo: absent when the earlier values cannot be put back
 *   inline: draw inside the page's own status line instead of a notice
 *   label: the button's words, where the page has another Undo
 */
export default function SavedUndo({ message, undo, undone, inline = false, label = 'Undo' }) {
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
  const late = useBusyLate(busy);
  let words = problem || message;
  if (busy) words = late ? 'Still undoing your change. This is taking longer than usual.' : 'Undoing your change…';
  if (phase === 'undone') words = undone;
  // The line says the change is being undone, so the button stays as wide as its word.
  const button = undo && phase !== 'undone' && phase !== 'refused' ? (
    <button type="button" className={`${inline ? linkButtonClass : secondaryButtonClass} shrink-0 whitespace-nowrap`} onClick={run} aria-disabled={busy || undefined} aria-busy={busy || undefined}>
      {label}
    </button>
  ) : null;
  const text = <span ref={resultRef} tabIndex={-1} className="min-w-0">{words}</span>;
  if (inline) return <>{text}{button}</>;
  return <Notice tone={problem && !busy ? 'caution' : 'ok'}><span className="flex items-center gap-md">{text}{button}</span></Notice>;
}
