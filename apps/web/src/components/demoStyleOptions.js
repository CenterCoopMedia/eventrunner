import { DEMO_STYLE_IDS } from './demoStyleIds.js';

export { isDemoStyleId } from './demoStyleIds.js';

const STYLE_COPY = Object.freeze({
  civic: Object.freeze({
    label: 'Institutional',
    summary:
      'Formal layout with clear hierarchy, restrained decoration, and Public Sans body text.',
  }),
  newsroom: Object.freeze({
    label: 'NC Local',
    summary:
      'NC Local editorial style: Teal, lavender, warm surfaces and broad serif headlines.',
  }),
  broadsheet: Object.freeze({
    label: 'Broadsheet',
    summary:
      'Newspaper layout with large serif headings, strong rules, and dense programme listings.',
  }),
  atlas: Object.freeze({
    label: 'Atlas',
    summary:
      'Navigation-focused layout with map grids, route marks, and compact schedule data.',
  }),
  'field-guide': Object.freeze({
    label: 'Field Guide',
    summary:
      'Natural-history layout with serif type, line drawings, specimen labels, and optional paper texture.',
  }),
  zine: Object.freeze({
    label: 'Zine',
    summary:
      'High-contrast layout with bold display type, monospaced text, and limited accent color.',
  }),
  sketchbook: Object.freeze({
    label: 'Sketchbook',
    summary:
      'Warm paper layout with a display serif, a handwritten accent, drawn cards, and buttons that lift.',
  }),
  gallery: Object.freeze({
    label: 'Gallery',
    summary:
      'Museum-wall layout with one sans-serif at two weights, large pictures, and pale wall labels.',
  }),
  listings: Object.freeze({
    label: 'Listings',
    summary:
      'Broadcast-guide layout with a condensed sans-serif, solid label cells, and a schedule with time across and rooms down.',
  }),
  playbill: Object.freeze({
    label: 'Playbill',
    summary:
      'Theater-program layout with a warm serif, a centered title page, and a schedule set as a running order with dotted lines.',
  }),
  mosaic: Object.freeze({
    label: 'Mosaic',
    summary:
      'Color-tile layout with a condensed sans-serif, square blocks for days, sessions and speakers, and a wall of shapes in place of a photo.',
  }),
});

export const DEMO_STYLE_OPTIONS = Object.freeze(
  DEMO_STYLE_IDS.map((id) =>
    Object.freeze({
      id,
      label: STYLE_COPY[id]?.label ?? id,
      summary: STYLE_COPY[id]?.summary ?? '',
    }),
  ),
);

export function getDemoStyleOption(id) {
  return DEMO_STYLE_OPTIONS.find((option) => option.id === id) ?? DEMO_STYLE_OPTIONS[0];
}

export function adjacentDemoStyleId(id, offset) {
  const currentIndex = DEMO_STYLE_OPTIONS.findIndex((option) => option.id === id);
  const startIndex = currentIndex === -1 ? 0 : currentIndex;
  const nextIndex =
    (startIndex + offset + DEMO_STYLE_OPTIONS.length) % DEMO_STYLE_OPTIONS.length;
  return DEMO_STYLE_OPTIONS[nextIndex].id;
}
