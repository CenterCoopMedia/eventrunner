import {
  THEME_SITE_STYLE_FIELDS,
  resolveImageTreatment,
  resolveMotifSet,
  resolveSiteStyle,
  resolveThemeOptions,
  themePresetId,
} from 'shared/themeAppearance';

// The site style fields that style the page (#2055). The loading screen, the
// session page and the attendees page are component decisions, not stylesheet
// ones, so they carry no attribute.
const SITE_STYLE_ATTRIBUTE_FIELDS = Object.keys(THEME_SITE_STYLE_FIELDS)
  .filter((field) => !['loadingScreen', 'sessionPage', 'attendeesPage'].includes(field));

export function resolveRootAttributes(themeDoc) {
  const style = resolveSiteStyle(themeDoc);
  // dataset key -> value, or null when the field is at its first value, so
  // a site that never chose carries no attribute.
  const siteStyle = Object.fromEntries(SITE_STYLE_ATTRIBUTE_FIELDS.map((field) => [
    field,
    style[field] === THEME_SITE_STYLE_FIELDS[field][0] ? null : style[field],
  ]));
  return {
    theme: themePresetId(themeDoc),
    motifSet: resolveMotifSet(themeDoc),
    noHyphenation: themeDoc?.hyphenateWords === false,
    // Written only when a client picks a treatment, so an event that never
    // chose one carries no new attribute.
    imageTreatment: resolveImageTreatment(themeDoc) === 'none' ? null : resolveImageTreatment(themeDoc),
    // data-theme-options: the look switches that are on, or null.
    themeOptions: resolveThemeOptions(themeDoc),
    // data-movement, data-cards, data-buttons, data-headline-accent.
    siteStyle,
  };
}

/** Write or clear each site style attribute on one element. */
export function writeSiteStyleAttributes(element, siteStyle) {
  for (const field of SITE_STYLE_ATTRIBUTE_FIELDS) {
    if (siteStyle?.[field]) element.dataset[field] = siteStyle[field];
    else delete element.dataset[field];
  }
}

/** The dataset keys writeSiteStyleAttributes owns. */
export const SITE_STYLE_DATASET_KEYS = Object.freeze([...SITE_STYLE_ATTRIBUTE_FIELDS]);
