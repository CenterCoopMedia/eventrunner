// What visitors get now, for the lists and panels of records that save to a
// private draft. The live revision answers; the draft only when nothing is live.

/** True for a record that the site does not show by its own switch. */
export const hiddenFromSite = (row) => (row.live ?? row.current)?.visible === false;

/** Why a record shows nowhere now, or null when it shows. `off` names a feature that is off. */
export function nowhereNote(live, off = null) {
  if (off) return `Nowhere now: ${off}`;
  if (!live) return 'Nowhere yet. Once published, it appears in the places below.';
  return live.visible === false
    ? 'Nowhere now: it is hidden from the site. Once shown, it appears in the places below.'
    : null;
}
