// What the tab calls each account route while it loads (#957).
//
// These routes share one static shell (firebase.json rewrites them to
// app-shell.html), so the server cannot name them, and they have no page
// document for RouteTitle to derive from. Without a name, the tab showed the
// shell's "Event site", then the bare event name until auth answered, and on
// several routes for good. The shell (shellTitle.js) and DeferredPage read
// this one map, so the tab holds the same words from the first byte.
//
// Each name matches the words the page shows, and the page's own
// useDocumentTitle where it has one, so the tab does not change when the
// page renders. [English, Spanish]; a page with no Spanish copy keeps English.
// Keys are routes.jsx paths.
export const ROUTE_NAMES = {
  signin: ['Sign in', 'Iniciar sesión'],
  'speaker/accept': ['Your invitation'],
  'speaker/profile/:stepSlug?': ['Your speaker profile'],
  'speaker/dashboard': ['Speaker dashboard'],
  'ticket/claim': ['Claim your ticket'],
  'tickets/status': ['Order status'],
  'tickets/mine': ['Your tickets'],
  'registration/:stepSlug?': ['Complete your registration'],
  profile: ['Your profile'],
  'profile/change-requests': ['Your change requests'],
  'profile/organization': ['Your organization'],
  dashboard: ['Dashboard'],
};

/**
 * The English name for a path below the site's base, or null. Matches the
 * routes.jsx patterns used here: literal segments and one trailing optional
 * parameter. The shell inlines this function's source, so it stays
 * self-contained.
 *
 * @param {Record<string, string[]>} names
 * @param {string} path  e.g. "/speaker/profile/details"
 * @returns {string|null}
 */
export function routeNameFor(names, path) {
  const parts = path.split('/').filter(Boolean);
  for (const pattern of Object.keys(names)) {
    const keys = pattern.split('/');
    const optional = keys[keys.length - 1].endsWith('?');
    const fixed = optional ? keys.slice(0, -1) : keys;
    if (parts.length !== fixed.length && !(optional && parts.length === fixed.length + 1)) continue;
    if (fixed.every((key, index) => key === parts[index])) return names[pattern][0];
  }
  return null;
}
