'use strict';

/**
 * The coming-soon page's editable copy (`config/event.comingSoonPage`).
 *
 * Every field is optional. An absent or blank field shows the page's
 * built-in text, so a site that never saved this block shows the page it
 * showed before the block existed (apps/web/src/components/ComingSoon.jsx).
 * This module is what the public page draws from, so it requires nothing:
 * the public page loads it first. The validator is comingSoonPageSchema.cjs.
 */

// Where the image sits: behind the whole page, or beside the text.
const COMING_SOON_IMAGE_LAYOUTS = Object.freeze(['background', 'left', 'right']);
const COMING_SOON_DEFAULT_IMAGE_LAYOUT = 'right';
// The small line above the headline (#2090): its size, a plain line or a
// filled tag in the accent color, or hidden; a tag may lean a little, as if
// placed by hand. The first value of each is the default. Medium is one step
// above the caption size the line had before it could be set, and every site
// without a saved size takes it: the old size was too small to read (Joe,
// Dec. 16, 2026), so keeping it for unedited sites is the rejected option.
const COMING_SOON_CHOICES = Object.freeze({
  labelSize: Object.freeze(['medium', 'small', 'large']),
  labelStyle: Object.freeze(['text', 'tag', 'hidden']),
  labelTilt: Object.freeze(['none', 'left', 'right']),
  // The dates and place line under the headline. Medium is the size it had
  // before it could be set, so no saved site changes on deploy.
  dateSize: Object.freeze(['medium', 'large', 'xlarge']),
});
// Percent settings: the fade over a background image, and the point of the
// picture a crop keeps in view.
const COMING_SOON_PERCENT_KEYS = Object.freeze(['imageFade', 'imageFocusX', 'imageFocusY']);
const COMING_SOON_DEFAULT_FADE = 50;
const COMING_SOON_DEFAULT_FOCUS = 50;
const COMING_SOON_DEFAULT_LABEL = 'Coming soon';

/** The message a site shows until staff write their own. An organization site (ADR 0012) has no schedule or speakers. */
function comingSoonDefaultMessage(features) {
  return features?.events === true
    ? 'Our events page is on its way. Check back here for our next events.'
    : 'The full event site is on its way. Check back here for the schedule, speakers and travel details.';
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}


function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Whether stored rich text holds any words, an image or a divider a visitor would see. */
function hasRichText(html) {
  const value = text(html);
  if (!value) return false;
  if (/<(?:img|hr)\b/i.test(value)) return true;
  // One pass over the markup: the text between tags, with no regex backtracking.
  let visible = '';
  let inTag = false;
  for (const char of value) {
    if (char === '<') inTag = true;
    else if (char === '>') inTag = false;
    else if (!inTag) visible += char;
  }
  return visible.replace(/&nbsp;|&#160;/g, ' ').trim() !== '';
}

function percent(value, fallback) {
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value : fallback;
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
    // Shown in the image's place on a dark page (#2055); only with an image.
    imageDark: image ? text(source.imageDark) || null : null,
    alt: image ? text(source.alt) : '',
    imageLayout: COMING_SOON_IMAGE_LAYOUTS.includes(source.imageLayout) ? source.imageLayout : COMING_SOON_DEFAULT_IMAGE_LAYOUT,
    imageFade: percent(source.imageFade, COMING_SOON_DEFAULT_FADE),
    imageFocusX: percent(source.imageFocusX, COMING_SOON_DEFAULT_FOCUS),
    imageFocusY: percent(source.imageFocusY, COMING_SOON_DEFAULT_FOCUS),
    ...Object.fromEntries(Object.entries(COMING_SOON_CHOICES).map(([key, choices]) => (
      [key, choices.includes(source[key]) ? source[key] : choices[0]]
    ))),
    showRegistration: source.showRegistration !== false,
    showPitch: source.showPitch !== false,
    // The buttons come before the message only when an organizer asks (#2006).
    actionsFirst: source.actionsFirst === true,
  };
}

module.exports = {
  COMING_SOON_DEFAULT_LABEL,
  comingSoonDefaultMessage,
  COMING_SOON_IMAGE_LAYOUTS,
  COMING_SOON_CHOICES,
  COMING_SOON_PERCENT_KEYS,
  isPlainObject,
  resolveComingSoonPage,
};
