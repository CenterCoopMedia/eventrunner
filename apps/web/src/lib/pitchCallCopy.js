// The call for sessions a page draws before the live one answers: the call the
// server put in the page when it changed after the build
// (functions/src/public/oldCopy.cjs), or else the call the build carries.
import { pitchCall as deployedPitchCall } from '@generated/eventConfig.js';

export function pitchCallCopy() {
  try {
    const served = globalThis.document?.querySelector('meta[name="eventrunner-pitch-call"]')?.content;
    if (served) return JSON.parse(served);
  } catch { /* the built-in call stands */ }
  return deployedPitchCall ?? null;
}
