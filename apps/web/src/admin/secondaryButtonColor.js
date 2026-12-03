// The secondary color button (issue #1668). The theme stylesheet draws the
// site's primary action instead when no text reads on the secondary color
// (shared/theme secondaryButtonColors); these say why, in both editors.

/**
 * Why the secondary color cannot be chosen, or '' when it can.
 *
 * @param {{ ok: boolean, mode: string, missing?: true }} measured shared/theme secondaryButtonText
 */
export function secondaryColorReason(measured) {
  if (measured.ok) return '';
  return measured.missing
    ? `this theme does not set the color for ${measured.mode} mode`
    : `text hard to read in ${measured.mode} mode`;
}

/**
 * The sentence under a button color set to the secondary color while the
 * site draws the brand color instead, or undefined when it does not.
 */
export function secondaryFallbackWarning(measured, chosen) {
  if (!chosen || measured.ok) return undefined;
  return measured.missing
    ? `This theme does not set the secondary color for ${measured.mode} mode, so the site shows this button in the brand color.`
    : `Text is hard to read on the secondary color in ${measured.mode} mode, so the site shows this button in the brand color.`;
}
