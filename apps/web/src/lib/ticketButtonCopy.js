// The ticket button a page draws before the live catalog answers: the state
// the server put in the page (functions/src/public/oldCopy.cjs), or else the
// state the build carries. Signed-in pages come from one fixed file, so they
// have the build's. `served` tells the two apart.
import { ticketing } from '@generated/eventConfig.js';

export function ticketButtonCopy() {
  try {
    const served = globalThis.document?.querySelector('meta[name="eventrunner-tickets"]')?.content;
    if (served) return { ...JSON.parse(served), served: true };
  } catch { /* the built-in state stands */ }
  return ticketing ?? {};
}
