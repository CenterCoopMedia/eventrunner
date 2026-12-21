// What a `cmsPages` document says about itself, read the same way in every
// runtime that reads one: the web app, the Cloud Functions, and the build
// scripts.
//
// A page document is read in places that have no import path between them —
// apps/web, functions/, and scripts/ — so every question asked of one has
// historically been answered two or three times over, in two or three
// slightly different ways. This module holds the answers more than one of
// them needs.

const { SYSTEM_PAGE_ROUTES, isCanonicalPagePath } = require('./routing.cjs');
const { httpsUrlHref } = require('./config/values.cjs');

/** A navigation link shares a page's ordering and publish state. */
function isNavigationLink(record) {
  return record != null && Object.hasOwn(record, 'url');
}

function navigationLinkUrl(value) {
  const url = typeof value === 'string' ? value.trim() : '';
  if (isCanonicalPagePath(url)) return url;
  const href = httpsUrlHref(url);
  if (!href) return '';
  const { username, password } = new URL(href);
  return username || password ? '' : href;
}

/** @param {unknown} v @returns {boolean} */
function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * The name a READER sees for a page: its `<h1>`, its browser tab, and the
 * title a link unfurler prints.
 *
 * `label` is the NAVIGATION name and it is deliberately short — a header
 * carrying "Frequently asked questions", "Code of conduct", and "Terms of
 * service" wraps to a second row on a phone and crowds the footer's page
 * list. `title` is the page's full name, set only where the short label
 * would read oddly as a heading. Most pages state no `title` at all, and
 * for those the label IS the heading: one name, written once.
 *
 * A SYSTEM PAGE NAMES ITSELF IN CODE, SO ITS DOCUMENT DOES NOT.
 *
 * A content page's `<h1>` is drawn from this function (ContentPage.jsx), so
 * a stored title moves the heading, the tab, and the link card together. A
 * system page's heading is not: Schedule.jsx writes "Schedule" into its own
 * `<h1>`, the home page draws its hero title, and no document reaches
 * either. Honouring a title there would rename the tab and the unfurled
 * card and leave the heading where it was — one page under two names, which
 * is the disagreement this module exists to prevent. So a system page is
 * headed by its `label`, the name its route was built to show, and the
 * editor no longer offers the field for one (AdminPageEditor.jsx). Documents
 * written while it did, or written straight into Firestore, still carry a
 * title; this is where that title stops.
 *
 * @param {unknown} page a cmsPages document
 * @returns {string} the heading, or '' when the page names itself nothing
 */
function pageHeading(page) {
  if (!page || typeof page !== 'object') return '';
  if (page.systemPage !== true && isNonEmptyString(page.title)) return page.title.trim();
  return isNonEmptyString(page.label) ? page.label.trim() : '';
}

/**
 * The `config/features` key a page's own route checks before it renders
 * anything, or null for a page no flag gates.
 *
 * Read off the page's ID, which is its identity: a system page's `path` is
 * a copy of a fact that lives in App.jsx and a copy can drift, while the
 * document id is the one thing about it nothing in the editor can change.
 *
 * @param {unknown} page a cmsPages document
 * @returns {string|null}
 */
function pageFeatureGate(page) {
  const id = page && typeof page === 'object' ? page.id : null;
  if (typeof id !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(SYSTEM_PAGE_ROUTES, id)) return null;
  return SYSTEM_PAGE_ROUTES[id].feature;
}

/**
 * Whether a page document is one the public site publishes: it is visible,
 * and whatever feature gates its route is on.
 *
 * ONE PREDICATE, BECAUSE THERE IS ONE QUESTION. Three surfaces answer it —
 * the header navigation (apps/web/src/lib/siteNavigation.js), the sitemap
 * and robots file (scripts/lib/site-manifest.cjs), and the per-route
 * metadata the server writes for a link unfurler (functions/src/public/
 * og.cjs) — and three copies of a rule are three chances to disagree about
 * which pages a stranger can see. A page listed in a sitemap but missing
 * from the navigation, or described in a card but 404ing when opened, is
 * that disagreement showing.
 *
 * TWO GATES, NOT ONE. `visible` is the editor's own answer and it covers
 * every page. A system page is gated again on the flag its route already
 * checks for itself, because the seed ships every system page visible while
 * `features.updates` is off by default — visibility alone would offer a
 * link to a route that renders "not available".
 *
 * `visible` IS READ STRICTLY `=== true`. A document with the field merely
 * absent — mid-write, hand-written straight into Firestore, or older than
 * the field — must not read as published. The server side of this runs on
 * the Admin SDK, which bypasses firestore.rules, so nothing else is
 * standing behind this check there.
 *
 * This is the whole public test for a page and nothing more. A surface with
 * a further question of its own asks it separately: the sitemap also drops
 * a route that renders a sign-in prompt to a signed-out visitor, and the
 * navigation also drops a page whose stored path could not become a link.
 *
 * @param {unknown} page a cmsPages document
 * @param {object|null|undefined} features config/features
 * @returns {boolean}
 */
function isPublicPage(page, features) {
  if (!page || typeof page !== 'object') return false;
  if (isNavigationLink(page)) return false;
  if (page.visible !== true) return false;
  const gate = pageFeatureGate(page);
  return gate === null || features?.[gate] === true;
}

/**
 * Whether visitors see a page section. An organizer can switch a section off
 * until it is ready; the section stays saved and editable in the admin.
 * Absent means on, so every section stored before the switch stays shown.
 */
function isSectionShown(section) {
  return section?.visible !== false;
}

/**
 * Section ids by state across a list of page documents. Blocks are keyed by
 * section id, and two pages can name the same section, so a section's
 * blocks are off only where no visible page shows that section.
 *
 * @returns {{ off: Set<string>, shown: Set<string> }}
 */
function sectionStates(pages) {
  const off = new Set();
  const shown = new Set();
  for (const page of pages ?? []) {
    // A hidden page shows its sections to no one, so it cannot keep a
    // shared section's blocks on. Its own sections are left as they are.
    const pageShown = page?.visible === true;
    for (const section of Array.isArray(page?.sections) ? page.sections : []) {
      if (!section?.id) continue;
      if (!isSectionShown(section)) off.add(section.id);
      else if (pageShown) shown.add(section.id);
    }
  }
  // Home renders its hero without a section record (apps/web Home.jsx), so
  // a visible Home shows it unless Home itself switches it off.
  const home = (pages ?? []).find((page) => page?.id === 'home');
  if (home?.visible === true) {
    const hero = Array.isArray(home.sections) ? home.sections.find((section) => section?.id === 'hero') : null;
    if (!hero || isSectionShown(hero)) shown.add('hero');
  }
  for (const id of shown) off.delete(id);
  return { off, shown };
}

/** Ids of the sections whose blocks are off the site: off on a page, shown on none. */
function offSectionIds(pages) {
  return sectionStates(pages).off;
}

/**
 * A section that stands in for the page's own title rather than presenting
 * real content of its own — data-driven, not "whichever section happens to
 * render first". A page's actual first section used to get this treatment
 * purely by position (`baseSections[0]`), which also hid a page's real
 * first content — recap's "Summary", or the city guide's "Places to eat"
 * once it has content — the moment that page shipped with no literal intro
 * section to occupy the slot instead.
 *
 * The two clauses below are read straight off how the seed itself names
 * this shape: every generic page that opens on a stand-in section either
 * gives it a label identical to the page's own (an admin could author this
 * by hand too) or ends its id in `_intro` (faq, conduct, contact, privacy,
 * terms, guidelines, city_guide) or `_header` (travel, whose header section
 * carries a "Page headline" block that restates the title in its own
 * content). A page with no such section — recap's `recap_summary`, any
 * custom page an operator builds — keeps its first section's heading
 * visible and in the index, same as every other section.
 *
 * A page can now name itself twice — a short `label` for the navigation
 * and a full `title` for the heading — so the first clause asks about
 * both. A section labelled "Code of conduct" repeats the conduct page's
 * heading whether or not that page's nav label still says so, and the
 * whole point of this rule is that a reader never meets the same words
 * twice in a row.
 */
function isTitleRepeatingSection(section, page) {
  return (
    section.label === page.label ||
    section.label === pageHeading(page) ||
    /_intro$/.test(section.id) ||
    /_header$/.test(section.id)
  );
}

/**
 * A section shows no visible heading when its label repeats the page's
 * title (above) or when an organizer chose to hide the label (issue #1461).
 * Either way the label stays as a screen-reader heading and leaves the
 * section index.
 */
function hasHiddenHeading(section, page) {
  return section.hideLabel === true || isTitleRepeatingSection(section, page);
}

/**
 * Pages seeded from the §5.5 legal templates. While
 * config/event.legal.reviewRequired is set, both carry a visible public
 * notice: the templates are a starting point composed from the deployment
 * configuration, and a reader must not mistake an unreviewed template for
 * the operator's actual policy. The flag is cleared from admin Settings
 * after the client's counsel signs off — it is never cleared by a script.
 */
const LEGAL_PAGE_IDS = ['privacy', 'terms'];

/**
 * Whether a page carries that notice. Fail soft (§2.4): a runtime
 * config/event doc can replace `legal` wholesale with a partial object, so
 * only an explicit `true` shows it.
 */
function needsLegalReview(page, event) {
  return LEGAL_PAGE_IDS.includes(page.id) && event?.legal?.reviewRequired === true;
}

module.exports = {
  pageHeading,
  pageFeatureGate,
  isPublicPage,
  isNavigationLink,
  navigationLinkUrl,
  isSectionShown,
  hasHiddenHeading,
  needsLegalReview,
  offSectionIds,
  sectionStates,
};
