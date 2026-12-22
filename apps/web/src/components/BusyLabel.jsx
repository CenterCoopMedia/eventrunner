import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { STAGES } from '../lib/useLoadingStage.js';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { announce, prepareAnnouncer } from '../lib/announce.js';

/** The waiting stage at which a busy control says it is late (ten seconds). */
export const LATE_AFTER = STAGES.find(([, stage]) => stage === 'slow')[0];

/** "Saving the session…" becomes "Still saving the session…": the line a screen reader hears. */
export function lateWords(pending) {
  return `Still ${pending.charAt(0).toLowerCase()}${pending.slice(1)}`;
}

/** The fallback when "Still <verb>…" would not fit the control on one line. */
export const WAITING_WORDS = 'Waiting…';

/**
 * The late words a busy control shows: "Saving the session…" becomes
 * "Still saving…", which fits the width the control already holds. A control
 * too narrow for that shows "Waiting…" instead (`fits` false).
 */
export function shortLateWords(pending, fits = true) {
  if (!fits) return WAITING_WORDS;
  const verb = pending.split(' ')[0].replace(/…$/, '');
  return `Still ${verb.charAt(0).toLowerCase()}${verb.slice(1)}…`;
}

/**
 * True once `busy` has held for LATE_AFTER; false again the moment it ends.
 * `busy` may be a value that names the step, such as a batch count: a new
 * value starts the wait again, and is never late on its first render.
 */
export function useBusyLate(busy) {
  const [lateFor, setLateFor] = useState(null);
  useEffect(() => {
    // Cleared when the work ends, so the next press of the same control
    // starts its own ten seconds.
    if (!busy) {
      setLateFor(null);
      return undefined;
    }
    const timer = setTimeout(() => setLateFor(busy), LATE_AFTER);
    return () => clearTimeout(timer);
  }, [busy]);
  return Boolean(busy) && lateFor === busy;
}

/**
 * The first words of every stalled count (a CSV batch, a publish run, an
 * announcement send). Each caller adds what the reader can do next.
 */
export const COUNT_STALLED_WORDS = 'The count has not changed for ten seconds.';

/**
 * The words inside a busy control. `pending` names the work ("Saving the
 * session…") and shows from the press. The rest label and the pending words
 * hold the control's width from the start. Past ten seconds the control shows
 * "Still saving…", on one line inside that width, or "Waiting…" where even
 * that would wrap, so the control never grows and neighbours never move. A
 * screen reader hears the full words once: "Still saving the session. This
 * is taking longer than usual."
 *
 * `measured` work states its own count in a progress line, which owns the
 * stall message. Time alone never makes it late, so the control keeps its
 * pending words and adds no second line for a screen reader.
 *
 * The control itself keeps aria-busy and refuses a second press; this
 * component only owns the words.
 *
 * @param {{ busy: boolean, pending: string, measured?: boolean, children: React.ReactNode }} props
 */
export default function BusyLabel({ busy, pending, measured = false, children }) {
  const { text } = usePublicLanguage();
  const ref = useRef(null);
  const pendingRef = useRef(null);
  const lateRef = useRef(null);
  const escalates = busy && !measured;
  const isLate = useBusyLate(escalates);
  const [fits, setFits] = useState(true);
  const line = text(`${lateWords(pending).replace(/…$/, '.')} This is taking longer than usual.`, `${pending.replace(/…$/, '.')} Está tardando más de lo habitual.`);

  // Before the late words paint: if "Still saving…" would take a second
  // line, show "Waiting…" instead. A new press starts from the short words.
  // Both spans align to the start, so each measures its own lines rather
  // than the grid row they share.
  useLayoutEffect(() => {
    if (!isLate) {
      setFits(true);
      return;
    }
    const late = lateRef.current;
    const oneLine = pendingRef.current;
    if (late && oneLine && late.offsetHeight > oneLine.offsetHeight) setFits(false);
  }, [isLate, pending]);

  // The region is in place from the press, ten seconds before its line.
  useEffect(() => {
    if (escalates) prepareAnnouncer(ref.current);
  }, [escalates]);

  useEffect(() => {
    if (!isLate) return undefined;
    return announce(ref.current, line);
  }, [isLate, line]);

  return (
    <span ref={ref} className="inline-grid min-w-0">
      <span className={`[grid-area:1/1] ${busy ? 'invisible' : ''}`} aria-hidden={busy || undefined}>{children}</span>
      <span ref={pendingRef} className={`[grid-area:1/1] self-start ${busy && !isLate ? '' : 'invisible'}`} aria-hidden={!busy || isLate || undefined}>
        {pending}
      </span>
      {isLate ? <span ref={lateRef} className="[grid-area:1/1] w-0 min-w-full self-start">{text(shortLateWords(pending, fits), 'Esperando…')}</span> : null}
    </span>
  );
}
