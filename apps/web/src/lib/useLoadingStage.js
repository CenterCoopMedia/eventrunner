import { useEffect, useState } from 'react';
import { reportHeldUp } from './fieldVitals.js';

/** Elapsed milliseconds at which each waiting stage begins. */
export const STAGES = [[1000, 'active'], [10000, 'slow'], [60000, 'prolonged']];
const ACTION_STAGES = [...STAGES.slice(0, -1), [15000, 'prolonged']];
// filter + pop: browsers before 2022 have no Array.findLast, and this runs on every page's first render.
const stageAt = (elapsed, stages) => stages.filter(([at]) => elapsed >= at).pop()?.[1] ?? 'initial';

export function createLoadingClock(inheritNavigation) {
  // Only a wait created while the HTML fallback is present shares its start.
  const boot = Boolean(inheritNavigation && globalThis.document?.getElementById('app-boot'));
  return { boot, startedAt: boot ? 0 : performance.now() };
}

function beginWait(active, shared, attempt, phase, stages, inheritNavigation) {
  const clock = shared || createLoadingClock(inheritNavigation);
  const stage = active ? stageAt(performance.now() - clock.startedAt, stages) : 'initial';
  return { active, shared, attempt, phase, clock, stage };
}

/**
 * Elapsed waiting time, never estimated progress. Callers own the request and
 * remove the loader (or set active=false) as soon as it finishes.
 * A new phase starts a local clock while the live region stays mounted.
 */
export default function useLoadingStage({ active = true, routeAttempt, phase, report = true, action = false } = {}) {
  const stages = action ? ACTION_STAGES : STAGES;
  const shared = !routeAttempt?.settled && routeAttempt?.clock;
  const attempt = shared ? routeAttempt : null;
  const [wait, setWait] = useState(() => beginWait(active, shared, attempt, phase, stages, !action));
  // A new route attempt (a navigation) begins the wait again. A wait already
  // on this attempt's clock keeps it when a retry elsewhere gives the attempt
  // a fresh one: only loaders that begin later take the new clock.
  if (wait.active !== active || wait.attempt !== attempt || wait.phase !== phase) {
    setWait(beginWait(active, shared, attempt, phase, stages));
  }
  const { clock, stage } = wait;

  useEffect(() => {
    if (!active) return undefined;
    const setStage = (next) => setWait((current) =>
      current.clock === clock && current.stage !== next ? { ...current, stage: next } : current);
    const elapsed = performance.now() - clock.startedAt;
    setStage(stageAt(elapsed, stages));
    const timers = stages.filter(([at]) => at > elapsed)
      .map(([at, next]) => setTimeout(setStage, Math.ceil(at - elapsed), next));
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [active, clock, stages]);

  useEffect(() => {
    if (!active || !report || !['slow', 'prolonged'].includes(stage) || clock.reported) return;
    clock.reported = true;
    reportHeldUp(clock.boot);
  }, [active, report, stage, clock]);

  function restart() {
    if (shared) routeAttempt.clock = createLoadingClock();
    setWait(beginWait(active, shared && routeAttempt.clock, attempt, phase, stages));
  }

  // `shared`: this wait runs on the route's clock, so the route speaks its result.
  return { stage, clock, restart, shared: Boolean(wait.shared) };
}
