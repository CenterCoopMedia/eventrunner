// Venue networks fail between two taps, and a page whose code was never
// loaded cannot open then. So a person with a ticket or a registration gets
// the code of the pages they need there, and their saved sessions, while the page
// is idle, from the day before the event until it ends (docs/performance/public-bundle-budget.md).
import { useEffect } from 'react';
import { getEventPhase } from 'shared/config/lifecycle';
import { siteHasRoute } from 'shared/routing';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { useEventClock } from '../hooks/useEventClock.js';

const VENUE_PATHS = new Set(['schedule/mine', 'schedule/:sessionId', 'tickets/mine']);
const DAY_MS = 24 * 60 * 60 * 1000;

/** @param {{ routes: { path: string, prefetch: () => void, frame?: { feature?: string|string[] } }[] }} props */
export default function VenuePages({ routes }) {
  const { eventConfig, features } = useEventConfig();
  const { uid, profile } = useProfile();
  const now = useEventClock();
  const near = ['ticketed', 'approved'].includes(profile?.registrationStatus)
    && [now, new Date(now.getTime() + DAY_MS)].some((at) => getEventPhase(eventConfig, at) === 'in_progress');
  useEffect(() => {
    const connection = navigator.connection;
    if (!near || connection?.saveData || /2g/.test(connection?.effectiveType)) return undefined;
    let open = true;
    let stop = () => {};
    const load = () => {
      const pages = routes.filter(({ path, frame }) => VENUE_PATHS.has(path) && siteHasRoute(path, features)
        && [frame?.feature ?? []].flat().every((name) => features[name]));
      pages.forEach((page) => page.prefetch());
      if (!pages.some(({ path }) => path === 'schedule/mine')) return;
      // The SDK keeps what a listener reads in memory, so My schedule then has the saved sessions too.
      import('../lib/bookmarksSource.js').then(({ subscribeMyBookmarks }) => {
        if (open) stop = subscribeMyBookmarks(uid, () => {});
      }, () => {});
    };
    // Safari has no idle callback.
    const idle = globalThis.requestIdleCallback ? requestIdleCallback(load) : setTimeout(load, 3000);
    return () => {
      open = false;
      (globalThis.cancelIdleCallback ?? clearTimeout)(idle);
      stop();
    };
  }, [near, routes, features, uid]);
  return null;
}
