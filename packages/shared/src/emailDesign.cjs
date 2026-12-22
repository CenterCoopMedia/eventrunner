'use strict';

const { THEME_FONT_STACKS } = require('./theme.cjs');
const { MAX_ALT_LENGTH } = require('./imageCaption.cjs');
const { imageSizeSource } = require('./imageSizes.cjs');

/** The email designs an organizer can choose, stored as config/email.design (#2343). */
const EMAIL_DESIGNS = Object.freeze(['color', 'picture', 'ticket']);

const HEX = /^#[0-9a-f]{6}$/i;

const color = (value) => (HEX.test(value) ? null : 'use # and six letters or digits, or leave it blank');
const font = (value) => (Object.hasOwn(THEME_FONT_STACKS, value) ? null : 'must be a font of the site');
// Only a library upload of these types gets the copies that an email shows.
const picture = (value) => (['cms-images', 'branding'].includes(imageSizeSource(value)?.folder)
  ? null : 'choose a PNG, JPEG or WebP image from the media library');

/**
 * What an organizer can set for email only. A key that is absent follows the
 * published site: its brand color, its accent, its fonts, its logo, and the
 * picture at the top of its home page. `alt` describes `headerImage`.
 */
const EMAIL_OVERRIDES = Object.freeze({
  headerImage: (value) => (imageSizeSource(value)?.folder === 'cms-images'
    ? null : 'choose a PNG, JPEG or WebP image from the media library'),
  alt: (value) => {
    if (value.trim() === '') return 'describe the picture';
    if (value.length > MAX_ALT_LENGTH) return `use ${MAX_ALT_LENGTH} characters or fewer`;
    return /\p{Cc}/u.test(value) ? 'use plain text on one line' : null;
  },
  brandColor: color,
  buttonColor: color,
  headingFont: font,
  bodyFont: font,
  logo: picture,
});

/** @param {object} email config/email without its stamps */
function validateEmailDesign(email) {
  const errors = [];
  for (const [key, value] of Object.entries(email)) {
    if (key === 'design') continue;
    if (!Object.hasOwn(EMAIL_OVERRIDES, key)) errors.push(`${key}: is not an email design setting`);
    else {
      const problem = typeof value === 'string' ? EMAIL_OVERRIDES[key](value) : 'must be text';
      if (problem) errors.push(`${key}: ${problem}`);
    }
  }
  if (!EMAIL_DESIGNS.includes(email.design)) errors.push(`design: must be one of ${EMAIL_DESIGNS.join(', ')}`);
  if (email.headerImage !== undefined && email.alt === undefined) errors.push('alt: describe the picture');
  if (email.headerImage === undefined && email.alt !== undefined) errors.push('alt: needs a picture');
  return { ok: errors.length === 0, errors };
}

const EMAIL_OVERRIDE_KEYS = Object.freeze(Object.keys(EMAIL_OVERRIDES));

module.exports = { EMAIL_DESIGNS, EMAIL_OVERRIDE_KEYS, validateEmailDesign };
