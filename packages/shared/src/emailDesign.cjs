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

/**
 * The emails whose words an organizer can write (#2356), and the one value
 * each can name in them. An absent key uses the shipped words.
 */
const EMAIL_WORDS = Object.freeze({ signup: 'event_title', order: 'event_name' });
const WORD_LIMITS = Object.freeze({ subject: 150, opening: 1000, closing: 1000 });

/** The config/email key of one text: `signup_en_subject`. */
const emailWordKey = (email, language, field) => `${email}_${language}_${field}`;

function wordProblem(value, field, token) {
  if (value.trim() === '') return 'write some words, or leave it blank';
  if (value.length > WORD_LIMITS[field]) return `use ${WORD_LIMITS[field]} characters or fewer`;
  if ((field === 'subject' ? /\p{Cc}/u : /[^\P{Cc}\n]/u).test(value)) return field === 'subject' ? 'use plain text on one line' : 'use plain text';
  return /\{\{|\}\}/.test(value.replaceAll(`{{${token}}}`, ' ')) ? `use only {{${token}}} between double braces` : null;
}

const WORD_CHECKS = Object.freeze(Object.fromEntries(Object.entries(EMAIL_WORDS).flatMap(([email, token]) => (
  ['en', 'es'].flatMap((language) => Object.keys(WORD_LIMITS).map((field) => (
    [emailWordKey(email, language, field), (value) => wordProblem(value, field, token)]
  )))))));

/**
 * A choice with no design keeps the present look of the emails, so it can
 * hold words and nothing else.
 *
 * @param {object} email config/email without its stamps
 */
function validateEmailDesign(email) {
  const errors = [];
  for (const [key, value] of Object.entries(email)) {
    if (key === 'design') continue;
    const check = Object.hasOwn(EMAIL_OVERRIDES, key) ? EMAIL_OVERRIDES[key] : Object.hasOwn(WORD_CHECKS, key) ? WORD_CHECKS[key] : null;
    if (!check) errors.push(`${key}: is not an email design setting`);
    else {
      const problem = typeof value === 'string' ? check(value) : 'must be text';
      if (problem) errors.push(`${key}: ${problem}`);
    }
  }
  const needsDesign = email.design !== undefined || EMAIL_OVERRIDE_KEYS.some((key) => email[key] !== undefined);
  if (needsDesign && !EMAIL_DESIGNS.includes(email.design)) errors.push(`design: must be one of ${EMAIL_DESIGNS.join(', ')}`);
  if (email.headerImage !== undefined && email.alt === undefined) errors.push('alt: describe the picture');
  if (email.headerImage === undefined && email.alt !== undefined) errors.push('alt: needs a picture');
  return { ok: errors.length === 0, errors };
}

const EMAIL_OVERRIDE_KEYS = Object.freeze(Object.keys(EMAIL_OVERRIDES));
const EMAIL_WORD_KEYS = Object.freeze(Object.keys(WORD_CHECKS));

module.exports = { EMAIL_DESIGNS, EMAIL_OVERRIDE_KEYS, EMAIL_WORDS, EMAIL_WORD_KEYS, emailWordKey, validateEmailDesign };
