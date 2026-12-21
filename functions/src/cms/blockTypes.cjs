'use strict';

const { hasRichTextContent } = require('shared/richTextContent');
const { googleMapsEmbedUrl } = require('shared/urlSafety');
const { isMediaLibraryPath, storageObjectPath } = require('shared/venue');
const { MAX_ALT_LENGTH } = require('shared/imageCaption');
const { buttonStyleErrors } = require('shared/buttonStyle');
const {
  BLOCK_TYPES, BANNER_BACKGROUNDS, GALLERY_LAYOUTS, GALLERY_MAX_IMAGES, isKnownBlockType,
} = require('shared/blockTypes');

/**
 * Server write rules for CMS blocks, checked against the block-type registry
 * in shared/blockTypes.
 *
 * PUBLISHABLE_COLLECTIONS is the closed set of collections under the
 * two-revision publish model (§8.4): each live collection `C` has a draft
 * sibling `C_drafts` that only admins can read. Publish/unpublish/delete
 * code must derive draft names via draftCollectionFor so a typo is a
 * thrown error, not a silent write to a brand-new collection.
 */

/**
 * A banner's picture comes from the media library and carries alt text, and
 * its button has both words and a destination or neither.
 *
 * @param {object} fields the block's fields as they will be stored
 * @returns {string[]}
 */
function bannerErrors(fields) {
  if (!fields || fields.blockType !== 'banner') return [];
  const errors = [];
  const background = fields.background ?? BANNER_BACKGROUNDS[0];
  if (background === 'picture') {
    const path = storageObjectPath(fields.image);
    if (!path || path !== fields.image || !isMediaLibraryPath(path)) {
      errors.push('image: choose the picture from the media library, or pick another background.');
    }
    if (typeof fields.alt !== 'string' || !fields.alt.trim()) {
      errors.push('alt: describe the picture for people who cannot see it.');
    }
  }
  if (fields.gradient !== undefined && fields.gradient !== null && typeof fields.gradient !== 'boolean') {
    errors.push('gradient: turn the gradient on or off.');
  }
  const hasLabel = typeof fields.buttonLabel === 'string' && fields.buttonLabel.trim().length > 0;
  const hasUrl = typeof fields.buttonUrl === 'string' && fields.buttonUrl.trim().length > 0;
  if (hasLabel && !hasUrl) errors.push('buttonUrl: add where the button goes, or clear the button text.');
  if (hasUrl && !hasLabel) errors.push('buttonLabel: add the button text, or clear the destination.');
  return errors;
}


/**
 * The stat write contract (design brief §2.1.1), field by field, with the
 * sentence that says what each part is for.
 *
 * SIX PARTS, NOT FOUR. The four evidence parts are what make a number a
 * stat rather than a decoration, and they were enforced from PR3 on — but
 * the figure and its caption were left out of the check even though the
 * registry marks both required, so a block could be written with a
 * takeaway, a description, a source and alt text and NO NUMBER: a stat
 * block with nothing to show. StatBlock renders whatever it is given, so
 * that document reaches a reader as a caption with a hole where the figure
 * should be. All six are the contract for a block being created or edited.
 *
 * The words are the operator's, not the schema's: a rejection has to tell
 * whoever is writing the block what to write.
 */
const STAT_CONTRACT = Object.freeze({
  value: 'carry the figure itself',
  label: 'caption the figure in a few words',
  takeaway: 'state the finding in words, not the category',
  description: 'say what the number counts and over what period',
  source: 'name where the number came from and the date you read it',
  alt: 'describe the finding for a screen reader',
});

const GALLERY_IMAGE_KEYS = Object.freeze(['url', 'alt']);

/**
 * The gallery contract: a layout from the fixed set, and 1 to 24 different
 * pictures, each a media library path with its own alt text and nothing
 * else. A picture appears once, so the editor can key each row by its path. The
 * renderer draws only this shape, so a stored gallery cannot carry a link,
 * a script or a layout the page does not have.
 *
 * Pure, and a no-op for every other block type.
 *
 * @param {object} fields the block's fields as they will be stored
 * @returns {string[]}
 */
function galleryErrors(fields) {
  if (!fields || fields.blockType !== 'gallery') return [];
  const errors = [];
  if (fields.layout !== undefined && !GALLERY_LAYOUTS.includes(fields.layout)) {
    errors.push(`layout: must be one of ${GALLERY_LAYOUTS.join(', ')}.`);
  }
  const { images } = fields;
  if (images === undefined) return errors;
  if (!Array.isArray(images)) return [...errors, 'images: must be a list of pictures.'];
  if (images.length > GALLERY_MAX_IMAGES) {
    errors.push(`images: a gallery holds at most ${GALLERY_MAX_IMAGES} pictures.`);
  }
  const seen = new Set();
  images.forEach((image, index) => {
    const at = `images.${index + 1}`;
    if (!image || typeof image !== 'object' || Array.isArray(image)) {
      errors.push(`${at}: must be a picture.`);
      return;
    }
    const extra = Object.keys(image).filter((key) => !GALLERY_IMAGE_KEYS.includes(key));
    if (extra.length) errors.push(`${at}: unknown ${extra.join(', ')}.`);
    const path = storageObjectPath(image.url);
    if (!path || path !== image.url || !isMediaLibraryPath(path) || path.split('/').length < 3) {
      errors.push(`${at}.url: choose the picture from the media library.`);
    } else if (seen.has(path)) {
      errors.push(`${at}.url: this picture is already in the gallery.`);
    }
    if (path) seen.add(path);
    if (typeof image.alt !== 'string' || !image.alt.trim()) {
      errors.push(`${at}.alt: every picture needs alt text.`);
    } else if (image.alt.length > MAX_ALT_LENGTH) {
      errors.push(`${at}.alt: keep alt text under ${MAX_ALT_LENGTH} characters.`);
    }
  });
  return errors;
}

/**
 * Every missing part of the stat contract, each naming its field.
 *
 * ENFORCED AT THE WRITE, NOT AT THE READ. A stat block already stored in
 * the legacy `{ value, label }` shape stays valid, keeps publishing, and
 * keeps rendering (StatBlock renders both shapes) — nothing sweeps the
 * corpus and nothing drops content. What this stops is a stat block being
 * WRITTEN without its parts, from PR3 on.
 *
 * Pure, and a no-op for every other block type.
 *
 * @param {object} fields the block's fields as they will be stored
 * @returns {string[]}
 */
function statContractErrors(fields) {
  if (!fields || fields.blockType !== 'stat') return [];
  return Object.entries(STAT_CONTRACT)
    .filter(([id]) => typeof fields[id] !== 'string' || fields[id].trim().length === 0)
    .map(([id, why]) => `${id}: a stat block must ${why}`);
}

/**
 * Required fields and allowed choices, derived from the same registry the
 * page and editor use. This runs at the server write boundary so an editor,
 * a restore, and a direct endpoint call all meet the same rule.
 *
 * The stat contract keeps its more useful field-specific wording. Every
 * other block type uses the registry's `required` flags directly.
 *
 * @param {object} fields the block's fields as they will be stored
 * @returns {string[]}
 */
function requiredBlockErrors(fields) {
  const blockType = fields?.blockType;
  if (!isKnownBlockType(blockType)) {
    return ['blockType: must name a known block type.'];
  }
  if (blockType === 'stat') return statContractErrors(fields);
  if (blockType === 'map') {
    const errors = [];
    const { useEventVenue, embedUrl, label, address } = fields;
    if (useEventVenue !== undefined && typeof useEventVenue !== 'boolean') {
      errors.push('useEventVenue: must be a boolean.');
    }
    if (useEventVenue === true && embedUrl !== undefined) {
      errors.push('embedUrl: remove the copied link when using the event venue.');
    }
    if (useEventVenue !== true && (!embedUrl || googleMapsEmbedUrl(embedUrl) !== embedUrl)) {
      errors.push('embedUrl: paste an embed link from Google Maps.');
    }
    if (typeof label !== 'string' || !label.trim()) {
      errors.push('label: describe what the map shows.');
    }
    if (address !== undefined && typeof address !== 'string') {
      errors.push('address: enter the address as text or leave it empty.');
    }
    return errors;
  }
  const blockFields = BLOCK_TYPES[blockType].fields;
  const choiceErrors = blockFields
    .filter(({ id, choices }) => choices && fields[id] != null && !choices.includes(fields[id]))
    .map(({ id, choices }) => `${id}: choose ${choices.join(', ')}.`);
  const missingErrors = blockFields
    .filter((entry) => entry.required && entry.type !== 'boolean')
    .filter((entry) => {
      if (entry.type === 'richtext') return !hasRichTextContent(fields[entry.id]);
      if (entry.type === 'images') return !Array.isArray(fields[entry.id]) || fields[entry.id].length === 0;
      return fields[entry.id] === undefined
        || fields[entry.id] === null
        || String(fields[entry.id]).trim().length === 0;
    })
    .map((entry) => `${entry.id}: is required for block type "${blockType}".`);
  return [
    ...missingErrors, ...choiceErrors, ...galleryErrors(fields), ...buttonStyleErrors(fields), ...bannerErrors(fields),
  ];
}

/** The closed set of collections under the two-revision publish model (§8.4). */
const PUBLISHABLE_COLLECTIONS = Object.freeze([
  'cmsContent',
  'cmsSchedule',
  'cmsOrganizations',
  'cmsTimeline',
  'cmsUpdates',
  'cmsPages',
  'cmsEvents',
]);

/**
 * Draft sibling name for a publishable collection. Throws on anything
 * outside PUBLISHABLE_COLLECTIONS — publish paths must fail loudly rather
 * than write drafts for a collection the rules do not protect.
 *
 * @param {string} name
 * @returns {string} `<name>_drafts`
 */
function draftCollectionFor(name) {
  if (!PUBLISHABLE_COLLECTIONS.includes(name)) {
    throw new Error(`Not a publishable collection: ${String(name)}`);
  }
  return `${name}_drafts`;
}

module.exports = {
  requiredBlockErrors,
  statContractErrors,
  galleryErrors,
  bannerErrors,
  PUBLISHABLE_COLLECTIONS,
  draftCollectionFor,
  internals: { STAT_CONTRACT },
};
