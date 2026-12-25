'use strict';

// Option picks can move the heading face, and they live in the remaps
// (apps/web/src/presetRemapsPaths.test.js holds this require in place).
require('shared/presetRemaps');
const {
  THEME_FONT_STACKS,
  contrastRatio,
  relativeLuminance,
  resolveFontRoles,
  resolveMode,
  resolveThemePalettes,
  rgbToHex,
} = require('shared/theme');
const { listSocialAccounts } = require('shared/config');
const { isCalendarDate } = require('shared/eventDateTime');
const { organizedBy } = require('shared/organizer');
const { siteCoOrganizers } = require('shared/siteCoOrganizers');
const { joinEventPath } = require('shared/config/publicPath');
const { eventPublicAddress } = require('../core/config.cjs');
const { emailImageUrl, pictureTokens } = require('./images.cjs');
const { emailLook, logoStandsOut } = require('./look.cjs');
const { EMAIL_INK_FALLBACK, EMAIL_CANVAS_FALLBACK } = require('./templates/layout.cjs');
const { EMAIL_DESIGNS } = require('shared/emailDesign');
const { designedSource, readFrame } = require('./templates/designs.cjs');

/**
 * Template renderer (ADR 0001, decision 9).
 *
 * Escaping rule, mechanical and enforced by the token name: a token whose
 * name ends in `_html` is substituted raw into the html body and stripped
 * to plain text for the text body; every other token is HTML-escaped in
 * html and substituted raw into text.
 *
 * Invariant: no user-supplied value may ever populate an `_html` token.
 * `_html` values are accepted only from HTML_TOKEN_RESOLVERS below, which
 * reads config — never from the per-send tokenValues argument — so a call
 * site cannot pass one even by mistake.
 */

const TOKEN_RE = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;
// Any {{...}} construct, however malformed — validation flags the ones the
// token grammar above would silently pass over ({{support-email}},
// {{profile.url}}), which substitution would otherwise deliver as literal
// braces.
const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}/g;
const TOKEN_NAME_RE = /^[a-z0-9_]+$/i;

/**
 * Conditional block syntax: `{{#if token}}...{{/if}}` (ADR 0001, decision 9:
 * `ticket.get_ticket`/`ticket.claim_prompt` "omit the CTA button block
 * entirely when `cta_url` is null"). This is the ONE piece of template
 * logic the renderer supports, and it exists for exactly that
 * provider-parameterized case: a token substitution alone can turn a
 * button's `href` empty, but it cannot remove the button. Not nestable —
 * no template needs it, and a non-nesting engine is trivial to validate.
 */
const CONDITIONAL_RE = /\{\{#if\s+([a-z0-9_]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/gi;
/** Matches a bare `{{#if name}}` opener, for the malformed-placeholder check. */
const CONDITIONAL_OPEN_RE = /^#if\s+([a-z0-9_]+)$/i;
const CONDITIONAL_CLOSE = '/if';

/** @param {string} s */
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The entities escapeHtml writes, and the character each one stands for. */
const TEXT_ENTITIES = Object.freeze({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" });

/**
 * Drop every `<...>` run with at least one character inside, in one left to
 * right scan. A `<` with no `>` after it, and an empty `<>`, stay as text.
 * The kept text holds no `<` that a later `>` closes, so nothing in it can
 * form a tag.
 * @param {string} html
 */
function removeTags(html) {
  let text = '';
  let cursor = 0;
  let from = 0;
  for (;;) {
    const open = html.indexOf('<', from);
    if (open === -1) break;
    const close = html.indexOf('>', open + 1);
    if (close === -1) break;
    from = close + 1;
    if (close === open + 1) continue;
    text += html.slice(cursor, open);
    cursor = close + 1;
  }
  return text + html.slice(cursor);
}

/**
 * Strip trusted markup down to text: <br> and block closers become
 * newlines, remaining tags drop, basic entities decode. Each entity decodes
 * once, in one pass, so "&amp;lt;" reads "&lt;" and not "<".
 * @param {string} html
 */
function stripHtmlToText(html) {
  const lines = String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n');
  return removeTags(lines)
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => TEXT_ENTITIES[entity])
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The event's social accounts the mail footer lists: shared/config
 * listSocialAccounts, the same list the site footer reads (apps/web Layout),
 * so a document written before the schema refused a malformed, overlong, or
 * repeated account is cut and filtered the same way in both places.
 *
 * @param {object|null|undefined} social config/event.social
 * @returns {Array<{ platform: string, href: string }>}
 */
function socialAccounts(social) {
  return listSocialAccounts(social).map(({ platform, url }) => ({ platform, href: url }));
}

/** The accounts as links, for the html footer. @param {object|null|undefined} social */
function buildSocialLinksHtml(social) {
  return socialAccounts(social)
    .map(({ platform, href }) => `<a href="${escapeHtml(href)}">${escapeHtml(platform)}</a>`)
    .join(' &middot; ');
}

/**
 * The accounts as plain text, one "Service: link" line each, for the text
 * footer. Stripping the html links would keep the names and lose the
 * addresses, so the text body gets its own token.
 *
 * It is also the guard the layout's footer row tests: `{{#if}}` reads plain
 * values only, and an empty string here means the event lists no account, so
 * the row and its blank line are left out.
 *
 * @param {object|null|undefined} social
 */
function buildSocialLinksText(social) {
  return socialAccounts(social)
    .map(({ platform, href }) => `${platform}: ${href}`)
    .join('\n');
}

/** Whether the site has a schedule page to link to. */
const hasSchedule = (config) => config?.features?.schedule !== false;

/**
 * The fixed resolver map for `_html` tokens (ADR 0001, decision 9). Values come only
 * from config (admin-authored, rules-gated) or code constants.
 * @type {Record<string, (config: object) => string>}
 */
const HTML_TOKEN_RESOLVERS = {
  postal_address_html: (config) => config?.event?.legal?.postalAddressHtml || '',
  social_links_html: (config) => buildSocialLinksHtml(config?.event?.social),
  next_steps_html: (config) => {
    const { publicBase } = eventPublicAddress(config?.tierA?.publicUrl);
    const base = publicBase ?? '/';
    const steps = [
      ...(hasSchedule(config) ? [`<li><a href="${escapeHtml(joinEventPath(base, '/schedule'))}">Browse the schedule</a></li>`] : []),
      `<li><a href="${escapeHtml(joinEventPath(base, '/profile'))}">Complete your profile</a></li>`,
    ];
    return `<ul>${steps.join('')}</ul>`;
  },
};

/** Format calendar days without shifting them into the server's timezone. */
function formatEventDates(event, language = 'en') {
  const days = Array.isArray(event?.days) ? event.days : [];
  if (days.length === 0) return '';
  const first = days[0]?.date || '';
  const last = days[days.length - 1]?.date || '';
  if (!isCalendarDate(first)) return '';
  const spanish = language === 'es';
  const formatter = new Intl.DateTimeFormat(spanish ? 'es-US' : 'en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
  const start = formatter.format(new Date(`${first}T00:00:00Z`));
  if (first === last || !isCalendarDate(last)) return start;
  const end = formatter.format(new Date(`${last}T00:00:00Z`));
  return spanish ? `del ${start} al ${end}` : `${start} to ${end}`;
}

/** A moment in words on the event's clock, with the zone's short name: "Tuesday, October 20, 2026 at 5:00 PM EDT". */
function formatEventTime(instant, timeZone, locale = 'en-US') {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(instant);
}

// AP style: March to July are never cut short.
const ENGLISH_MONTHS = Object.freeze(['Jan.', 'Feb.', 'March', 'April', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.']);

/** The month and the day of a date block. */
function monthAndDay(date, timeZone, language = 'en') {
  const part = (options, locale = 'en-US') => new Intl.DateTimeFormat(locale, { timeZone, ...options }).format(date);
  const month = language === 'es'
    ? `${part({ month: 'short' }, 'es-US').replace(/\.$/, '')}.`
    : ENGLISH_MONTHS[Number(part({ month: 'numeric' })) - 1];
  return { month, day: part({ day: 'numeric' }) };
}

/**
 * The html source in the design config/email names, or the source as it is
 * when the site has not chosen one.
 */
function chosenSource({ template, source, values, config }) {
  const choice = config?.email?.design;
  if (!EMAIL_DESIGNS.includes(choice)) return source.html;
  const firstDay = config?.event?.days?.[0]?.date;
  const look = emailLook(config?.theme, config?.email);
  return designedSource({
    choice,
    plain: template.id === 'auth.otp',
    look,
    html: source.html,
    title: (source.subject === template.subject && template.title) || source.subject,
    // Its words replace the shipped body, never one that was saved.
    notice: source.html === template.html ? template.notice ?? null : null,
    values: {
      ...values,
      // A design draws its own foot; it adds the host line only to credit co-organizers.
      co_organized: siteCoOrganizers(config).length > 0,
      framed_logo: !logoStandsOut(look.color.head.ground, config?.emailLogo?.tones),
      social_accounts: socialAccounts(config?.event?.social),
      site_date: values.event_details && isCalendarDate(firstDay)
        ? monthAndDay(new Date(`${firstDay}T00:00:00Z`), 'UTC', readFrame(source.html)?.language)
        : null,
    },
    escapeHtml,
  }) ?? source.html;
}

/** @param {object} venue config/event.venue */
function formatVenueAddress(venue) {
  if (!venue || typeof venue !== 'object') return '';
  return [
    venue.addressLine1,
    venue.addressLine2,
    [venue.city, venue.region, venue.postalCode].filter(Boolean).join(', '),
    venue.country,
  ]
    .filter((part) => typeof part === 'string' && part.trim().length > 0)
    .join(', ');
}

const WHITE = [255, 255, 255];
const EMAIL_HEADING_FALLBACK = THEME_FONT_STACKS.merriweather;
// The lightest canvas that still reads as light around the white card.
const EMAIL_CANVAS_MIN_LUMINANCE = 0.6;

/**
 * The client's site look, reduced to what a light email can carry. It reads
 * the resolvers the site renders with (resolveMode, resolveThemePalettes,
 * resolveFontRoles), never the stored `colors` map, which changes only when a
 * theme is saved and never holds a dark-only site's palette.
 *
 * A site that renders dark has its light role in `ink` and its dark role in
 * `surface`, so the picks go by lightness, not by role name:
 *   - accent: the first color that holds 4.5:1 on the white card, from
 *     primary and primaryDark of the rendered mode, then of the other mode
 *     (a dark site's accents are light, its light palette's are not), then
 *     ink and surface. It colors the top rule, the event name, links and the
 *     filled buttons whose label is white.
 *   - ink: the darker of ink and surface, when it holds 4.5:1 on white.
 *   - canvas: the lighter of ink and surface, when it is light. Mail apps in
 *     dark mode invert light pages and leave dark ones alone, so a dark
 *     canvas would put a dark frame around a white card.
 *
 * @param {object} theme config/theme
 * @returns {{ primary: string, ink: string, canvas: string, headingFont: string }}
 */
function emailBrand(theme) {
  const palettes = resolveThemePalettes(theme);
  const mode = resolveMode(theme?.mode, false);
  const palette = palettes[mode];
  const other = palettes[mode === 'dark' ? 'light' : 'dark'];
  const isRgb = (rgb) => Array.isArray(rgb);
  const onWhite = (rgb) => isRgb(rgb) && contrastRatio(rgb, WHITE) >= 4.5;
  const grounds = [palette.ink, palette.surface].filter(isRgb)
    .sort((a, b) => relativeLuminance(a) - relativeLuminance(b));
  const darkest = grounds[0];
  const lightest = grounds[grounds.length - 1];
  const accent = [palette.primary, palette.primaryDark, other.primary, other.primaryDark, palette.ink, palette.surface]
    .find(onWhite);
  const ink = onWhite(darkest) ? rgbToHex(darkest) : EMAIL_INK_FALLBACK;
  return {
    primary: accent ? rgbToHex(accent) : ink,
    ink,
    canvas: isRgb(lightest) && relativeLuminance(lightest) >= EMAIL_CANVAS_MIN_LUMINANCE
      ? rgbToHex(lightest)
      : EMAIL_CANVAS_FALLBACK,
    headingFont: THEME_FONT_STACKS[resolveFontRoles(theme).heading] || EMAIL_HEADING_FALLBACK,
  };
}

// The header logo's box: 56px high, at most 240px wide, the copy's own
// proportions kept, as width and height attributes Outlook honors too.
const EMAIL_LOGO_HEIGHT = 56;
const EMAIL_LOGO_MAX_WIDTH = 240;

/** @param {{ width?: number, height?: number }|null|undefined} logo */
function emailLogoSize(logo) {
  if (!(logo?.width > 0) || !(logo?.height > 0)) return { logo_width: '', logo_height: '' };
  const scale = Math.min(EMAIL_LOGO_HEIGHT / logo.height, EMAIL_LOGO_MAX_WIDTH / logo.width);
  return {
    logo_width: String(Math.max(1, Math.round(logo.width * scale))),
    logo_height: String(Math.max(1, Math.round(logo.height * scale))),
  };
}

/**
 * Global token values available to every template (ADR 0001, decision 9), from the
 * loaded config (core/config.cjs shape: { event, theme, tierA, ... }).
 *
 * `_html` globals are NOT produced here — they resolve through
 * HTML_TOKEN_RESOLVERS at substitution time.
 *
 * @param {object} config
 * @param {{ now?: () => Date }} [opts]
 * @returns {Record<string, string>}
 */
function buildGlobalTokens(config, { now = () => new Date() } = {}) {
  const event = config?.event || {};
  const theme = config?.theme || {};
  const { publicBase } = eventPublicAddress(config?.tierA?.publicUrl);
  const brand = emailBrand(theme);
  return {
    event_name: event.name || '',
    event_short_name: event.shortName || '',
    event_tagline: event.tagline || '',
    event_dates: formatEventDates(event),
    event_details: [formatEventDates(event), event.venue?.name].filter(Boolean).join(' · '),
    event_timezone: event.timezone || '',
    venue_name: event.venue?.name || '',
    venue_address: formatVenueAddress(event.venue),
    venue_map_url: event.venue?.mapUrl || '',
    // Saved templates can append an app path to this token.
    site_url: publicBase?.slice(0, -1) ?? '',
    login_url: publicBase ? joinEventPath(publicBase, '/signin') : '',
    schedule_url: publicBase && hasSchedule(config) ? joinEventPath(publicBase, '/schedule') : '',
    support_email: event.legal?.supportEmail || '',
    social_links_text: buildSocialLinksText(event.social),
    sender_name: event.sender?.name || '',
    sender_email: event.sender?.email || '',
    operator_name: event.legal?.operatorName || '',
    brand_primary: brand.primary,
    brand_ink: brand.ink,
    brand_canvas: brand.canvas,
    brand_heading_font: brand.headingFont,
    logo_url: emailImageUrl(config, config?.emailLogo),
    logo_alt: event.name || '',
    ...emailLogoSize(config?.emailLogo),
    // UTC, not the local clock: a laptop and a CI runner in different
    // timezones must render the same token for the same instant.
    current_year: String(now().getUTCFullYear()),
  };
}

/** Unique token names referenced in a body — including a conditional's guard. @param {string} body */
function referencedTokens(body) {
  const names = new Set();
  for (const match of String(body).matchAll(TOKEN_RE)) {
    names.add(match[1].toLowerCase());
  }
  for (const match of String(body).matchAll(CONDITIONAL_RE)) {
    names.add(match[1].toLowerCase());
  }
  return names;
}

/**
 * Token names that substitution will replace. A conditional guard is not
 * one of these: `{{#if code}}{{/if}}` names `code` but never inserts it.
 * @param {string} body
 */
function substitutedTokens(body) {
  const names = new Set();
  const token = new RegExp(TOKEN_RE.source, 'gi');
  for (const match of String(body).matchAll(token)) {
    names.add(match[1].toLowerCase());
  }
  return names;
}

/**
 * A required token counts only when substitution will emit it whenever the
 * token itself has a value. A copy inside `{{#if other}}` disappears when
 * `other` is empty. A copy inside `{{#if code}}` remains whenever `code`
 * is non-empty, which is the same condition that makes the value worth sending.
 * @param {string} body
 * @param {string} required
 */
function requiredTokenIsPresent(body, required) {
  const name = required.toLowerCase();
  const conditional = new RegExp(CONDITIONAL_RE.source, 'gi');
  const kept = String(body).replace(conditional, (_, rawName, inner) => (
    rawName.toLowerCase() === name ? inner : ''
  ));
  return substitutedTokens(kept).has(name);
}

/**
 * The two token checks (ADR 0001, decision 9), run at render time against the
 * effective bodies and at save time by saveEmailTemplate.
 *
 * @param {{ tokens: string[], requiredTokens: string[] }} template
 * @param {{ subject: string, html: string, text: string }} candidate
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validateTemplateBody(template, candidate) {
  const errors = [];
  const declared = new Set(template.tokens.map((t) => t.toLowerCase()));

  for (const [field, body] of Object.entries(candidate)) {
    for (const name of referencedTokens(body || '')) {
      if (!declared.has(name)) {
        errors.push(`${field}: unknown token {{${name}}}`);
      }
    }
    let opens = 0;
    let closes = 0;
    for (const match of String(body || '').matchAll(PLACEHOLDER_RE)) {
      const content = match[1].trim();
      if (TOKEN_NAME_RE.test(content)) continue;
      if (CONDITIONAL_OPEN_RE.test(content)) {
        opens += 1;
        continue;
      }
      if (content.toLowerCase() === CONDITIONAL_CLOSE) {
        closes += 1;
        continue;
      }
      errors.push(`${field}: malformed placeholder {{${match[1]}}}`);
    }
    if (opens !== closes) {
      errors.push(`${field}: unbalanced {{#if}}/{{/if}} (${opens} open, ${closes} close)`);
    }
  }

  // Required tokens must survive in every body that is sent. A guard does
  // not count, and neither does a copy inside an unrelated conditional:
  // `{{#if first_name}}{{code}}{{/if}}` is dropped when the name is empty.
  // A required token present in html but missing from text still produces
  // a useless mail for plain-text readers.
  for (const required of template.requiredTokens) {
    for (const field of ['html', 'text']) {
      if (!requiredTokenIsPresent(candidate[field] || '', required)) {
        errors.push(`${field}: missing required token {{${required}}}`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Substitute tokens into one body.
 *
 * @param {string} body
 * @param {'html'|'text'} kind subject counts as 'text'
 * @param {Record<string, string>} values plain-token values (per-send merged
 *   over globals)
 * @param {object} config for `_html` resolvers
 * @param {string[]} warnings mutated: missing-value warnings
 */
function substitute(body, kind, values, config, warnings) {
  // Conditionals resolve BEFORE token substitution: a kept block's tokens
  // still need substituting, and a dropped block's tokens must never be
  // evaluated at all (an omitted CTA must not warn about a missing
  // {{cta_label}} the caller never intended to render).
  const withConditionals = String(body).replace(CONDITIONAL_RE, (_, rawName, inner) => {
    const name = rawName.toLowerCase();
    const value = values[name];
    return value ? inner : '';
  });
  return withConditionals.replace(TOKEN_RE, (_, rawName) => {
    const name = rawName.toLowerCase();
    if (name.endsWith('_html')) {
      const resolver = HTML_TOKEN_RESOLVERS[name];
      if (!resolver) {
        warnings.push(`no resolver for {{${name}}}; substituted empty`);
        return '';
      }
      const value = resolver(config) || '';
      return kind === 'html' ? value : stripHtmlToText(value);
    }
    if (!(name in values) || values[name] == null) {
      warnings.push(`missing value for {{${name}}}; substituted empty`);
      return '';
    }
    const value = String(values[name]);
    return kind === 'html' ? escapeHtml(value) : value;
  });
}

/** Build saved plain fields with the current frame, then check the effective source. */
function resolveTemplateSource(template, override = null) {
  let overrideErrors = [];
  let usedFallback = false;

  let effective = {
    subject: template.subject,
    html: template.html,
    text: template.text,
  };

  if (override) {
    let source = override;
    if (Object.hasOwn(override, 'fields')) {
      try {
        if (typeof template.buildWording !== 'function') throw new Error('This template has no plain wording fields.');
        if (['subject', 'html', 'text'].some((key) => key in override)) throw new Error('Store plain fields without raw source.');
        source = template.buildWording(override.fields);
      } catch (err) {
        return { source: effective, usedFallback: true, overrideErrors: [`fields: ${err.message}`] };
      }
    }
    const candidate = {
      subject: typeof source.subject === 'string' ? source.subject : template.subject,
      html: typeof source.html === 'string' ? source.html : template.html,
      text: typeof source.text === 'string' ? source.text : template.text,
    };
    const check = validateTemplateBody(template, candidate);
    if (check.ok) {
      effective = candidate;
    } else {
      usedFallback = true;
      overrideErrors = check.errors;
    }
  }

  return { source: effective, usedFallback, overrideErrors };
}

/**
 * Render the effective source. Invalid saved wording uses the shipped copy
 * and reports errors so callers can record the failure without stopping mail.
 */
function render({ template, override = null, tokenValues = {}, config, now }) {
  const warnings = [];
  const { source: effective, usedFallback, overrideErrors } = resolveTemplateSource(template, override);

  // Reject any attempt to pass an `_html` value per-send (invariant §6.1).
  // The header picture is not a token that saved wording can use.
  const values = { ...buildGlobalTokens(config, { now: now || (() => new Date()) }), ...pictureTokens(config, config?.emailPicture) };
  for (const [key, value] of Object.entries(tokenValues)) {
    if (key.toLowerCase().endsWith('_html')) {
      warnings.push(`ignored per-send value for {{${key}}}: _html tokens resolve from config only`);
      continue;
    }
    values[key.toLowerCase()] = value;
  }
  // With co-organizers the footer's host line credits them after the
  // operator (#2389). The postal address below it stays the sender's only.
  const coOrganizers = siteCoOrganizers(config);
  values.host_label = organizedBy(values.operator_name, coOrganizers, 'en')
    || (values.operator_name ? `Hosted by ${values.operator_name}` : '');
  values.host_label_es = organizedBy(values.operator_name, coOrganizers, 'es')
    || (values.operator_name ? `Organiza ${values.operator_name}` : '');
  values.brand_name ??= values.event_name;
  // A long link in the text wraps. Without this it sets the width of the email
  // on a phone. It is added here and not in the frame, because saved wording
  // is matched to the frame, and old saved wording needs it too.
  const html = chosenSource({ template, source: effective, values, config })
    .replace('<body style="', '<body style="word-break:break-word;');

  return {
    subject: substitute(effective.subject, 'text', values, config, warnings),
    html: substitute(html, 'html', values, config, warnings),
    text: substitute(effective.text, 'text', values, config, warnings),
    // The template's storage policy travels with the rendered result so
    // spreading it into send() suppresses body storage without every call
    // site re-attaching the flag — an auth.otp render must never persist
    // the code in admin-readable sent_emails (ADR 0001, decisions 6 and 9).
    storeRendered: template.storeRendered !== false,
    // Footer flags are DERIVED per body from the effective (possibly
    // overridden) source, never assumed: a valid override that drops
    // {{postal_address_html}} must not tell the send core the footer is
    // already there (footer resolution is a core duty).
    hasLegalFooterHtml: referencedTokens(html).has('postal_address_html'),
    hasLegalFooterText: referencedTokens(effective.text).has('postal_address_html'),
    usedFallback,
    overrideErrors,
    warnings,
  };
}

/**
 * Every global token name (ADR 0001, decision 9) — the vocabulary templates declare so
 * overrides may reference any of them without tripping the unknown-token
 * check. Includes config, presentation and global `_html` values.
 */
const GLOBAL_TOKEN_NAMES = Object.freeze([
  ...Object.keys(buildGlobalTokens({})),
  'host_label',
  'host_label_es',
  'postal_address_html',
  'social_links_html',
]);

module.exports = {
  render,
  validateTemplateBody,
  resolveTemplateSource,
  buildGlobalTokens,
  formatEventDates,
  formatEventTime,
  monthAndDay,
  GLOBAL_TOKEN_NAMES,
  internals: {
    escapeHtml,
    stripHtmlToText,
    referencedTokens,
    substitute,
    HTML_TOKEN_RESOLVERS,
    buildSocialLinksHtml,
    buildSocialLinksText,
    formatEventDates,
    formatVenueAddress,
    CONDITIONAL_RE,
  },
};
