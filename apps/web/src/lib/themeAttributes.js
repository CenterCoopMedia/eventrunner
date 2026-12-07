import { resolveMotifSet, themePresetId } from 'shared/themeAppearance';

export function resolveRootAttributes(themeDoc) {
  return {
    theme: themePresetId(themeDoc),
    motifSet: resolveMotifSet(themeDoc),
    noHyphenation: themeDoc?.hyphenateWords === false,
  };
}
