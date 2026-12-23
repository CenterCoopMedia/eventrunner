import { useEffect, useRef, useState } from 'react';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { STAGES } from '../lib/useLoadingStage.js';

/** The line each waiting stage shows and says, in the page's language. */
export function useWaitingDetails() {
  const { text } = usePublicLanguage();
  return {
    slow: text('This is taking longer than usual. We’re still waiting for a response.', 'Esto está tardando más de lo habitual. Seguimos esperando una respuesta.'),
    prolonged: text('We haven’t received a result after a minute. You can keep waiting.', 'No hemos recibido un resultado después de un minuto. Puedes seguir esperando.'),
  };
}

export const COMPLETION_DELAY_MS = 300;

export default function LoadingAnnouncement({
  label, stage, clock, result, resultClassName, prolongedAnnouncement, active = true, completion, onAnnounce,
}) {
  const { language } = usePublicLanguage();
  const detail = useWaitingDetails()[stage];
  const [announcement, setAnnouncement] = useState(null);
  const [completed, setCompleted] = useState('');
  const localClock = useRef({});
  const primed = useRef(false);
  const activeWait = useRef(null);
  // Told each time this region writes a waiting line (lib/routeLoading.jsx).
  const announced = useRef(onAnnounce);
  announced.current = onAnnounce;
  const toldResult = useRef(undefined);
  // A wait that ended before its words were known: a route-owned wait gets
  // them when the whole route settles (lib/routeLoading.jsx).
  const untold = useRef(null);

  useEffect(() => {
    const previous = activeWait.current;
    if (!active) {
      activeWait.current = null;
      const ended = previous ?? (completion !== undefined ? untold.current : null);
      if (previous) untold.current = completion === undefined ? previous : null;
      else if (completion !== undefined) untold.current = null;
      if (ended) {
        setCompleted(completion && performance.now() - ended.startedAt >= COMPLETION_DELAY_MS ? completion : '');
      } else {
        setCompleted((message) => message === completion ? message : '');
      }
      primed.current = true;
      return undefined;
    }
    untold.current = null;
    if (!previous) setCompleted('');
    if (clock) {
      // Changing work keeps the completion clock. Retrying the same work
      // starts a new attempt and may finish before the speech threshold.
      const continued = previous && (previous.clock === clock || previous.label !== label);
      activeWait.current = { clock, label, startedAt: continued ? previous.startedAt : clock.startedAt };
    }

    if (result !== undefined || stage === 'initial' || !label) {
      // A result written into this region (a stalled wait's message) is a
      // line the reader heard here.
      if (result && toldResult.current !== result) announced.current?.();
      toldResult.current = result;
      setAnnouncement(null);
      localClock.current.announcedStage = 0;
      primed.current = true;
      return undefined;
    }

    const attempt = clock ?? localClock.current;
    const stageNumber = STAGES.findIndex(([, name]) => name === stage) + 1;
    const message = stage === 'prolonged' && prolongedAnnouncement
      ? `${prolongedAnnouncement} ${detail}` : detail ?? label;
    if (stageNumber <= (attempt.announcedStage ?? 0)) {
      // A language switch says the stage already heard again in the new language.
      setAnnouncement((current) => {
        if (current && current.language !== language) return { label, message, language };
        return previous && previous.label !== label ? null : current;
      });
      primed.current = true;
      return undefined;
    }
    const announce = () => {
      primed.current = true;
      // A route's chunk and data loaders may mount separately on the same clock.
      if (stageNumber <= (attempt.announcedStage ?? 0)) return;
      attempt.announcedStage = stageNumber;
      setAnnouncement({ label, message, language });
      announced.current?.();
    };
    if (primed.current) {
      announce();
      return undefined;
    }

    // An inherited wait can mount past a deadline. Give the empty region a
    // paint before writing its first line so it is registered by the reader.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(announce); });
    return () => cancelAnimationFrame(frame);
  }, [active, clock, completion, detail, label, language, prolongedAnnouncement, result, stage]);

  const waiting = announcement && stage !== 'initial' && announcement.label === label ? announcement.message : '';
  const settled = completed === completion ? completed : '';
  return (
    <p className={result === undefined ? 'sr-only' : resultClassName} role="status" aria-live="polite" aria-atomic="true">
      {result ?? (active ? waiting : settled)}
    </p>
  );
}
