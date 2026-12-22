'use strict';

/**
 * Shared HTML wrapper for every transactional template (ADR 0001, decision 9).
 *
 * wrap() returns a full email-safe document — table-based layout, inline
 * styles — with the tokens left UNRENDERED: render.cjs substitutes them
 * later against the loaded config. Brand colors and the heading face come
 * through tokens (render.cjs emailBrand), so only neutral greys appear as hex
 * fallbacks here
 * (this directory is the one place ESLint permits hex literals).
 *
 * Any template whose html passes through wrap() must list LAYOUT_TOKENS in
 * its `tokens` array, or render.cjs's unknown-token check rejects it.
 */

/** What render.cjs uses when the client's palette has no color fit for white. */
const EMAIL_INK_FALLBACK = '#111111';
const EMAIL_CANVAS_FALLBACK = '#f4f4f4';

/** Tokens referenced by the wrapper itself. */
const LAYOUT_TOKENS = [
  'brand_primary',
  'brand_ink',
  'brand_canvas',
  'brand_heading_font',
  'logo_url',
  'logo_alt',
  'logo_width',
  'logo_height',
  'event_name',
  'event_details',
  'host_label',
  'postal_address_html',
  'social_links_html',
  'social_links_text',
  'support_email',
];

/**
 * The plain-text footer every template's text body ends with: the event,
 * venue and host's postal block, then social accounts, one "Service: link" line each
 * (config/event.social.handles, #231).
 *
 * The accounts sit inside `{{#if social_links_text}}`, blank line and all,
 * so an event that lists none gets no extra separator or trailing blank line.
 */
const TEXT_FOOTER = [
  '--',
  '{{event_name}}{{#if event_details}}\n{{event_details}}{{/if}}{{#if operator_name}}\nHosted by {{operator_name}}{{/if}}',
  '{{postal_address_html}}{{#if social_links_text}}',
  '',
  '{{social_links_text}}{{/if}}',
].join('\n');
const TEXT_FOOTER_ES = TEXT_FOOTER.replace('Hosted by', 'Organiza');

/**
 * Wrap inner body HTML in the shared header/footer chrome.
 *
 * @param {string} innerHtml template-specific content; tokens unrendered
 * @param {{ preheader?: string, language?: 'en'|'es' }} [options]
 * @returns {string} full HTML document with tokens unrendered
 */
function wrap(innerHtml, { preheader = '', language = 'en' } = {}) {
  const spanish = language === 'es';
  const host = spanish
    ? '{{#if operator_name}}<p style="margin:0 0 6px 0;">Organiza {{operator_name}}</p>{{/if}}'
    : '{{#if host_label}}<p style="margin:0 0 6px 0;">{{host_label}}</p>{{/if}}';
  return [
    '<!doctype html>',
    spanish ? '<html lang="es">' : '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    '<meta name="supported-color-schemes" content="light">',
    // Links in template and saved bodies carry no inline color; this gives
    // them the client's accent where the mail app keeps a <style> block.
    '<style>a{color:{{brand_primary}};}</style>',
    '</head>',
    '<body style="margin:0;padding:0;background-color:{{brand_canvas}};">',
    preheader ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${preheader}</div>` : '',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:{{brand_canvas}};">',
    '<tr><td align="center" style="padding:24px 0;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border-top:18px solid {{brand_primary}};">',
    '<tr><td bgcolor="#ffffff" style="background-color:#ffffff;padding:28px 32px 20px 32px;border-bottom:1px solid #e6e6e6;">',
    // The site's logo (render.cjs emailLogoUrl). With images blocked its alt
    // text is the site's name; with no logo the row is absent.
    '{{#if logo_url}}<img src="{{logo_url}}" alt="{{logo_alt}}" width="{{logo_width}}" height="{{logo_height}}" style="display:block;width:{{logo_width}}px;height:{{logo_height}}px;border:0;margin:0 0 16px 0;">{{/if}}',
    '<p style="margin:0;font-family:{{brand_heading_font}};font-size:22px;line-height:1.3;font-weight:bold;color:{{brand_primary}};">{{event_name}}</p>',
    '{{#if event_details}}<p style="margin:6px 0 0 0;font-family:Helvetica,Arial,sans-serif;font-size:14px;line-height:1.4;color:#555555;">{{event_details}}</p>{{/if}}',
    '</td></tr>',
    '<tr><td style="padding:28px 32px 32px 32px;font-family:Helvetica,Arial,sans-serif;font-size:16px;line-height:1.55;color:{{brand_ink}};">',
    innerHtml,
    '</td></tr>',
    '<tr><td bgcolor="#ffffff" style="background-color:#ffffff;padding:20px 32px 28px 32px;border-top:1px solid #e6e6e6;font-family:Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:#676767;">',
    host,
    '<p style="margin:0 0 8px 0;">{{postal_address_html}}</p>',
    // The event's social accounts (#231). Guarded on the TEXT token because
    // `{{#if}}` reads plain values only; both are empty together, so an
    // event with no account gets no row at all rather than an empty one.
    '{{#if social_links_text}}<p style="margin:0 0 8px 0;">{{social_links_html}}</p>{{/if}}',
    spanish
      ? '<p style="margin:0;">¿Tienes preguntas? Escribe a <a href="mailto:{{support_email}}" style="color:#676767;">{{support_email}}</a>.</p>'
      : '<p style="margin:0;">Questions? Write to <a href="mailto:{{support_email}}" style="color:#676767;">{{support_email}}</a>.</p>',
    '</td></tr>',
    '</table>',
    '</td></tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('\n');
}

/** The sign-in code box of auth.otp; each language fills in its own words. */
function codeHtml({ intro, label, expires, ignore }) {
  return [
    `<p style="margin:0 0 20px 0;">${intro}</p>`,
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;">',
    '<tr><td align="center" style="border:1px solid #d6d6d6;border-radius:6px;padding:24px 12px 18px 12px;">',
    `<p style="margin:0 0 10px 0;font-family:Helvetica,Arial,sans-serif;font-size:14px;color:#555555;">${label}</p>`,
    '<div style="font-family:\'SF Mono\',Menlo,Consolas,\'Courier New\',monospace;font-size:40px;line-height:1;font-weight:bold;letter-spacing:8px;color:#111111;-webkit-user-select:all;user-select:all;">{{code}}</div>',
    `<p style="margin:14px 0 0 0;font-family:Helvetica,Arial,sans-serif;font-size:14px;color:#555555;">${expires}</p>`,
    '</td></tr>',
    '</table>',
    `<p style="margin:0;color:#676767;font-size:14px;">${ignore}</p>`,
  ];
}

module.exports = {
  codeHtml, wrap, LAYOUT_TOKENS, TEXT_FOOTER, TEXT_FOOTER_ES, EMAIL_INK_FALLBACK, EMAIL_CANVAS_FALLBACK };
