// Whether the site still shows its coming-soon page (config/launch).
//
// init-event writes `{ comingSoon: true }` on a new site's first run. Only the
// admin's confirmed open and close actions change it (functions/src/cms/launch.cjs).
// First paint reads the build-time snapshot; the live document overrides it.
// A site with no document at all is an older site, and is open.
import { useEffect, useState } from 'react';
import * as snapshotConfig from '@generated/eventConfig.js';
import { subscribeConfigDoc } from './configSource.js';
import { IS_DEMO } from './demoMode.js';

/** Whether this build was made while the site showed its coming-soon page. */
export function snapshotComingSoon() {
  if (IS_DEMO) return false;
  try {
    return snapshotConfig.launch?.comingSoon === true;
  } catch {
    // A test double of the generated module may not state the export.
    return false;
  }
}

/**
 * The stored launch state: whether visitors should see the coming-soon page,
 * when it was last changed (milliseconds, or null when nothing says), and
 * whether the live document has answered or failed. `confirmed` is true only
 * while the value shown came from the server, not a cache or a failed read.
 * An open or close sends the time, so the server can refuse one pressed from
 * an old view.
 *
 * @returns {{ comingSoon: boolean, updatedAt: number|null, answered: boolean, confirmed: boolean }}
 */
export function useLaunchState() {
  const [live, setLive] = useState(null);
  const [answered, setAnswered] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    if (IS_DEMO) return undefined;
    return subscribeConfigDoc('launch', (data) => setLive({
      comingSoon: data?.comingSoon === true, updatedAt: data?.updatedAt?.toMillis?.() ?? null,
    }), (status) => setConfirmed(status === 'confirmed'), () => setAnswered(true));
  }, []);
  if (IS_DEMO) return { comingSoon: false, updatedAt: null, answered, confirmed: false };
  return { ...(live ?? { comingSoon: snapshotComingSoon(), updatedAt: null }), answered, confirmed };
}

/** @returns {boolean} true while visitors should see the coming-soon page */
export function useComingSoon() {
  return useLaunchState().comingSoon;
}
