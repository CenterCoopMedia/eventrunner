// Admin area root — everything under /admin lives inside this one subtree, so
// App.jsx carries a single route for it (`<Route path="admin/*">`).
//
// Gating (client side, convenience only — functions/src/core/auth.cjs
// requireAdmin and firestore.rules are the enforcement):
//   • auth still loading → a loading state, never a flash of denial;
//   • signed out        → redirect to /signin, remembering where they were;
//   • access check fails → explain the failed check and let the user retry;
//   • signed in, not an admin → a plain denial, no retry affordance.
// "Admin" is exactly what AuthContext's admin probe reports: a read of an
// admin-only drafts collection, decided by firestore.rules isAdmin(), which
// is the same config/bootstrap + verified-email test the server's
// requireAdmin applies. Its tri-state (adminStatus) is what keeps the gate
// from answering before the probe has. Which TIER the admin holds is
// AdminLayout's concern: each docket item declares the tier it needs, and
// the layout hides the rest and refuses their routes (issue #186).
import { Suspense, useEffect, useState } from 'react';
import { lazyPage as lazy } from '../lib/routePage.jsx';
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from 'react-router';
import { blockEditorPath, pageSectionPath } from '../lib/adminPaths.js';
import { useLaunchState } from '../lib/launchSource.js';
import { RouteLoadingContext } from '../lib/routeLoading.jsx';
import { RouteLoadingReady, useRouteLoadingAttempt } from '../lib/routeLoadingReady.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { AdminEmptyState, AdminErrorState, AdminLoadingState } from './components/adminChrome.jsx';
import AdminLayout from './AdminLayout.jsx';
import DoorVolunteer from './DoorVolunteer.jsx';
import WhatsNewHeader from './components/WhatsNewHeader.jsx';
import ErrorBoundary from '../components/ErrorBoundary.jsx';
import AdminSpeakersList from './pages/AdminSpeakersList.jsx';
import AdminLiveUpdates from './pages/AdminLiveUpdates.jsx';
import AdminFeedback from './pages/AdminFeedback.jsx';
import AdminWebMcpRegistration from '../webmcp/AdminWebMcpRegistration.jsx';
import { warmAdminUrl } from './adminWarmup.js';

// Start the opened section's write endpoints as soon as the admin code runs,
// before sign-in and the layout, so the first save or delete is not cold
// (#1749). A non-admin URL (a prefetch from a public page) warms nothing.
warmAdminUrl(location.pathname);

// The overview is the page the admin opens on (issue #179). Lazy like the
// sessions list, so its figures and panels stay out of the admin entry chunk
// (scripts/ci/bundle-budget.json).
const AdminSessionPitches = lazy(() => import('./pages/AdminSessionPitches.jsx'), 'AdminSessionPitches');
const AdminPagesList = lazy(() => import('./pages/AdminPagesList.jsx'), 'AdminPagesList');
const AdminPageEditor = lazy(() => import('./pages/AdminPageEditor.jsx'), 'AdminPageEditor');
const AdminWebAddress = lazy(() => import('./pages/AdminWebAddress.jsx'), 'AdminWebAddress');
const AdminPitchSettings = lazy(() => import('./pages/AdminPitchSettings.jsx'), 'AdminPitchSettings');
const AdminRegistrationForm = lazy(() => import('./pages/AdminRegistrationForm.jsx'), 'AdminRegistrationForm');
const AdminBadgeSettings = lazy(() => import('./pages/AdminBadgeSettings.jsx'), 'AdminBadgeSettings');
const AdminPitchImport = lazy(() => import('./pages/AdminPitchImport.jsx'), 'AdminPitchImport');
const AdminSpeakerReminders = lazy(() => import('./pages/AdminSpeakerReminders.jsx'), 'AdminSpeakerReminders');
// Scheduled reminders (issue #518): one screen behind one link.
const AdminReminderSchedules = lazy(() => import('./pages/AdminReminderSchedules.jsx'), 'AdminReminderSchedules');
const AdminSpeakerMail = lazy(() => import('./pages/AdminSpeakerMail.jsx'), 'AdminSpeakerMail');
const AdminOverview = lazy(() => import('./pages/AdminOverview.jsx'), 'AdminOverview');
const AdminWhatsNew = lazy(() => import('./pages/AdminWhatsNew.jsx'), 'AdminWhatsNew');
const AdminSetup = lazy(() => import('./pages/AdminSetup.jsx'), 'AdminSetup');
const AdminSessionsList = lazy(() => import('./pages/AdminSessionsList.jsx'), 'AdminSessionsList');
// Event settings is the largest page in this area — the whole config/event
// form plus the venue editor, which now carries the map panel and its
// markers. Statically imported it rode into the admin entry chunk that every
// other admin screen waits on, and the venue map pushed that chunk past the
// deferred ceiling (scripts/ci/bundle-budget.json). It is one screen behind
// one link, exactly like the session editor above, so it is loaded when
// somebody asks for it.
const AdminEventSettings = lazy(() => import('./pages/AdminEventSettings.jsx'), 'AdminEventSettings');
const AdminComingSoon = lazy(() => import('./pages/AdminComingSoon.jsx'), 'AdminComingSoon');
const AdminFeatureSettings = lazy(() => import('./pages/AdminFeatureSettings.jsx'), 'AdminFeatureSettings');
// Lazy, as the other large pages: with its sync and account actions the page
// put the admin entry chunk over the lazy-chunk budget.
const AdminDoor = lazy(() => import('./pages/AdminDoor.jsx'), 'AdminDoor');
const AdminTicketing = lazy(() => import('./pages/AdminTicketing.jsx'), 'AdminTicketing');
const AdminMedia = lazy(() => import('./pages/AdminMedia.jsx'), 'AdminMedia');
// The block editor carries a form for every block type, and each new type
// (the fact and the quote, design wave 2) added its fields to the entry
// chunk. It opens from one link in a section list, so it loads the same way.
// Branding is the largest page left in the entry chunk (the style picker,
// the option groups and the preview frame), and only an operator opens it.
const AdminBranding = lazy(() => import('./pages/AdminBranding.jsx'), 'AdminBranding');
const AdminEmailDesign = lazy(() => import('./pages/AdminEmailDesign.jsx'), 'AdminEmailDesign');
// Data export (issue #329) is one link in the System group.
const AdminDataExport = lazy(() => import('./pages/AdminDataExport.jsx'), 'AdminDataExport');
// The email log carries the preview frame and its document builder; it is
// one screen behind one link, so it waits for somebody to ask for it.
const AdminEmailLog = lazy(() => import('./pages/AdminEmailLog.jsx'), 'AdminEmailLog');
// Attendees gained the export, the record panel, and the account delete
// (issues 184 and 185), and with them it pushed the entry chunk past the
// same ceiling. One screen behind one link, loaded the same way.
const AdminAttendees = lazy(() => import('./pages/AdminAttendees.jsx'), 'AdminAttendees');
// Change requests (issue #188): one screen behind one link, so it stays out
// of the entry chunk the same way.
const AdminChangeRequests = lazy(() => import('./pages/AdminChangeRequests.jsx'), 'AdminChangeRequests');
const AdminFeedModeration = lazy(() => import('./pages/AdminFeedModeration.jsx'), 'AdminFeedModeration');
// Materials gained the table, the archive and the coverage panel (issue
// 189). One screen behind one link, loaded the same way.
const AdminMaterialsTab = lazy(() => import('./pages/AdminMaterialsTab.jsx'), 'AdminMaterialsTab');
// The organizations list (issue #192), which opens its editor, loads the same way.
const AdminOrganizationsList = lazy(() => import('./pages/AdminOrganizationsList.jsx'), 'AdminOrganizationsList');
// Import records (speakers, sessions and organizations from a CSV): one
// screen behind one link, loaded the same way.
const AdminRecordImport = lazy(() => import('./pages/AdminRecordImport.jsx'), 'AdminRecordImport');
// The updates list (issue #190), which opens its editor, loaded the same way.
const AdminUpdatesList = lazy(() => import('./pages/AdminUpdatesList.jsx'), 'AdminUpdatesList');
// Version history (issue #195): the record list and one record's versions,
// with their formatters, load when somebody opens them.
const AdminVersionRecords = lazy(() => import('./pages/AdminVersionRecords.jsx'), 'AdminVersionRecords');
const AdminVersionHistory = lazy(() => import('./pages/AdminVersionHistory.jsx'), 'AdminVersionHistory');
// Unpublished changes (issue #196): its tables and publish runs load on
// demand; only the count and the banner that read it live in this chunk.
const AdminUnpublishedChanges = lazy(() => import('./pages/AdminUnpublishedChanges.jsx'), 'AdminUnpublishedChanges');
// The timeline list (issue #194), which opens its editor, loads the same way.
const AdminTimelineList = lazy(() => import('./pages/AdminTimelineList.jsx'), 'AdminTimelineList');
// The events list (issue #685), which opens its editor and the organizer
// profile, loads the same way.
const AdminEventsList = lazy(() => import('./pages/AdminEventsList.jsx'), 'AdminEventsList');
const AdminEventEmailList = lazy(() => import('./pages/AdminEventEmailList.jsx'), 'AdminEventEmailList');
const AdminEventSignups = lazy(() => import('./pages/AdminEventSignups.jsx'), 'AdminEventSignups');
// Invoices (issue #208): the list, the editor and the settings page load
// when somebody opens them, the same way.
const AdminInvoicesList = lazy(() => import('./pages/AdminInvoicesList.jsx'), 'AdminInvoicesList');
const AdminInvoiceEditor = lazy(() => import('./pages/AdminInvoiceEditor.jsx'), 'AdminInvoiceEditor');
const AdminInvoiceSettings = lazy(() => import('./pages/AdminInvoiceSettings.jsx'), 'AdminInvoiceSettings');
// Operators open Access rarely, so it stays out of the admin entry chunk.
const AdminAccess = lazy(() => import('./pages/AdminAccess.jsx'), 'AdminAccess');
// Announcements (issues #202, #203): the banner editor, the email composer,
// its saved messages and its send history load when somebody opens them.
const AdminAnnouncements = lazy(() => import('./pages/AdminAnnouncements.jsx'), 'AdminAnnouncements');

/** `frame` is the part of the page that needs no data, so it stays still when the page arrives. */
function DeferredAdminPage({ children, label, frame = null }) {
  const routeAttempt = useRouteLoadingAttempt();
  return (
    <Suspense fallback={<>{frame}<AdminLoadingState recover label={`Loading ${label}…`} routeAttempt={routeAttempt} /></>}>
      <RouteLoadingReady>{children}</RouteLoadingReady>
    </Suspense>
  );
}

function StaticAdminPage({ children }) {
  useRouteLoadingAttempt(true);
  return children;
}

function AdminPageBoundary() {
  const attempt = useRouteLoadingAttempt();
  return (
    <ErrorBoundary appearance="admin" title="This admin page could not be shown"
      onFailure={() => { if (attempt) attempt.settled = true; }}>
      <Outlet />
    </ErrorBoundary>
  );
}

// The page editor owns a page's blocks (issue #1153). Staff bookmarks still
// hold /admin/content addresses; each opens the same page, section or block
// there.
function ContentLinkRedirect() {
  const { pageId, sectionId, field } = useParams();
  const { search } = useLocation();
  const to = new URL(!pageId ? '/admin/pages'
    : !sectionId ? `/admin/pages/${encodeURIComponent(pageId)}`
      : field ? blockEditorPath(pageId, sectionId, field)
        : pageSectionPath(pageId, sectionId), 'http://admin.invalid');
  // The old link's own query (a block editor's ?mapEmbed=) comes along.
  new URLSearchParams(search).forEach((value, name) => to.searchParams.set(name, value));
  return <Navigate to={`${to.pathname}${to.search}`} replace />;
}

export function AdminGate({ children }) {
  const { user, adminStatus, adminCheckFailed, loading, refreshAdminStatus } = useAuth();
  const location = useLocation();
  const checkingAccess = loading || (user && adminStatus === 'unknown');
  const routeAttempt = useRouteLoadingAttempt(!checkingAccess && (!user || adminStatus !== 'admin'));

  // Two waits, not one: `loading` is the auth handshake, and it finishes
  // BEFORE the admin probe answers. Rendering the denial in that gap would
  // flash "you don't have admin access" at every admin on every load.
  if (checkingAccess) {
    return (
      <div className="admin-room min-h-screen min-h-svh bg-admin-ground font-admin-ui text-admin-ink">
        <div className="w-full px-md py-lg">
          <AdminLoadingState label="Checking your access…" routeAttempt={routeAttempt} />
        </div>
      </div>
    );
  }
  if (!user) {
    // `from` records where they were headed. The sign-in page currently lands
    // everyone on the home page after a successful sign-in; carrying the
    // origin costs nothing and is what a "return to where you were" pass
    // would read.
    return (
      <Navigate
        to="/signin"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }
  if (adminStatus !== 'admin') {
    return (
      <div className="admin-room min-h-screen min-h-svh bg-admin-ground font-admin-ui text-admin-ink">
        <div className="w-full px-md py-lg">
          {adminCheckFailed ? (
            <AdminErrorState
              title="We could not check your admin access"
              description="Check your connection and try again."
              onRetry={refreshAdminStatus}
              retryLabel="Check again"
              exit={{ to: '/', label: 'Go to the event site' }}
            />
          ) : (
            <DoorVolunteer
              key={user.uid}
              door={<DeferredAdminPage label="door check-in"><AdminDoor volunteer /></DeferredAdminPage>}
              denied={(
                <AdminEmptyState
                  title="You don’t have admin access"
                  description="This area is limited to the event’s administrators. If you think that’s wrong, ask an organizer to add your address to the admin list."
                />
              )}
            />
          )}
        </div>
      </div>
    );
  }
  return children;
}

/** How long /admin waits for the live site state before it uses the last known one. */
const LANDING_WAIT_MS = 3000;

/** /admin: on to the first page. Without a connection no live answer comes. */
function AdminLanding({ home, answered, routeAttempt }) {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), LANDING_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return answered || waited ? <Navigate to={home} replace />
    : <AdminLoadingState recover label="Loading admin…" routeAttempt={routeAttempt} />;
}

export default function AdminApp() {
  const routeAttempt = useRouteLoadingAttempt();
  const { pathname } = useLocation();
  // A closed site is still being set up, so the admin opens on its steps and
  // not on a page of zeros. The build may be older than the site's state, so
  // the redirect waits a moment for the live answer.
  const { comingSoon, answered } = useLaunchState();
  const home = comingSoon ? 'setup' : 'overview';
  // The admin index redirects lead into the same pending navigation.
  const key = pathname.replace(/^\/admin(?:\/(reminders))?\/?$/, (_, reminders) =>
    reminders ? '/admin/reminders/scheduled' : `/admin/${home}`);
  const [route, setRoute] = useState(() => ({ key, attempt: routeAttempt }));
  if (route.key !== key) setRoute({ key, attempt: routeAttempt });
  const page = (
    <AdminGate>
      <AdminWebMcpRegistration />
      <Routes>
        {/* Saved links from before the page editor owned blocks (#1153).
            Outside the layout's section tier check: the rail no longer
            names Content, and the Pages route they lead to applies its own. */}
        <Route path="content" element={<ContentLinkRedirect />} />
        <Route path="content/:pageId" element={<ContentLinkRedirect />} />
        <Route path="content/:pageId/:sectionId" element={<ContentLinkRedirect />} />
        <Route path="content/:pageId/:sectionId/:field" element={<ContentLinkRedirect />} />
        <Route element={<AdminLayout />}>
          <Route element={<AdminPageBoundary />}>
          <Route index element={<AdminLanding home={home} answered={answered} routeAttempt={routeAttempt} />} />
          <Route
            path="overview"
            element={<DeferredAdminPage label="overview"><AdminOverview /></DeferredAdminPage>}
          />
          <Route
            path="whats-new"
            element={<DeferredAdminPage label="what’s new" frame={<WhatsNewHeader />}><AdminWhatsNew /></DeferredAdminPage>}
          />
          <Route
            path="setup"
            element={<DeferredAdminPage label="setup steps"><AdminSetup /></DeferredAdminPage>}
          />
          <Route
            path="setup/:stepSlug"
            element={<DeferredAdminPage label="setup steps"><AdminSetup /></DeferredAdminPage>}
          />
          <Route path="pitches" element={<DeferredAdminPage label="session pitches"><AdminSessionPitches /></DeferredAdminPage>} />
          <Route path="pitches/settings" element={<DeferredAdminPage label="pitch call settings"><AdminPitchSettings /></DeferredAdminPage>} />
          <Route path="pitches/import" element={<DeferredAdminPage label="pitch import"><AdminPitchImport /></DeferredAdminPage>} />
          {/* A pitch opens in a side panel over the queue. */}
          <Route path="pitches/:pitchId" element={<DeferredAdminPage label="session pitches"><AdminSessionPitches /></DeferredAdminPage>} />
          <Route path="pages" element={<DeferredAdminPage label="pages"><AdminPagesList /></DeferredAdminPage>} />
          <Route path="pages/new" element={<DeferredAdminPage label="page editor"><AdminPageEditor mode="create" /></DeferredAdminPage>} />
          {/* The list opens a link in its side panel, so it owns the link route. */}
          <Route path="pages/links/:linkId" element={<DeferredAdminPage label="pages"><AdminPagesList /></DeferredAdminPage>} />
          <Route path="pages/:pageId" element={<DeferredAdminPage label="page editor"><AdminPageEditor mode="edit" /></DeferredAdminPage>} />
          {/* '_new', not 'new': a cmsContent field id may legitimately BE
              'new' (SECTION_FIELD_RE only requires an alnum first
              character), which would collide with a static 'new' segment.
              A leading underscore can never be a valid field id, so this
              route can never collide with one. */}
          <Route
            path="pages/:pageId/sections/:sectionId/blocks/_new"
            element={<DeferredAdminPage label="page editor"><AdminPageEditor mode="edit" block="create" /></DeferredAdminPage>}
          />
          <Route
            path="pages/:pageId/sections/:sectionId/blocks/:field"
            element={<DeferredAdminPage label="page editor"><AdminPageEditor mode="edit" block="edit" /></DeferredAdminPage>}
          />
          <Route
            path="sessions"
            element={<DeferredAdminPage label="sessions"><AdminSessionsList /></DeferredAdminPage>}
          />
          <Route
            path="sessions/new/session"
            element={<DeferredAdminPage label="sessions"><AdminSessionsList creating /></DeferredAdminPage>}
          />
          <Route
            path="sessions/:sessionId"
            element={<DeferredAdminPage label="sessions"><AdminSessionsList /></DeferredAdminPage>}
          />
          {/* An organization opens in a side panel over the list: all three addresses
              render the list. */}
          <Route
            path="organizations"
            element={<DeferredAdminPage label="organizations"><AdminOrganizationsList /></DeferredAdminPage>}
          />
          {/* Two parts, 'new/organization': a document id holds no slash, so
              no organization, a legacy one included, can own this address. A
              single segment such as 'new' or '_new' is a valid id. */}
          <Route
            path="organizations/new/organization"
            element={<DeferredAdminPage label="organizations"><AdminOrganizationsList creating /></DeferredAdminPage>}
          />
          <Route
            path="organizations/:organizationId"
            element={<DeferredAdminPage label="organizations"><AdminOrganizationsList /></DeferredAdminPage>}
          />
          {/* A timeline entry opens in a side panel over the list: all three addresses
              render the list. */}
          <Route
            path="timeline"
            element={<DeferredAdminPage label="timeline"><AdminTimelineList /></DeferredAdminPage>}
          />
          {/* Two segments, so no entry id can shadow the create form, as
              sessions/new/session. */}
          <Route
            path="timeline/new/entry"
            element={<DeferredAdminPage label="timeline"><AdminTimelineList creating /></DeferredAdminPage>}
          />
          <Route
            path="timeline/:entryId"
            element={<DeferredAdminPage label="timeline"><AdminTimelineList /></DeferredAdminPage>}
          />
          {/* An event, and the organizer's profile, open in a side panel over the list. */}
          <Route path="events" element={<DeferredAdminPage label="events"><AdminEventsList /></DeferredAdminPage>} />
          <Route path="events/new/event" element={<DeferredAdminPage label="events"><AdminEventsList creating /></DeferredAdminPage>} />
          <Route path="events/organizer/profile" element={<DeferredAdminPage label="events"><AdminEventsList profile /></DeferredAdminPage>} />
          <Route path="events/:eventId" element={<DeferredAdminPage label="events"><AdminEventsList /></DeferredAdminPage>} />
          <Route path="event-emails" element={<DeferredAdminPage label="the event email list"><AdminEventEmailList /></DeferredAdminPage>} />
          <Route path="events/:eventId/signups" element={<DeferredAdminPage label="sign-ups"><AdminEventSignups /></DeferredAdminPage>} />
          {/* A speaker opens in a side panel over the list: all three addresses
              render the list, which opens the record the address names. */}
          <Route path="speakers" element={<StaticAdminPage><AdminSpeakersList /></StaticAdminPage>} />
          <Route path="speakers/new" element={<StaticAdminPage><AdminSpeakersList creating /></StaticAdminPage>} />
          {/* Two segments, so no speaker id can shadow it: an id holds no slash. */}
          <Route
            path="speakers/reminders/send"
            element={<DeferredAdminPage label="speaker reminders"><AdminSpeakerReminders /></DeferredAdminPage>}
          />
          <Route
            path="speakers/mail/wording"
            element={<DeferredAdminPage label="speaker email wording"><AdminSpeakerMail /></DeferredAdminPage>}
          />
          <Route path="speakers/:speakerId" element={<StaticAdminPage><AdminSpeakersList /></StaticAdminPage>} />
          {/* The rail links to the section; the attendee schedule (#518)
              joins the same page, so the section opens on it. */}
          <Route path="reminders" element={<Navigate to="scheduled" replace />} />
          <Route
            path="reminders/scheduled"
            element={<DeferredAdminPage label="scheduled reminders"><AdminReminderSchedules /></DeferredAdminPage>}
          />
          {/* An update opens in a side panel over the list: all three addresses
              render the list. */}
          <Route
            path="updates"
            element={<DeferredAdminPage label="updates"><AdminUpdatesList /></DeferredAdminPage>}
          />
          {/* 'new/update', not 'new': `new` is a valid update id, and the
              edit route for it would always open this creation form. */}
          <Route
            path="updates/new/update"
            element={<DeferredAdminPage label="updates"><AdminUpdatesList creating /></DeferredAdminPage>}
          />
          <Route
            path="updates/:updateId"
            element={<DeferredAdminPage label="updates"><AdminUpdatesList /></DeferredAdminPage>}
          />
          <Route
            path="settings"
            element={
              <DeferredAdminPage label="event settings">
                <AdminEventSettings />
              </DeferredAdminPage>
            }
          />
          <Route path="coming-soon" element={<DeferredAdminPage label="the coming-soon page"><AdminComingSoon /></DeferredAdminPage>} />
          {/* The editor's address until #2090; links already sent keep working. */}
          <Route path="settings/coming-soon" element={<Navigate to="/admin/coming-soon" replace />} />
          <Route path="features" element={<DeferredAdminPage label="features"><AdminFeatureSettings /></DeferredAdminPage>} />
          <Route path="badges" element={<DeferredAdminPage label="badges"><AdminBadgeSettings /></DeferredAdminPage>} />
          <Route path="registration-form" element={<DeferredAdminPage label="registration form"><AdminRegistrationForm /></DeferredAdminPage>} />
          <Route path="branding" element={<DeferredAdminPage label="branding"><AdminBranding /></DeferredAdminPage>} />
          <Route path="email-design" element={<DeferredAdminPage label="the email design"><AdminEmailDesign /></DeferredAdminPage>} />
          <Route path="media" element={<DeferredAdminPage label="the media library"><AdminMedia /></DeferredAdminPage>} />
          <Route
            path="materials"
            element={<DeferredAdminPage label="materials"><AdminMaterialsTab /></DeferredAdminPage>}
          />
          <Route
            path="versions"
            element={<DeferredAdminPage label="version history"><AdminVersionRecords /></DeferredAdminPage>}
          />
          <Route
            path="versions/:collection/:docId"
            element={<DeferredAdminPage label="version history"><AdminVersionHistory /></DeferredAdminPage>}
          />
          <Route
            path="unpublished"
            element={<DeferredAdminPage label="unpublished changes"><AdminUnpublishedChanges /></DeferredAdminPage>}
          />
          <Route
            path="attendees"
            element={<DeferredAdminPage label="attendees"><AdminAttendees /></DeferredAdminPage>}
          />
          <Route
            path="ticketing"
            element={<DeferredAdminPage label="ticketing"><AdminTicketing /></DeferredAdminPage>}
          />
          <Route path="door" element={<DeferredAdminPage label="door check-in"><AdminDoor /></DeferredAdminPage>} />
          <Route
            path="invoices"
            element={<DeferredAdminPage label="invoices"><AdminInvoicesList /></DeferredAdminPage>}
          />
          {/* Two segments, as sessions/new/session. An invoice id starts
              with inv_, so neither this nor 'settings' can be an id. */}
          <Route
            path="invoices/new/invoice"
            element={<DeferredAdminPage label="invoice"><AdminInvoiceEditor mode="create" /></DeferredAdminPage>}
          />
          <Route
            path="invoices/settings"
            element={<DeferredAdminPage label="invoice settings"><AdminInvoiceSettings /></DeferredAdminPage>}
          />
          <Route
            path="invoices/:invoiceId"
            element={<DeferredAdminPage label="invoice"><AdminInvoiceEditor mode="edit" /></DeferredAdminPage>}
          />
          <Route
            path="import"
            element={<DeferredAdminPage label="the record import"><AdminRecordImport /></DeferredAdminPage>}
          />
          <Route path="live-updates" element={<StaticAdminPage><AdminLiveUpdates /></StaticAdminPage>} />
          <Route
            path="announcements"
            element={<DeferredAdminPage label="announcements"><AdminAnnouncements /></DeferredAdminPage>}
          />
          <Route path="feedback" element={<StaticAdminPage><AdminFeedback /></StaticAdminPage>} />
          <Route
            path="feed-moderation"
            element={<DeferredAdminPage label="feed moderation"><AdminFeedModeration /></DeferredAdminPage>}
          />
          <Route
            path="email-log"
            element={<DeferredAdminPage label="the email log"><AdminEmailLog /></DeferredAdminPage>}
          />
          <Route
            path="change-requests"
            element={<DeferredAdminPage label="change requests"><AdminChangeRequests /></DeferredAdminPage>}
          />
          <Route
            path="data-export"
            element={<DeferredAdminPage label="data export"><AdminDataExport /></DeferredAdminPage>}
          />
          <Route path="access" element={<DeferredAdminPage label="access"><AdminAccess /></DeferredAdminPage>} />
          <Route path="web-address" element={<DeferredAdminPage label="web address"><AdminWebAddress /></DeferredAdminPage>} />
          <Route
            path="*"
            element={
              <StaticAdminPage><AdminErrorState
                title="Admin page not found"
                description="That admin page doesn’t exist, or its address has changed."
              /></StaticAdminPage>
            }
          />
          </Route>
        </Route>
      </Routes>
    </AdminGate>
  );
  return <RouteLoadingContext.Provider value={route.attempt}>{page}</RouteLoadingContext.Provider>;
}
