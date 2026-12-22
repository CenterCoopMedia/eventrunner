import { matchPath } from 'react-router';
import { routePage } from './lib/routePage.jsx';
import { withAuthGate } from './components/AuthGate.jsx';
import { withPageBlocks } from './components/blocks/registry.jsx';
import { loadSpecimenPage, SPECIMEN_PATH } from './pages/specimen/specimenRoute.js';
import { loadPresetRemaps } from './lib/presetRemaps.js';
import { withAdminFont } from './lib/adminFont.js';
import { loadSpeakerSnapshot } from './lib/speakerSnapshot.js';
import { ROUTE_FRAMES } from './components/routeFrames.jsx';
import { ROUTE_NAMES } from './lib/routeNames.js';
import { IS_DEMO } from './lib/demoMode.js';
import { eventAppPath } from './lib/eventPath.js';

// Routes whose page shows a signed-in or a signed-out view. Each waits for
// auth to answer before the page decides which (#957, components/AuthGate.jsx).
const SIGNED_IN_ROUTES = new Set([
  'schedule/user/:uid',
  'speaker/profile/:stepSlug?',
  'speaker/dashboard',
  'tickets/status',
  'tickets/mine',
  'registration/:stepSlug?',
  'profile',
  'profile/change-requests',
  'profile/organization',
  'dashboard',
  'attendees',
  'attendees/:uid',
]);

function pageRoute(path, importer, label, chunkName, shape, frame) {
  const page = routePage(withPageBlocks(importer, path), { chunkName });
  if (SIGNED_IN_ROUTES.has(path)) page.Component = withAuthGate(page.Component, page.prefetch);
  return Object.assign(page, { path, label, shape, frame, name: ROUTE_NAMES[path] });
}

// The admin brings its own shell and access gate. Theme remaps are code,
// loaded alongside the editor rather than with the public first paint.
export const adminRoute = Object.assign(routePage(
  () => withAdminFont(Promise.all([import('./admin/AdminApp.jsx'), loadPresetRemaps()]).then(([module]) => module)),
  { chunkName: 'AdminApp' },
), { path: 'admin/*' });

// An organization site's front page and event pages, in a shell of their own.
export const organizerSite = routePage(() => import('./pages/organizer/OrganizerSite.jsx'), { chunkName: 'OrganizerSite' });

// Pages that show speakers load the speakers snapshot beside their chunk.
const withSpeakers = (importer) => () => Promise.all([importer(), loadSpeakerSnapshot()]).then(([module]) => module);

// Route rendering and intent matching use these same paths and importers.
// Reserved paths (speaker, ticket, profile, schedule) also receive links
// from email and must take precedence over the CMS catch-all.
export const publicRoutes = [
  pageRoute('schedule', withSpeakers(() => import('./pages/Schedule.jsx')), 'schedule', 'Schedule', 'schedule-page'),
  pageRoute('schedule/mine', withSpeakers(() => import('./pages/MySchedule.jsx')), 'your schedule', 'MySchedule', 'schedule', ROUTE_FRAMES.mySchedule),
  pageRoute('schedule/user/:uid', withSpeakers(() => import('./pages/SharedSchedule.jsx')), 'shared schedule', 'SharedSchedule', 'schedule', ROUTE_FRAMES.sharedSchedule),
  pageRoute('schedule/:sessionId', withSpeakers(() => import('./pages/SessionDetail.jsx')), 'session', 'SessionDetail', undefined, ROUTE_FRAMES.session),
  pageRoute('speakers', withSpeakers(() => import('./pages/Speakers.jsx')), 'speakers', 'Speakers', 'speakers'),
  pageRoute('speakers/:slug', withSpeakers(() => import('./pages/SpeakerDetail.jsx')), 'speaker', 'SpeakerDetail', 'speaker'),
  pageRoute('sponsors', () => import('./pages/Sponsors.jsx'), 'sponsors', 'Sponsors', 'directory', ROUTE_FRAMES.sponsors),
  pageRoute('sponsors/:slug', () => import('./pages/SponsorDetail.jsx'), 'sponsor', 'SponsorDetail', undefined, ROUTE_FRAMES.sponsor),
  pageRoute('updates', () => import('./pages/Updates.jsx'), 'updates', 'Updates', undefined, ROUTE_FRAMES.updates),
  pageRoute('updates/:id', () => import('./pages/UpdateDetail.jsx'), 'update', 'UpdateDetail', undefined, ROUTE_FRAMES.update),
  pageRoute('pitch/:stepSlug?', () => import('./pages/SessionPitch.jsx'), 'session pitch', 'SessionPitch', undefined, ROUTE_FRAMES.pitch),
  pageRoute('signin', () => import('./pages/Login.jsx'), 'sign in', 'Login', undefined, ROUTE_FRAMES.signin),
  pageRoute('speaker/accept', () => import('./pages/SpeakerAccept.jsx'), 'speaker invitation', 'SpeakerAccept', undefined, ROUTE_FRAMES.invitation),
  pageRoute('speaker/profile/:stepSlug?', () => import('./pages/SpeakerProfile.jsx'), 'speaker profile', 'SpeakerProfile', undefined, ROUTE_FRAMES.speakerProfile),
  pageRoute('speaker/dashboard', withSpeakers(() => import('./pages/SpeakerDashboard.jsx')), 'speaker dashboard', 'SpeakerDashboard', undefined, ROUTE_FRAMES.speakerDashboard),
  pageRoute('ticket/claim', () => import('./pages/TicketClaim.jsx'), 'ticket claim', 'TicketClaim', undefined, ROUTE_FRAMES.claim),
  pageRoute('tickets', () => import('./pages/Tickets.jsx'), 'tickets', 'Tickets', undefined, ROUTE_FRAMES.tickets),
  pageRoute('tickets/status', () => import('./pages/TicketStatus.jsx'), 'order status', 'TicketStatus', undefined, ROUTE_FRAMES.order),
  pageRoute('tickets/mine', () => import('./pages/MyTickets.jsx'), 'your tickets', 'MyTickets', undefined, ROUTE_FRAMES.myTickets),
  pageRoute('registration/:stepSlug?', () => import('./pages/CompleteRegistration.jsx'), 'your registration', 'CompleteRegistration', undefined, ROUTE_FRAMES.registration),
  pageRoute('profile', () => import('./pages/Profile.jsx'), 'profile', 'Profile', undefined, ROUTE_FRAMES.profile),
  pageRoute('profile/change-requests', () => import('./pages/MyChangeRequests.jsx'), 'your change requests', 'MyChangeRequests', undefined, ROUTE_FRAMES.changeRequests),
  pageRoute('profile/organization', () => import('./pages/OrganizationProfile.jsx'), 'your organization', 'OrganizationProfile', undefined, ROUTE_FRAMES.organization),
  pageRoute('dashboard', () => import('./pages/Dashboard.jsx'), 'dashboard', 'Dashboard', undefined, ROUTE_FRAMES.dashboard),
  pageRoute('attendees', () => import('./pages/Attendees.jsx'), 'attendees', 'Attendees', 'attendees'),
  pageRoute('attendees/:uid', () => import('./pages/AttendeeProfile.jsx'), 'attendee', 'AttendeeProfile', undefined, ROUTE_FRAMES.attendee),
  pageRoute('attendees/posts/:postId', () => import('./pages/AttendeeThread.jsx'), 'thread', 'AttendeeThread', undefined, ROUTE_FRAMES.thread),
  ...(loadSpecimenPage ? [pageRoute(SPECIMEN_PATH, withSpeakers(loadSpecimenPage), 'specimen book')] : []),
  pageRoute('*', () => import('./pages/ContentPage.jsx'), 'page', 'ContentPage', undefined, ROUTE_FRAMES.content),
];

export const prefetchRoutes = [{ path: '/' }, adminRoute, ...publicRoutes];

// A page that opens in Spanish waits for its Spanish text (PublicLanguageProvider),
// so its own code loads beside that text, not after it.
if (!IS_DEMO && (document.documentElement.lang === 'es' || new URLSearchParams(location.search).get('lang') === 'es')) {
  // Null for an address outside this event's mount, which draws no page.
  const path = eventAppPath(location.pathname);
  if (path) publicRoutes.find((route) => matchPath(`/${route.path}`, path))?.prefetch();
}
