// What a person needs at the venue, loaded while the page is idle (#2433):
// the code of the pages, and the data they show. The SDK keeps what a listener
// reads in memory, so My schedule and a session open with no signal, with the
// saved sessions and with the times and rooms as published now.
import { siteHasRoute } from 'shared/routing';
import { subscribeMyBookmarks } from './bookmarksSource.js';
import { subscribeContentCollection } from './contentSource.js';

const VENUE_PATHS = new Set(['schedule/mine', 'schedule/:sessionId', 'tickets/mine']);

/**
 * @param {{ uid: string, features: object, routes: { path: string, prefetch: () => void, frame?: { feature?: string|string[] } }[] }} person
 * @returns {() => void} stops the listeners
 */
export function loadVenue({ uid, features, routes }) {
  const connection = navigator.connection;
  if (connection?.saveData || /2g/.test(connection?.effectiveType)) return () => {};
  const stops = [];
  const load = () => {
    const pages = routes.filter(({ path, frame }) => VENUE_PATHS.has(path) && siteHasRoute(path, features)
      && [frame?.feature ?? []].flat().every((name) => features[name]));
    pages.forEach((page) => page.prefetch());
    const paths = pages.map(({ path }) => path);
    if (paths.includes('schedule/:sessionId')) stops.push(subscribeContentCollection('cmsSchedule', 'published', () => {}));
    if (paths.includes('schedule/mine')) stops.push(subscribeMyBookmarks(uid, () => {}));
  };
  // Safari has no idle callback.
  const idle = globalThis.requestIdleCallback ? requestIdleCallback(load) : setTimeout(load, 3000);
  return () => {
    (globalThis.cancelIdleCallback ?? clearTimeout)(idle);
    stops.forEach((stop) => stop?.());
  };
}
