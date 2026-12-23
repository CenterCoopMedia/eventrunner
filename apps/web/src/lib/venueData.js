// What a person needs at the venue, loaded while the page is idle (#2433):
// the code of the pages, and the data they show. The SDK keeps what a listener
// reads in memory, so My schedule and a session open with no signal, with the
// saved sessions and with the times and rooms as published now. My tickets shows
// the tickets read here (savedTickets.js).
import { siteHasRoute } from 'shared/routing';
import { subscribeMyBookmarks } from './bookmarksSource.js';
import { subscribeContentCollection } from './contentSource.js';
import { saveTickets, savedTicketsFor } from './savedTickets.js';
import { ticketingRequest } from './ticketingCommerce.js';

const VENUE_PATHS = new Set(['schedule/mine', 'schedule/:sessionId', 'tickets/mine']);

/**
 * @param {{ user: import('firebase/auth').User, features: object, routes: { path: string, prefetch: () => void, frame?: { feature?: string|string[] } }[] }} person
 * @returns {() => void} stops the listeners
 */
export function loadVenue({ user, features, routes }) {
  const { uid } = user;
  const stopped = new AbortController();
  const stops = [];
  const load = () => {
    const pages = routes.filter(({ path, frame }) => VENUE_PATHS.has(path) && siteHasRoute(path, features)
      && [frame?.feature ?? []].flat().every((name) => features[name]));
    pages.forEach((page) => page.prefetch());
    const paths = pages.map(({ path }) => path);
    if (paths.includes('schedule/:sessionId')) stops.push(subscribeContentCollection('cmsSchedule', 'published', () => {}));
    if (paths.includes('schedule/mine')) stops.push(subscribeMyBookmarks(uid, () => {}));
    if (paths.includes('tickets/mine') && user.emailVerified && !savedTicketsFor(uid)) {
      ticketingRequest('ticketingMyTickets', { user, body: {}, signal: stopped.signal }).then((page) => {
        // The page itself can have read them in the meantime.
        if (!stopped.signal.aborted && !savedTicketsFor(uid)) saveTickets(uid, page);
      }, () => {});
    }
  };
  // Safari has no idle callback.
  const idle = globalThis.requestIdleCallback ? requestIdleCallback(load) : setTimeout(load, 3000);
  return () => {
    (globalThis.cancelIdleCallback ?? clearTimeout)(idle);
    stopped.abort();
    stops.forEach((stop) => stop?.());
  };
}
