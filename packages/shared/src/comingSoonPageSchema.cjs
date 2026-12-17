'use strict';

/**
 * Validation for `config/event.comingSoonPage` (shared/comingSoonPage has
 * the defaults the public page draws). updateEventConfig sanitizes the
 * message as stored rich text before this runs.
 */

const { MEDIA_LIBRARY_PREFIXES, isMediaLibraryPath, storageObjectPath } = require('./venueFields.cjs');
const { MAX_ALT_LENGTH } = require('./imageCaption.cjs');
const {
  COMING_SOON_IMAGE_LAYOUTS, COMING_SOON_CHOICES, COMING_SOON_PERCENT_KEYS, isPlainObject,
} = require('./comingSoonPage.cjs');

const COMING_SOON_PAGE_KEYS = Object.freeze([
  'label', 'labelSize', 'labelStyle', 'labelTilt', 'headline', 'dateSize', 'message', 'image', 'imageDark', 'alt', 'imageLayout', 'imageFade', 'imageFocusX', 'imageFocusY',
  'showRegistration', 'showPitch', 'actionsFirst',
]);
const COMING_SOON_TEXT_LIMITS = Object.freeze({ label: 40, headline: 160, message: 4000, alt: MAX_ALT_LENGTH });

/**
 * Field-named errors for one comingSoonPage value. Null or absent is valid:
 * it means the built-in page.
 *
 * @param {unknown} page
 * @returns {string[]}
 */
function comingSoonPageErrors(page) {
  if (page == null) return [];
  if (!isPlainObject(page)) return ['comingSoonPage: must be an object or null'];
  const errors = [];
  for (const key of Object.keys(page)) {
    if (!COMING_SOON_PAGE_KEYS.includes(key)) errors.push(`comingSoonPage.${key}: unknown field`);
  }
  for (const [key, max] of Object.entries(COMING_SOON_TEXT_LIMITS)) {
    const value = page[key];
    if (value == null) continue;
    if (typeof value !== 'string') errors.push(`comingSoonPage.${key}: must be text or null`);
    else if (value.length > max) errors.push(`comingSoonPage.${key}: must be at most ${max} characters`);
  }
  for (const [key, choices] of Object.entries({ imageLayout: COMING_SOON_IMAGE_LAYOUTS, ...COMING_SOON_CHOICES })) {
    if (page[key] != null && !choices.includes(page[key])) {
      errors.push(`comingSoonPage.${key}: must be one of ${choices.join(', ')} or null`);
    }
  }
  for (const key of COMING_SOON_PERCENT_KEYS) {
    const value = page[key];
    if (value != null && !(Number.isInteger(value) && value >= 0 && value <= 100)) {
      errors.push(`comingSoonPage.${key}: must be a whole number from 0 to 100, or null`);
    }
  }
  for (const key of ['showRegistration', 'showPitch', 'actionsFirst']) {
    if (page[key] != null && typeof page[key] !== 'boolean') {
      errors.push(`comingSoonPage.${key}: must be true, false or null`);
    }
  }
  const image = typeof page.image === 'string' ? page.image.trim() : page.image;
  if (image != null && image !== '') {
    if (typeof image !== 'string' || !storageObjectPath(image)) {
      errors.push('comingSoonPage.image: must be a storage object path from the media library, not a URL');
    } else if (!isMediaLibraryPath(storageObjectPath(image))) {
      errors.push(`comingSoonPage.image: must be under ${MEDIA_LIBRARY_PREFIXES.join(' or ')}; choose the image from the media library`);
    } else if (typeof page.alt !== 'string' || !page.alt.trim()) {
      errors.push('comingSoonPage.alt: describe the image for visitors who cannot see it');
    }
  }
  // The picture for a dark page (#2055) replaces the image there, so it
  // needs one, and comes from the library the same way.
  const dark = typeof page.imageDark === 'string' ? page.imageDark.trim() : page.imageDark;
  if (dark != null && dark !== '') {
    if (typeof dark !== 'string' || !storageObjectPath(dark)) {
      errors.push('comingSoonPage.imageDark: must be a storage object path from the media library, not a URL');
    } else if (!isMediaLibraryPath(storageObjectPath(dark))) {
      errors.push(`comingSoonPage.imageDark: must be under ${MEDIA_LIBRARY_PREFIXES.join(' or ')}; choose the image from the media library`);
    } else if (image == null || image === '') {
      errors.push('comingSoonPage.imageDark: choose the main image first; the dark picture takes its place on a dark page');
    }
  }
  return errors;
}

module.exports = { COMING_SOON_PAGE_KEYS, COMING_SOON_TEXT_LIMITS, comingSoonPageErrors };
