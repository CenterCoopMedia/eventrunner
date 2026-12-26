// Page editor (issue #13 — "creating a Scholarships page via the admin CMS").
//
// Maps onto the cmsPages contract exactly (functions/src/cms/
// pages.cjs):
//   • Save draft      → cmsSavePage. NEVER writes the live doc — the draft
//                       revision goes to cmsPages_drafts with status 'dirty'.
//   • Save & publish   → cmsSavePage, then cmsPublish { collection:
//                       'cmsPages', docIds: [id] } — the revision copy that
//                       makes it public. Two calls because that is what the
//                       two-revision model is: editing and publishing are
//                       separate acts.
//   • Delete          → cmsDeletePage, refused server-side for system pages;
//                       the UI reflects the same rule rather than letting an
//                       operator hit a wall.
//
// Sections carry the block contract: `allowedBlocks` is a palette drawn from
// the BLOCK_TYPES registry, and `defaultBlocks` are the placeholders a new
// site is seeded with. Neither is edited here; both pass through a save.
import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AdminPendingSave, { isRefused, mayBeStored, useAdminSaveState } from '../components/AdminPendingSave.jsx';
import { createPortal, flushSync } from 'react-dom';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { DEFAULT_NAV_PLACEMENT, resolveNavPlacement } from 'shared/theme';
import { firstPathSegment, isCanonicalPagePath, isReservedPathSegment } from 'shared/routing';
import { generateSlug } from 'shared/slug';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { isReadOnlyDemo } from '../../lib/readOnlyDemo.js';
import { fieldLabel, useAdminApi } from '../adminApi.js';
import { contentError as describeContentError, isFieldRefusal } from '../contentError.js';
import FormErrorSummary from '../components/FormErrorSummary.jsx';
import { useFocusFirstError } from '../../lib/focusFirstError.js';
import { useDeletedRecord } from '../deletionUndo.jsx';
import RecordRecovery from '../components/RecordRecovery.jsx';
import { useAdminContent } from '../useAdminContent.js';
import { useAdminPages } from '../useAdminPages.js';
import SectionBlocks from '../components/SectionBlocks.jsx';
import SectionLayoutChoice from '../components/SectionLayoutChoice.jsx';
import PageLivePreview from '../components/PageLivePreview.jsx';
import AdminIcon from '../components/AdminIcon.jsx';
import './pageEditor.css';
import { featureLabel } from '../featureChoices.js';
import { pagePreviewContent } from '../pagePreviewContent.js';
import { withoutSwitchedOffLinks } from '../../lib/linkTargets.js';
import ContentContext, { prepareTimelineDocs } from '../../contexts/ContentContext.jsx';
import { readAdminPage, subscribeAdminCollection } from '../adminSource.js';
import { resolveDisplayVariant } from 'shared/builtInSpanish';
import { contentLanguages } from 'shared/contentLanguages';
import { buildNavItems } from '../../lib/siteNavigation.js';
import { pageSectionPath } from '../../lib/adminPaths.js';
import { VENUE_MAP_PAGE_ID, VENUE_MAP_SECTION_ID, resolveVenueMap } from 'shared/venue';
import { useVenueMapImage } from '../../components/VenueMap.jsx';
import { openStreetMapCoordinates } from '../../components/AreaMap.jsx';
import { isNavigationLink, isSectionShown, pageFeatureGate, pageHeading } from 'shared/page';
import { builtInSectionBlockTypes, pageEditRevision } from 'shared/pageEditing';
import { isStarterContent, publicContentDoc } from 'shared/seed';
import { assignPageIds, blankPage, blankSection, pageSnapshot, toEditablePage, toPagePayload } from '../pageDoc.js';
import { moveItem, nextStoredOrder } from '../reorder.js';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { useLocalDraft } from '../useLocalDraft.js';
import { UnsavedChangesDialog, UnsavedEditBadge } from '../components/UnsavedChanges.jsx';
import {
  PAGE_LAYOUT_DEFAULTS,
  PAGE_LAYOUT_VALUES,
  sectionsBySlot,
} from '../../lib/pageLayout.js';
import { NAV_PLACEMENT_LABELS } from '../../lib/themeRuntime.js';
import {
  PAGE_TEMPLATES,
  PAGE_TEMPLATE_IDS,
  templateLayout,
} from 'shared/pageTemplates';
import { summarizePublish } from '../publishResult.js';
import { savedStamp } from '../publishStamps.js';
import {
  CheckboxField,
  DestructiveConfirm,
  Notice,
  Panel,
  SaveStatus,
  SelectField,
  ServerErrorSummary,
  TextAreaField,
  TextField,
  dangerButtonClass,
  fieldHintClass,
  fieldLabelClass,
  linkButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import ContentTranslations from '../components/ContentTranslations.jsx';
import { OrderAnnouncement, ReorderControls, bindReorderDrop } from '../components/ReorderControls.jsx';
import { EditorActionFeedback } from '../components/ActionFeedback.jsx';
import AdminPageHeader, {
  AdminEmptyState,
  AdminLoadingState,
  RecordState,
} from '../components/adminChrome.jsx';
import BusyLabel from '../../components/BusyLabel.jsx';
import { EditHold } from '../editHold.jsx';
import { useShownWhenHeld } from '../editHoldContext.js';
import AdminIconControl from '../components/AdminIconControl.jsx';
import { useOpenedVersion } from '../openedVersion.js';

// THE OPERATOR PICKS A TASK, NOT A LAYOUT (this review).
//
// This panel used to be four selects — Header, Arrangement, Density,
// Navigation — one per variant in the internal layout system. That asks an
// operator to assemble a page out of design-system parts, in the design
// system's words, with no way of knowing which of the twelve combinations
// the house has an opinion about. It is the difference between "what shape
// is this page" (a question with an answer) and "what value should
// `arrangement` take" (a question about our code).
//
// So the main editor offers one control: which of six named tasks this page
// is. Picking one sets the whole bundle at once (shared/pageTemplates). The
// individual variants moved behind the Advanced disclosure below, where a
// page that genuinely needs to differ from its template can still say so —
// the same place AdminBranding.jsx keeps its raw token overrides. Nothing
// was taken away: every value the system has is still settable here, one at
// a time, by an operator who knows which one they want.
//
// NAVIGATION IS THE SITE'S ANSWER, WITH A PAGE-LEVEL EXCEPTION. Where the
// nav sits is set once for the whole site on the Branding tab
// (config/theme.navPlacement), because a shell that moves between pages
// stops being a shell. That is the default this control shows, by name, so
// an operator can see what the site says without leaving the page.
//
// A page may still overrule it, and it sits in Advanced because that is
// what it is: a deliberate exception for the one page that needs it, not a
// question every page has to answer. Setting it does NOT clear the
// template — nav is not one of the three values a template bundles, so a
// Long read with a rail beside it is still a Long read.

/** The value the template select shows for a page that named no task. */
const CUSTOM_TEMPLATE = 'custom';
// Survives edits and reordering without becoming part of the persisted payload.
const EDITOR_SECTION_KEY = Symbol('editor section');

const ADDRESS_START = 'Enter a web address that starts with /, such as /parking.';

function suggestedAddress(label) {
  const slug = generateSlug(label);
  if (!slug) return '';
  return `/${isReservedPathSegment(slug) ? `${slug}-page` : slug}`;
}

function addressError(path, systemPage) {
  if (typeof path !== 'string' || !path.startsWith('/')) return ADDRESS_START;
  if (!isCanonicalPagePath(path)) {
    if (path.includes('//')) return 'Use one slash at a time in the web address.';
    if (path.endsWith('/')) return 'Remove the slash at the end of the web address.';
    return 'Use lowercase letters, numbers and hyphens in the web address, such as /parking-guide.';
  }
  if (systemPage) return null;
  if (path === '/') return '/ is the home page. Choose another address, such as /parking.';
  const segment = firstPathSegment(path);
  if (isReservedPathSegment(segment)) {
    const example = segment === 'pitch' ? '/pitch-a-session' : `/${segment}-page`;
    return `/${segment} is used by the system. Choose another address, such as ${example}.`;
  }
  return null;
}

/**
 * What the page itself refuses before a save: the label and the address,
 * both at once (#2551). An address drawn from an empty label is not named
 * twice: a label fixes it.
 */
function pageFormErrors(page, address) {
  const errors = [];
  const labelMissing = !String(page.label ?? '').trim();
  if (labelMissing) errors.push({ field: 'label', message: 'Enter a navigation label.' });
  const invalidAddress = labelMissing && page.path == null ? null : addressError(address, page.systemPage);
  if (invalidAddress) errors.push({ field: 'path', message: invalidAddress });
  return errors;
}

function pageSaveError(error, path, systemPage) {
  const fieldErrors = (error?.fieldErrors ?? []).filter(({ field }) => field).map(({ field, message }) => {
    if (field !== 'path') return { field, message: `Check ${fieldLabel(field).toLowerCase()} and try again.` };
    if (systemPage) return { field, message: 'This built-in page has a fixed web address. Contact support for help.' };
    return {
      field,
      message: message.includes(' is already used by page ')
        ? `Another page already uses ${path}. Choose a different web address.`
        : addressError(path, false) ?? 'Choose a different web address and try again.',
    };
  });
  return {
    ...describeContentError(error, { fallback: 'The page could not be saved. Keep it open and contact support for help.' }),
    code: error?.code,
    fieldErrors,
  };
}

function pagePublishError(error) {
  const fallback = error?.queueId
    ? 'Publishing could not finish. Choose Resume publish to continue.'
    : 'Check Recent publishes for the result before trying again.';
  return { ...describeContentError(error, { fallback }), code: error?.code };
}

/** Plain words for the layout variants (design brief §6.1, §8.5). */
const LAYOUT_LABELS = Object.freeze({
  header: 'Header',
  arrangement: 'Arrangement',
  density: 'Density',
});

const LAYOUT_HINTS = Object.freeze({
  header: 'Every page carries a nameplate. Compact makes it smaller; it never turns off.',
  arrangement: 'How this page lays its items out.',
  density: 'How much space sits between things on this page.',
});

/** The three variants a template bundles, in editor order. */
const EDITABLE_LAYOUT_KEYS = Object.freeze(['header', 'arrangement', 'density']);

/**
 * The value the navigation control shows for a page that states none: it
 * takes whatever the site is set to. Empty string rather than a word,
 * because "follow the site" is the ABSENCE of a page-level value, and the
 * change handler deletes the key rather than writing a fourth enum member
 * the validator would have to learn.
 */
const SITE_NAV_PLACEMENT = '';


/** One word per enum value, so a select never reads like a field name. */
const LAYOUT_VALUE_LABELS = Object.freeze({
  nameplate: 'Full nameplate',
  'nameplate-compact': 'Compact nameplate',
  grid: 'Grid',
  list: 'List',
  tight: 'Tight',
  comfortable: 'Comfortable',
  loose: 'Loose',
});

// WHERE A SECTION GOES, SAID IN TERMS OF THE PAGE (this review).
//
// A hybrid page has a built-in feature — the schedule, the speaker
// directory — and a section is inserted before it or after it. That is two
// choices, and the operator is choosing an INSERTION POINT, so the words
// name the feature they are relative to.
//
// "Above", "main", and "below" were never the operator's words. They are
// the storage keys, and they stay the storage keys: `main` and `below` both
// render after the feature (`below` after every `main`), and a section
// stored as `below` before this change keeps that value and that position
// unless the operator moves the control. Which is why the value shown for a
// section is derived rather than passed straight through — see slotValue.
const SLOT_CHOICES = Object.freeze([
  { value: 'above', label: 'Before the main feature' },
  { value: 'main', label: 'After the main feature' },
]);

/**
 * Which of the two insertion points a stored slot reads as. `below` is a
 * third stored position with no third name: it renders after the feature,
 * so that is what the control says about it.
 */
function slotValue(slot) {
  return slot === 'above' ? 'above' : 'main';
}

// The section the area map draws in on the travel page (ContentPage).
const AREA_MAP_SECTION_ID = 'travel_local';

// A block opens in the outline pane, beside the same preview (redesign slice
// A2): the block routes render this editor with `block`.
const AdminContentBlockEditor = lazy(() => import('./AdminContentBlockEditor.jsx'));

export default function AdminPageEditor({ mode, block = null }) {
  const { user } = useAuth();
  const { pageId } = useParams();
  const { key, state } = useLocation();
  const editorKey = JSON.stringify([user?.uid, mode === 'create' ? key : state?.createdPageKey ?? pageId]);
  // Preserve the editor and its hold through the first save's route replacement.
  const [created, setCreated] = useState({ editorKey: null, id: null });
  const heldId = mode === 'edit' ? pageId : created.editorKey === editorKey ? created.id : null;
  // One hold for the page and its blocks, so moving between them keeps it.
  return (
    <EditHold holdKey={heldId ? `cmsPages/${heldId}` : null}>
      <PageEditor key={editorKey} mode={mode} block={block} onCreated={(id) => setCreated({ editorKey, id })} />
    </EditHold>
  );
}

function PageEditor({ mode, block, onCreated }) {
  const { pageId, sectionId: blockSectionId } = useParams();
  const { key, pathname, search, state } = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const call = useAdminApi();
  const reportDeleted = useDeletedRecord();
  const { rows, ready, error: listenerError, findRow } = useAdminPages({ includeNavigationLinks: mode === 'create' });
  const { rows: contentRows, ready: contentReady, error: contentError, lastServerRead: contentServerRead, stale: contentStale } = useAdminContent();
  const { theme, eventConfig, features } = useEventConfig();
  const [page, setPage] = useState(() => blankPage());
  const address = page.path ?? suggestedAddress(page.label);
  // The count staff see is the content the section holds (both revisions of
  // one block are one block), not its seed list.
  // What the public page draws for a section once this page is published:
  // its published blocks (publishing the page does not publish content
  // drafts), in order, without hidden blocks or starter text the public
  // site leaves out.
  // A cta or link_group that leads to a section that is off, or to a page
  // that is not public, is dropped first, as the public page does
  // (lib/linkTargets.js), so the columns split the blocks the reader gets.
  // Targets are the published pages: publishing this page does not publish
  // the page a link leads to.
  // The language a reader meets first: a site that opens in Spanish draws
  // its approved Spanish copy (PublicLanguageRuntime), so the preview does.
  const opensInSpanish = contentLanguages(eventConfig).default === 'es';
  const inPublicLanguage = (record, kind) => (opensInSpanish && record
    ? resolveDisplayVariant(record, kind, 'es', eventConfig).value
    : record);
  // The published timeline entries, from the timeline collection itself:
  // the page's content provider may be showing drafts (?preview=1).
  // The published timeline only (cmsTimeline, not its drafts), visible
  // entries as the public query asks for. A listener failure stays stated
  // until a fresh snapshot arrives, and a cache-only snapshot (offline)
  // clears the timeline until the server confirms it again, so a stale
  // timeline is never shown as current.
  const [liveTimeline, setLiveTimeline] = useState(null);
  const [timelineError, setTimelineError] = useState(null);
  useEffect(() => subscribeAdminCollection('cmsTimeline', (docs, metadata) => {
    if (metadata?.fromCache) {
      setLiveTimeline(null);
      return;
    }
    setLiveTimeline(docs);
    setTimelineError(null);
  }, setTimelineError), []);
  const publishedTimeline = useMemo(
    () => prepareTimelineDocs((liveTimeline ?? []).filter((doc) => doc?.visible === true)),
    [liveTimeline],
  );
  // Only a section that holds a published, visible timeline block waits for it.
  const holdsTimeline = (section) => contentRows.some((row) => row.live?.section === section.id
    && row.live.blockType === 'timeline' && row.live.visible !== false);
  // The preview draws that published timeline too, whatever the page's own
  // content provider is showing.
  const contentContext = useContext(ContentContext);
  const previewContent = useMemo(
    () => (contentContext ? { ...contentContext, timeline: publishedTimeline } : null),
    [contentContext, publishedTimeline],
  );
  // The whole-page preview (#1451) beside the outline: this form as it
  // stands, unsaved, with each block's newest saved draft. It draws only at
  // an address the page could save under.
  const hasPreview = !isNavigationLink(page);
  const canPreviewPage = Boolean(previewContent) && contentReady && hasPreview
    && !addressError(address, page.systemPage);
  // The open block's form as it stands, drawn in the preview before a save.
  const [openBlockDraft, setOpenBlockDraft] = useState(null);
  const previewRows = useMemo(() => {
    if (!block || !openBlockDraft) return contentRows;
    const id = `${openBlockDraft.section}__${openBlockDraft.field}`;
    const found = contentRows.some((entry) => entry.id === id);
    return found
      ? contentRows.map((entry) => (entry.id === id ? { ...entry, current: openBlockDraft } : entry))
      : [...contentRows, { id, current: openBlockDraft }];
  }, [block, openBlockDraft, contentRows]);
  const pagePreview = useMemo(
    () => (canPreviewPage
      ? pagePreviewContent(previewContent, { page, path: address, contentRows: previewRows })
      : null),
    [canPreviewPage, previewContent, page, address, previewRows],
  );
  // What the preview cannot show as visitors will, said above the frame.
  const pagePreviewNotes = [];
  const previewGate = pageFeatureGate(page);
  if (previewGate && features?.[previewGate] !== true) {
    pagePreviewNotes.push(`${featureLabel(previewGate)} is switched off, so visitors cannot open this page. The preview shows it as if the feature were on.`);
  }
  // Home's History section draws the timeline even without a timeline block.
  const previewHasTimeline = page.id === 'home' || contentRows.some((row) => row.current?.blockType === 'timeline'
    && (page.sections ?? []).some((section) => section.id && section.id === row.current.section));
  // Words only while the timeline has never loaded, so an empty timeline is
  // not taken for the published one. A read that fails after a good
  // snapshot keeps those entries and shows no text: nothing about our own
  // background reads blocks or alarms the person (Joe's ruling for the
  // redesign, relayed by the coordinator on Dec. 2 and 3, 2026). The
  // listener reports the failure once to the console and retries.
  if (previewHasTimeline && liveTimeline === null) {
    pagePreviewNotes.push('The timeline is still loading. Its entries appear here when it loads.');
  }
  // The pages a link can lead to once this page is published: the
  // published pages, with this page as it is being edited in place of its
  // published record (a new path or visibility counts).
  const linkTargetPages = () => {
    if (!ready) return null;
    const own = rows.find((row) => row.live?.id === page.id)?.live ?? {};
    return [
      ...rows.map((row) => row.live).filter((live) => live && live.id !== page.id),
      { ...own, id: page.id, path: address, visible: page.visible },
    ];
  };
  const sectionPreviewBlocks = (section) => withoutSwitchedOffLinks(
    contentRows
      // The public shape first (shared/seed publicContentDoc), as the site's
      // content provider does, so starter text is judged the same way; then
      // the reader's language, as PublicLanguageRuntime projects it after.
      .map((row) => (row.live ? publicContentDoc(row.live) : null))
      .filter((block) => block?.section === section.id && block.visible !== false && !isStarterContent(block))
      // A timeline block draws only once the timeline has a published entry.
      .filter((block) => block.blockType !== 'timeline' || publishedTimeline.length > 0)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((block) => inPublicLanguage(block, 'block')),
    features,
    linkTargetPages(),
  );
  // The section that takes the Long read opening on the public page
  // (ContentPage): the first section with something in it, on a custom page
  // that states the Long read template. A map section counts only when its
  // map draws, as it does there.
  // The editor loads the venue map picture out of sight, so a picture that
  // fails takes its section out of the count, as it does on the page.
  const venueMapImage = useVenueMapImage(resolveVenueMap(eventConfig));
  const venueMapShown = Boolean(venueMapImage);
  const areaMapShown = Boolean(openStreetMapCoordinates(eventConfig?.venue?.mapUrl));
  // Whether the public page draws a map in this section (ContentPage, for
  // custom pages only).
  const sectionHasMap = (current, section) => !current.systemPage && (
    (section.id === VENUE_MAP_SECTION_ID && venueMapShown)
    || (section.id === AREA_MAP_SECTION_ID && current.id === VENUE_MAP_PAGE_ID && areaMapShown));
  const sectionHasContent = (current, section) => sectionPreviewBlocks(section).length > 0
    || sectionHasMap(current, section);
  // The first section the page draws; it takes no gap above its blocks.
  const firstShownSection = (current) => (current.sections ?? [])
    .find((section) => sectionHasContent(current, section))?.id ?? null;
  const longReadSection = (current) => (current.systemPage || current.template !== 'long-read'
    ? null
    : firstShownSection(current));
  const sectionBlockCount = (section) => {
    if (!contentReady) return contentError ? '' : 'Counting blocks…';
    const count = contentRows.filter((row) => row.current?.section === section.id).length;
    const blocks = `${count} ${count === 1 ? 'block' : 'blocks'}`;
    return isSectionShown(section) ? blocks : `Off, not on the site · ${blocks}`;
  };
  // What the site is set to, so the "follow the site" option can say what
  // following it means instead of sending the operator to another tab to
  // find out.
  const siteNavPlacement = resolveNavPlacement(theme) ?? DEFAULT_NAV_PLACEMENT;

  // The page's sections in the order the public page reads them, with their
  // blocks, for the one pull quote a page may draw (blocks/pullQuoteBudget):
  // a system page reads its slots above, main, below (SystemPage); a custom
  // page reads its stored order (ContentPage).
  // A switched-off section is not on the public page, so it takes no part.
  const visitorPage = { ...page, sections: (page.sections ?? []).filter(isSectionShown) };
  const slots = sectionsBySlot(visitorPage.sections);
  const quoteBudget = {
    sections: page.systemPage ? [...slots.above, ...slots.main, ...slots.below] : visitorPage.sections,
    getSectionBlocks: (id) => sectionPreviewBlocks({ id }),
  };
  const longReadSectionId = longReadSection(visitorPage);
  const firstShownSectionId = firstShownSection(visitorPage);
  // ContentPage hides a heading that repeats the page title, after the
  // reader's language is applied to both. Any page hides the heading of a
  // section whose label the organizer hid (issue #1461).
  const shownPage = inPublicLanguage(page, 'page');
  const headingHidden = (section) => {
    if (section.hideLabel === true) return true;
    const shown = inPublicLanguage(section, 'section') ?? section;
    return !page.systemPage && (shown.label === shownPage?.label
      || shown.label === pageHeading(shownPage)
      || /_intro$/.test(section.id) || /_header$/.test(section.id));
  };
  // Layout draws the side navigation rail only when the site has public
  // pages to list, so the preview reserves it only then too.
  const publicNavShown = buildNavItems(
    ready ? rows.map((row) => (row.live ? publicContentDoc(row.live) : null)).filter(Boolean) : [],
    features,
  ).length > 0;
  const [savedSnapshot, setSavedSnapshot] = useState(() => (
    mode === 'create' ? pageSnapshot(blankPage()) : null
  ));
  const [error, setError] = useState(null);
  const [errorTitle, setErrorTitle] = useState(undefined);
  const { action: busy, set: setBusy, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(null);
  const [status, setStatus] = useState('');
  // Set once a create has landed, so the form switches to editing that
  // document instead of trying to create it again.
  const [savedId, setSavedId] = useState(null);
  // A refused id gives a new page another one, so a second create after a lost answer could make a second page.
  const held = mode === 'create' && savedId === null && unconfirmedSave;
  const [expectedRevision, setExpectedRevision] = useState(null);
  // The page a save sent when its answer was lost. The stored draft may be this one.
  const lostPage = useRef(null);
  // The individual layout variants, behind their own disclosure. Closed by
  // default: the template above is the answer for almost every page.
  const [layoutChosen, setLayoutOpen] = useState(false);
  const layoutOpen = useShownWhenHeld(layoutChosen);
  // Sections and their settings show open to someone who does not hold the page.
  const shownToReader = useShownWhenHeld(false);
  const [spoken, setSpoken] = useState('');
  // Set when a publish fails part-way: the queue row the retry must resume.
  const [resumeQueueId, setResumeQueueId] = useState(null);
  const errorRef = useRef(null);
  const formRef = useRef(null);
  const unsaved = savedSnapshot !== null && pageSnapshot(page) !== savedSnapshot;
  // Each section's block list reports an unsaved order or a running inline
  // edit, so one leave guard covers the page and its blocks.
  const [blockEdits, setBlockEdits] = useState({});
  const reportBlockEdit = useCallback((sectionId, state) => setBlockEdits((current) => (
    current[sectionId]?.dirty === state.dirty && current[sectionId]?.busy === state.busy
      ? current
      : { ...current, [sectionId]: state }
  )), []);
  const blocksDirty = Object.values(blockEdits).some((state) => state.dirty);
  const blocksBusy = Object.values(blockEdits).some((state) => state.busy);
  const leaveGuard = useUnsavedNavigation(unsaved || blocksDirty || blocksBusy, { blocked: busy !== null || blocksBusy });
  // A link to one section (?section=) opens it and scrolls to it once.
  const [searchParams] = useSearchParams();
  const requestedSectionId = searchParams.get('section');
  const scrolledSectionRef = useRef(null);
  // Load the stored revision once; later listener updates (e.g. the echo of
  // our own save) must not clobber whatever is being typed.
  const loadedIdRef = useRef(null);
  const nextSectionKey = useRef(0);
  const pendingItemFocus = useRef(null);
  // Ids the server refused on create. The listener may not have them yet.
  const rejectedPageIds = useRef(new Set());

  const row = mode === 'edit' ? findRow(pageId) : null;
  // A section holds blocks only once a save has stored it. Ids are assigned
  // before the server answers, so a refused save leaves ids here that no
  // stored revision has; those sections get no block list.
  const storedRow = findRow(savedId ?? pageId);
  const version = useOpenedVersion(storedRow);
  const { open: openVersion } = version;
  const revisionConflict = error?.code === 'page-revision-conflict';
  const storedSections = new Map((storedRow?.current?.sections ?? []).map((section) => [section.id, section]));
  const localDraft = useLocalDraft({
    accountId: user?.uid,
    docPath: `cmsPages/${savedId ?? pageId ?? 'new'}`,
    version: expectedRevision ?? 'new',
    baseline: savedSnapshot,
    value: pageSnapshot(page),
    dirty: unsaved,
    enabled: !isReadOnlyDemo(eventConfig) && (mode === 'create' || loadedIdRef.current === pageId),
  });

  const loadPage = useCallback(({ id, draft, live }) => {
    loadedIdRef.current = id;
    lostPage.current = null;
    const editable = toEditablePage(draft ?? live);
    setExpectedRevision(pageEditRevision(draft, live));
    openVersion({ draft, live });
    editable.sections = editable.sections.map((section) => ({ ...section, [EDITOR_SECTION_KEY]: nextSectionKey.current++ }));
    setPage(editable);
    setSavedSnapshot(pageSnapshot(editable));
  }, [openVersion]);

  useEffect(() => {
    if (mode === 'edit' && ready && row && loadedIdRef.current !== pageId) loadPage(row);
    if (row && row.id === savedId) setSavedId(null);
  }, [mode, pageId, ready, row, loadPage, savedId]);

  useEffect(() => {
    if (!requestedSectionId || scrolledSectionRef.current === requestedSectionId) return;
    const node = [...(formRef.current?.querySelectorAll('[data-section-id]') ?? [])]
      .find((candidate) => candidate.dataset.sectionId === requestedSectionId);
    if (!node) return;
    scrolledSectionRef.current = requestedSectionId;
    node.scrollIntoView?.({ block: 'start' });
  }, [requestedSectionId, page.sections]);

  useFocusFirstError(formRef, error, {
    fallback: errorRef,
    toField: Boolean(error?.fieldErrors?.some(({ field }) => field === 'path' || field === 'label')),
  });

  useEffect(() => {
    const form = formRef.current;
    if (!form) return undefined;
    if (leaveGuard.pending) form.setAttribute('inert', '');
    else form.removeAttribute('inert');
    return () => form.removeAttribute('inert');
  }, [leaveGuard.pending]);

  // Refused saves since the last one sent. The label and the address are
  // checked again as they change until then, and each refusal moves the
  // focus to the first refused field.
  const [attempt, setAttempt] = useState(0);
  useFocusFirstError(formRef, attempt);
  const fieldErrors = useMemo(() => {
    const map = new Map();
    for (const segment of [...(attempt > 0 ? pageFormErrors(page, address) : []), ...(error?.fieldErrors ?? [])]) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [attempt, page, address, error]);
  const errorFor = (field) => fieldErrors.get(field);

  // The outline (redesign slice A1). Which sections are open, which one is
  // selected (it is marked in the preview), and whether each open section
  // shows its structure settings. Keys are the editor's section keys, so a
  // reorder keeps them with their section.
  const [openSections, setOpenSections] = useState(() => new Set());
  const [openSectionSettings, setOpenSectionSettings] = useState(() => new Set());
  const [selectedSectionKey, setSelectedSectionKey] = useState(null);
  // Changes when the outline selects a section, so the preview scrolls to it.
  const [previewRevealRequest, setPreviewRevealRequest] = useState(0);
  const [pageSettingsChosen, setPageSettingsOpen] = useState(mode === 'create');
  const pageSettingsOpen = useShownWhenHeld(pageSettingsChosen);
  // Phones show one pane at a time: the outline or the preview.
  const [pane, setPane] = useState('edit');
  // Synchronous, so a summary link can focus a field in the edit pane at once.
  const showEditPane = () => flushSync(() => setPane('edit'));
  // A summary link also opens what holds its field: the page settings, the
  // advanced layout, a section, or its settings.
  const revealField = (control) => flushSync(() => {
    setPane('edit');
    if (control?.closest('#admin-page-settings-content')) setPageSettingsOpen(true);
    if (control?.closest('#admin-page-layout-advanced')) setLayoutOpen(true);
    const row = control?.closest('[data-editor-section]');
    const key = row && page.sections.map((section) => section[EDITOR_SECTION_KEY]).find((candidate) => String(candidate) === row.dataset.editorSection);
    if (key === undefined || key === null) return;
    setOpenSections((current) => new Set([...current, key]));
    if (control.closest('.admin-page-outline__settings')) setOpenSectionSettings((current) => new Set([...current, key]));
  });
  // Leaving a block for the outline (a section picked in the preview) shows
  // the outline, where that section opens.
  const [shownBlock, setShownBlock] = useState(block);
  if (shownBlock !== block) {
    setShownBlock(block);
    if (!block) setPane('edit');
  }
  // A link to one section (?section=) opens and selects it in the render
  // that first has it, so anything inside it (a deleted block's Undo) can
  // take focus as it mounts.
  const requestedKey = requestedSectionId
    ? page.sections.find((section) => section.id === requestedSectionId)?.[EDITOR_SECTION_KEY]
    : undefined;
  const [revealedRequest, setRevealedRequest] = useState(null);
  const requestToken = requestedKey === undefined ? null : `${requestedSectionId}:${requestedKey}`;
  if (requestToken !== null && requestToken !== revealedRequest) {
    setRevealedRequest(requestToken);
    setOpenSections((current) => new Set([...current, requestedKey]));
    setSelectedSectionKey(requestedKey);
    setPreviewRevealRequest((count) => count + 1);
  }
  // A save error opens what holds the refused fields, in the same render
  // that brings the error, so no frame shows the error with its field shut
  // and focusFirstError can reach the field.
  const [revealedError, setRevealedError] = useState(null);
  if (error !== revealedError) {
    setRevealedError(error);
    const fields = [...fieldErrors.keys()];
    const refused = (page.sections ?? [])
      .filter((_, index) => fields.some((field) => field.startsWith(`sections[${index}].`)))
      .map((section) => section[EDITOR_SECTION_KEY]);
    if (refused.length > 0) {
      setOpenSections((current) => new Set([...current, ...refused]));
      setOpenSectionSettings((current) => new Set([...current, ...refused]));
    }
    if (fields.some((field) => !field.startsWith('sections['))) setPageSettingsOpen(true);
    // A phone may be showing the preview: the refused field is in the outline.
    if (fields.length > 0) setPane('edit');
  }

  useEffect(() => {
    if ([...fieldErrors.keys()].some((field) => field.startsWith('layout.'))) setLayoutOpen(true);
  }, [fieldErrors]);

  useEffect(() => {
    const request = pendingItemFocus.current;
    if (!request) return;
    pendingItemFocus.current = null;
    const section = formRef.current?.querySelector(`[data-editor-section="${request.sectionKey}"]`);
    const target = request.kind === 'section-toggle'
      ? section?.querySelector('.admin-page-outline__toggle')
      : section?.querySelector('input:not([readonly]), select');
    (target ?? formRef.current?.querySelector('[data-add-section]'))?.focus();
  }, [page.sections]);

  if (mode === 'edit' && ready && !row && savedId !== pageId) {
    return (
      <AdminEmptyState
        title="No such page"
        description="That page id has neither a published nor a draft revision."
        action={
          <Link to=".." relative="path" className={primaryButtonClass}>
            Back to pages
          </Link>
        }
      />
    );
  }

  if (mode === 'create' && (!ready || !contentReady)) {
    if (listenerError || contentError) {
      return (
        <Notice
          tone="caution"
          message="We could not load pages and content. A new page waits until both have loaded, so its id cannot replace an existing page or reuse a section that still has content."
        />
      );
    }
    return <AdminLoadingState recover label="Loading page…" />;
  }

  if (mode === 'edit' && loadedIdRef.current !== pageId) {
    if (!ready && listenerError) {
      return (
        <Notice
          tone="caution"
          message="We could not load this page and its saved draft. The editor opens when both have loaded, so a save cannot replace a draft it has not read. We are trying again."
        />
      );
    }
    return <AdminLoadingState recover label="Loading page…" />;
  }

  const update = (patch) => setPage((current) => ({ ...current, ...patch }));
  const updateSection = (index, patch) =>
    setPage((current) => ({
      ...current,
      sections: current.sections.map((section, i) =>
        i === index ? { ...section, ...patch } : section,
      ),
    }));
  function addSection() {
    const key = nextSectionKey.current++;
    pendingItemFocus.current = { kind: 'section', sectionKey: key };
    setOpenSections((current) => new Set([...current, key]));
    setSelectedSectionKey(key);
    update({ sections: [...page.sections, { ...blankSection(), [EDITOR_SECTION_KEY]: key }] });
  }

  function toggleSection(key) {
    const opening = !openSections.has(key);
    setOpenSections((current) => {
      const next = new Set(current);
      if (opening) next.add(key);
      else next.delete(key);
      return next;
    });
    if (opening) {
      setSelectedSectionKey(key);
      setPreviewRevealRequest((count) => count + 1);
    }
  }

  function toggleSectionSettings(key) {
    setOpenSectionSettings((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // A click on a section in the preview opens it here and brings it into view.
  function selectFromPreview(previewId) {
    const index = page.sections.findIndex((section, at) => (section.id || `preview:${at + 1}`) === previewId);
    if (index === -1) return;
    const key = page.sections[index][EDITOR_SECTION_KEY];
    setOpenSections((current) => new Set([...current, key]));
    setSelectedSectionKey(key);
    setPane('edit');
    requestAnimationFrame(() => {
      const row = formRef.current?.querySelector(`[data-editor-section="${key}"]`);
      row?.scrollIntoView?.({ block: 'nearest', behavior: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      row?.querySelector('.admin-page-outline__toggle')?.focus({ preventScroll: true });
    });
  }

  function removeSection(index) {
    const next = page.sections.filter((_, at) => at !== index);
    pendingItemFocus.current = { kind: 'section-toggle', sectionKey: next[Math.min(index, next.length - 1)]?.[EDITOR_SECTION_KEY] };
    update({ sections: next });
  }

  function moveSections(from, to) {
    const next = moveItem(page.sections, from, to);
    if (next === page.sections) return false;
    const label = page.sections[from]?.label || `Section ${from + 1}`;
    update({ sections: next });
    setSpoken(`${label} moved to position ${to + 1} of ${page.sections.length}`);
    return true;
  }

  async function save({ publish }) {
    if (busy !== null || held || localDraft.recovery || revisionConflict) return;
    setStatus('');
    // The page's own list replaces the server's list of fields. A notice of
    // what was stored stays, with its Resume publish.
    if (pageFormErrors(page, address).length > 0) {
      if (isFieldRefusal(error) && !errorTitle) setError(null);
      setPageSettingsOpen(true);
      setPane('edit');
      setAttempt((count) => count + 1);
      return;
    }
    setAttempt(0);
    setError(null);
    setErrorTitle(undefined);
    setResumeQueueId(null);
    const creating = mode === 'create' && savedId === null;
    if (creating && (!ready || !contentReady)) {
      setError({
        message: 'Wait until pages and content have loaded before saving a new page.',
      });
      return;
    }
    const pageIds = new Set(rejectedPageIds.current);
    const sectionIds = new Set();
    for (const candidate of rows ?? []) {
      if (candidate?.id) pageIds.add(candidate.id);
      for (const section of candidate.current?.sections ?? []) {
        if (section?.id) sectionIds.add(section.id);
      }
    }
    for (const content of contentRows ?? []) {
      for (const revision of [content?.current, content?.live, content?.draft]) {
        if (typeof revision?.section === 'string' && revision.section) sectionIds.add(revision.section);
      }
    }
    const beforeAssignment = pageSnapshot(page);
    let assigned = assignPageIds(page, { pageIds, sectionIds });
    if (creating) assigned = { ...assigned, order: nextStoredOrder(rows) };
    if (pageSnapshot(assigned) !== pageSnapshot(page)) setPage(assigned);
    const savedPage = { ...assigned, path: address };
    const payload = toPagePayload(savedPage);
    if (!beginSave(publish ? 'publish' : 'draft')) return;
    let stage = 'save';
    try {
      // A save that already ran with its answer lost is reported, not
      // reloaded, so the form stays and nothing is published (#1790).
      let revision = expectedRevision;
      if (lostPage.current && JSON.stringify(lostPage.current) !== JSON.stringify(payload)) {
        // Sent again, the lost save answers with the revision it is stored as.
        const again = await call('cmsSavePage', { page: lostPage.current, expectedRevision }, { alreadyDone: 'report' })
          .catch((err) => { if (!isRefused(err)) throw err; });
        lostPage.current = null;
        revision = again?.revision ?? expectedRevision;
        setExpectedRevision(revision);
      }
      const saved = await call('cmsSavePage', { page: payload, expectedRevision: revision, ...(creating ? { create: true } : {}) }, { alreadyDone: creating ? 'unconfirmed' : 'report' });
      lostPage.current = null;
      setExpectedRevision(saved.revision);
      version.saved(saved.savedAt);
      // The next session keeps newer typing under the assigned document id.
      // Stop the old new-page session before its cleanup can write it back.
      if (creating) {
        localDraft.discard();
        setPage((current) => current.path === null ? { ...current, path: address } : current);
        setSavedId(payload.id);
        onCreated(payload.id);
      } else localDraft.saved(pageSnapshot(savedPage), beforeAssignment);
      loadedIdRef.current = payload.id;
      setSavedSnapshot(pageSnapshot(savedPage));
      if (creating) {
        navigate(`/admin/pages/${encodeURIComponent(payload.id)}${search}`, {
          replace: true, state: { keepScroll: true, createdPageKey: key },
        });
      }
      if (!publish) {
        setStatus('Draft saved. It is not public until you publish.');
        return;
      }
      // Separate call by design: cmsSavePage only ever writes the draft
      // revision; the live doc is cmsPublish's to write (ADR 0001, decision 4).
      stage = 'publish';
      const response = await call('cmsPublish', {
        collection: 'cmsPages',
        docIds: [payload.id],
        reviewedAt: savedStamp('cmsPages', payload.id, saved),
      }, { alreadyDone: 'unconfirmed' });
      reportPublish(response, [payload.id]);
    } catch (err) {
      if (stage === 'save' && !creating) {
        if (mayBeStored(err)) lostPage.current ??= payload;
        else if (isRefused(err)) lostPage.current = null;
      }
      if (captureUnconfirmed(err)) return;
      if (stage === 'publish') setErrorTitle('The draft was saved. Check the publish result');
      if (creating && stage === 'save' && err?.code === 'already-exists') {
        rejectedPageIds.current.add(payload.id);
        setPage((current) => ({ ...current, id: '' }));
        setError({
          message: 'Another page was created at the same time. Save again to keep your page.',
        });
        return;
      }
      if (stage === 'save' && err?.code === 'page-revision-conflict') {
        setError({
          code: err.code,
          message: 'A teammate saved a newer version of this page. Your edits are still here. Copy anything you want to keep before loading the newer version.',
        });
        return;
      }
      setError(stage === 'publish' ? pagePublishError(err) : pageSaveError(err, address, page.systemPage));
      if (err?.code === 'unauthenticated') localDraft.flush();
      // A part-way publish failure carries the queue row to resume from.
      if (err?.queueId) setResumeQueueId(err.queueId);
    } finally {
      setBusy(null);
    }
  }

  async function loadNewerPage() {
    setBusy('reload');
    setStatus('');
    try {
      const latest = await readAdminPage(savedId ?? pageId);
      if (!latest || isNavigationLink(latest.draft ?? latest.live)) {
        setStatus('This page is no longer available. Your edits are still here.');
        return;
      }
      localDraft.discard();
      loadPage(latest);
      setError(null);
      setStatus('Newer version loaded.');
    } catch {
      setStatus('The newer version could not be loaded. Your edits are still here. Try again.');
    } finally {
      setBusy(null);
    }
  }

  /** cmsPublish answers 200 even when it skipped what you asked for. */
  function reportPublish(response, requestedIds) {
    const verdict = summarizePublish(response, 'cmsPages', requestedIds);
    if (!verdict.ok) throw Object.assign(new Error(verdict.message), { contentPublishResult: true });
    version.published();
    setStatus(verdict.message);
  }

  /**
   * Resume a publish that failed part-way. Passing { queueId } is what makes
   * the re-run skip the chunks that already committed instead of publishing
   * them a second time (functions/src/cms/publish.cjs).
   */
  async function resumePublish() {
    setBusy('publish');
    setError(null);
    setErrorTitle('The draft was saved. Check the publish result');
    setStatus('');
    try {
      const response = await call('cmsPublish', { queueId: resumeQueueId }, { alreadyDone: 'unconfirmed' });
      setResumeQueueId(null);
      reportPublish(response, [savedId ?? page.id]);
    } catch (err) {
      setError(pagePublishError(err));
      if (err?.queueId) setResumeQueueId(err.queueId);
    } finally {
      setBusy(null);
    }
  }

  async function remove(expected) {
    setBusy('delete');
    setError(null);
    setErrorTitle(undefined);
    try {
      const deleted = await call('cmsDeletePage', { id: page.id, expected });
      localDraft.discard();
      reportDeleted({ ...deleted, collection: 'cmsPages', docId: page.id, editorPath: `/admin/pages/${encodeURIComponent(page.id)}` }, '/admin/pages');
    } catch (err) {
      setErrorTitle('The page could not be deleted');
      setError({
        ...describeContentError(err, { fallback: 'Keep this page open and contact support for help.' }),
        // Offers Load newer version, as a refused save does.
        code: err?.code === 'stale-confirmation' ? 'page-revision-conflict' : err?.code,
      });
      setBusy(null);
    }
  }

  // The editor stays mounted across its own block routes, so a discard puts
  // the stored page back before the guard lets the person leave.
  function discardPageEdits() {
    localDraft.discard();
    if (row) loadPage(row);
    leaveGuard.discard();
  }

  // In block mode a section in the preview is a link to it in the outline.
  function previewSectionHref(previewId) {
    const section = page.sections.find((entry, at) => (entry.id || `preview:${at + 1}`) === previewId);
    return section?.id ? pageSectionPath(page.id, section.id) : null;
  }

  const isSystemPage = page.systemPage === true;
  const pathHelp = isSystemPage
    ? 'This built-in page has a fixed web address.'
    : 'The page’s web address, such as /scholarships.';
  const pathError = errorFor('path');
  // The server refused the address alone: the field says so by itself.
  const addressOnlyError = Boolean(error?.fieldErrors?.length === 1 && error.fieldErrors[0].field === 'path');
  // "Existing" = a document the server has already written: an edited page,
  // or one this form just created.
  const isExisting = mode === 'edit' || savedId !== null;
  // The selected section in the preview's ids (pagePreviewContent).
  const selectedIndex = page.sections.findIndex((section) => section[EDITOR_SECTION_KEY] === selectedSectionKey);
  const selectedPreviewId = selectedIndex === -1
    ? null
    : page.sections[selectedIndex].id || `preview:${selectedIndex + 1}`;

  const paneSwitch = hasPreview ? (
      <div className="admin-page-panes" role="group" aria-label="Show">
        {[['edit', 'Edit'], ['preview', 'Preview']].map(([value, word]) => (
          <button
            key={value}
            type="button"
            className="admin-page-panes__choice"
            aria-pressed={pane === value}
            onClick={() => setPane(value)}
          >
            {word}
          </button>
        ))}
      </div>
    ) : null;
  const previewPane = hasPreview ? (
      <div className="admin-page-workspace__preview">
        {pagePreview ? (
          <PageLivePreview
            content={pagePreview}
            featureGate={previewGate}
            notes={pagePreviewNotes}
            path={address}
            label={page.label}
            sections={page.sections.map((section, index) => ({
              id: section.id || `preview:${index + 1}`,
              label: section.label,
              builtIn: Boolean(builtInSectionBlockTypes(page, section)),
            }))}
            selectedId={block ? blockSectionId : selectedPreviewId}
            revealRequest={previewRevealRequest}
            onSelect={selectFromPreview}
            hrefFor={block ? previewSectionHref : undefined}
          />
        ) : (
          <div className="admin-page-preview admin-page-preview--waiting">
            <h2 className="admin-page-preview__title">Preview</h2>
            <p className="admin-page-preview__note">
              {/* A failed content read stays "Loading" while its listener
                  retries: no notice about our own background reads in the
                  editor or preview (Joe, Dec. 2, 2026). */}
              {addressError(address, page.systemPage)
                ? 'The preview appears once the page has a web address that starts with /, such as /parking. Set it in Page settings.'
                : 'Loading the preview…'}
            </p>
          </div>
        )}
      </div>
    ) : null;

  // A block is open: the outline pane holds its editor, and the preview
  // stays beside it. A section picked in the preview is a link back to the
  // outline, so the block editor's leave guard asks before unsaved block
  // text goes.
  if (block) {
    return (
      <>
        {leaveGuard.pending ? createPortal(
          <UnsavedChangesDialog
            onStay={leaveGuard.stay}
            onDiscard={discardPageEdits}
            canDiscard={leaveGuard.canDiscard}
          />,
          document.body,
        ) : null}
        <Suspense fallback={<AdminLoadingState recover label="Loading the block…" />}>
          <AdminContentBlockEditor
            key={block === 'create' ? key : state?.createdBlockKey ?? pathname}
            mode={block}
            workspace={{ paneSwitch, preview: previewPane, pane, onDraftChange: setOpenBlockDraft, onShowEdit: showEditPane }}
          />
        </Suspense>
      </>
    );
  }

  return (
    <form
      ref={formRef}
      className="admin-page-editor flex flex-col gap-md"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save({ publish: false });
      }}
    >
      {venueMapImage && !page.systemPage && (page.sections ?? []).some((section) => section.id === VENUE_MAP_SECTION_ID) ? (
        <img key={venueMapImage.attempt} src={venueMapImage.src} onError={venueMapImage.onError} alt="" hidden />
      ) : null}
      <AdminPageHeader description="Save a draft to keep your changes. Publish to show them on the site."
        title={mode === 'create' ? 'New page' : page.label || 'Page'}
        recentTitle={row?.current?.label}
        state={(
          <>
            {row ? <RecordState state={row.state} /> : null}
            {unsaved ? <UnsavedEditBadge /> : null}
          </>
        )}
        identifiers={address || null}
        description="Save a draft to keep your changes. Publish to show them on the site."
        feedback={!pathError && (status || error) ? <EditorActionFeedback unsaved={unsaved} status={status} error={error} errorTitle={errorTitle} /> : null}
        actions={
          <>
            <Link to=".." relative="path" className={linkButtonClass}>
              Back to pages
            </Link>
            <button type="submit" className={secondaryButtonClass} disabled={held || busy !== null || Boolean(localDraft.recovery) || revisionConflict} aria-busy={busy === 'draft' || undefined}>
              <BusyLabel busy={busy === 'draft'} pending="Saving the page draft…">Save draft</BusyLabel>
            </button>
            <button
              type="button"
              className={primaryButtonClass}
              disabled={held || busy !== null || Boolean(localDraft.recovery) || revisionConflict}
              aria-busy={busy === 'publish' || undefined}
              onClick={() => save({ publish: true })}
            >
              <BusyLabel busy={busy === 'publish'} pending="Publishing the page…">Save and publish</BusyLabel>
            </button>
          </>
        }
      />

      <AdminPendingSave busy={busy === 'draft' || busy === 'publish'} to={mode === 'create' ? '/admin/pages' : '.'} unconfirmed={unconfirmedSave} offline={offline} startOver={held ? 'reload this page' : undefined} />
      {!addressOnlyError ? <ServerErrorSummary error={error} errorRef={errorRef} title={errorTitle} formRef={attempt > 0 ? undefined : formRef} onReveal={revealField} /> : null}
      <FormErrorSummary formRef={formRef} active={attempt > 0} onReveal={revealField} />
      {/* Beside the error that names it, above both panes, so a phone
          showing the preview still has the way to finish the publish. */}
      {resumeQueueId ? (
        <div>
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={busy !== null}
            onClick={resumePublish}
          >
            <BusyLabel busy={busy === 'publish'} pending="Resuming the publish…">Resume publish</BusyLabel>
          </button>
        </div>
      ) : null}
      {revisionConflict ? (
        <div>
          <button type="button" className={secondaryButtonClass} disabled={busy !== null} onClick={loadNewerPage}>
            <BusyLabel busy={busy === 'reload'} pending="Loading the newer version…">Load newer version</BusyLabel>
          </button>
          {status ? <SaveStatus message={status} /> : null}
        </div>
      ) : null}
      {error?.code === 'unauthenticated' && unsaved ? (
        <Notice tone="caution" message={localDraft.kept
          ? 'Your text is kept on this browser. Sign in again, return to this page, and choose Restore.'
          : 'A local copy could not be confirmed. Copy your text before signing in again.'}>
          <button type="button" className={linkButtonClass} onClick={() => {
            localDraft.flush();
            navigate('/signin', { state: { from: `/admin/pages/${savedId ?? pageId ?? 'new'}` } });
          }}>Sign in again</button>
        </Notice>
      ) : null}
      {localDraft.recovery ? (
        <Panel title="Unsaved text found on this browser">
          <p>{localDraft.recovery.baseline !== savedSnapshot
            ? 'This page changed since this copy was kept. Restoring replaces the editor with the older copy; review it before saving.'
            : 'Restore your unsaved text, or discard this local copy and use the saved page.'}</p>
          <div className="flex flex-wrap gap-sm">
            <button type="button" className={primaryButtonClass} onClick={() => {
              try {
                const value = localDraft.restore();
                if (value === null) return;
                const copy = JSON.parse(value);
                const restored = toEditablePage(copy);
                if (!isExisting && copy.path === null) restored.path = null;
                restored.sections = restored.sections.map((section) => ({ ...section, [EDITOR_SECTION_KEY]: nextSectionKey.current++ }));
                setPage(restored);
              } catch {
                localDraft.discard();
                setError({ message: 'This local copy could not be read. The saved page has not changed.' });
              }
            }}>Restore</button>
            <button type="button" className={secondaryButtonClass} onClick={localDraft.discard}>Discard local copy</button>
          </div>
        </Panel>
      ) : null}
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog
          onStay={leaveGuard.stay}
          onDiscard={discardPageEdits}
          canDiscard={leaveGuard.canDiscard}
        />,
        document.body,
      ) : null}

      {paneSwitch}
      <div className="admin-page-workspace" data-pane={pane} data-preview={hasPreview || undefined}>
      <div className="admin-page-workspace__edit">
      <fieldset disabled={Boolean(localDraft.recovery)} className="min-w-0 border-0 p-0 flex flex-col gap-md">
      <section className="admin-page-outline" aria-labelledby="admin-page-outline-title">
        <div className="admin-page-outline__head">
          <h2 id="admin-page-outline-title" className="admin-page-outline__title">Sections</h2>
          <button
            type="button"
            className={secondaryButtonClass}
            data-add-section=""
            onClick={addSection}
          >
            Add section
          </button>
        </div>
        <OrderAnnouncement message={spoken} />
        {page.sections.length === 0 ? (
          <p className="admin-page-outline__empty">
            No sections yet. A page with no sections renders nothing.
          </p>
        ) : (
          <ol className="admin-page-outline__list">
            {page.sections.map((section, sectionIndex) => {
              const at = `sections[${sectionIndex}]`;
              const key = section[EDITOR_SECTION_KEY];
              const open = shownToReader || openSections.has(key);
              const settingsOpen = shownToReader || openSectionSettings.has(key);
              return (
                <li
                  key={key}
                  data-editor-section={key}
                  data-section-id={section.id || undefined}
                  data-open={open}
                  data-selected={key === selectedSectionKey || undefined}
                  className="admin-page-outline__item"
                  {...bindReorderDrop('section:', sectionIndex, moveSections)}
                >
                  <div className="admin-page-outline__row">
                    <h3 className="admin-page-outline__heading">
                      <button
                        type="button"
                        className="admin-page-outline__toggle"
                        aria-expanded={open}
                        aria-controls={`admin-page-outline-section-${key}`}
                        onClick={() => toggleSection(key)}
                      >
                        <AdminIcon name="expand" className="admin-page-outline__chevron" />
                        <span className="admin-page-outline__label">
                          <span id={`admin-page-outline-name-${key}`} className="admin-page-outline__name">{section.label || `Section ${sectionIndex + 1}`}</span>
                          <span className="admin-page-outline__meta">{sectionBlockCount(section)}</span>
                        </span>
                      </button>
                    </h3>
                    <ReorderControls
                      label={`section ${sectionIndex + 1}`}
                      index={sectionIndex}
                      count={page.sections.length}
                      dragToken={`section:${sectionIndex}`}
                      onMove={moveSections}
                    />
                  </div>
                  {/* Every open section repeats the same field words, so its
                      group carries the section's name for screen readers. */}
                  <div
                    id={`admin-page-outline-section-${key}`}
                    role="group"
                    aria-labelledby={`admin-page-outline-name-${key}`}
                    hidden={!open}
                    className="admin-page-outline__body"
                  >
                    {/* What this section SAYS: its stored blocks. The page
                        document's starter list only seeds a brand-new site
                        (scripts/init-event.cjs), so it is not offered here.
                        Stored starter entries pass through a save unchanged.
                        Blocks belong to a stored section, so a section gets
                        its list once a save has stored it. */}
                    <div className="mb-md border-admin-rule-hairline border-b-admin-hairline pb-md">
                      {storedSections.has(section.id) ? (
                        <SectionBlocks
                          page={storedRow}
                          section={storedSections.get(section.id)}
                          pageRows={rows}
                          pagesReady={ready}
                          contentRows={contentRows}
                          contentReady={contentReady}
                          contentError={contentError}
                          contentServerRead={contentServerRead}
                          contentStale={contentStale}
                          onEditStateChange={reportBlockEdit}
                        />
                      ) : (
                        <p className="text-admin-sm text-admin-ink-secondary">
                          Save the page, then add blocks to this section.
                        </p>
                      )}
                    </div>
                    <div className="admin-section-fields">
                      <TextField hint="Visitors see this as the section heading unless you hide it in Section settings."
                        label="Section name"
                        value={section.label}
                        onChange={(value) => updateSection(sectionIndex, { label: value })}
                        error={errorFor(`${at}.label`)}
                      />
                      <ContentTranslations kind="section" record={section}
                        onChange={(translations) => updateSection(sectionIndex, { translations })}
                        labels={{ label: 'section name' }}
                        errorFor={(field) => errorFor(`${at}.${field}`)} />
                    </div>
                    <div className="admin-page-outline__actions">
                      <button
                        type="button"
                        className="admin-page-outline__settings-toggle"
                        aria-expanded={settingsOpen}
                        aria-controls={`admin-page-outline-settings-${key}`}
                        onClick={() => toggleSectionSettings(key)}
                      >
                        <AdminIcon name="settings" />
                        Section settings
                      </button>
                    {/* Removing the section unmounts its block list, so an
                        unsaved block order or footer or hero edit would go
                        without the leave guard. Save it first. Keeping those
                        edits alive across a removal was considered and
                        rejected (#1153 review, coordinator ruling Nov. 30,
                        2026): the guard loses nothing and costs one save. */}
                    <AdminIconControl
                      label={`Remove section ${sectionIndex + 1}`}
                      icon="delete"
                      className={dangerButtonClass}
                      disabled={Boolean(blockEdits[section.id]?.dirty || blockEdits[section.id]?.busy)}
                      title={blockEdits[section.id]?.dirty || blockEdits[section.id]?.busy
                        ? 'Save this section’s block changes first.' : undefined}
                      onClick={() => removeSection(sectionIndex)}
                    />
                    </div>
                    <div id={`admin-page-outline-settings-${key}`} hidden={!settingsOpen} className="admin-page-outline__settings">
                      <div className="admin-section-fields">
                        <TextField
                          label="Most blocks in this section"
                          type="number"
                          min="1"
                          value={section.maxBlocks}
                          onChange={(value) =>
                            updateSection(sectionIndex, {
                              maxBlocks: value === '' ? '' : Number(value),
                            })
                          }
                          error={errorFor(`${at}.maxBlocks`)}
                        />
                        <div className="flex items-center">
                          <CheckboxField
                            label="Staff can reorder its blocks"
                            checked={section.reorderable}
                            onChange={(checked) =>
                              updateSection(sectionIndex, { reorderable: checked })
                            }
                          />
                        </div>
                        <div className="flex items-center">
                          <CheckboxField hint="Off keeps the section here but takes it off the site when you publish the page."
                            label="Show this section on the site"
                            checked={section.visible !== false}
                            onChange={(checked) => updateSection(sectionIndex, { visible: checked })}
                          />
                        </div>
                        <div className="flex items-center">
                          <CheckboxField hint="The label stays for screen readers and in this editor."
                            label="Hide the section name on the site"
                            checked={section.hideLabel}
                            onChange={(checked) => updateSection(sectionIndex, { hideLabel: checked })}
                          />
                        </div>
                        {/* A custom page has no built-in feature component, so
                            there is nothing for a section to sit above or below
                            — the control only exists on a system page. */}
                        {isSystemPage ? (
                          <SelectField
                            label="Place on the page"
                            value={slotValue(section.slot)}
                            options={SLOT_CHOICES}
                            onChange={(value) => updateSection(sectionIndex, { slot: value })}
                            error={errorFor(`${at}.slot`)}
                        
                          />
                        ) : null}
                        <div className="sm:col-span-2">
                          <TextAreaField hint="For the people who fill this section in. Visitors do not see it."
                            label="Guidance for staff"
                            value={section.description}
                            onChange={(value) =>
                              updateSection(sectionIndex, { description: value })
                            }
                            error={errorFor(`${at}.description`)}
                        
                          />
                        </div>
                      </div>
                    {/* Home's built-in sections draw their own arrangement, so a
                        layout choice would change nothing there. */}
                    {builtInSectionBlockTypes(page, section) ? null : (
                      <div className="mt-sm border-admin-rule-hairline border-t-admin-hairline pt-sm">
                        <ContentContext.Provider value={previewContent}>
                        <SectionLayoutChoice
                          value={section.layout}
                          onChange={(layout) => updateSection(sectionIndex, { layout })}
                          label={section.label}
                          blocks={sectionPreviewBlocks(section)}
                          blocksReady={contentReady && (!holdsTimeline(section) || liveTimeline !== null)}
                          previewId={`admin-section-preview-${sectionIndex}`}
                          budget={quoteBudget}
                          longReadOpening={section.id === longReadSectionId}
                          map={sectionHasMap(page, section)}
                          previewLabel={inPublicLanguage(section, 'section')?.label}
                          hideHeading={headingHidden(section)}
                          firstOnPage={!page.systemPage && section.id === firstShownSectionId}
                          sideNav={(page.layout?.navPlacement ?? siteNavPlacement) === 'side' && publicNavShown}
                          blocksError={(Boolean(contentError) && !contentReady) || (Boolean(timelineError) && holdsTimeline(section))}
                        />
                        </ContentContext.Provider>
                      </div>
                    )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section className="admin-page-settings" aria-labelledby="admin-page-settings-title">
        <h2 id="admin-page-settings-title" className="admin-page-settings__heading">
          <button
            type="button"
            className="admin-page-settings__toggle"
            aria-expanded={pageSettingsOpen}
            aria-controls="admin-page-settings-content"
            onClick={() => setPageSettingsOpen((open) => !open)}
          >
            <AdminIcon name="settings" />
            <span>Page settings</span>
            <span className="admin-page-settings__hint">Name, web address, template{page.id === 'home' ? ', dates, on now and next' : ''}</span>
          </button>
        </h2>
        <div id="admin-page-settings-content" hidden={!pageSettingsOpen} className="admin-page-settings__content">
          <div className="admin-page-basics">
          <Panel title="Page" description="How the page is identified and linked." className="admin-page-identity">
            <div className="admin-page-fields">
              <TextField hint="Shown in the header navigation and the footer page list. Keep it short — every page shares one row."
                label="Navigation label"
                value={page.label}
                onChange={(value) => update({ label: value })}
                error={errorFor('label')}
            
              />
              {/* Optional, and empty is the normal answer: a page with no
                  heading of its own is headed by its navigation label. The
                  field exists for the pages whose short label reads oddly as a
                  heading — a nav that says FAQ over a page headed "Frequently
                  asked questions".

                  A SYSTEM PAGE IS NOT ONE OF THEM, so it is not offered the
                  field. A content page's heading is drawn from this document
                  (ContentPage.jsx renders shared/page pageHeading), but a
                  system page writes its own: Schedule.jsx puts "Schedule" in
                  its <h1> and the home page draws its hero title. A heading
                  typed here would move that page's browser tab and its link
                  card and leave the heading on the page where it was — a
                  control that does not do what its label says. pageHeading
                  ignores a stored title on a system page for the same reason,
                  so the tab and the card keep agreeing with the <h1>. */}
              {isSystemPage ? (
                <div className="admin-field flex flex-col gap-3xs">
                  <p className={`${fieldLabelClass} admin-field__label`}>Page heading</p>
                  <p className={`${fieldHintClass} admin-field__hint`}>This built-in page sets its own heading.</p>
                </div>
              ) : (
                <TextField hint="Leave blank to use the navigation label."
                  label="Page heading"
                  value={page.title}
                  onChange={(value) => update({ title: value })}
                  error={errorFor('title')}
              
                />
              )}
              {/* A system page's path names a route that is declared in the
                  app's code, not in this document — the document only
                  describes it. Editing it here would not move the page, it
                  would strand the document, so the field states the address
                  and does not offer to change it. The server refuses the
                  change too (functions/src/cms/pages.cjs). */}
              <TextField
                label="Path"
                value={address}
                onChange={(value) => update({ path: value })}
                error={pathError}
                errorRole={addressOnlyError ? 'alert' : undefined}
                readOnly={isSystemPage}
                hint={pathHelp}
              />
              <ContentTranslations kind="page" record={page} onChange={(translations) => update({ translations })}
                labels={{ label: 'navigation label', title: 'page heading' }} errorFor={errorFor} />
              <div className="flex flex-col justify-center gap-xs">
                <CheckboxField
                  label="Visible"
                  checked={page.visible}
                  onChange={(checked) => update({ visible: checked })}
                  hint="Hidden pages stay out of the public site even once published."
                />
                {isSystemPage ? (
                  <p className="text-admin-sm text-admin-ink-secondary">
                    This is a built-in page. You can edit its content, but you cannot delete it.
                  </p>
                ) : null}
              </div>
            </div>
          </Panel>

          <Panel
            title="Page template"
            className="admin-page-template"
            description={
              isSystemPage
                ? 'What kind of page this is. The page keeps its built-in feature; the template shapes everything around it.'
                : 'What kind of page this is.'
            }
          >
            <SelectField
              label="Template"
              value={page.template ?? CUSTOM_TEMPLATE}
              options={[
                ...PAGE_TEMPLATE_IDS.map((id) => ({ value: id, label: PAGE_TEMPLATES[id].label })),
                { value: CUSTOM_TEMPLATE, label: 'Custom — set by hand below' },
              ]}
              onChange={(value) => {
                // Picking a task sets every value that task has an opinion
                // about, in one move. Picking "Custom" changes no value at
                // all — it only records that no task is claimed, so the page
                // stops being described by a template it no longer matches.
                const bundle = templateLayout(value);
                update(
                  bundle
                    ? { template: value, layout: { ...page.layout, ...bundle } }
                    : { template: null },
                );
              }}
              error={errorFor('template')}
              hint={
                page.template
                  ? PAGE_TEMPLATES[page.template].description
                  : 'This page sets its shape by hand. Pick a template to take the house’s answers instead.'
              }
            />
            <div className="mt-sm border-admin-rule-hairline border-t-admin-hairline pt-sm">
              <button
                type="button"
                className={secondaryButtonClass}
                aria-expanded={layoutOpen}
                aria-controls="admin-page-layout-advanced"
                onClick={() => setLayoutOpen((open) => !open)}
              >
                {layoutOpen ? 'Hide the individual settings' : 'Change the individual settings'}
              </button>
              <div id="admin-page-layout-advanced" hidden={!layoutOpen} className="mt-sm">
                <p className="mb-sm text-admin-sm text-admin-ink-secondary">
                  The parts a template sets. Change one and the page stops following
                  its template — the template above reads “Custom” from then on, and
                  picking a template again sets all three back.
                </p>
                <div className="grid gap-sm sm:grid-cols-2">
                  {EDITABLE_LAYOUT_KEYS.map((key) => (
                    <SelectField
                      key={key}
                      label={LAYOUT_LABELS[key]}
                      value={page.layout?.[key] ?? PAGE_LAYOUT_DEFAULTS[key]}
                      options={PAGE_LAYOUT_VALUES[key].map((value) => ({
                        value,
                        label: LAYOUT_VALUE_LABELS[value] ?? value,
                      }))}
                      onChange={(value) =>
                        update({ template: null, layout: { ...page.layout, [key]: value } })
                      }
                      error={errorFor(`layout.${key}`)}
                      hint={LAYOUT_HINTS[key]}
                    />
                  ))}
                </div>
                <div className="mt-sm border-admin-rule-hairline border-t-admin-hairline pt-sm">
                  <SelectField hint="The site sets this for every page, on the Branding tab. Change it only for a page that must differ."
                    label="Navigation on this page"
                    value={page.layout?.navPlacement ?? SITE_NAV_PLACEMENT}
                    options={[
                      {
                        value: SITE_NAV_PLACEMENT,
                        label: `Follow the site setting — ${NAV_PLACEMENT_LABELS[siteNavPlacement]}`,
                      },
                      ...PAGE_LAYOUT_VALUES.navPlacement.map((value) => ({
                        value,
                        label: `Only this page: ${NAV_PLACEMENT_LABELS[value]}`,
                      })),
                    ]}
                    onChange={(value) => {
                      // "Follow the site" is the absence of a page-level value,
                      // so it DELETES the key rather than storing a word
                      // meaning "nothing". A page that says nothing and a page
                      // that says "top" are different facts, and only the
                      // second survives a later change to the site setting.
                      const { navPlacement: _dropped, ...rest } = page.layout ?? {};
                      update({
                        layout: value === SITE_NAV_PLACEMENT ? rest : { ...rest, navPlacement: value },
                      });
                    }}
                    error={errorFor('layout.navPlacement')}
                
                  />
                </div>
              </div>
            </div>
          </Panel>

          </div>

          {/* The Dates cell of the home page's summary row is not a section:
              it lists config/event's days, so its words are edited in Event
              settings. Only whether it shows is the page's (issue #1574). */}
          {page.id === 'home' ? (
            <Panel
              title="Dates"
              description="The home page lists each event day, with its date and hours, beside the key facts."
              actions={<Link to="/admin/settings" className={linkButtonClass}>Edit event days</Link>}
            >
              <CheckboxField hint="Off takes only the dates off the home page. The change goes live when you publish the page."
                label="Show the dates on the home page"
                checked={page.hideDates !== true}
                onChange={(checked) => update({ hideDates: !checked })}
              />
            </Panel>
          ) : null}
          {page.id === 'home' ? (
            <Panel
              title="On now and next"
              description="While the event runs, the home page can list the sessions that are on now and the ones that start next. They come from the published schedule."
            >
              <CheckboxField hint="Shows only while the schedule is public and sessions are left that day. The light version of the site shows it too. The change goes live when you publish the page."
                label="Show what is on now and next"
                checked={page.showNow === true}
                onChange={(checked) => update({ showNow: checked })}
              />
            </Panel>
          ) : null}

        </div>
      </section>

      <div className="flex flex-wrap items-center gap-xs">
        {isExisting ? (
          // A system page has no delete at all: the server refuses it, and
          // the Page panel already states why in words. Offering a control
          // the server will reject is worse than offering none.
          isSystemPage ? null : (
            <DestructiveConfirm
              trigger="Delete this page"
              title={`Delete ${page.label || 'this page'}`}
              confirmLabel="Delete this page"
              busyLabel="Deleting the page…"
              busy={busy === 'delete'}
              disabled={busy !== null}
              consequence={`The live page and its draft both go, and ${
                page.path || 'its path'
              } stops resolving on the public site. The content blocks inside it are not deleted.`}
              permanence={<RecordRecovery collection="cmsPages" docId={page.id} />}
              seen={version.seen}
              onConfirm={remove}
            />
          )
        ) : null}
      </div>
      </fieldset>
      </div>
      {previewPane}
      </div>
    </form>
  );
}
