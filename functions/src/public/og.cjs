'use strict';

const { getEventPhase, httpsUrlHref, isValidCalendarDate, registrationClosed } = require('shared/config');
const { parseEventPublicBase } = require('shared/config/publicBase');
const { joinEventPath } = require('shared/config/publicPath');
const { siteCoOrganizers } = require('shared/siteCoOrganizers');
const { safeUrlHref } = require('shared/urlSafety');
const { writeLoadingScreen } = require('shared/loadingScreen');
const { sessionPlainTitle } = require('shared/sessionCancelled');
const { CURRENCY_EXPONENTS, publishedTicketCatalog } = require('shared/ticketCommerce');
const { hasDayLeft } = require('../ticketing/ticketArrivals.cjs');

/**
 * The two server-rendered metadata functions. `updatesMeta` (below) covers
 * `/updates/**`; `routeMeta` (further down, M7 issue 4) covers every other
 * public route. They share one mechanism — self-fetch the deployed
 * `index.html`, substitute the head tags, serve it — and one per-container
 * template cache, so the deploy ordering note below governs both.
 *
 * updatesMeta — SSR OG-tag function for individual update posts (issue #27).
 * Config-driven port of the reference
 * implementation's `updatesMeta`.
 *
 * Social crawlers (Facebook/Slack/Twitter-Bluesky link unfurlers, etc.) do
 * not execute JavaScript, so the SPA's client-rendered `<title>`/meta tags
 * never reach them — every update link would unfurl with the same generic
 * card. This function serves the SAME hosting HTML a browser gets, with
 * per-post `<title>`/OG/Twitter meta tags substituted in, so a crawler
 * hitting `/updates/:id` sees a correct preview while a real browser still
 * gets the ordinary SPA shell (the injected tags do not change how React
 * boots or routes — `<head>` content is inert to client-side routing).
 *
 * Self-fetch-template mechanism (ports as-is): rather than bundling a copy
 * of `index.html` into the function — which would drift the moment a
 * frontend deploy changes a Vite-hashed asset filename — this fetches the
 * deployed `index.html` from the site's native Hosting origin and treats
 * that as the template. The copy is held per container and REVALIDATED
 * against hosting's ETag rather than trusted for a fixed span, so a
 * deploy is noticed within seconds and a hot container still does no
 * body transfer between deploys ({@link fetchTemplate}). No deploy restarts
 * these functions after hosting; the revalidation is the whole changeover.
 *
 * Gated behind `config/features.updates`, same flag-gate pattern as
 * buildSchedulePdf (functions/src/schedule/pdf.cjs) — a disabled feature
 * answers not-found rather than describing content the event has turned
 * off. Post lookup requires `visible === true` STRICTLY, not `!== false`:
 * this handler runs on the Admin SDK, which bypasses firestore.rules
 * entirely, so a doc with the field merely absent (never explicitly set
 * true) must not read as published.
 */

/**
 * How long a just-checked template is trusted without asking hosting
 * again. Not a time-to-live: past the floor the cache is REVALIDATED, not
 * discarded, so the usual answer is a 304 with no body.
 *
 * The floor exists only so a burst — a crawl, or a page that fans out into
 * several requests — does not turn into one conditional request each. Ten
 * seconds is the whole window in which a deploy's new `index.html` can go
 * unnoticed, which is what makes a hosting deploy that does not redeploy
 * these functions survivable rather than a five-minute outage.
 */
const TEMPLATE_REVALIDATE_FLOOR_MS = 10 * 1000;

/**
 * How long the self-fetch waits before it gives up and answers from what
 * this container already holds.
 *
 * The request being served is a page load, and hosting is one hop away, so
 * three seconds is already far past a healthy response. Without a deadline
 * a stalled connection would hold the reader until the function's own
 * timeout — tens of seconds spent to end up serving the same held copy the
 * abort reaches in three.
 */
const TEMPLATE_FETCH_TIMEOUT_MS = 3000;

let templateCache = null; // { html, etag, loadedAt }

/** Test hook: drop the per-container template cache. */
function resetTemplateCacheForTest() {
  templateCache = null;
}

/** The last template this container fetched, or null. */
function lastKnownTemplate() {
  return templateCache ? templateCache.html : null;
}

/**
 * Self-fetch the deployed hosting `index.html` as the SSR template, held
 * per container and revalidated against hosting with `If-None-Match`.
 *
 * The build stamps a new ETag on every hosting deploy, so a 304 means the
 * held copy is still the live one and a 200 means it is not. That is what
 * keeps a container from serving an `index.html` whose Vite-hashed asset
 * files the current release no longer has — the failure the flat cache
 * this replaces could sustain for its whole TTL.
 *
 * Stale-if-error: once a template has been fetched, a hosting request that
 * fails or answers non-2xx serves the held copy rather than throwing.
 * routeMeta is the catch-all rewrite, so a hiccup between the function and
 * hosting must not take the site down; the held copy is at most one deploy
 * behind, and the alternative is a 5xx for every page.
 *
 * `forceRefresh` skips both the floor and the conditional request (used by
 * tests, and available to an operator debugging a stale-template report).
 *
 * @param {{ publicBase: string, now?: () => number, forceRefresh?: boolean,
 *           fetchImpl?: typeof fetch }} args
 * @returns {Promise<string>}
 * @throws only when nothing has ever been fetched — a first request that
 *   cannot reach hosting has no honest answer, and fabricated HTML is not
 *   one
 */
async function fetchTemplate({
  publicBase,
  now = Date.now,
  forceRefresh = false,
  fetchImpl = fetch,
  timeoutMs = TEMPLATE_FETCH_TIMEOUT_MS,
}) {
  if (!forceRefresh && templateCache && now() - templateCache.loadedAt < TEMPLATE_REVALIDATE_FLOOR_MS) {
    return templateCache.html;
  }
  const conditional = !forceRefresh && templateCache && isNonEmptyString(templateCache.etag);
  const init = {
    // A connection that stalls rather than fails is the worst case here: a
    // fetch with no deadline holds the request until the FUNCTION's timeout,
    // so a reader waits tens of seconds for a page this container could
    // have answered from the copy in its own memory. The abort makes a
    // stall look like every other failure, which is already handled.
    signal: AbortSignal.timeout(timeoutMs),
    ...(conditional ? { headers: { 'If-None-Match': templateCache.etag } } : {}),
  };

  let res;
  try {
    res = await fetchImpl(joinEventPath(publicBase, '/index.html'), init);
  } catch (err) {
    // Includes the abort above: a stalled hosting connection is a failed
    // one as far as this function is concerned.
    if (templateCache) return templateCache.html;
    throw err;
  }

  if (res.status === 304 && templateCache) {
    // Unchanged: keep the body, and restart the floor so the next burst
    // does not revalidate again.
    templateCache = { ...templateCache, loadedAt: now() };
    return templateCache.html;
  }
  if (!res.ok) {
    if (templateCache) return templateCache.html;
    throw new Error(`self-fetch of index.html failed: HTTP ${res.status}`);
  }
  const html = await res.text();
  const etag = typeof res.headers?.get === 'function' ? res.headers.get('etag') : null;
  templateCache = { html, etag: isNonEmptyString(etag) ? etag : null, loadedAt: now() };
  return html;
}

// ------------------------------------------------------------------ pure

/** @param {*} v @returns {boolean} */
function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * Escape a string for safe interpolation into an HTML attribute value
 * (meta `content="..."`) or text node. `&` first, so escaping the other
 * characters cannot introduce a second `&` that later decodes wrong.
 *
 * @param {*} value
 * @returns {string}
 */
function escapeHtml(value) {
  const s = typeof value === 'string' ? value : '';
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Resolve the meta values for one response: either a specific update's
 * meta (when the doc exists and is visible) or the event-level fallback
 * (missing doc, hidden doc, or no id requested at all — e.g. `/updates`
 * itself, which is a list page with no single post to describe).
 *
 * @param {{ event: object | null, update: object | null, canonicalUrl: string }} args
 * @returns {{ title: string, description: string, url: string, siteName: string }}
 */
function resolveMeta({ event, update, canonicalUrl }) {
  const siteName = isNonEmptyString(event?.name) ? event.name.trim() : 'Event updates';
  if (update && isNonEmptyString(update.title)) {
    return {
      title: `${update.title.trim()} · ${siteName}`,
      description: excerpt(update.body) || eventMetaDescription(event),
      url: canonicalUrl,
      siteName,
    };
  }
  return {
    title: siteName,
    description: eventMetaDescription(event),
    url: canonicalUrl,
    siteName,
  };
}

const TITLE_RE = /<title>[\s\S]*?<\/title>/i;
const HEAD_CLOSE_RE = /<\/head>/i;

// `pageLanguage` is the language the page's own words load in, when its record
// text stays English. The app waits for that language before its first draw
// (apps/web/src/contexts/PublicLanguageProvider.jsx).
function setDocumentLanguage(template, language, pageLanguage) {
  const page = pageLanguage && pageLanguage !== language ? ` data-page-language="${escapeHtml(pageLanguage)}"` : '';
  return template.replace(/<html\b([^>]*)>/i, (_, attributes) => {
    const rest = attributes.replace(/\slang\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '');
    return `<html lang="${escapeHtml(language)}"${page}${rest}>`;
  });
}

/**
 * Inject per-post OG/Twitter meta tags (and replace `<title>`) into the
 * self-fetched hosting template. Every interpolated value is
 * {@link escapeHtml}-escaped — `update.title`/`update.body` are admin
 * editorial content, not attacker input, but a title containing `"` or
 * `<` must not break the tag it is injected into either way.
 *
 * @param {{ template: string, meta: { title: string, description: string,
 *           url: string, siteName: string } }} args
 * @returns {string}
 */
function buildOgHtml({ template, meta }) {
  const title = escapeHtml(meta.title);
  const description = escapeHtml(meta.description);
  const url = escapeHtml(meta.url);
  const siteName = escapeHtml(meta.siteName);

  const tags = [
    `<title>${title}</title>`,
    ...(description ? [`<meta name="description" content="${description}">`] : []),
    ...(meta.canonical ? [`<link rel="canonical" href="${url}">`] : []),
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:site_name" content="${siteName}">`,
    `<meta property="og:type" content="article">`,
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${title}">`,
    `<meta name="twitter:description" content="${description}">`,
  ].join('\n    ');

  let html = withIcon(meta.language ? setDocumentLanguage(template, meta.language, meta.pageLanguage) : template, meta.icon);
  // Replace an existing <title> rather than doubling it — most SPA
  // templates ship a static one for first paint before hydration.
  // Replacer FUNCTIONS, not replacement strings: escapeHtml does not touch
  // `$`, so a title carrying `$&` would otherwise be read as a replacement
  // pattern and inject the matched text instead of itself.
  html = TITLE_RE.test(html) ? html.replace(TITLE_RE, () => `<title>${title}</title>`) : html;
  const metaOnly = tags.replace(/^<title>.*<\/title>\n\s*/, '') + oldCopyTag(meta.oldCopy)
    + contentVersionsTag(meta.contentVersions, escapeHtml) + pitchCallTag(meta.pitchCall, escapeHtml) + ticketButtonTag(meta.ticketButton, escapeHtml) + liveUpdatesTag(meta.hasLiveUpdates);
  html = HEAD_CLOSE_RE.test(html)
    ? html.replace(HEAD_CLOSE_RE, () => `    ${metaOnly}\n  </head>`)
    : `${html}\n${metaOnly}`;
  return html;
}

/** Update id from the request: `/updates/:id` path, or `?id=`. */
function requestedUpdateId(req) {
  const pathMatch = typeof req.path === 'string' ? req.path.match(/^\/updates\/([^/?#]+)/) : null;
  let id = req.query?.id;
  if (pathMatch) {
    try {
      id = decodeURIComponent(pathMatch[1]);
    } catch {
      return null; // a malformed escape
    }
  }
  // An id that cannot be a document id (a slash, a dot segment) is no update:
  // the handler then serves the event-level tags, as for a missing document.
  return isValidDocId(id) ? id : null;
}

// -------------------------------------------------------------------- http

const { methodNotAllowed, notFound, internal } = require('../core/errors.cjs');
const { requestedContentLanguage } = require('../core/http.cjs');
const {
  LIGHT_VIEW_PATH,
  SYSTEM_PAGE_ROUTES,
  isCanonicalPagePath,
  siteHasRoute,
  systemPageIdForPath,
} = require('shared/routing');
const { pageHeading, isPublicPage } = require('shared/page');
const { isKnownTimeZone, zoneOffsetMinutes } = require('shared/eventDateTime');
const {
  EVENTS_PATH, SMALL_EVENTS_COLLECTION, hasEventPage, isEventsPath, smallEventSlugError,
} = require('shared/smallEvent');
const { metaExcerpt: excerpt, eventMetaDescription } = require('shared/pageMetadata');
const { homepageMetadata } = require('shared/homepageMetadata');
const {
  contentLanguages, resolveContentVariant, resolveEventText, selectContentLanguage, publicRouteUrls, publishedSpanishSections,
} = require('shared/contentLanguages');
const { resolveDisplayVariant } = require('shared/builtInSpanish');
const { withContentLanguage } = require('shared/languageUrls');
const { withSettings } = require('shared/settingsContent');
const { isValidDocId } = require('../cms/store.cjs');
const { readComingSoon } = require('../cms/launch.cjs');
const {
  readOldCopy, oldCopyTag, readContentVersions, contentVersionsTag, readNewerPitchCall, pitchCallTag, readTicketButton, ticketButtonTag, readHasLiveUpdates, liveUpdatesTag,
} = require('./oldCopy.cjs');

/**
 * @param {{ db: FirebaseFirestore.Firestore, getConfig: () => Promise<object>, hostingBase?: string,
 *           fetchTemplateFn?: typeof fetchTemplate, now?: () => number,
 *           log?: Pick<Console, 'error'> }} deps
 */
function createUpdatesMetaHandler({
  db,
  getConfig,
  hostingBase,
  fetchTemplateFn = fetchTemplate,
  now = Date.now,
  log = console,
}) {
  return async function updatesMeta(req, res) {
    if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);

    try {
      const config = await getConfig();
      // Same flag-gate pattern as buildSchedulePdf (functions/src/schedule/
      // pdf.cjs): a disabled feature answers not-found, not a crawl of
      // whatever content happens to still exist in Firestore.
      if (config?.features?.updates !== true) {
        return notFound(res, 'Updates are not enabled for this event.');
      }

      const { publicBase, origin, mount } = parseEventPublicBase(config?.tierA?.publicUrl ?? undefined);
      if (!publicBase) {
        return internal(res, 'The site is not configured with a public URL.');
      }

      const id = requestedUpdateId(req);
      let update = null;
      // While the coming-soon page shows, an update link previews as the site (#1817).
      if (id && !(await readComingSoon(db))) {
        // Live cmsUpdates doc only, and STRICTLY visible === true — the
        // Admin SDK bypasses firestore.rules entirely, so an absent
        // `visible` field must not read as published (a `!== false` check
        // would treat a doc mid-write, before the field is set, as
        // published). Same visibility contract as every other cms* read.
        const snap = await db.collection('cmsUpdates').doc(id).get();
        if (snap.exists && snap.data()?.visible === true) update = snap.data();
      }

      const path = id ? `/updates/${encodeURIComponent(id)}` : '/';
      const urls = publicRouteUrls(path, update, 'update', config.event);
      const canonicalUrl = !id && !mount ? origin : joinEventPath(publicBase, urls.en);
      const meta = resolveMeta({ event: config.event, update, canonicalUrl });
      // Update posts have no Spanish text, so the card says English.
      const selected = selectContentLanguage(config.event, requestedContentLanguage(req));
      meta.language = urls[selected] ? selected : 'en';
      meta.pageLanguage = selected;
      meta.canonical = Boolean(update);
      meta.icon = resolveIcon({ config, publicBase });

      const template = withLoadingScreen(await fetchTemplateFn({ publicBase: hostingBase || publicBase, now }), { config, mount });
      const oldCopy = readOldCopy({ db, template, log });
      [meta.oldCopy, meta.contentVersions, meta.pitchCall, meta.ticketButton, meta.hasLiveUpdates] = await Promise.all([
        oldCopy, oldCopy.then((mark) => readContentVersions({ db, oldCopy: mark, log })), readNewerPitchCall({ db, template, log }),
        readTicketButton({ db, config, now, log }), readHasLiveUpdates({ db, config, log }),
      ]);
      const html = buildOgHtml({ template, meta });

      res.status(200);
      res.set('Content-Type', 'text/html; charset=utf-8');
      res.set('Content-Language', meta.language);
      res.send(html);
    } catch (err) {
      log.error('updatesMeta failed', err);
      internal(res, 'The page preview could not be generated.');
    }
  };
}

// -------------------------------------------------- per-route metadata

/**
 * `routeMeta` — the same self-fetch-template mechanism above, applied to
 * every public route instead of only `/updates/:id` (M7 issue 4).
 *
 * Why it exists: `firebase.json` used to rewrite every route except
 * `/updates/**` straight to the static `index.html`, so the only tags any
 * crawler ever saw were the shell's — one generic title for the whole
 * site. The tags the app sets after boot are invisible to a link unfurler
 * and to a search crawler that does not run the page's script. So the
 * server has to put the right tags in the bytes it sends.
 *
 * What it costs, stated plainly: one function invocation on the request
 * path for the FIRST load of a public route. Three things keep that from
 * being a per-reader cost. The response carries {@link ROUTE_CACHE_CONTROL},
 * so the Hosting CDN answers repeat traffic for the same URL rather than
 * the function. The template is the revalidated per-container copy
 * updatesMeta also uses, so a hot container transfers no body between
 * deploys. And the config read is the shared 5-minute container cache
 * (core/config.cjs).
 *
 * Nothing here answers 5xx once a template has been fetched. The site's
 * whole front door is this function: a hosting hiccup, a config read that
 * fails, or an unset `EVENT_PUBLIC_URL` each degrade to the plain shell,
 * which still boots the app and reads its own configuration.
 *
 * Hosting rewrites `/index.html` directly to the static app shell, ahead
 * of this function. The homepage itself reaches the function.
 *
 * Authenticated and account routes are NOT rewritten here (see
 * `firebase.json`): they carry nothing to describe, a crawler has no
 * business indexing them, and routing them through a function would spend
 * an invocation to say nothing.
 */

/**
 * Cache-Control for a routeMeta response.
 *
 * `max-age=0, must-revalidate` — the browser revalidates, and may not fall
 * back to its stored copy when revalidation fails. The shell names hashed
 * asset files, so a copy held across a deploy is the classic way to serve a
 * page whose scripts no longer exist; `max-age=0` alone still permits a
 * cache to serve it stale under pressure, which is the same failure by
 * another route. There is no `stale-while-revalidate` here for that reason.
 *
 * `s-maxage=300` — the Hosting CDN holds it for five minutes, the same
 * window the config container cache uses, and a hosting deploy clears it.
 * A publish reaches social previews within that window rather than at the
 * next cold start.
 */
const ROUTE_CACHE_CONTROL = 'public, max-age=0, s-maxage=300, must-revalidate';
// A short shared cache absorbs repeated requests during a metadata outage.
const DEGRADED_ROUTE_CACHE_CONTROL = 'public, max-age=0, s-maxage=15, must-revalidate';

/** Ceiling on a request path before it is even parsed. */
// Allow percent-encoded organization IDs within the CMS document-ID limit.
const MAX_ROUTE_PATH_LENGTH = 4096;

/**
 * A record id or slug this handler will look up. Anything else is not a
 * lookup miss, it is a request that never reaches Firestore: the Admin SDK
 * throws on an id shaped outside this, and an unbounded segment is an
 * unbounded query key.
 */
const ROUTE_KEY_RE = /^[A-Za-z0-9_-]{1,128}$/;
// Enough for an event's real readers. Scanner misses stay within this many copies.
const ROUTE_META_MAX_INSTANCES = 20;

function routeMetaRuntimeOptions(region) {
  return { region, maxInstances: ROUTE_META_MAX_INSTANCES };
}

/**
 * The route path a request names, normalized: no query, no fragment, no
 * repeated or trailing separators, each segment percent-decoded.
 *
 * Hosting receives the app-relative path after the client router strips the
 * mount. An app route can begin with the same segment as the mount.
 *
 * Case is preserved. A `cmsSchedule` doc id may carry capitals, and a page
 * `path` is matched exactly against the stored value.
 *
 * @param {{ path?: string, url?: string }} req
 * @returns {string} `/` or `/a`, `/a/b`
 */
function requestedRoutePath(req) {
  const raw = typeof req?.path === 'string' && req.path
    ? req.path
    : (typeof req?.url === 'string' && req.url ? req.url : '/');
  const withoutQuery = raw.split('?')[0].split('#')[0].slice(0, MAX_ROUTE_PATH_LENGTH);
  const segments = withoutQuery
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      let decoded;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        return segment;
      }
      // A `%2F` must not smuggle a second segment past the split above.
      return decoded.includes('/') ? segment : decoded;
    });
  return segments.length > 0 ? `/${segments.join('/')}` : '/';
}

/**
 * What the route is about, read from live documents only.
 *
 * A SYSTEM PAGE IS RESOLVED BY ITS ID, A GENERIC PAGE BY ITS PATH. That is
 * the same split the navigation and the sitemap make, through the same
 * shared map (`SYSTEM_PAGE_ROUTES`), and for the same reason: a system
 * page's `path` is a copy of a fact that lives in App.jsx, so a legacy or
 * hand-edited document can carry a path no route mounts. Resolving
 * `/schedule` by path would then find nothing and describe a working
 * built-in route as a page that does not exist — noindex, no canonical,
 * no title — which is worse than the drift itself.
 *
 * Whether a page is public at all — visible, with its route's feature on —
 * is `shared/page isPublicPage`, the same read the header navigation and
 * the sitemap builder make. Visibility is checked STRICTLY (`=== true`)
 * there, for the reason updatesMeta states: this runs on the Admin SDK,
 * which bypasses firestore.rules, so a document with the field merely
 * absent must not read as published. The route's own feature gate is still
 * applied ahead of every lookup below, because the detail routes have no
 * page document to ask.
 *
 * A detail route whose record does not resolve returns null rather than
 * falling back to its parent listing — a link to a speaker who has been
 * removed is not the speakers page, and describing it as one would put a
 * directory title under a person's URL.
 *
 * @param {{ db: FirebaseFirestore.Firestore, config: object, path: string }} args
 * @returns {Promise<{ kind: 'page'|'session'|'speaker'|'sponsor'|'events'|'small-event', doc: object } | null>}
 */
async function resolveRouteSubject({ db, config, path }) {
  const segments = path === '/' ? [] : path.slice(1).split('/');
  const [first, second] = segments;
  const features = (config && config.features) || {};
  if (path === '/schedule/mine' || (first === 'attendees' && features.publicAttendeeProfiles !== true)) return null;

  // The app draws "Page not found" at a conference address of a small events site.
  if (!siteHasRoute(path, features)) return null;

  // The feature gate belongs to the ROUTE, so it is read off the system
  // map and applied before any lookup. A route whose flag is off describes
  // nothing: the app renders a disabled state there, and a card that
  // advertises content the event has turned off is worse than no card.
  const systemId = systemPageIdForPath(path);
  if (systemId) {
    const gate = SYSTEM_PAGE_ROUTES[systemId].feature;
    if (gate !== null && features[gate] !== true) return null;
  }

  // An organizer site: its front page and its events. With the feature off,
  // / is the conference home page and /events an ordinary page address.
  if (features.events === true && (path === '/' || isEventsPath(path))) {
    const organizerSnap = await db.collection('config').doc('organizer').get();
    const organizer = organizerSnap.exists ? organizerSnap.data() : null;
    if (path === '/' || path === EVENTS_PATH) return { kind: 'events', doc: {}, organizer };
    if (segments.length !== 2 || smallEventSlugError(second)) return null;
    const snap = await db.collection(SMALL_EVENTS_COLLECTION).doc(second).get();
    const data = snap.exists ? snap.data() : null;
    return hasEventPage(data) ? { kind: 'small-event', doc: data, organizer } : null;
  }

  if (segments.length === 2 && first === 'sponsors') {
    if (features.sponsors !== true || !isValidDocId(second)) return null;
    const snap = await db.collection('cmsOrganizations').doc(second).get();
    const data = snap.exists ? snap.data() : null;
    return data && data.visible === true ? { kind: 'sponsor', doc: data } : null;
  }

  // The two detail routes own their second segment outright: `schedule`
  // and `speakers` are reserved (shared/routing), so no page document can
  // sit under either prefix and there is nothing to fall through to.
  if (segments.length === 2 && (first === 'speakers' || first === 'schedule')) {
    if (!ROUTE_KEY_RE.test(second)) return null;
    if (first === 'speakers') {
      // `speakers_public` is the projection, and only an approved speaker
      // has one — presence IS publication (speakers/projection.cjs).
      const snap = await db.collection('speakers_public').where('slug', '==', second).limit(1).get();
      const doc = snap.docs[0];
      return doc ? { kind: 'speaker', id: doc.id, doc: doc.data() } : null;
    }
    const snap = await db.collection('cmsSchedule').doc(second).get();
    const data = snap.exists ? snap.data() : null;
    return data && data.visible === true ? { kind: 'session', doc: data } : null;
  }

  // A system LISTING route: read the document by id, never by path.
  if (systemId && segments.length <= 1) {
    const snap = await db.collection('cmsPages').doc(systemId).get();
    // The id is the document's own: not every stored record repeats it as a field.
    const page = snap.exists ? { ...snap.data(), id: snap.id } : null;
    return isPublicPage(page, features) ? { kind: 'page', doc: page } : null;
  }

  // A generic page IS its stored path, so the path is the lookup key — and
  // it has to be a path this system could have stored, asked of data the
  // validator never saw. `validatePageDoc` accepts a nested route such as
  // `/about/team` at any depth, so there is no depth to refuse: what is
  // refused is a value that is not a canonical page path at all.
  if (!isCanonicalPagePath(path)) return null;
  const snap = await db.collection('cmsPages').where('path', '==', path).limit(1).get();
  const doc = snap.docs[0];
  const page = doc ? { ...doc.data(), id: doc.id } : null;
  if (!isPublicPage(page, features)) return null;
  // A document that claims to be a system page but was found by path is
  // one whose path drifted onto a generic route. It is not served there —
  // App.jsx mounts system pages at their own routes and the catch-all
  // refuses them — so describing it here would title a 404.
  return page.systemPage === true ? null : { kind: 'page', doc: page };
}

async function readRouteSpanishSections({ db, event, path, subject }) {
  if (subject?.kind !== 'page' || path === '/' || path === '/attendees'
      || !contentLanguages(event).available.includes('es') || publicRouteUrls(path, subject.doc, 'page', event).es) {
    return undefined;
  }
  const sections = Array.isArray(subject.doc.sections) ? subject.doc.sections : [];
  const ids = [...new Set(sections.map((section) => section?.id).filter((id) => typeof id === 'string' && id))];
  // Firestore allows 30 section IDs per in query. Stop after the first
  // translated group because the caller only needs to establish an alternate.
  for (let offset = 0; offset < ids.length; offset += 30) {
    const snap = await db.collection('cmsContent').where('section', 'in', ids.slice(offset, offset + 30)).get();
    const translated = publishedSpanishSections(snap.docs.map((doc) => doc.data()), event);
    if (translated.size > 0) return translated;
  }
  return undefined;
}

/**
 * A displayable URL for a `config/theme.logos` slot, resolved server-side.
 *
 * Mirrors `brandingSrc` in apps/web/src/lib/mediaSource.js: a FLAT
 * `branding/x.svg` is a seeded placeholder that ships in the bundle and
 * resolves against the site, while `branding/{assetId}/{name}` exists only
 * in the bucket. A value that is not a usable object path resolves to null
 * and no image tag is written at all.
 *
 * @param {unknown} value
 * @param {{ publicBase: string|null, bucket: string|null }} args
 * @returns {string|null}
 */
function brandingObjectUrl(value, { publicBase, bucket }) {
  if (typeof value !== 'string') return null;
  const path = value.trim();
  if (path.length === 0) return null;
  if (path.startsWith('/') || path.includes('..') || /^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
  if (path.split('/').length > 2) {
    return isNonEmptyString(bucket)
      ? `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(path)}?alt=media`
      : null;
  }
  return joinEventPath(publicBase ?? '/', `/${path}`);
}

/**
 * The bundled fallback card, shipped in the web build at
 * apps/web/public/branding/ and rendered by
 * scripts/dev/build-og-placeholder.mjs.
 *
 * It is a PNG and not the SVG beside it because the Open Graph and Twitter
 * crawlers do not reliably accept SVG: they fetch the file themselves, and
 * one that will not decode leaves a card with a blank frame — worse than a
 * plain card, because it reads as a broken link. The SVG stays for the
 * app's own in-page use, where SVG is fine.
 *
 * The dimensions are stated because they are known: a crawler that has the
 * size in the tags can lay the card out before the image arrives, and the
 * two Open Graph consumers that most need it (the ones that render a
 * preview while a person is still typing) will not wait for a fetch.
 */
const DEFAULT_CARD_IMAGE = Object.freeze({
  path: 'branding/og-default.png',
  type: 'image/png',
  width: 1200,
  height: 630,
});

/** The media type a branding object path names, or null when unknown. */
function imageTypeFor(objectPath) {
  const match = /\.([a-z0-9]+)$/i.exec(typeof objectPath === 'string' ? objectPath : '');
  const known = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
  return match ? known[match[1].toLowerCase()] ?? null : null;
}

/**
 * The card image for every route of this deployment: the operator's own
 * choice when they made one, and the bundled raster otherwise.
 *
 * An SVG candidate is SKIPPED rather than used, wherever it comes from —
 * the theme slot, or `config/event.seo.defaultOgImagePath`, whose seeded
 * value is the SVG placeholder. Falling through to the raster is the whole
 * point: a deployment that has never touched the slot must still unfurl.
 * An operator who uploads a PNG or a JPEG gets theirs, and its dimensions
 * are left unstated because nothing here has measured it.
 *
 * `own` is a picture that belongs to this one route, such as a small event's
 * featured image, and comes first.
 *
 * @param {{ config: object, publicBase: string|null, own?: string|null }} args
 * @returns {{ url: string, type: string|null, width: number|null, height: number|null }|null}
 */
function resolveCardImage({ config, publicBase, own = null }) {
  const bucket = config?.tierA?.storageBucket || null;
  const candidates = [own, config?.theme?.logos?.ogDefault, config?.event?.seo?.defaultOgImagePath];
  for (const candidate of candidates) {
    if (!isNonEmptyString(candidate)) continue;
    const type = imageTypeFor(candidate);
    if (type === null) continue; // an SVG, or a shape no crawler decodes
    const url = brandingObjectUrl(candidate, { publicBase, bucket });
    if (url) return { url, type, width: null, height: null };
  }
  const url = brandingObjectUrl(DEFAULT_CARD_IMAGE.path, { publicBase, bucket });
  return url
    ? {
      url,
      type: DEFAULT_CARD_IMAGE.type,
      width: DEFAULT_CARD_IMAGE.width,
      height: DEFAULT_CARD_IMAGE.height,
    }
    : null;
}

/** The template's own browser-tab icon tag, the one {@link withIcon} replaces. */
const ICON_LINK_RE = /<link\b[^>]*\brel=["']icon["'][^>]*>/i;

/**
 * The browser-tab icon `config/theme.logos.favicon` names, or null when the
 * slot holds nothing usable. The served page carries it, so a favicon saved
 * in admin shows on the next page load without a build or a deploy.
 *
 * @param {{ config: object|null, publicBase: string|null }} args
 * @returns {{ url: string, type: string|null }|null}
 */
function resolveIcon({ config, publicBase }) {
  const value = config?.theme?.logos?.favicon;
  const url = brandingObjectUrl(value, { publicBase, bucket: config?.tierA?.storageBucket || null });
  if (!url) return null;
  const path = value.trim();
  return { url, type: /\.svg$/i.test(path) ? 'image/svg+xml' : imageTypeFor(path) };
}

/**
 * Point the template's icon tag at the event's own icon. The type is
 * rewritten with the href: a PNG left under the template's SVG type would
 * be skipped by the browser.
 *
 * @param {string} html
 * @param {{ url: string, type: string|null }|null|undefined} icon
 * @returns {string}
 */
function withIcon(html, icon) {
  if (!icon) return html;
  const type = icon.type ? ` type="${escapeHtml(icon.type)}"` : '';
  return html.replace(ICON_LINK_RE, () => `<link rel="icon"${type} href="${escapeHtml(icon.url)}" />`);
}

/**
 * The template with the loading screen as the organizer set it now (#2076):
 * a change in Branding rebuilds nothing. Without a readable theme the page
 * keeps the screen of its build.
 */
function withLoadingScreen(template, { config, mount }) {
  if (!config?.theme) return template;
  return writeLoadingScreen(template, {
    theme: config.theme, eventName: config.event?.name, bucket: config.tierA?.storageBucket || '', site: mount,
  });
}

/**
 * The UTC offset in force for one event-local wall clock, as `+05:30` or
 * `-04:00`, or null when the zone or the wall clock cannot be resolved.
 *
 * Two passes, so a day on either side of a daylight-saving change carries
 * the offset actually in force on that day rather than the one in force
 * today. The same two-pass search apps/web's `zonedDateTime`
 * (apps/web/src/lib/eventTime.js) runs for the same reason; that module is
 * browser ESM and cannot be required here.
 *
 * @param {string} date `YYYY-MM-DD`
 * @param {string} time `HH:MM`
 * @param {string} timezone IANA zone name
 * @returns {string|null}
 */
function zoneOffset(date, time, timezone) {
  if (!isNonEmptyString(timezone)) return null;
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const wallMs = Date.UTC(y, mo - 1, d, h, mi);
  try {
    const wallClockAsUtcMs = (instant) => {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false,
      }).formatToParts(instant).reduce((acc, part) => {
        if (part.type !== 'literal') acc[part.type] = part.value;
        return acc;
      }, {});
      // Some ICU builds render midnight as "24" in hour12:false mode.
      const hour = parts.hour === '24' ? '00' : parts.hour;
      return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +hour, +parts.minute, +parts.second);
    };
    const guess = wallMs - (wallClockAsUtcMs(new Date(wallMs)) - wallMs);
    const utcMs = wallMs - (wallClockAsUtcMs(new Date(guess)) - guess);
    // A wall clock inside a spring-forward gap names no instant at all.
    if (wallClockAsUtcMs(new Date(utcMs)) !== wallMs) return null;
    const offsetMinutes = Math.round((wallMs - utcMs) / 60000);
    const sign = offsetMinutes < 0 ? '-' : '+';
    const abs = Math.abs(offsetMinutes);
    const hh = String(Math.floor(abs / 60)).padStart(2, '0');
    const mm = String(abs % 60).padStart(2, '0');
    return `${sign}${hh}:${mm}`;
  } catch {
    return null;
  }
}

/**
 * One end of the event as schema.org wants it: `2026-10-14T09:00-04:00`
 * when the day states a time and the event names a resolvable timezone,
 * `2026-10-14T09:00` when the offset cannot be worked out, and the bare
 * `2026-10-14` when the day states no time at all.
 *
 * The offset is what makes the figure mean one instant rather than one of
 * 24. A reader in another country is exactly who reads this.
 */
function dayMoment(date, time, timezone) {
  if (!/^\d{2}:\d{2}$/.test(time || '')) return date;
  const offset = zoneOffset(date, time, timezone);
  return offset ? `${date}T${time}${offset}` : `${date}T${time}`;
}

/** Drop the keys whose value is not a non-empty string, trimming the rest. */
function compactStrings(map) {
  return Object.fromEntries(
    Object.entries(map)
      .filter(([, v]) => isNonEmptyString(v))
      .map(([k, v]) => [k, v.trim()]),
  );
}

const EVENT_ATTENDANCE_MODES = Object.freeze({
  offline: 'https://schema.org/OfflineEventAttendanceMode',
  online: 'https://schema.org/OnlineEventAttendanceMode',
  mixed: 'https://schema.org/MixedEventAttendanceMode',
});

const EVENT_STATUS_SCHEDULED = 'https://schema.org/EventScheduled';
const EVENT_STATUS_CANCELLED = 'https://schema.org/EventCancelled';

const OFFER_AVAILABILITY = Object.freeze({
  inStock: 'https://schema.org/InStock',
  soldOut: 'https://schema.org/SoldOut',
});

const MAX_EVENT_JSON_LD_PERFORMERS = 100;

/** Routes that describe the organizer or a small event, never the conference. */
const SMALL_EVENT_KINDS = new Set(['events', 'small-event']);
const RECORDS_WITHOUT_SPANISH = new Set(['speaker', 'sponsor']);
// System listings whose content is such records. Hosting sends `/updates` here,
// not to updatesMeta: its `/updates/**` rewrite does not match the bare path.
const LISTS_WITHOUT_SPANISH = new Set(['updates']);

function resolveTimestamp(now) {
  const value = typeof now === 'function' ? now() : now;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : new Date();
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value);
  return new Date();
}

function sortedEventDays(event) {
  return (Array.isArray(event?.days) ? event.days : [])
    .filter((day) => day && isNonEmptyString(day.date) && isValidCalendarDate(day.date.trim()))
    .map((day) => ({
      ...day,
      date: day.date.trim(),
      startTime: isNonEmptyString(day.startTime) ? day.startTime.trim() : '',
      endTime: isNonEmptyString(day.endTime) ? day.endTime.trim() : '',
    }))
    .sort((a, b) => {
      const left = `${a.date}T${a.startTime}`;
      const right = `${b.date}T${b.startTime}`;
      return left < right ? -1 : left > right ? 1 : 0;
    });
}

function buildEventLocation(event) {
  const venue = (event?.venue && typeof event.venue === 'object' && !Array.isArray(event.venue)) ? event.venue : {};
  const streetAddress = [venue.addressLine1, venue.addressLine2]
    .filter(isNonEmptyString)
    .map((part) => part.trim())
    .join(', ');
  const address = compactStrings({
    streetAddress,
    addressLocality: venue.city,
    addressRegion: venue.region,
    postalCode: venue.postalCode,
    addressCountry: venue.country,
  });
  // Google Event rich results require location.address on Place. A venue name
  // with no postal address fails Rich Results validation with "Missing field address".
  const physical = Object.keys(address).length > 0
    ? {
      '@type': 'Place',
      ...(isNonEmptyString(venue.name) ? { name: venue.name.trim() } : {}),
      address: { '@type': 'PostalAddress', ...address },
    }
    : null;
  const onlineUrl = httpsUrlHref(venue.onlineUrl);
  const virtual = onlineUrl ? { '@type': 'VirtualLocation', url: onlineUrl } : null;

  if (physical && virtual) {
    return { location: [physical, virtual], eventAttendanceMode: EVENT_ATTENDANCE_MODES.mixed };
  }
  if (physical) {
    return { location: physical, eventAttendanceMode: EVENT_ATTENDANCE_MODES.offline };
  }
  if (virtual) {
    return { location: virtual, eventAttendanceMode: EVENT_ATTENDANCE_MODES.online };
  }
  return null;
}

function hasEventJsonLdCore(event) {
  return Boolean(event && isNonEmptyString(event.name) && sortedEventDays(event).length > 0 && buildEventLocation(event));
}

function readInventoryCounters(rawInventory, expectedEventId) {
  if (rawInventory == null) return { known: true, held: 0, sold: 0, types: {} };
  if (typeof rawInventory !== 'object' || Array.isArray(rawInventory)) return { known: false };
  if (expectedEventId && rawInventory.eventId && rawInventory.eventId !== expectedEventId) return { known: false };
  if (!Number.isSafeInteger(rawInventory.held) || rawInventory.held < 0
      || !Number.isSafeInteger(rawInventory.sold) || rawInventory.sold < 0) {
    return { known: false };
  }
  const types = {};
  if (rawInventory.types != null) {
    if (typeof rawInventory.types !== 'object' || Array.isArray(rawInventory.types)) return { known: false };
    for (const [id, entry] of Object.entries(rawInventory.types)) {
      if (['constructor', 'prototype', '__proto__'].includes(id)) continue;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)
          || !Number.isSafeInteger(entry.held) || entry.held < 0
          || !Number.isSafeInteger(entry.sold) || entry.sold < 0) {
        return { known: false };
      }
      types[id] = { held: entry.held, sold: entry.sold };
    }
  }
  return { known: true, held: rawInventory.held, sold: rawInventory.sold, types };
}

function laterIso(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

function earlierIso(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
}

function buildEventOffers({ event, ticketing, publicBase, at }) {
  if (!ticketing || event?.historicalDemo === true) return null;
  const catalog = publishedTicketCatalog(ticketing.catalog);
  if (!catalog) return null;
  if (registrationClosed(event, at)) return null;

  const exponent = CURRENCY_EXPONENTS[catalog.currency];
  if (!Number.isInteger(exponent)) return null;
  const priceCurrency = catalog.currency.toUpperCase();
  const offerUrl = isNonEmptyString(publicBase) ? joinEventPath(publicBase, '/tickets') : null;
  const atMs = at.getTime();
  const inv = readInventoryCounters(ticketing.inventory, ticketing.eventId || null);
  const eventRemaining = inv.known ? Math.max(0, catalog.capacity - inv.held - inv.sold) : null;
  // Paid-offer InStock requires verified payment credentials; fail closed when unknown.
  const paidAvailable = ticketing.connectionEnded !== true && ticketing.paidConfigured === true;

  const offers = [];
  for (const type of catalog.ticketTypes) {
    if (type.visibility !== 'public' || !type.active) continue;
    // Google Event offers must be open to the general public; skip domain-restricted tiers.
    if (Array.isArray(type.emailEndings) && type.emailEndings.length > 0) continue;
    const validFrom = laterIso(catalog.salesStartAt, type.salesStartAt);
    const salesEnd = earlierIso(catalog.salesEndAt, type.salesEndAt);
    if (validFrom && salesEnd && Date.parse(validFrom) >= Date.parse(salesEnd)) continue;
    if (salesEnd && Date.parse(salesEnd) <= atMs) continue;
    // A ticket for days that are over is not on sale (#2481), as at checkout.
    if (!hasDayLeft(type.dayIds, at, event)) continue;

    const price = type.unitAmount === 0
      ? 0
      : Number((type.unitAmount / (10 ** exponent)).toFixed(exponent));

    let availability = null;
    if (!(validFrom && Date.parse(validFrom) > atMs) && inv.known) {
      const counts = inv.types[type.id] || { held: 0, sold: 0 };
      const typeRemaining = Math.min(eventRemaining, Math.max(0, type.capacity - counts.held - counts.sold));
      if (typeRemaining < type.minPerOrder) {
        availability = OFFER_AVAILABILITY.soldOut;
      } else if (!catalog.salesPaused && (type.unitAmount === 0 || paidAvailable)) {
        availability = OFFER_AVAILABILITY.inStock;
      }
    }

    const offer = {
      '@type': 'Offer',
      name: type.name,
      price,
      priceCurrency,
    };
    if (offerUrl) offer.url = offerUrl;
    if (availability) offer.availability = availability;
    if (validFrom) offer.validFrom = validFrom;
    offers.push(offer);
  }

  if (offers.length === 0) return null;
  return offers.length === 1 ? offers[0] : offers;
}

function buildEventPerformers({ speakers, publicBase }) {
  if (!Array.isArray(speakers) || speakers.length === 0) return null;
  const entries = [];
  for (const speaker of speakers) {
    const name = speakerName(speaker);
    if (!name) continue;
    const slug = isNonEmptyString(speaker?.slug) ? speaker.slug.trim() : '';
    const url = slug && ROUTE_KEY_RE.test(slug) && isNonEmptyString(publicBase)
      ? joinEventPath(publicBase, `/speakers/${encodeURIComponent(slug)}`)
      : null;
    entries.push({ name, slug, url });
  }
  entries.sort((a, b) => {
    const leftName = a.name.toLowerCase();
    const rightName = b.name.toLowerCase();
    if (leftName !== rightName) return leftName < rightName ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
  });

  const seen = new Set();
  const performers = [];
  for (const entry of entries) {
    const key = `${entry.name}\u0000${entry.url || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    performers.push({
      '@type': 'Person',
      name: entry.name,
      ...(entry.url ? { url: entry.url } : {}),
    });
  }
  if (performers.length === 0) return null;
  return performers.length === 1 ? performers[0] : performers;
}

/**
 * The schema.org Event block, built from real stored event, ticketing, and
 * speaker data.
 *
 * Google Event rich results require `name`, `startDate`, and a valid
 * `location` (a physical `Place` with `PostalAddress`, a `VirtualLocation`
 * with an `https://` URL, or both). When any required field is absent, or the
 * site is on its coming-soon page, this returns null rather than emitting an
 * invalid Event block.
 *
 * Event Runner stores no cancellation or postponement state. An open site that
 * is neither archived (`archivedAt` elapsed) nor a `historicalDemo` emits
 * `EventScheduled`. `offers` comes only from a published Stripe ticket catalog,
 * and `performer` comes only from approved `speakers_public` records.
 *
 * @param {{ event: object|null, url: string, publicBase?: string|null, imageUrl?: string|null,
 *           speakers?: object[], ticketing?: object|null, comingSoon?: boolean,
 *           now?: (() => number)|Date|number }} args
 * @returns {object|null}
 */
function buildEventJsonLd({
  event,
  url,
  publicBase = null,
  imageUrl = null,
  speakers = [],
  ticketing = null,
  comingSoon = false,
  now = Date.now,
  coOrganizers = [],
  logoUrl = () => null,
}) {
  if (comingSoon || !event || !isNonEmptyString(event.name)) return null;
  const days = sortedEventDays(event);
  if (days.length === 0) return null;
  const resolvedLocation = buildEventLocation(event);
  if (!resolvedLocation) return null;

  const at = resolveTimestamp(now);
  const linkBase = isNonEmptyString(publicBase) ? publicBase : (isNonEmptyString(url) ? url : null);
  const zone = event.timezone;

  const data = {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: event.name.trim(),
  };
  const description = eventMetaDescription(event);
  if (description) data.description = description;
  if (isNonEmptyString(url)) data.url = url;
  data.startDate = dayMoment(days[0].date, days[0].startTime, zone);
  const lastDay = days[days.length - 1];
  const endDate = dayMoment(lastDay.date, lastDay.endTime, zone);
  if (!(days.length === 1 && data.startDate.includes('T') && !endDate.includes('T'))) {
    data.endDate = endDate;
  }
  data.eventAttendanceMode = resolvedLocation.eventAttendanceMode;
  if (event.historicalDemo !== true && getEventPhase(event, at) !== 'archived') {
    data.eventStatus = EVENT_STATUS_SCHEDULED;
  }
  data.location = resolvedLocation.location;

  // Co-organizers are named after the organization that runs the event, so
  // with them and no search organizer name the operator leads the list.
  const organizer = compactStrings({
    name: event?.seo?.organizerName || (coOrganizers.length > 0 ? event?.legal?.operatorName : null),
    url: event?.seo?.organizerUrl,
  });
  const organizerUrl = safeUrlHref(organizer.url);
  const organizers = organizerJsonLd(organizer.name ? {
    '@type': 'Organization',
    name: organizer.name,
    ...(organizerUrl ? { url: organizerUrl } : {}),
  } : null, coOrganizers, logoUrl);
  if (organizers) data.organizer = organizers;
  if (isNonEmptyString(imageUrl)) data.image = imageUrl;

  const offers = buildEventOffers({ event, ticketing, publicBase: linkBase, at });
  if (offers) data.offers = offers;

  const performer = buildEventPerformers({ speakers, publicBase: linkBase });
  if (performer) data.performer = performer;

  return data;
}

/** The organizer profile as a schema.org Organization, or null when it has no name. */
function buildOrganizerJsonLd({ organizer, url, publicBase, bucket }) {
  if (!isNonEmptyString(organizer?.name)) return null;
  const links = (Array.isArray(organizer.links) ? organizer.links : []).map((link) => safeUrlHref(link?.url)).filter(Boolean);
  return {
    '@type': 'Organization',
    ...compactStrings({
      name: organizer.name,
      url: safeUrlHref(organizer.website) || url,
      logo: brandingObjectUrl(organizer.logo, { publicBase, bucket }),
      description: organizer.summary || organizer.description,
      email: organizer.contactEmail,
    }),
    ...(links.length > 0 ? { sameAs: links } : {}),
  };
}

/** A stored instant on the event's own clock, with its offset: `2027-01-12T13:00:00-05:00`. */
function instantOnClock(instant, timezone) {
  const ms = Date.parse(instant ?? '');
  if (!Number.isFinite(ms) || !isKnownTimeZone(timezone)) return instant;
  const minutes = zoneOffsetMinutes(new Date(ms), timezone);
  const abs = Math.abs(minutes);
  const pad = (value) => String(value).padStart(2, '0');
  const wall = new Date(ms + minutes * 60_000).toISOString().slice(0, 19);
  return `${wall}${minutes < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/**
 * One small event as a schema.org Event. An online event's location is its
 * own page: the meeting link is private and is not on the document.
 * Google wants a postal address on a Place, so a venue with no
 * address line gives its name there.
 */
/**
 * The event's `organizer`: the site's own organization alone, or, with
 * co-organizers, a list that starts with it. Null for neither. Small events
 * and conferences both use it (#2388, #2389).
 */
function organizerJsonLd(organizer, coOrganizers, logoUrl) {
  const others = (Array.isArray(coOrganizers) ? coOrganizers : [])
    .filter((entry) => isNonEmptyString(entry?.name))
    .map((entry) => ({
      '@type': 'Organization',
      ...compactStrings({ name: entry.name, url: safeUrlHref(entry.website), logo: logoUrl(entry.logo) }),
    }));
  if (others.length > 0) return [...(organizer ? [organizer] : []), ...others];
  return organizer ?? null;
}

function buildSmallEventJsonLd({ event, url, imageUrl, organizer, logoUrl }) {
  const place = {
    '@type': 'Place',
    ...compactStrings({ name: event.venueName, address: event.venueAddress || event.venueName }),
  };
  const online = { '@type': 'VirtualLocation', url };
  const [mode, location] = {
    in_person: ['offline', place],
    hybrid: ['mixed', [place, online]],
  }[event.format] ?? ['online', online];
  const performer = (Array.isArray(event.people) ? event.people : [])
    .filter((person) => isNonEmptyString(person?.name))
    .map((person) => ({ '@type': 'Person', name: person.name.trim() }));
  const organizers = organizerJsonLd(organizer, event.coOrganizers, logoUrl);
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    ...compactStrings({
      name: event.title,
      description: smallEventDescription(event),
      url,
      image: imageUrl,
      startDate: instantOnClock(event.startsAt, event.timezone),
      endDate: instantOnClock(event.endsAt, event.timezone),
    }),
    eventAttendanceMode: EVENT_ATTENDANCE_MODES[mode],
    eventStatus: event.cancelled === true ? EVENT_STATUS_CANCELLED : EVENT_STATUS_SCHEDULED,
    location,
    ...(organizers ? { organizer: organizers } : {}),
    ...(performer.length > 0 ? { performer } : {}),
  };
}

const INLINE_TAGS = new Set(['a', 'b', 'code', 'em', 'i', 's', 'span', 'strong', 'u']);

/** Stored rich text as plain text. It is sanitizer output, so a bare `<` in it is always a tag. */
function richTextToPlainText(html) {
  // The split keeps each tag's name between the texts: a block tag parts two words.
  return (typeof html === 'string' ? html : '')
    .split(/<\/?([a-z][a-z0-9]*)[^>]*>/)
    .map((part, index) => (index % 2 === 0 ? part : INLINE_TAGS.has(part) ? '' : ' '))
    .join('')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The event's own one-line description: its subtitle, or the start of its body as plain text. */
function smallEventDescription(event) {
  return isNonEmptyString(event.subtitle) ? event.subtitle.trim() : excerpt(richTextToPlainText(event.description));
}

/**
 * JSON for a `<script>` data body (ld+json or json). `<`, `>`, and `&`
 * become their JSON unicode escapes, which parse identically and cannot
 * close the script element they sit in.
 *
 * @param {object} data
 * @returns {string}
 */
function jsonLdPayload(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

// A directly opened speaker page draws its loading frame from these fields
// of the speaker's public record, the same record the app's speakers data
// holds, so the frame's lines match the page before that data loads (#1907).
const SPEAKER_OUTLINE_FIELDS = ['id', 'slug', 'displayName', 'pronouns', 'jobTitle', 'organization', 'headshotPath', 'socialHandles'];

// Every field is present, null when the record has none: the app lays these
// over its deploy-time snapshot, so a field cleared since the deploy must
// clear there too.
function speakerOutline(speaker) {
  return Object.fromEntries(SPEAKER_OUTLINE_FIELDS.map((key) => [key, speaker[key] ?? null]));
}

/** The name a speaker projection displays under, or ''. */
function speakerName(speaker) {
  if (isNonEmptyString(speaker?.displayName)) return speaker.displayName.trim();
  return [speaker?.firstName, speaker?.lastName].filter(isNonEmptyString).join(' ').trim();
}

/**
 * The tags one route gets.
 *
 * A route this function cannot name — no page document, a hidden one, a
 * feature that is off, a detail record that does not resolve — gets the
 * event-level shell AND `noindex`: Hosting answers 200 for it while the
 * app renders a not-found, and a soft 404 is exactly the kind of URL that
 * should not enter an index. It claims no canonical either, because there
 * is no page for it to be the canonical of.
 *
 * `degraded` is the one case that looks like a miss and is not: the lookup
 * itself failed. That route keeps the plain shell but is NOT marked
 * noindex — a Firestore outage must not deindex a site.
 *
 * @param {{ config: object, subject: object|null, path: string, address?: ReturnType<typeof parseEventPublicBase>,
 *           requestedLanguage?: unknown, spanishSections?: Set<string>, homeBlocks?: object[], degraded?: boolean,
 *           comingSoon?: boolean }} args
 */
function resolveRouteMeta({
  config, subject, path, address, requestedLanguage, spanishSections, homeBlocks, degraded = false, comingSoon = false,
  speakers = [], ticketing = null, now = Date.now,
}) {
  const event = (config && config.event) || null;
  const selectedLanguage = selectContentLanguage(event, requestedLanguage);
  const siteName = isNonEmptyString(event?.name) ? event.name.trim() : 'Event site';
  const eventDescription = eventMetaDescription(event);
  const { publicBase, origin, mount } = address ?? {};
  const image = resolveCardImage({ config, publicBase });
  const shell = {
    title: siteName,
    description: eventDescription,
    url: null,
    siteName,
    image,
    icon: resolveIcon({ config, publicBase }),
    ogType: 'website',
    language: selectedLanguage,
    noindex: !degraded,
    jsonLd: null,
  };
  // A page that is slow to open offers the light event view from its boot
  // shell (apps/web/index.html), before any script file has arrived.
  if (!comingSoon && publicBase && config?.features?.lightView === true) {
    shell.lightView = joinEventPath(publicBase, selectedLanguage === contentLanguages(event).default
      ? LIGHT_VIEW_PATH : withContentLanguage(LIGHT_VIEW_PATH, selectedLanguage));
  }
  // The coming-soon home page is the one page the site has: indexable, with
  // the event's own name and description. Every other route is the shell.
  if (comingSoon) {
    return path === '/' && publicBase
      ? { ...shell, noindex: false, url: joinEventPath(publicBase, homepageMetadata(event).urls.en) }
      : shell;
  }
  if (!subject) return shell;

  const titled = (name, site = siteName) => (isNonEmptyString(name) ? `${name.trim()} · ${site}` : site);
  const canonicalPath = subject.kind === 'sponsor'
    ? `/sponsors/${encodeURIComponent(path.slice('/sponsors/'.length))}`
    : path;
  if (SMALL_EVENT_KINDS.has(subject.kind)) {
    // The address the sitemap lists for the front page and the event list.
    const urlOf = (route) => joinEventPath(publicBase, publicRouteUrls(route, subject.doc, subject.kind, event).en);
    const url = urlOf(path);
    const bucket = config?.tierA?.storageBucket || null;
    const organizer = buildOrganizerJsonLd({ organizer: subject.organizer, url: urlOf('/'), publicBase, bucket });
    // These pages carry the organizer's name. The browser tab does the same
    // (apps/web/src/lib/useDocumentTitle.js).
    const site = organizer?.name.trim() ?? siteName;
    const route = { ...shell, url, noindex: false, siteName: site };
    if (subject.kind === 'events') {
      return {
        ...route,
        title: titled(path === '/' ? null : selectedLanguage === 'es' ? 'Eventos' : 'Events', site),
        description: organizer?.description ? excerpt(organizer.description) : eventDescription,
        jsonLd: organizer && { '@context': 'https://schema.org', ...organizer },
      };
    }
    // An event whose title reads in Spanish has a Spanish address of its own.
    const urls = publicRouteUrls(path, subject.doc, 'event', event);
    const language = urls[selectedLanguage] ? selectedLanguage : 'en';
    const { value: shown } = resolveEventText(subject.doc, language, event);
    const pageUrl = joinEventPath(publicBase, urls[language] ?? urls.en);
    const own = resolveCardImage({ config, publicBase, own: subject.doc.image });
    return {
      ...route,
      language,
      url: pageUrl,
      alternates: urls.es ? Object.entries(urls).map(([locale, href]) => ({ locale, href: joinEventPath(publicBase, href) })) : [],
      title: titled(shown.title, site),
      description: smallEventDescription(shown) || eventDescription,
      image: own,
      jsonLd: buildSmallEventJsonLd({ event: shown, url: pageUrl, imageUrl: own?.url, organizer, logoUrl: (path) => brandingObjectUrl(path, { publicBase, bucket }) }),
    };
  }
  const home = path === '/' ? homepageMetadata(event, homeBlocks) : null;
  const urls = home?.urls ?? publicRouteUrls(canonicalPath, subject.doc, subject.kind, event, spanishSections);
  // Speaker, sponsor and update records have no Spanish text, so their cards and
  // the updates list say English.
  const withoutSpanish = RECORDS_WITHOUT_SPANISH.has(subject.kind)
    || (subject.kind === 'page' && LISTS_WITHOUT_SPANISH.has(subject.doc?.id));
  const untranslated = home ? !home.text[selectedLanguage] : withoutSpanish && !urls[selectedLanguage];
  const language = untranslated ? 'en' : selectedLanguage;
  const described = {
    ...shell,
    language,
    pageLanguage: selectedLanguage,
    url: joinEventPath(publicBase, urls[language] ?? urls.en),
    alternates: urls.es
      ? Object.entries(urls).map(([locale, href]) => ({ locale, href: joinEventPath(publicBase, href) }))
      : [],
    noindex: false,
    jsonLd: buildEventJsonLd({
      event,
      url: mount ? publicBase : origin,
      publicBase,
      imageUrl: image ? image.url : null,
      speakers: config?.features?.speakers === true ? speakers : [],
      ticketing,
      comingSoon,
      now,
      coOrganizers: siteCoOrganizers(config),
      logoUrl: (logo) => brandingObjectUrl(logo, { publicBase, bucket: config?.tierA?.storageBucket || null }),
    }),
  };

  if (home) {
    const { title, description } = home.text[language];
    return { ...described, title, description };
  }
  if (subject.kind === 'session') {
    const { value: session } = resolveContentVariant(subject.doc, 'session', language, event);
    return {
      ...described,
      title: titled(sessionPlainTitle(subject.doc, { title: session.title, language })),
      description: excerpt(session.description) || eventDescription,
      ogType: 'article',
    };
  }
  if (subject.kind === 'sponsor') {
    if (!isNonEmptyString(subject.doc.name)) return shell;
    return {
      ...described,
      title: titled(subject.doc.name),
      description: excerpt(subject.doc.description) || excerpt(subject.doc.bio) || eventDescription,
    };
  }
  if (subject.kind === 'speaker') {
    const name = speakerName(subject.doc);
    if (!name) return shell;
    const role = [subject.doc.jobTitle, subject.doc.organization].filter(isNonEmptyString).join(', ');
    return {
      ...described,
      title: titled(name),
      description: excerpt(subject.doc.bio) || role || eventDescription,
      ogType: 'profile',
      speaker: speakerOutline({ ...subject.doc, id: subject.id }),
    };
  }
  // A page.
  // Titled by the page's HEADING, not its navigation label: a page that
  // states both is headed by the full name, and a tab that read "FAQ" over
  // a page headed "Frequently asked questions" would be a third name for
  // one page. shared/page pageHeading is the same read the app's own tab
  // title makes (apps/web/src/lib/useDocumentTitle.js), which is what keeps
  // the served title from changing on the first in-app navigation.
  const { value: page } = resolveDisplayVariant(subject.doc, 'page', language, event);
  return { ...described, title: titled(pageHeading(page)) };
}

/**
 * Inject one route's tags into the self-fetched template.
 *
 * Every interpolated value is {@link escapeHtml}-escaped, and both
 * replacements use a replacer FUNCTION, so a dollar-sign replacement
 * pattern in a title is inserted literally rather than read as one.
 *
 * @param {{ template: string, meta: object }} args
 * @returns {string}
 */
function buildRouteHtml({ template, meta }) {
  const title = escapeHtml(meta.title);
  const description = escapeHtml(meta.description);
  const siteName = escapeHtml(meta.siteName);
  const url = isNonEmptyString(meta.url) ? escapeHtml(meta.url) : null;
  const card = meta.image && isNonEmptyString(meta.image.url) ? meta.image : null;
  const image = card ? escapeHtml(card.url) : null;

  const tags = [];
  if (description) tags.push(`<meta name="description" content="${description}">`);
  if (meta.noindex) tags.push('<meta name="robots" content="noindex">');
  if (url) tags.push(`<link rel="canonical" href="${url}">`);
  for (const { locale, href } of meta.alternates ?? []) {
    tags.push(`<link rel="alternate" hreflang="${escapeHtml(locale)}" href="${escapeHtml(href)}">`);
  }
  if (meta.oldCopy) tags.push(oldCopyTag(meta.oldCopy));
  if (meta.contentVersions) tags.push(contentVersionsTag(meta.contentVersions, escapeHtml));
  if (meta.pitchCall) tags.push(pitchCallTag(meta.pitchCall, escapeHtml));
  if (meta.ticketButton) tags.push(ticketButtonTag(meta.ticketButton, escapeHtml));
  if (meta.hasLiveUpdates) tags.push(liveUpdatesTag(true));
  if (meta.lightView) tags.push(`<meta name="light-view" content="${escapeHtml(meta.lightView)}">`);
  tags.push(`<meta property="og:title" content="${title}">`);
  if (description) tags.push(`<meta property="og:description" content="${description}">`);
  if (url) tags.push(`<meta property="og:url" content="${url}">`);
  tags.push(`<meta property="og:site_name" content="${siteName}">`);
  tags.push(`<meta property="og:type" content="${escapeHtml(meta.ogType || 'website')}">`);
  if (image) {
    tags.push(`<meta property="og:image" content="${image}">`);
    // Stated only when known: the type comes from the file's own extension
    // and the size only from the card this repo renders itself.
    if (isNonEmptyString(card.type)) {
      tags.push(`<meta property="og:image:type" content="${escapeHtml(card.type)}">`);
    }
    if (Number.isInteger(card.width) && Number.isInteger(card.height)) {
      tags.push(`<meta property="og:image:width" content="${card.width}">`);
      tags.push(`<meta property="og:image:height" content="${card.height}">`);
    }
  }
  tags.push(`<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`);
  tags.push(`<meta name="twitter:title" content="${title}">`);
  if (description) tags.push(`<meta name="twitter:description" content="${description}">`);
  if (image) tags.push(`<meta name="twitter:image" content="${image}">`);
  if (meta.jsonLd) tags.push(`<script type="application/ld+json">${jsonLdPayload(meta.jsonLd)}</script>`);
  if (meta.speaker) tags.push(`<script type="application/json" id="speaker-outline">${jsonLdPayload(meta.speaker)}</script>`);
  const block = tags.join('\n    ');

  const localized = withIcon(meta.language ? setDocumentLanguage(template, meta.language, meta.pageLanguage) : template, meta.icon);
  const html = TITLE_RE.test(localized)
    ? localized.replace(TITLE_RE, () => `<title>${title}</title>`)
    : localized;
  return HEAD_CLOSE_RE.test(html)
    ? html.replace(HEAD_CLOSE_RE, () => `    ${block}\n  </head>`)
    : `${html}\n${block}`;
}

async function readEventJsonLdContext({ db, config, log }) {
  const result = { speakers: [], ticketing: null };
  if (!config || !hasEventJsonLdCore(config.event)) return result;

  const reads = [];
  if (config.features?.speakers === true) {
    reads.push(
      db.collection('speakers_public').limit(MAX_EVENT_JSON_LD_PERFORMERS).get()
        .then((snap) => {
          result.speakers = snap.docs.map((doc) => doc.data());
        })
        .catch((err) => {
          log.error('routeMeta could not read speakers for structured data', err);
        }),
    );
  }
  if (config.tierA?.ticketingProvider === 'stripe') {
    reads.push(
      db.getAll(
        db.collection('ticket_catalog').doc('current'),
        db.collection('ticket_inventory').doc('current'),
      )
        .then(([catalogSnap, inventorySnap]) => {
          result.ticketing = {
            catalog: catalogSnap.exists ? catalogSnap.data() : null,
            inventory: inventorySnap.exists ? inventorySnap.data() : null,
            // routeMeta never binds TICKETING_API_TOKEN, so paid-checkout credential
            // readiness is unverified here; free ($0) offers and SoldOut still resolve.
            paidConfigured: false,
            eventId: config.tierA?.ticketingEventId || null,
          };
        })
        .catch((err) => {
          log.error('routeMeta could not read ticketing for structured data', err);
        }),
    );
  }
  if (reads.length > 0) await Promise.all(reads);
  return result;
}

/**
 * @param {{ db: FirebaseFirestore.Firestore, getConfig: () => Promise<object>, hostingBase?: string,
 *           fetchTemplateFn?: typeof fetchTemplate, now?: () => number,
 *           log?: Pick<Console, 'error'> }} deps
 */
function createRouteMetaHandler({
  db,
  getConfig,
  hostingBase,
  fetchTemplateFn = fetchTemplate,
  lastTemplateFn = lastKnownTemplate,
  now = Date.now,
  log = console,
}) {
  return async function routeMeta(req, res) {
    // HEAD is answered as GET (Express drops the body itself). This
    // function fronts every public route, and link checkers and uptime
    // probes ask for pages with HEAD — before this rewrite existed they
    // were reading a static file, which answers HEAD without comment.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return methodNotAllowed(res, ['GET', 'HEAD']);
    }

    // A hashed file a deploy removed. Hosting caches /assets/** for a year, so
    // the shell must never answer here, and the importer needs a real failure
    // to reload from (apps/web/src/lib/chunkReload.js).
    if (String(req.path || '').startsWith('/assets/')) {
      res.set('Cache-Control', 'no-store');
      res.set('Content-Type', 'text/plain; charset=utf-8');
      return res.status(404).send('Not found');
    }

    try {
      // The shell still boots the app when metadata reads fail. Mark the
      // response as degraded to keep it indexable and shorten its cache lifetime.
      let config = null;
      let address;
      let degraded = false;
      try {
        config = await getConfig();
        address = parseEventPublicBase(config?.tierA?.publicUrl ?? undefined);
        if (!address.publicBase) throw new Error('A public URL is required');
      } catch (err) {
        degraded = true;
        log.error('routeMeta could not read the configuration', err);
      }

      const publicBase = address?.publicBase;
      const templateBase = hostingBase || publicBase;
      let template = null;
      if (templateBase) {
        try {
          template = await fetchTemplateFn({ publicBase: templateBase, now });
        } catch (err) {
          log.error('routeMeta could not fetch the template', err);
        }
      }
      // Whatever this container last held, including across a failed
      // config read that left no URL to fetch with.
      if (!template) template = lastTemplateFn();
      if (!template) {
        // Nothing has ever been fetched, so there is no HTML to serve and
        // no honest way to invent it.
        return internal(res, 'The page could not be served.');
      }
      template = withLoadingScreen(template, { config, mount: address?.mount });

      // Beside the route's own reads; neither rejects.
      const oldCopy = readOldCopy({ db, template, log });
      const contentVersions = oldCopy.then((mark) => readContentVersions({ db, oldCopy: mark, log }));
      const pitchCall = readNewerPitchCall({ db, template, log });
      const ticketButton = readTicketButton({ db, config, now, log });
      const hasLiveUpdates = readHasLiveUpdates({ db, config, log });
      const path = requestedRoutePath(req);
      let subject = null;
      let homeBlocks;
      let comingSoon = false;
      if (config && publicBase) {
        try {
          // While the coming-soon page shows, no route describes published
          // content (#1817). An unread state is a degraded response, not an open site.
          comingSoon = await readComingSoon(db);
          if (!comingSoon) subject = await resolveRouteSubject({ db, config, path });
          if (subject?.kind === 'page' && path === '/') {
            const blocks = db.collection('cmsContent');
            const snapshots = await db.getAll(blocks.doc('hero__title'), blocks.doc('hero__subtitle'));
            // A seeded title reads the event name, as the page itself does.
            homeBlocks = snapshots.filter((snap) => snap.exists).map((snap) => withSettings(snap.data(), config.event));
          }
        } catch (err) {
          degraded = true;
          log.error('routeMeta could not resolve the route', err);
        }
      }

      const [spanishSections, jsonLdContext] = await Promise.all([
        readRouteSpanishSections({ db, event: config?.event, path, subject })
          .catch((err) => {
            degraded = true;
            log.error('routeMeta could not resolve translated page blocks', err);
          }),
        config && publicBase && !comingSoon && subject && !SMALL_EVENT_KINDS.has(subject.kind)
          ? readEventJsonLdContext({ db, config, log })
          : Promise.resolve({ speakers: [], ticketing: null }),
      ]);
      const meta = resolveRouteMeta({
        config,
        subject,
        path,
        address,
        requestedLanguage: requestedContentLanguage(req),
        spanishSections,
        homeBlocks,
        degraded,
        comingSoon,
        speakers: jsonLdContext.speakers,
        ticketing: jsonLdContext.ticketing,
        now,
      });
      meta.oldCopy = await oldCopy;
      meta.contentVersions = await contentVersions;
      meta.pitchCall = await pitchCall;
      meta.ticketButton = await ticketButton;
      meta.hasLiveUpdates = await hasLiveUpdates;
      res.status(200);
      res.set('Content-Type', 'text/html; charset=utf-8');
      res.set('Content-Language', meta.language);
      res.set('Cache-Control', degraded ? DEGRADED_ROUTE_CACHE_CONTROL : ROUTE_CACHE_CONTROL);
      res.send(buildRouteHtml({ template, meta }));
    } catch (err) {
      log.error('routeMeta failed', err);
      internal(res, 'The page could not be served.');
    }
  };
}

/** Deployable exports: updatesMeta and routeMeta (public GET). */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const site = process.env.EVENT_HOSTING_SITE || process.env.EVENT_FIREBASE_PROJECT_ID;
  const hostingBase = site ? `https://${site}.web.app/` : undefined;

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return { db, getConfig: () => getEventConfig({ db }), hostingBase };
  };

  const { withEventCors } = require('../core/http.cjs');
  const withCors = (handler, methods = ['GET']) => withEventCors(handler, methods);

  return {
    updatesMeta: onRequest({ region }, withCors(async (req, res) => {
      await createUpdatesMetaHandler(buildDeps())(req, res);
    })),
    // Scanner paths miss the CDN and reach this catch-all. The cap keeps
    // that traffic from scaling the function. App Check stays off: a
    // crawler and a first visit have no token, and this is the first HTML.
    routeMeta: onRequest(
      routeMetaRuntimeOptions(region),
      withCors(async (req, res) => {
        await createRouteMetaHandler(buildDeps())(req, res);
      }, ['GET', 'HEAD']),
    ),
  };
}

module.exports = {
  createUpdatesMetaHandler,
  createRouteMetaHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    escapeHtml,
    excerpt,
    resolveMeta,
    buildOgHtml,
    fetchTemplate,
    requestedUpdateId,
    resetTemplateCacheForTest,
    lastKnownTemplate,
    TEMPLATE_REVALIDATE_FLOOR_MS,
    requestedRoutePath,
    resolveRouteSubject,
    resolveRouteMeta,
    buildRouteHtml,
    buildEventJsonLd,
    brandingObjectUrl,
    resolveCardImage,
    resolveIcon,
    imageTypeFor,
    zoneOffset,
    ROUTE_CACHE_CONTROL,
    ROUTE_META_MAX_INSTANCES,
    routeMetaRuntimeOptions,
    TEMPLATE_FETCH_TIMEOUT_MS,
    DEFAULT_CARD_IMAGE,
  },
};
