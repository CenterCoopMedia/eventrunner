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

// These sections have dedicated renderers in Home, InfoCards, and
// FooterLinkGroups. Other sections use SectionBlocks and accept every type.
const HOME_SECTION_BLOCK_TYPES = Object.freeze({
  hero: Object.freeze(['text', 'cta', 'image']),
  info: Object.freeze(['fact', 'stat', 'list_item']),
  sponsors: Object.freeze(['text']),
  footer: Object.freeze(['link_group', 'richtext', 'image']),
});

function builtInSectionBlockTypes(page, section) {
  if (page?.id !== 'home' || page.systemPage !== true) return null;
  return Object.hasOwn(HOME_SECTION_BLOCK_TYPES, section?.id)
    ? HOME_SECTION_BLOCK_TYPES[section.id]
    : null;
}

/** Empty allowedBlocks means all types for sections with a generic renderer. */
function sectionBlockTypes(page, section, allTypes) {
  return builtInSectionBlockTypes(page, section) ?? allTypes;
}

// The built-in home hero draws one image as the lead picture beside its text
// (apps/web Home.jsx), not as a stacked item, so that image takes no place
// under the section's maxBlocks.
function hasLeadImageSlot(page, section) {
  return section?.id === 'hero' && builtInSectionBlockTypes(page, section) !== null;
}

/** @param {string[]} blockTypes @returns {number} blocks that use a place under maxBlocks */
function countedSectionBlocks(page, section, blockTypes) {
  const images = blockTypes.filter((type) => type === 'image').length;
  return blockTypes.length - (hasLeadImageSlot(page, section) && images > 0 ? 1 : 0);
}

/**
 * The block types a section holds, from each block's live and draft
 * revisions, for `sectionHasRoom`. A block's draft speaks for its type. In
 * the home hero, a published image whose draft changes type keeps the
 * picture place until that draft is published; other sections have no
 * picture place, so each block counts once.
 *
 * @param {Array<{ live?: object|null, draft?: object|null }>} blocks
 * @returns {string[]}
 */
function heldBlockTypes(blocks, page, section) {
  const types = blocks.map(({ live, draft }) => (draft ?? live)?.blockType);
  if (hasLeadImageSlot(page, section) && !types.includes('image')
    && blocks.some(({ live }) => live?.blockType === 'image')) types.push('image');
  return types;
}

/**
 * Whether a block of `newType` (omit it when the type is not chosen yet) can
 * join a section that holds `blockTypes`. The server and every admin control
 * that offers an addition ask this one rule. The home hero shows one picture
 * (Home.jsx draws the first image only), so it refuses a second image.
 * Other blocks the hero accepts but Home never draws, such as a third text
 * block, are #1571; the picture place does not change that rule here.
 */
function sectionHasRoom(page, section, blockTypes, newType) {
  if (newType === 'image' && blockTypes.includes('image') && hasLeadImageSlot(page, section)) return false;
  if (!Number.isFinite(section?.maxBlocks)) return true;
  if (newType !== undefined
    && countedSectionBlocks(page, section, [...blockTypes, newType]) === countedSectionBlocks(page, section, blockTypes)) {
    return true;
  }
  return countedSectionBlocks(page, section, blockTypes) < section.maxBlocks;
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

/** Revision of the stored content an editor opens, preferring the draft. */
function pageEditRevision(draft, live) {
  if (draft?.draftRevision) return draft.draftRevision;
  if (draft) {
    const updatedAt = draft.updatedAt;
    return JSON.stringify(['draft', updatedAt?.toMillis?.() ?? updatedAt ?? null, draft.basedOnRevision ?? null]);
  }
  return live ? `live:${live.revision ?? 0}` : null;
}

module.exports = {
  builtInSectionBlockTypes,
  sectionBlockTypes,
  sectionHasRoom,
  heldBlockTypes,
  pageHeading,
  pageFeatureGate,
  isPublicPage,
  isNavigationLink,
  navigationLinkUrl,
  pageEditRevision,
  isSectionShown,
  offSectionIds,
  sectionStates,
};
