'use strict';

/**
 * auth.otp — emailed sign-in code (ADR 0001, decision 9; phase 2).
 *
 * requiredTokens: ['code'] — an override that drops {{code}} from either
 * body is rejected at save time and falls back at render time, because a
 * well-formed mail without the code still burns a rate-limit slot (§6.1).
 * storeRendered: false — a rendered OTP must never persist.
 */

const { codeHtml, wrap, TEXT_FOOTER } = require('./layout.cjs');
const { GLOBAL_TOKEN_NAMES } = require('../render.cjs');

const html = wrap(
  codeHtml({
    intro: 'Enter this code on the sign-in page to continue.',
    label: 'Your sign-in code',
    expires: 'Expires in {{expiry_minutes}} minutes',
    ignore: 'If you did not ask for this code, you can ignore this email.',
  }).join('\n'),
  { preheader: 'Your {{event_short_name}} sign-in code expires in {{expiry_minutes}} minutes.' }
);

const text = [
  'Your {{event_name}} sign-in code:',
  '',
  '{{code}}',
  '',
  'Enter this code on the sign-in page to continue.',
  '',
  'This code expires in {{expiry_minutes}} minutes.',
  '',
  'If you did not ask for this code, you can ignore this email.',
  '',
  'Questions? Write to {{support_email}}.',
  '',
  TEXT_FOOTER,
].join('\n');

module.exports = {
  id: 'auth.otp',
  // The code leads the subject so iOS and macOS Mail AutoFill and Gmail's
  // copy-code button find it. send.cjs never stores an auth.otp subject.
  subject: '{{code}} is your sign-in code for {{event_name}}',
  html,
  text,
  // The full §6.2 global vocabulary is declared so admin overrides may
  // reference any global token without tripping the unknown-token check.
  tokens: [...GLOBAL_TOKEN_NAMES, 'code', 'expiry_minutes'],
  requiredTokens: ['code'],
  storeRendered: false,
};
