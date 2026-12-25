// "Use this style's look" in Branding (#2055). Picking a style changes only
// the style and its option picks, so a site keeps every setting it made for
// its old look, and some of those fight the new style: its own fonts, an
// illustration set, a section band. This builds the form that gives the
// look the style preview shows: the style's recommended options and site
// style, with each fighting override back to "the style decides". Colors,
// logos, pictures, words, layout and light or dark stay the organizer's.
import { THEME_SITE_STYLE_FIELDS, recommendedConfiguration } from 'shared/themeAppearance';

// Each setting a look replaces, at the value a fresh site has.
const LOOK_RESETS = Object.freeze({
  texture: '',
  radius: '',
  density: '',
  motifSet: '',
  hyphenateWords: true,
  nameplateMark: false,
  motifMotion: false,
  setDividers: false,
  hideHeroMark: false,
  fullWidthHeadlines: false,
  sectionBand: 'none',
  imageTreatment: 'none',
  avatarStyle: 'none',
  avatarMotion: false,
  grayscalePortraits: false,
});

const samePicks = (a, b) => {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...keys].every((key) => a?.[key] === b?.[key]);
};

/**
 * The form with the picked style's look, and each setting it changes.
 *
 * @param {object} form the Branding form
 * @returns {{ next: object, changes: Array<{ field: string, value: unknown }> }|null}
 *   null without a style
 */
export function styleLook(form) {
  const recommended = recommendedConfiguration(form.preset);
  if (!recommended) return null;
  const { optionPicks } = recommended;
  // What comes first on the Attendees page is no part of a look.
  const siteStyle = Object.fromEntries(Object.keys(THEME_SITE_STYLE_FIELDS)
    .filter((field) => field !== 'attendeesPage').map((field) => [field, recommended[field]]));
  const set = { ...siteStyle, ...LOOK_RESETS };
  const changes = [];
  if (!samePicks(form.optionPicks, optionPicks)) changes.push({ field: 'optionPicks', value: optionPicks });
  for (const [field, value] of Object.entries(set)) {
    if (form[field] !== value) changes.push({ field, value });
  }
  for (const [role, value] of Object.entries(form.fonts)) {
    if (value) changes.push({ field: `fonts.${role}`, value: '' });
  }
  const fonts = Object.fromEntries(Object.keys(form.fonts).map((role) => [role, '']));
  return { next: { ...form, ...set, optionPicks: { ...optionPicks }, fonts }, changes };
}

/**
 * The form with the settings a look changed put back as they were. A
 * setting edited since the look was applied keeps its new value.
 *
 * @param {object} form the form now
 * @param {object} before the form the look was applied to
 * @param {object} applied the form the look produced
 * @param {Array<{ field: string }>} changes what the look changed
 */
export function undoStyleLook(form, before, applied, changes) {
  const next = { ...form, fonts: { ...form.fonts } };
  for (const { field } of changes) {
    if (field.startsWith('fonts.')) {
      const role = field.slice('fonts.'.length);
      if (form.fonts[role] === applied.fonts[role]) next.fonts[role] = before.fonts[role];
    } else if (field === 'optionPicks' ? samePicks(form.optionPicks, applied.optionPicks) : form[field] === applied[field]) {
      next[field] = before[field];
    }
  }
  return next;
}
