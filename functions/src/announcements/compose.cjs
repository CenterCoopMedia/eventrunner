'use strict';

/**
 * The announcement email itself (issue #202): the staff draft, the branded
 * render, the delivery channel, and the preview receipt.
 *
 * THE DRAFT is plain text: a subject, a message, and an optional link with
 * a label. On a bilingual site staff may add a Spanish subject and message,
 * and a Spanish link label when the email has a link; a recipient whose
 * language is Spanish gets that version, everyone else the English one.
 * Leaving the Spanish fields empty sends English to everyone. Staff never
 * write HTML. The message becomes paragraphs in the
 * shared layout (email/templates/announcement.email.cjs), escaped.
 * validateDraft is the one check for these fields: the composer's preview
 * and send use it, and so does a saved message (messages.cjs, issue #496).
 *
 * THE CHANNEL (issue #490). Announcements go out on their own stream, never
 * the transactional one that carries sign-in codes and receipts:
 *
 *   postmark  `config/providers.email.announcementStream` must name an
 *             active Broadcasts stream on the server, read live from the
 *             Postmark API before any claim or send. Its unsubscribe
 *             handling decides the mode: `Postmark` means Postmark adds the
 *             link and suppresses the address ("provider" mode); `Custom`
 *             means this application adds a signed link and the
 *             List-Unsubscribe headers ("app" mode). `None`, a missing,
 *             archived, or transactional stream, or a failed read refuses.
 *   console   app mode, for local development and the browser tests.
 *   webhook   refused: the relay has no batch or unsubscribe contract yet.
 *
 * A site with too many bounces or spam reports is refused too (mailHold.cjs).
 *
 * THE RECEIPT binds a confirmation to what the preview showed: a SHA-256
 * over the audience, every recipient address, the rendered subject and
 * bodies, the sender, the stream and the unsubscribe mode. It is opaque to
 * the browser and holds no address. A send whose receipt no longer matches
 * is refused before any claim, with a request to preview again.
 */

const crypto = require('node:crypto');
const { internals: renderInternals } = require('../email/render.cjs');
const { renderAttendeeTemplate } = require('../email/attendeeTemplates.cjs');
const announcementTemplate = require('../email/templates/announcement.email.cjs');
const { safeUrlHref } = require('shared/urlSafety');
const { hasMailingAddress } = require('shared/email');
const { organizerName } = require('shared/organizer');
const { organizerFrame } = require('../events/eventEmail.cjs');
const { testUnsubscribeUrl } = require('./suppression.cjs');
const { findHold, holdNumbers } = require('./mailHold.cjs');

const { escapeHtml } = renderInternals;

const MAX_SUBJECT_LENGTH = 150;
const MAX_MESSAGE_LENGTH = 10000;
const MAX_LINK_LABEL_LENGTH = 80;
const DRAFT_KEYS = Object.freeze(['subject', 'message', 'linkUrl', 'linkLabel', 'spanishSubject', 'spanishMessage', 'spanishLinkLabel']);
const BODY_SLOT = 'ANNOUNCEMENTBODYSLOT7f3a9c';
const UNSUBSCRIBE_SLOT = 'ANNOUNCEMENTUNSUBSCRIBESLOT7f3a9c';
const RESERVED_WORDS = Object.freeze([BODY_SLOT, UNSUBSCRIBE_SLOT]);
const PARAGRAPH_STYLE = 'margin:0 0 16px 0;';

/**
 * @param {unknown} input
 * @returns {{ ok: boolean, errors: string[],
 *   value: { subject: string, message: string, link: { url: string, label: string }|null,
 *     spanish: { subject: string, message: string, linkLabel: string }|null } }}
 */
function validateDraft(input) {
  const errors = [];
  const draft = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
  if (!draft) return { ok: false, errors: ['draft: must be an object'], value: null };
  for (const key of Object.keys(draft)) {
    if (!DRAFT_KEYS.includes(key)) errors.push(`${key}: unknown field`);
  }
  const subject = typeof draft.subject === 'string' ? draft.subject.replace(/\s+/g, ' ').trim() : '';
  if (!subject) errors.push('subject: must contain text');
  else if (subject.length > MAX_SUBJECT_LENGTH) errors.push(`subject: must be ${MAX_SUBJECT_LENGTH} characters or fewer`);

  const message = typeof draft.message === 'string' ? draft.message.replace(/\r\n?/g, '\n').trim() : '';
  if (!message) errors.push('message: must contain text');
  else if (message.length > MAX_MESSAGE_LENGTH) errors.push(`message: must be ${MAX_MESSAGE_LENGTH} characters or fewer`);

  const rawUrl = typeof draft.linkUrl === 'string' ? draft.linkUrl.trim() : '';
  const rawLabel = typeof draft.linkLabel === 'string' ? draft.linkLabel.replace(/\s+/g, ' ').trim() : '';
  let link = null;
  if (rawUrl || rawLabel) {
    const url = safeUrlHref(rawUrl);
    if (!url) errors.push('linkUrl: must be an absolute http or https URL');
    if (!rawLabel) errors.push('linkLabel: must contain text when the email has a link');
    else if (rawLabel.length > MAX_LINK_LABEL_LENGTH) {
      errors.push(`linkLabel: must be ${MAX_LINK_LABEL_LENGTH} characters or fewer`);
    }
    if (url && rawLabel) link = { url, label: rawLabel };
  }
  // The Spanish version is all or nothing: a subject without a message, or
  // a Spanish email with a link but no Spanish link words, would send half
  // a translation.
  const esSubject = typeof draft.spanishSubject === 'string' ? draft.spanishSubject.replace(/\s+/g, ' ').trim() : '';
  const esMessage = typeof draft.spanishMessage === 'string' ? draft.spanishMessage.replace(/\r\n?/g, '\n').trim() : '';
  const esLabel = typeof draft.spanishLinkLabel === 'string' ? draft.spanishLinkLabel.replace(/\s+/g, ' ').trim() : '';
  let spanish = null;
  if (esSubject || esMessage) {
    if (!esSubject) errors.push('spanishSubject: must contain text when the email has a Spanish message');
    else if (esSubject.length > MAX_SUBJECT_LENGTH) errors.push(`spanishSubject: must be ${MAX_SUBJECT_LENGTH} characters or fewer`);
    if (!esMessage) errors.push('spanishMessage: must contain text when the email has a Spanish subject');
    else if (esMessage.length > MAX_MESSAGE_LENGTH) errors.push(`spanishMessage: must be ${MAX_MESSAGE_LENGTH} characters or fewer`);
    if (rawUrl || rawLabel) {
      if (!esLabel) errors.push('spanishLinkLabel: must contain text when a Spanish email has a link');
      else if (esLabel.length > MAX_LINK_LABEL_LENGTH) errors.push(`spanishLinkLabel: must be ${MAX_LINK_LABEL_LENGTH} characters or fewer`);
    } else if (esLabel) {
      errors.push('spanishLinkLabel: must be empty when the email has no link');
    }
    spanish = { subject: esSubject, message: esMessage, linkLabel: rawUrl || rawLabel ? esLabel : '' };
  } else if (esLabel) {
    errors.push('spanishLinkLabel: must be empty when the email has no Spanish version');
  }
  // The render puts the message and each recipient's link in place of these
  // two words after the token engine runs. Typed braces stay as typed; a
  // slot word in staff text would be replaced, so it is refused.
  for (const [field, value] of [['subject', subject], ['message', message], ['linkLabel', rawLabel],
    ['spanishSubject', esSubject], ['spanishMessage', esMessage], ['spanishLinkLabel', esLabel]]) {
    if (RESERVED_WORDS.some((word) => value.includes(word))) errors.push(`${field}: must not contain a reserved word`);
  }
  return { ok: errors.length === 0, errors, value: { subject, message, link, spanish } };
}

/** A validated draft in the composer's field names (saved messages, "Use this message"). */
function composerFields(value) {
  return {
    subject: value?.subject ?? '',
    message: value?.message ?? '',
    linkUrl: value?.link?.url || '',
    linkLabel: value?.link?.label || '',
    spanishSubject: value?.spanish?.subject || '',
    spanishMessage: value?.spanish?.message || '',
    spanishLinkLabel: value?.spanish?.linkLabel || '',
  };
}

/** The message as escaped paragraphs; a single line break stays a break. */
function messageHtml(message) {
  return message
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p style="${PARAGRAPH_STYLE}">${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

/** With small events on, the only audience is the event email list, so the organizer writes, not a conference. */
const fromOrganizer = (config) => config?.features?.events === true;

/**
 * Render the draft once for a whole send. In app mode the bodies keep the
 * unsubscribe placeholder; personalize() puts each recipient's link in.
 *
 * @param {{ config: object, draft: object, mode: 'app'|'provider', now?: () => Date,
 *           language?: 'en'|'es', englishLead?: string }} args
 */
function renderAnnouncement({ config, draft, mode, now, language = 'en', englishLead = '' }) {
  const rendered = renderAttendeeTemplate({
    template: announcementTemplate,
    tokenValues: {
      ...(fromOrganizer(config) ? organizerFrame(config) : {}),
      announcement_subject: draft.subject,
      announcement_body: BODY_SLOT,
      cta_url: draft.link?.url || '',
      cta_label: draft.link?.label || '',
      unsubscribe_url: mode === 'app' ? UNSUBSCRIBE_SLOT : '',
    },
    config,
    now,
    language,
  });
  const body = englishLead && draft.message.startsWith(englishLead)
    ? `<div lang="en">${messageHtml(englishLead)}</div>${messageHtml(draft.message.slice(englishLead.length))}`
    : messageHtml(draft.message);
  return {
    subject: rendered.subject,
    html: rendered.html.split(BODY_SLOT).join(body),
    text: rendered.text.split(BODY_SLOT).join(draft.message).replace(/\n{3,}/g, '\n\n'),
    hasLegalFooterHtml: rendered.hasLegalFooterHtml,
    hasLegalFooterText: rendered.hasLegalFooterText,
  };
}

/**
 * The staff-written Spanish version, in the Spanish frame, or null when the
 * draft has none. The link goes to the same address as the English one.
 */
function renderSpanishAnnouncement({ config, draft, mode, now }) {
  if (!draft.spanish) return null;
  const link = draft.link ? { url: draft.link.url, label: draft.spanish.linkLabel } : null;
  return renderAnnouncement({
    config, mode, now, language: 'es',
    draft: { subject: draft.spanish.subject, message: draft.spanish.message, link },
  });
}

/** How many recipients read Spanish. */
function spanishCount(recipients) {
  return recipients.filter((r) => r.language === 'es').length;
}

/** One recipient's bodies, with their unsubscribe link in place. */
function personalize(rendered, unsubscribeUrl) {
  const url = unsubscribeUrl || '';
  return {
    html: rendered.html.split(UNSUBSCRIBE_SLOT).join(escapeHtml(url)),
    text: rendered.text.split(UNSUBSCRIBE_SLOT).join(url),
  };
}

/**
 * The audit-row redaction (email core `auditRedact`) that swaps a live
 * unsubscribe link for the inert one, in its HTML and plain text forms.
 */
function auditRedactFor(liveUrl, inertUrl) {
  return [
    { find: escapeHtml(liveUrl), replace: escapeHtml(inertUrl || '') },
    { find: liveUrl, replace: inertUrl || '' },
  ];
}

/** The headers a one-click unsubscribe needs (RFC 2369, RFC 8058). */
function unsubscribeHeaders(url) {
  return { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
}

/** The From address of every announcement: the site's sender, under the organizer's name where the organizer writes. */
function announcementFrom(config) {
  const { email, name } = config?.event?.sender || {};
  return { email, name: fromOrganizer(config) ? organizerName(config) : name };
}

/** "Name <address>" for display, or the address alone. */
function senderOf(config) {
  const { email, name } = announcementFrom(config);
  return {
    from: email ? (name ? `${name} <${email}>` : email) : null,
    replyTo: config?.event?.sender?.replyTo || null,
  };
}

// Each message says what is wrong and where it gets fixed. Only an operator
// can change the email provider, its streams and the site address, so those
// messages send the organizer to support.
const CHANNEL_MESSAGES = Object.freeze({
  'mailing-address-missing': 'Announcement email needs your organization’s mailing address in the email footer. Contact support to add it.',
  'unsupported-provider': 'This site’s email service cannot send announcements. Contact support to switch it to one that can.',
  'stream-missing': 'Announcement email is not set up for this site yet. Contact support to turn it on.',
  'stream-not-found': 'The email service has no announcement channel for this site. Contact support to set it up again.',
  'stream-transactional': 'Announcements are set to go out with sign-in codes and receipts, which the email service does not allow. Contact support to give announcements their own channel.',
  'stream-archived': 'The announcement channel on the email service is switched off. Contact support to turn it back on.',
  'stream-unsubscribe': 'The announcement channel has no unsubscribe link. Contact support to add it.',
  'stream-unavailable': 'The email service did not answer the check before sending. Try again in a few minutes.',
  'mail-held': 'Announcement email is on hold to protect your other email. Sign-in codes, tickets and receipts still go out. Contact support to continue. From the day before the event through the last event day, an Owner can send anyway.',
  'site-url-missing': 'This site has no public web address yet, so the email cannot carry an unsubscribe link. Contact support to set the address.',
});

function refused(code) {
  return { ok: false, code, message: CHANNEL_MESSAGES[code] };
}

/**
 * Decide how announcements leave this deployment, before any claim or send.
 *
 * A site on hold (mailHold.cjs) is refused like any other fault, so a caller
 * that knows nothing of holds never sends over one. That refusal also carries
 * the numbers (`hold`) and the channel it covers (`underHold`).
 *
 * @param {{ provider: object, config: object, now?: () => number, log?: Pick<Console, 'warn'> }} args
 * @returns {Promise<{ ok: true, provider: string, stream: string, mode: 'app'|'provider' } |
 *   { ok: false, code: string, message: string, hold?: object, underHold?: object }>}
 */
async function resolveChannel({ provider, config, now, log }) {
  const postalAddress = config?.event?.legal?.postalAddressHtml;
  if (!hasMailingAddress(postalAddress)) {
    return refused('mailing-address-missing');
  }
  const configured = config?.providers?.email?.announcementStream;
  const stream = typeof configured === 'string' && configured.trim() ? configured.trim() : null;
  const needsSite = () => !testUnsubscribeUrl(config);

  if (provider?.name === 'console') {
    if (needsSite()) return refused('site-url-missing');
    return { ok: true, provider: 'console', stream: stream || 'announcements', mode: 'app' };
  }
  if (provider?.name !== 'postmark' || typeof provider.sendBatch !== 'function') {
    return refused('unsupported-provider');
  }
  if (!stream) return refused('stream-missing');
  const transactional = config?.providers?.email?.messageStream || 'outbound';
  if (stream === transactional) return refused('stream-transactional');
  let info;
  try {
    info = await provider.getMessageStream(stream);
  } catch {
    return refused('stream-unavailable');
  }
  if (!info?.found) return refused(info?.status === 404 || info?.status === 422 ? 'stream-not-found' : 'stream-unavailable');
  if (info.archived) return refused('stream-archived');
  if (info.type !== 'Broadcasts') return refused('stream-transactional');
  const mode = { Postmark: 'provider', Custom: 'app' }[info.unsubscribeHandling];
  if (!mode) return refused('stream-unsubscribe');
  if (mode === 'app' && needsSite()) return refused('site-url-missing');
  const channel = { ok: true, provider: 'postmark', stream, mode };
  const hold = await findHold({ provider, config, now, log });
  if (!hold) return channel;
  const refusal = refused('mail-held');
  return { ...refusal, message: `${holdNumbers(hold)} ${refusal.message}`, hold, underHold: channel };
}

/** What the composer says about the unsubscribe link, by mode. */
function unsubscribeNote(mode) {
  return mode === 'provider'
    ? 'Postmark adds an unsubscribe link at the end of each message. This preview does not show it.'
    : 'Each recipient gets their own unsubscribe link at the end of the message. The link in this preview and in a test send changes nothing.';
}

/** The opaque digest a confirmation must match. */
function receiptFor({ audience, recipients, rendered, spanish, sender, channel }) {
  const canonical = JSON.stringify({
    v: 1,
    audience,
    recipients: recipients.map((r) => r.email),
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    ...(spanish ? { spanish, recipientLanguages: recipients.map((r) => r.language) } : {}),
    from: sender.from,
    replyTo: sender.replyTo,
    stream: channel.stream,
    mode: channel.mode,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** The preview bodies: the inert test link in place of a live one. */
function previewBodies({ rendered, config }) {
  return personalize(rendered, testUnsubscribeUrl(config));
}

module.exports = {
  validateDraft,
  composerFields,
  renderAnnouncement,
  renderSpanishAnnouncement,
  spanishCount,
  personalize,
  auditRedactFor,
  unsubscribeHeaders,
  announcementFrom,
  senderOf,
  resolveChannel,
  unsubscribeNote,
  receiptFor,
  previewBodies,
  internals: {
    messageHtml,
    CHANNEL_MESSAGES,
    BODY_SLOT,
    UNSUBSCRIBE_SLOT,
    MAX_SUBJECT_LENGTH,
    MAX_MESSAGE_LENGTH,
    MAX_LINK_LABEL_LENGTH,
  },
};
