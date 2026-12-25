// The theme editor — the staff workflow and the page preview (design brief
// §5.2; admin story moment 2; owner review and calibration, 2026-08-27).
//
// A split view: the decisions on one side, the client's REAL rendered page on
// the other, framed as a forme locked in a chase on the admin ground. The
// frame is the only place a client's design renders inside the admin, and the
// room around it never adopts it.
//
// BROAD UNDERNEATH, SIMPLE AT FIRST CONTACT. Task navigation groups the
// choices by what staff are trying to do, keeping one useful set in view:
//   • Identity: logo and icon; extra image slots disclose.
//   • Page style: complete styles, brand colours, header, schedule, navigation
//     and light/dark policy.
//   • Workspace: the admin's own colour scheme.
//   • Advanced: typography, illustrations, shape and overrides.
// All controls stay mounted, and the real preview stays beside the work.
// A server rejection reveals the offending task and nested controls.
//
// CONTRAST. A failing pair is stated inline in the control that caused it,
// naming the pair, the mode, and the measured ratio, and the frame keeps
// rendering so the operator can see what they have done. A draft may hold a
// failing value; a published document may not — `updateTheme` rejects the
// write and states the same three facts (functions/src/admin/config.cjs).
//
// WHAT IS SAVED. config/theme is a WHOLE-DOC replace, so the payload always
// carries every field together: preset, optionPicks, brandColor, tokens,
// motifSet, mode, adminScheme, fonts, texture, radius, density, logos, and
// colors.
// Dropping one on a save would silently delete it — which is exactly what
// would happen to `preset` if this form still sent the pre-preset shape.
//
// A BLANK SHAPE FIELD MEANS "THE STYLE DECIDES". Texture, corners, and
// density are seeded blank when the stored document names none, so opening
// the editor and pressing Publish cannot pin a style to a shape it never
// asked for. That is why Zine keeps its copier grain through a save.
//
// ROOM FOR THE PREVIEW (issue #477). From 1280px the editor and the preview
// sit side by side, and a bar between them (PaneSplitter) sets how wide each
// one is, from 30 to 70 percent of the row. The share is remembered in this
// browser. It changes only the room each pane has: the frame still renders
// at the CSS width the operator picked, and Fit still scales it to the room.
// Below 1280px the panes stack, as before, and there is no bar.
//
// Logo/asset slots are unchanged: config/theme.logos holds PATHS into the
// Storage bucket, and each slot is an ImagePicker over the `branding/`
// namespace. Whatever is in `logos` is carried through every save verbatim.
import AdminPendingSave, { useAdminSaveState } from '../components/AdminPendingSave.jsx';
// The filter-tab look (admin-chipset) for the task tabs.
import '../components/recordList.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  BRAND_STEP_KEYS,
  THEME_HEADERS,
  THEME_HEADER_LOGOS,
  THEME_HERO_LAYOUTS,
  THEME_HOME_LOOKS,
  THEME_PHONE_HEADERS,
  THEME_IMAGE_TREATMENTS,
  THEME_AVATAR_STYLES,
  THEME_LOGO_ALT_MAX,
  THEME_ACCENT_WORDS_MAX,
  THEME_SECTION_BANDS,
  configuredThemeColor,
  contrastRatio,
  getPreset,
  findThemeContrastFailures,
  resolveFontRoles,
  resolveOptionPicks,
  resolveThemePalettes,
} from 'shared/theme';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useAdminApi } from '../adminApi.js';
import { EditConflictNotice, useEditConflict } from '../editConflict.jsx';
import SavedUndo from '../savedUndo.jsx';
import '../components/settingsLayout.css';
import { useAdminPages } from '../useAdminPages.js';
import { useAdminContent } from '../useAdminContent.js';
import HomeHeroImageEditor from '../components/HomeHeroImageEditor.jsx';
import { useRegistrationLink } from '../../lib/useRegistrationLink.js';
import PictureChoice from '../components/PictureChoice.jsx';
import PercentField from '../components/PercentField.jsx';
import { THEME_SITE_STYLE_FIELDS, accentOwnLine, findAccentWords, resolveHeroLayout, resolveSiteStyle, resolveHomeForm } from 'shared/themeAppearance';
import { resolveComingSoonPage } from 'shared/comingSoonPage';
import { SITE_STYLE_CHOICES, SITE_STYLE_LEGENDS } from '../siteStyleChoices.js';
import StyleLookAction from '../components/StyleLookAction.jsx';
import AccentSuggestions from '../components/AccentSuggestions.jsx';
import { useUnsavedNavigation } from '../useUnsavedNavigation.js';
import { UnsavedChangesDialog } from '../components/UnsavedChanges.jsx';
import {
  ADMIN_SCHEME_IDS,
  ADMIN_SCHEME_LABELS,
  DEFAULT_ADMIN_SCHEME,
  DEFAULT_MODE_POLICY,
  DENSITY_IDS,
  FONT_SET_IDS,
  MODE_POLICY_IDS,
  MOTIF_SET_IDS,
  NAV_PLACEMENT_IDS,
  NAV_PLACEMENT_LABELS,
  PRESET_IDS,
  RADIUS_IDS,
  THEME_COLOR_KEYS,
  THEME_COLOR_PROPERTIES,
  THEME_FONT_ROLES,
  TEXTURE_IDS,
  fontSetFaces,
  rgbTripleToHex,
} from '../../lib/themeRuntime.js';
import { clearThemePreview } from '../themePreview.js';
import { BRANDING_SPLIT_KEY, readSplit, writeSplit } from '../layoutPreference.js';
import { useMediaQuery } from '../../lib/viewport.js';
import { choiceCopy, presetCopy } from '../presetCopy.js';
import {
  CheckboxField,
  DestructiveConfirm,
  FieldError,
  Notice,
  Panel,
  SelectField,
  ServerErrorSummary,
  TextField,
  choiceButtonClass,
  linkButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/formControls.jsx';
import AdminPageHeader, { RecordState } from '../components/adminChrome.jsx';
import { state } from '../recordState.js';
import ThemeProof from '../components/ThemeProof.jsx';
import PaneSplitter from '../components/PaneSplitter.jsx';
import ImagePicker from '../components/media/ImagePicker.jsx';
import { EditHold } from '../editHold.jsx';
import { ShownWhenHeld } from '../editHoldContext.js';
import BusyLabel from '../../components/BusyLabel.jsx';

const LOGO_SLOTS = ['primary', 'mark', 'footer', 'ogDefault', 'favicon'];

/** Where the editor and the preview stop stacking (adminWorkspace.css). */
export const BRANDING_SIDE_BY_SIDE = '(min-width: 1280px)';

/** The editor's share of the row, in percent: its limits and its default. */
export const BRANDING_SPLIT = Object.freeze({ min: 30, max: 70, defaultValue: 50 });

/** The two slots the normal workflow asks for, in the order it asks. */
const WORKFLOW_LOGO_SLOTS = ['primary', 'mark'];

/** The rest, behind "More image slots". */
const EXTRA_LOGO_SLOTS = LOGO_SLOTS.filter((slot) => !WORKFLOW_LOGO_SLOTS.includes(slot));

/** What each slot is FOR — a path field alone never says (ADR 0001, decision 10). */
const LOGO_SLOT_LABELS = {
  primary: 'Primary logo',
  mark: 'Square icon',
  footer: 'Footer logo',
  ogDefault: 'Social sharing image',
  favicon: 'Favicon',
};

/**
 * The owner's own art for the motif slots (`config/theme.motifArt`), in the
 * order the page shows them. An empty slot keeps the illustration set's drawing.
 */
const MOTIF_ART_FIELDS = [
  {
    slot: 'empty-state',
    label: 'Empty page drawing',
    hint: 'Shows above the message on a page with nothing in it yet, such as an empty schedule, and on the page-not-found page. Leave it empty to use the illustration set’s drawing.',
  },
  {
    slot: 'divider',
    label: 'Divider that opens the page content',
    hint: 'A wide, short drawing. It shows once on each page, across the full width, between the page’s opening and its first section, and the other sections open on a thin line. Leave it empty to keep the line, or to use the set’s divider when that is on.',
  },
  {
    slot: 'nameplate-mark',
    label: 'Mark beside the event name',
    hint: 'A small square drawing. It shows when “Show a small drawing beside the event name” is on. Leave it empty to use the illustration set’s mark.',
  },
];

const LOGO_SLOT_HINTS = {
  primary: 'Your main logo. It shows at the top of every page and every email. Emails need a PNG or JPG.',
  mark: 'A square version for tight spaces. A square PNG from 512 to 4096 pixels on a side also becomes the app icon.',
  footer: 'Used in the site footer; falls back to the primary logo.',
  ogDefault: 'The image link previews use when a page has none of its own.',
  favicon: 'The browser tab icon.',
};

/** What the header can show (#1167), in the words the control offers. */
const HEADER_LOGO_OPTIONS = [
  { value: 'name', label: 'Name only' },
  { value: 'logo', label: 'Logo only' },
  { value: 'both', label: 'Logo and name' },
];

/** How the home hero places its photograph. Grey bars are text, boxes are the photo. */
const PHONE_HEADER_CLASSIC = { value: 'classic', name: 'Three rows', summary: 'The logo and menu, then tickets, then languages, as now.', shapes: [[14, 3, 36, 34, 'outline'], [17, 6, 12], [42, 6, 5], [17, 13, 30, 4], [17, 21, 12, 2, 'faint']] };
/** The public header on a phone (#2055). */
const PHONE_HEADER_CHOICES = Object.freeze([
  { value: 'auto', name: 'Automatic', summary: 'Two rows on a site with two languages. One row with tickets on a site with one.', shapes: [[4, 3, 26, 34, 'outline'], [7, 6, 9], [22, 6, 5], [7, 13, 11, 4], [20, 13, 7, 4, 'faint'], [34, 3, 26, 34, 'outline'], [37, 6, 7], [46, 5, 6, 4], [54, 6, 3]] },
  { value: 'row', name: 'One row', summary: 'The logo, the name and the menu. Tickets and languages are in the menu.', shapes: [[14, 3, 36, 34, 'outline'], [17, 6, 16], [42, 6, 5]] },
  { value: 'row-tickets', name: 'One row with tickets', summary: 'A small ticket button beside the menu. Languages are in the menu.', shapes: [[14, 3, 36, 34, 'outline'], [17, 6, 11], [31, 5, 9, 5], [43, 6, 4]] },
  { value: 'two-rows', name: 'Two rows', summary: 'Tickets and a short language switch under the logo and the menu.', shapes: [[14, 3, 36, 34, 'outline'], [17, 6, 16], [42, 6, 5], [17, 13, 18, 4], [37, 13, 10, 4, 'faint']] },
]);

/** The home page below the hero (#2055). */
const HOME_LOOK_CHOICES = Object.freeze([
  { value: 'plain', name: 'Plain', summary: 'Lists on one background, with headings at the left.', shapes: [[6, 5, 16], [6, 11, 52, 1], [6, 14, 12], [44, 14, 14], [6, 20, 52, 1], [6, 23, 12], [44, 23, 14], [6, 31, 16]] },
  { value: 'centered', name: 'Centered cards', summary: 'Dates, history and sponsors on drawn cards under centered headings. Large numbers count the days, sessions and speakers once the schedule is public. Speakers, Sponsors, Travel and Tickets have cards too.', shapes: [[1, 1, 62, 18, 'faint'], [24, 3, 16], [8, 8, 23, 8, 'round'], [34, 8, 23, 8, 'round'], [24, 21, 16], [31.5, 26, 1, 13], [14, 29, 13, 5], [36, 27, 22, 9, 'round']] },
  { value: 'left', name: 'Left-aligned cards', summary: 'The same cards and numbers, with headings at the left. The numbers are beside the dates’ heading, and the history has two entries to a row.', shapes: [[1, 1, 62, 18, 'faint'], [8, 3, 16], [42, 3, 4], [48, 3, 4], [54, 3, 4], [8, 8, 23, 8, 'round'], [34, 8, 23, 8, 'round'], [8, 21, 16], [8, 26, 23, 1], [34, 26, 23, 1], [8, 29, 23, 8, 'round'], [34, 29, 23, 8, 'round']] },
]);

const HERO_LAYOUT_CHOICES = Object.freeze([
  { value: 'split', name: 'Beside', summary: 'The photo fills the side of the hero next to the text.', shapes: [[6, 12, 22], [6, 18, 18], [6, 24, 14], [36, 4, 24, 32]] },
  { value: 'image', name: 'Behind', summary: 'The photo fills the whole hero, faded behind the text.', shapes: [[4, 4, 56, 32], [10, 12, 26], [10, 18, 20], [10, 24, 14]] },
  { value: 'banner', name: 'Banner', summary: 'A short strip of the photo above the text, which is centered.', shapes: [[4, 4, 56, 14], [16, 23, 32], [20, 29, 24], [24, 34, 16]] },
  { value: 'stacked', name: 'Below', summary: 'The text first, then the photo below it at full width.', shapes: [[6, 5, 30], [6, 11, 22], [6, 17, 52, 19]] },
]);

/** Where the home hero can show the logo (#1167). */
const HERO_LOGO_OPTIONS = [
  { value: 'off', label: 'No logo' },
  { value: 'above', label: 'Logo above the event name' },
  { value: 'instead', label: 'Logo instead of the event name' },
];

/**
 * A site that has not chosen keeps the header it always had: the logo or
 * icon first, the name beside it on wider screens. It is offered only
 * while nothing is chosen, so the control shows what the site draws.
 */
const HEADER_LOGO_AUTOMATIC = { value: '', label: 'Automatic: logo first, name on wider screens' };

/**
 * The option groups the normal workflow asks about, in the order it asks.
 *
 * Every other group a style declares — the heading face, a style's pen marks
 * — is a typography or an ornament decision, and those live under Advanced.
 * A group this list does not name goes there automatically, so a style that
 * adds one lands in the right place without a code change here.
 */
const WORKFLOW_OPTION_GROUPS = ['nameplate', 'component'];

/** A hex value the schema accepts: #RGB or #RRGGBB. */
const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * The value to hand a native color picker. `<input type="color">` only
 * understands the six-digit form: given #fff it sanitizes the value to black
 * and would then write that black back over a perfectly valid stored color on
 * the next interaction. Expanding the shorthand keeps the picker showing the
 * real color, while the text field beside it still holds what the operator
 * actually typed.
 */
export function toPickerHex(value) {
  if (typeof value !== 'string' || !HEX_COLOR_RE.test(value.trim())) return null;
  const digits = value.trim().slice(1);
  return digits.length === 3
    ? `#${digits.split('').map((ch) => ch + ch).join('')}`
    : `#${digits}`;
}

/**
 * Seed one legacy color input. config/theme.colors wins; otherwise the value
 * currently resolved on :root (the build-time palette from generated
 * theme.css) is read back and converted to hex, so the editor starts from
 * what the site actually looks like rather than from blanks.
 */
function seedColor(colors, key) {
  const configured = configuredThemeColor(colors, key);
  if (configured) return configured;
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return '';
  const resolved = window
    .getComputedStyle(document.documentElement)
    .getPropertyValue(THEME_COLOR_PROPERTIES[key]);
  return rgbTripleToHex(resolved) ?? '';
}

/** The editable form for a stored config/theme document. */
export function toForm(theme) {
  const colors = {};
  for (const key of THEME_COLOR_KEYS) colors[key] = seedColor(theme?.colors, key);
  // A role left blank is the style's to decide. Naming one outright is the
  // advanced path, and it is what a pre-preset deployment already stores.
  const fonts = {};
  for (const role of THEME_FONT_ROLES) {
    fonts[role] = FONT_SET_IDS.includes(theme?.fonts?.[role]) ? theme.fonts[role] : '';
  }
  const logos = {};
  for (const slot of LOGO_SLOTS) {
    logos[slot] = typeof theme?.logos?.[slot] === 'string' ? theme.logos[slot] : '';
  }
  const motifArt = {};
  for (const { slot } of MOTIF_ART_FIELDS) {
    motifArt[slot] = typeof theme?.motifArt?.[slot] === 'string' ? theme.motifArt[slot] : '';
  }
  const tokens = { light: {}, dark: {} };
  for (const mode of ['light', 'dark']) {
    for (const key of THEME_COLOR_KEYS) {
      const stored = theme?.tokens?.[mode]?.[key];
      tokens[mode][key] = typeof stored === 'string' ? stored : '';
    }
  }
  const preset = PRESET_IDS.includes(theme?.preset) ? theme.preset : '';
  const pick = (value, allowed) => (allowed.includes(value) ? value : '');
  return {
    preset,
    optionPicks: preset ? resolveOptionPicks(theme) : {},
    tokens,
    colors,
    fonts,
    hyphenateWords: theme?.hyphenateWords !== false,
    logos,
    motifArt,
    motifSet: pick(theme?.motifSet, MOTIF_SET_IDS),
    nameplateMark: theme?.nameplateMark === true,
    motifMotion: theme?.motifMotion === true,
    setDividers: theme?.setDividers === true,
    hideHeroMark: theme?.hideHeroMark === true,
    fullWidthHeadlines: theme?.fullWidthHeadlines === true,
    sectionBand: pick(theme?.sectionBand, THEME_SECTION_BANDS) || 'none',
    imageTreatment: pick(theme?.imageTreatment, THEME_IMAGE_TREATMENTS) || 'none',
    avatarStyle: pick(theme?.avatarStyle, THEME_AVATAR_STYLES) || 'none',
    avatarMotion: theme?.avatarMotion === true,
    grayscalePortraits: theme?.grayscalePortraits === true,
    // The site style (#2055): each field resolved, today's look when unset.
    ...resolveSiteStyle(theme),
    brandColor: typeof theme?.brandColor === 'string' ? theme.brandColor : '',
    // Blank means "the style decides". Seeding these to a concrete value
    // would let a save pin a style to a shape nobody chose.
    texture: pick(theme?.texture, TEXTURE_IDS),
    radius: pick(theme?.radius, RADIUS_IDS),
    density: pick(theme?.density, DENSITY_IDS),
    // Blank means "not chosen": the header and footer follow the logos the
    // site has, so uploading a first logo still shows it (#1167).
    headerLogo: THEME_HEADER_LOGOS.includes(theme?.headerLogo) ? theme.headerLogo : '',
    footerLogo: typeof theme?.footerLogo === 'boolean' ? theme.footerLogo : '',
    logoAlt: typeof theme?.logoAlt === 'string' ? theme.logoAlt : '',
    headlineAccentWords: typeof theme?.headlineAccentWords === 'string' ? theme.headlineAccentWords : '',
    // null until the organizer decides: the page then works it out.
    headlineAccentOwnLine: typeof theme?.headlineAccentOwnLine === 'boolean' ? theme.headlineAccentOwnLine : null,
    heroLogo: ['off', 'above', 'instead'].includes(theme?.heroLogo) ? theme.heroLogo : '',
    // Blank means "not chosen", which draws the header the site has.
    phoneHeader: pick(theme?.phoneHeader, THEME_PHONE_HEADERS),
    // Blank means "not chosen", which draws the plain home page.
    homeLook: pick(theme?.homeLook, THEME_HOME_LOOKS),
    // Blank means "not chosen", which draws the split hero.
    heroLayout: THEME_HERO_LAYOUTS.includes(theme?.heroLayout) ? theme.heroLayout : '',
    heroFade: resolveHeroLayout(theme).fade,
    // Header style has no field in this editor, but config/theme is replaced
    // whole on publish. Carry the stored value so an unrelated phone-layout
    // change cannot reset the public header or make the draft preview lie.
    header: pick(theme?.header, THEME_HEADERS),
    // A stored document that predates the mode policy has no `mode`, and
    // light is what it renders, so light is what the form starts on.
    mode: MODE_POLICY_IDS.includes(theme?.mode) ? theme.mode : DEFAULT_MODE_POLICY,
    // Blank is a real answer: a site that has never chosen leaves the
    // placement to whatever a page document already stored (back-compat,
    // components/Layout.jsx) and then to the top. Defaulting the form to
    // 'top' would take that fallback away on the next save of any other
    // field on this tab.
    navPlacement: NAV_PLACEMENT_IDS.includes(theme?.navPlacement) ? theme.navPlacement : '',
    // The admin's own colours. A document that names none follows the brand
    // colour, so that is what the form starts on.
    adminScheme: ADMIN_SCHEME_IDS.includes(theme?.adminScheme)
      ? theme.adminScheme
      : DEFAULT_ADMIN_SCHEME,
  };
}

/** Drop the blank entries: an empty field means "not set", never "". */
function sameColour(a, b) {
  const hexA = toPickerHex(a)?.toLowerCase();
  return Boolean(hexA) && hexA === toPickerHex(b)?.toLowerCase();
}

/**
 * A brand colour derives primary, primaryDark and primaryLight in both
 * modes, and a stored override of the same key wins over it
 * (shared/theme resolveThemePalettes). When the organizer commits a
 * different valid brand colour (leaves the field, or closes the picker),
 * those overrides are cleared once, so the preview and the published theme
 * show the colour. Shades typed afterwards stay. Nothing is restored, by
 * decision: going back to the saved colour, or to a blank, also leaves the
 * three fields empty, and a later different colour clears shades typed in
 * between. The empty fields are on screen, and leaving without saving keeps
 * the saved theme. A restore step was tried and lost typed shades.
 */
export function brandColourCommitted(form, before, after) {
  if (!toPickerHex(after) || sameColour(after, before)) return form;
  const tokens = { ...form.tokens };
  for (const mode of ['light', 'dark']) {
    tokens[mode] = { ...form.tokens[mode] };
    for (const key of BRAND_STEP_KEYS) tokens[mode][key] = '';
  }
  return { ...form, tokens };
}

function filled(map) {
  const out = {};
  for (const [key, value] of Object.entries(map)) {
    if (typeof value === 'string' && value.trim()) out[key] = value.trim();
  }
  return out;
}

/**
 * The candidate config/theme document — the WHOLE document, every time.
 * `colors` rides along as stored: for a preset document it is an output the
 * publish path materializes from the resolved palette, and for a pre-preset
 * document it is still the palette. `tokens` is always written, even empty:
 * the live document overlays the deployment snapshot field by field, so an
 * omitted map would let the snapshot's overrides return.
 */
export function toThemeDoc(form) {
  const doc = {
    colors: filled(form.colors),
    fonts: filled(form.fonts),
    hyphenateWords: form.hyphenateWords,
    logos: filled(form.logos),
    // Written even when empty, so removing the last upload brings the
    // illustration set's drawings back over a snapshot that had art.
    motifArt: filled(form.motifArt),
    mode: form.mode,
  };
  if (form.preset) {
    doc.preset = form.preset;
    doc.optionPicks = { ...form.optionPicks };
  }
  const tokens = {};
  for (const mode of ['light', 'dark']) {
    const overrides = filled(form.tokens[mode]);
    if (Object.keys(overrides).length > 0) tokens[mode] = overrides;
  }
  doc.tokens = tokens;
  for (const field of ['texture', 'radius', 'density', 'motifSet', 'header']) {
    if (form[field]) doc[field] = form[field];
  }
  if (form.brandColor.trim()) doc.brandColor = form.brandColor.trim();
  if (form.headerLogo) doc.headerLogo = form.headerLogo;
  if (typeof form.footerLogo === 'boolean') doc.footerLogo = form.footerLogo;
  // Written even when blank: the live document overlays the built
  // snapshot field by field, so an omitted description would bring back
  // the snapshot's old text. Blank means "use the event name".
  doc.logoAlt = form.logoAlt.trim();
  // Written even when blank, for the same reason. Blank means "the last
  // word", as the accent has always marked.
  doc.headlineAccentWords = form.headlineAccentWords.trim();
  if (typeof form.headlineAccentOwnLine === 'boolean') doc.headlineAccentOwnLine = form.headlineAccentOwnLine;
  if (form.heroLogo) doc.heroLogo = form.heroLogo;
  if (form.heroLayout) doc.heroLayout = form.heroLayout;
  if (form.phoneHeader) doc.phoneHeader = form.phoneHeader;
  if (form.homeLook) doc.homeLook = form.homeLook;
  if (form.heroLayout === 'image') doc.heroFade = form.heroFade;
  if (form.navPlacement) doc.navPlacement = form.navPlacement;
  // Written every time, off included: the live document overlays the built
  // snapshot field by field, so an omitted field would keep a snapshot's
  // "on" after someone turned it off.
  doc.nameplateMark = form.nameplateMark;
  doc.motifMotion = form.motifMotion;
  doc.setDividers = form.setDividers;
  doc.hideHeroMark = form.hideHeroMark;
  doc.fullWidthHeadlines = form.fullWidthHeadlines;
  doc.sectionBand = form.sectionBand;
  doc.imageTreatment = form.imageTreatment;
  doc.avatarStyle = form.avatarStyle;
  doc.avatarMotion = form.avatarMotion;
  doc.grayscalePortraits = form.grayscalePortraits;
  for (const field of Object.keys(THEME_SITE_STYLE_FIELDS)) doc[field] = form[field];
  // Written every time, the brand default included. EventConfigProvider
  // overlays the live document on the built snapshot shallowly, so a saved
  // document that omitted the field would inherit whatever scheme the
  // snapshot carries, and "Follow the main brand color" could never be
  // chosen back on such a deployment. Saying `brand` is how a document says
  // it. (A document that predates the field still reads as brand.)
  doc.adminScheme = form.adminScheme || DEFAULT_ADMIN_SCHEME;
  return doc;
}

function themeEditKey(doc) {
  // A preset's legacy colors are derived again by updateTheme.
  const { colors, ...withoutColors } = doc;
  return JSON.stringify(doc.preset ? withoutColors : doc);
}

const COLOR_LABELS = {
  primary: 'Primary',
  primaryDark: 'Primary (dark)',
  primaryLight: 'Primary (light)',
  accent: 'Accent',
  surface: 'Surface',
  surfaceAlt: 'Surface (alt)',
  ink: 'Ink',
  inkMuted: 'Ink (muted)',
  success: 'Success',
  warning: 'Warning',
  danger: 'Danger',
  highlight: 'Highlight',
  keynote: 'Keynote',
};

const MAIN_COLOUR_FIELDS = [
  { key: 'surfaceAlt', label: 'Background color', hint: 'Fills the homepage hero and other alternate panels.' },
  { key: 'accent', label: 'Accent / secondary color', hint: 'Used for accent details in the selected site style.' },
];
const ADVANCED_COLOUR_KEYS = THEME_COLOR_KEYS.filter((key) => !MAIN_COLOUR_FIELDS.some((field) => field.key === key));

function ColourModePicker({ mode, onChange }) {
  return <div role="group" aria-label="Override mode" className="flex items-center gap-xs">
    {['light', 'dark'].map((option) => (
      <button key={option} type="button" aria-pressed={mode === option}
        className={mode === option ? choiceButtonClass : secondaryButtonClass} onClick={() => onChange(option)}>
        {option === 'light' ? 'Light mode' : 'Dark mode'}
      </button>
    ))}
  </div>;
}

function ColourOverride({ field, value, palette, onChange, backgroundFailure, error }) {
  const accent = field.key === 'accent';
  const colour = palette[field.key];
  const text = accent ? colour : palette.ink;
  const background = accent ? palette.surface : colour;
  const picker = toPickerHex(value) || (colour && rgbTripleToHex(colour.join(' '))) || '';
  const accentRatio = accent && text && background ? contrastRatio(text, background) : null;
  let warning = '';
  if (accentRatio !== null && accentRatio < 4.5) {
    warning = `This accent is hard to see on the page background (${accentRatio.toFixed(2)}:1). Aim for at least 4.5:1 if you use it for text.`;
  } else if (backgroundFailure) {
    const problem = backgroundFailure.foreground === 'control'
      ? 'Control borders are hard to see on this color'
      : 'Text is hard to read on this color';
    warning = `${problem} (${backgroundFailure.ratio.toFixed(2)}:1). Choose a color with at least ${backgroundFailure.min}:1 contrast.`;
  }
  return <div className="flex flex-col gap-xs">
    <div className="admin-branding-color-row flex flex-wrap items-end gap-sm">
      <input type="color" aria-label={`${field.label} picker`} value={picker}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-admin-control w-12 rounded-admin-small border-admin-hairline border-admin-rule-control bg-admin-ground-input p-3xs" />
      <div className="min-w-0 flex-1">
        <TextField label={field.label} value={value} onChange={onChange} hint={field.hint} error={error} warning={warning} />
      </div>
    </div>
    {background && text ? <p className="rounded-admin-small border-admin-hairline border-admin-rule-control px-sm py-xs text-admin-sm"
      style={{ backgroundColor: `rgb(${background.join(' ')})`, color: `rgb(${text.join(' ')})` }}>
      {accent ? 'Sample accent' : 'Sample text'}
    </p> : null}
  </div>;
}

/** The three roles the brand colour derives. Everything else is the style's. */
const DERIVED_COLOR_KEYS = ['primary', 'primaryDark', 'primaryLight'];

const FONT_SET_LABELS = {
  'serif-editorial': 'Serif editorial',
  'sans-humanist': 'Sans humanist',
  'script-casual': 'Script casual',
  'young-serif': 'Young Serif',
  playfair: 'Playfair Display',
};

const RADIUS_LABELS = { sharp: 'Sharp', small: 'Small', editorial: 'Editorial (4px)', soft: 'Soft', round: 'Round' };
const DENSITY_LABELS = { tight: 'Tight', comfortable: 'Comfortable', loose: 'Loose' };

/** config/theme.mode, in words an operator can act on (design brief §3.3). */
const MODE_LABELS = {
  light: 'Always light',
  dark: 'Always dark',
  system: 'Follow the reader’s setting',
};

/** What each font role is FOR — the role name alone does not say. */
const FONT_ROLE_LABELS = {
  heading: 'Heading font',
  body: 'Body font',
  data: 'Data font',
  mono: 'Figures and code font',
};

/**
 * The illustration sets. "Motif" is a design word; the control says what a
 * staff member would call the thing (owner review, 2026-08-27).
 */
const MOTIF_SET_LABELS = {
  none: 'No illustrations',
  botanical: 'Botanical plates',
  fauna: 'Fauna engravings',
  cartographic: 'Survey linework',
  windowsill: 'Cat and pothos',
};

const BRANDING_TASKS = [
  { id: 'identity', label: 'Identity', description: 'Logos and icon' },
  { id: 'page-style', label: 'Page style', description: 'Style, colors, layout and light or dark' },
  { id: 'look', label: 'Look and movement', description: 'Movement, loading screen, cards, background, buttons and headline accent' },
  { id: 'workspace', label: 'Workspace', description: 'Colors for the admin' },
  { id: 'advanced', label: 'Advanced', description: 'Type, illustrations, shape and color overrides' },
];

const STORED_PALETTE_LABEL = 'Stored palette';

/** Route a rejected field back to its task, including nested overrides. */
// A conflict on a grouped field (colors, fonts, logos, overrides, style
// options) falls back to the notice's plain message.
const CONFLICT_LABELS = {
  preset: 'Site style',
  brandColor: 'Main brand color',
  headerLogo: 'Header shows',
  heroLogo: 'Homepage hero shows',
  heroLayout: 'Homepage hero layout',
  phoneHeader: 'Phone header',
  homeLook: 'Homepage sections',
  heroFade: 'Fade',
  logoAlt: 'Logo description',
  headlineAccentWords: 'Highlighted words',
  headlineAccentOwnLine: 'Put them on their own line',
  footerLogo: 'Show the logo in the footer',
  navPlacement: 'Where the navigation sits',
  mode: 'Light or dark',
  adminScheme: 'Admin colors',
  motifSet: 'Illustration set',
  nameplateMark: 'Show a small drawing beside the event name',
  motifMotion: 'Let the drawing beside the event name move',
  setDividers: 'Open the page content with the set’s divider',
  hideHeroMark: 'Hide the printer’s mark on the homepage photo',
  fullWidthHeadlines: 'Run headlines the full width',
  sectionBand: 'Ticket page background',
  imageTreatment: 'Photo style',
  avatarStyle: 'People without a photo',
  avatarMotion: 'Let the drawn faces move',
  grayscalePortraits: 'Show speaker photos in black and white',
  ...SITE_STYLE_LEGENDS,
  texture: 'Surface',
  radius: 'Corners',
  density: 'Spacing',
};

// The settings "Use this style's look" lists, by the names their controls use.
const STYLE_LOOK_LABELS = {
  ...CONFLICT_LABELS,
  ...Object.fromEntries(Object.entries(FONT_ROLE_LABELS).map(([role, label]) => [`fonts.${role}`, label])),
  hyphenateWords: 'Hyphenate words',
  optionPicks: 'Style options',
};

function brandingTaskForField(field) {
  if (field?.startsWith('theme.logos')
    || ['theme.headerLogo', 'theme.footerLogo', 'theme.logoAlt', 'theme.heroLogo', 'theme.heroLayout', 'theme.heroFade', 'theme.phoneHeader'].includes(field)) return 'identity';
  if (field === 'theme.brandColor' || /^theme\.tokens\.(light|dark)\.(surfaceAlt|accent)$/.test(field)) return 'page-style';
  if (field === 'theme.adminScheme') return 'workspace';
  if (['theme.texture', 'theme.homeLook', 'theme.headlineAccentWords', 'theme.headlineAccentOwnLine', ...Object.keys(THEME_SITE_STYLE_FIELDS).map((key) => `theme.${key}`)].includes(field)) return 'look';
  if (['theme.preset', 'theme.mode', 'theme.header', 'theme.navPlacement', 'theme.optionPicks.nameplate',
    'theme.optionPicks.component'].includes(field)) return 'page-style';
  return 'advanced';
}

const PUBLISHED = 'Published. The new style is live.';
const UNDONE = 'Undone. The earlier style is live again.';

export default function AdminBranding() {
  const { theme, publicTheme, sources, eventConfig, features } = useEventConfig();
  // What the public header has to show: null while no tickets are on sale.
  const ticketAction = useRegistrationLink();
  // On a site that runs only small events (ADR 0012) the name is the organization's.
  const own = (words) => (features?.events === true ? words?.replaceAll('event name', 'organization name') : words);
  // The stored config/theme alone, not merged with the build snapshot: what
  // the server compares an opened theme with.
  const storedTheme = sources.theme === 'live' ? publicTheme : null;
  const edit = useEditConflict();
  const adoptTheme = edit.adopt;
  const themeOpened = useRef(false);
  useEffect(() => {
    if (themeOpened.current || !storedTheme) return;
    themeOpened.current = true;
    adoptTheme(storedTheme);
  }, [storedTheme, adoptTheme]);
  const call = useAdminApi();
  const { rows: pageRows, ready: pagesReady } = useAdminPages();
  const { rows: contentRows, ready: contentReady } = useAdminContent();

  const [form, setForm] = useState(() => toForm(theme));
  // The headlines the highlighted words mark: the homepage's (its published
  // title, else the event name) and the coming-soon page's. The preview and
  // visitors see published content, so an unpublished draft title is not
  // the headline these words are placed in.
  const accentHeadlines = useMemo(() => {
    const name = String(eventConfig?.name ?? '').trim();
    const stored = contentRows.find((row) => row.live?.section === 'hero' && row.live?.field === 'title')?.live?.value;
    const home = typeof stored === 'string' && stored.trim() ? stored.trim() : name;
    // A site that never set up its coming-soon page has nothing more to check.
    const soon = eventConfig?.comingSoonPage ? resolveComingSoonPage(eventConfig.comingSoonPage, name || 'Event site').headline : home;
    return [home, soon];
  }, [contentRows, eventConfig?.name, eventConfig?.comingSoonPage]);
  const [published, setPublished] = useState(null);
  const [error, setError] = useState(null);
  const { action: saving, set: setSaving, begin: beginSave, capture: captureUnconfirmed, unconfirmed: unconfirmedSave, offline } = useAdminSaveState(false);
  const [heroEdit, setHeroEdit] = useState({ dirty: false, busy: false });
  const leaveGuard = useUnsavedNavigation(heroEdit.dirty || heroEdit.busy, { blocked: saving || heroEdit.busy });
  const [status, setStatus] = useState('');
  // The last publish, with its Undo. An edit after it takes the Undo away,
  // but once Undo is pressed its line stays, so a refusal is always said.
  const [outcome, setOutcome] = useState(null);
  const [undoing, setUndoing] = useState(false);
  const publishCount = useRef(0);
  const latest = useRef({ form, storedTheme });
  useEffect(() => { latest.current = { form, storedTheme }; }, [form, storedTheme]);
  const [activeTask, setActiveTask] = useState('identity');
  // Bumped by Play the movement again: the preview remounts and replays.
  const [previewReplay, setPreviewReplay] = useState(0);
  const [moreLogosOpen, setMoreLogosOpen] = useState(false);
  const [overrideMode, setOverrideMode] = useState('light');
  const errorRef = useRef(null);
  const formRef = useRef(null);
  const siteStylePicker = useRef(null);
  // The last committed valid brand colour: the saved one at load and at
  // reseed, then each valid colour committed. brandColourCommitted compares
  // with it, so an unfinished value or a revert never counts as a change.
  const committedBrand = useRef(form.brandColor);
  const brandPicker = useRef(null);
  const commitBrandColour = useCallback((after) => {
    const before = committedBrand.current;
    if (toPickerHex(after)) committedBrand.current = after;
    setForm((current) => brandColourCommitted(current, before, after));
  }, []);
  // A colour input's native change event fires when the picker closes with a
  // new colour; React's onChange fires on every move inside it.
  const pickerShown = Boolean(toPickerHex(form.brandColor));
  useEffect(() => {
    const node = brandPicker.current;
    if (!node) return undefined;
    const onCommit = (event) => commitBrandColour(event.target.value);
    node.addEventListener('change', onCommit);
    return () => node.removeEventListener('change', onCommit);
  }, [pickerShown, commitBrandColour]);
  const adoptedRef = useRef(sources.theme === 'live');

  // Seeding reads unset colors back from the resolved custom properties, so
  // the preview overlay must be gone first — otherwise a color the saved
  // theme does not set would "revert" to the unsaved candidate. The preview
  // effect in ThemeProof re-applies from the fresh form on the next render.
  const reseedFromTheme = useCallback((themeDoc) => {
    clearThemePreview();
    const next = toForm(themeDoc);
    committedBrand.current = next.brandColor;
    setForm(next);
    setError(null);
    return next;
  }, []);

  // Adopt the runtime doc once CONFIG/THEME itself arrives, then leave the
  // form alone so a listener echo never overwrites in-progress edits.
  useEffect(() => {
    if (adoptedRef.current || sources.theme !== 'live') return;
    adoptedRef.current = true;
    reseedFromTheme(theme);
  }, [sources.theme, theme, reseedFromTheme]);

  const candidate = useMemo(() => toThemeDoc(form), [form]);
  // Said beside the field as the organizer types: words a headline does not
  // hold are not an error, the accent falls back to that headline's last word.
  const accentWordsWarning = useMemo(() => {
    const words = form.headlineAccentWords.trim();
    if (!words) return '';
    const [home, soon] = accentHeadlines;
    const missing = (headline) => Boolean(headline) && !findAccentWords(headline.split(/\s+/), words);
    if (missing(home) && (soon === home || missing(soon))) return `The headline “${home}” does not have these words, so its last word is highlighted.`;
    if (missing(home)) return `The homepage headline “${home}” does not have these words, so its last word is highlighted.`;
    if (soon !== home && missing(soon)) return `The coming-soon headline “${soon}” does not have these words, so its last word is highlighted there.`;
    return '';
  }, [form.headlineAccentWords, accentHeadlines]);
  // Use the acknowledged publish while the listener still has the theme
  // that preceded it. A later snapshot becomes the live baseline again.
  const acknowledged = published?.previous === storedTheme ? published.doc : null;
  const liveTheme = acknowledged ?? theme;
  // Whether the saved theme has a header choice (#1167).
  // A site leaves the old three rows once: a site that never had them, or that
  // published another choice, is not offered them.
  const savedClassicHeader = !THEME_PHONE_HEADERS.includes(liveTheme?.phoneHeader) || liveTheme.phoneHeader === 'classic';
  const savedHeaderLogo = THEME_HEADER_LOGOS.includes(liveTheme?.headerLogo);
  const saved = useMemo(() => themeEditKey(acknowledged ?? toThemeDoc(toForm(theme))), [acknowledged, theme]);
  const isDirty = themeEditKey(candidate) !== saved;

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const fieldErrors = useMemo(() => {
    const map = new Map();
    for (const segment of error?.fieldErrors ?? []) {
      if (segment.field && !map.has(segment.field)) map.set(segment.field, segment.message);
    }
    return map;
  }, [error]);

  // Hidden controls stay mounted so changing tasks never loses a draft.
  // A rejected field brings its task and any nested disclosure back into view.
  useEffect(() => {
    const fields = [...fieldErrors.keys()];
    if (!fields.length) return;
    setActiveTask(brandingTaskForField(fields[0]));
    if (fields.some((field) => EXTRA_LOGO_SLOTS.some((slot) => field === `theme.logos.${slot}`))) {
      setMoreLogosOpen(true);
    }
    const tokenField = fields.find((field) => /^theme\.tokens\.(light|dark)\./.test(field));
    if (tokenField) setOverrideMode(tokenField.split('.')[2]);
  }, [fieldErrors]);

  // The same three facts the publish path states, shown here first: the
  // pair, the mode, and the measured ratio. Keyed by the foreground role in
  // that mode, which is the control an operator would go and change.
  const contrastFailures = useMemo(() => findThemeContrastFailures(candidate), [candidate]);
  const colourPalettes = useMemo(() => resolveThemePalettes(candidate), [candidate]);
  const failureFor = (mode, key) =>
    contrastFailures.find((failure) => failure.mode === mode && failure.foreground === key);

  const preset = getPreset(form.preset);
  // The words for the picked style. The rendering values and the copy are
  // two generated outputs of one source, so a style always has both.
  const copy = presetCopy(form.preset);
  const activeStyle = presetCopy(theme?.preset)?.label ?? STORED_PALETTE_LABEL;
  // The mode the admin mark's legibility is judged in: whichever mode the
  // preview is showing, so the warning and the picture agree.
  const [previewMode, setPreviewMode] = useState('light');
  const sideBySide = useMediaQuery(BRANDING_SIDE_BY_SIDE);
  const [split, setSplit] = useState(() => readSplit(BRANDING_SPLIT_KEY, BRANDING_SPLIT));
  const changeSplit = (next) => {
    writeSplit(BRANDING_SPLIT_KEY, next);
    setSplit(next);
  };

  function setColourOverride(key, value) {
    setForm((current) => ({ ...current, tokens: {
      ...current.tokens, [overrideMode]: { ...current.tokens[overrideMode], [key]: value },
    } }));
  }

  /** One option group, rendered as a picker with the reason for the pick. */
  const optionField = (group, spec) => {
    const groupCopy = copy.options[group];
    const picked = choiceCopy(form.preset, group, form.optionPicks[group]);
    return (
      <SelectField
        key={group}
        label={groupCopy.label}
        hint={picked?.why ?? groupCopy.prompt}
        value={form.optionPicks[group] ?? spec.default}
        options={(spec.choices ?? []).map((choice) => ({
          value: choice.id,
          label: groupCopy.choices[choice.id].label,
        }))}
        onChange={(value) =>
          setForm((c) => ({ ...c, optionPicks: { ...c.optionPicks, [group]: value } }))
        }
        error={fieldErrors.get(`theme.optionPicks.${group}`)}
      />
    );
  };

  // The four faces this document actually resolves to, after the style, the
  // picked heading option, and any role named outright.
  const resolvedRoles = resolveFontRoles(candidate);
  const groupIds = Object.keys(preset?.options ?? {});
  const workflowGroups = WORKFLOW_OPTION_GROUPS.filter((group) => groupIds.includes(group));
  const advancedGroups = groupIds.filter(
    (group) => group !== 'headingFace' && !WORKFLOW_OPTION_GROUPS.includes(group),
  );

  function submit(event) {
    event.preventDefault();
    publish();
  }

  async function publish() {
    if (undoing || !beginSave(true)) return;
    setError(null);
    setStatus('');
    setOutcome(null);
    // Enter in the brand field submits without a blur, so a pending brand
    // colour is committed here before the theme is sent.
    let theme = candidate;
    const committed = brandColourCommitted(form, committedBrand.current, form.brandColor);
    if (toPickerHex(form.brandColor)) committedBrand.current = form.brandColor;
    if (committed !== form) {
      setForm(committed);
      theme = toThemeDoc(committed);
    }
    try {
      // The whole doc is replaced, so every key opened or sent is checked.
      const expected = edit.expectedWhole(theme, storedTheme);
      await call('updateTheme', { theme, ...(expected ? { expected } : {}) }, { alreadyDone: 'unconfirmed' });
      setPublished({ previous: storedTheme, doc: theme });
      adoptTheme(theme);
      publishCount.current += 1;
      setOutcome({
        key: publishCount.current,
        form: committed,
        // No Undo to an unset theme, or to one Publish would refuse.
        undo: expected && findThemeContrastFailures(expected).length === 0
          ? () => undoPublish({ sent: theme, sentForm: committed, prior: expected }) : undefined,
      });
    } catch (err) {
      // A wait message from Discard no longer holds once the publish stops.
      setStatus('');
      if (edit.capture(err)) return;
      edit.noteLost(err, theme);
      if (captureUnconfirmed(err)) return;
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  // The server refuses this whole when someone else changed the same field
  // after the publish, and keeps their changes to other fields.
  async function undoPublish({ sent, sentForm, prior }) {
    const previous = latest.current.storedTheme;
    let saved;
    setUndoing(true);
    setOutcome((current) => (current ? { ...current, pressed: true } : current));
    try {
      ({ saved } = await call('updateTheme', { theme: prior, expected: sent }));
    } finally {
      setUndoing(false);
    }
    // The stored theme: the earlier one, with any field someone else changed since.
    adoptTheme(saved);
    // An edit typed while the Undo ran stays on screen.
    if (latest.current.form !== sentForm) return;
    setPublished({ previous, doc: toThemeDoc(reseedFromTheme(saved)) });
  }

  // Theme fields only: the homepage image editor on this page keeps its own
  // changes and its own Save.
  function revert() {
    // A publish in flight finishes first; discarding under it would mix the
    // two, so the action says why it waits instead of doing nothing.
    if (saving || undoing) {
      setStatus(`The theme is still ${saving ? 'publishing' : 'being undone'}. Discard your theme changes once it finishes.`);
      return;
    }
    setOutcome(null);
    reseedFromTheme(liveTheme);
    edit.reopen(acknowledged ?? storedTheme);
    setStatus('Theme changes discarded. The form shows the published theme.');
  }

  function openSiteStyle() {
    flushSync(() => setActiveTask('page-style'));
    siteStylePicker.current?.querySelector('select')?.focus();
  }

  // A summary link opens the task and image slots that hold its field before
  // it focuses the field (#2551).
  function revealField(control) {
    const task = control.closest('section[id^="admin-theme-"]')?.id.slice('admin-theme-'.length);
    flushSync(() => {
      if (BRANDING_TASKS.some((item) => item.id === task)) setActiveTask(task);
      if (control.closest('#admin-theme-more-logos')) setMoreLogosOpen(true);
    });
  }

  return (
    <EditHold holdKey="config/theme">
    <form ref={formRef} className="flex flex-col gap-md" onSubmit={submit} inert={leaveGuard.pending ? '' : undefined}>
      <AdminPageHeader
        title="Branding"
        state={<RecordState state={isDirty ? state('dirty') : state('live')} />}
        description={(
          <span className="flex flex-wrap items-center gap-x-sm">
            <span>Active site style <strong>{activeStyle}</strong></span>
            <button type="button" className={linkButtonClass} aria-controls="admin-theme-page-style"
              onClick={openSiteStyle}>Change site style</button>
            <span>Changes stay on this screen until you publish.</span>
          </span>
        )}
        // One filled action; Discard sits in the more menu (direction: page anatomy).
        actions={
          <button type="submit" className={primaryButtonClass} disabled={saving || undoing}>
            <BusyLabel busy={saving} pending="Publishing the theme…">Publish the theme</BusyLabel>
          </button>
        }
        more={[{ label: 'Discard theme changes', onSelect: revert }]}
      />

      <AdminPendingSave busy={saving} unconfirmed={unconfirmedSave} offline={offline} />
      <EditConflictNotice
        conflict={edit.conflict}
        latest={storedTheme}
        labels={CONFLICT_LABELS}
        timeZone={eventConfig?.timezone}
        busy={saving}
        onSaveMine={() => { edit.overrule(storedTheme); publish(); }}
        onDiscardMine={() => { reseedFromTheme(theme); adoptTheme(storedTheme); }}
      />
      <ServerErrorSummary error={error} errorRef={errorRef} refusedTitle="The theme was not published" formRef={formRef} onReveal={revealField} />
      {/* One sentence from the first frame, so a result never moves the page. */}
      <p className="admin-settings-status admin-settings-status--undo" role="status">
        {outcome && (outcome.pressed || outcome.form === form) ? (
          <SavedUndo key={outcome.key} inline label="Undo publish" message={PUBLISHED} undo={outcome.undo} undone={UNDONE} />
        ) : <span>{status || (outcome && PUBLISHED) || 'Publishing changes the look of the public site at once.'}</span>}
      </p>
      {contrastFailures.length > 0 ? (
        <Notice
          tone="caution"
          message={`${contrastFailures.length === 1 ? 'One color pair is' : `${contrastFailures.length} color pairs are`} too hard to read, so Publish will refuse this style until ${
            contrastFailures.length === 1 ? 'it is' : 'they are'
          } fixed. You can keep editing. ${contrastFailures
            .map((failure) => failure.message.slice(failure.field.length + 2).replace(/^./, (letter) => letter.toUpperCase()))
            .join('. ')}.`}
        />
      ) : null}

      {/* The four tasks as one row of tabs; the chosen task's description
          shows under them, and each tab carries its own for screen readers. */}
      <div className="flex min-w-0 flex-col gap-2xs">
        {/* The tabs wrap on a narrow phone rather than scroll, and each tab
            holds its hidden description, so nothing widens the page. */}
        <div className="admin-chipset flex-wrap self-start overflow-visible" role="group" aria-label="Branding tasks">
          {BRANDING_TASKS.map((task) => {
            const errorCount = [...fieldErrors.keys()].filter(
              (field) => brandingTaskForField(field) === task.id,
            ).length;
            return (
              <button
                key={task.id}
                id={`admin-theme-task-${task.id}`}
                type="button"
                aria-label={task.label}
                aria-describedby={`admin-theme-task-description-${task.id}`}
                aria-pressed={activeTask === task.id}
                aria-controls={`admin-theme-${task.id}`}
                className="relative"
                onClick={() => setActiveTask(task.id)}
              >
                {task.label}
                {errorCount ? <span className="admin-chipset__count font-semibold text-admin-state-error">{errorCount} to fix</span> : null}
                <span id={`admin-theme-task-description-${task.id}`} className="sr-only">
                  {task.description}{errorCount ? ` · ${errorCount} to fix` : ''}
                </span>
              </button>
            );
          })}
        </div>
        <p className="text-admin-sm text-admin-ink-secondary" aria-hidden="true">
          {BRANDING_TASKS.find((task) => task.id === activeTask)?.description}
        </p>
      </div>

      <div
        className="admin-branding-workspace"
        data-split={sideBySide ? split : undefined}
        style={
          sideBySide
            ? {
                '--admin-branding-editor-share': `${split}fr`,
                '--admin-branding-preview-share': `${100 - split}fr`,
              }
            : undefined
        }
      >
        {/* ------------------------------------------- the staff decisions */}
        <div id="admin-branding-editor" className="admin-branding-controls flex min-w-0 flex-col gap-md">
          <section
            id="admin-theme-identity"
            aria-labelledby="admin-theme-task-identity"
            hidden={activeTask !== 'identity'}
            className="admin-branding-section"
          >
            {/* 2 --------------------------------------------- logo and icon */}
            <Panel
              title="Logo and icon"
              description="Each slot points at a file in the media library. Choose an existing file or upload a new one."
            >
              <div className="admin-branding-grid grid gap-md">
                {WORKFLOW_LOGO_SLOTS.map((slot) => (
                  <ImagePicker
                    key={slot}
                    folder="branding"
                    label={LOGO_SLOT_LABELS[slot] ?? slot}
                    hint={LOGO_SLOT_HINTS[slot]}
                    value={form.logos[slot]}
                    onChange={(value) =>
                      setForm((c) => ({ ...c, logos: { ...c.logos, [slot]: value } }))
                    }
                    error={fieldErrors.get(`theme.logos.${slot}`)}
                  />
                ))}
              </div>
              {/* Where the logo shows (#1167). The preview beside this
                  editor draws the header and footer as the site will. */}
              <div className="admin-branding-grid mt-md grid gap-md">
                <SelectField
                  label="Header shows"
                  value={form.headerLogo}
                  options={savedHeaderLogo ? HEADER_LOGO_OPTIONS : [HEADER_LOGO_AUTOMATIC, ...HEADER_LOGO_OPTIONS]}
                  onChange={(value) => setForm((c) => ({ ...c, headerLogo: value }))}
                  hint="The logo is the primary logo. Without one, the header shows the name."
                  error={fieldErrors.get('theme.headerLogo')}
                />
                <SelectField
                  label="Homepage hero shows"
                  value={form.heroLogo || 'off'}
                  options={HERO_LOGO_OPTIONS.map((option) => ({ ...option, label: own(option.label) }))}
                  onChange={(value) => setForm((c) => ({ ...c, heroLogo: value }))}
                  hint={own('The primary logo, in the hero at the top of the home page. Screen readers and search engines still get the event name.')}
                  error={fieldErrors.get('theme.heroLogo')}
                />
                <TextField
                  label="Logo description"
                  value={form.logoAlt}
                  onChange={(value) => setForm((c) => ({ ...c, logoAlt: value }))}
                  placeholder={eventConfig?.name ?? ''}
                  maxLength={THEME_LOGO_ALT_MAX}
                  hint={own('Read aloud to people who use a screen reader. Leave it blank to use the event name.')}
                  error={fieldErrors.get('theme.logoAlt')}
                />
                <CheckboxField
                  label="Show the logo in the footer"
                  checked={form.footerLogo !== false}
                  onChange={(checked) => setForm((c) => ({ ...c, footerLogo: checked }))}
                  hint="Uses the footer logo, or the primary logo when there is no footer logo."
                />
              </div>
              {/* The hero's photo is the first image block of the home
                  page's hero section, edited below this panel. */}
              <div className="mt-md grid gap-md">
                {/* The choices place the conference's ticket button, which a site
                    that runs small events does not have. */}
                {features?.events === true ? null : (
                  <>
                    <PictureChoice
                      legend="Phone header"
                      choices={savedClassicHeader ? [PHONE_HEADER_CLASSIC, ...PHONE_HEADER_CHOICES] : PHONE_HEADER_CHOICES}
                      columns={PHONE_HEADER_CHOICES.length + (savedClassicHeader ? 1 : 0)}
                      value={form.phoneHeader || 'classic'}
                      onChange={(value) => setForm((c) => ({ ...c, phoneHeader: value }))}
                    />
                    {['auto', 'row-tickets', 'two-rows'].includes(form.phoneHeader) && !ticketAction ? (
                      <p className="text-admin-sm text-admin-ink-secondary">The ticket button shows when tickets are on sale.</p>
                    ) : null}
                    {fieldErrors.get('theme.phoneHeader') ? (
                      <FieldError id="admin-theme-phoneHeader-error" message={fieldErrors.get('theme.phoneHeader')} />
                    ) : null}
                  </>
                )}
                <PictureChoice
                  legend="Homepage hero layout"
                  choices={HERO_LAYOUT_CHOICES}
                  columns={HERO_LAYOUT_CHOICES.length}
                  value={form.heroLayout || 'split'}
                  onChange={(value) => setForm((c) => ({ ...c, heroLayout: value }))}
                />
                {form.heroLayout === 'image' ? (
                  <PercentField
                    label="Fade"
                    hint="How much the page color covers the photo. Even at the lightest fade, the text keeps enough contrast to read, in light and dark."
                    value={form.heroFade}
                    onChange={(value) => setForm((c) => ({ ...c, heroFade: value }))}
                  />
                ) : null}
              </div>
              <div className="mt-sm">
                <ShownWhenHeld open={moreLogosOpen}>{(shown) => (<>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  aria-expanded={shown}
                  aria-controls="admin-theme-more-logos"
                  onClick={() => setMoreLogosOpen((open) => !open)}
                >
                  {shown ? 'Hide the other image slots' : 'More image slots'}
                </button>
                <div
                  id="admin-theme-more-logos"
                  hidden={!shown}
                  className="admin-branding-grid mt-sm grid gap-md"
                >
                  {EXTRA_LOGO_SLOTS.map((slot) => (
                    <ImagePicker
                      key={slot}
                      folder="branding"
                      label={LOGO_SLOT_LABELS[slot] ?? slot}
                      hint={LOGO_SLOT_HINTS[slot]}
                      value={form.logos[slot]}
                      onChange={(value) =>
                        setForm((c) => ({ ...c, logos: { ...c.logos, [slot]: value } }))
                      }
                      error={fieldErrors.get(`theme.logos.${slot}`)}
                    />
                  ))}
                </div>
                </>)}</ShownWhenHeld>
              </div>
            </Panel>

            {/* The home page of an organization lists its events and has no picture place. */}
            {features?.events === true ? null : <HomeHeroImageEditor
              page={pageRows.find((row) => row.id === 'home')}
              rows={contentRows}
              ready={pagesReady && contentReady}
              disabled={saving}
              onEditStateChange={setHeroEdit}
              branding
            />}


          </section>

          <section
            id="admin-theme-page-style"
            aria-labelledby="admin-theme-task-page-style"
            hidden={activeTask !== 'page-style'}
            className="admin-branding-section"
          >
            {/* 1 ------------------------------------------------ site style */}
            <Panel
              title="Site style"
              description="Each style arrives set up and ready — you can publish it as it stands. Picking a style replaces every value you have not set yourself."
            >
              <div ref={siteStylePicker} className="flex flex-col gap-sm">
                <SelectField
                  label="Site style"
                  value={form.preset}
                  options={[
                    { value: '', label: 'None — this deployment’s stored palette' },
                    ...PRESET_IDS.map((id) => ({ value: id, label: presetCopy(id).label })),
                  ]}
                  onChange={(value) =>
                    setForm((c) => ({
                      ...c,
                      preset: value,
                      // A pick from another style's groups means nothing here,
                      // and the server rejects it by name.
                      optionPicks: value ? resolveOptionPicks({ preset: value }) : {},
                    }))
                  }
                  error={fieldErrors.get('theme.preset')}
                />
                {copy ? (
                  <p className="text-admin-sm text-admin-ink-secondary">
                    {copy.summary}
                    <span className="mt-3xs block text-admin-ink-data">
                      Best for: {copy.bestFor}
                    </span>
                  </p>
                ) : null}
                {copy ? (
                  <StyleLookAction form={form} setForm={setForm} styleLabel={copy.label} labels={STYLE_LOOK_LABELS} />
                ) : null}
              </div>
            </Panel>

            {/* 3 ----------------------------------------- main brand colour */}
            <Panel
              title="Main brand color"
              description="Set the main brand color, the hero background and the accent. The brand color supplies the lighter and darker shades for each mode."
            >
              <div className="flex flex-col gap-sm">
                <div className="admin-branding-color-row flex flex-wrap items-end gap-sm">
                  {toPickerHex(form.brandColor) ? (
                    <input
                      type="color"
                      ref={brandPicker}
                      aria-label="Main brand color picker"
                      value={toPickerHex(form.brandColor)}
                      onChange={(event) =>
                        setForm((c) => ({ ...c, brandColor: event.target.value }))
                      }
                      className="min-h-admin-control w-12 rounded-admin-small border-admin-hairline border-admin-rule-control bg-admin-ground-input p-3xs"
                    />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <TextField
                      label="Main brand color"
                      value={form.brandColor}
                      onChange={(value) => setForm((c) => ({ ...c, brandColor: value }))}
                      onBlur={(event) => commitBrandColour(event.target.value)}
                      hint="A hex color, like the one in the client’s brand guide. Leave it blank to keep the style’s own color."
                      error={fieldErrors.get('theme.brandColor')}
                    />
                  </div>
                </div>
                <ColourModePicker mode={overrideMode} onChange={(mode) => {
                  setOverrideMode(mode);
                  setPreviewMode(mode);
                }} />
                <div className="admin-branding-grid grid gap-sm">
                  {MAIN_COLOUR_FIELDS.map((field) => {
                    const palette = colourPalettes[overrideMode];
                    const backgroundFailure = contrastFailures.find((pair) => pair.mode === overrideMode && pair.background === field.key);
                    return <ColourOverride key={field.key} field={field} palette={palette}
                      value={form.tokens[overrideMode][field.key]} onChange={(value) => setColourOverride(field.key, value)}
                      error={fieldErrors.get(`theme.tokens.${overrideMode}.${field.key}`)}
                      backgroundFailure={backgroundFailure} />;
                  })}
                </div>
                {features?.events === true ? null : <AccentSuggestions theme={candidate} rows={contentRows} ready={contentReady}
                  accents={{ light: form.tokens.light.accent ?? '', dark: form.tokens.dark.accent ?? '' }}
                  onPick={({ light, dark }) => setForm((current) => ({ ...current, tokens: {
                    light: { ...current.tokens.light, accent: light },
                    dark: { ...current.tokens.dark, accent: dark },
                  } }))} />}
              </div>
            </Panel>

            {/* 4 and 5 --------------------- header style and schedule style */}
            {preset && workflowGroups.length > 0 ? (
              <Panel
                title="Header and schedule"
                description={`How ${copy.label} sets the top of a page and the programme. Each choice belongs to this style — it remaps values the style already declares and never invents one.`}
              >
                <div className="flex flex-col gap-sm">
                  {workflowGroups.map((group) => optionField(group, preset.options[group]))}
                </div>
              </Panel>
            ) : null}

            {/* 6 -------------------------------------------- light or dark */}
            <Panel title="Navigation">
              <div className="flex flex-col gap-sm">
                <SelectField
                  label="Where the navigation sits"
                  value={form.navPlacement}
                  options={[
                    { value: '', label: `Follow the house default — ${NAV_PLACEMENT_LABELS.top}` },
                    ...NAV_PLACEMENT_IDS.map((id) => ({ value: id, label: NAV_PLACEMENT_LABELS[id] ?? id })),
                  ]}
                  onChange={(value) => setForm((current) => ({ ...current, navPlacement: value }))}
                  hint="Down the side uses a rail on wide screens. On a phone both choices put the menu at the top."
                  error={fieldErrors.get('theme.navPlacement')}
                />
                <div className="grid grid-cols-2 gap-sm" aria-hidden="true">
                  {NAV_PLACEMENT_IDS.map((placement) => (
                    <figure key={placement} className="m-0 flex min-w-0 flex-col gap-2xs">
                      <div className={`flex h-16 gap-2xs rounded-admin-small border-admin-hairline border-admin-rule-control p-2xs ${placement === 'top' ? 'flex-col' : ''}`}>
                        <span className={`block rounded-admin-small bg-admin-action ${placement === 'top' ? 'h-2.5' : 'w-4'}`} />
                        <span className="block flex-1 rounded-admin-small bg-admin-action-soft" />
                      </div>
                      <figcaption className="text-admin-sm text-admin-ink-secondary">{NAV_PLACEMENT_LABELS[placement]}</figcaption>
                    </figure>
                  ))}
                </div>
              </div>
            </Panel>

            <Panel title="Light or dark">
              <SelectField
                label="Light or dark"
                value={form.mode}
                options={MODE_POLICY_IDS.map((id) => ({ value: id, label: MODE_LABELS[id] ?? id }))}
                onChange={(value) => setForm((c) => ({ ...c, mode: value }))}
                hint="Every style defines both. Follow the reader lets each visitor’s own setting decide."
                error={fieldErrors.get('theme.mode')}
              />
            </Panel>

          </section>

          <section
            id="admin-theme-look"
            aria-labelledby="admin-theme-task-look"
            hidden={activeTask !== 'look'}
            className="admin-branding-section"
          >
            {/* The public site's look and movement, after the 2026 Summit
                site (#2055). Each choice starts on today's look; the preview
                shows the candidate, and Play again replays its movement. */}
            <Panel
              title="Look and movement"
              description="How the public site looks and moves. Each one starts as your site is today. The preview shows your choice before you publish."
            >
              <div className="grid gap-md">
                {/* These are the sections of a conference's home page. */}
                {features?.events === true ? null : (
                  <div>
                    <PictureChoice
                      legend="Homepage sections"
                      choices={HOME_LOOK_CHOICES}
                      columns={HOME_LOOK_CHOICES.length}
                      value={form.homeLook || 'plain'}
                      onChange={(value) => setForm((c) => ({ ...c, homeLook: value }))}
                    />
                    {resolveHomeForm(form) ? (
                      <p className="mt-2xs text-admin-sm text-admin-ink-secondary">{presetCopy(form.preset)?.label} has its own arrangement, so both card looks give the same pages.</p>
                    ) : null}
                    {fieldErrors.get('theme.homeLook') ? (
                      <FieldError id="admin-theme-homeLook-error" message={fieldErrors.get('theme.homeLook')} />
                    ) : null}
                  </div>
                )}
                {Object.entries(SITE_STYLE_LEGENDS).map(([field, legend]) => (
                  <div key={field}>
                    <PictureChoice
                      legend={legend}
                      choices={field === 'texture'
                        ? [{ value: '', name: 'Your style’s own', summary: 'The background your site style comes with.', shapes: SITE_STYLE_CHOICES.texture[0].shapes }, ...SITE_STYLE_CHOICES.texture]
                        : SITE_STYLE_CHOICES[field]}
                      columns={field === 'texture' ? 5 : SITE_STYLE_CHOICES[field].length}
                      value={form[field]}
                      onChange={(value) => setForm((c) => ({ ...c, [field]: value }))}
                    />
                    {fieldErrors.get(`theme.${field}`) ? (
                      <FieldError id={`admin-theme-${field}-error`} message={fieldErrors.get(`theme.${field}`)} />
                    ) : null}
                    {field === 'headlineAccent' && form.headlineAccent && form.headlineAccent !== 'none' ? (
                      <div className="mt-sm">
                        <TextField
                          label="Highlighted words"
                          value={form.headlineAccentWords}
                          onChange={(value) => setForm((c) => ({ ...c, headlineAccentWords: value }))}
                          placeholder={accentHeadlines[0]?.trim().split(/\s+/).pop() ?? ''}
                          maxLength={THEME_ACCENT_WORDS_MAX}
                          hint={own('Words of the headline to set in the accent, such as two words of your event name. Leave it blank for the last word.')}
                          warning={accentWordsWarning}
                          error={fieldErrors.get('theme.headlineAccentWords')}
                        />
                        {form.headlineAccentWords.trim() ? (
                          <div className="mt-xs">
                            <CheckboxField
                              label="Put them on their own line"
                              checked={form.headlineAccentOwnLine ?? accentOwnLine(accentHeadlines[0].split(/\s+/), form.headlineAccentWords)}
                              onChange={(checked) => setForm((c) => ({ ...c, headlineAccentOwnLine: checked }))}
                              hint="The rest of the headline starts on the next line. Words at the start or end of the headline start with this on."
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ))}
                <div>
                  <button
                    type="button"
                    className={secondaryButtonClass}
                    onClick={() => setPreviewReplay((count) => count + 1)}
                  >
                    Play the movement again
                  </button>
                  <p className="mt-2xs text-admin-sm text-admin-ink-secondary">
                    Reopens the preview so the movement plays from the start. Readers who ask their device for less motion see the finished page.
                  </p>
                </div>
              </div>
            </Panel>
          </section>

          <section
            id="admin-theme-workspace"
            aria-labelledby="admin-theme-task-workspace"
            hidden={activeTask !== 'workspace'}
            className="admin-branding-section"
          >
            {/* 7 ------------------------------------ the admin's own colours */}
            {/* THE ROOM, NOT THE PAGE. Every other decision on this tab is
                about the client's site. This one is about the admin around
                it: the rail, the filled button, the links and the focus ring.
                Whatever seeds it — the main brand color by default, or a
                house scheme — is worked into a family that holds its contrast
                in both modes (shared/theme deriveAdminScheme), so there is no
                wrong answer here either. The frame never shows it, because the
                public site never gets it. */}
            <Panel
              title="Admin colors"
              description="The color of this admin’s rail, buttons and links. The public site never uses it."
            >
              <SelectField
                label="Admin colors"
                value={form.adminScheme}
                options={ADMIN_SCHEME_IDS.map((id) => ({
                  value: id,
                  label: ADMIN_SCHEME_LABELS[id] ?? id,
                }))}
                onChange={(value) => setForm((c) => ({ ...c, adminScheme: value }))}
                hint="Whichever color you pick is adjusted until white text and the focus ring hold their contrast in light and dark. The admin changes color when the theme is published."
                error={fieldErrors.get('theme.adminScheme')}
              />
            </Panel>

          </section>

          <section
            id="admin-theme-advanced"
            aria-labelledby="admin-theme-task-advanced"
            hidden={activeTask !== 'advanced'}
            className="admin-branding-section"
          >
            {/* ----------------------------------------------- the Advanced */}
            <Panel
              title="Advanced"
              description="Everything else the system can do. Nothing here is needed for a finished site."
            >
              <div className="flex flex-col gap-md">
              {/* ------------------------------------------- typography */}
              <section aria-labelledby="admin-theme-typography">
                <h3
                  id="admin-theme-typography"
                  className="font-admin-ui text-admin-lg font-bold text-admin-ink"
                >
                  Typography
                </h3>
                <p className="mb-sm mt-3xs text-admin-sm text-admin-ink-secondary">
                  The style names a face for every role. The heading face has
                  curated alternates that stay inside the style; naming a role
                  outright leaves the curated set behind.
                </p>
                {/* The recommended pairing, in the faces' own names. The
                    library is 23 families; this is the four a reader of THIS
                    site actually gets, so it is worth stating rather than
                    leaving an operator to read it off four select boxes. */}
                <dl className="mb-sm grid grid-cols-[auto,1fr] gap-x-sm gap-y-3xs font-admin-data text-admin-xs text-admin-ink-data">
                  {THEME_FONT_ROLES.map((role) => (
                    <div key={role} className="contents">
                      <dt>{FONT_ROLE_LABELS[role] ?? role}</dt>
                      <dd>{fontSetFaces(resolvedRoles[role])?.family ?? '—'}</dd>
                    </div>
                  ))}
                </dl>
                <div className="admin-branding-grid grid gap-sm">
                  {preset?.options?.headingFace
                    ? optionField('headingFace', preset.options.headingFace)
                    : null}
                  {THEME_FONT_ROLES.map((role) => (
                    <SelectField
                      key={role}
                      label={FONT_ROLE_LABELS[role] ?? `${role} font`}
                      value={form.fonts[role]}
                      options={[
                        { value: '', label: 'The style’s own face' },
                        ...FONT_SET_IDS.map((id) => ({
                          value: id,
                          label: FONT_SET_LABELS[id] ?? id,
                        })),
                      ]}
                      onChange={(value) =>
                        setForm((c) => ({ ...c, fonts: { ...c.fonts, [role]: value } }))
                      }
                      error={fieldErrors.get(`theme.fonts.${role}`)}
                    />
                  ))}
                </div>
                <div className="mt-md">
                  <CheckboxField
                    label="Hyphenate words"
                    hint="Allow the browser to hyphenate words at line breaks on the public site."
                    checked={form.hyphenateWords}
                    onChange={(hyphenateWords) => setForm((current) => ({ ...current, hyphenateWords }))}
                  />
                </div>
              </section>

              {/* ---------------------------------------- illustrations */}
              <section aria-labelledby="admin-theme-illustrations">
                <h3
                  id="admin-theme-illustrations"
                  className="font-admin-ui text-admin-lg font-bold text-admin-ink"
                >
                  Illustrations
                </h3>
                <div className="mt-sm">
                  <SelectField
                    label="Illustration set"
                    value={form.motifSet}
                    options={[
                      {
                        value: '',
                        label: preset
                          ? `The style’s own set (${MOTIF_SET_LABELS[preset.motifSet] ?? preset.motifSet})`
                          : 'No illustrations',
                      },
                      ...MOTIF_SET_IDS.map((id) => ({
                        value: id,
                        label: MOTIF_SET_LABELS[id] ?? id,
                      })),
                    ]}
                    onChange={(value) => setForm((c) => ({ ...c, motifSet: value }))}
                    hint="Small drawings that carry a style’s vocabulary. They take the page’s own ink and never carry their own color, and a page never shows more than three."
                    error={fieldErrors.get('theme.motifSet')}
                  />
                </div>
                <div className="mt-md">
                  <CheckboxField
                    label={own('Show a small drawing beside the event name')}
                    hint={own('Puts the illustration set’s small mark in the header, next to the event name.')}
                    checked={form.nameplateMark}
                    onChange={(nameplateMark) => setForm((current) => ({ ...current, nameplateMark }))}
                  />
                </div>
                <div className="mt-sm">
                  <CheckboxField
                    label={own('Let the drawing beside the event name move')}
                    hint="The drawing breathes slowly, and a drawing with a tail flicks it once when the page opens and when someone points at the name. Visitors who ask their device for less motion see it still."
                    checked={form.motifMotion}
                    onChange={(motifMotion) => setForm((current) => ({ ...current, motifMotion }))}
                  />
                </div>
                <div className="mt-sm">
                  <CheckboxField
                    label="Open the page content with the set’s divider"
                    hint="The illustration set’s divider shows once on each page, across the full width, between the page’s opening and its first section. The other sections open on a thin line. A divider you upload below is used instead."
                    checked={form.setDividers}
                    onChange={(setDividers) => setForm((current) => ({ ...current, setDividers }))}
                  />
                </div>
                <p className="mt-md text-admin-sm text-admin-ink-secondary">
                  Use your own drawings in place of the set’s. An SVG drawing takes the page’s ink color, like the set’s own, so it shows in light and dark. A PNG, JPG or WebP keeps its own colors. The browser tab icon and the square icon are under Logo and icon.
                </p>
                <div className="admin-branding-grid mt-sm grid gap-md">
                  {MOTIF_ART_FIELDS.map(({ slot, label, hint }) => (
                    <ImagePicker
                      key={slot}
                      folder="branding"
                      label={label}
                      hint={hint}
                      value={form.motifArt[slot]}
                      onChange={(value) =>
                        setForm((c) => ({ ...c, motifArt: { ...c.motifArt, [slot]: value } }))
                      }
                      error={fieldErrors.get(`theme.motifArt.${slot}`)}
                    />
                  ))}
                </div>
              </section>

              {/* --------------------------------- surface, shape, extras */}
              <section aria-labelledby="admin-theme-shape">
                <h3
                  id="admin-theme-shape"
                  className="font-admin-ui text-admin-lg font-bold text-admin-ink"
                >
                  Surface and shape
                </h3>
                <div className="admin-branding-grid mt-sm grid gap-sm">
                  <SelectField
                    label="Corners"
                    value={form.radius}
                    options={[
                      { value: '', label: 'The style’s own corners' },
                      ...RADIUS_IDS.map((id) => ({ value: id, label: RADIUS_LABELS[id] ?? id })),
                    ]}
                    onChange={(value) => setForm((c) => ({ ...c, radius: value }))}
                    error={fieldErrors.get('theme.radius')}
                  />
                  <SelectField
                    label="Spacing"
                    value={form.density}
                    options={[
                      { value: '', label: 'The style’s own spacing' },
                      ...DENSITY_IDS.map((id) => ({ value: id, label: DENSITY_LABELS[id] ?? id })),
                    ]}
                    onChange={(value) => setForm((c) => ({ ...c, density: value }))}
                    hint="How much room a page gives its content. Tight fits more on a screen; loose is easier to scan."
                    error={fieldErrors.get('theme.density')}
                  />
                  <SelectField
                    label="Ticket page background"
                    value={form.sectionBand}
                    options={[
                      { value: 'none', label: 'Same as the page' },
                      { value: 'tickets', label: 'A band in your other colours' },
                    ]}
                    onChange={(value) => setForm((c) => ({ ...c, sectionBand: value }))}
                    hint="Sets the ticket page on a band in your other colour set: light on a dark site, dark on a light one."
                    error={fieldErrors.get('theme.sectionBand')}
                  />
                  <SelectField
                    label="Photo style"
                    value={form.imageTreatment}
                    options={[
                      { value: 'none', label: 'As uploaded' },
                      { value: 'halftone', label: 'Halftone, like a newspaper photo' },
                    ]}
                    onChange={(value) => setForm((c) => ({ ...c, imageTreatment: value }))}
                    hint="Shows the event photo on the homepage and the schedule, and each banner's own image, in warm black and white through a fine dot screen."
                    error={fieldErrors.get('theme.imageTreatment')}
                  />
                  <SelectField
                    label="People without a photo"
                    value={form.avatarStyle}
                    options={[
                      { value: 'none', label: 'Their initial' },
                      { value: 'blocks', label: 'A drawn face: blocks' },
                      { value: 'doodles', label: 'A drawn face: doodles' },
                    ]}
                    onChange={(value) => setForm((c) => ({ ...c, avatarStyle: value }))}
                    hint="What shows for a speaker, attendee or admin team member who has no photo. Each person always gets the same face, drawn in your site’s colors. A photo always shows instead when there is one."
                    error={fieldErrors.get('theme.avatarStyle')}
                  />
                  {advancedGroups.map((group) => optionField(group, preset.options[group]))}
                </div>
                <div className="mt-md grid gap-sm">
                  <CheckboxField
                    label="Hide the printer’s mark on the homepage photo"
                    hint="Some styles print a small registration mark, a circle with a cross, in a corner of the homepage photo. This turns it off."
                    checked={form.hideHeroMark}
                    onChange={(hideHeroMark) => setForm((current) => ({ ...current, hideHeroMark }))}
                  />
                  <CheckboxField
                    label="Run headlines the full width"
                    hint="Headlines fill their column line by line. Off, the site evens out the line lengths of a headline that wraps."
                    checked={form.fullWidthHeadlines}
                    onChange={(fullWidthHeadlines) => setForm((current) => ({ ...current, fullWidthHeadlines }))}
                  />
                  <CheckboxField
                    label="Let the drawn faces move"
                    hint="The drawn faces for people without a photo blink and shift now and then. Visitors who ask their device for less motion see them still."
                    checked={form.avatarMotion}
                    onChange={(avatarMotion) => setForm((current) => ({ ...current, avatarMotion }))}
                  />
                  <CheckboxField
                    label="Show speaker photos in black and white"
                    hint="Helps speaker photos from different cameras and backgrounds look like one set. The uploaded photos do not change."
                    checked={form.grayscalePortraits}
                    onChange={(grayscalePortraits) => setForm((current) => ({ ...current, grayscalePortraits }))}
                  />
                </div>
              </section>

              {/* -------------------------------- advanced color settings */}
              <section aria-labelledby="admin-theme-colors">
                <h3
                  id="admin-theme-colors"
                  className="font-admin-ui text-admin-lg font-bold text-admin-ink"
                >
                  Advanced color settings
                </h3>
                <p className="mb-sm mt-3xs text-admin-sm text-admin-ink-secondary">
                  Set any color by hand, per mode. A value here wins over the
                  brand color and over the style in that mode only; a blank
                  field keeps the worked-out value. Every pair is measured as
                  you type, and publishing a failing pair is refused.
                </p>

                <ColourModePicker mode={overrideMode} onChange={setOverrideMode} />

                <div className="admin-branding-grid mt-sm grid gap-sm">
                  {ADVANCED_COLOUR_KEYS.map((key) => {
                    const failure = failureFor(overrideMode, key);
                    const derived = form.brandColor.trim() && DERIVED_COLOR_KEYS.includes(key);
                    return (
                      <TextField
                        key={`${overrideMode}-${key}`}
                        label={`${COLOR_LABELS[key] ?? key} — ${overrideMode}`}
                        value={form.tokens[overrideMode][key]}
                        onChange={(value) => setColourOverride(key, value)}
                        hint={
                          failure
                            ? `${failure.message.slice(failure.field.length + 2).replace(/^./, (letter) => letter.toUpperCase())}.`
                            : derived
                              ? 'Blank uses the shade worked out from the main brand color.'
                              : undefined
                        }
                        error={fieldErrors.get(`theme.tokens.${overrideMode}.${key}`)}
                      />
                    );
                  })}
                </div>

                <div className="mt-sm">
                  <DestructiveConfirm
                    trigger={`Reset the ${overrideMode} colors`}
                    title={`Reset the ${overrideMode} colors`}
                    confirmLabel="Reset these colors"
                    consequence={`This clears the advanced ${overrideMode} overrides. The background and accent choices stay in your draft.`}
                    permanence="The draft keeps everything else. Reverting to the saved theme brings them back until you publish."
                    onConfirm={() =>
                      setForm((c) => ({
                        ...c,
                        tokens: {
                          ...c.tokens,
                          [overrideMode]: {
                            ...c.tokens[overrideMode],
                            ...Object.fromEntries(ADVANCED_COLOUR_KEYS.map((key) => [key, ''])),
                          },
                        },
                      }))
                    }
                  />
                </div>

                {form.preset ? null : (
                  // A deployment made before presets existed keeps its stored
                  // palette, and this is the control that edits it.
                  <div className="admin-branding-grid mt-md grid gap-sm">
                    {THEME_COLOR_KEYS.map((key) => (
                      <div key={key} className="admin-branding-color-row flex flex-wrap items-end gap-sm">
                        {toPickerHex(form.colors[key]) ? (
                          <input
                            type="color"
                            aria-label={`${COLOR_LABELS[key] ?? key} color picker`}
                            value={toPickerHex(form.colors[key])}
                            onChange={(event) =>
                              setForm((c) => ({
                                ...c,
                                colors: { ...c.colors, [key]: event.target.value },
                              }))
                            }
                            className="min-h-admin-control w-12 rounded-admin-small border-admin-hairline border-admin-rule-control bg-admin-ground-input p-3xs"
                          />
                        ) : null}
                        <div className="min-w-0 flex-1">
                          <TextField
                            label={COLOR_LABELS[key] ?? key}
                            value={form.colors[key]}
                            onChange={(value) =>
                              setForm((c) => ({ ...c, colors: { ...c.colors, [key]: value } }))
                            }
                            error={fieldErrors.get(`theme.colors.${key}`)}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </Panel>
          </section>

        </div>

        {sideBySide ? (
          <PaneSplitter
              id="admin-branding-splitter"
              label="Resize the editor and the preview"
              valueText={`Editor ${split}%, preview ${100 - split}%`}
              value={split}
              {...BRANDING_SPLIT}
              onChange={changeSplit}
              controls="admin-branding-editor"
              className="admin-splitter--tall"
            />
        ) : null}

        {/* --------------------------------------------- the page preview */}
        <div className="admin-branding-preview">
          {sideBySide ? (
            <div className="admin-branding-layout-actions">
              <button
                type="button"
                className={linkButtonClass}
                disabled={split === BRANDING_SPLIT.defaultValue}
                onClick={() => {
                  changeSplit(BRANDING_SPLIT.defaultValue);
                  // The button turns off at the default; the bar keeps the focus.
                  document.getElementById('admin-branding-splitter')?.focus();
                }}
              >
                Reset widths
              </button>
            </div>
          ) : null}
          <ThemeProof
            replay={previewReplay}
            themeDoc={candidate}
            styleName={copy?.label ?? STORED_PALETTE_LABEL}
            isDirty={isDirty}
            mode={previewMode}
            onModeChange={setPreviewMode}
          />
        </div>
      </div>
      {leaveGuard.pending ? createPortal(
        <UnsavedChangesDialog onStay={leaveGuard.stay} onDiscard={leaveGuard.discard} canDiscard={leaveGuard.canDiscard} />,
        document.body,
      ) : null}
    </form>
    </EditHold>
  );
}
