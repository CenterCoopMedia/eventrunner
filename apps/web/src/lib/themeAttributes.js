import { resolveImageTreatment, resolveMotifSet, resolveThemeOptions, themePresetId } from 'shared/themeAppearance';

export function resolveRootAttributes(themeDoc) {
  return {
    theme: themePresetId(themeDoc),
    motifSet: resolveMotifSet(themeDoc),
    noHyphenation: themeDoc?.hyphenateWords === false,
    // Written only when a client picks a treatment, so an event that never
    // chose one carries no new attribute.
    imageTreatment: resolveImageTreatment(themeDoc) === 'none' ? null : resolveImageTreatment(themeDoc),
    // data-theme-options: the look switches that are on, or null.
    themeOptions: resolveThemeOptions(themeDoc),
  };
}
