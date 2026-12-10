'use strict';

/**
 * The coming-soon page's editable copy (`config/event.comingSoonPage`).
 *
 * Every field is optional. An absent or blank field shows the page's
 * built-in text, so a site that never saved this block shows the page it
 * showed before the block existed (apps/web/src/components/ComingSoon.jsx).
 * The admin editor saves through updateEventConfig, which sanitizes the
 * message as stored rich text before this validator runs.
 */

const { MEDIA_LIBRARY_PREFIXES, isMediaLibraryPath, storageObjectPath } = require('./venueFields.cjs');
const { relativeLuminance } = require('./theme.cjs');
const { MAX_ALT_LENGTH } = require('./imageCaption.cjs');

const COMING_SOON_PAGE_KEYS = Object.freeze([
  'label', 'headline', 'message', 'image', 'alt', 'imageLayout', 'imageFade', 'imageFocusX', 'imageFocusY',
  'showRegistration', 'showPitch',
]);
// Where the image sits: behind the whole page, or beside the text.
const COMING_SOON_IMAGE_LAYOUTS = Object.freeze(['background', 'left', 'right']);
const COMING_SOON_DEFAULT_IMAGE_LAYOUT = 'right';
// Percent settings: the fade over a background image, and the point of the
// picture a crop keeps in view.
const COMING_SOON_PERCENT_KEYS = Object.freeze(['imageFade', 'imageFocusX', 'imageFocusY']);
const COMING_SOON_DEFAULT_FADE = 50;
const COMING_SOON_DEFAULT_FOCUS = 50;
// WCAG AA for body text, with a little room for the browser's rounding.
const BACKGROUND_TEXT_CONTRAST = 4.6;
const COMING_SOON_TEXT_LIMITS = Object.freeze({ label: 40, headline: 160, message: 4000, alt: MAX_ALT_LENGTH });
const COMING_SOON_DEFAULT_LABEL = 'Coming soon';
const COMING_SOON_DEFAULT_MESSAGE =
  'The full event site is on its way. Check back here for the schedule, speakers and travel details.';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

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
  if (page.imageLayout != null && !COMING_SOON_IMAGE_LAYOUTS.includes(page.imageLayout)) {
    errors.push(`comingSoonPage.imageLayout: must be one of ${COMING_SOON_IMAGE_LAYOUTS.join(', ')} or null`);
  }
  for (const key of COMING_SOON_PERCENT_KEYS) {
    const value = page[key];
    if (value != null && !(Number.isInteger(value) && value >= 0 && value <= 100)) {
      errors.push(`comingSoonPage.${key}: must be a whole number from 0 to 100, or null`);
    }
  }
  for (const key of ['showRegistration', 'showPitch']) {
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
  return errors;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Whether stored rich text holds any words or an image a visitor would see. */
function hasRichText(html) {
  const value = text(html);
  if (!value) return false;
  if (/<img\b/i.test(value)) return true;
  return value.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/g, ' ').trim() !== '';
}

function percent(value, fallback) {
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value : fallback;
}

function blend(over, under, alpha) {
  return over.map((channel, i) => channel * alpha + under[i] * (1 - alpha));
}

/**
 * The least opacity of a surface-colored layer over an image at which every
 * text color still reads at AA. Checked against a black and a white image:
 * any pixel blends to a luminance between those two, so text that clears
 * both on the same side clears every image.
 *
 * @param {number[]} surface [r, g, b] the layer's color
 * @param {number[][]} texts [r, g, b] of each text color drawn on it
 * @returns {number} 0 to 1
 */
function minimumBackgroundOverlay(surface, texts) {
  const passes = (alpha) => {
    const darkest = relativeLuminance(blend(surface, [0, 0, 0], alpha));
    const lightest = relativeLuminance(blend(surface, [255, 255, 255], alpha));
    return texts.every((textColor) => {
      const own = relativeLuminance(textColor);
      // Every blended pixel lies between darkest and lightest, so the
      // nearest end of that range is the worst case, if the text is outside it.
      if (own >= darkest && own <= lightest) return false;
      const nearest = own < darkest ? darkest : lightest;
      return (Math.max(own, nearest) + 0.05) / (Math.min(own, nearest) + 0.05) >= BACKGROUND_TEXT_CONTRAST;
    });
  };
  if (!passes(1)) return 1;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i += 1) {
    const mid = (low + high) / 2;
    if (passes(mid)) high = mid;
    else low = mid;
  }
  return Math.ceil(high * 100) / 100;
}

/**
 * The overlay's opacity for a fade setting: 0 is the least that keeps the
 * text at AA, 100 hides the image.
 */
function backgroundOverlayOpacity(minimum, fade) {
  const setting = percent(fade, COMING_SOON_DEFAULT_FADE) / 100;
  return Math.min(1, minimum + (1 - minimum) * setting);
}

/**
 * What the public page shows: each saved value, or the built-in text when
 * the value is absent or blank. `message` is null for the built-in
 * sentence, which the page draws as plain text.
 *
 * @param {unknown} page config/event.comingSoonPage
 * @param {string} eventName the event's name, the default headline
 */
function resolveComingSoonPage(page, eventName) {
  const source = isPlainObject(page) ? page : {};
  const image = text(source.image);
  return {
    label: text(source.label) || COMING_SOON_DEFAULT_LABEL,
    headline: text(source.headline) || eventName,
    message: hasRichText(source.message) ? source.message : null,
    image: image || null,
    alt: image ? text(source.alt) : '',
    imageLayout: COMING_SOON_IMAGE_LAYOUTS.includes(source.imageLayout) ? source.imageLayout : COMING_SOON_DEFAULT_IMAGE_LAYOUT,
    imageFade: percent(source.imageFade, COMING_SOON_DEFAULT_FADE),
    imageFocusX: percent(source.imageFocusX, COMING_SOON_DEFAULT_FOCUS),
    imageFocusY: percent(source.imageFocusY, COMING_SOON_DEFAULT_FOCUS),
    showRegistration: source.showRegistration !== false,
    showPitch: source.showPitch !== false,
  };
}

module.exports = {
  COMING_SOON_PAGE_KEYS,
  COMING_SOON_TEXT_LIMITS,
  COMING_SOON_DEFAULT_LABEL,
  COMING_SOON_DEFAULT_MESSAGE,
  COMING_SOON_IMAGE_LAYOUTS,
  comingSoonPageErrors,
  resolveComingSoonPage,
  minimumBackgroundOverlay,
  backgroundOverlayOpacity,
};
