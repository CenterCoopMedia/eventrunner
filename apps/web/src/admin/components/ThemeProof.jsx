// The page preview: the client's real page, locked in a chase on the admin
// ground (docs/plans/2026-08-27-admin-identity-story.md, moment 2).
//
// This is not a swatch board and it is never allowed to become one. The frame
// renders the app's OWN routes and components — `AppRoutes` from App.jsx,
// inside a MemoryRouter at the page the operator picked — reading the same
// providers the admin is already mounted inside. What differs is only the
// theme: the candidate document is applied to the frame ELEMENT through
// applyThemePreview, which stays the one path from a candidate to rendered
// CSS (brief §5.2).
//
// The frame carries data-theme, data-mode, and data-motif-set for the draft.
// The room around it never adopts them: the admin reads admin-* tokens,
// which the generator emits once per mode and never inside a [data-theme]
// block, and the scoped CSS lands on this element only. You can tell at a
// glance where the client's work ends and the tooling begins, which is
// precisely the point.
//
// WHAT THE PREVIEW ANSWERS (owner review, 2026-08-27). A picture of the home
// page at one width in one mode is not enough to publish on. So:
//
//   • WIDTH. Desktop (1440px) and phone (390px) are the two the responsive
//     work is done against, and the frame renders at that true CSS width —
//     the page inside really is 390px wide, so its own breakpoints fire.
//     "Fit" scales the whole frame down to the column with a transform, so
//     nothing about the layout changes; "Actual size" scrolls instead.
//   • STRESS. Real content flatters a theme. "Stress test" swaps in an event
//     name that wraps three times and a day with twenty-eight sessions, so
//     a long title and a dense schedule are seen before a client sends one.
//     The fixture is built either way — from the deployment's own sessions
//     where there are any, from a written stand-in where there are none.
//     A deployment with nothing entered yet is precisely who is choosing a
//     style, and it used to be the one case where the stress test showed an
//     empty page and called it stressed.
//   • COMPARISON. "Compare light and dark" renders the same page twice, side
//     by side, on both grounds. Dark mode is its own palette and it is where
//     a brand colour usually fails; flipping a toggle and remembering is not
//     the same as looking at both. A bar between the two frames (issue #477)
//     gives one of them more room. Each frame is still the same CSS width;
//     Fit scales each one to its own pane.
//   • FALLBACKS. What the candidate asks for that will not render as asked:
//     a colour the resolver cannot read, and a font the browser has not
//     loaded. Both fall back silently otherwise.
//
// The controls live HERE, not on the bench beside it: which page, which
// width, which mode are questions about the picture. The mode is lifted to
// the editor because the admin marker's legibility warning is judged in the
// mode being shown, and the warning and the picture have to agree.
//
// The identification line sits BELOW each frame, on a hairline, in the data
// face — never above it, where it would stack over the page's own nameplate
// and become an eyebrow (brief §2.4).
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  MemoryRouter,
  UNSAFE_LocationContext,
  UNSAFE_RouteContext,
} from 'react-router';
import { contentLanguages, selectContentLanguage } from 'shared/contentLanguages';
import { AppRoutes } from '../../App.jsx';
import { languageLabels } from '../../components/LanguageChoice.jsx';
import { englishLanguage, LanguageContext } from '../../contexts/PublicLanguageContext.jsx';
import { projectContent } from '../../contexts/PublicLanguageRuntime.jsx';
import EventConfigContext, { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import ContentContext, { useContent } from '../../contexts/ContentContext.jsx';
import { themeFallbackWarnings } from '../../lib/themeRuntime.js';
import { loadingScreenHtml } from 'shared/loadingScreen';
import { ViewportProvider } from '../../lib/viewport.js';
import {
  PREVIEW_COMPARE_SCOPE_ID,
  PREVIEW_SCOPE_ID,
  applyThemePreview,
  clearThemePreview,
  releaseThemePreviewTarget,
} from '../themePreview.js';
import { PREVIEW_DOCUMENT, syncProofStyles } from '../previewDocument.js';
import { COMPARE_SPLIT_KEY, readSplit, writeSplit } from '../layoutPreference.js';
import PaneSplitter, { SPLITTER_WIDTH } from './PaneSplitter.jsx';
import { observeSize } from '../../lib/observeSize.js';
import { linkSiteLook } from '../../components/siteLookSheet.js';
import {
  CheckboxField,
  Notice,
  SelectField,
  choiceButtonClass,
  linkButtonClass,
  rowMetaClass,
  secondaryButtonClass,
} from './formControls.jsx';

/**
 * The pages an operator can pull a preview of. Every one is a real route in
 * AppRoutes; the labels are the words the public navigation uses.
 *
 * Session detail is the odd one, and it is here because it is the page a
 * visitor most often lands on from a shared link — the one page where a
 * theme meets a single session's own type, room, and speakers. Its route
 * carries an id, so `proofPath` resolves it against whatever the frame is
 * showing rather than hard-coding one. When nothing resolves — a real
 * deployment with no sessions yet — the page is not offered, because a
 * preview of "this session is not available" is not a preview of a theme.
 * The stress test always resolves, so the page is one toggle away.
 */
export const PROOF_PAGES = Object.freeze([
  { id: 'home', path: '/', label: 'Home' },
  { id: 'schedule', path: '/schedule', label: 'Schedule' },
  { id: 'session', path: null, label: 'Session', needsSession: true },
  { id: 'speakers', path: '/speakers', label: 'Speakers' },
  { id: 'updates', path: '/updates', label: 'Updates' },
  { id: 'tickets', path: '/tickets', label: 'Tickets' },
]);

/** The same list for a site that runs only small events (ADR 0012). */
const ORGANIZATION_PROOF_PAGES = Object.freeze([
  { id: 'home', path: '/', label: 'Home' },
  { id: 'events', path: '/events', label: 'Events' },
  { id: 'updates', path: '/updates', label: 'Updates', feature: 'updates' },
  { id: 'contact', path: '/contact', label: 'Contact' },
]);

/** The first session the frame could open, or null when there is none. */
export function firstPreviewSession(sessions) {
  return (sessions ?? []).find(
    (session) => session && session.visible !== false && typeof session.id === 'string' && session.id,
  ) ?? null;
}

/**
 * The route one preview page renders at, against the sessions the frame is
 * showing.
 *
 * @param {{ path: string|null, needsSession?: boolean }} page
 * @param {object[]} sessions
 * @returns {string|null} null when the page has nothing to open
 */
export function proofPath(page, sessions) {
  if (!page?.needsSession) return page?.path ?? null;
  const session = firstPreviewSession(sessions);
  return session ? `/schedule/${session.id}` : null;
}

/**
 * The two widths the responsive work is done against.
 *
 * Real numbers, not "small" and "large": the frame renders at this CSS width
 * so the page's own breakpoints fire inside it, and an operator checking a
 * phone is checking a phone.
 */
export const PREVIEW_VIEWPORTS = Object.freeze([
  { id: 'desktop', label: 'Desktop', width: 1440 },
  { id: 'mobile', label: 'Phone', width: 390 },
]);

/** How tall a frame is drawn, per width. A phone is drawn phone-shaped. */
const VIEWPORT_HEIGHT = Object.freeze({ desktop: 576, mobile: 844 });

/**
 * The gutter between the two frames of the light-and-dark comparison, in
 * pixels. It is the bar that resizes them (PaneSplitter), a fixed-pixel
 * track in the grid below, and zoom-to-fit has to subtract the same measure
 * it draws — a number here that does not match the track there scales the
 * picture to a column that is not the column.
 */
export const COMPARE_GUTTER = SPLITTER_WIDTH;

/** The light frame's share of the comparison, in percent. */
export const COMPARE_SPLIT = Object.freeze({ min: 25, max: 75, defaultValue: 50 });

/** How many sessions the dense-schedule fixture puts on one day. */
const STRESS_SESSION_COUNT = 28;

/**
 * The event name the long-title fixture uses.
 *
 * Long, real-shaped, and event-neutral: no client is named, and nothing here
 * reaches a published document — it exists only inside the frame while the
 * stress test is on.
 */
const STRESS_EVENT_NAME =
  'The Fifteenth Annual Regional Convening on Collaborative Public-Interest ' +
  'Reporting and Community Information Needs';

const STRESS_SESSION_TITLE =
  'Roundtable: Sustaining multi-newsroom investigative partnerships across ' +
  'state lines when the funding cycle and the election cycle disagree';

/**
 * The session the fixture is built from when the deployment has none.
 *
 * Written here rather than drawn from the document, because the moment an
 * operator most needs this preview is the moment they have entered nothing:
 * a brand new deployment picking a style. The fixture used to fall back to
 * the real schedule, which on an empty deployment meant the stress test
 * quietly showed an empty schedule and said "stress test" under it.
 *
 * Event-neutral on purpose. No client is named, and nothing here reaches a
 * published document — it exists only inside the frame while the stress
 * test is on.
 */
const STRESS_BASE_SESSION = Object.freeze({
  title: 'Panel: What a regional newsroom owes the county next door',
  type: 'panel',
  location: 'Hall 2',
  description:
    'A made-up session, shown so you can see a full row. Nothing here is saved and nothing here is published.',
  speakerIds: [],
  visible: true,
});

/** The day the fixture hangs on when the deployment has configured none. */
export const STRESS_DAY = Object.freeze({ id: 'stress-day', label: 'Day one', date: '2026-03-14' });

/**
 * A day packed to a width no real programme reaches.
 *
 * It builds the same twenty-eight rows either way: from the deployment's own
 * sessions where there are any, so the fixture reads as this event, and from
 * the written stand-in where there are none. It never returns the real
 * schedule unchanged, so "Stress test" always shows a stressed page.
 *
 * @param {object[]} sessions the real published schedule
 * @param {string} dayId the day to pack
 * @returns {object[]}
 */
// A stress record copies a real one but carries no translations: the
// fixture text is written in English only, and a copied Spanish variant
// would replace it in a Spanish preview, hiding the long title (#1465).
const untranslated = ({ translations: _translations, ...record }) => record;

export function denseSchedule(sessions, dayId) {
  const source = (sessions ?? []).filter((session) => session && session.visible !== false);
  const clock = (total) =>
    `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  const packed = [];
  for (let i = 0; i < STRESS_SESSION_COUNT; i += 1) {
    const base = source.length > 0 ? source[i % source.length] : STRESS_BASE_SESSION;
    const minutes = 8 * 60 + i * 20;
    packed.push({
      ...untranslated(base),
      id: `stress-${i}`,
      dayId,
      order: i,
      visible: true,
      startTime: clock(minutes),
      endTime: clock(minutes + 20),
      title: i === 0 ? STRESS_SESSION_TITLE : `${base.title} (${i + 1})`,
    });
  }
  return packed;
}

export { syncProofStyles };

// A fitted frame stops growing here: about 125 phone screens, past any page
// an organizer writes. The page surface's viewport height is off in a fitted
// frame (pagePreview.css), so a page settles at its own height; the limit
// only stops a stray viewport-sized element from growing the frame forever,
// and the frame says so when it is reached.
//
// Review decision (#1451, coordinator-approved, Nov. 30, 2026): content
// past this limit is not made reachable. No real page reaches 100,000px,
// the note shows if one does, and reaching it would need either a frame
// that grows without bound or a non-inert, scrollable copy of the site
// inside the admin.
const FIT_HEIGHT_MAX = 100000;

// A frame draws the page in one of the site's languages, as visitors see
// it (#1465): the site's first language unless the surface chose another,
// the language selector on a bilingual site, and in Spanish the projected
// content and the fallback notice. The public language runtime is not
// mounted here: it writes the document language and the visitor's saved
// choice, and both belong to the admin. Its pure projection and the Spanish
// interface words are enough. The frame is inert, so a surface switches the
// language with PreviewLanguageControl outside it.
const spanishText = (_en, es) => es;

/** The language a surface's frames draw in, starting at the site's first. */
export function usePreviewLanguage() {
  const { eventConfig } = useEventConfig();
  const [chosen, setLanguage] = useState(null);
  return [selectContentLanguage(eventConfig, chosen), setLanguage];
}

/** English / Español above a bilingual site's preview; nothing otherwise. */
export function PreviewLanguageControl({ value, onChange, className }) {
  const { available } = contentLanguages(useEventConfig().eventConfig);
  if (available.length < 2) return null;
  return (
    <div className={className}>
      <ControlGroup
        label="Language"
        options={available.map((option) => ({ value: option, label: languageLabels[option] }))}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * One rendered frame, at one width, in one mode, in `language` (the site's
 * first when absent); `onLanguageChange` receives the frame selector's choice. The page editor's preview
 * (#1451) uses it too, with `fitHeight`: the frame grows to the page's own
 * height, up to FIT_HEIGHT_MAX, so a reader scrolls the whole page instead
 * of the first screen of it.
 */
// `children` draws one component in place of the site's routes, at `path`.
export function PreviewFrame({ path, scopeId, onReady, width, height, scale, identification, title, fitHeight = false, language: requested = null, onLanguageChange, children = null }) {
  const { eventConfig } = useEventConfig();
  const content = useContent();
  const { available } = contentLanguages(eventConfig);
  const language = selectContentLanguage(eventConfig, requested);
  const languageValue = useMemo(() => ({
    ...englishLanguage,
    language,
    available,
    text: language === 'es' ? spanishText : englishLanguage.text,
    select: (next) => { if (available.includes(next)) onLanguageChange?.(next); },
  }), [language, available, onLanguageChange]);
  const shown = useMemo(
    () => (language === 'es' ? projectContent(content, eventConfig) : content),
    [language, content, eventConfig],
  );
  const iframeRef = useRef(null);
  const previewRootRef = useRef(null);
  const [host, setHost] = useState(null);
  const [pageHeight, setPageHeight] = useState(null);

  const prepare = useCallback(() => {
    const iframe = iframeRef.current;
    const targetDocument = iframe?.contentDocument;
    if (!targetDocument?.head || !targetDocument.body || !iframe.contentWindow) return;
    targetDocument.body.className = fitHeight ? 'theme-preview-document theme-preview-document--fit' : 'theme-preview-document';
    const next = {
      root: targetDocument.documentElement,
      body: targetDocument.body,
      view: iframe.contentWindow,
    };
    if (previewRootRef.current !== next.root) {
      releaseThemePreviewTarget(previewRootRef.current);
      previewRootRef.current = next.root;
    }
    setHost(next);
    onReady(next.root);
  }, [onReady, fitHeight]);

  useLayoutEffect(() => {
    prepare();
    return () => {
      releaseThemePreviewTarget(previewRootRef.current);
      previewRootRef.current = null;
      onReady(null);
    };
  }, [onReady, prepare]);

  const proofHead = host?.body.ownerDocument.head;
  useLayoutEffect(() => {
    if (proofHead) return syncProofStyles(document.head, proofHead);
  }, [proofHead]);

  // A fitted frame reads the page's height again whenever the page changes
  // size (lib/observeSize.js: the frame's own observer never runs, since
  // the sandbox has no scripts) and whenever the page changes.
  useLayoutEffect(() => {
    if (!fitHeight || !host) return undefined;
    const measure = () => setPageHeight(host.body.scrollHeight);
    const resize = observeSize(host.body, measure);
    const changes = new MutationObserver(measure);
    changes.observe(host.body, { subtree: true, childList: true, characterData: true, attributes: true });
    measure();
    return () => {
      resize.disconnect();
      changes.disconnect();
    };
  }, [fitHeight, host]);
  const frameHeight = fitHeight && pageHeight ? Math.min(Math.max(height, pageHeight), FIT_HEIGHT_MAX) : height;
  // A page wider than its column (Actual size) scrolls in the chase. The
  // page inside is inert, so the chase itself takes focus while it scrolls
  // and arrow keys reach the rest of the page (#2003).
  const chaseRef = useRef(null);
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const chase = chaseRef.current;
    if (!chase) return undefined;
    const measure = () => setScrolls(chase.scrollWidth > chase.clientWidth + 1);
    measure();
    const observer = observeSize(chase, measure);
    return () => observer.disconnect();
  }, [width, scale]);

  const page = host
    ? createPortal(
        <ViewportProvider view={host.view}>
          {/* React Router refuses a Router inside a Router, and rightly: two
              histories fighting over one URL is a bug everywhere else. Here
              the preview owns a separate history and cannot move the admin. */}
          <UNSAFE_RouteContext.Provider value={{ outlet: null, matches: [], isDataRoute: false }}>
            <UNSAFE_LocationContext.Provider value={null}>
              <LanguageContext.Provider value={languageValue}>
                <ContentContext.Provider value={shown}>
                  <MemoryRouter key={path} initialEntries={[path]}>
                    {children ?? <AppRoutes />}
                  </MemoryRouter>
                </ContentContext.Provider>
              </LanguageContext.Provider>
            </UNSAFE_LocationContext.Provider>
          </UNSAFE_RouteContext.Provider>
        </ViewportProvider>,
        host.body,
      )
    : null;

  return (
    <div className="flex min-w-0 flex-col">
      {/* What the frame is, for a reader who cannot see it. The frame itself
          is inert: it holds a whole rendered page, landmarks and links
          included, and letting that into the tab order or the landmark tree
          would put a second copy of the site inside the admin's own. The
          identification line below carries the same facts visually. */}
      <p className="sr-only">
        A preview of the {identification}. It is a picture of the page, not a
        working copy: nothing inside the frame can be reached by keyboard.
      </p>
      {/* The forme locked in a chase: a hairline frame in the control rule,
          at the room's own corner. No shadow, no browser-window chrome
          pretending to be a device. The scale is a transform on the page
          inside, so the layout is untouched — a scaled 390px page is still a
          390px page. The chase takes the page's width and sits centered in
          its column; a page wider than the column scrolls (#1472). */}
      <div
        ref={chaseRef}
        {...(scrolls ? { tabIndex: 0, role: 'region', 'aria-label': `${title}, wider than this column. Scroll sideways to see all of it.` } : null)}
        className="mx-auto w-fit max-w-full overflow-auto rounded-admin border-admin-hairline border-admin-rule-control"
        style={{ height: `${Math.round(frameHeight * scale)}px` }}
      >
        <div
          aria-hidden="true"
          style={{
            position: 'relative',
            width: `${Math.round(width * scale)}px`,
            height: `${Math.round(frameHeight * scale)}px`,
          }}
        >
          <iframe
            ref={iframeRef}
            srcDoc={PREVIEW_DOCUMENT}
            title={title}
            width={width}
            height={frameHeight}
            tabIndex={-1}
            inert=""
            sandbox="allow-same-origin"
            onLoad={prepare}
            style={{
              position: 'absolute',
              inset: 0,
              display: 'block',
              width: `${width}px`,
              height: `${frameHeight}px`,
              border: 0,
              transform: scale === 1 ? undefined : `scale(${scale})`,
              transformOrigin: 'top left',
            }}
            data-theme-proof={scopeId}
          />
          {page}
        </div>
      </div>
      {fitHeight && pageHeight > FIT_HEIGHT_MAX ? (
        <p className="mt-2xs text-admin-sm text-admin-ink-secondary">
          The page is longer than the preview can show, so the preview stops partway down.
        </p>
      ) : null}
      <p
        className={`mt-2xs border-admin-rule-hairline border-t-admin-hairline pt-3xs ${rowMetaClass}`}
      >
        {identification}
      </p>
    </div>
  );
}

/** A short set of pressed choices. The selected one is not a publish button. */
export function ControlGroup({ label, options, value, onChange }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2xs">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          className={value === option.value ? choiceButtonClass : secondaryButtonClass}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

// The loading screen in a preview frame: the same markup the build writes
// into a site's HTML, put at the top of the frame's body. The frame runs no
// script, so the editor plays it as the site's script would: it ends when
// its entrance has played, or at once on a scroll, tap or key in the
// frame, and a reader who asked for less motion does not see it.
const INTRO_ENDS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];
function playIntro(root, html) {
  const doc = root?.ownerDocument;
  const view = doc?.defaultView;
  if (!doc?.body || !view || !html) return () => {};
  doc.getElementById('site-intro')?.remove();
  if (view.matchMedia && !view.matchMedia('(prefers-reduced-motion: no-preference)').matches) return () => {};
  const template = doc.createElement('template');
  template.innerHTML = html;
  const intro = template.content.firstElementChild;
  doc.body.prepend(intro);
  // The markup's own handler for a lost logo does not run here either.
  intro.querySelector('img')?.addEventListener('error', (event) => event.target.remove(), { once: true });
  const remove = () => {
    INTRO_ENDS.forEach((type) => view.removeEventListener(type, remove, true));
    intro.remove();
  };
  INTRO_ENDS.forEach((type) => view.addEventListener(type, remove, { capture: true, passive: true }));
  const animations = typeof intro.getAnimations === 'function' ? intro.getAnimations({ subtree: true }) : [];
  Promise.all(animations.map((animation) => animation.finished.catch(() => {}))).then(() => {
    if (!intro.isConnected) return;
    intro.dataset.introState = 'leaving';
    // Gone when its fade ends or is cancelled, or at once with no fade.
    const fades = typeof intro.getAnimations === 'function' ? intro.getAnimations() : [];
    Promise.all(fades.map((fade) => fade.finished.catch(() => {}))).then(remove);
  });
  return remove;
}

export default function ThemeProof({ themeDoc, styleName, isDirty, mode, onModeChange, replay = 0 }) {
  // Any look option may be picked here, so the proof always has the look
  // stylesheet; the style sync copies it into the frames.
  const preset = themeDoc?.preset;
  useLayoutEffect(() => { linkSiteLook(preset); }, [preset]);
  const [frameRoot, setFrameRoot] = useState(null);
  const [compareRoot, setCompareRoot] = useState(null);
  const columnRef = useRef(null);
  const [pageId, setPageId] = useState(PROOF_PAGES[0].id);
  const [viewportId, setViewportId] = useState(PREVIEW_VIEWPORTS[0].id);
  const [fit, setFit] = useState(true);
  const [stress, setStress] = useState(false);
  const [compare, setCompare] = useState(false);
  const [columnWidth, setColumnWidth] = useState(0);
  const [compareSplit, setCompareSplit] = useState(() => readSplit(COMPARE_SPLIT_KEY, COMPARE_SPLIT));
  const changeCompareSplit = (next) => {
    writeSplit(COMPARE_SPLIT_KEY, next);
    setCompareSplit(next);
  };
  const lightPaneId = useId();
  const compareBarId = useId();
  const [fontEpoch, setFontEpoch] = useState(0);
  const [language, setLanguage] = usePreviewLanguage();

  const viewport =
    PREVIEW_VIEWPORTS.find((entry) => entry.id === viewportId) ?? PREVIEW_VIEWPORTS[0];
  const height = VIEWPORT_HEIGHT[viewport.id] ?? VIEWPORT_HEIGHT.desktop;

  // Zoom to fit: measure the column, then scale the frame down to it. A
  // measurement of zero — jsdom, or a first paint before layout — means
  // "do not scale", because guessing would be worse than true scale.
  useLayoutEffect(() => {
    const element = columnRef.current;
    if (!element) return undefined;
    const measure = () => setColumnWidth(element.clientWidth || 0);
    measure();
    const observer = observeSize(element, measure);
    return () => observer.disconnect();
  }, []);

  // Each frame's room: the whole column, or in a comparison its share of
  // the column less the bar between the two.
  const room = columnWidth > 0 ? columnWidth - (compare ? COMPARE_GUTTER : 0) : 0;
  const firstRoom = compare ? (room * compareSplit) / 100 : room;
  const secondRoom = room - firstRoom;
  const scaleFor = (available) =>
    fit && available > 0 ? Math.min(1, available / viewport.width) : 1;
  const scale = scaleFor(firstRoom);
  const compareScale = scaleFor(secondRoom);

  // The candidate lands on every frame on every change, and the overlay is
  // removed when the editor unmounts, so an abandoned edit leaves nothing
  // behind and the saved theme renders again.
  useEffect(() => {
    const scopes = [];
    if (frameRoot) {
      scopes.push({
        element: frameRoot,
        id: PREVIEW_SCOPE_ID,
        mode: compare ? 'light' : mode,
      });
    }
    if (compare && compareRoot) {
      scopes.push({ element: compareRoot, id: PREVIEW_COMPARE_SCOPE_ID, mode: 'dark' });
    }
    if (scopes.length > 0) applyThemePreview(themeDoc, { scopes });
  }, [themeDoc, mode, compare, stress, frameRoot, compareRoot]);
  useEffect(() => () => clearThemePreview(), []);

  // The stress fixtures. Both contexts are overridden by VALUE only — the
  // providers themselves keep running above, so nothing here touches the
  // document, the listeners, or the saved theme.
  const realConfig = useEventConfig();
  const realContent = useContent();
  // The fixture needs a day to hang its sessions on. A deployment that has
  // configured none still gets one, because a brand new deployment is
  // exactly who this preview is for.
  const stressDay = realConfig.eventConfig?.days?.[0]?.id ? null : STRESS_DAY;
  const stressConfig = useMemo(
    () => ({
      ...realConfig,
      eventConfig: {
        ...realConfig.eventConfig,
        name: STRESS_EVENT_NAME,
        ...(stressDay ? { days: [STRESS_DAY] } : null),
      },
    }),
    [realConfig, stressDay],
  );
  const stressContent = useMemo(() => {
    const realHeroTitle = realContent.getBlock?.('hero', 'title');
    const stressHeroTitle = {
      ...(realHeroTitle && untranslated(realHeroTitle)),
      id: realHeroTitle?.id ?? 'hero__title',
      section: 'hero',
      field: 'title',
      blockType: 'text',
      visible: true,
      value: STRESS_EVENT_NAME,
    };
    return {
      ...realContent,
      scheduleData: denseSchedule(
        realContent.scheduleData ?? [],
        realConfig.eventConfig?.days?.[0]?.id ?? STRESS_DAY.id,
      ),
      getBlock: (section, field) =>
        section === 'hero' && field === 'title'
          ? stressHeroTitle
          : realContent.getBlock?.(section, field),
      getSectionBlocks: (section) => {
        const blocks = realContent.getSectionBlocks?.(section) ?? [];
        if (section !== 'hero') return blocks;
        const withoutTitle = blocks.filter((block) => block?.field !== 'title');
        return [stressHeroTitle, ...withoutTitle];
      },
    };
  }, [realContent, realConfig]);
  const previewConfig = useMemo(
    // The draft stands in for the published theme too: the session page reads that one.
    () => ({ ...(stress ? stressConfig : realConfig), theme: themeDoc, publicTheme: themeDoc }),
    [realConfig, stress, stressConfig, themeDoc],
  );

  // The loading screen plays when a frame loads, on a replay (which loads
  // new frames), and when its own choice, the logo or the name changes; a
  // colour edit does not replay it.
  const introChoice = themeDoc?.loadingScreen;
  const introLogo = themeDoc?.logos?.primary;
  const introMark = themeDoc?.logos?.mark;
  const introName = previewConfig.eventConfig?.name;
  const introHtml = useMemo(
    () => loadingScreenHtml({
      theme: { loadingScreen: introChoice, logos: { primary: introLogo, mark: introMark } },
      eventName: introName,
      bucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ?? '',
      preview: true,
    }),
    [introChoice, introLogo, introMark, introName],
  );
  useEffect(() => {
    const stops = [playIntro(frameRoot, introHtml)];
    if (compare) stops.push(playIntro(compareRoot, introHtml));
    return () => stops.forEach((stop) => stop());
  }, [introHtml, frameRoot, compareRoot, compare]);

  // The warning reads the preview document, not the admin page. Fonts in
  // that document finish after the first paint, so the same theme is judged
  // again when a frame loads, swaps, or reports loading, loadingdone, or
  // loadingerror. Compare mode has two documents; both have to be ready.
  const previewDocuments = useMemo(
    () => [
      frameRoot?.ownerDocument,
      compare ? compareRoot?.ownerDocument : null,
    ].filter(Boolean),
    [frameRoot, compareRoot, compare],
  );
  useEffect(() => {
    const bump = () => setFontEpoch((value) => value + 1);
    const stops = [];
    for (const doc of previewDocuments) {
      const fonts = doc.fonts;
      if (!fonts?.addEventListener) continue;
      for (const type of ['loading', 'loadingdone', 'loadingerror']) {
        fonts.addEventListener(type, bump);
        stops.push(() => fonts.removeEventListener(type, bump));
      }
      let current = true;
      fonts.ready?.then?.(() => {
        if (current) bump();
      });
      stops.push(() => {
        current = false;
      });
    }
    // Rendering can see an unloaded face just before layout requests it.
    // Its loading event may then fire before this effect attaches. Resample
    // after subscribing so a held download is visible without waiting for
    // loadingdone / fonts.ready (which cannot arrive until it finishes).
    if (stops.length > 0) bump();
    return () => {
      for (const stop of stops) stop();
    };
  }, [previewDocuments]);
  const warnings = useMemo(() => {
    // The document object stays the same when a face finishes loading.
    // fontEpoch is the signal that its font set changed.
    void fontEpoch;
    return themeFallbackWarnings(themeDoc, { documents: previewDocuments });
  }, [themeDoc, previewDocuments, fontEpoch]);

  // Which pages can be offered depends on what the frame is showing: session
  // detail needs a session to open. The frame follows the same content, so
  // the list and the picture always agree.
  const shownSessions = stress ? stressContent.scheduleData : realContent.scheduleData;
  const offeredPages = (realConfig.features?.events === true ? ORGANIZATION_PROOF_PAGES : PROOF_PAGES).filter((page) => proofPath(page, shownSessions) && (!page.feature || realConfig.features[page.feature] === true));
  const page = offeredPages.find((entry) => entry.id === pageId) ?? offeredPages[0];
  const path = proofPath(page, shownSessions);

  const draftLabel = isDirty ? 'unpublished draft' : 'published theme';
  const sizeLabel = (frameScale) =>
    `${viewport.width}px${frameScale === 1 ? '' : ` at ${Math.round(frameScale * 100)}%`}`;
  const stressLabel = stress ? ' · stress test' : '';
  const identification = (frameMode, frameScale = scale) =>
    `${page.label} · ${frameMode} · ${sizeLabel(frameScale)}${stressLabel} · ${draftLabel}`;

  const compareColumns = `minmax(0, ${compareSplit}fr) ${COMPARE_GUTTER}px minmax(0, ${100 - compareSplit}fr)`;
  // The light frame's wrapper is there in both modes, so switching to the
  // comparison does not change the first frame's place in the tree.
  const frames = (
    <div
      className={compare ? 'grid' : ''}
      style={compare ? { gridTemplateColumns: compareColumns } : undefined}
    >
      <div id={lightPaneId} className="min-w-0">
        <PreviewFrame
          // A new replay count reloads the frame, so its movement plays again
          // on the page, size and mode already chosen.
          key={`light-${replay}`}
          path={path}
          scopeId={PREVIEW_SCOPE_ID}
          onReady={setFrameRoot}
          language={language}
          onLanguageChange={setLanguage}
          width={viewport.width}
          height={height}
          scale={scale}
          identification={identification(compare ? 'light' : mode)}
          title={`${page.label} preview, ${compare ? 'light' : mode} mode, ${viewport.width}px wide`}
        />
      </div>
      {compare ? (
        <PaneSplitter
          id={compareBarId}
          label="Resize the light and dark previews"
          valueText={`Light ${compareSplit}%, dark ${100 - compareSplit}%`}
          value={compareSplit}
          {...COMPARE_SPLIT}
          onChange={changeCompareSplit}
          controls={lightPaneId}
        />
      ) : null}
      {compare ? (
        <PreviewFrame
          key={`dark-${replay}`}
          path={path}
          scopeId={PREVIEW_COMPARE_SCOPE_ID}
          onReady={setCompareRoot}
          language={language}
          onLanguageChange={setLanguage}
          width={viewport.width}
          height={height}
          scale={compareScale}
          identification={identification('dark', compareScale)}
          title={`${page.label} preview, dark mode, ${viewport.width}px wide`}
        />
      ) : null}
    </div>
  );

  return (
    <div ref={columnRef} className="flex min-w-0 flex-col gap-xs">
      <div className="flex flex-wrap items-end gap-xs border-admin-rule-hairline border-b-admin-hairline pb-2xs">
        <div>
          <h2 className="font-admin-ui text-admin-lg font-bold text-admin-ink">Page preview</h2>
          <p className="text-admin-sm text-admin-ink-secondary">{styleName}</p>
        </div>
        <div className="min-w-[12rem] flex-1">
          <SelectField
            label="Page"
            value={page.id}
            onChange={setPageId}
            options={offeredPages.map((entry) => ({ value: entry.id, label: entry.label }))}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-xs">
        <ControlGroup
          label="Width to preview"
          value={viewportId}
          onChange={setViewportId}
          options={PREVIEW_VIEWPORTS.map((entry) => ({
            value: entry.id,
            label: entry.label,
          }))}
        />
        <ControlGroup
          label="Scale"
          value={fit}
          onChange={setFit}
          options={[
            { value: true, label: 'Fit' },
            { value: false, label: 'Actual size' },
          ]}
        />
        {/* Two previews of the same forme. Switching re-renders instantly,
            with no animation, because wayfinding is instant (§2.2). */}
        <div className="min-w-[12rem] flex-1">
          <SelectField
            label="Mode"
            value={compare ? 'compare' : mode}
            onChange={(value) => {
              if (value === 'compare') {
                setCompare(true);
                return;
              }
              setCompare(false);
              onModeChange(value);
            }}
            options={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
              { value: 'compare', label: 'Compare light and dark' },
            ]}
          />
        </div>
        <PreviewLanguageControl value={language} onChange={setLanguage} />
        <CheckboxField label="Stress test" checked={stress} onChange={setStress} />
        {compare ? (
          <button
            type="button"
            className={linkButtonClass}
            disabled={compareSplit === COMPARE_SPLIT.defaultValue}
            onClick={() => {
              changeCompareSplit(COMPARE_SPLIT.defaultValue);
              // The button turns off at the default; the bar keeps the focus.
              document.getElementById(compareBarId)?.focus();
            }}
          >
            Reset frame widths
          </button>
        ) : null}
      </div>

      {stress ? (
        <p className="text-admin-sm text-admin-ink-secondary">
          A made-up event name that wraps three times, and one day packed with{' '}
          {STRESS_SESSION_COUNT} sessions. Nothing here is saved or published — it
          is a harder page than any client will send, shown so you meet it now.
        </p>
      ) : null}

      {warnings.length > 0 ? (
        <Notice
          tone="caution"
          message={`This preview is not showing everything you asked for. ${warnings
            .map((warning) => warning.message)
            .join(' ')}`}
        />
      ) : null}

      {/* The providers are ALWAYS here, and only their value changes. A
          conditional wrapper would change the element tree and remount the
          frames, which would throw away the ids the scoped preview CSS is
          written against — the page would render unstyled for a beat and
          then not at all. */}
      <EventConfigContext.Provider value={previewConfig}>
        <ContentContext.Provider value={stress ? stressContent : realContent}>
          {frames}
        </ContentContext.Provider>
      </EventConfigContext.Provider>
    </div>
  );
}
