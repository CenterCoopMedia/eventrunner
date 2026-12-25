// App shell: skip link first, landmark structure, keyboard-navigable nav.
// Everything renders from context — no hardcoded event name, city, or date
// (event-neutrality).
//
// The header is the site identity plus the navigation, in one of the four
// treatments the active theme names (docs/interface-guidelines.md, Headers).
// The identity repeats on every page, so it is never a heading: every page
// owns its own <h1>.
//
// A PAGE MAY STILL STATE ITS OWN, and when it does it wins — resolveHeader
// takes the page's answer first. The page stores the two nameplate
// treatments it has always stored, so `pageHeaderTreatment` reads them into
// the theme's vocabulary rather than making the page learn a second one.
//
// THE SHELL RUNS TO THE STAGE. The header, the navigation, the page, and
// the footer all sit on one frame — `.stage` in index.css, capped at
// --stage-max and gutter-padded from the spacing scale. Running text
// fills the same frame as the section rule above it. The width is a token a
// style retunes (docs/interface-guidelines.md, Layout).
//
// Navigation is in the editorial register: text links, no pills, no tinted
// ground. The active item is marked twice over (§8.1 — never color alone):
// heavier weight plus a strong rule under the word. `side` moves the same
// list to the leading edge at wide viewports; at narrow viewports, and to a
// screen reader, the two placements are the same nav in the same place in
// the document.
//
// WHAT IS IN THE LIST IS DATA, NOT CODE. The items are the visible cmsPages
// documents in their own `order`, built by lib/siteNavigation.js — see that
// module for the two gates (an editor's `visible`, plus the feature flag a
// system page's route already checks). ONE ITEM IS NOT A PAGE: the account
// control closes the list, and it is the shell's own (see ACCOUNT_SIGNED_OUT
// below) because no page document describes a route that changes with who
// is reading or whether their account is linked to a speaker.
//
// WHERE THE PLACEMENT COMES FROM, IN ORDER — THE PAGE, THEN THE SITE.
//
// The navigation is the part of the shell that tells a reader where they
// are, so ONE choice is meant to cover the whole site: config/theme
// .navPlacement, set once on the Branding tab, is the answer for every page
// that does not say otherwise. That is the normal case and the default.
//
// A page may still say otherwise, and when it does it WINS. A stated
// `layout.navPlacement` is an exception an operator made on purpose — the
// one long directory that wants a rail beside it, the one landing page that
// wants nothing but a top row — and an exception that the site setting
// could overrule would not be an exception at all; it would be a value the
// editor accepts and the shell ignores. Reading the page first is also what
// keeps deployments that set it per page before the site setting existed
// rendering exactly what they rendered.
//
// So: what the page states, then what the site states, then the default.
// Each step is "did anyone actually say", never "is this the default value"
// — statedPageLayout and resolveNavPlacement both report absence as absence.
import { Suspense, lazy, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { accountMenuHinted, rememberAccountMenu, signedInHinted } from '../lib/signedInHint.js';
import { hasSentChangeRequest } from '../lib/changeRequestMarker.js';
import { Outlet, matchPath, useLocation } from 'react-router';
import {
  DEFAULT_NAV_PLACEMENT,
  THEME_HEADER_LOGOS,
  resolveFooterLogo,
  resolveHeader,
  resolveNameplateMark,
  resolveHeaderLogo,
  resolveNavPlacement,
} from 'shared/themeAppearance';
import { listSocialAccounts } from 'shared/config/socialAccounts';
import { siteCoOrganizers } from 'shared/siteCoOrganizers';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useDeviceBookmarks } from '../hooks/useDeviceBookmarks.js';
import { mayHaveSpanish, usePublicContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { PublicLink as Link, PublicNavLink as NavLink } from './PublicLink.jsx';
import { useRestoringSession } from './AuthGate.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { statedPageLayout } from '../lib/pageLayout.js';
import { buildNavItems, TOP_MENU_SIZE } from '../lib/siteNavigation.js';
import { brandingSrc, uploadedBrandingSrc } from '../lib/mediaSource.js';
import { storedImageSize } from '../lib/storedImageSize.js';
import useAccountViews from '../hooks/useAccountViews.js';
import FooterLinkGroups, { FOOTER_SECTION_ID, footerHrefKey, footerLinkGroups } from './FooterLinkGroups.jsx';
import { contactFormRoute, contactInbox, contactLinkUrl } from '../lib/contactRoute.js';
// The footer's page links and text load with the shell: their data is there on
// the first render, and a footer that grew when a late chunk arrived moved on
// every short or still-loading page.
import FooterPageLinks, { footerPageItems } from './FooterPageLinks.jsx';
import FooterContent from './FooterContent.jsx';
import FooterCoOrganizers from './FooterCoOrganizers.jsx';
import Header from './Header.jsx';
import { quietActionClass } from './controlClasses.js';
import { buildNameplate } from './editorial/Nameplate.jsx';
import { openingDividerDrawing, useSectionDivider } from './editorial/Motif.jsx';
import { useOpeningDivider } from '../lib/openingDivider.js';
import RegistrationAction from './RegistrationAction.jsx';
import PhoneHeaderControls from './PhoneHeaderControls.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';
import { isChunkLoadError, recoverChunk } from '../lib/chunkReload.js';
import DemoBanner from './DemoBanner.jsx';
import { IS_DEMO } from '../lib/demoMode.js';
import { isReadOnlyDemo } from '../lib/readOnlyDemo.js';
import { useMediaQuery } from '../lib/viewport.js';
import { useImageRetry } from '../lib/useImageRetry.js';
import { useMenu } from '../lib/useMenu.js';
import { watchSiteMotion } from '../lib/siteMotionWatch.js';
import './siteMotion.css';
import { linkSiteLook } from './siteLookSheet.js';
import { resolvePhoneHeader, siteLookInUse } from 'shared/themeAppearance';

// The feedback dialog and the change request dialog (issue #188) each sit
// behind a flag that is off by default and open only on a press, so they
// load on demand and stay out of the public first paint, which is at its
// budget (scripts/ci/bundle-budget.json).
export function optionalOnDemand(importer, label) {
  let loaded;
  let pending;
  const load = () => pending ||= importer()
    .catch((error) => {
      if (isChunkLoadError(error)) void recoverChunk();
      console.warn(`Optional ${label} could not load.`, error);
      return { default: () => null };
    }).then((module) => (loaded = module));
  const Component = lazy(() => loaded ? { then(resolve) { resolve(loaded); } } : load());
  return Object.assign(Component, { preload: load });
}
// Only multi-role accounts need this menu; keep it out of public first paint.
const AccountMenu = optionalOnDemand(() => import('./AccountMenu.jsx'), 'account menu');
const LanguageChoice = optionalOnDemand(() => import('./LanguageChoice.jsx'), 'language controls');
// Fixed and absent until the visitor scrolls a screen down, so it loads
// beside first paint instead of inside it. It sits outside the page error
// boundary, so a failed load renders nothing.
const BackToTop = optionalOnDemand(() => import('./BackToTop.jsx'), 'back-to-top control');
// A notice draws only once the live announcements arrive, which is after
// first paint, so its code loads beside the page (#1731).
const AnnouncementBanners = optionalOnDemand(() => import('./AnnouncementBanners.jsx'), 'announcement notices');
const FeedbackModal = lazy(() => import('./FeedbackModal.jsx'));
const ChangeRequestModal = lazy(() => import('./ChangeRequestModal.jsx'));
// Import account code only when this signed-in reader has browser saves.
const DeviceScheduleMerge = lazy(() => import('./schedule/DeviceScheduleMerge.jsx'));

// New sites store the section under this default name, so it has Spanish. A
// name that staff wrote shows as written.
const FOOTER_LINKS_NAME = 'Footer links';
const nameOfFooterLinks = (label, text) => (
  label && label !== FOOTER_LINKS_NAME ? label : text(FOOTER_LINKS_NAME, 'Enlaces del pie de página'));

function AccountBrowserSaves() {
  const device = useDeviceBookmarks();
  const { text } = usePublicLanguage();
  if (!device.available || device.ids.length === 0) return null;
  return (
    <ErrorBoundary appearance="inline" title={text('Your browser saves could not be added to your account', 'No se pudieron agregar a tu cuenta las sesiones guardadas en este navegador')}>
      <Suspense fallback={null}><DeviceScheduleMerge /></Suspense>
    </ErrorBoundary>
  );
}
// The public model tools are optional and render no interface. Keep their
// definitions and registration machinery out of the initial site bundle,
// then load them only for the demo or a deployment that enables the flag.
const PublicWebMcpRegistration = optionalOnDemand(
  () => import('../webmcp/PublicWebMcpRegistration.jsx'),
  'public model tools',
);
export const preloadPublicTools = PublicWebMcpRegistration.preload;

/**
 * The page's own header, read into the theme's vocabulary.
 *
 * A page stores one of the two nameplate treatments (lib/pageLayout.js); the
 * theme names one of four (shared/theme THEME_HEADERS). They are the same
 * axis said two ways, so the page's answer is translated here rather than
 * either side learning the other's words. A page that stated nothing returns
 * undefined, which is what leaves the theme's answer standing.
 *
 * @param {string|undefined} stated what the page's `layout.header` says
 * @returns {'masthead'|'compact'|undefined}
 */
function pageHeaderTreatment(stated) {
  if (stated === 'nameplate') return 'masthead';
  if (stated === 'nameplate-compact') return 'compact';
  return undefined;
}

// The event icon has one size in every header treatment, so the icon and the
// name beside it stay put when a reader goes from Home (masthead) to an inner
// page (running header). The class draws the box and `px` fills the <img>
// attributes, so the two can never state different sizes. An uploaded logo
// keeps its own sizes from .site-logo in index.css, larger under a masthead.
const MARK_SIZE = { className: 'site-header-icon h-10 w-10', px: 40 };

function navClass({ isActive }) {
  return [
    'touch-target inline-flex items-center border-b-strong px-2xs py-xs font-data text-caption',
    isActive
      ? 'border-b-rule-strong font-semibold text-text-primary'
      : 'border-b-transparent text-text-secondary hover:text-text-primary',
  ].join(' ');
}

function HeaderNavLink({ item, onClick }) {
  if (item.external) {
    return (
      <a href={item.to} rel="noreferrer" className={navClass({ isActive: false })} lang={item.language} onClick={onClick}>
        {item.label}
      </a>
    );
  }
  if (item.custom) {
    return <Link to={item.to} className={navClass({ isActive: false })} lang={item.language} onClick={onClick}>{item.label}</Link>;
  }
  return <NavLink to={item.to} end={item.end} className={navClass} lang={item.language} onClick={onClick}>{item.label}</NavLink>;
}

// THE ACCOUNT CONTROL: ONE CONTROL, A DESTINATION FOR THIS ACCOUNT.
//
// A reader who is not signed in is offered the sign-in page. A signed-in
// attendee gets the attendee dashboard, while a linked speaker gets the
// speaker dashboard (issue #210). Multi-role accounts can change that
// destination in the adjacent Account menu. Signing out lives on the
// sign-in page itself, where the account it ends is named.
//
// From 640px it sits in the header's actions group with the ticket button,
// for either nav placement, so the two buttons share one row (Dec. 3,
// 2026). Below 640px it is the last item of the Menu list instead. The
// list is rendered in one place or the other, never both, so a screen
// reader meets one control.
//
// WHILE THE AUTH HANDSHAKE IS STILL IN FLIGHT the account control says
// neither answer (#957). `loading` from useAuth reports that wait; `user`
// is null during it, which is not yet the fact "signed out", so a signed-in
// reader must not be offered "Sign in". The slot keeps the control's box,
// border included, with no words and no link, and leaves the
// accessibility tree until auth answers. A handshake that stalls
// (`authStalled`) offers "Sign in" again, so a reader always has a way in;
// Login.jsx says what is wrong there.
//
// When the browser remembers a signed-in session at load
// (lib/signedInHint.js), the control's words sit in one box sized to both
// answers at the active weight for the life of the page (`.site-account-label`;
// the reserved words are CSS content, out of the page's text). The slot,
// "Sign in" and "Dashboard" are then one size, so auth answering, a stale
// hint or a stalled handshake moves nothing beside it (#1927). Without a
// remembered session, the slot is sized for "Sign in" at the weight it will
// have on this page, and each answer to its own label, so a signed-out
// site's header keeps its width. A reader whose last account had several
// views also gets the account menu's place held until the views settle;
// the menu holds the same place while its code loads.
//
// `end` is the same question the nav items answer (lib/siteNavigation.js
// `children`): does this route own a subtree the item should stay marked
// inside? /signin does not and never will — it is one form — so it matches
// its own URL exactly. /profile owns none TODAY, which is exactly why it
// must not be pinned to `end`: the day it grows /profile/settings, an `end`
// match would quietly stop marking the control while the reader is inside
// the section it names.
const ACCOUNT_SIGNED_OUT = Object.freeze({ to: '/signin', label: 'Sign in', end: true });
// "Dashboard" is the signed-in attendee's home (issue #168): the account
// control lands there, and the dashboard carries the link to the profile
// form beside it. Still not pinned to `end`, for the same reason /profile
// was not: the day the dashboard grows children, an end match would quietly
// stop marking the control while the reader is inside the section it names.
const ACCOUNT_SIGNED_IN = Object.freeze({ to: '/dashboard', label: 'Dashboard', end: false });

/**
 * Tailwind's font-weight utilities by name. Deliberately a closed list and
 * not `/^font-/`: `font-data` and `font-heading` are font FAMILIES in this
 * theme and share the prefix.
 */
const FONT_WEIGHT_UTILITY =
  /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/;

/**
 * The quiet action with its own font weight taken out, so the active state
 * below can set one WITHOUT competing with it.
 *
 * Two utilities for one property in one class attribute are not resolved by
 * their order in the string — CSS does not read that — but by which rule the
 * stylesheet emits last. That is Tailwind's business and not something this
 * file should be relying on, so the weight is REMOVED rather than overridden
 * and the string carries exactly one. Removing by name also survives the
 * shared shape changing its weight, which a hardcoded 'font-medium' would
 * not.
 */
const QUIET_ACTION_UNWEIGHTED = quietActionClass
  .split(/\s+/)
  .filter((token) => !FONT_WEIGHT_UTILITY.test(token))
  .join(' ');

/**
 * The account control's classes. The quiet action is the shared shape
 * (controlClasses.js) and the active state adds WEIGHT plus a RULE UNDER
 * THE WORD — the same two markers the nav items carry, and never color
 * alone (docs/interface-guidelines.md, Accessibility). The underline sets a
 * property the quiet action does not touch at all; the weight replaces the
 * one it does (see QUIET_ACTION_UNWEIGHTED).
 */
function accountClass({ isActive }) {
  return isActive
    ? `${QUIET_ACTION_UNWEIGHTED} font-semibold underline underline-offset-4`
    : quietActionClass;
}

// The banner at the top of the shell, named so the back-to-top control can
// move focus to it (M7 issue 6). Landing there puts the keyboard at the top
// of the page, with the identity and the whole navigation still ahead of it
// — which is what "back to top" means to a reader who is not looking at the
// screen. The skip link stays the first focusable element on the page:
// tabIndex={-1} makes the banner a focus TARGET without joining the tab
// order, and the ring is drawn on the attribute the control sets, never on
// bare :focus — a header carrying tabindex="-1" takes focus from a click
// anywhere inside it, so :focus would outline the whole thing the moment a
// reader clicked the nameplate (lib/scrollToTop.js, index.css).
const TOP_LANDMARK_ID = 'site-top';

// Header controls that a phone header (#2055) draws in another place than the
// wide header does, so a resize replaces them.
const MOVED_CONTROLS = '.site-header-cta, header button[lang]';

// The footer, named so the back-to-top control can withdraw while it is on
// screen instead of sitting on top of its last row (BackToTop.jsx).
const FOOTER_ID = 'site-footer';

// One treatment for every link in the footer: an underlined word at the
// caption size. `footer-link` (index.css) keeps a 24 px target with a short
// row pitch, so a ten-page list stays a compact block on a phone (#1168).
const FOOTER_LINK_CLASS =
  'footer-link underline underline-offset-2 hover:text-text-primary';

// More owns its open state, so a layout that removes it (phone width or
// side navigation) also closes it, as a removed <details> did.
function MoreMenu({ items, active, label }) {
  const { open, setOpen, triggerRef, close, onKeyDown } = useMenu();
  return (
    <div className="site-nav-more" onKeyDown={onKeyDown}>
      <button ref={triggerRef} type="button" aria-expanded={open} data-current={active || undefined} onClick={() => setOpen((was) => !was)}
        className={`touch-target font-data text-caption border-b-strong ${active
          ? 'border-b-rule-strong font-semibold text-text-primary'
          : 'border-b-transparent text-text-secondary'}`}>
        {label}
        <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" className="disclosure-chevron">
          <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {open ? (
        <ul className="site-nav-more__links motion-enter">
          {items.map((item) => (
            <li key={item.key ?? item.to}>
              <HeaderNavLink item={item} onClick={close} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export default function Layout() {
  const { eventConfig, features, theme } = useEventConfig();
  const lookInUse = siteLookInUse(theme);
  const preset = theme?.preset;
  useLayoutEffect(() => { if (lookInUse) linkSiteLook(preset); }, [lookInUse, preset]);
  const { pages, getPage, getSectionBlocks } = usePublicContent();
  const { available, language, text } = usePublicLanguage();
  const { user, loading: authLoading, authStalled } = useAuth();
  const { pathname, key: locationKey } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef(null);
  const navId = useId();
  const navRef = useRef(null);
  // The page's one divider ornament: decided here, once per page, from what
  // the page rendered (lib/openingDivider.js). A site with no divider gets
  // no attribute and no observer.
  const mainRef = useRef(null);
  const openingDivider = openingDividerDrawing(useSectionDivider());
  const accountActionsId = useId();
  const accountActionsRef = useRef(null);
  const headerFocusRef = useRef(null);
  const compactHeader = useMediaQuery('(max-width: 639px)');
  // The phone header (#2055). It reads the languages the event offers, which
  // the first paint knows, not the ones that have loaded.
  const bilingual = mayHaveSpanish(eventConfig);
  const phoneLayout = compactHeader ? resolvePhoneHeader(theme, bilingual) : 'classic';
  const phoneHeader = phoneLayout !== 'classic';
  // The site's movement (#2055): reveals, count-up, the header on scroll,
  // following data-movement on this page's root (or its preview frame).
  const surfaceRef = useRef(null);
  useEffect(() => watchSiteMotion(surfaceRef.current), []);
  const [settledCompactHeader, setSettledCompactHeader] = useState(compactHeader);
  useLayoutEffect(() => {
    const menu = menuButtonRef.current;
    const doc = menu?.ownerDocument;
    const activeElement = doc?.activeElement;
    // Responsive placement can replace a focused control before this effect.
    const previousControl = headerFocusRef.current;
    const lostHeaderFocus = activeElement === doc?.body && previousControl && !previousControl.isConnected;
    // The ticket button and the languages keep the focus where the new header
    // shows them too, outside the closed menu. A ticket button that still waits
    // for the catalog takes no focus; the current page's link gets it then.
    const moved = lostHeaderFocus && (previousControl.lang ? `button[lang="${previousControl.lang}"]`
      : previousControl.closest('.site-header-cta') && '.site-header-cta > a');
    const samePlace = moved && [...doc.getElementById(TOP_LANDMARK_ID).querySelectorAll(moved)].find((element) => !element.closest('nav'));
    if (samePlace) {
      samePlace.focus();
    } else if (compactHeader && (navRef.current?.contains(activeElement) || accountActionsRef.current?.contains(activeElement) || lostHeaderFocus)) {
      menu?.focus();
    } else if (!compactHeader && (activeElement === menu || lostHeaderFocus)) {
      // Both controls remain visible for this layout pass. Move focus
      // before the next render hides Menu. A link inside the closed More list
      // is not on the page, so More takes its focus.
      const candidates = [
        ...(navRef.current?.querySelectorAll('a[href], button:not([disabled])') ?? []),
        ...(accountActionsRef.current?.querySelectorAll('a[href], button:not([disabled])') ?? []),
      ]
        .filter((element) => !element.closest('[hidden]'));
      const moreButton = navRef.current?.querySelector('.site-nav-more > button');
      const href = lostHeaderFocus && previousControl.getAttribute('href');
      const replacement = lostHeaderFocus ? candidates.find((element) => href
        ? element.getAttribute('href') === href
        : element.tagName === previousControl.tagName && element.textContent === previousControl.textContent)
        ?? (href ? moreButton : null) : null;
      const current = replacement ?? candidates.find((element) => element.getAttribute('aria-current') === 'page')
        ?? (moreButton?.hasAttribute('data-current') ? moreButton : null) ?? candidates[0];
      (current ?? doc?.getElementById('main-content'))?.focus();
    }
    setMenuOpen(false);
    setSettledCompactHeader(compactHeader);
  }, [locationKey, compactHeader]);
  const closeMenuOnEscape = (event) => {
    if (event.key !== 'Escape' || !menuOpen) return;
    event.stopPropagation();
    setMenuOpen(false);
    menuButtonRef.current?.focus();
  };
  const closeMenuOnLink = (event) => {
    if (!event.target.closest('a') || !menuOpen) return;
    menuButtonRef.current?.focus();
    setMenuOpen(false);
  };
  const accountViews = useAccountViews();
  // Branding slots come from config/theme (ADR 0001, decision 10). A slot holds
  // either a flat seeded path (`branding/mark.svg`, which also ships in the
  // bundle) or an uploaded asset (`branding/{assetId}/{name}`, which exists
  // only in the bucket) — brandingSrc resolves each to the origin that
  // actually serves it. A runtime config/theme doc is unvalidated Firestore
  // data (§2.4 fail-soft overlay), so a value that is not a usable path
  // resolves to null and no logo is rendered at all.
  // An uploaded primary logo (a `branding/{assetId}/{name}` path, never a
  // flat seeded placeholder) leads the header; the square icon is the
  // fallback, so a client who uploads only their main logo still sees it.
  const uploadedPrimary = uploadedBrandingSrc(theme?.logos?.primary);
  // The uploaded logo's dimensions, from the publish (scripts/generate-content.cjs)
  // or from the file once it loads. With them the logo draws its final box on
  // the first paint (.site-logo--sized in index.css). A logo changed since the
  // publish has none until it loads.
  const [loadedLogo, setLoadedLogo] = useState(null);
  const logoSize = loadedLogo?.src === uploadedPrimary ? loadedLogo
    : uploadedPrimary ? storedImageSize(theme.logos.primary) : undefined;
  // A logo at least twice as wide as tall runs on phones as a banner across
  // the free width beside Menu (#1342).
  const bannerLogo = logoSize?.height > 0 && logoSize.width >= 2 * logoSize.height;
  const markSrc = brandingSrc(theme?.logos?.mark);
  // The Branding tab's footer slot, falling back to the uploaded primary
  // logo as that tab promises. A flat seeded placeholder is not a client
  // logo, so like the header the footer shows only uploaded assets.
  // The organizer can turn the footer logo off (#1167).
  const footerLogoPath = resolveFooterLogo(theme)
    ? [theme?.logos?.footer, theme?.logos?.primary].find(uploadedBrandingSrc)
    : null;
  const footerLogo = uploadedBrandingSrc(footerLogoPath);
  // Its stored size holds the logo's width before the file arrives; the
  // height is the class's 48 px either way.
  const footerLogoSize = storedImageSize(footerLogoPath) ?? { height: 48 };
  // What the header shows (#1167): the name, the primary logo instead of
  // it, or both. Without a primary logo that loads, the name is shown.
  const headerLogo = resolveHeaderLogo(theme, Boolean(uploadedPrimary));
  // Describes the footer logo; the event name stands in when it is blank.
  const logoAlt = typeof theme?.logoAlt === 'string' && theme.logoAlt.trim()
    ? theme.logoAlt.trim()
    : eventConfig?.name ?? '';
  // A slot can point at an object that has since been deleted from the
  // bucket. The shell must degrade to the wordmark, never to a broken image.
  // Each logo gets one retry first (lib/useImageRetry.js).
  const markRetry = useImageRetry(markSrc);
  const markFailed = markRetry.failed;
  const logoRetry = useImageRetry(uploadedPrimary);
  const footerLogoRetry = useImageRetry(footerLogo, { holdOffline: true });
  // A runtime config/event doc can replace `legal` wholesale (shallow
  // overlay) with a partial or malformed object; fall back per-field so one
  // bad admin write never white-screens the shell that wraps every route.
  const legal = eventConfig?.legal || {};
  const operatorName = legal.operatorName;
  const supportEmail = legal.supportEmail;
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [changeRequestOpen, setChangeRequestOpen] = useState(false);
  // A change request is free text from a reader the operator does not
  // control, so it is offered only while the event turns it on, and only to
  // a signed-in reader: the server stores the request against the sign-in
  // and refuses a signed-out one (issue #188).
  const canRequestChange = features.changeRequests === true && Boolean(user);
  // The link to the reader's own requests has its own condition: it stays
  // for a reader who sent one from this browser after the flag goes off, so
  // the history stays one select away (issue #330).
  const canSeeRequests = canRequestChange || (Boolean(user) && hasSentChangeRequest(user?.uid));
  // The dialog goes with the control: a flag turned off or a sign-out closes
  // it, and it does not come back on its own when either returns.
  useEffect(() => {
    if (!canRequestChange) setChangeRequestOpen(false);
  }, [canRequestChange]);

  // The page this URL renders, if it has a document. A route below a page
  // (/schedule/:id) matches nothing here and keeps the shell's own rule,
  // which is what it rendered before layouts existed.
  const layout = statedPageLayout(getPage(pathname));
  // The theme's treatment, unless this page states one of its own.
  const headerVariant = resolveHeader(theme?.header, pageHeaderTreatment(layout.header));
  const navPlacement = layout.navPlacement ?? resolveNavPlacement(theme) ?? DEFAULT_NAV_PLACEMENT;
  // The side rail moves <main> into another parent, which replaces it.
  useOpeningDivider(mainRef, Boolean(openingDivider), navPlacement);
  // Only the event bar prefers the short name.
  const plate = buildNameplate(eventConfig, { compact: headerVariant === 'compact', language });
  const readOnlyDemo = isReadOnlyDemo(eventConfig);
  const historicalDemo = readOnlyDemo && eventConfig.shortName === 'NC Local';
  const headerShowsLogo = !historicalDemo && headerLogo !== 'name'
    && Boolean(uploadedPrimary) && !logoRetry.failed;

  // The navigation IS the page list (lib/siteNavigation.js). Every visible
  // page document becomes a link, in its own `order`, with system pages
  // still gated on the feature flag their route checks — so the seeded
  // travel, FAQ, conduct, contact, privacy, and terms pages are reachable
  // from the header instead of only by a typed URL, and an operator adding
  // a page gets a link without a deploy.
  // Memoized because the shell re-renders on every route change and every
  // config or content snapshot, and the list only changes when the pages or
  // the flags do.
  const navItems = useMemo(() => buildNavItems(pages, features), [pages, features]);
  // The home page's footer section, drawn in the footer on every page
  // (FooterLinkGroups.jsx). Its label names the landmark.
  // An organization site (ADR 0012) does not show that home page or its links.
  const homePage = features?.events === true ? null : getPage('home') ?? getPage('/');
  const footerSection = (homePage?.sections ?? []).find((section) => section?.id === FOOTER_SECTION_ID);
  const footerBlocks = footerSection ? getSectionBlocks(FOOTER_SECTION_ID) : [];
  // The footer draws each destination once (#2099): the site-pages list
  // first, then the footer section's links, then "Contact support", each
  // leaving out an href an earlier one drew. A mailto: link to the contact
  // form's inbox leads to the form.
  const contact = { inbox: contactInbox(eventConfig), route: contactFormRoute({ eventConfig, pages, features }) };
  const footerPages = footerPageItems({ pages, defaultItems: navItems, footerPageGroup: eventConfig?.footerPageGroup, features });
  if (features.lightView && !readOnlyDemo) footerPages.push({ to: '/low-bandwidth', label: text('Light version', 'Versión ligera') });
  const footerTaken = new Set(footerPages.map((item) => footerHrefKey(item.to)));
  const footerGroups = footerLinkGroups({ homePage, blocks: footerBlocks, features, pages, contact, taken: footerTaken });
  const supportUrl = supportEmail ? contactLinkUrl(`mailto:${supportEmail}`, contact) : null;
  const supportLinkShown = Boolean(supportUrl) && !readOnlyDemo && !footerTaken.has(footerHrefKey(supportUrl));
  // Text and images in the same section (FooterContent.jsx, #1192).
  const footerContent = footerBlocks.filter((block) => block.blockType === 'richtext' || block.blockType === 'image');
  const primaryNavItems = compactHeader || navPlacement === 'side' ? navItems : navItems.slice(0, TOP_MENU_SIZE);
  const moreNavItems = compactHeader || navPlacement === 'side' ? [] : navItems.slice(TOP_MENU_SIZE);
  const accountInHeader = !compactHeader;
  const languages = (short) => (available.length > 1
    ? <Suspense fallback={null}><LanguageChoice short={short} /></Suspense> : null);
  const moreIsActive = moreNavItems.some((item) => !item.custom && matchPath({ path: item.to, end: item.end }, pathname));

  // The event's own social accounts, if it has recorded any (M7 issue 3,
  // #231). shared/config listSocialAccounts reads them for this footer and
  // for the mail footer alike: a runtime config/event doc is unvalidated
  // Firestore data (§2.4 fail-soft overlay), and an account written before the
  // schema refused a bad one is dropped, cut to the cap, canonicalized, and
  // listed once there. The handle is kept because it is the only thing that
  // tells two accounts on one service apart.
  const socialLinks = useMemo(() => listSocialAccounts(eventConfig?.social), [eventConfig?.social]);

  const account = !authLoading && user
    ? { ...ACCOUNT_SIGNED_IN, to: accountViews.current?.to ?? '/dashboard' }
    : ACCOUNT_SIGNED_OUT;

  // With a remembered session at load, the control's box holds both answers'
  // words for the life of the page. Without one it is sized to its own label.
  const [reserveBothAnswers] = useState(signedInHinted);
  const accountWords = (label) => (reserveBothAnswers ? (
    <span className="site-account-label" data-signed-out={text(ACCOUNT_SIGNED_OUT.label, 'Iniciar sesión')} data-signed-in={text(ACCOUNT_SIGNED_IN.label, 'Panel personal')}>
      <span>{label}</span>
    </span>
  ) : label);
  const signInActive = Boolean(matchPath({ path: ACCOUNT_SIGNED_OUT.to, end: ACCOUNT_SIGNED_OUT.end }, pathname));
  // The account menu's place, held while a remembered multi-view account
  // restores, and while the menu's code loads.
  const restoringSession = useRestoringSession();
  const [menuHinted] = useState(accountMenuHinted);
  const holdAccountMenu = menuHinted && !accountViews.settled && (restoringSession || Boolean(user));
  // The two request links in the footer are for a signed-in reader. On a short
  // page the footer ends at the bottom of the window, so a link that wraps to a
  // new line later moves it up: a remembered reader's links have their place.
  const holdRequestLinks = restoringSession && features.changeRequests === true;
  const accountMenuPlace = <span aria-hidden="true" className={`${quietActionClass} invisible`} data-account-menu-slot="">{text('Account', 'Cuenta')}</span>;
  useEffect(() => {
    if (accountViews.settled) rememberAccountMenu(accountViews.views.length > 1);
  }, [accountViews.settled, accountViews.views.length]);

  const accountActions = (
    <ul
      id={accountActionsId}
      ref={accountActionsRef}
      hidden={readOnlyDemo}
      className={`site-header-account-actions no-print${compactHeader ? ' w-full' : ''}${compactHeader && menuOpen ? ' motion-enter' : ''}`}
      data-mobile-hidden={compactHeader && settledCompactHeader && !menuOpen}
      onKeyDown={closeMenuOnEscape}
      onClick={closeMenuOnLink}
    >
      {!readOnlyDemo && (accountViews.views.length > 1 || holdAccountMenu) ? (
        <li className={compactHeader ? 'grid w-full' : undefined}>
          {accountViews.views.length > 1
            ? <Suspense fallback={accountMenuPlace}><AccountMenu account={accountViews} /></Suspense>
            : accountMenuPlace}
        </li>
      ) : null}
      <li className={compactHeader ? 'grid w-full' : undefined}>
        {authLoading && !authStalled ? (
          <span className={`${accountClass({ isActive: !reserveBothAnswers && signInActive })} pointer-events-none`} aria-hidden="true" data-account-slot="">
            {reserveBothAnswers ? accountWords(null) : <span className="site-account-slot__reserve" data-reserve={text(ACCOUNT_SIGNED_OUT.label, 'Iniciar sesión')} />}
          </span>
        ) : (
          <NavLink to={account.to} end={account.end} className={accountClass}>
            {accountWords(user && !authLoading ? text(account.label, 'Panel personal') : text(account.label, 'Iniciar sesión'))}
          </NavLink>
        )}
      </li>
    </ul>
  );

  // From 640px the account group is in the header's actions; the compact
  // menu puts it last in the nav.
  const nav = navItems.length || compactHeader ? (
    <nav
      aria-label={text('Main', 'Principal')}
      id={navId}
      ref={navRef}
      data-mobile-open={menuOpen}
      data-mobile-hidden={compactHeader && settledCompactHeader && !menuOpen}
      onKeyDown={closeMenuOnEscape}
      onClick={closeMenuOnLink}
      data-placement={compactHeader ? 'compact' : navPlacement}
      // In the header bar the header's own hairline is the only rule; the
      // classic phone menu keeps one under its open list, above the tickets.
      className={
        navPlacement === 'side'
          ? 'site-header-nav relative border-b-hairline border-b-rule-hairline lg:w-48 lg:shrink-0 lg:self-stretch lg:border-b-0 lg:border-e-hairline lg:border-e-rule-hairline lg:pe-md lg:pt-xl'
          : compactHeader && !phoneHeader ? 'site-header-nav relative border-b-hairline border-b-rule-hairline' : 'site-header-nav relative'
      }
    >
      {/* One row: the menu opens on the languages. Two rows has them in
          view, so its menu carries only the note about English text. */}
      {phoneHeader && bilingual && phoneLayout !== 'two-rows' ? <div className="touch-target">{languages(false)}</div> : null}
      {phoneLayout === 'two-rows' && language === 'es' ? <p className="pt-xs text-caption text-text-secondary">Puede haber textos en inglés.</p> : null}
      <ul
        className={[
          compactHeader
            ? 'flex w-full flex-col'
            : navPlacement === 'side'
            ? 'flex flex-wrap items-center gap-x-md lg:flex-col lg:items-start lg:gap-x-0'
            : 'flex flex-wrap items-center gap-x-md',
          compactHeader && menuOpen ? 'motion-enter' : '',
        ].filter(Boolean).join(' ')}
      >
        {primaryNavItems.map((item) => (
          <li key={item.key ?? item.to} className={compactHeader ? 'grid' : undefined}>
            <HeaderNavLink item={item} />
          </li>
        ))}
        {moreNavItems.length ? (
          <li>
            <MoreMenu items={moreNavItems} active={moreIsActive} label={text('More', 'Más')} />
          </li>
        ) : null}
      </ul>
      {phoneLayout === 'row' ? <RegistrationAction placement="header" /> : null}
      {accountInHeader ? null : accountActions}
    </nav>
  ) : null;

  // Ordinary pages sit on a flat surface. The Atlas sheet — the faint
  // coordinate grid behind a section (brief §4.6) — is drawn on the SCHEDULE
  // only (owner review, 2026-08-27): a grid is a device for reading a
  // timetable, and behind an about page or a speaker bio it is texture for
  // its own sake. Schedule.jsx and MySchedule.jsx carry the `map-grid` class
  // on the surface that holds the programme.
  // tabindex -1 makes the landmark a programmatic focus target: the skip
  // link lands here, and so does focus after a notice bar is dismissed
  // (components/NoticeBar.jsx, through focusAsDestination), rather than
  // dropping to the body. It is not in the tab order. The ring is never
  // removed (interface guidelines): [data-focus-ring]:focus in index.css
  // draws it when a control sends the reader here.
  const main = (
    <main
      ref={mainRef}
      id="main-content"
      tabIndex={-1}
      data-opening-divider={openingDivider?.kind}
      style={openingDivider?.style}
      className={
        navPlacement === 'side'
          ? 'min-w-0 flex-1 pb-2xl pt-xl'
          : 'stage flex-1 pb-2xl pt-xl'
      }
    >
      <ErrorBoundary>
        {features.schedule && features.sessionBookmarks && user ? <AccountBrowserSaves /> : null}
        <Outlet context={accountViews} />
      </ErrorBoundary>
    </main>
  );

  return (
    <div ref={surfaceRef} className="page-surface flex min-h-screen min-h-svh flex-col" data-historical-demo={historicalDemo && theme?.preset === 'newsroom' ? 'nclocal' : undefined}
      onFocusCapture={(event) => {
        const target = event.target;
        headerFocusRef.current = target === menuButtonRef.current || target.closest(MOVED_CONTROLS) || navRef.current?.contains(target) || accountActionsRef.current?.contains(target) ? target : null;
      }}
      onBlurCapture={() => { headerFocusRef.current = null; }}
    >
      {IS_DEMO || features.webmcpPublic === true ? (
        <Suspense fallback={null}>
          <PublicWebMcpRegistration />
        </Suspense>
      ) : null}
      <a href="#main-content" className="skip-link">
        {text('Skip to main content', 'Saltar al contenido principal')}
      </a>
      <DemoBanner />
      {/* The top of the page, by name: the back-to-top control moves focus
          here so a reader who is not looking at the screen arrives with the
          keyboard where the picture is (M7 issue 6). */}
      <header id={TOP_LANDMARK_ID} tabIndex={-1} className="bg-surface">
        <div className="stage">
          <Header
            phoneLayout={phoneHeader ? phoneLayout : null}
            mobileControl={<PhoneHeaderControls layout={phoneLayout} languages={bilingual ? languages(true) ?? <span /> : null} menu={(iconOnly) => (
              <button
                ref={menuButtonRef}
                type="button"
                className={`site-header-menu no-print ${quietActionClass}${iconOnly ? ' site-header-menu--icon' : ''}`}
                aria-expanded={menuOpen}
                data-mobile-visible={compactHeader || settledCompactHeader}
                aria-controls={accountInHeader ? `${navItems.length ? `${navId} ` : ''}${accountActionsId}` : navId}
                onClick={() => setMenuOpen((open) => !open)}
                onKeyDown={closeMenuOnEscape}
              >
                <span className={iconOnly ? 'sr-only' : undefined}>{text('Menu', 'Menú')}</span>
                {iconOnly ? (
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24">
                    <path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                ) : (
                  <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" className="disclosure-chevron">
                    <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
                  </svg>
                )}
              </button>
            )} />}
            variant={headerVariant}
            actions={phoneHeader ? null : (
              <div className="site-header-actions no-print">
                {accountInHeader ? accountActions : null}
                <RegistrationAction placement="header" />
              </div>
            )}
            languages={bilingual && !compactHeader ? languages(true) ?? <span /> : null}
            name={historicalDemo && markSrc && !markFailed ? '' : plate.name}
            dates={plate.dates}
            place={plate.edition}
            motifMark={resolveNameplateMark(theme)}
            // An unchosen mode keeps the rule the header always had: the
            // logo or icon leads and the name yields to it on phones. A
            // chosen mode whose logo is missing or failed keeps the name.
            identity={!THEME_HEADER_LOGOS.includes(theme?.headerLogo) ? (phoneHeader && !headerShowsLogo ? 'name' : 'icon')
              : headerShowsLogo ? headerLogo : 'name'}
            markKind={headerShowsLogo ? 'logo' : 'icon'}
            mark={
              headerShowsLogo ? (
                // A wide logo keeps its own proportions at the mark's height.
                <img
                  key={logoRetry.attempt}
                  src={uploadedPrimary}
                  alt=""
                  width={logoSize?.width}
                  height={logoSize?.height}
                  style={logoSize?.height > 0 ? { '--logo-ratio': logoSize.width / logoSize.height, '--logo-height': `${logoSize.height}px`, '--logo-width': `${logoSize.width}px` } : undefined}
                  className={`site-logo ${headerVariant === 'masthead' ? 'site-logo--masthead' : ''}${logoSize?.height > 0 ? ' site-logo--sized' : ''}${bannerLogo ? ' site-logo--banner' : ''}`}
                  onLoad={(event) => {
                    const { naturalWidth, naturalHeight } = event.currentTarget;
                    setLoadedLogo({ src: uploadedPrimary, width: naturalWidth, height: naturalHeight });
                  }}
                  onError={logoRetry.onError}
                />
              ) : markSrc && !markFailed ? (
                // width/height must match the box the class draws. They
                // reserve the space before the stylesheet applies, so a
                // wrong pair moves the header on first paint.
                <img
                  key={markRetry.attempt}
                  src={markSrc}
                  alt={historicalDemo ? 'NC Local' : ''}
                  className={historicalDemo ? 'historical-demo-logo' : MARK_SIZE.className}
                  width={historicalDemo ? 220 : MARK_SIZE.px}
                  height={historicalDemo ? 48 : MARK_SIZE.px}
                  onError={markRetry.onError}
                />
              ) : null
            }
          >
            {navPlacement === 'side' ? null : nav}
          </Header>
          {/* The row's height is held from the first paint, before the
              language code has loaded (#2225), and the space round it keeps the
              buttons off the rule above and the header's edge below. The
              classic phone header only: from 640px the choice is in the bar. */}
          {bilingual && compactHeader && !phoneHeader ? (
            <div className="no-print py-xs">
              <div className="touch-target">{languages(false)}</div>
            </div>
          ) : null}
        </div>
      </header>
      <Suspense fallback={null}><AnnouncementBanners /></Suspense>
      {navPlacement === 'side' ? (
        // The rail and the page it serves share one stage, so the nav
        // sits at the leading edge of the page rather than at the edge of
        // the window. Below `lg` the row stacks and this is the top nav
        // again, in the same order, with the same rule under it.
        <div className="stage flex flex-1 flex-col lg:flex-row lg:gap-xl">
          {nav}
          {main}
        </div>
      ) : (
        main
      )}
      {/* AFTER the content it offers to leave and BEFORE the footer, because
          the control withdraws for the footer: behind the footer links a
          keyboard reader could never reach it, since tabbing to a footer
          link scrolls the footer on screen and takes the control away.
          BackToTop.jsx states the rest. It renders fixed at the corner
          either way, so its place here is a sequential one only. */}
      <Suspense fallback={null}>
        <BackToTop targetId={TOP_LANDMARK_ID} footerId={FOOTER_ID} />
      </Suspense>
      <footer id={FOOTER_ID} className="bg-surface">
        <div className="stage">
          <div className="section-rule pb-xl pt-md font-data text-caption text-text-secondary">
            {footerLogo && !footerLogoRetry.failed ? (
              <img
                key={footerLogoRetry.attempt}
                src={footerLogo}
                alt={logoAlt}
                className="site-footer-logo mb-sm h-12 w-auto max-w-[min(12rem,100%)] object-contain"
                width={footerLogoSize.width}
                height={footerLogoSize.height}
                style={footerLogoRetry.held ? { visibility: 'hidden' } : undefined}
                loading="lazy"
                onError={footerLogoRetry.onError}
              />
            ) : null}
            <p className="font-heading text-body font-semibold text-text-primary">
              {eventConfig?.name}
            </p>
            {/* The classic phone header has this note beside the languages, and
                the phone layouts have it in their menu. */}
            {language === 'es' && !compactHeader ? <p className="mt-2xs">Puede haber textos en inglés.</p> : null}
            <FooterCoOrganizers coOrganizers={siteCoOrganizers({ event: eventConfig, features })} text={text} linkClass={FOOTER_LINK_CLASS} />
            <FooterContent blocks={footerContent} />
            <div className="grid gap-sm lg:grid-cols-2 lg:gap-lg">
            <FooterPageLinks items={footerPages} linkClass={FOOTER_LINK_CLASS} />
            <FooterLinkGroups
              label={nameOfFooterLinks(footerSection?.label, text)}
              groups={footerGroups}
              linkClass={FOOTER_LINK_CLASS}
            />
            </div>
            {operatorName || supportLinkShown ? (
              <p className="mt-sm">
                {operatorName ? text(`Operated by ${operatorName}`, `Operado por ${operatorName}`) : null}
                {operatorName && supportLinkShown ? ' · ' : null}
                {supportLinkShown && supportUrl === contact.route ? (
                  <Link to={supportUrl} className={FOOTER_LINK_CLASS}>
                    {text('Contact support', 'Contactar con soporte')}
                  </Link>
                ) : null}
                {supportLinkShown && supportUrl !== contact.route ? (
                  <a href={supportUrl} className={FOOTER_LINK_CLASS}>
                    {text('Contact support', 'Contactar con soporte')}
                  </a>
                ) : null}
              </p>
            ) : null}
            {/* An event that has recorded no social account renders no
                block, no heading, and no empty list. */}
            {socialLinks.length === 0 ? null : (
              <nav aria-label={text('Social accounts', 'Redes sociales')} className="mt-sm">
                <ul className="flex flex-wrap gap-x-md">
                  {/* Keyed on both halves: an event can record two accounts
                      that share a URL (one platform, two labels) or two
                      platforms pointing at one profile page, and either
                      would collide on a key made from one half alone. */}
                  {socialLinks.map((handle) => (
                    <li key={`${handle.platform}:${handle.url}`}>
                      {/* No target: a social account opens in the tab the
                          reader is already in, which is what a link off the
                          site is meant to do. rel="noreferrer" then withholds
                          the referrer, since there is no opener to sever. */}
                      <a href={handle.url} rel="noreferrer" className={FOOTER_LINK_CLASS}>
                        {handle.handle ? `${handle.platform} ${handle.handle}` : handle.platform}
                      </a>
                    </li>
                  ))}
                </ul>
              </nav>
            )}
            {features.feedbackInbox || canRequestChange || canSeeRequests || holdRequestLinks ? (
              <div className="mt-sm flex flex-wrap gap-x-md">
                {features.feedbackInbox ? (
                  <button
                    type="button"
                    className={FOOTER_LINK_CLASS}
                    onClick={() => setFeedbackOpen(true)}
                  >
                    {text('Share feedback', 'Enviar comentarios')}
                  </button>
                ) : null}
                {canRequestChange ? (
                  <button
                    type="button"
                    className={FOOTER_LINK_CLASS}
                    onClick={() => setChangeRequestOpen(true)}
                  >
                    {text('Request a change', 'Pedir un cambio')}
                  </button>
                ) : null}
                {/* The reader's own requests and their progress (issue #330). */}
                {canSeeRequests ? (
                  <Link to="/profile/change-requests" className={FOOTER_LINK_CLASS}>
                    {text('Your change requests', 'Tus solicitudes de cambio')}
                  </Link>
                ) : null}
                {holdRequestLinks ? (
                  <>
                    <span aria-hidden="true" className={`${FOOTER_LINK_CLASS} invisible`}>{text('Request a change', 'Pedir un cambio')}</span>
                    <span aria-hidden="true" className={`${FOOTER_LINK_CLASS} invisible`}>{text('Your change requests', 'Tus solicitudes de cambio')}</span>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </footer>
      {feedbackOpen ? (
        <ErrorBoundary appearance="inline" title={text('The feedback form could not open', 'No se pudo abrir el formulario de comentarios')}>
          <Suspense fallback={null}>
            <FeedbackModal onClose={() => setFeedbackOpen(false)} />
          </Suspense>
        </ErrorBoundary>
      ) : null}
      {changeRequestOpen && canRequestChange ? (
        <ErrorBoundary appearance="inline" title={text('The change request form could not open', 'No se pudo abrir el formulario para pedir un cambio')}>
          <Suspense fallback={null}>
            <ChangeRequestModal
              user={user}
              initialPage={pathname}
              onClose={() => setChangeRequestOpen(false)}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}
    </div>
  );
}
