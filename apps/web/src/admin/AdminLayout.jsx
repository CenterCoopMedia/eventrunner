// The desk — the admin shell (design brief §5.2; full spec
// docs/plans/2026-08-27-admin-identity-story.md, amended by
// docs/plans/2026-09-10-admin-editorial-desk.md).
//
// The admin has ONE fixed Event Runner identity. It reads the `admin-*`
// tokens only: it obeys `data-mode` and ignores `data-theme`, so a client's
// preset never reaches this surface. The live preview in AdminBranding
// renders the client's real pages inside a framed chase, which is the only
// place a client's design renders inside the admin.
//
// The chrome contract is unchanged: skip link, landmark structure, one
// keyboard path per control, `aria-current` on the active section.
//
// THE RAIL. The navigation stands on its own dark ground down the leading
// edge, so the tool's frame and the work surface are never confused. The
// Overview stands first and alone, with no folio over it, because it is
// where the admin opens rather than a kind of work (issue #179). The named
// sections under it read as a standing list grouped by what the operator
// came to do: content, program, registration and tickets, communications,
// operations, settings. Destinations keep their names; familiar utility
// controls use named icons (issue #695). The current item is a filled block in the
// action blue and carries four signals, never colour alone: the marker at
// its leading edge, the bold weight, the ground shift, and
// `aria-current="page"`.
//
// GROUPS FOLD (issue #477). Each group head is a button that opens and
// closes its list, so the rail stays short. The group that holds the current
// page opens itself on every navigation; a closed group that holds it still
// names the current page in its head. Other groups keep what the reader
// chose, in this browser (layoutPreference.js).
//
// THE RAIL COLLAPSES (issues #477, #695). A chevron beside the event name
// narrows the rail to the job mark, an expand control and section icons.
// Overview stays a link. Each named group opens a flyout of its destinations;
// the current group's icon keeps the leading-edge marker. Escape closes the
// flyout and returns focus to its button. An outside click or a chosen link
// also closes it. Icons have names and tooltips. The collapse control keeps
// focus in both states, and this browser remembers the choice. The route,
// page and draft stay in place. The phone menu does not change.
//
// On a narrow screen the rail becomes one compact head of the page: job,
// current section and a native Menu disclosure. Opening it shows the same
// groups as full-width control rows in a viewport sheet, with the account
// controls at its foot. This keeps the work surface in the first screen
// without replacing destinations with unlabeled icons.
//
// THE JOB MARK. The client logo sits at the top of the rail on a small paper
// tile, beside the event's short name. A tile, because a client's mark is
// drawn for a light ground and the rail is dark; the tile is the one light
// thing on the rail and it belongs to the client. With the accent in
// AdminPageHeader's mark, it is one of exactly two client-owned elements on
// this surface.
//
// THE TIERS (issue #186). Every docket item names the tier it needs, and
// that one declaration does two things: the rail draws only the sections the
// signed-in tier may reach, and the shell refuses the route of one it may
// not, so a bookmarked or typed URL to an out-of-tier section meets a
// refusal rather than the page. A page a builder adds declares its tier by
// its docket entry and nowhere else. The tier comes from AuthContext's
// probes; the server's requireAdmin and the rules are the enforcement.
//
// THE TOUR (issue #198). A first visit opens the editor tour at the head of
// the stone; "Take the tour" on the rail opens it again. It loads with the
// shell: as its own chunk it arrived after the page had drawn and pushed the
// page down. Its steps are this docket.
import './adminWorkspace.css';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation } from 'react-router';
import useAccountViews from '../hooks/useAccountViews.js';
import RoleSwitcher from '../components/RoleSwitcher.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { brandingSrc } from '../lib/mediaSource.js';
import { safeImageSrc } from '../lib/safeImageSrc.js';
import { useMediaQuery } from '../lib/viewport.js';
import { useMenu } from '../lib/useMenu.js';
import { useRouteLoadingAttempt } from '../lib/routeLoadingReady.jsx';
import { AdminCrumbContext, AdminEmptyState } from './components/adminChrome.jsx';
import AdminIcon from './components/AdminIcon.jsx';
import AdminIconControl from './components/AdminIconControl.jsx';
import PendingChangesCount from './components/PendingChangesCount.jsx';
import AdminClosedSiteNotice from './components/AdminClosedSiteNotice.jsx';
import AdminOfflineNotice from './components/AdminOfflineNotice.jsx';
import EditHoldAsks from './editHoldAsks.jsx';
import ReportProblemDialog from './components/ReportProblemDialog.jsx';
import AdminTour from './components/AdminTour.jsx';
import { listWords } from './listWords.js';
import { TIER_WORDS } from './tierWords.js';
import AdminCommandMenu, { commandShortcut } from './components/AdminCommandMenu.jsx';
import { CommandMenuAccount } from './commandMenuRecents.js';
import { PendingChangesProvider } from './PendingChangesContext.jsx';
import {
  readDocketGroups,
  readRailCollapsed,
  writeDocketGroups,
  writeRailCollapsed,
} from './layoutPreference.js';
import { markTourDone, readTourDone } from './tourState.js';
import { hasUnreadWhatsNew } from './whatsNewSeen.js';
import { DeletionUndoProvider } from './deletionUndo.jsx';
import { observeSize } from '../lib/observeSize.js';
import { warmAdminSection } from './adminWarmup.js';

/** Every docket item is an ABSOLUTE path. A relative `to` resolves against
 * the current LOCATION inside this nested `<Routes>`, so on /admin/branding
 * the old tab row linked to /admin/branding/pages — a dead route from every
 * section but the list itself. Naming the whole path is the fix. */
const ROOT = '/admin';

/**
 * The two admin tiers, as the server names them (functions/src/core/auth.cjs
 * ADMIN_TIERS). A docket item's `tier` is the LEAST it needs: 'staff' admits
 * both tiers, 'operator' admits operators only.
 */
export const ADMIN_TIERS = Object.freeze(['operator', 'staff']);

// This must stay identical to Tailwind's `lg` screen. The summary is hidden
// at that pixel breakpoint, so the disclosure must be forced open there too.
// A rem query would move when a reader changes the browser's default font
// size and could leave both a closed docket and a hidden Menu control.
export const ADMIN_DESKTOP_VIEWPORT = '(min-width: 1024px)';

/**
 * The docket. A lead group with no label holds the Overview, the page the
 * admin opens on (issue #179): it reports on every group below it, so it
 * belongs to none of them, and the rail draws no folio over it. Then six
 * groups, in the order an operator works (issue #477): what the site says,
 * what is on the program, who registers, what goes out to people, the work
 * that keeps the event running, and how the deployment is set up.
 *
 * This list is the only place a section is named. A new page is one line in
 * its group: the rail, the tier check, the tour and the Access page all read
 * it from here.
 *
 * The Overview is staff work: it shows counts only.
 *
 * Site errors are not here: they are the Event Runner team's work, not the
 * organizer's (Joe, Dec. 2, 2026). The team learns of a new error from the
 * operator notifier and reads errors through listSystemErrors; a site whose
 * notifier is off is read that way until the Console's site errors page
 * exists. Showing them to the organizer is not the fallback.
 *
 * Most sections admit staff. The registration form is operator work.
 * Under Settings, the event settings admit staff (dates, venue, places and
 * social handles are content
 * an organizer runs; the server holds the sender address back for an
 * operator); features, branding, access and system errors are the
 * operator's, because each one changes what the deployment is rather than
 * what the event says.
 *
 * `conference` marks a section that only a conference uses. A site that runs
 * only small events (ADR 0012) has no such section, and `organizationLabel`
 * is a section's name there.
 */
export const DOCKET = Object.freeze([
  {
    id: 'lead',
    label: null,
    items: [
      { to: 'overview', label: 'Overview', tier: 'staff' },
      // The launch checklist (ADR 0007). Staff read it; the steps that
      // need an operator say so on the page.
      { to: 'setup', label: 'Set up your event', organizationLabel: 'Set up your site', tier: 'staff' },
      { to: 'whats-new', label: 'What’s new', tier: 'staff' },
    ],
  },
  {
    id: 'content',
    label: 'Content',
    icon: 'content',
    items: [
      { to: 'pages', label: 'Pages', tier: 'staff' },
      // What visitors see before the site opens (issue #2090): organizers
      // look for it beside the pages, not under Unpublished changes.
      { to: 'coming-soon', label: 'Coming-soon page', tier: 'staff' },
      { to: 'updates', label: 'Updates', tier: 'staff' },
      { to: 'timeline', label: 'Timeline', tier: 'staff' },
      { to: 'media', label: 'Media', tier: 'staff' },
      { to: 'materials', label: 'Materials', tier: 'staff', conference: true },
      { to: 'versions', label: 'Version history', tier: 'staff' },
      { to: 'unpublished', label: 'Unpublished changes', tier: 'staff' },
    ],
  },
  {
    id: 'program',
    label: 'Program',
    icon: 'program',
    items: [
      // Only on an organization site (ADR 0012), where the switch is on.
      { to: 'events', label: 'Events', tier: 'staff', feature: 'events' },
      { to: 'sessions', label: 'Sessions', tier: 'staff', conference: true },
      { to: 'pitches', label: 'Session pitches', tier: 'staff', conference: true },
      { to: 'speakers', label: 'Speakers', tier: 'staff', conference: true },
      { to: 'organizations', label: 'Organizations', tier: 'staff', conference: true },
    ],
  },
  {
    id: 'registration',
    label: 'Registration and tickets',
    organizationLabel: 'Accounts and payments',
    icon: 'registration',
    items: [
      { to: 'attendees', label: 'Attendees', organizationLabel: 'Accounts', tier: 'staff' },
      { to: 'ticketing', label: 'Ticketing', tier: 'staff', conference: true },
      { to: 'door', label: 'Door check-in', tier: 'staff', conference: true },
      { to: 'registration-form', label: 'Registration form', tier: 'operator', conference: true },
      { to: 'invoices', label: 'Invoices', tier: 'staff' },
      { to: 'badges', label: 'Badges', tier: 'staff', conference: true },
    ],
  },
  {
    id: 'communications',
    label: 'Communications',
    icon: 'communications',
    items: [
      { to: 'announcements', label: 'Announcements', tier: 'staff' },
      // Also while the list is off, so staff can still delete a person from it.
      { to: 'event-emails', label: 'Event email list', tier: 'staff', feature: 'events' },
      { to: 'reminders', label: 'Scheduled reminders', tier: 'staff', conference: true },
      { to: 'live-updates', label: 'Live updates', tier: 'staff', conference: true },
      { to: 'email-log', label: 'Email log', tier: 'staff' },
    ],
  },
  {
    id: 'operations',
    label: 'Operations',
    icon: 'operations',
    items: [
      { to: 'import', label: 'Import records', tier: 'staff', conference: true },
      { to: 'feedback', label: 'Feedback', tier: 'staff' },
      { to: 'feed-moderation', label: 'Feed moderation', tier: 'staff', conference: true },
      { to: 'change-requests', label: 'Change requests', tier: 'staff' },
      { to: 'data-export', label: 'Data export', tier: 'staff' },
    ],
  },
  {
    id: 'settings',
    label: 'Settings',
    icon: 'settings',
    items: [
      { to: 'settings', label: 'Event', organizationLabel: 'Site', tier: 'staff' },
      { to: 'features', label: 'Features', tier: 'operator' },
      { to: 'branding', label: 'Branding', tier: 'operator' },
      { to: 'email-design', label: 'Email design', tier: 'staff' },
      { to: 'web-address', label: 'Web address', tier: 'operator' },
      { to: 'access', label: 'Access', tier: 'operator' },
    ],
  },
]);

/**
 * Whether a tier the caller holds reaches a tier a section asks for. An
 * item with no tier declared falls to the strictest, the same default the
 * server's requireAdmin takes, so a forgotten declaration closes a section
 * to staff rather than opening it.
 *
 * @param {'operator'|'staff'|null} held
 * @param {'operator'|'staff'|undefined} required
 * @returns {boolean}
 */
export function tierReaches(held, required = 'operator') {
  if (held === 'operator') return true;
  return held === 'staff' && required === 'staff';
}

// Share route normalization between the section label and its access check.
function adminSection(pathname) {
  const segments = [];
  for (const raw of String(pathname ?? '').split('/').slice(1)) {
    let segment;
    try {
      segment = decodeURIComponent(raw).toLowerCase();
    } catch {
      return null;
    }
    if (segment.includes('/')) return null;
    segments.push(segment);
  }
  // A trailing slash is not a section.
  if (segments.length > 1 && segments[segments.length - 1] === '') segments.pop();
  if (segments[0] !== 'admin') return null;
  return segments[1];
}

/**
 * The tier the section at `pathname` asks for, from its docket entry. A
 * section owns every path under it, so /admin/pages/new is Pages. The
 * WHOLE pathname is read the way the router matches it — every segment
 * percent-decoded and lowercased, the /admin prefix included, because
 * `<Route>` matches case-insensitively and /Admin/Branding renders the
 * Branding page — so the lookup cannot be stepped around by spelling
 * either half. A path no docket item owns is the operator's, the same
 * default an undeclared item takes: fail closed. So is a segment that
 * decodes to a slash, or an empty segment with more path after it —
 * nothing the docket names. Only the bare index (the redirect to the Overview)
 * asks for nothing.
 *
 * @param {string} pathname
 * @returns {'operator'|'staff'|null}
 */
export function sectionTier(pathname) {
  const section = adminSection(pathname);
  if (section === undefined) return null;
  for (const group of DOCKET) {
    const item = group.items.find((entry) => entry.to === section);
    if (item) return item.tier ?? 'operator';
  }
  return 'operator';
}


/**
 * Each tier's sections, named once in the rail's own words, for every
 * sentence that describes a tier: the refusal below, the Access page's
 * description and its confirmation sentences. Derived from the docket so a
 * section added there is named everywhere at once.
 */
export function tierScope(features = {}) {
  const items = docketForTier('operator', features).flatMap((group) => group.items);
  const labels = (tier) => listWords(items.filter((item) => item.tier === tier).map((item) => item.label));
  return { staff: labels('staff'), operatorOnly: labels('operator') };
}

/**
 * The docket with the sections `held` cannot reach left out, and those that
 * this site does not use: a feature that is off, and a conference's sections
 * on a site that runs only small events.
 */
export function docketForTier(held, features = {}) {
  const organization = features.events === true;
  const named = (entry) => (organization && entry.organizationLabel ? { ...entry, label: entry.organizationLabel } : entry);
  return DOCKET.map((group) => ({
    ...named(group),
    items: group.items
      .filter((item) => tierReaches(held, item.tier) && (!item.feature || features[item.feature] === true) && !(organization && item.conference))
      .map(named),
  })).filter((group) => group.items.length > 0);
}

/**
 * The group that holds the section at `pathname`, or null.
 *
 * @param {{ id: string, items: { to: string }[] }[]} docket
 * @param {string} pathname
 * @returns {string|null}
 */
export function activeGroupId(docket, pathname) {
  const section = adminSection(pathname);
  return docket.find((group) => group.items.some((item) => item.to === section))?.id ?? null;
}

/**
 * The breadcrumb over a page's title: the rail group's name, then, inside a
 * record, the section's list as a link back. The lead group has no name, so
 * its pages have no breadcrumb.
 *
 * @param {{ label: string|null, items: { to: string, label: string }[] }[]} docket
 * @param {string} pathname
 * @returns {{ label: string, to?: string }[]}
 */
export function adminCrumbs(docket, pathname) {
  const section = adminSection(pathname);
  const group = docket.find((entry) => entry.items.some((item) => item.to === section));
  if (!group?.label) return [];
  const item = group.items.find((entry) => entry.to === section);
  const inRecord = String(pathname).replace(/\/+$/, '').split('/').length > 3;
  return inRecord ? [{ label: group.label }, { label: item.label, to: `/admin/${item.to}` }] : [{ label: group.label }];
}

/**
 * Whether a folding group is open. The reader's own choice wins. With no
 * choice, a group is open when it holds the current page or the reader has
 * opened a page in it since the admin loaded, so the rail does not fold up
 * under the pointer between two clicks. The lead group has no head and is
 * always open.
 *
 * @param {{ id: string, label: string|null }} group
 * @param {{ choices: Record<string, boolean>, visited: Set<string>, activeId: string|null }} state
 * @returns {boolean}
 */
export function docketGroupOpen(group, { choices, visited, activeId }) {
  if (!group.label) return true;
  if (typeof choices[group.id] === 'boolean') return choices[group.id];
  return group.id === activeId || visited.has(group.id);
}

/**
 * The choices after a navigation into `activeId`: a group the reader closed
 * opens again when they arrive on one of its pages, so the current page is
 * never inside a closed group because of a choice made elsewhere. Every
 * other choice stays.
 *
 * @param {Record<string, boolean>} choices
 * @param {string|null} activeId
 * @returns {Record<string, boolean>}
 */
export function choicesOnArrival(choices, activeId) {
  if (!activeId || choices[activeId] !== false) return choices;
  const next = { ...choices };
  delete next[activeId];
  return next;
}

/**
 * A docket item. The marker is a short rule in the rail's own ink at the
 * leading edge of the current item, full item height, and it never appears
 * on an inactive item — the transparent border on the inactive state keeps
 * the label from shifting sideways when the marker arrives.
 */
function docketItemClass({ isActive }) {
  return [
    'flex min-h-admin-control w-full items-center rounded-admin border-s-admin-marker py-2xs ps-sm pe-sm text-admin-sm',
    'lg:py-xs lg:text-admin-base',
    isActive
      ? 'border-admin-nav-active-marker bg-admin-rail-current font-bold text-admin-rail-ink'
      : 'border-transparent font-medium text-admin-rail-ink-muted hover:bg-admin-rail-ground-hover hover:text-admin-rail-ink',
  ].join(' ');
}

const railButtonClass =
  'inline-flex min-h-admin-control items-center justify-center rounded-admin border-admin-hairline ' +
  'border-admin-rail-rule px-sm py-2xs text-admin-sm font-semibold text-admin-rail-ink ' +
  'hover:bg-admin-rail-ground-hover';

const UNREAD_ID = 'admin-whats-new-unread';

/**
 * The word beside What's new while this account has entries it has not
 * opened. In a corner it lies over the control, so it moves nothing. Its
 * control names UNREAD_ID as its description, so the control's name stays.
 */
function UnreadMark({ corner = false }) {
  return (
    <span className="admin-unread-mark" data-corner={corner || undefined}>
      <span aria-hidden="true">New</span>
      <span id={UNREAD_ID} hidden>New features to read</span>
    </span>
  );
}

/** Desktop disclosures keep their links next to the trigger in Tab order. */
function CollapsedDocket({ docket, activeGroup, pathname, unreadNews }) {
  const [openId, setOpenId] = useState(null);
  const buttonRefs = useRef({});
  const flyoutRef = useRef(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  useEffect(() => setOpenId(null), [pathname]);

  useLayoutEffect(() => {
    if (!openId) return;
    const positionFlyout = () => {
      const button = buttonRefs.current[openId];
      const flyout = flyoutRef.current;
      if (!button || !flyout) return;
      const anchor = button.getBoundingClientRect();
      const rail = button.closest('.admin-rail').getBoundingClientRect();
      const panel = flyout.getBoundingClientRect();
      const rtl = window.getComputedStyle(button).direction === 'rtl';
      setPosition({
        left: Math.max(8, Math.min(rtl ? rail.left - panel.width - 8 : rail.right + 8, window.innerWidth - panel.width - 8)),
        top: Math.max(8, Math.min(anchor.top, window.innerHeight - panel.height - 8)),
      });
    };
    positionFlyout();
    window.addEventListener('resize', positionFlyout);
    window.addEventListener('scroll', positionFlyout, true);
    return () => {
      window.removeEventListener('resize', positionFlyout);
      window.removeEventListener('scroll', positionFlyout, true);
    };
  }, [openId]);

  useEffect(() => {
    if (!openId) return;
    const onOutsideClick = (event) => {
      if (buttonRefs.current[openId]?.contains(event.target) || flyoutRef.current?.contains(event.target)) return;
      setOpenId(null);
    };
    const onEscape = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A modal opened from a flyout link (unsaved changes) owns Escape.
      if (event.target instanceof Element && event.target.closest('dialog')) return;
      event.preventDefault();
      event.stopPropagation();
      setOpenId(null);
      buttonRefs.current[openId]?.focus();
    };
    document.addEventListener('click', onOutsideClick, true);
    // Capture Escape before an icon's tooltip consumes it.
    document.addEventListener('keydown', onEscape, true);
    return () => {
      document.removeEventListener('click', onOutsideClick, true);
      document.removeEventListener('keydown', onEscape, true);
    };
  }, [openId]);

  return (
    <nav aria-label="Admin sections" className="admin-collapsed-docket">
      <AdminIconControl as={NavLink} to={`${ROOT}/overview`} label="Overview" icon="overview"
        className="admin-rail-section-icon" onClick={() => setOpenId(null)} />
      <span className="relative">
        <AdminIconControl as={NavLink} to={`${ROOT}/whats-new`} label="What’s new" icon="new"
          className="admin-rail-section-icon" aria-describedby={unreadNews ? UNREAD_ID : undefined} onClick={() => setOpenId(null)} />
        {unreadNews ? <UnreadMark corner /> : null}
      </span>
      {docket.filter((group) => group.label).map((group) => {
        const open = openId === group.id;
        const buttonId = `admin-rail-group-${group.id}`;
        const listId = `${buttonId}-links`;
        return (
          <div key={group.id}>
            <AdminIconControl
              ref={(node) => { buttonRefs.current[group.id] = node; }}
              id={buttonId}
              label={group.label}
              icon={group.icon}
              className="admin-rail-section-icon"
              data-current={activeGroup === group.id ? 'true' : undefined}
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpenId(open ? null : group.id)}
            />
            <ul id={listId} hidden={!open} aria-labelledby={buttonId}
              ref={open ? flyoutRef : undefined} className="admin-docket-flyout" style={open ? position : undefined}>
              {group.items.map((item) => (
                <li key={item.to}>
                  <NavLink to={`${ROOT}/${item.to}`} className={docketItemClass} onClick={() => setOpenId(null)}>
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

/**
 * The refusal an out-of-tier route meets. It is a page, not a redirect: the
 * reader typed or followed a link here, and the honest answer is what this
 * section is and who may open it, with the rail still beside it so the next
 * move is one click away.
 */
function TierRefusal() {
  const { features } = useEventConfig();
  return (
    <div className="px-md py-lg">
      <AdminEmptyState
        title="This section needs operator access"
        description={`Your account has staff access. Staff run ${tierScope(features).staff}. Ask an operator to change your access if you need this section.`}
      />
    </div>
  );
}

/**
 * The shell opens one unpublished-count document for the count mark. The
 * Unpublished changes page loads its own rows. The shell mounts only inside
 * AdminGate, so a non-admin opens neither listener here.
 */
export default function AdminLayout() {
  return (
    <PendingChangesProvider>
      <AdminDesk />
    </PendingChangesProvider>
  );
}

function AdminDesk() {
  const { eventConfig, features, theme } = useEventConfig();
  const { user, adminTier, adminRole, refreshAdminStatus, signOut } = useAuth();
  const uid = user?.uid;
  const { pathname } = useLocation();
  const accountViews = useAccountViews({ refreshOnNavigation: false });
  // A branding slot can point at an object that has since been deleted from
  // the bucket, so the job mark degrades to the event's short name rather
  // than to a broken image.
  const [markFailed, setMarkFailed] = useState(false);
  const wide = useMediaQuery(ADMIN_DESKTOP_VIEWPORT);
  const {
    open: mobileDocketOpen,
    setOpen: setMobileDocketOpen,
    triggerRef: mobileMenuRef,
    close: closeDocket,
  } = useMenu(typeof window === 'undefined' || typeof window.matchMedia !== 'function');
  const [phoneNameClipped, setPhoneNameClipped] = useState(false);
  const markSrc = safeImageSrc(brandingSrc(theme?.logos?.mark ?? theme?.logos?.primary));
  // An unknown tier (the probe failed for a reason other than
  // permission-denied) draws the sections every admin holds and refuses
  // nothing on a guess: the server decides, and the rail says the check
  // failed and offers it again.
  const tierKnown = adminTier === 'operator' || adminTier === 'staff';
  const docket = docketForTier(tierKnown ? adminTier : 'staff', features);
  const required = sectionTier(pathname);
  const refused = tierKnown && required !== null && !tierReaches(adminTier, required);
  useRouteLoadingAttempt(refused);
  const section = adminSection(pathname);
  // Start this section's write endpoints before the first save or delete.
  // Every navigation asks again, so an editor opened after its section sat
  // idle is warm too; the idle window stops repeats.
  useEffect(() => {
    if (!refused) warmAdminSection(section);
  }, [pathname, section, refused]);
  // Read again on each navigation: the page itself marks the entries read.
  const unreadNews = useMemo(
    () => section !== 'whats-new' && hasUnreadWhatsNew(uid),
    [section, uid],
  );
  const activeSection = docket
    .flatMap((group) => group.items)
    .find((item) => item.to === section);
  // The rail can hide on a wide screen only; a phone has its own Menu.
  const [railCollapsed, setRailCollapsed] = useState(readRailCollapsed);
  const railHidden = wide && railCollapsed;
  const railRef = useRef(null);
  const eventNameRef = useRef(null);
  const railToggleRef = useRef(null);
  const toggleRail = () => {
    const next = !railCollapsed;
    writeRailCollapsed(next);
    setRailCollapsed(next);
  };
  // The folding groups (issue #477). `choices` is what the reader opened or
  // closed by hand, kept in this browser; `visited` is the groups opened by
  // a navigation since this shell mounted, kept in memory only.
  const activeGroup = activeGroupId(docket, pathname);
  // The full docket: a page renders its header only where its tier reaches.
  const organization = features.events === true;
  const crumbs = useMemo(
    () => adminCrumbs(organization ? docketForTier('operator', { events: true }) : DOCKET, pathname),
    [organization, pathname],
  );
  // An address of a section that only a conference has.
  const conferenceOnly = organization && DOCKET.some((group) => group.items.some((item) => item.conference && item.to === section));
  const [groupChoices, setGroupChoices] = useState(() =>
    choicesOnArrival(readDocketGroups(), activeGroup),
  );
  const [visitedGroups, setVisitedGroups] = useState(
    () => new Set(activeGroup ? [activeGroup] : []),
  );
  useEffect(() => {
    if (!activeGroup) return;
    setVisitedGroups((visited) =>
      visited.has(activeGroup) ? visited : new Set(visited).add(activeGroup),
    );
    setGroupChoices((choices) => {
      const next = choicesOnArrival(choices, activeGroup);
      if (next !== choices) writeDocketGroups(next);
      return next;
    });
  }, [activeGroup]);
  const groupState = useMemo(
    () => ({ choices: groupChoices, visited: visitedGroups, activeId: activeGroup }),
    [groupChoices, visitedGroups, activeGroup],
  );
  const toggleGroup = (group) => {
    const next = { ...groupChoices, [group.id]: !docketGroupOpen(group, groupState) };
    writeDocketGroups(next);
    setGroupChoices(next);
  };
  // The editor tour (issue #198): null while closed, else the run number.
  // Run 0 is the first visit and takes no focus; each "Take the tour" is a
  // new run, so it starts again at step 1 with the focus on its heading.
  // Ending it stores the mark and gives the focus back to the rail button.
  // The bare /admin address has not opened a page yet; it can still be setup.
  const onSetup = /^\/admin(\/setup(\/.*)?|\/?)$/.test(pathname);
  // Decided in the first render, so the tour and the page paint together.
  const [tour, setTour] = useState(() => (readTourDone(uid) || onSetup ? null : 0));
  const takeTourRef = useRef(null);
  const [reporting, setReporting] = useState(false);
  const reportRef = useRef(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const commandAccount = useMemo(() => ({ uid, pathname }), [uid, pathname]);
  const openCommands = () => {
    if (document.querySelector('dialog[open]')) return;
    if (mobileDocketOpen) closeDocket();
    setCommandOpen(true);
  };
  useEffect(() => {
    const onShortcut = (event) => {
      if (event.defaultPrevented || !commandShortcut(event)) return;
      event.preventDefault();
      if (commandOpen || document.querySelector('dialog[open]')) return;
      if (mobileDocketOpen) closeDocket();
      setCommandOpen(true);
    };
    document.addEventListener('keydown', onShortcut, true);
    return () => document.removeEventListener('keydown', onShortcut, true);
  }, [commandOpen, mobileDocketOpen, closeDocket]);
  // The first-visit run waits while the reader is on "Set up your event"
  // (ADR 0007): a new client opens there from the welcome email, and the
  // checklist, not the tour, is what they came for. The tour opens on the
  // next admin page. A run the reader started (run > 0) is never closed here.
  useLayoutEffect(() => {
    setTour((run) => (run !== null && run > 0 ? run : readTourDone(uid) || onSetup ? null : 0));
  }, [uid, onSetup]);
  useLayoutEffect(() => {
    if (wide) return undefined;
    const rail = railRef.current;
    const name = eventNameRef.current;
    const measure = () => {
      // Enlarged text needs a clamp and can need a separate Menu row.
      const rootSize = parseFloat(window.getComputedStyle(document.documentElement).fontSize);
      if (rootSize > 16) {
        rail.dataset.phoneReflow = window.innerWidth < 19 * rootSize ? 'stacked' : 'clamped';
      } else {
        delete rail.dataset.phoneReflow;
      }
      if (mobileDocketOpen) {
        // Glyphs can extend a few pixels beyond a line box without losing a line.
        const halfLine = parseFloat(window.getComputedStyle(name).lineHeight) / 2;
        setPhoneNameClipped(rootSize > 16 && name.scrollHeight - name.clientHeight > halfLine);
        // The fixed sheet starts below the bar even when the event name wraps.
        rail.style.setProperty('--admin-phone-bar-height', `${rail.getBoundingClientRect().height}px`);
      }
    };
    measure();
    const observer = observeSize(rail, measure);
    return () => {
      observer.disconnect();
      delete rail.dataset.phoneReflow;
      rail.style.removeProperty('--admin-phone-bar-height');
    };
  }, [wide, mobileDocketOpen, eventConfig.shortName]);
  useEffect(() => {
    if (wide || !mobileDocketOpen) return undefined;
    // The sheet owns the phone viewport while it is open. Lock the document
    // scroll root so PageDown and touch scrolling cannot move the top bar,
    // which carries the sheet's only dismiss control, out of view. Media
    // dialogs own body overflow separately; leaving it alone prevents the two
    // independent overlays from restoring a stale lock over each other.
    const root = document.documentElement;
    const rootOverflow = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = rootOverflow;
    };
  }, [wide, mobileDocketOpen]);
  useEffect(() => {
    if (wide || !mobileDocketOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target;
      // A dialog inside the sheet, including a nested media dialog or the
      // unsaved changes modal a flyout link opens, answers Escape first. The
      // sheet stays open until that dialog is gone.
      if (target instanceof Element && target.closest('dialog, [role="dialog"]')) return;
      event.preventDefault();
      closeDocket();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [wide, mobileDocketOpen, closeDocket]);
  const endTour = () => {
    markTourDone(uid);
    setTour(null);
    // A collapsed rail has no Take the tour button. Return to Show menu.
    const target = railHidden ? railToggleRef : wide || mobileDocketOpen ? takeTourRef : mobileMenuRef;
    target.current?.focus();
  };

  return (
    <CommandMenuAccount.Provider value={commandAccount}>
    <DeletionUndoProvider key={uid}>
    <div className="admin-room flex min-h-screen min-h-svh flex-col bg-admin-ground font-admin-ui text-admin-base text-admin-ink lg:flex-row">
      <a href="#admin-content" className="skip-link skip-link--admin">
        Skip to main content
      </a>
      <div
        ref={railRef}
        className="admin-rail relative flex min-h-14 shrink-0 flex-row flex-wrap items-stretch bg-admin-rail-ground text-admin-rail-ink lg:sticky lg:top-0 lg:z-20 lg:h-screen lg:w-admin-rail lg:flex-col lg:flex-nowrap lg:overflow-y-auto"
        data-collapsed={railHidden ? 'true' : undefined}
      >
        {/* The event name and the rail toggle stay pinned to the top of the rail. */}
        <div className="admin-rail__job flex min-w-0 flex-1 items-center gap-xs border-admin-rail-rule border-e-admin-hairline bg-admin-rail-ground px-sm py-2xs lg:sticky lg:top-0 lg:z-10 lg:flex-none lg:gap-sm lg:border-b-admin-hairline lg:border-e-0 lg:px-md lg:py-sm">
          {markSrc && !markFailed ? (
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-admin-small bg-admin-ground-raised p-3xs lg:h-9 lg:w-9">
              <img
                src={markSrc}
                alt=""
                className="h-6 w-6 object-contain lg:h-7 lg:w-7"
                onError={() => setMarkFailed(true)}
              />
            </span>
          ) : null}
          <p
            ref={eventNameRef}
            className={`min-w-0 wrap-anywhere text-admin-base font-bold text-admin-rail-ink${railHidden ? ' sr-only' : ''}`}
            title={eventConfig.shortName}
          >
            {eventConfig.shortName}
          </p>
          {wide ? (
            <div className="flex shrink-0 flex-col items-center">
              <AdminIconControl
                ref={railToggleRef}
                className={`${railButtonClass} admin-rail-toggle`}
                label={railCollapsed ? 'Show menu' : 'Hide menu'}
                icon={railCollapsed ? 'expand' : 'collapse'}
                aria-expanded={!railCollapsed}
                aria-controls="admin-docket"
                onClick={toggleRail}
              />
              <PendingChangesCount />
            </div>
          ) : null}
        </div>

        {railHidden ? <CollapsedDocket docket={docket} activeGroup={activeGroup} pathname={pathname} unreadNews={unreadNews} /> : null}

        {/* On a phone the count sits beside Menu, out of the event name's
            row. While the menu sheet is open it steps aside: the sheet covers
            the page and lists Unpublished changes itself, and the event name
            gets the whole bar. */}
        {wide ? null : <PendingChangesCount hidden={mobileDocketOpen} />}

        {/* A closed <details> kept VoiceOver on its hidden list after Escape
            (#1932), so the phone sheet is a button and renders only while open. */}
        <div className="admin-mobile-docket relative flex max-w-[65%] shrink-0 items-center self-center lg:static lg:min-h-0 lg:max-w-none lg:flex-1 lg:flex-col lg:items-stretch lg:self-auto">
          {/* Beside the button: text inside it would have to be in its name. */}
          {unreadNews && !wide && !mobileDocketOpen ? <UnreadMark /> : null}
          <button
            ref={mobileMenuRef}
            type="button"
            className="admin-mobile-docket__toggle admin-target flex h-14 min-w-0 cursor-pointer items-center gap-2xs px-xs font-semibold text-admin-rail-ink lg:hidden"
            aria-label={`${activeSection?.label ?? 'Admin sections'}, ${mobileDocketOpen ? 'close' : 'open'} menu`}
            aria-expanded={mobileDocketOpen}
            aria-controls="admin-docket"
            aria-describedby={unreadNews && !mobileDocketOpen ? UNREAD_ID : undefined}
            onClick={() => setMobileDocketOpen((was) => !was)}
          >
            <span
              className="min-w-0 wrap-anywhere font-admin-data text-admin-xs leading-tight text-admin-rail-ink-muted"
              title={activeSection?.label ?? 'Admin sections'}
            >
              {activeSection?.label ?? 'Admin sections'}
            </span>
            <AdminIcon name={mobileDocketOpen ? 'close' : 'menu'} className="shrink-0" />
          </button>
          {wide || mobileDocketOpen ? <div
            id="admin-docket"
            hidden={railHidden}
            className="admin-mobile-docket__content fixed inset-x-0 bottom-0 top-[var(--admin-phone-bar-height,3.5rem)] z-40 min-h-0 overflow-y-auto overscroll-contain bg-admin-rail-ground lg:static lg:z-auto lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-visible">
            {!wide && mobileDocketOpen && phoneNameClipped ? (
              <p tabIndex={0} className="max-h-[22dvh] overflow-y-auto wrap-anywhere px-md pt-xs text-admin-xs">
                {eventConfig.shortName}
              </p>
            ) : null}
            <div className="px-md py-xs lg:px-xs">
              <button type="button" className={`${railButtonClass} w-full justify-between`} onClick={openCommands}>
                Find work <span aria-hidden="true" className="font-admin-data text-admin-xs">{/Mac|iPhone|iPad|iPod/.test(navigator.platform) ? '⌘K' : 'Ctrl+K'}</span>
              </button>
            </div>
            <nav aria-label="Admin sections" className="flex-1 px-md py-sm lg:px-xs">
              {docket.map((group) => {
                const open = docketGroupOpen(group, groupState);
                const listId = `admin-docket-group-${group.id}`;
                const headId = `${listId}-head`;
                // A closed group that holds the current page names it, so
                // the reader never loses where they are.
                const current = !open && group.id === activeGroup ? activeSection?.label : null;
                return (
                  <div key={group.id} className="py-xs first:pt-0 lg:mt-sm lg:py-0 lg:first:mt-0">
                    {group.label ? (
                      <button
                        type="button"
                        id={headId}
                        className="admin-docket-group-toggle admin-folio"
                        aria-expanded={open}
                        aria-controls={listId}
                        onClick={() => toggleGroup(group)}
                      >
                        {wide ? <AdminIcon name={group.icon} className="shrink-0" /> : null}
                        <span className="min-w-0 flex-1">
                          {group.label}
                          {current ? <span className="sr-only">, current page: </span> : null}
                          {current ? (
                            <span className="admin-docket-group-toggle__current">{current}</span>
                          ) : null}
                        </span>
                        <span className="admin-chevron" data-direction={open ? 'up' : 'down'} aria-hidden="true" />
                      </button>
                    ) : null}
                    <ul
                      id={listId}
                      hidden={!open}
                      aria-labelledby={group.label ? headId : undefined}
                      className="admin-docket-group flex flex-col gap-3xs"
                    >
                      {group.items.map((item) => (
                        <li key={item.to} className="w-full">
                          <NavLink
                            to={`${ROOT}/${item.to}`}
                            className={docketItemClass}
                            aria-describedby={item.to === 'whats-new' && unreadNews ? UNREAD_ID : undefined}
                            onClick={closeDocket}
                          >
                            {wide && item.to === 'overview' ? <AdminIcon name="overview" className="me-xs shrink-0" /> : null}
                            {item.label}
                            {item.to === 'whats-new' && unreadNews ? <UnreadMark /> : null}
                          </NavLink>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </nav>

            {/* On a wide screen the account and its actions stay pinned to the
                foot of the rail while the sections scroll above them. */}
            <div className="flex flex-wrap items-center justify-between gap-xs border-admin-rail-rule border-t-admin-hairline bg-admin-rail-ground px-md py-sm lg:sticky lg:bottom-0 lg:z-10 lg:mt-auto lg:flex-col lg:items-stretch">
              <RoleSwitcher account={accountViews} presentation="select" linkClass={railButtonClass} selectClass={`${railButtonClass} admin-rail-view-select bg-admin-rail-ground`} labelClass="text-admin-xs" onNavigate={closeDocket} />
              {/* An operator has to be able to tell which account the server
                  will see, so the address is set in the data face: it is an
                  identifier, and identifiers are the machine's. The tier word
                  beside it says what that account may do here. */}
              <div className="min-w-0">
                <p className="break-all font-admin-data text-admin-xs text-admin-rail-ink-muted">
                  {user?.email}
                </p>
                {adminRole ? (
                  <p className="text-admin-xs font-semibold text-admin-rail-ink" data-admin-tier={adminRole}>
                    {TIER_WORDS[adminRole].label}
                  </p>
                ) : null}
              </div>
              <div className="admin-rail-utilities">
                <AdminIconControl
                  ref={takeTourRef}
                  label="Take the tour"
                  icon="help"
                  onClick={() => {
                    setMobileDocketOpen(false);
                    setTour((run) => (run ?? 0) + 1);
                  }}
                  className={railButtonClass}
                />
                <AdminIconControl
                  ref={reportRef}
                  label="Report a problem"
                  icon="report"
                  onClick={() => setReporting(true)}
                  className={railButtonClass}
                />
                <AdminIconControl as={NavLink} to="/" target="_blank" rel="noopener" label="View site" tooltip="View site (opens in a new tab)" aria-describedby="admin-view-site-hint" icon="globe" className={railButtonClass} />
                <span id="admin-view-site-hint" className="sr-only">Opens in a new tab.</span>
                <AdminIconControl onClick={signOut} label="Sign out" icon="signOut" data-admin-action="sign-out" className={railButtonClass} />
              </div>
            </div>
          </div> : null}
        </div>

        {adminTier === 'unknown' ? (
          <div className="order-last flex w-full flex-wrap items-center justify-between gap-xs border-admin-rail-rule border-b-admin-hairline bg-admin-rail-ground px-md py-xs lg:border-b-0 lg:border-t-admin-hairline lg:py-sm">
            <p className="text-admin-xs text-admin-rail-ink-muted" role="status">
              Your access tier could not be checked.
            </p>
            <button type="button" onClick={refreshAdminStatus} className={railButtonClass}>
              Check again
            </button>
          </div>
        ) : null}
      </div>

      <main
        id="admin-content"
        className="min-w-0 flex-1"
        {...(!wide && mobileDocketOpen ? { inert: '' } : null)}
      >
        <AdminOfflineNotice />
        <AdminClosedSiteNotice />
        {/* An ask for a record held in a part of the page that is hidden. */}
        <EditHoldAsks />
        <div className="admin-stone w-full">
          {/* The tour is the one thing in the stone before the page:
              `.admin-tour` (index.css) keeps room under it for the title
              band's pull, so the band lands below it, never over it. */}
          {tour === null ? null : (
            <AdminTour key={tour} docket={docket} organization={organization} takeFocus={tour > 0} onEnd={endTour} />
          )}
          {refused ? <TierRefusal /> : (
            <AdminCrumbContext.Provider value={crumbs}>
              {conferenceOnly ? <Navigate to="/admin/overview" replace /> : <Outlet />}
            </AdminCrumbContext.Provider>
          )}
        </div>
      </main>
      {/* Outside the main region, which is inert while the mobile menu is open. */}
      {reporting ? <ReportProblemDialog onClose={() => setReporting(false)} returnFocusRef={reportRef} /> : null}
      {commandOpen ? <AdminCommandMenu docket={docket} onClose={() => setCommandOpen(false)} returnFocusRef={mobileMenuRef} /> : null}
    </div>
    </DeletionUndoProvider>
    </CommandMenuAccount.Provider>
  );
}
