'use strict';

// The small generated subset, not presetCatalog.cjs: the public shell loads
// this module at first paint, and the palettes and admin tokens it would
// otherwise carry are already in the generated stylesheet.
const { PRESET_APPEARANCE, MOTIF_SET_IDS } = require('./presetAppearance.cjs');

/**
 * What `config/theme.mode` may say (brief §3.3). `system` follows the
 * `prefers-color-scheme` media query and updates when it changes.
 */
const THEME_MODE_POLICIES = Object.freeze(['light', 'dark', 'system']);

/**
 * The policy a theme document without a `mode` field gets. Existing
 * deployments predate the field, so the default must be the behavior they
 * already have: always light.
 */
const DEFAULT_MODE_POLICY = 'light';

/**
 * What `config/theme.texture` may say (ADR 0001, decision 10): the page
 * background. `flat` is first because it is the base default; paper,
 * parchment and grid are opt-ins (#2055).
 */
const THEME_TEXTURES = Object.freeze(['flat', 'paper', 'parchment', 'grid']);

/** The texture a theme document without a `texture` field renders. */
const DEFAULT_TEXTURE = 'flat';

/**
 * What `config/theme.header` may say (design brief §2.1). The active theme
 * names the default header for its deployment; `standard` is the base.
 */
const THEME_HEADERS = Object.freeze(['standard', 'masthead', 'compact', 'minimal']);

/** The header a theme that names none renders. */
const DEFAULT_HEADER = 'standard';

/**
 * Resolve the header a page renders. The theme supplies the default and a
 * page's stated header wins over it; anything unrecognized falls to the base
 * rather than rendering no header at all.
 *
 * @param {unknown} themeHeader what `config/theme.header` says
 * @param {unknown} [pageHeader] what the page's `layout.header` says
 * @returns {'standard'|'masthead'|'compact'|'minimal'}
 */
function resolveHeader(themeHeader, pageHeader) {
  if (THEME_HEADERS.includes(pageHeader)) return pageHeader;
  if (THEME_HEADERS.includes(themeHeader)) return themeHeader;
  return DEFAULT_HEADER;
}

/**
 * What `config/theme.radius` may say (ADR 0001, decision 10). `small` is the 2px-to-4px
 * step Newsroom modern and Civic ask for (brief §4.2, §4.4).
 */
const THEME_RADIUS_IDS = Object.freeze(['sharp', 'small', 'editorial', 'soft', 'round']);

/** What a preset's `shape.density` may say (brief §4, §6.1). */
const THEME_DENSITIES = Object.freeze(['tight', 'comfortable', 'loose']);

/**
 * Where the site puts its navigation (design brief §6.1, and this review).
 *
 * IT IS A SITE SETTING, NOT A PAGE ONE. The navigation is the part of the
 * shell that tells a reader where they are and what else there is. A reader
 * who meets a top nav on the home page and a side rail on the schedule has
 * been handed two different sites; the nav stops being furniture they can
 * stop noticing, which is the whole job of furniture.
 *
 * So the site's answer lives here, in `config/theme`, beside the rest of
 * what the site is shaped like — the preset, the texture, the radius, the
 * mode policy — and one choice covers every page that does not say
 * otherwise.
 *
 * A PAGE MAY SAY OTHERWISE, and when it does it wins. `layout.navPlacement`
 * on a page document is read FIRST by the shell (apps/web/src/components/
 * Layout.jsx), and the page editor offers it in Advanced: the exception is
 * deliberate work an operator does for one page, not a question every page
 * has to answer. Reading it first is also what keeps a deployment that set
 * it per page, before this setting existed, rendering what it rendered.
 */
const THEME_NAV_PLACEMENTS = Object.freeze(['top', 'side']);

/** What a site with no stated navigation placement renders at. */
const DEFAULT_NAV_PLACEMENT = 'top';

/**
 * Resolve a mode policy to the mode that should render.
 *
 * @param {unknown} policy `light`, `dark`, `system`, or anything else
 * @param {boolean} prefersDark what `prefers-color-scheme: dark` reports
 * @returns {'light'|'dark'}
 */
function resolveMode(policy, prefersDark) {
  const chosen = THEME_MODE_POLICIES.includes(policy) ? policy : DEFAULT_MODE_POLICY;
  if (chosen === 'system') return prefersDark ? 'dark' : 'light';
  return chosen;
}

/** The six preset ids (brief §4). `data-theme` carries one of these. */
const THEME_PRESET_IDS = Object.freeze(Object.keys(PRESET_APPEARANCE));

/**
 * ALL SIX STYLES ARE FIRST-CLASS (owner calibration, 2026-08-27).
 *
 * An earlier pass split the catalog into a `stable` launch surface and an
 * `experimental` group. That is withdrawn. Every style is complete,
 * accessible, responsive, and offered without a warning label. What replaces
 * the tier is progressive disclosure:
 *
 *   - `THEME_PRESET_IDS` is the picker order, and order is the only ranking.
 *     It is a recommendation, not a verdict.
 *   - Every style ships ONE recommended configuration — the option defaults
 *     in its preset file — that works the moment it is picked.
 *     `recommendedConfiguration` builds the `config/theme` a fresh pick
 *     produces, and `theme.test.cjs` measures all six against the contrast
 *     bar in both modes.
 *   - Everything past that first excellent configuration lives behind the
 *     editor's Advanced disclosure.
 */

/**
 * The `config/theme` a staff member gets the moment they pick a style: the
 * style id, its recommended option picks and every site style field (#2055).
 * A style that names no site style writes each field's first value, today's
 * look, so leaving a style that turned the fields on also turns them off.
 *
 * @param {string} id a preset id
 * @returns {{ preset: string, optionPicks: Record<string, string>,
 *             movement: string, loadingScreen: string, cards: string,
 *             buttons: string, headlineAccent: string }|null}
 */
function recommendedConfiguration(id) {
  const preset = presetAppearance(id);
  if (!preset) return null;
  return { preset: id, optionPicks: { ...preset.optionDefaults }, ...resolveSiteStyle(preset.siteStyle) };
}

/**
 * The style a new deployment gets (owner review, 2026-08-27; kept by the
 * calibration).
 *
 * The brief §4.2 named Newsroom. Institutional is the onboarding default
 * instead: it is the plainest of the six, it targets the highest
 * accessibility bar, and it is the look a client is least likely to have to
 * undo. That is a decision about where a client STARTS, not a ranking of the
 * six. The demo fixture stays on Newsroom, which is the story written for
 * exactly that event.
 */
const DEFAULT_PRESET_ID = 'civic';

/** The motif sets `config/theme.motifSet` may name (brief §3.8). */
const THEME_MOTIF_SET_IDS = Object.freeze([...MOTIF_SET_IDS]);

/**
 * The preset a `config/theme` document runs.
 *
 * A document that names no preset is a deployment made before presets
 * existed. It keeps the pre-preset behavior: its stored `colors` map is the
 * whole light palette and the dark palette is derived from it. Naming a
 * preset switches the base to that preset's two authored palettes.
 *
 * @param {object} theme
 * @returns {string|null} preset id, or null for a pre-preset document
 */
function themePresetId(theme) {
  const id = theme?.preset;
  return THEME_PRESET_IDS.includes(id) ? id : null;
}

/**
 * The first-paint subset of one style; `getPreset` in theme.cjs is the full
 * design data.
 *
 * @param {string} id
 * @returns {{ id: string, shape: object, motifSet: string, optionDefaults: object }|null}
 */
function presetAppearance(id) {
  return Object.prototype.hasOwnProperty.call(PRESET_APPEARANCE, id) ? PRESET_APPEARANCE[id] : null;
}

/**
 * The shape settings that render: the preset's, with anything
 * `config/theme` names outright winning.
 *
 * @param {object} theme
 * @returns {{ radius: string|null, texture: string|null, density: string|null }}
 */
function resolveShape(theme) {
  const shape = presetAppearance(themePresetId(theme))?.shape || {};
  const pick = (value, fallback, allowed) => {
    if (allowed.includes(value)) return value;
    if (allowed.includes(fallback)) return fallback;
    return null;
  };
  return {
    radius: pick(theme?.radius, shape.radius, THEME_RADIUS_IDS),
    texture: pick(theme?.texture, shape.texture, THEME_TEXTURES),
    // Density is an Advanced setting like the other two (owner review,
    // 2026-08-27): the style states one, and a client may name another. A
    // document that names neither — one made before presets existed — takes
    // the middle step, which is what those surfaces already render.
    density: pick(theme?.density, shape.density, THEME_DENSITIES) || 'comfortable',
  };
}

/**
 * Where the site puts its navigation.
 *
 * `null` is a real answer and a different one from `'top'`: it means the
 * site has not chosen. The shell asks the page first, this second, and
 * DEFAULT_NAV_PLACEMENT only when neither has anything to say — so
 * reporting "not chosen" as `'top'` here would turn a site that never
 * decided into a site that decided against every page's rail.
 *
 * @param {object} theme
 * @returns {'top'|'side'|null}
 */
function resolveNavPlacement(theme) {
  return THEME_NAV_PLACEMENTS.includes(theme?.navPlacement) ? theme.navPlacement : null;
}

/**
 * The motif set the root element switches to (brief §3.8). The client's
 * choice wins; otherwise the preset's default; otherwise `none`.
 *
 * @param {object} theme
 * @returns {string}
 */
function resolveMotifSet(theme) {
  if (THEME_MOTIF_SET_IDS.includes(theme?.motifSet)) return theme.motifSet;
  const preset = presetAppearance(themePresetId(theme));
  if (preset && THEME_MOTIF_SET_IDS.includes(preset.motifSet)) return preset.motifSet;
  return 'none';
}

/**
 * What the header shows as the site's identity (#1167): the event name, the
 * primary logo instead of the name, or both. `name` may still carry the
 * square icon beside the name, as it always has.
 */
const THEME_HEADER_LOGOS = Object.freeze(['name', 'logo', 'both']);

/**
 * Where the home hero shows the primary logo (#1167): not at all (the
 * default), above the event name, or instead of it. The event name stays
 * the page's h1 either way.
 */
const THEME_HERO_LOGOS = Object.freeze(['off', 'above', 'instead']);

/**
 * How the home hero places its picture: beside the copy (split, the
 * default), behind the whole hero (image) under a surface-colored layer
 * like the coming-soon page's background image, in a short band above a
 * centered title (banner), or tall below the copy (stacked).
 */
const THEME_HERO_LAYOUTS = Object.freeze(['split', 'image', 'banner', 'stacked']);
const DEFAULT_HERO_LAYOUT = 'split';
/** How much of the photograph shows through that layer, 0 to 100. */
const DEFAULT_HERO_FADE = 50;

/**
 * What `config/theme.phoneHeader` may say (#2055): the public header below
 * 640px. `classic` is first because it is what a site that never chose draws,
 * so no launched site changes with a release. `auto` follows the site's
 * languages. The rest name one layout: the ticket button in the menu, in the
 * one row, or on a second row beside the languages.
 */
const THEME_PHONE_HEADERS = Object.freeze(['classic', 'auto', 'row', 'row-tickets', 'two-rows']);

/**
 * The phone header a site draws; never `auto`.
 *
 * @param {object} theme
 * @param {boolean} [bilingual] the site offers more than one language
 * @returns {'classic'|'row'|'row-tickets'|'two-rows'}
 */
function resolvePhoneHeader(theme, bilingual = false) {
  const chosen = THEME_PHONE_HEADERS.includes(theme?.phoneHeader) ? theme.phoneHeader : THEME_PHONE_HEADERS[0];
  if (chosen !== 'auto') return chosen;
  return bilingual ? 'two-rows' : 'row-tickets';
}

/**
 * What `config/theme.homeLook` may say (#2055): the home page below the hero.
 * `plain` is first because it is what a site that never chose draws.
 */
const THEME_HOME_LOOKS = Object.freeze(['plain', 'centered', 'left']);

/**
 * The home look a site draws. A style with a home arrangement of its own
 * (homeForm in its preset) has one place for the headings on every page that
 * follows the look, whichever card look the site picked: the text edge, or the
 * middle for a title page.
 */
function resolveHomeLook(theme) {
  const look = THEME_HOME_LOOKS.includes(theme?.homeLook) ? theme.homeLook : THEME_HOME_LOOKS[0];
  const form = presetAppearance(themePresetId(theme))?.homeForm;
  if (look === 'plain' || !form) return look;
  return form === 'title-page' ? 'centered' : 'left';
}

/** The home arrangement a style has of its own, or null: only a card look draws it. */
function resolveHomeForm(theme) {
  return resolveHomeLook(theme) === 'plain' ? null : presetAppearance(themePresetId(theme))?.homeForm ?? null;
}

const ROOM_VIEWS = Object.freeze({ 'wall-label': 'floor-plan', 'lower-third': 'listings' });

/**
 * How the schedule's room view is drawn where a style with a home arrangement
 * of its own has session cards: Gallery's floor plan, Listings' grid with time
 * across, or null for the table every other style has.
 */
function resolveRoomView(theme) {
  return resolveSiteStyle(theme).scheduleLayout === 'cards' ? ROOM_VIEWS[presetAppearance(themePresetId(theme))?.homeForm] ?? null : null;
}

/** Whether the session cards are the lines of a program, as Playbill draws them. */
function isRunningOrder(theme) {
  return resolveSiteStyle(theme).scheduleLayout === 'cards' && presetAppearance(themePresetId(theme))?.homeForm === 'title-page';
}

/** The stored hero layout and fade, or the defaults for anything else. */
function resolveHeroLayout(theme) {
  const layout = THEME_HERO_LAYOUTS.includes(theme?.heroLayout) ? theme.heroLayout : DEFAULT_HERO_LAYOUT;
  const fade = Number.isInteger(theme?.heroFade) && theme.heroFade >= 0 && theme.heroFade <= 100
    ? theme.heroFade : DEFAULT_HERO_FADE;
  return { layout, fade };
}

/**
 * The header identity a theme asks for. A theme that has not chosen keeps
 * the rule the header had before the choice existed: an uploaded primary
 * logo leads the name, otherwise the name stands alone.
 *
 * @param {object} theme
 * @param {boolean} hasLogo whether an uploaded primary logo resolves
 * @returns {'name'|'logo'|'both'}
 */
function resolveHeaderLogo(theme, hasLogo) {
  if (THEME_HEADER_LOGOS.includes(theme?.headerLogo)) return theme.headerLogo;
  return hasLogo ? 'both' : 'name';
}

/**
 * Whether the footer shows a logo. A theme that has not chosen shows one
 * whenever a footer or primary logo is set (#1166).
 *
 * @param {object} theme
 * @returns {boolean}
 */
function resolveFooterLogo(theme) {
  return typeof theme?.footerLogo === 'boolean' ? theme.footerLogo : true;
}

/**
 * Which part of a page sits on a band in the other mode's palette: none, or
 * the ticket section. A dark site shows its tickets on its light
 * palette and a light site on its dark one, so every pair inside the band is
 * a pair the other mode already passes. Off unless a client picks it.
 */
const THEME_SECTION_BANDS = Object.freeze(['none', 'tickets']);

/**
 * How the hero and banner photographs render: as uploaded, or through a
 * halftone dot screen in the theme's own ink. Off unless a client picks it.
 */
const THEME_IMAGE_TREATMENTS = Object.freeze(['none', 'halftone']);

/**
 * What stands in for a person with no photo (#1830): their initial ('none',
 * as before), or a drawn face from one of the vendored Winkfold packs
 * (components/editorial/avatarArt). A photo always wins.
 */
const THEME_AVATAR_STYLES = Object.freeze(['none', 'blocks', 'doodles']);

/**
 * @param {object} theme
 * @returns {'none'|'blocks'|'doodles'}
 */
function resolveAvatarStyle(theme) {
  return THEME_AVATAR_STYLES.includes(theme?.avatarStyle) ? theme.avatarStyle : 'none';
}

/**
 * @param {object} theme
 * @returns {'none'|'tickets'}
 */
function resolveSectionBand(theme) {
  return THEME_SECTION_BANDS.includes(theme?.sectionBand) ? theme.sectionBand : 'none';
}

/**
 * @param {object} theme
 * @returns {'none'|'halftone'}
 */
function resolveImageTreatment(theme) {
  return THEME_IMAGE_TREATMENTS.includes(theme?.imageTreatment) ? theme.imageTreatment : 'none';
}

/**
 * Whether the header shows the motif set's nameplate mark beside the event
 * name. Only an explicit `true` turns it on, so every event saved before the
 * setting existed renders exactly as it did.
 *
 * @param {object} theme
 * @returns {boolean}
 */
function resolveNameplateMark(theme) {
  return theme?.nameplateMark === true;
}

/**
 * Per-site look switches in config/theme, each written to `<html>` as one
 * token of `data-theme-options` for index.css to match with `~=`. Every one
 * is off unless the field is literally `true`, so an event saved before a
 * switch existed renders as it did.
 *
 * - hideHeroMark: hides the press registration mark on the hero art (Zine).
 * - fullWidthHeadlines: headlines wrap to their full column, not balanced.
 * - motifMotion: the nameplate mark breathes and flicks its tail.
 * - setDividers: the motif set's divider opens the page content once, and
 *   section heads take the hairline. Layout and SectionHead read it from
 *   the theme.
 * - avatarMotion: the drawn avatars (avatarStyle) move.
 * - grayscalePortraits: speaker photos render in black and white.
 */
const THEME_LOOK_SWITCHES = Object.freeze({
  hideHeroMark: 'hide-hero-mark',
  fullWidthHeadlines: 'full-width-headlines',
  motifMotion: 'motif-motion',
  setDividers: 'set-dividers',
  avatarMotion: 'avatar-motion',
  grayscalePortraits: 'grayscale-portraits',
});

/**
 * @param {object} theme
 * @returns {string|null} the space-separated tokens, or null when none is on
 */
function resolveThemeOptions(theme) {
  const on = Object.entries(THEME_LOOK_SWITCHES)
    .filter(([field]) => theme?.[field] === true)
    .map(([, token]) => token);
  return on.length > 0 ? on.join(' ') : null;
}

/**
 * The public-site style choices of #2055, the 2026 Summit's look and motion.
 * Each field names its values, first value first: that first value is what
 * a site that never chose renders, which is today's look. A site style
 * field other than the first value is written to `<html>` as its data
 * attribute, so CSS and the motion module key on it and a launched site
 * carries no new attribute until its organizer picks something.
 *
 * - movement: no motion, gentle reveals, or gentle reveals plus ambient
 *   motion (specks, larger travel).
 * - loadingScreen: the first-visit logo screen.
 * - cards: today's ruled cards, drawn sketch cards, or a soft shadow.
 * - buttons: today's flat buttons, or a solid offset shadow.
 * - headlineAccent: a handwritten accent face on marked headline words.
 * - scheduleLayout: today's ruled programme, or session cards beside large
 *   start times with a filter bar that stays in reach.
 * - sessionPage: today's page with Save after the description, or Save as a
 *   button under the title.
 * - attendeesPage: today's page with the feed before the directory, or the
 *   directory first. A new site starts on the second (scripts/lib/theme.cjs).
 */
const THEME_SITE_STYLE_FIELDS = Object.freeze({
  movement: Object.freeze(['off', 'gentle', 'lively']),
  loadingScreen: Object.freeze(['off', 'logo']),
  cards: Object.freeze(['ruled', 'sketch', 'soft-shadow']),
  buttons: Object.freeze(['flat', 'offset']),
  headlineAccent: Object.freeze(['none', 'handwritten']),
  scheduleLayout: Object.freeze(['list', 'cards']),
  sessionPage: Object.freeze(['save-last', 'save-first']),
  attendeesPage: Object.freeze(['feed-first', 'people-first']),
});

/**
 * The site style a theme renders, every field resolved: a stored value the
 * field allows, otherwise its first value.
 *
 * @param {object} theme
 * @returns {{ movement: string, loadingScreen: string, cards: string,
 *             buttons: string, headlineAccent: string, scheduleLayout: string,
 *             sessionPage: string, attendeesPage: string }}
 */
function resolveSiteStyle(theme) {
  const out = {};
  for (const [field, allowed] of Object.entries(THEME_SITE_STYLE_FIELDS)) {
    out[field] = allowed.includes(theme?.[field]) ? theme[field] : allowed[0];
  }
  return out;
}

/** The longest phrase an organizer may highlight in a headline. */
const THEME_ACCENT_WORDS_MAX = 80;

const wordKey = (word) => word.toLocaleLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/**
 * Where the organizer's highlighted words sit in a headline (#2055), as
 * [first, last] word indexes, or null when the headline does not hold
 * them. Matched to consecutive whole words, ignoring case and the
 * punctuation at a word's edges, at the first match. Naming every word is
 * no match: the accent never takes the whole headline.
 *
 * @param {string[]} words the headline's words, in order
 * @param {string} [phrase]
 * @returns {[number, number]|null}
 */
function findAccentWords(words, phrase = '') {
  if (!Array.isArray(words)) return null;
  const wanted = String(phrase ?? '').trim().split(/\s+/).map(wordKey).filter(Boolean);
  if (!wanted.length) return null;
  // A word of punctuation alone ("&") has no key: match on the words that
  // do, then map back to the headline's own word indexes.
  const keyed = words.map((word, index) => ({ key: wordKey(word), index })).filter((word) => word.key);
  if (wanted.length >= keyed.length) return null;
  for (let start = 0; start + wanted.length <= keyed.length; start += 1) {
    if (wanted.every((word, i) => keyed[start + i].key === word)) {
      return [keyed[start].index, keyed[start + wanted.length - 1].index];
    }
  }
  return null;
}

/**
 * Which words of a headline the accent marks (#2055), as [first, last]
 * word indexes. The organizer's words where the headline holds them;
 * otherwise (blank, or the name was edited later) the last word, as the
 * accent always has. Never an error. A one-word headline marks nothing.
 *
 * @param {string[]} words the headline's words, in order
 * @param {string} [phrase]
 * @returns {[number, number]|null}
 */
function accentWordRange(words, phrase = '') {
  if (!Array.isArray(words) || words.length < 2) return null;
  return findAccentWords(words, phrase) ?? [words.length - 1, words.length - 1];
}

/**
 * Whether the highlighted words take a line of their own (#2055). Only
 * words the organizer named and the headline holds can: the last-word
 * fallback stays inline, as the accent always was. A stored true or false
 * wins; without one, a phrase that starts or ends the headline takes its
 * own line and one in the middle stays inline.
 *
 * @param {string[]} words the headline's words, in order
 * @param {string} [phrase]
 * @param {boolean} [ownLine] the organizer's choice, when stored
 * @returns {boolean}
 */
function accentOwnLine(words, phrase = '', ownLine) {
  const found = findAccentWords(words, phrase);
  if (!found) return false;
  if (typeof ownLine === 'boolean') return ownLine;
  return found[0] === 0 || found[1] === words.length - 1;
}

/** The page grounds the look stylesheet draws. */
const LOOK_TEXTURES = Object.freeze(['parchment', 'grid']);

/**
 * Whether a theme uses anything the look stylesheet draws (#2055): cards,
 * buttons, a headline accent, a schedule layout or a home look other than
 * today's, or a drawn page ground. A style with a home arrangement of its own
 * marks the open page in the header there, so it uses the stylesheet with
 * plain sections too.
 * A site that keeps today's look never downloads that stylesheet.
 *
 * @param {object} theme config/theme
 * @returns {boolean}
 */
function siteLookInUse(theme) {
  const style = resolveSiteStyle(theme);
  return ['cards', 'buttons', 'headlineAccent', 'scheduleLayout'].some((field) => style[field] !== THEME_SITE_STYLE_FIELDS[field][0])
    || resolveHomeLook(theme) !== THEME_HOME_LOOKS[0]
    || LOOK_TEXTURES.includes(theme?.texture)
    || Boolean(presetAppearance(themePresetId(theme))?.homeForm);
}

module.exports = {
  THEME_SITE_STYLE_FIELDS,
  resolveSiteStyle,
  THEME_ACCENT_WORDS_MAX,
  accentWordRange,
  findAccentWords,
  accentOwnLine,
  siteLookInUse,
  THEME_LOOK_SWITCHES,
  resolveThemeOptions,
  THEME_SECTION_BANDS,
  THEME_IMAGE_TREATMENTS,
  THEME_AVATAR_STYLES,
  resolveAvatarStyle,
  resolveSectionBand,
  resolveImageTreatment,
  resolveNameplateMark,
  THEME_HEADER_LOGOS,
  THEME_HERO_LOGOS,
  THEME_HERO_LAYOUTS,
  THEME_PHONE_HEADERS,
  resolvePhoneHeader,
  THEME_HOME_LOOKS,
  resolveHomeLook,
  resolveHomeForm,
  resolveRoomView,
  isRunningOrder,
  DEFAULT_HERO_FADE,
  resolveHeroLayout,
  resolveHeaderLogo,
  resolveFooterLogo,
  THEME_MODE_POLICIES,
  DEFAULT_MODE_POLICY,
  THEME_TEXTURES,
  DEFAULT_TEXTURE,
  THEME_HEADERS,
  DEFAULT_HEADER,
  resolveHeader,
  THEME_RADIUS_IDS,
  THEME_DENSITIES,
  THEME_NAV_PLACEMENTS,
  DEFAULT_NAV_PLACEMENT,
  resolveMode,
  THEME_PRESET_IDS,
  recommendedConfiguration,
  DEFAULT_PRESET_ID,
  THEME_MOTIF_SET_IDS,
  themePresetId,
  resolveShape,
  resolveNavPlacement,
  resolveMotifSet,
};
