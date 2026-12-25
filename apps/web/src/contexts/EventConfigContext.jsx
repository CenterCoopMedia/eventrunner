// EventConfigProvider — outermost provider (ADR 0001, decision 4).
//
// First paint serves the committed snapshot (via the @generated alias);
// onSnapshot subscriptions to config/{event,features,theme} overlay it
// at runtime, so feature toggles, lifecycle dates, and theme changes take
// effect without a rebuild. The provider owns <style id="event-theme-runtime">
// (ADR 0001, decision 10): when config/theme arrives, its hex colors — data, never
// literals in this source — are converted to RGB-triple custom-property
// overrides of the same :root properties generated/theme.css defined.
// config/badges attaches on its first consuming route and stays for the
// provider session. publicSubscriptions.js also selects all streams for
// admin, preview, and unknown routes.
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import EventConfigContext from './eventConfigContextObject.js';

const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;
import {
  eventConfig as snapshotEventConfig,
  features as snapshotFeatures,
  theme as snapshotTheme,
} from '@generated/eventConfig.js';
import { subscribeConfigDoc } from '../lib/configSource.js';
import { IS_DEMO } from '../lib/demoMode.js';
import { resolveRootAttributes, writeSiteStyleAttributes } from '../lib/themeAttributes.js';
import { loadPresetRemaps, presetRemapsLoaded } from '../lib/presetRemaps.js';
import { startModeSync } from '../lib/modeRuntime.js';
import { composeDocumentTitle, subscribeRouteTitle } from '../lib/useDocumentTitle.js';
import { resolveShape, themePresetId } from 'shared/themeAppearance';
import { publicSubscriptionsForRoute } from '../lib/publicSubscriptions.js';
import { brandingSrc } from '../lib/mediaSource.js';

/** Pauses before a failed runtime theme load is tried again, in milliseconds. */
const THEME_RETRY_DELAYS = Object.freeze([2_000, 4_000, 8_000]);


const RUNTIME_STYLE_ID = 'event-theme-runtime';
const CONFIG_DOC_IDS = ['event', 'features', 'theme'];

// A live config/features doc is authoritative. Omitted flags are off
// except field performance monitoring, which requires an explicit opt-out.
const FEATURE_DEFAULTS = {
  ...Object.fromEntries(Object.keys(snapshotFeatures).map((key) => [key, false])),
  coreWebVitals: true,
};

function ensureRuntimeStyleElement() {
  let styleEl = document.getElementById(RUNTIME_STYLE_ID);
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = RUNTIME_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  return styleEl;
}

export function EventConfigProvider({ children, demoMode = IS_DEMO, pathname, search = '' }) {
  // One overlay slot per config doc; null = no runtime doc received yet, so
  // the committed snapshot value stands (fail-soft first paint).
  const [overlay, setOverlay] = useState({
    event: null,
    features: null,
    theme: null,
    badges: null,
  });

  // The static demo can replace only the presentation fields. It still uses
  // the committed synthetic event data, feature flags, logos, and header.
  // A client build never enables this state or exposes its setter.
  const [demoTheme, setDemoTheme] = useState(null);

  // Whether each doc's values are server-confirmed right now: 'confirmed',
  // 'cached', 'gone', or null before any answer. The overlay keeps its last
  // values either way (fail soft for every other consumer); a consumer that
  // must fail closed reads `available` instead.
  const [status, setStatus] = useState({ event: null, features: null, theme: null, badges: null });
  const [settled, setSettled] = useState([]);
  const subscriptionsRef = useRef(new Map());
  const needsBadges = publicSubscriptionsForRoute(pathname, search).includes('badges');

  useEffect(() => {
    const subscriptions = subscriptionsRef.current;
    for (const docId of CONFIG_DOC_IDS) {
      subscriptions.set(docId, subscribeConfigDoc(
        docId,
        (data) => {
          setOverlay((prev) => ({ ...prev, [docId]: data }));
        },
        (next) => {
          setStatus((prev) => (prev[docId] === next ? prev : { ...prev, [docId]: next }));
        },
        () => setSettled((prev) => prev.includes(docId) ? prev : [...prev, docId]),
      ));
    }
    return () => {
      for (const unsubscribe of subscriptions.values()) {
        if (typeof unsubscribe === 'function') unsubscribe();
      }
      subscriptions.clear();
    };
  }, []);

  useEffect(() => {
    const subscriptions = subscriptionsRef.current;
    if (!needsBadges || subscriptions.has('badges')) return;
    subscriptions.set('badges', subscribeConfigDoc(
      'badges',
      (data) => setOverlay((prev) => ({ ...prev, badges: data })),
      (next) => setStatus((prev) => (prev.badges === next ? prev : { ...prev, badges: next })),
    ));
    // Keep this stream on later routes; the provider owns its cleanup.
  }, [needsBadges]);

  const effectiveDemoTheme = useMemo(
    () =>
      demoMode && demoTheme
        ? {
            ...snapshotTheme,
            // NC Local's deployment overrides belong only to its demo style.
            // Comparing another preset must resolve that preset's own identity.
            ...(demoTheme.preset === snapshotTheme.preset ? {} : {
              fonts: {}, tokens: {}, radius: undefined,
              texture: undefined, density: undefined,
            }),
            ...demoTheme,
          }
        : null,
    [demoMode, demoTheme],
  );

  const value = useMemo(() => {
    const live =
      overlay.event || overlay.features || overlay.theme || overlay.badges;
    return {
      // Shallow (one-level) overlay by design: the CMS write path always
      // writes each config/{event,features,theme} doc in full (backend
      // invariant — see functions/src/cms for the admin write path), so a
      // runtime doc is expected to carry every top-level key it owns, not a
      // sparse patch. A doc that omits a nested object (e.g. config/theme
      // without `logos`) correctly keeps the snapshot's sibling value; a doc
      // that includes a nested object (e.g. `logos: {...}`) is expected to
      // include it in full, since this merge does not descend into it.
      eventConfig: overlay.event
        ? {
            ...snapshotEventConfig, ...overlay.event,
            // A removed locale must not come back from an older snapshot.
            contentLanguages: overlay.event.contentLanguages,
            // An older client config must not inherit the demo's account gate.
            historicalDemo: overlay.event.historicalDemo === true,
          }
        : snapshotEventConfig,
      // An omitted key in a live features doc uses the feature defaults.
      // Before that document arrives, render from the deployment snapshot.
      features: overlay.features
        ? { ...FEATURE_DEFAULTS, ...overlay.features }
        : snapshotFeatures,
      // Settings compare against stored values, including keys the runtime
      // document omitted and the UI filled from defaults.
      liveEventConfig: overlay.event,
      liveFeatures: overlay.features,
      theme: effectiveDemoTheme
        ? effectiveDemoTheme
        : overlay.theme
          // A live theme without one of these fields has the first value,
          // also when the build carries another: undoing the first choice
          // stores the theme without the field (#2055).
          ? { ...snapshotTheme, phoneHeader: undefined, homeLook: undefined, sessionPage: undefined, attendeesPage: undefined, ...overlay.theme }
          : snapshotTheme,
      // config/badges has no synthetic snapshot counterpart (badges are a
      // live-only feature, gated off by features.badges in M2) — overlay-only
      // by design, so this is null until a runtime doc lands; consumers must
      // handle null rather than assuming snapshot-first parity with the
      // other three docs.
      badges: overlay.badges,
      // The theme document the public page itself applies: the live document
      // alone over the build stylesheet, never merged with the snapshot (see
      // runtimeThemeDoc below). Admin previews of public content read this so
      // they draw what a reader sees.
      publicTheme: effectiveDemoTheme || overlay.theme || snapshotTheme,
      source: live ? 'live' : 'snapshot',
      // Per-document readiness. `source` above is an aggregate — it flips to
      // 'live' as soon as ANY of the four docs reports — which is fine for
      // "are we showing runtime values at all" but wrong for any consumer
      // that must know whether ITS doc has arrived (e.g. an admin form that
      // seeds itself once and then saves the doc whole: seeding from the
      // snapshot because a sibling doc reported first would silently revert
      // production values on save).
      sources: {
        event: overlay.event ? 'live' : 'snapshot',
        features: overlay.features ? 'live' : 'snapshot',
        theme: overlay.theme ? 'live' : 'snapshot',
        badges: overlay.badges ? 'live' : 'snapshot',
      },
      featuresStatus: status.features,
      // Whether each doc is live AND its current values were confirmed by
      // the server. `sources` stays 'live' after a doc is deleted, its
      // listener fails, or a retry answers from the cache, because the last
      // values keep rendering; this says they are not confirmed. The private attendee feed (issue #788) requires
      // available.features, so a deleted or failing config/features closes
      // it.
      available: {
        event: Boolean(overlay.event) && status.event === 'confirmed',
        features: Boolean(overlay.features) && status.features === 'confirmed',
        theme: Boolean(overlay.theme) && status.theme === 'confirmed',
        badges: Boolean(overlay.badges) && status.badges === 'confirmed',
      },
      // DemoBanner uses this setter to compare the shipped presets without a
      // Firestore write. It is null in every client build.
      setDemoTheme: demoMode ? setDemoTheme : null,
    };
  }, [demoMode, effectiveDemoTheme, overlay, status]);

  // THE document the rendering of the theme resolves from: the live one,
  // or the snapshot when there is none (appliedThemeDoc below, once its
  // overlay is written whole).
  //
  // Not `value.theme`. That one is the shallow overlay, and the shallow
  // overlay is right for the CONSUMERS of the context — a live doc that
  // omits `logos` should keep showing the snapshot's logos. It is wrong for
  // the four DOM writes below, because they have to agree with each other:
  // the runtime stylesheet has always been built from the live doc alone,
  // and resolving the attributes from a doc that still carries snapshot keys
  // makes the attribute and the custom property disagree. A live document
  // naming a preset and nothing else would then get `--texture: paper` from
  // the preset and `data-texture="flat"` left over from the build.
  //
  // The demo is different on purpose: it changes only the style and mode, so
  // it keeps the snapshot's header and logo fields while it compares presets.
  const runtimeThemeDoc = effectiveDemoTheme || overlay.theme;

  // THE DOCUMENT THE PAGE SHOWS: the one whose overlay was last written
  // whole. The root attributes below (data-theme, data-motif-set,
  // data-texture, data-density) pick the palette and the motif blocks in the
  // generated stylesheet, and the runtime overlay carries the faces and the
  // component tokens. Applying the attributes from the live document while
  // the overlay still waited for the remaps showed the new palette under the
  // build style's faces — for a moment, or for good when the chunk never
  // landed (adversarial review, 2026-09-24). So the attributes read this
  // state, which moves only when the overlay does, and the two change
  // together.
  const [appliedThemeDoc, setAppliedThemeDoc] = useState(snapshotTheme);
  const [fallbackThemeDoc, setFallbackThemeDoc] = useState(null);
  // A failed chunk load is tried again, a bounded number of times; each
  // tick re-runs the overlay effect below.
  const [themeLoadRetry, setThemeLoadRetry] = useState(0);
  const themeLoadAttempts = useRef(0);

  // Runtime theme override (ADR 0001, decision 10). The element exists from mount so the
  // ownership contract holds even before config/theme arrives; its content is
  // only the properties the runtime doc validly overrides — everything else
  // keeps the build-time value from generated/theme.css.
  //
  // The build stylesheet covers the first paint. A live or demo override
  // loads the runtime CSS builder and, for a named style, the preset remaps.
  // Install the finished CSS before changing the root attributes or mode.
  useEffect(() => {
    const styleEl = ensureRuntimeStyleElement();
    if (!runtimeThemeDoc) {
      styleEl.textContent = '';
      setAppliedThemeDoc(snapshotTheme);
      return undefined;
    }
    let cancelled = false;
    let timer = null;
    const remaps = themePresetId(runtimeThemeDoc) && !presetRemapsLoaded()
      ? loadPresetRemaps()
      : null;
    const runtimeModule = import('../lib/themeCss.js').then((runtime) => {
      if (!runtime) throw new Error('The runtime theme stylesheet module did not load.');
      return runtime;
    });
    Promise.all([runtimeModule, remaps]).then(([runtime]) => {
      if (cancelled) return;
      styleEl.textContent = runtime.buildRuntimeThemeCss(runtimeThemeDoc);
      themeLoadAttempts.current = 0;
      setAppliedThemeDoc(runtimeThemeDoc);
    }, () => {
      if (cancelled) return;
      if (themeLoadAttempts.current >= THEME_RETRY_DELAYS.length) {
        setFallbackThemeDoc(runtimeThemeDoc);
        return;
      }
      const delay = THEME_RETRY_DELAYS[themeLoadAttempts.current];
      themeLoadAttempts.current += 1;
      timer = setTimeout(() => setThemeLoadRetry((tick) => tick + 1), delay);
    }).catch(() => {
      if (!cancelled) {
        setFallbackThemeDoc(runtimeThemeDoc);
        console.error('Could not build the runtime theme stylesheet.');
      }
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [runtimeThemeDoc, themeLoadRetry]);

  // Event-neutral shell title: snapshot name first, runtime name when it
  // lands. A route that names itself (useDocumentTitle) composes in front
  // of it, in the SAME shape the server writes into the served HTML
  // (functions/src/public/og.cjs) — otherwise the tab would visibly change
  // from the page's own title to the bare event name the moment the app
  // finished booting.
  useEffect(() => {
    const apply = () => {
      const title = composeDocumentTitle(value.eventConfig.name);
      if (title !== undefined) document.title = title;
    };
    apply();
    return subscribeRouteTitle(apply);
  }, [value.eventConfig.name]);

  // The tab icon follows config/theme.logos.favicon. routeMeta writes it
  // into each public page it serves (functions/src/public/og.cjs); this
  // covers the app-shell routes it does not serve and a favicon saved
  // while the page is open. Only a runtime document applies: the build
  // snapshot could hold an older icon than the one the server just wrote.
  // A cleared slot restores the shell's placeholder.
  const favicon = runtimeThemeDoc
    ? brandingSrc(runtimeThemeDoc.logos?.favicon) ?? brandingSrc('branding/favicon.svg')
    : null;
  useEffect(() => {
    const link = document.querySelector('link[rel="icon"]');
    if (!favicon || !link || link.getAttribute('href') === favicon) return;
    link.removeAttribute('type');
    link.setAttribute('href', favicon);
  }, [favicon]);

  // Mirror the RESOLVED texture onto the document element so the
  // .page-surface rule in index.css can gate on it — CSS custom properties
  // can't be tested for equality in a selector (ADR 0001, decision 10).
  //
  // Resolved, not raw: a preset states its own texture (brief §4), and
  // config/theme.texture only overrides it. A document that names a preset
  // and omits the field has no `texture` to read, so the raw value left the
  // attribute holding whatever the build shipped — Field Guide's paper
  // rendered flat. resolveShape is the path the generator writes --texture
  // through, the path buildRuntimeThemeCss writes it through, and the path
  // the admin preview writes the attribute through, so all four agree by
  // construction.
  const texture = resolveShape(appliedThemeDoc).texture;
  useBeforePaint(() => {
    if (texture) document.documentElement.dataset.texture = texture;
    else delete document.documentElement.dataset.texture;
  }, [texture]);

  // The preset's density, mirrored the same way and for the same reason
  // (brief §4, §6.1). This is the density every page renders at unless a
  // page states its own; a page that does writes `data-density` on its own
  // <article> (components/SystemPage.jsx), and the [data-density] block
  // nearest an element is the one that wins for it.
  const density = resolveShape(appliedThemeDoc).density;
  useBeforePaint(() => {
    if (density) document.documentElement.dataset.density = density;
    else delete document.documentElement.dataset.density;
  }, [density]);

  // Which preset, and which motif set (design brief §3.4, §3.8).
  //
  // Both are attributes for the same reason: a theme remaps custom
  // properties, and a custom property cannot rewrite the asset a second
  // custom property points at. The generated stylesheet carries one block
  // per (data-theme, data-mode) pair and one per data-motif-set value, and
  // these two attributes pick which block wins.
  //
  // A document that names no preset gets no data-theme attribute at all, so
  // it keeps rendering the attribute-free baseline — which is exactly what
  // it rendered before presets existed.
  //
  // Every root attribute here is written before the browser paints: a style's
  // own rules select on data-theme, and a page that drew first without it
  // moved when the attribute arrived (issue 550).
  useBeforePaint(() => {
    const root = document.documentElement;
    const { theme, motifSet, noHyphenation, imageTreatment, themeOptions } = resolveRootAttributes(appliedThemeDoc);
    if (theme) root.dataset.theme = theme;
    else delete root.dataset.theme;
    root.dataset.motifSet = motifSet;
    root.toggleAttribute('data-no-hyphenation', noHyphenation);
    if (imageTreatment) root.dataset.imageTreatment = imageTreatment;
    else delete root.dataset.imageTreatment;
    if (themeOptions) root.dataset.themeOptions = themeOptions;
    else delete root.dataset.themeOptions;
  }, [appliedThemeDoc]);

  // The site style's attributes (issue 2055) are written before the browser
  // paints: the look and the movement read them, so a card or headline that
  // drew first would move when they arrived. The server render of the demo
  // snapshot writes them into its HTML instead, and has no layout effects.
  useBeforePaint(() => {
    writeSiteStyleAttributes(document.documentElement, resolveRootAttributes(appliedThemeDoc).siteStyle);
  }, [appliedThemeDoc]);

  // Light or dark (design brief §3.3). config/theme.mode states the policy;
  // this writes data-mode on <html>, which is what picks between the two
  // color blocks in the generated stylesheet. Under the 'system' policy the
  // subscription stays open, so the page follows the reader's setting when
  // it changes. A document with no `mode` renders light. The mode reads the
  // document last written whole, like the root attributes above, so a new
  // mode never lands on the old style while the overlay waits.
  const mode = appliedThemeDoc.mode;
  useBeforePaint(() => startModeSync(mode), [mode]);

  const liveDataReady = (demoMode || CONFIG_DOC_IDS.every((docId) => settled.includes(docId)))
    && (runtimeThemeDoc == null || runtimeThemeDoc === appliedThemeDoc || runtimeThemeDoc === fallbackThemeDoc);
  const contextValue = useMemo(() => ({ ...value, liveDataReady }), [value, liveDataReady]);
  return (
    <EventConfigContext.Provider value={contextValue}>
      {children}
    </EventConfigContext.Provider>
  );
}

export function useEventConfig() {
  const ctx = useContext(EventConfigContext);
  if (!ctx) {
    throw new Error('useEventConfig must be used inside <EventConfigProvider>.');
  }
  return ctx;
}

export default EventConfigContext;
