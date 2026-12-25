// ContentProvider — runtime content overlay (ADR 0001, decision 4).
//
// First paint serves the committed snapshot (via the @generated alias);
// onSnapshot subscriptions to the published cms collections overlay it at
// runtime, so publishes take effect without a rebuild. readSource 'draft'
// points the subscriptions at the *_drafts sibling collections for admin
// preview; firestore.rules — not this prop — enforce who may read drafts
// (?preview=1 is convenience only, wired in App.jsx).
// publicSubscriptions.js selects streams by route. First-needed streams stay
// attached for this provider session; a source switch replaces every handle.
//
// Overlay semantics, per collection:
//   - cmsContent / cmsPages / cmsUpdates / cmsSchedule / cmsOrganizations / cmsTimeline:
//     any successful live result — including an empty array — replaces the
//     snapshot wholesale. The published set is the truth: once a listener has
//     actually reported in, an empty result means staff unpublished
//     everything and the public view must go empty too, not keep showing
//     stale demo content. Only the *absence* of a result yet (overlay still
//     null — no snapshot has arrived, e.g. a fresh unseeded project or a
//     still-connecting listener) or a listener error (fail soft:
//     rules-denied/offline reads must not blank the page) keeps the
//     snapshot / last-known live values.
//   - speakers_public: same wholesale-replace semantics, from its own
//     subscription (ADR 0001, decision 8). It is not under the publish model — no
//     `_drafts` sibling, no `visible` field — so it needs neither the
//     readSource switch nor the visibility clause; an unapproved speaker
//     simply has no document. Without this overlay the directory would sit
//     on the deploy-time snapshot forever, so a speaker added, edited, or
//     removed after the last build would never appear or disappear.
//   - cmsTimeline: the past editions the home page's History section lists
//     (issue #194). The snapshot module is timelineData.js, so the list is
//     drawn on first paint, and a published entry replaces it at runtime
//     like every collection above, so an entry published from the admin
//     appears without a rebuild.
//
// A collection that did not change after the build is not read at all
// (lib/contentVersions.js). Its overlay slot stays null and its name is in
// `current`: the snapshot is then the live answer.
//
// `loading` stays false for snapshot-first consumers. `isPending(stream)`
// says a route's live answer has not arrived yet, so a page whose snapshot
// lacks what it shows waits for Firestore instead of drawing an empty or
// not-found state first (useContentWait.jsx, #1958).
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { isStarterContent, publicContentDoc } from 'shared/seed';
import { withSettings } from 'shared/settingsContent';
import snapshotSiteContent from '@generated/siteContent.js';
import snapshotScheduleData from '@generated/scheduleData.js';
import snapshotOrganizationsData from '@generated/organizationsData.js';
import snapshotTimelineData from '@generated/timelineData.js';
import snapshotPages from '@generated/pagesData.js';
import { updatesData as snapshotUpdates } from '@generated/updatesData.js';
import { isPublicPage, offSectionIds } from 'shared/page';
import { streamAnswers, subscribeContentCollection, subscribeSpeakersPublic } from '../lib/contentSource.js';
import { IS_DEMO } from '../lib/demoMode.js';
import { readSpeakerSnapshot, subscribeSpeakerSnapshot } from '../lib/speakerSnapshot.js';
import { publicSubscriptionsForRoute, RUNTIME_COLLECTIONS } from '../lib/publicSubscriptions.js';

const ContentContext = createContext(null);

const EMPTY_OVERLAY = {
  cmsContent: null, cmsPages: null, cmsUpdates: null, cmsSchedule: null,
  cmsOrganizations: null, cmsTimeline: null, speakers: null, settled: [], current: [],
};

// The overlay slot a stream fills.
const overlayKey = (name) => (name === 'speakers_public' ? 'speakers' : name);

/** Whether a stream has its live answer: its documents, or word that the copy is current. */
const hasAnswer = (overlay, name) => overlay[overlayKey(name)] != null || overlay.current.includes(name);

// Firestore answers in document id order, and where a page does not sort (the
// schedule's format filters) or two orders tie, that order shows. The copy is
// put in the same order, so it reads as the live answer does. The demo has no
// live answer and keeps the order of its files.
const byId = (a, b) => (a < b ? -1 : 1);
const inLiveOrder = (docs) => (IS_DEMO ? docs : [...docs].sort((a, b) => byId(a.id, b.id)));
const copiedContent = Object.entries(snapshotSiteContent);
if (!IS_DEMO) copiedContent.sort(([a], [b]) => byId(a, b));
const copiedPages = inLiveOrder(snapshotPages);
const copiedUpdates = inLiveOrder(snapshotUpdates);
const copiedSchedule = inLiveOrder(snapshotScheduleData);
const copiedOrganizations = inLiveOrder(snapshotOrganizationsData);

const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);

// A block that still holds the seed's starter text is never drawn: a reader
// would otherwise see "[Replace] Venue name." on a client's site. The admin
// marks such a block as hidden until it is filled in. The home page's key
// facts ask for their section with starter text kept (`keepStarter`),
// because the seeded When fact is filled from the event's dates there
// (pages/Home.jsx), and that page checks each block again after that.
export function isDrawable(block, { keepStarter = false } = {}) {
  return Boolean(block) && block.visible !== false && (keepStarter || !isStarterContent(block));
}

// cmsOrganizations is written through the generic content endpoint
// (functions/src/cms/content.cjs), whose organization seam now checks each
// field's *type* at the save (functions/src/cms/organizations.cjs, issue
// #192). This drop stays as the second layer: a script, the console, or a
// document stored before that check can still hold e.g.
// `name: { unexpected: true }`, and Sponsors.jsx renders
// name/tier/description straight through as JSX children, so React would
// throw and blank the route the instant the listener fires. Guard at this
// overlay boundary: drop (not partially render) any doc whose renderable
// fields aren't one of the primitive types React can safely render as a
// child. This keeps the wholesale-replace semantics for every doc that
// *is* safe — one malformed doc doesn't fall back to the snapshot.
const ORG_RENDERABLE_FIELDS = ['name', 'tier', 'description'];

// The same guard for speakers_public. buildPublicSpeaker already coerces
// every one of these to a string on the way in (packages/shared/src/
// speaker.cjs), so this is defence in depth rather than the primary
// control — but the projection trigger fires on Admin SDK writes too, and
// the directory blanking for every visitor is too cheap a failure to leave
// to one layer.
const SPEAKER_RENDERABLE_FIELDS = ['displayName', 'jobTitle', 'organization', 'bio'];

function isSafeRenderableValue(value) {
  return (
    value == null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

function sanitizeOrganizationDocs(docs) {
  return docs.filter((doc) =>
    ORG_RENDERABLE_FIELDS.every((field) => isSafeRenderableValue(doc?.[field])),
  );
}

/** Renderable-safe speakers, ordered the way the directory reads them. */
function prepareSpeakerDocs(docs) {
  return docs
    .filter((doc) =>
      SPEAKER_RENDERABLE_FIELDS.every((field) => isSafeRenderableValue(doc?.[field])),
    )
    .slice()
    .sort(
      (a, b) =>
        String(a.displayName ?? '').localeCompare(String(b.displayName ?? '')) ||
        String(a.id).localeCompare(String(b.id)),
    );
}

// The past editions, as the History section lists them: oldest first, then
// by title and id. The content save checks each field
// (functions/src/cms/timeline.cjs); this drop guards what reaches the
// collection another way, so a script-written entry never blanks the home
// page. A hidden entry is dropped too, because the draft preview reads the
// unfiltered drafts.
export function prepareTimelineDocs(docs) {
  return docs
    .filter(
      (doc) =>
        Number.isInteger(doc?.year) &&
        doc.visible !== false &&
        typeof doc.title === 'string' &&
        doc.title.trim() !== '' &&
        (doc.description == null || typeof doc.description === 'string'),
    )
    .sort(
      (a, b) =>
        a.year - b.year ||
        a.title.localeCompare(b.title) ||
        String(a.id).localeCompare(String(b.id)),
    );
}

export function ContentProvider({ readSource = 'published', pathname, search = '', publicTools = IS_DEMO, languageNeedsSchedule = false, eventRunning = false, homeFigures = false, eventConfig, children }) {
  // One overlay slot per collection; null = no runtime result yet, so the
  // committed snapshot stands (fail-soft first paint).
  const [storedOverlay, setOverlay] = useState({ readSource, ...EMPTY_OVERLAY });
  const overlay = storedOverlay.readSource === readSource ? storedOverlay : EMPTY_OVERLAY;
  const [publicPagesConfirmed, setPublicPagesConfirmed] = useState(false);
  const [latestUpdatesPending, setLatestUpdatesPending] = useState(false);
  const snapshotSpeakers = useSyncExternalStore(subscribeSpeakerSnapshot, readSpeakerSnapshot, readSpeakerSnapshot);
  const sessionRef = useRef(null);
  const requestedRef = useRef(new Set());

  useEffect(() => {
    // Switching between published and draft re-subscribes from scratch;
    // stale overlay from the other source must not linger.
    setOverlay((previous) => previous.readSource === readSource
      ? previous : { readSource, ...EMPTY_OVERLAY });
    setPublicPagesConfirmed(false);
    const session = { active: true, subscriptions: new Map() };
    sessionRef.current = session;
    return () => {
      session.active = false;
      for (const unsubscribe of session.subscriptions.values()) {
        unsubscribe();
      }
    };
  }, [readSource]);

  const value = useMemo(() => {
    // cmsContent docs are keyed `<section>__<field>` — same shape as the
    // snapshot map, so the live set drops straight in.
    // != null, not `.length` — a live result has *arrived* the moment the
    // overlay slot is no longer null, and that includes an empty array
    // (staff unpublished the last doc). Only "no result yet" (still null)
    // falls back to the snapshot.
    // The listener hands over raw documents; the page gets the public shape
    // (shared/seed publicContentDoc), the same one the snapshot and the
    // public endpoint give: `seeded` states ownership by who published, so
    // an operator's edit wins on a deployment from before the CMS cleared
    // the flag, and the publisher's uid stays off the page.
    const storedContent =
      overlay.cmsContent != null
        ? overlay.cmsContent.map((doc) => [doc.id, publicContentDoc(doc)])
        : copiedContent;
    const siteContent = Object.fromEntries(storedContent.map(([id, block]) => [id, withSettings(block, eventConfig)]));
    // A switched-off section and its blocks are not part of the public site.
    // Live documents already hold its blocks (functions/src/cms/
    // sectionVisibility.cjs); a draft preview reads the editors' own copies,
    // so the blocks are dropped here too. publicContentDoc drops the section.
    const offSections = offSectionIds(overlay.cmsPages ?? []);
    const pages = (overlay.cmsPages != null ? overlay.cmsPages.map(publicContentDoc) : copiedPages)
      .slice()
      .sort(byOrder);
    const updates = (overlay.cmsUpdates ?? (readSource === 'published' ? copiedUpdates : []))
      .slice()
      .sort(byOrder);
    const scheduleData = overlay.cmsSchedule != null ? overlay.cmsSchedule : copiedSchedule;
    const organizationsData =
      overlay.cmsOrganizations != null
        ? sanitizeOrganizationDocs(overlay.cmsOrganizations)
        : copiedOrganizations;
    // Same != null rule as every other overlay: an empty live result is a
    // real answer (every speaker was removed or unapproved) and must empty
    // the directory; only "no result yet" or a listener error keeps the
    // committed snapshot. Routes that show speakers load the snapshot with
    // their page (lib/speakerSnapshot.js); elsewhere it is empty.
    const speakers = prepareSpeakerDocs(
      overlay.speakers != null ? overlay.speakers : snapshotSpeakers ?? [],
    );
    // Same != null rule: an empty live result empties the History list.
    const timeline = prepareTimelineDocs(
      overlay.cmsTimeline != null ? overlay.cmsTimeline : snapshotTimelineData,
    );
    const blocks = Object.values(siteContent).filter((block) => !offSections.has(block?.section));
    const pageHasTimelineBlock = (page) => blocks.some((block) => block?.blockType === 'timeline'
      && isDrawable(block) && page?.sections?.some((section) => section?.id === block.section));
    const live = ['cmsContent', 'cmsPages', 'cmsSchedule', 'cmsOrganizations', 'cmsTimeline', 'speakers_public']
      .some((name) => hasAnswer(overlay, name));

    const getBlock = (section, field) => {
      const block = offSections.has(section) ? null : siteContent[`${section}__${field}`] ?? null;
      // Draft preview reads unfiltered collections; hide what a publish
      // would hide. No hardcoded fallback text — event-neutrality (§5.3).
      return isDrawable(block) ? block : null;
    };

    const getSectionBlocks = (section, options) =>
      blocks
        .filter((block) => block.section === section && isDrawable(block, options)
          && (block.blockType !== 'timeline' || timeline.length > 0))
        .sort(byOrder);

    // THE DOCUMENT BEHIND A ROUTE THAT RENDERS ITSELF. A system route is
    // mounted by App.jsx and gated by its own feature flag; the page
    // document only describes it — the layout it renders under and the
    // sections an operator hung around it (SystemPage.jsx, Home.jsx,
    // Layout.jsx). This lookup answers "which document describes this
    // route", so it stays as forgiving as it has always been.
    const getPage = (idOrPath) =>
      pages.find(
        (page) =>
          (page.id === idOrPath || page.path === idOrPath) &&
          page.visible !== false,
      ) ?? null;

    // THE PAGE A READER'S URL RESOLVES TO, and the only lookup that decides
    // whether a stranger sees one. It asks `isPublicPage` — the same
    // predicate the header navigation (lib/siteNavigation.js), the sitemap
    // (scripts/lib/site-manifest.cjs), and the server's per-route metadata
    // (functions/src/public/og.cjs) ask — because a page missing from all
    // three of those and still opening on a typed address is those copies
    // disagreeing about who may see it.
    //
    // The difference that matters is `visible` absent. The old route lookup
    // read `visible !== false`, so a document written mid-save, written
    // straight into Firestore, or older than the field, was unlinked
    // everywhere and reachable anyway. `isPublicPage` reads `=== true`.
    //
    // `features` is the caller's because this provider does not read config
    // (ContentPage.jsx and its siblings already hold it): a system page is
    // gated on the flag its own route checks, and without the flags a
    // gated page reads as not public.
    const getPublicPage = (idOrPath, features) =>
      pages.find(
        (page) =>
          (page.id === idOrPath || page.path === idOrPath) && isPublicPage(page, features),
      ) ?? null;

    return {
      readSource,
      publicPagesConfirmed: readSource === 'published' && publicPagesConfirmed,
      source: live ? 'live' : 'snapshot',
      contentSource: hasAnswer(overlay, 'cmsContent') ? 'live' : 'snapshot',
      languageRecordsReady: hasAnswer(overlay, 'cmsPages') && hasAnswer(overlay, 'cmsContent')
        && (!languageNeedsSchedule || hasAnswer(overlay, 'cmsSchedule')),
      siteContent,
      pages,
      updates,
      scheduleData,
      speakers,
      organizationsData,
      timeline,
      pageHasTimelineBlock,
      getBlock,
      getSectionBlocks,
      getPage,
      getPublicPage,
    };
  }, [readSource, overlay, snapshotSpeakers, languageNeedsSchedule, publicPagesConfirmed, eventConfig]);

  // Subscribe as soon as the page has a Timeline block, even while it has
  // no entries to render. The placement comes from raw content, independently
  // of the filtering in getSectionBlocks.
  const page = value.getPage(pathname?.replace(/\/+$/, '') || '/');
  const pageNeedsTimeline = value.pageHasTimelineBlock(page);
  // The home page lists what is on now only while the event runs (#2379), and
  // its figures count the sessions and speakers (HomeFigures.jsx, #2055).
  const homeNeedsCounts = homeFigures && page?.id === 'home';
  const homeNeedsSchedule = homeNeedsCounts || (eventRunning && page?.id === 'home' && page.showNow === true);
  const pageCollections = useMemo(() => {
    const streams = publicSubscriptionsForRoute(pathname, search, publicTools);
    // The session's requested set keeps each stream once.
    if (languageNeedsSchedule || homeNeedsSchedule) streams.push('cmsSchedule');
    if (pageNeedsTimeline) streams.push('cmsTimeline');
    return streams.filter((name) => RUNTIME_COLLECTIONS.includes(name));
  }, [pathname, search, publicTools, languageNeedsSchedule, homeNeedsSchedule, pageNeedsTimeline]);
  // An old copy of the page waits for the schedule, which decides if the
  // figures are there. It does not wait for the speakers: their place is held,
  // so `liveDataReady` leaves them out.
  const neededCollections = useMemo(() => (homeNeedsCounts
    ? [...new Set([...pageCollections, 'speakers_public'])] : pageCollections), [pageCollections, homeNeedsCounts]);

  useEffect(() => {
    const session = sessionRef.current;
    function attach(name) {
      let active = true;
      const key = overlayKey(name);
      const onNext = (docs) => {
        if (active && session.active) setOverlay((prev) => ({ ...prev, [key]: docs }));
      };
      const onConfirmed = name === 'cmsPages' && readSource === 'published'
        ? (confirmed) => { if (active && session.active) setPublicPagesConfirmed(confirmed); }
        : undefined;
      const onSettled = () => {
        if (active && session.active) setOverlay((prev) => (
          prev.settled.includes(name) ? prev : { ...prev, settled: [...prev.settled, name] }
        ));
      };
      const onCurrent = () => {
        if (active && session.active) setOverlay((prev) => (
          prev.current.includes(name) ? prev : { ...prev, current: [...prev.current, name] }
        ));
      };
      const unsubscribe = name === 'speakers_public'
        ? subscribeSpeakersPublic(onNext, onSettled, onCurrent)
        : subscribeContentCollection(name, readSource, onNext, onConfirmed, onSettled, onCurrent);
      session.subscriptions.set(name, () => {
        active = false;
        unsubscribe?.();
      });
    }
    for (const name of neededCollections) requestedRef.current.add(name);
    // A source switch rebinds every stream already needed in this session.
    for (const name of requestedRef.current) {
      if (!session.subscriptions.has(name)) attach(name);
    }
    session.retry = (name) => {
      const unsubscribe = session.subscriptions.get(name);
      if (!session.active || !unsubscribe) return;
      unsubscribe();
      attach(name);
    };
    // Route changes only add streams. The source lifecycle owns cleanup.
  }, [readSource, neededCollections]);

  // A stream is pending while this route subscribes it, a live answer will
  // come, and none has arrived. A listener that stalls stays pending; the
  // page's wait offers retry(), which subscribes the stream again (#1405).
  const contextValue = useMemo(() => ({
    ...value,
    liveDataReady: !latestUpdatesPending
      && pageCollections.every((name) => !streamAnswers(name) || overlay.settled.includes(name)),
    setLatestUpdatesPending,
    isPending: (name) => neededCollections.includes(name) && streamAnswers(name)
      && !hasAnswer(overlay, name),
    retry: (name) => sessionRef.current.retry(name),
  }), [value, pageCollections, neededCollections, overlay, latestUpdatesPending]);

  return <ContentContext.Provider value={contextValue}>{children}</ContentContext.Provider>;
}

/** useContent() — the whole content context. */
export function useContent() {
  const ctx = useContext(ContentContext);
  if (!ctx) {
    throw new Error('useContent must be used inside <ContentProvider>.');
  }
  return ctx;
}

export default ContentContext;
