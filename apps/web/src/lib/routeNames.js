// What the tab calls each account route while it loads (#957).
//
// These routes share one static shell (firebase.json rewrites them to
// app-shell.html), so the server cannot name them, and they have no page
// document for RouteTitle to derive from. Without a name, the tab showed the
// shell's "Event site", then the bare event name until auth answered, and on
// several routes for good. DeferredPage reads this map from the route's
// first render; the shell carries the event name until then (shellTitle.js).
//
// Each name matches the words the page shows, and the page's own
// useDocumentTitle where it has one, so the tab does not change when the
// page renders. [English, Spanish]; a page with no Spanish copy keeps English.
// Keys are routes.jsx paths.
export const ROUTE_NAMES = {
  signin: ['Sign in', 'Iniciar sesión'],
  'speaker/accept': ['Your invitation', 'Tu invitación'],
  'speaker/profile/:stepSlug?': ['Your speaker profile', 'Tu perfil de ponente'],
  'speaker/dashboard': ['Speaker dashboard', 'Panel de ponente'],
  'ticket/claim': ['Claim your ticket', 'Reclama tu entrada'],
  'tickets/status': ['Order status', 'Estado del pedido'],
  'tickets/mine': ['Your tickets', 'Tus entradas'],
  'registration/:stepSlug?': ['Complete your registration', 'Completa tu inscripción'],
  profile: ['Your profile', 'Tu perfil'],
  'profile/change-requests': ['Your change requests', 'Tus solicitudes de cambio'],
  'profile/organization': ['Your organization', 'Tu organización'],
  dashboard: ['Dashboard', 'Panel personal'],
  // The directory's page document names these once it loads; until then the
  // tab would read the bare event name.
  attendees: ['Attendees', 'Asistentes'],
  'attendees/:uid': ['Attendees', 'Asistentes'],
  'attendees/posts/:postId': ['Attendees', 'Asistentes'],
};
