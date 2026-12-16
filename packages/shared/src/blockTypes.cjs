'use strict';

const { BUTTON_SIZES, BUTTON_CORNERS, BUTTON_COLORS, BUTTON_TEXT_COLORS } = require('./buttonStyle.cjs');

/**
 * The CMS block-type registry (ADR 0001, decision 4). The server validates
 * writes against it (functions/src/cms/blockTypes.cjs) and the admin editor
 * builds its block palette and field forms from it.
 *
 * BLOCK_TYPES stays in code, not Firestore, because each block type is a
 * contract with a React renderer: a block type with no renderer is a
 * broken page, and Firestore cannot supply a component. `cmsSavePage`
 * validates `allowedBlocks` and `defaultBlocks[].blockType` against this
 * registry and rejects unknown ids; the matching renderer lands in
 * apps/web/src/components/blocks/registry.jsx.
 *
 * Field `type` vocabulary is closed: 'string' | 'richtext' | 'url' |
 * 'number' | 'boolean' | 'images'. Content validators key off it, so a new field
 * type is a registry change plus a validator change, never a data-only
 * addition.
 */

const FIELD_TYPES = Object.freeze(['string', 'richtext', 'url', 'number', 'boolean', 'images']);

/** @param {string} id @param {'string'|'richtext'|'url'|'number'|'boolean'|'images'} type @param {boolean} required @param {string[]} [choices] */
function field(id, type, required, choices) {
  return Object.freeze(choices ? { id, type, required, choices: Object.freeze(choices) } : { id, type, required });
}

function blockType(def) {
  return Object.freeze({ ...def, fields: Object.freeze(def.fields) });
}

/**
 * Where a banner's text sits (issue #1453). The first is the default.
 * `picture` is the home hero's composition: the text on the theme band and a
 * media-library picture beside it, never under the words. `brand` puts the
 * text on the flat brand color, `gradient` on the brand gradient (the one
 * background gradient design brief §2.4 allows), `band` on the plain theme
 * band.
 */
const BANNER_BACKGROUNDS = Object.freeze(['picture', 'brand', 'gradient', 'band']);

/**
 * A picture banner's picture width and side (#1509). The first of each is
 * the default and draws the banner as before: the site style's picture
 * width, on the far side from the text.
 */
const BANNER_IMAGE_SIZES = Object.freeze(['theme', 'small', 'medium', 'large']);
const BANNER_IMAGE_SIDES = Object.freeze(['end', 'start']);

/** The gallery layouts a reader can be shown. Stored as one of these ids. */
const GALLERY_LAYOUTS = Object.freeze(['grid', 'carousel', 'slideshow']);
const GALLERY_MAX_IMAGES = 24;

/**
 * v1 block-type registry. Keys are the canonical block type ids stored in
 * cmsContent docs and cmsPages section definitions. Key order is the admin
 * palette's display order.
 */
const BLOCK_TYPES = Object.freeze({
  text: blockType({
    id: 'text',
    label: 'Short text',
    description: 'A single plain-text value: Headings, labels, short copy.',
    fields: [field('value', 'string', true)],
  }),
  richtext: blockType({
    id: 'richtext',
    label: 'Text',
    description: 'Formatted body copy rendered by the rich-text renderer.',
    fields: [field('value', 'richtext', true)],
  }),
  image: blockType({
    id: 'image',
    label: 'Image',
    description:
      'An image by URL. Alt text is required, not optional. focalX and focalY name ' +
      'the part of the picture a fixed crop must keep, as percentages from the top ' +
      'left; both default to the center.',
    fields: [
      field('url', 'url', true),
      // A picture made for dark mode, shown in url's place on a dark page (#2055).
      field('darkUrl', 'url', false),
      field('alt', 'string', true),
      field('caption', 'string', false),
      field('credit', 'string', false),
      field('captionMode', 'string', false),
      field('captionAlign', 'string', false),
      field('focalX', 'number', false),
      field('focalY', 'number', false),
      field('size', 'string', false, ['full', 'small', 'medium', 'large']),
      field('alignment', 'string', false, ['left', 'center', 'right']),
    ],
  }),
  map: blockType({
    id: 'map',
    label: 'Map',
    description: 'An interactive Google map with an optional street address.',
    fields: [
      field('useEventVenue', 'boolean', false),
      field('embedUrl', 'url', true),
      field('label', 'string', true),
      field('address', 'string', false),
    ],
  }),
  cta: blockType({
    id: 'cta',
    label: 'Button',
    description:
      'A button or prominent link: Label plus destination. Size, corners and colors are ' +
      'optional; colors are theme roles, in pairs that keep the text readable.',
    fields: [
      field('label', 'string', true),
      field('url', 'url', true),
      field('external', 'boolean', false),
      field('size', 'string', false, BUTTON_SIZES),
      field('corners', 'string', false, BUTTON_CORNERS),
      field('color', 'string', false, BUTTON_COLORS),
      field('textColor', 'string', false, BUTTON_TEXT_COLORS),
    ],
  }),
  banner: blockType({
    id: 'banner',
    label: 'Banner',
    description:
      'A heading and short text in the home page hero\'s style, beside a picture or on the ' +
      'theme\'s brand color, brand gradient or band, with an optional button.',
    fields: [
      field('heading', 'string', true),
      field('text', 'string', false),
      field('background', 'string', false, BANNER_BACKGROUNDS),
      field('image', 'url', false),
      field('alt', 'string', false),
      // The shaded edge between a picture and the text (#1508). Absent means
      // on; only `false` turns it off.
      field('gradient', 'boolean', false),
      field('imageSize', 'string', false, BANNER_IMAGE_SIZES),
      field('imageSide', 'string', false, BANNER_IMAGE_SIDES),
      field('buttonLabel', 'string', false),
      field('buttonUrl', 'url', false),
    ],
  }),
  stat: blockType({
    id: 'stat',
    label: 'Number',
    description:
      'A number that carries evidence: The figure and its caption, plus the four parts ' +
      'every stat must state — the finding in words, what it counts, where it came from, ' +
      'and what a screen reader hears. All six are required to write one.',
    fields: [
      field('value', 'string', true),
      field('label', 'string', true),
      field('takeaway', 'string', true),
      field('description', 'string', true),
      field('source', 'string', true),
      field('alt', 'string', true),
      field('order', 'number', false),
    ],
  }),
  fact: blockType({
    id: 'fact',
    label: 'Fact',
    description:
      'A fact that is not a number: The term, its description, and one optional line ' +
      'under it. Where, who, format, room. A fact names no source and counts nothing, ' +
      'so it carries none of the evidence parts a statistic must.',
    fields: [
      field('label', 'string', true),
      field('value', 'string', true),
      field('note', 'string', false),
      field('order', 'number', false),
    ],
  }),
  quote: blockType({
    id: 'quote',
    label: 'Quote',
    description:
      'A quoted sentence from a speaker or a session, with who said it. The first on a page ' +
      'is set as the pull quote; any other is set as a plain quotation.',
    fields: [
      field('text', 'string', true),
      field('attribution', 'string', false),
    ],
  }),
  list_item: blockType({
    id: 'list_item',
    label: 'List item',
    description: 'One entry in an ordered content list.',
    fields: [
      field('text', 'string', true),
      field('order', 'number', false),
    ],
  }),
  faq_item: blockType({
    id: 'faq_item',
    label: 'Question and answer',
    description: 'A question with its rich-text answer.',
    fields: [
      field('question', 'string', true),
      field('answer', 'richtext', true),
      field('order', 'number', false),
    ],
  }),
  link_group: blockType({
    id: 'link_group',
    label: 'Link',
    description: 'A titled link within a named group (footers, resource lists).',
    fields: [
      field('group', 'string', true),
      field('label', 'string', true),
      field('url', 'url', true),
      field('order', 'number', false),
    ],
  }),
  gallery: blockType({
    id: 'gallery',
    label: 'Gallery',
    description:
      'Several pictures from the media library, shown as a grid, a carousel or a slideshow. ' +
      'Every picture needs alt text. label names the gallery for screen readers.',
    fields: [
      field('images', 'images', true),
      field('layout', 'string', true),
      field('label', 'string', false),
    ],
  }),
  latest_updates: blockType({
    id: 'latest_updates',
    label: 'Latest updates',
    description: 'Links to the newest published updates.',
    fields: [field('label', 'string', false), field('count', 'number', true)],
  }),
  sponsor_package: blockType({
    id: 'sponsor_package',
    label: 'Sponsor package',
    description:
      'One sponsorship package for the sponsors page: Its name, its price, how many sponsors ' +
      'can take it, and what it includes.',
    fields: [
      field('name', 'string', true),
      field('price', 'string', false),
      field('limit', 'number', false),
      field('benefits', 'richtext', true),
      field('order', 'number', false),
    ],
  }),
  timeline: blockType({
    id: 'timeline',
    label: 'Timeline',
    description: 'Published timeline entries in chronological order. Add and edit entries in Timeline.',
    fields: [],
  }),
});

/** Registry order: the admin palette's display order. */
const BLOCK_TYPE_IDS = Object.freeze(Object.keys(BLOCK_TYPES));

/**
 * True only for ids defined in BLOCK_TYPES. Own-property check, so
 * prototype names ('toString') and non-strings are never "known".
 *
 * @param {unknown} id
 * @returns {boolean}
 */
function isKnownBlockType(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(BLOCK_TYPES, id);
}

/** @param {unknown} id @returns {object|null} */
function blockTypeFor(id) {
  return isKnownBlockType(id) ? BLOCK_TYPES[id] : null;
}

/** Human label for a block type id; the raw id for unknown ones. */
function blockTypeLabel(id) {
  return blockTypeFor(id)?.label ?? String(id);
}

module.exports = {
  BLOCK_TYPES,
  BLOCK_TYPE_IDS,
  FIELD_TYPES,
  BANNER_BACKGROUNDS,
  GALLERY_LAYOUTS,
  GALLERY_MAX_IMAGES,
  isKnownBlockType,
  blockTypeFor,
  blockTypeLabel,
};
