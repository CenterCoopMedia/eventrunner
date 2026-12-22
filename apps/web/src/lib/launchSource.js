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

/** @returns {boolean} true while visitors should see the coming-soon page */
export function useComingSoon() {
  return useLaunch().comingSoon;
}

/** The same state, with whether the live document has answered or failed. */
export function useLaunch() {
  const [live, setLive] = useState(null);
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    if (IS_DEMO) return undefined;
    return subscribeConfigDoc('launch', (data) => setLive(data?.comingSoon === true), undefined, () => setAnswered(true));
  }, []);
  return { comingSoon: IS_DEMO ? false : live ?? snapshotComingSoon(), answered };
}
