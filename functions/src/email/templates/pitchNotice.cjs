'use strict';

/**
 * Shared body builder for the three pitch emails (issue #324):
 * pitch.receipt, pitch.accepted and pitch.declined.
 *
 * Operators edit plain wording, not markup. This module turns that wording
 * into both bodies, so the html and the text always say the same thing and
 * the html always keeps the shared layout. The wording is HTML-escaped
 * before the {{token}} placeholders are filled, and render.cjs escapes each
 * token value again, so neither the wording nor a pitch title can add markup.
 *
 * The decision emails end with an optional note to the submitter
 * ({{submitter_feedback}}), written by staff when they send the email. No
 * token carries the private review notes, so no wording can send them.
 */

const { PITCH_NOTICE_DEFAULTS, PITCH_NOTICE_SPANISH } = require('shared/pitch');
const { wrap, TEXT_FOOTER, TEXT_FOOTER_ES } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES, internals: { escapeHtml } } = require('../render.cjs');

const RECEIPT_TOKENS = Object.freeze([...GLOBAL_TOKEN_NAMES, 'pitch_title']);
const DECISION_TOKENS = Object.freeze([...RECEIPT_TOKENS, 'submitter_feedback']);

const NOTE_HEADING = Object.freeze({ en: 'A note from the organizers:', es: 'Una nota del equipo organizador:' });
const feedbackHtml = (language) => [
  `{{#if submitter_feedback}}<p style="margin:0 0 8px 0;font-weight:bold;">${NOTE_HEADING[language]}</p>`,
  '<p style="margin:0 0 16px 0;white-space:pre-line;">{{submitter_feedback}}</p>{{/if}}',
].join('\n');
const feedbackText = (language) => `{{#if submitter_feedback}}${NOTE_HEADING[language]}\n{{submitter_feedback}}\n\n{{/if}}`;

function paragraphs(wording) {
  return String(wording).trim().split(/\n[ \t]*\n\s*/).map((part) => part.trim()).filter(Boolean);
}

/**
 * @param {string} wording plain text; a blank line starts a paragraph
 * @param {{ feedback: boolean, language?: 'en'|'es' }} options feedback is true for the decision emails
 * @returns {{ html: string, text: string }}
 */
function buildPitchNoticeBodies(wording, { feedback, language = 'en' }) {
  const parts = paragraphs(wording);
  const html = wrap([
    ...parts.map((part) => `<p style="margin:0 0 16px 0;">${escapeHtml(part).replace(/\n/g, '<br>')}</p>`),
    ...(feedback ? [feedbackHtml(language)] : []),
  ].join('\n'), { language });
  const text = `${parts.join('\n\n')}\n\n${feedback ? feedbackText(language) : ''}${language === 'es' ? TEXT_FOOTER_ES : TEXT_FOOTER}`;
  return { html, text };
}

/** The override render.cjs and validateOverridePayload check for edited wording. */
function pitchNoticeOverride(id, { subject, wording }) {
  return { subject, ...buildPitchNoticeBodies(wording, { feedback: id !== 'pitch.receipt' }) };
}

/** The shipped template module for one pitch email id, in English or in Spanish. */
function pitchNoticeTemplate(id, language = 'en') {
  const { subject, wording } = (language === 'es' ? PITCH_NOTICE_SPANISH : PITCH_NOTICE_DEFAULTS)[id];
  return {
    id,
    subject,
    ...buildPitchNoticeBodies(wording, { feedback: id !== 'pitch.receipt', language }),
    tokens: id === 'pitch.receipt' ? RECEIPT_TOKENS : DECISION_TOKENS,
    requiredTokens: [],
    storeRendered: true,
  };
}

module.exports = { pitchNoticeOverride, pitchNoticeTemplate };
