// Admin-side mirror of the backend block-type registry
// (functions/src/cms/blockTypes.cjs, spec §5.2). It drives the CMS editor's
// block palette: which block types a section may allow, and which fields a
// block of each type carries.
//
// The backend registry is CommonJS inside the functions workspace and is not
// importable from the browser bundle, so this is a deliberate mirror —
// blockTypes.test.js imports the backend module and asserts exact parity
// (ids, labels, descriptions, and field lists), the same contract-by-test
// pattern components/blocks/registry.jsx already uses for renderers.
import { BUTTON_SIZES, BUTTON_CORNERS, BUTTON_COLORS, BUTTON_TEXT_COLORS } from 'shared/buttonStyle';

export const BLOCK_TYPES = Object.freeze({
  text: {
    id: 'text',
    label: 'Short text',
    description: 'A single plain-text value: Headings, labels, short copy.',
    fields: [{ id: 'value', type: 'string', required: true }],
  },
  richtext: {
    id: 'richtext',
    label: 'Text',
    description: 'Formatted body copy rendered by the rich-text renderer.',
    fields: [{ id: 'value', type: 'richtext', required: true }],
  },
  image: {
    id: 'image',
    label: 'Image',
    description:
      'An image by URL. Alt text is required, not optional. focalX and focalY name ' +
      'the part of the picture a fixed crop must keep, as percentages from the top ' +
      'left; both default to the centre.',
    fields: [
      { id: 'url', type: 'url', required: true },
      { id: 'alt', type: 'string', required: true },
      { id: 'caption', type: 'string', required: false },
      { id: 'credit', type: 'string', required: false },
      { id: 'captionMode', type: 'string', required: false },
      { id: 'captionAlign', type: 'string', required: false },
      { id: 'focalX', type: 'number', required: false },
      { id: 'focalY', type: 'number', required: false },
      { id: 'size', type: 'string', required: false, choices: ['full', 'small', 'medium', 'large'] },
      { id: 'alignment', type: 'string', required: false, choices: ['left', 'center', 'right'] },
    ],
  },
  map: {
    id: 'map',
    label: 'Map',
    description: 'An interactive Google map with an optional street address.',
    fields: [
      { id: 'useEventVenue', type: 'boolean', required: false },
      { id: 'embedUrl', type: 'url', required: true },
      { id: 'label', type: 'string', required: true },
      { id: 'address', type: 'string', required: false },
    ],
  },
  cta: {
    id: 'cta',
    label: 'Button',
    description:
      'A button or prominent link: Label plus destination. Size, corners and colors are ' +
      'optional; colors are theme roles, in pairs that keep the text readable.',
    fields: [
      { id: 'label', type: 'string', required: true },
      { id: 'url', type: 'url', required: true },
      { id: 'external', type: 'boolean', required: false },
      { id: 'size', type: 'string', required: false, choices: [...BUTTON_SIZES] },
      { id: 'corners', type: 'string', required: false, choices: [...BUTTON_CORNERS] },
      { id: 'color', type: 'string', required: false, choices: [...BUTTON_COLORS] },
      { id: 'textColor', type: 'string', required: false, choices: [...BUTTON_TEXT_COLORS] },
    ],
  },
  banner: {
    id: 'banner',
    label: 'Banner',
    description:
      'A heading and short text in the home page hero\'s style, beside a picture or on the ' +
      'theme\'s brand color, brand gradient or band, with an optional button.',
    fields: [
      { id: 'heading', type: 'string', required: true },
      { id: 'text', type: 'string', required: false },
      { id: 'background', type: 'string', required: false, choices: ['picture', 'brand', 'gradient', 'band'] },
      { id: 'image', type: 'url', required: false },
      { id: 'alt', type: 'string', required: false },
      { id: 'gradient', type: 'boolean', required: false },
      { id: 'imageSize', type: 'string', required: false, choices: ['theme', 'small', 'medium', 'large'] },
      { id: 'imageSide', type: 'string', required: false, choices: ['end', 'start'] },
      { id: 'buttonLabel', type: 'string', required: false },
      { id: 'buttonUrl', type: 'url', required: false },
    ],
  },
  stat: {
    id: 'stat',
    label: 'Number',
    description:
      'A number that carries evidence: The figure and its caption, plus the four parts ' +
      'every stat must state — the finding in words, what it counts, where it came from, ' +
      'and what a screen reader hears. All six are required to write one.',
    fields: [
      { id: 'value', type: 'string', required: true },
      { id: 'label', type: 'string', required: true },
      { id: 'takeaway', type: 'string', required: true },
      { id: 'description', type: 'string', required: true },
      { id: 'source', type: 'string', required: true },
      { id: 'alt', type: 'string', required: true },
      { id: 'order', type: 'number', required: false },
    ],
  },
  fact: {
    id: 'fact',
    label: 'Fact',
    description:
      'A fact that is not a number: The term, its description, and one optional line ' +
      'under it. Where, who, format, room. A fact names no source and counts nothing, ' +
      'so it carries none of the evidence parts a statistic must.',
    fields: [
      { id: 'label', type: 'string', required: true },
      { id: 'value', type: 'string', required: true },
      { id: 'note', type: 'string', required: false },
      { id: 'order', type: 'number', required: false },
    ],
  },
  quote: {
    id: 'quote',
    label: 'Quote',
    description:
      'A quoted sentence from a speaker or a session, with who said it. The first on a page ' +
      'is set as the pull quote; any other is set as a plain quotation.',
    fields: [
      { id: 'text', type: 'string', required: true },
      { id: 'attribution', type: 'string', required: false },
    ],
  },
  list_item: {
    id: 'list_item',
    label: 'List item',
    description: 'One entry in an ordered content list.',
    fields: [
      { id: 'text', type: 'string', required: true },
      { id: 'order', type: 'number', required: false },
    ],
  },
  faq_item: {
    id: 'faq_item',
    label: 'Question and answer',
    description: 'A question with its rich-text answer.',
    fields: [
      { id: 'question', type: 'string', required: true },
      { id: 'answer', type: 'richtext', required: true },
      { id: 'order', type: 'number', required: false },
    ],
  },
  link_group: {
    id: 'link_group',
    label: 'Link',
    description: 'A titled link within a named group (footers, resource lists).',
    fields: [
      { id: 'group', type: 'string', required: true },
      { id: 'label', type: 'string', required: true },
      { id: 'url', type: 'url', required: true },
      { id: 'order', type: 'number', required: false },
    ],
  },
  gallery: {
    id: 'gallery',
    label: 'Gallery',
    description:
      'Several pictures from the media library, shown as a grid, a carousel or a slideshow. ' +
      'Every picture needs alt text. label names the gallery for screen readers.',
    fields: [
      { id: 'images', type: 'images', required: true },
      { id: 'layout', type: 'string', required: true },
      { id: 'label', type: 'string', required: false },
    ],
  },
  latest_updates: {
    id: 'latest_updates',
    label: 'Latest updates',
    description: 'Links to the newest published updates.',
    fields: [
      { id: 'label', type: 'string', required: false },
      { id: 'count', type: 'number', required: true },
    ],
  },
  sponsor_package: {
    id: 'sponsor_package',
    label: 'Sponsor package',
    description:
      'One sponsorship package for the sponsors page: Its name, its price, how many sponsors ' +
      'can take it, and what it includes.',
    fields: [
      { id: 'name', type: 'string', required: true },
      { id: 'price', type: 'string', required: false },
      { id: 'limit', type: 'number', required: false },
      { id: 'benefits', type: 'richtext', required: true },
      { id: 'order', type: 'number', required: false },
    ],
  },
  timeline: {
    id: 'timeline',
    label: 'Timeline',
    description: 'Published timeline entries in chronological order. Add and edit entries in Timeline.',
    fields: [],
  },
});

/**
 * What to write in each part of the stat contract (design brief §2.1.1),
 * available from that field’s help tooltip in the block editor. The server enforces the same
 * parts and rejects a write that misses one (blockTypes.cjs
 * statContractErrors); blockTypes.test.js pins the two field sets together,
 * so the editor can never prompt for a part the server ignores, or stay
 * silent about one it demands.
 */
export const STAT_CONTRACT_HINTS = Object.freeze({
  value: 'The figure itself, as it should read. “420”, “2×”, “68%”.',
  label: 'Caption the figure in a few words. “Attendees expected”.',
  takeaway: 'State the finding in words. “Two thirds of sessions are workshops”, not “Session types”.',
  description: 'Say what the number counts, and over what period.',
  source: 'Name where the number came from, and the date you read it.',
  alt: 'Describe the finding for a screen reader. Do not describe the shape of the chart.',
});

/**
 * What to write in each part of a fact (#234), available from the field’s help tooltip in the
 * block editor. The type is not enforced on write beyond its required
 * fields; the hints exist because `label` and `value` are the registry's
 * names and "the term" and "the description" are the operator's.
 */
export const FACT_HINTS = Object.freeze({
  label: 'The term. “Where”, “Who”, “Format”.',
  value: 'The fact itself. “The main hall”, “Local newsroom staff”.',
  note: 'One line under the fact, if it needs one. An address, a way to get there.',
});

/** Registry order — the palette's display order. */
export const BLOCK_TYPE_IDS = Object.freeze(Object.keys(BLOCK_TYPES));

/** @param {unknown} id @returns {object|null} */
export function blockTypeFor(id) {
  return typeof id === 'string' &&
    Object.prototype.hasOwnProperty.call(BLOCK_TYPES, id)
    ? BLOCK_TYPES[id]
    : null;
}

/** Human label for a block type id; the raw id for unknown ones. */
export function blockTypeLabel(id) {
  return blockTypeFor(id)?.label ?? String(id);
}

