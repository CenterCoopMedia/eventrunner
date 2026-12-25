'use strict';

/**
 * The `apps/web/src/generated/*` emitters (ADR 0001, decision 4).
 *
 * `generate-content.cjs` reads a deployment (or the in-repo demo fixture)
 * and writes ES modules and a stylesheet. Everything
 * here is pure string building — no Firestore, no fs — so the exact bytes
 * a deploy would write are unit-testable, which is what the §8.6 hygiene
 * gate depends on: CI regenerates from the demo fixture and fails if the
 * output differs from the committed snapshot.
 *
 * Determinism is the whole contract. Key order comes from explicit
 * projections rather than whatever order Firestore returned, docs are
 * sorted by id/order, and publish bookkeeping (revision, status,
 * publishedAt/By, basedOnRevision, updatedAt/By, seededAt) is stripped —
 * those change on every publish and would make the snapshot churn without
 * a content change. `seeded` is KEPT: it is content-meaningful (§5.4), and
 * the web build shows sample-content chips from it.
 *
 * `config/bootstrap` is never emitted into the bundle (§2.4).
 */

const { buildTokenCss } = require('./tokens.cjs');
const { publicContentDoc } = require('shared/seed');
const { KNOWN_FEATURE_KEYS } = require('shared/config');
const { THEME_SITE_STYLE_FIELDS } = require('shared/themeAppearance');

/** Publish-model and seed bookkeeping stripped from every emitted doc. */
const STRIPPED_FIELDS = Object.freeze([
  'revision', 'status', 'basedOnRevision', 'publishedAt', 'publishedBy',
  'updatedAt', 'updatedBy', 'seededAt',
]);

/** What only the page editor reads of a section. The editor loads the page from the database. */
const EDITOR_SECTION_FIELDS = Object.freeze(['description', 'allowedBlocks', 'maxBlocks', 'reorderable', 'defaultBlocks']);

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Single-quoted JS string literal.
 *
 * Every line terminator is escaped, not just \n: a CR that reached
 * Firestore through a Windows-authored paste would otherwise sit raw
 * inside a single-quoted literal and the generated module would fail to
 * parse — a build break produced by an editor's newline convention.
 * U+2028/U+2029 are legal in ES2019+ string literals but are escaped too,
 * because the generated files are also read by humans and by tools older
 * than that rule.
 *
 * @param {string} s
 * @returns {string}
 */
function quote(s) {
  return `'${String(s)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')}'`;
}

/**
 * Serialize a JSON-ish value as a JS literal in the repo's generated-file
 * style: two-space indent, single quotes, trailing commas, bare keys where
 * they are valid identifiers.
 *
 * @param {*} value
 * @param {number} [depth]
 * @returns {string}
 */
function jsValue(value, depth = 0) {
  const pad = '  '.repeat(depth + 1);
  const closePad = '  '.repeat(depth);
  if (value === null) return 'null';
  if (typeof value === 'string') return quote(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.map((v) => `${pad}${jsValue(v, depth + 1)},`).join('\n');
    return `[\n${items}\n${closePad}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return '{}';
    const body = entries
      .map(([k, v]) => `${pad}${IDENTIFIER_RE.test(k) ? k : quote(k)}: ${jsValue(v, depth + 1)},`)
      .join('\n');
    return `{\n${body}\n${closePad}}`;
  }
  throw new TypeError(`Cannot emit value of type ${typeof value}`);
}

/**
 * @param {object} doc
 * @returns {object} the doc without STRIPPED_FIELDS, its `seeded` flag
 *   stated by the public rule (shared/seed): a document an operator
 *   published is not the seed's, whatever flag it still carries
 */
function stripBookkeeping(doc) {
  const out = {};
  for (const [k, v] of Object.entries(publicContentDoc(doc))) {
    if (!STRIPPED_FIELDS.includes(k)) out[k] = v;
  }
  return out;
}

/**
 * The feature flags only, the keys config/features may hold
 * (shared/config validateFeatures). Its writer bookkeeping, such as
 * `updatedAt`, is not a flag and would change the bundle on every save
 * (#2061).
 *
 * @param {object} features
 * @returns {object}
 */
function featureFlags(features) {
  return Object.fromEntries(Object.entries(features ?? {}).filter(([key]) => KNOWN_FEATURE_KEYS.includes(key)));
}

function header(lines) {
  return lines.map((l) => (l ? `// ${l}` : '//')).join('\n');
}

/**
 * eventConfig.js — `config/event`, `config/features`, and public theme
 * settings. Resolved colors go to theme.css; runtime keeps override inputs.
 *
 * @param {{ event: object, features: object, theme: object, launch?: object|null }} config
 * @returns {string}
 */
function emitEventConfig({ event, features, theme, launch = null, ticketingProvider = null, catalogPublished = null, homePrice = null, pitchCall = null }) {
  const themeProjection = {
    // The base look (design brief §4). EventConfigProvider writes it to
    // data-theme on <html>, and the theme editor seeds its preset picker
    // from it before config/theme arrives. A document from before presets
    // existed has none, and the runtime writes no attribute for it.
    preset: theme.preset,
    optionPicks: theme.optionPicks,
    fonts: theme.fonts,
    hyphenateWords: theme.hyphenateWords,
    // Runtime demo style comparisons must retain deployment overrides too.
    tokens: theme.tokens,
    texture: theme.texture,
    radius: theme.radius,
    density: theme.density,
    // The mode policy (design brief §3.3). EventConfigProvider reads it to
    // write data-mode on <html>; a document from before the field existed
    // has no `mode` and the runtime defaults it to light.
    mode: theme.mode,
    // The motif set (design brief §3.8), written to data-motif-set on
    // <html>. The motif set is an attribute, not a color.
    motifSet: theme.motifSet,
    // The nameplate mark, the inverse band and the photo treatment: the
    // shell and the ticket page read them before config/theme arrives.
    nameplateMark: theme.nameplateMark,
    sectionBand: theme.sectionBand,
    imageTreatment: theme.imageTreatment,
    // The look switches (themeAppearance THEME_LOOK_SWITCHES) set
    // data-theme-options on <html> before config/theme arrives.
    hideHeroMark: theme.hideHeroMark,
    fullWidthHeadlines: theme.fullWidthHeadlines,
    motifMotion: theme.motifMotion,
    setDividers: theme.setDividers,
    avatarMotion: theme.avatarMotion,
    grayscalePortraits: theme.grayscalePortraits,
    // The person stand-in (#1830): directories render it on first paint.
    avatarStyle: theme.avatarStyle,
    // The site style (#2055): the shell writes its attributes and the
    // loading screen decides on first paint.
    ...Object.fromEntries(Object.keys(THEME_SITE_STYLE_FIELDS).map((field) => [field, theme[field]])),
    headlineAccentWords: theme.headlineAccentWords,
    headlineAccentOwnLine: theme.headlineAccentOwnLine,
    // The header the theme names for its public pages (design brief §2.1).
    // A document from before the field existed has none, and the shell
    // resolves that to the base header.
    header: theme.header,
    logos: theme.logos,
    // The owner's own motif art, so the shell draws it before config/theme
    // arrives instead of swapping the bundled drawing out.
    motifArt: theme.motifArt,
    // Where the logo shows and how it is described (#1167). The shell and
    // the home hero draw from this snapshot before config/theme arrives.
    headerLogo: theme.headerLogo,
    footerLogo: theme.footerLogo,
    heroLogo: theme.heroLogo,
    logoAlt: theme.logoAlt,
    // The hero's layout, so a full-image hero is not first drawn split.
    heroLayout: theme.heroLayout,
    // The phone header, so a phone does not first draw another one (#2055).
    phoneHeader: theme.phoneHeader,
    homeLook: theme.homeLook,
    heroFade: theme.heroFade,
  };
  // Keep configured overrides available to runtime resolution without raw
  // hex literals in generated source (the same rule as handwritten JS).
  const themeLiteral = jsValue(themeProjection)
    .replace(/'#([0-9a-fA-F]{3,8})'/g, "'#' + '$1'");
  return [
    header([
      'GENERATED FILE — committed public demo copy (ADR 0001, decision 4).',
      '',
      'Regenerate with:  node scripts/generate-content.cjs --demo',
      'At deploy time the same script reads config/event + config/features from',
      'the project and writes out-of-tree (--out / GENERATED_DIR), so this',
      'committed copy uses the explicitly approved public historical demo',
      'fixture. No private deployment export is committed. config/bootstrap is never',
      'emitted here (§2.4).',
    ]),
    '',
    `export const eventConfig = ${jsValue(stripBookkeeping(event))};`,
    '',
    `export const features = ${jsValue(featureFlags(features))};`,
    '',
    `export const theme = ${themeLiteral};`,
    '',
    // config/launch: whether the site still shows its coming-soon page.
    // Only the one flag ships; who opened the site and when stay private.
    `export const launch = ${jsValue({ comingSoon: launch?.comingSoon === true })};`,
    '',
    // The functions' EVENT_TICKETING_PROVIDER, so the header's ticket action
    // is drawn on the first paint (lib/useRegistrationLink.js). Null when
    // unknown (the committed demo copy); the page then asks the catalog.
    // For Stripe, whether a catalog was published at this deploy: the header
    // holds the action's place only then. Null when not read.
    `export const ticketing = ${jsValue({ provider: ticketingProvider, catalogPublished, homePrice })};`,
    '',
    // config/pitch_call as deployed (enabled and closesAt only), so the home
    // hero's "Pitch a session" action is drawn on the first paint
    // (lib/usePitchCallOpen.js). Null when not read; the live call decides.
    `export const pitchCall = ${jsValue(pitchCall)};`,
    '',
    'export default eventConfig;',
    '',
  ].join('\n');
}

/**
 * siteContent.js — published cmsContent docs as a `<section>__<field>` map.
 *
 * @param {object[]} contentDocs
 * @param {Record<string, { width: number, height: number, fromFile?: true }>} imageDimensions
 * @param {Record<string, { width: number, sizes: Array<{ width: number, path: string }> }>} imageSizes
 * @returns {string}
 */
function emitSiteContent(contentDocs, imageDimensions = {}, imageSizes = {}) {
  const sorted = [...contentDocs].sort((a, b) => a.id.localeCompare(b.id));
  const map = {};
  for (const doc of sorted) {
    const { id, ...rest } = stripBookkeeping(doc);
    map[id] = rest;
  }
  return [
    header([
      'GENERATED FILE — committed public demo copy (ADR 0001, decision 4).',
      '',
      'Regenerate with:  node scripts/generate-content.cjs --demo',
      '',
      'Shape mirrors published cmsContent docs: keyed `<section>__<field>`, each',
      'doc carrying { section, field, blockType, ...block fields, visible, order,',
      'seeded }. blockType values come from the code-side BLOCK_TYPES registry',
      '(packages/shared/src/blockTypes.cjs): text, richtext, image, cta, stat,',
      'list_item, faq_item, link_group.',
      '',
      'Client seeds use neutral `[Replace]` instructions. The demo fixture',
      'uses explicitly approved public historical content with demo labels.',
    ]),
    '',
    `export const siteContent = ${jsValue(map)};`,
    '',
    `export const imageDimensions = ${jsValue(imageDimensions)};`,
    '',
    `export const imageSizes = ${jsValue(imageSizes)};`,
    '',
    'export default siteContent;',
    '',
  ].join('\n');
}

/** A page as a visitor's browser needs it. */
function publicPage(page) {
  const doc = stripBookkeeping(page);
  if (!Array.isArray(doc.sections)) return doc;
  return {
    ...doc,
    sections: doc.sections.map((section) => Object.fromEntries(
      Object.entries(section).filter(([key]) => !EDITOR_SECTION_FIELDS.includes(key)),
    )),
  };
}

/**
 * pagesData.js — published cmsPages docs, ordered by `order`, without the
 * section fields that only the page editor reads.
 *
 * @param {object[]} pages
 * @returns {string}
 */
function emitPagesData(pages) {
  const sorted = [...pages].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
  return [
    header([
      'GENERATED FILE — committed public demo copy (ADR 0001, decision 4).',
      '',
      'Regenerate with:  node scripts/generate-content.cjs --demo',
      '',
      'Shape mirrors published cmsPages docs, without the section fields that only',
      'the page editor reads. systemPage: true marks pages with a',
      'dedicated React route (home, schedule, speakers, sponsors, attendees,',
      'updates); non-system pages render at their own root-level `path` (e.g.',
      '/faq) through the generic catch-all route (issue #52). A system page may',
      'carry no sections at all — the route IS the page, and the sections are',
      'what an operator adds around it. Section ids are generic vocabulary',
      'and tie to cmsContent docs via each block `section` field;',
      'ids are unique across pages because cmsContent is keyed',
      '`<section>__<field>` globally, not per page.',
    ]),
    '',
    `export const pagesData = ${jsValue(sorted.map(publicPage))};`,
    '',
    'export default pagesData;',
    '',
  ].join('\n');
}

/** Published Updates fields used by the list and detail pages. */
function emitUpdatesData({ updates = [], snapshotGeneratedAt = null }) {
  const records = updates.filter((update) => update.visible === true)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, title, body, publishAt, pinned, category, featured, featuredImage, content, order }) => {
      const date = publishAt == null ? null : new Date(publishAt.toMillis?.() ?? publishAt);
      return {
        id, title, body, publishAt: Number.isFinite(date?.getTime()) ? date.toISOString() : null,
        pinned, category, featured, featuredImage, content, order, visible: true,
      };
    });
  return [
    '// Generated by scripts/generate-content.cjs.',
    `export const snapshotGeneratedAt = ${jsValue(snapshotGeneratedAt)};`,
    `export const updatesData = ${jsValue(records)};`,
    '',
  ].join('\n');
}

/**
 * contentVersions.js — the version of each collection this copy was built
 * from (functions/src/cms/contentVersions.cjs), or null when they are unknown.
 */
function emitContentVersions(contentVersions = null) {
  return `// Generated by scripts/generate-content.cjs.\nexport const contentVersions = ${jsValue(contentVersions)};\n`;
}

/**
 * eventsData.js — what the sitemap needs of each published small event
 * (scripts/write-site-files.cjs). The app does not import it: which events
 * are upcoming or past depends on the reader's clock, not on the last deploy.
 */
function emitEventsData(events) {
  const records = [...events].sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, visible, cancelled, linkUrl, translations }) => {
      // A Spanish title gives the event a Spanish address in the sitemap; nothing else is needed.
      const spanishTitle = translations?.es?.title;
      return {
        id, visible, cancelled, linkUrl,
        ...(typeof spanishTitle === 'string' && spanishTitle.trim() ? { translations: { es: { title: spanishTitle } } } : {}),
      };
    });
  return `// Generated by scripts/generate-content.cjs.\nexport const eventsData = ${jsValue(records)};\n`;
}

/**
 * scheduleData.js — published cmsSchedule docs.
 *
 * @param {{ sessions: object[] }} args
 * @returns {string}
 */
// The speakers page's loading frame draws as many plates as the page will
// (up to four), each with a photo frame when any speaker has a photo, before
// the speakers chunk arrives (#615, #1737).
function speakerShelf(speakers = []) {
  const headshot = (speaker) => typeof speaker.headshotPath === 'string' && speaker.headshotPath.length > 0;
  const filled = (value) => typeof value === 'string' && value.trim().length > 0;
  // A speaker page's outline, drawn before it knows the speaker, draws a line
  // only when at least half the speakers' pages draw it, so most pages keep
  // their place when they replace it (#1907).
  const most = (draws) => speakers.length > 0 && speakers.filter(draws).length * 2 >= speakers.length;
  return {
    count: speakers.length,
    // How many have a headshot: a speaker page loaded directly draws a photo
    // box unless none has one.
    photos: speakers.filter(headshot).length,
    pronouns: most((speaker) => filled(speaker.pronouns)),
    credit: most((speaker) => filled(speaker.jobTitle) || filled(speaker.organization)),
    links: most((speaker) => Object.keys(speaker.socialHandles ?? {}).length > 0),
  };
}

function emitScheduleData({ sessions, speakers, savedCounts = {}, materialCounts = {} }) {
  const sortedSessions = [...sessions].sort(
    (a, b) => String(a.dayId).localeCompare(String(b.dayId)) ||
      (a.order ?? 0) - (b.order ?? 0) ||
      a.id.localeCompare(b.id),
  );
  return [
    header([
      'GENERATED FILE — committed public demo copy (ADR 0001, decision 4).',
      '',
      'Regenerate with:  node scripts/generate-content.cjs --demo',
      '',
      'Shape mirrors published cmsSchedule docs. dayId values are stable keys',
      'from config/event.days (eventConfig.js). The historical demo uses only',
      'approved public speaker names and affiliations; no private contacts.',
    ]),
    '',
    `export const scheduleData = ${jsValue(sortedSessions.map(stripBookkeeping))};`,
    '',
    `export const speakerShelf = ${jsValue(speakerShelf(speakers))};`,
    '',
    '// Saves per session as published, so a row draws its count line on the',
    '// first paint; the live listener replaces the figures (issue 1966).',
    `export const savedCounts = ${jsValue(savedCounts)};`,
    '',
    '// Approved materials per session as published, so a row has its link on the',
    '// first paint; the live listener replaces the figures (issue 2368).',
    `export const materialCounts = ${jsValue(materialCounts)};`,
    '',
    'export default scheduleData;',
    '',
  ].join('\n');
}

/**
 * speakersData.js — the published speaker list. It is its own module so the
 * app loads it only with the pages that show speakers.
 *
 * @param {{ speakers: object[] }} args
 * @returns {string}
 */
function emitSpeakersData({ speakers }) {
  const sorted = [...speakers].sort((a, b) => a.id.localeCompare(b.id));
  return [
    header([
      'GENERATED FILE — committed public demo copy (ADR 0001, decision 4).',
      '',
      'Regenerate with:  node scripts/generate-content.cjs --demo',
      '',
      'Shape mirrors published speakers_public docs. The historical demo uses',
      'only approved public speaker names and affiliations; no private contacts.',
    ]),
    '',
    `export const speakers = ${jsValue(sorted.map(stripBookkeeping))};`,
    '',
    'export default speakers;',
    '',
  ].join('\n');
}

/**
 * organizationsData.js — published cmsOrganizations docs.
 *
 * @param {object[]} organizations
 * @returns {string}
 */
function emitOrganizationsData(organizations) {
  const sorted = [...organizations].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id),
  );
  return [
    header([
      'GENERATED FILE — committed public demo copy (ADR 0001, decision 4).',
      '',
      'Regenerate with:  node scripts/generate-content.cjs --demo',
      '',
      'Shape mirrors published cmsOrganizations docs. Historical roles are',
      'explicitly labeled and do not imply endorsement of EventRunner.',
      'The NC Local artwork comes from its official public logo source.',
    ]),
    '',
    `export const organizationsData = ${jsValue(sorted.map(stripBookkeeping))};`,
    '',
    'export default organizationsData;',
    '',
  ].join('\n');
}

/**
 * timelineData.js — published cmsTimeline docs (issue #194), oldest first.
 *
 * @param {object[]} [timeline]
 * @returns {string}
 */
function emitTimelineData(timeline = []) {
  const sorted = [...timeline].sort(
    (a, b) => (a.year ?? 0) - (b.year ?? 0) || a.id.localeCompare(b.id),
  );
  return [
    header([
      'GENERATED FILE — committed public demo copy (ADR 0001, decision 4).',
      '',
      'Regenerate with:  node scripts/generate-content.cjs --demo',
      '',
      'Shape mirrors published cmsTimeline docs. Every entry is fictional.',
    ]),
    '',
    `export const timelineData = ${jsValue(sorted.map(stripBookkeeping))};`,
    '',
    'export default timelineData;',
    '',
  ].join('\n');
}

/**
 * theme.css — the design tokens, resolved against `config/theme`.
 *
 * The token graph itself lives in `design/tokens/*.json` and resolves in
 * `scripts/lib/tokens.cjs` (design brief §3.5, §3.6). This function adds
 * only the file header.
 *
 * Colors are stored hex (that is what `validateTheme` accepts) and emitted
 * as space-separated RGB triples so Tailwind's
 * `rgb(var(--…-rgb) / <alpha-value>)` utilities keep opacity modifiers
 * working (§7.2). This is the ONLY file in apps/web allowed to carry raw
 * color values (§7.6 allowlist).
 *
 * @param {object} theme config/theme
 * @returns {string}
 */
function emitThemeCss(theme) {
  const lines = [];
  lines.push('/*');
  lines.push(' * GENERATED FILE — committed public demo copy (ADR 0001, decisions 4 and 10).');
  lines.push(' *');
  lines.push(' * Regenerate with:  node scripts/generate-content.cjs --demo');
  lines.push(' *');
  lines.push(' * At deploy time the same script reads config/theme and writes out-of-tree');
  lines.push(' * (GENERATED_DIR); this committed copy is the approved public demo fixture that keeps');
  lines.push(' * CI builds credential-free. It is the ONLY file in apps/web allowed to carry');
  lines.push(' * raw color values (ADR 0001, decision 10), and values are space-separated RGB');
  lines.push(' * triples so Tailwind rgb(var(--…-rgb) / <alpha-value>) utilities keep opacity');
  lines.push(' * modifiers working (ADR 0001, decision 10).');
  lines.push(' *');
  lines.push(' * The tokens come from design/tokens/*.json through scripts/lib/tokens.cjs');
  lines.push(' * (design brief §3.5). Edit the JSON, never this file.');
  lines.push(' *');
  lines.push(' * EventConfigProvider overrides these same properties at runtime via');
  lines.push(' * <style id="event-theme-runtime">.');
  lines.push(' */');
  lines.push('');
  lines.push(buildTokenCss(theme));
  return `${lines.join('\n')}\n`;
}

/**
 * Every generated file, keyed by its filename.
 *
 * @param {{ event: object, features: object, theme: object, pages: object[],
 *           content: object[], sessions: object[], speakers: object[],
 *           organizations: object[], timeline: object[] }} snapshot
 * @returns {Record<string, string>}
 */
function emitAll(snapshot) {
  return {
    'eventConfig.js': emitEventConfig(snapshot),
    'siteContent.js': emitSiteContent(snapshot.content, snapshot.imageDimensions, snapshot.imageSizes),
    'pagesData.js': emitPagesData(snapshot.pages),
    'updatesData.js': emitUpdatesData(snapshot),
    'contentVersions.js': emitContentVersions(snapshot.contentVersions),
    'scheduleData.js': emitScheduleData(snapshot),
    'speakersData.js': emitSpeakersData(snapshot),
    'organizationsData.js': emitOrganizationsData(snapshot.organizations),
    'timelineData.js': emitTimelineData(snapshot.timeline),
    ...(snapshot.features?.events === true ? { 'eventsData.js': emitEventsData(snapshot.events ?? []) } : {}),
    'theme.css': emitThemeCss(snapshot.theme),
  };
}

module.exports = {
  emitAll,
  emitEventConfig,
  emitSiteContent,
  emitPagesData,
  emitScheduleData,
  emitSpeakersData,
  emitOrganizationsData,
  emitTimelineData,
  emitThemeCss,
  STRIPPED_FIELDS,
  internals: { jsValue, quote, stripBookkeeping },
};
