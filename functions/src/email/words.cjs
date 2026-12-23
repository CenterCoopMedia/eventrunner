'use strict';

const { emailWordKey } = require('shared/emailDesign');

/**
 * The words an organizer wrote for two emails (#2356), from config/email.
 *
 * A template names its `slots`: the paragraph that the opening words replace,
 * and a later one that the closing words replace. `rest` is what stays after
 * the words, such as a link that the paragraph holds. Everything else, such as the date, the order and the links, is not in
 * a slot and stays as shipped. The words are plain text. They go in before
 * the values do, so {{event_title}} works in them.
 */

const EMAILS = Object.freeze({ 'event.signup_confirmation': 'signup', 'ticket.order_confirmation': 'order' });
const FIELDS = Object.freeze(['subject', 'opening', 'closing']);

/** The slots of an email whose two paragraphs read the same in html and in text. */
const paragraphSlots = (opening, closing) => ({
  opening: { html: `<p>${opening}</p>`, text: opening },
  closing: { html: `<p>${closing}</p>`, text: closing },
});

/** The words written for one email in one language, or null for none. */
function writtenWords(id, email, language) {
  if (!Object.hasOwn(EMAILS, id)) return null;
  const words = Object.fromEntries(FIELDS.map((field) => [field, email?.[emailWordKey(EMAILS[id], language, field)] || '']));
  return FIELDS.some((field) => words[field]) ? words : null;
}

/** What each field says while it is blank. */
function shippedWords({ subject, slots }) {
  return { subject, opening: slots.opening.text, closing: slots.closing.rest ? '' : slots.closing.text };
}

/** Plain text as html, with its line breaks. Tokens stay as they are. */
function wordsHtml(words) {
  const { internals: { escapeHtml } } = require('./render.cjs');
  return escapeHtml(words).replace(/\n/g, '<br>');
}

/** The template with the organizer's words in place of the shipped ones. */
function withWords(template, words) {
  const { slots } = template;
  let { html, text, notice } = template;
  // The later slot first: words that repeat a shipped paragraph are never taken for its slot.
  for (const field of ['closing', 'opening']) {
    if (!words[field]) continue;
    const { html: htmlSlot, text: textSlot, rest } = slots[field];
    html = html.replace(htmlSlot, () => `<p>${wordsHtml(words[field])}</p>${rest?.html ? `\n${rest.html}` : ''}`);
    text = text.replace(textSlot, () => `${words[field]}${rest?.text ? `\n\n${rest.text}` : ''}`);
    if (notice) notice = { ...notice, [field]: wordsHtml(words[field]) };
  }
  return { ...template, subject: words.subject || template.subject, html, text, notice };
}

/**
 * Wording saved before these fields existed holds a whole email. It stays in
 * use until the organizer writes the same part here.
 */
function withoutReplaced(override, words) {
  if (!override) return override;
  const { subject, html, text, ...rest } = override;
  return {
    ...rest,
    ...(words.subject || subject === undefined ? {} : { subject }),
    ...(words.opening || words.closing ? {} : { ...(html === undefined ? {} : { html }), ...(text === undefined ? {} : { text }) }),
  };
}

module.exports = { paragraphSlots, shippedWords, withWords, withoutReplaced, writtenWords };
