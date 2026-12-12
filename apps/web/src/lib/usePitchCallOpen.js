import { useEffect, useState } from 'react';
import { isPitchCallOpen, readClosesAt } from 'shared/pitchCall';
import { subscribePitchCall } from './pitchSource.js';
import { IS_DEMO } from './demoMode.js';
import { pitchCall as deployedPitchCall } from '@generated/eventConfig.js';

// setTimeout stores its delay in 32 bits; a longer wait fires at once.
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * True while the live call for sessions accepts pitches. A read error, a
 * missing document, or a passed deadline reads as closed, the same rule the
 * /pitch page and the server use. A call with no deadline stays open until
 * staff turn it off.
 */
export function usePitchCallOpen() {
  // The call as deployed draws the action on the first paint, instead of
  // pushing the home hero down when the listener answers (#1580). The live
  // call replaces it; a change after the deploy moves the page once.
  const [settings, setSettings] = useState(IS_DEMO ? null : deployedPitchCall ?? null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (IS_DEMO) return undefined;
    return subscribePitchCall(setSettings, () => setSettings(null));
  }, []);
  const deadline = Date.parse(readClosesAt(settings?.closesAt));
  const open = isPitchCallOpen(settings, now);
  useEffect(() => {
    if (!open || !Number.isFinite(deadline)) return undefined;
    // Re-check once at the deadline so the action leaves without a reload.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(deadline - Date.now() + 1, MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [open, deadline, now]);
  return open;
}
