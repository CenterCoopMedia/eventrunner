// The addresses that belong to a conference. An organization site (ADR 0012)
// has none, so each of them answers like any address the site does not have,
// and no button or link to one is drawn. Updates are there while they are on.
const CONFERENCE_PATH_RE = /^\/?(?:schedule|speakers?|sponsors|attendees|pitch|registration|tickets?)(?:\/|$)/;
const UPDATES_PATH_RE = /^\/?updates(?:\/|$)/;

/**
 * @param {string} path a route path or an address on the site
 * @param {{ events?: boolean, updates?: boolean }} features
 */
export function siteHasRoute(path, features) {
  if (features?.events !== true) return true;
  return !CONFERENCE_PATH_RE.test(path) && (features.updates === true || !UPDATES_PATH_RE.test(path));
}
