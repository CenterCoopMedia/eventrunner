// Generic content page for the catch-all route (issue #52):
// renders any visible non-system cmsPages document at its own root-level
// `path` (e.g. /scholarships), so a client adding a page is a CMS action,
// not a PR. This route matches whatever none of the system routes in
// App.jsx did, so a page match is resolved from the CURRENT URL, not a
// route param — there is exactly one lookup key, the stored `path`. System
// pages own dedicated routes matched before this catch-all ever runs, but
// the systemPage guard below stays as defense in depth. Anything that
// doesn't resolve to a visible, non-system page renders the same NotFound
// used by every other unknown URL — this route IS the site's 404 path.
//
// validatePageDoc (functions/src/cms/pages.cjs) refuses a NEW/edited page
// whose path starts with a reserved segment, but that guard only runs at
// save time — a doc written before issue #52 (e.g. the old /p/faq path) or
// one edited straight in Firestore can still sit in cmsPages with a
// reserved-looking path. So the router re-checks RESERVED_PATH_SEGMENTS
// itself, on both the requested URL and the matched doc's stored path, and
// 404s rather than trusting stored data to already be clean.
import { useEffect, useId, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { firstPathSegment, isReservedPathSegment } from 'shared/routing';
import { pageHeading } from 'shared/page';
import { WEB_VITALS_NOTICE } from 'shared/webVitals';
import { VENUE_MAP_PAGE_ID, VENUE_MAP_SECTION_ID, resolveVenueMap } from 'shared/venue';
import { usePublicContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePageSectionBlocks } from '../lib/usePageSectionBlocks.js';
import EmptyState from '../components/EmptyState.jsx';
import NotFound from './NotFound.jsx';
import VenueMap, { useVenueMapImage } from '../components/VenueMap.jsx';
import AreaMap, { openStreetMapCoordinates } from '../components/AreaMap.jsx';
import SectionBlocks from '../components/blocks/SectionBlocks.jsx';
import { sectionLayoutOf } from '../lib/pageLayout.js';
import { PullQuoteBudget } from '../components/blocks/pullQuoteBudget.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import { sectionNaming } from '../components/sectionNaming.jsx';
import LongReadOpening from '../components/editorial/LongReadOpening.jsx';
import SectionIndexNav from '../components/SectionIndexNav.jsx';
import { fragmentId, movesReader } from '../components/ScrollReset.jsx';
import SectionEditLink from '../components/SectionEditLink.jsx';
import { blockMatchesQuery } from '../lib/blockSearchText.js';
import { fieldVitalsEnabled } from '../lib/fieldVitals.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import { inputClass, primaryActionClass, quietActionClass } from '../components/controlClasses.js';
import { useRouteResult } from '../lib/routeResult.js';
import { useContentPending, useContentWait } from '../components/useContentWait.jsx';
import LoadingState from '../components/LoadingState.jsx';
import ContactForm from '../components/ContactForm.jsx';
import { CONTACT_PATH, contactInbox } from '../lib/contactRoute.js';

// Pages seeded from the §5.5 legal templates. While
// config/event.legal.reviewRequired is set, both carry a visible public
// notice: the templates are a starting point composed from the deployment
// configuration, and a reader must not mistake an unreviewed template for
// the operator's actual policy. The flag is cleared from admin Settings
// after the client's counsel signs off — it is never cleared by a script.
const LEGAL_PAGE_IDS = ['privacy', 'terms'];

// A section index on a long content page, and a keyword filter on a page of
// questions (issue #14, spec M7-14; issue #1498). The index is generic over
// every content page: it asks "is this page long enough to need a list of
// its sections". Three ways in:
//   - the page carries at least one faq_item block. An FAQ is a set of
//     independent questions a reader scans for one of, even at the seeded
//     size (two sections, two blocks) that the size rule below would
//     otherwise turn the index off for; or
//   - three or more populated sections; or
//   - two sections carrying a real amount of content between them.
// The keyword filter asks a narrower question: "is this page a list of
// separate entries a reader looks through for one". Only faq_item blocks
// make that true. The filter keeps or drops whole blocks, so on a prose page
// (a travel guide, an about page) it cuts paragraphs out of their context
// and gives the organizer a control they cannot turn off. A long prose page
// gets the section index alone.
const SECTION_INDEX_MIN_SECTIONS = 3;
const SECTION_INDEX_MIN_SECTIONS_WITH_BLOCKS = 2;
const SECTION_INDEX_MIN_BLOCKS = 8;

// How long a reader's keystrokes have to go quiet before the status region
// restates itself. The visible list narrows on every keystroke; the ANNOUNCED
// text does not, or a screen reader hears "3 of 12 items match" rebuilt on
// every letter typed.
const STATUS_SETTLE_MS = 300;
const AREA_MAP_SECTION_ID = 'travel_local';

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

/** The page's sections whose block list still has something matching `query`
 * (an empty query matches every block, so this is the identity map then).
 * A block matches on its own text OR its section's label, so a query for
 * "Venue" finds every block filed under a Venue section. */
function filterSections(sections, query, timeline) {
  const trimmed = query.trim().toLowerCase();
  return sections
    .map(({ section, blocks, map, areaMap }) => ({
      section,
      blocks: blocks.filter((block) =>
        blockMatchesQuery(block, query, { sectionLabel: section.label, timeline }),
      ),
      // The venue map is not a block and carries no block text, so the
      // filter cannot narrow INSIDE it. It survives on its section's label,
      // the same thing a block filed under that section already matches on —
      // and an empty query keeps it, which is what makes this the identity
      // map for a page whose only content is the map.
      map: map && (!trimmed || section.label.toLowerCase().includes(trimmed)) ? map : null,
      areaMap:
        areaMap && (!trimmed || section.label.toLowerCase().includes(trimmed))
          ? areaMap
          : null,
    }))
    .filter(({ blocks, map, areaMap }) => blocks.length > 0 || map || areaMap);
}

export default function ContentPage() {
  const { pathname, hash, key, state } = useLocation();
  const navigationType = useNavigationType();
  const uid = useId();
  const { getPublicPage, timeline } = usePublicContent();
  const { text } = usePublicLanguage();
  const { eventConfig, features } = useEventConfig();
  // Declared before the early return below so hook order stays fixed across
  // renders regardless of which page (or no page) this URL resolves to
  // (react-hooks/rules-of-hooks).
  const [query, setQuery] = useState('');
  const [settledQuery, setSettledQuery] = useState('');
  const filterInputRef = useRef(null);
  // One count per Back or Forward step, from the browser itself (below).
  const [historySteps, setHistorySteps] = useState(0);

  // App.jsx renders this component from one catch-all route with no
  // per-page key, so moving from one content page to another reuses this
  // same instance rather than remounting it — a filter typed on /faq must
  // not still be narrowing /travel a moment later.
  useEffect(() => {
    setQuery('');
    setSettledQuery('');
  }, [pathname]);

  // A move on this page to a section the keyword filter hides (Back to an
  // earlier contents link, a pasted #section link) shows the whole page
  // again, so the fragment has a target; ScrollReset waits for it to draw.
  // A move that keeps the reader in place, such as a language switch, keeps
  // the filter too. A pathname change already cleared it above.
  useEffect(() => {
    const id = fragmentId(hash);
    if (!id || !movesReader(state, navigationType, true) || document.getElementById(id)) return;
    setQuery('');
    setSettledQuery('');
    // Only a new navigation asks; its state and type are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // React Router commits each navigation in a transition, so a click quickly
  // followed by Back can fold into one commit that keeps the location key it
  // started from, and the effect above never runs: the reader is Back on a
  // section the filter hides, with nothing to land on. The browser still
  // reports each history step, so a step also asks, for the section the page
  // shows when it lands. A step is always a move of the reader's own.
  useEffect(() => {
    const step = () => setHistorySteps((count) => count + 1);
    window.addEventListener('popstate', step);
    return () => window.removeEventListener('popstate', step);
  }, []);
  useEffect(() => {
    const id = fragmentId(hash);
    if (historySteps === 0 || !id || document.getElementById(id)) return;
    setQuery('');
    setSettledQuery('');
    // Only a history step asks; the hash is read as the page shows it then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historySteps]);

  // The debounce for the status text specifically (see STATUS_SETTLE_MS
  // above) — the visible filteredSections below stays driven by the raw
  // query, so the list itself still narrows instantly.
  useEffect(() => {
    const id = setTimeout(() => setSettledQuery(query), STATUS_SETTLE_MS);
    return () => clearTimeout(id);
  }, [query]);

  // THE VENUE MAP IS NOT A BLOCK. It is a picture of the building plus the
  // rooms the schedule already points at, so it lives on config/event beside
  // the address (shared/venue.cjs) rather than being retyped into CMS
  // content. Resolved before the 404 checks below because the image hook has
  // to run on every render, whatever this route decides afterwards; the map
  // is null on all but one page anyway.
  const venueMap = resolveVenueMap(eventConfig);
  // An object path that will not resolve, or a picture the browser cannot
  // load, means there is no map — and this page is the one that must know,
  // because it draws the heading. A heading over nothing is the empty
  // section the page model exists to avoid.
  const venueMapImage = useVenueMapImage(venueMap);
  const map = venueMapImage ? venueMap : null;

  // The requested URL itself may be reserved territory (a stale /p/... link,
  // a guess at /signin/help) even before a page lookup happens.
  //
  // getPublicPage, not getPage: this is the lookup a READER's address goes
  // through, so it asks the one predicate the navigation, the sitemap, and
  // the server's link-card metadata ask (shared/page isPublicPage). A page
  // those three drop — including one whose `visible` field is merely absent
  // rather than false — must 404 here too, or hiding a page from every list
  // would still leave it open to anyone who knows the URL.
  const page = isReservedPathSegment(firstPathSegment(pathname))
    ? null
    : getPublicPage(pathname, features);

  // A non-system page whose STORED path starts with a reserved segment is
  // pre-#52 or hand-edited data, not something the current admin UI could
  // save today — treat it as unreachable rather than rendering it.
  const pageReserved =
    page && page.systemPage !== true && isReservedPathSegment(firstPathSegment(page.path));
  const getSectionBlocks = usePageSectionBlocks(page && !page.systemPage && !pageReserved ? page.sections ?? [] : [], features);

  // Called ahead of the early return below, unconditionally, as the rules
  // of hooks require. A page that does not resolve names nothing, which
  // leaves the event name standing alone.
  useDocumentTitle(!page || page.systemPage || pageReserved ? null : pageHeading(page));

  useRouteResult(Boolean(page) && !page.systemPage && !pageReserved);
  const waiting = useContentWait('cmsPages');
  const { pending: contentPending, onRetry: retryContent } = useContentPending('cmsContent');

  if (!page || page.systemPage || pageReserved) {
    return waiting ?? <NotFound />;
  }

  // Fail soft (§2.4): a runtime config/event doc can replace `legal`
  // wholesale with a partial object, so only an explicit `true` shows the
  // notice and a malformed doc simply shows the page.
  const showLegalNotice =
    LEGAL_PAGE_IDS.includes(page.id) && eventConfig?.legal?.reviewRequired === true;
  const areaMap = page.id === VENUE_MAP_PAGE_ID
    && openStreetMapCoordinates(eventConfig?.venue?.mapUrl)
    ? eventConfig.venue.mapUrl
    : null;

  // A PAGE POSITIONS THE MAP BY ASKING FOR IT. Stating a section with this
  // id is what puts the map at that point in the page — the seeded travel
  // page does, and so does any page an operator adds the section to, which
  // keeps the page a document and this route its renderer.
  const baseSections = (page.sections ?? [])
    .map((section) => ({
      section,
      blocks: getSectionBlocks(section.id),
      map: section.id === VENUE_MAP_SECTION_ID ? map : null,
      areaMap: section.id === AREA_MAP_SECTION_ID ? areaMap : null,
    }))
    // A section with nothing in it renders nothing, and a map is something.
    // A map section carries no blocks, so this is the one place that decides
    // it counts as populated — which is also what carries it into the
    // long-page gate and the section index below.
    .filter(({ blocks, map: sectionMap, areaMap: sectionAreaMap }) =>
      blocks.length > 0 || sectionMap || sectionAreaMap,
    );

  // The deployed privacy route supplies the approved text even when its
  // published content predates the seed. Keep any existing CMS copy.
  const missingPerformanceClauses = page.path === '/privacy' && fieldVitalsEnabled()
    ? Object.entries(WEB_VITALS_NOTICE).filter(([, clause]) =>
      !baseSections.some(({ blocks }) => blocks.some((block) =>
        block.blockType === 'richtext' && (block.value === `<p>${clause}</p>`
          || block.value === `<p>${clause} [Client legal review required]</p>`))))
    : [];

  // AND A PAGE THAT NEVER ASKED STILL GETS IT, at the end. A deployment
  // seeded before that section existed has a travel page without it, and
  // re-running init leaves an edited page alone — so an operator there would
  // upload a map, write the alt text, and publish nothing, with no way to
  // tell why. The section is how the map is POSITIONED; it is not what makes
  // the map exist. It is not a section, so it is not in baseSections: it
  // never reaches the long-page gate, the filter, or the section index.
  // A switched-off map section is not a missing one (shared/seed
  // publicContentDoc keeps its id in sectionsOff): no map at all then.
  // The contact form (#2099) closes the Contact page of an event that
  // configures an inbox for it. Like the map, it is not a section.
  const contactFormInbox = page.path === CONTACT_PATH ? contactInbox(eventConfig) : null;
  const trailingMap =
    map && page.id === VENUE_MAP_PAGE_ID
      && !(page.sections ?? []).some((section) => section.id === VENUE_MAP_SECTION_ID)
            && !(page.sectionsOff ?? []).includes(VENUE_MAP_SECTION_ID)
      ? map
      : null;

  const totalBlocks = baseSections.reduce((sum, { blocks }) => sum + blocks.length, 0);
  const hasFaqItem = baseSections.some(({ blocks }) =>
    blocks.some((block) => block.blockType === 'faq_item'),
  );

  // These are the ONLY things that gate the two features, and they read
  // baseSections (never the filtered list), so typing a query that thins the
  // result list can never make the filter box that produced it disappear.
  const isLongPage =
    hasFaqItem ||
    baseSections.length >= SECTION_INDEX_MIN_SECTIONS ||
    (baseSections.length >= SECTION_INDEX_MIN_SECTIONS_WITH_BLOCKS &&
      totalBlocks >= SECTION_INDEX_MIN_BLOCKS);

  // An empty query matches every block (blockMatchesQuery), so both of these
  // are safe to always compute — they equal baseSections when the field is
  // idle, filtered or not.
  const filteredSections = hasFaqItem
    ? filterSections(baseSections, query, timeline)
    : baseSections;
  const settledFilteredSections = hasFaqItem
    ? filterSections(baseSections, settledQuery, timeline)
    : baseSections;

  const trimmedQuery = query.trim();
  const settledTrimmedQuery = settledQuery.trim();
  // The stored template id, read directly: a page STATES the Long read
  // template or it does not, and pulling the template table (with its
  // editor copy) into the public bundle to say so would cost every reader
  // the words an operator reads.
  const isLongRead = page.template === 'long-read';
  // THE MAP COUNTS AS ONE. It is not a block, so counting blocks alone made
  // the live region announce "No items match" over a page that was, right
  // then, showing the plan the query had retained (filterSections keeps a
  // map on its section's label). The status has to describe what is on
  // screen, so the one thing on screen that is not a block is counted like
  // one — on both sides of the ratio, or "1 of 2" would be counting a match
  // the total never admitted to having.
  const countItems = (sections) =>
    sections.reduce(
      (sum, { blocks, map: sectionMap, areaMap: sectionAreaMap }) =>
        sum + blocks.length + (sectionMap ? 1 : 0) + (sectionAreaMap ? 1 : 0),
      0,
    );
  const totalItems = countItems(baseSections);
  const settledMatchedItems = countItems(settledFilteredSections);
  const resultsSummary = !settledTrimmedQuery
    ? ''
    : settledMatchedItems === 0
      ? text(`No items match “${settledTrimmedQuery}”.`, `No hay resultados para «${settledTrimmedQuery}».`)
      : text(`${settledMatchedItems} of ${totalItems} items match “${settledTrimmedQuery}”.`, `${settledMatchedItems} de ${totalItems} resultados para «${settledTrimmedQuery}».`);

  // The invisible heading's own section is left out of the index: a sighted
  // keyboard user who activates it would land on a heading with nothing to
  // see, which reads as a bug, not a jump.
  const indexSections = filteredSections
    .filter(({ section }) => !hasHiddenHeading(section, page))
    .map(({ section }) => ({ id: `section-${section.id}`, label: section.label, language: section.publicLanguage }));

  const clearFilterLabel = text('Clear filter', 'Quitar filtro');
  const clearFilter = () => {
    setQuery('');
    // Clear the settled status at once, the same way the pathname-change
    // effect above does — otherwise the debounce (STATUS_SETTLE_MS) leaves
    // the live region announcing the old, now-wrong count for 300ms after
    // the list itself has already gone back to showing everything.
    setSettledQuery('');
    filterInputRef.current?.focus();
  };

  return (
    // The page's one pull quote (expansion record §3.1) goes to the first
    // quote block in the page's section order; any later one is set plain.
    <PullQuoteBudget sections={page.sections ?? []} getSectionBlocks={getSectionBlocks}>
    <article>
      <h1 lang={page.publicLanguage} className="pb-lg font-heading text-h1 font-semibold text-text-primary">
        {pageHeading(page)}
      </h1>
      {showLegalNotice ? (
        <p
          role="note"
          className="mb-xl border-hairline border-warning/40 bg-warning/10 p-md font-data text-caption text-text-primary"
        >
          This page is an unreviewed template. It has not been reviewed by the
          organizer’s legal counsel and does not yet state their policy.
        </p>
      ) : null}
      {isLongPage ? (
        <div className="mb-xl">
          {hasFaqItem ? (
            <>
              <label
                htmlFor="content-page-filter"
                className="mb-2xs block font-data text-caption font-semibold text-text-primary"
              >
                {text('Filter by keyword', 'Filtrar por palabra clave')}
              </label>
              <input
                id="content-page-filter"
                ref={filterInputRef}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={text('Filter this page', 'Filtrar esta página')}
                className={inputClass}
              />
              {/* Always mounted — even idle and empty — so the region itself
                  never appears or disappears as a change to announce; only its
                  text does, and only once typing settles (STATUS_SETTLE_MS). */}
              <p role="status" className="mt-2xs text-caption text-text-secondary">
                {resultsSummary}
              </p>
              {/* Filtering to nothing already gets its own Clear filter action
                  inside the empty state below — a second one beside the input
                  would just be the same control said twice. */}
              {trimmedQuery && filteredSections.length > 0 ? (
                <button
                  type="button"
                  className={`${quietActionClass} mt-2xs`}
                  onClick={clearFilter}
                >
                  {clearFilterLabel}
                </button>
              ) : null}
            </>
          ) : null}
          <SectionIndexNav sections={indexSections} />
        </div>
      ) : null}
      {baseSections.length === 0 && !trailingMap && !contactFormInbox && missingPerformanceClauses.length === 0 && contentPending ? (
        <LoadingState pageLoad label={text('Loading this page…', 'Cargando…')} recover onRetry={retryContent} />
      ) : baseSections.length === 0 && !trailingMap && !contactFormInbox && missingPerformanceClauses.length === 0 ? (
        <EmptyState
          title="Nothing here yet"
          description="This page is published but has no visible content. Check back soon."
          action={
            <Link to="/" className={primaryActionClass}>
              Go to the home page
            </Link>
          }
        />
      ) : baseSections.length > 0 && filteredSections.length === 0 ? (
        <EmptyState
          title={text('Nothing matches that filter', 'El filtro no encontró resultados')}
          description={text(
            'Try a different word, or clear the filter to see the whole page.',
            'Prueba otra palabra o quita el filtro para ver toda la página.',
          )}
          action={
            <button type="button" className={primaryActionClass} onClick={clearFilter}>
              {clearFilterLabel}
            </button>
          }
        />
      ) : (
        <>
          {filteredSections.map(({ section, blocks, map: sectionMap, areaMap: sectionAreaMap }, index) => {
            const naming = sectionNaming({ id: `section-${section.id}`, title: section.label, lang: section.publicLanguage, hidden: hasHiddenHeading(section, page), blocks }, uid);
            return (
            <section
              key={section.id}
              {...naming.section}
              className={index === 0 ? undefined : 'mt-2xl'}
            >
              {naming.name}
              {/* A section whose label repeats the page title, whose id
                  marks it as an intro/header stand-in, or whose label an
                  organizer hid (hasHiddenHeading above) draws no heading;
                  sectionNaming names it instead (issue #2018). Data-driven,
                  never render position: a filter can put a different
                  section at index 0, and that section still needs its real,
                  visible heading. tabIndex={-1} lets the section index
                  (above) move focus here without pulling the heading into
                  the tab order (interface guidelines: Accessibility — only
                  tabindex 0 and -1). */}
              {naming.head ? (
                <SectionHead
                  level={2}
                  id={`section-${section.id}`}
                  title={section.label}
                  lang={section.publicLanguage}
                  tabIndex={-1}
                  action={<SectionEditLink pageId={page.id} sectionId={section.id} label={section.label} />}
                />
              ) : null}
              <div className={index === 0 ? undefined : 'mt-md'}>
                {/* The long read opening (expansion record §3.1): the first
                    block of the first section of a page that STATES the
                    Long read template takes the style's opening — a drop
                    cap, a standfirst-sized line, or nothing. Never inferred
                    from the layout values, and never on any later section,
                    even when a keyword filter leaves it first. */}
                <LongReadOpening active={isLongRead && section.id === baseSections[0]?.section.id}>
                  <SectionBlocks blocks={blocks} layout={sectionLayoutOf(section)} {...naming.blocks} />
                </LongReadOpening>
                {sectionAreaMap ? <AreaMap url={sectionAreaMap} /> : null}
                <VenueMap
                  map={sectionMap}
                  image={venueMapImage}
                  className={blocks.length > 0 ? 'mt-md' : undefined}
                />
                {/* A section with no visible head carries its edit link
                    (issue #198) after its content, never above it. */}
                {naming.head ? null : (
                  <SectionEditLink
                    pageId={page.id}
                    sectionId={section.id}
                    label={section.label}
                    className="mt-sm"
                  />
                )}
              </div>
            </section>
            );
          })}
          {trailingMap ? (
            // The same words the seeded section carries, because this is the
            // same device standing in the one place a page with no section
            // for it can put it.
            <section
              aria-labelledby={`section-${VENUE_MAP_SECTION_ID}`}
              className={filteredSections.length === 0 ? undefined : 'mt-2xl'}
            >
              <SectionHead
                level={2}
                id={`section-${VENUE_MAP_SECTION_ID}`}
                title="Venue map"
                tabIndex={-1}
              />
              <div className="mt-md">
                <VenueMap map={trailingMap} image={venueMapImage} />
              </div>
            </section>
          ) : null}
        </>
      )}
      {contactFormInbox ? (
        <section aria-labelledby="section-contact-form" className={baseSections.length === 0 ? undefined : 'mt-2xl'}>
          <SectionHead
            level={2}
            id="section-contact-form"
            title={text('Send a message', 'Envíe un mensaje')}
            tabIndex={-1}
          />
          <div className="mt-md">
            <ContactForm inbox={contactFormInbox} />
          </div>
        </section>
      ) : null}
      {missingPerformanceClauses.length > 0 ? (
        <section className="mt-2xl" lang="en" aria-labelledby="field-performance-privacy">
          <SectionHead level={2} id="field-performance-privacy" title="Field performance monitoring" />
          <div className="mt-md">
            <SectionBlocks blocks={missingPerformanceClauses.map(([id, clause]) => ({
              id, blockType: 'richtext', value: `<p>${clause}</p>`,
            }))} />
          </div>
        </section>
      ) : null}
    </article>
    </PullQuoteBudget>
  );
}
