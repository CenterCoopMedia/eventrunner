'use strict';

/**
 * Client answers → the six config documents init writes (ADR 0001, decision 2).
 *
 * Lives in the shared package so the CLI, the browser and a callable run one
 * validator (ADR 0007): an intake form refuses what init would refuse.
 * The seeded theme base is injected (`baseTheme`), because the default
 * theme document is a seed concern that `scripts/lib/theme.cjs` owns.
 *
 * Pure: no prompting, no Firestore, no clock of its own. `init-event.cjs`
 * collects answers (from `--answers file.json` or the interactive prompts
 * declared here) and hands them to `buildConfigDocs`, which fills defaults,
 * applies the Tier-A-wins rule (§2.2), and runs the REAL shared validators
 * before anything is written. A deployment therefore cannot be seeded into
 * a shape the admin endpoints would later reject.
 *
 * Answers-file shape (every key optional except the ones the validators
 * require — `event.name`, `event.shortName`, `event.timezone`,
 * `event.sender.email`, and at least one admin email):
 *
 *   {
 *     "adminEmails": ["ops@example.org"],        // operators (issue #186)
 *     "staffEmails": ["desk@example.org"],       // staff, optional
 *     "event":    { name, shortName, tagline, timezone, days: [...], venue,
 *                   registration, sender, legal, social, seo },
 *     "features": { ...booleans },
 *     "theme":    { colors, fonts, texture, radius, logos },
 *     "badges":   { categories: [...] },
 *     "providers":{ email, ticketing, notifier },
 *     "owner":    { name, email },              // --template only (issue #328)
 *     "organizer":{ name, summary, ... }        // an organization site only
 *   }
 *
 * `organizer` makes the site an organization site (ADR 0012): the profile
 * and small events, with no conference. `config/event` is then only the
 * site's settings. Its name comes from the profile, it has no days, and
 * `event` may hold nothing but ORGANIZATION_SETTINGS.
 *
 * Provider selection is NOT read from the answers file: it is Tier A
 * (`EVENT_EMAIL_PROVIDER`, `EVENT_TICKETING_PROVIDER`,
 * `EVENT_OPERATOR_NOTIFIER`), and §2.2 says Tier A wins on conflict, with
 * the Firestore copy existing only so the admin UI can display it
 * read-only. An answers file that sets one gets a warning, not a silent
 * override of the deployed environment.
 */

const {
  validateEventConfig,
  validateFeatures,
  validateTheme,
  validateBadgesConfig,
  KNOWN_FEATURE_KEYS,
  MAX_SOCIAL_LABEL_LENGTH,
} = require('./config/index.cjs');
const { safeUrlHref } = require('./urlSafety.cjs');
const { isEmailAddress } = require('./email.cjs');
const { organizerSiteSettings, validateOrganizer } = require('./organizer.cjs');

/**
 * New-site defaults written to config/features. Custom badges start off
 * (ADR 0011 section 1): an operator turns them on after the event owner
 * accepts a policy version for the site.
 */
const DEFAULT_ON_FEATURES = Object.freeze(['schedule', 'speakers', 'sponsors', 'attendeeDirectory', 'badges', 'liveUpdates', 'changeRequests']);

/** The same for an organization site: the event list, and no conference page. */
const ORGANIZATION_ON_FEATURES = Object.freeze(['events', 'changeRequests']);

/** What `event` may hold beside an `organizer`: facts about the site, none about a conference. */
const ORGANIZATION_SETTINGS = Object.freeze(['shortName', 'timezone', 'sender', 'legal', 'social']);

/**
 * The interactive prompt set. Declared as data so the question list, its
 * defaults, and its validation are testable without a TTY; init-event.cjs
 * walks it with node:readline when `--answers` is absent.
 *
 * `path` is a dotted path into the answers object. `parse` turns the typed
 * string into the stored value; returning an Error means "ask again".
 */
const PROMPTS = Object.freeze([
  { path: 'event.name', question: 'Event name (e.g. 2027 Regional Media Summit)', required: true },
  { path: 'event.shortName', question: 'Short name, used in email subjects', required: true },
  { path: 'event.tagline', question: 'Tagline (one line)', required: false },
  { path: 'event.timezone', question: 'IANA timezone', required: true, default: 'UTC' },
  {
    path: 'event.days',
    question: 'Event days as comma-separated ISO dates (YYYY-MM-DD), earliest first',
    required: false,
    parse: parseDayList,
  },
  { path: 'event.venue.name', question: 'Venue name', required: false },
  { path: 'event.venue.city', question: 'Venue city', required: false },
  { path: 'event.sender.email', question: 'Outbound sender email address', required: true },
  { path: 'event.sender.name', question: 'Outbound sender display name', required: false },
  { path: 'event.legal.operatorName', question: 'Organization operating the event', required: true },
  { path: 'event.legal.supportEmail', question: 'Support email address', required: true },
  { path: 'event.legal.conductEmail', question: 'Code-of-conduct contact address', required: false },
  {
    path: 'event.social.handles',
    question:
      'Social accounts as service=link pairs, comma separated ' +
      '(e.g. Mastodon=https://example.org/@eventname)',
    required: false,
    parse: parseSocialHandles,
  },
  {
    path: 'adminEmails',
    question: 'First operator email addresses (comma separated)',
    required: true,
    parse: parseEmailList,
  },
  {
    path: 'staffEmails',
    question: 'Staff email addresses (comma separated; content, schedule, speakers, attendees)',
    required: false,
    parse: parseEmailList,
  },
]);

/**
 * "2027-05-13, 2027-05-14" → the `config/event.days[]` array, with stable
 * `day-N` ids and a 09:00–17:00 default window an admin edits later.
 *
 * @param {string} raw
 * @returns {Array<object>|Error}
 */
function parseDayList(raw) {
  const parts = String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  const days = [];
  for (const [i, date] of parts.entries()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return new Error(`"${date}" is not a YYYY-MM-DD date`);
    }
    days.push({
      id: `day-${i + 1}`,
      label: `Day ${i + 1}`,
      date,
      startTime: '09:00',
      endTime: '17:00',
    });
  }
  return days;
}

/**
 * "Mastodon=https://example.org/@eventname, Video=https://example.org/channel"
 * → the `config/event.social.handles[]` array. Each pair is split at its
 * FIRST `=`, so a link that carries a query string keeps it.
 *
 * The link is checked with shared/urlSafety, the same check the schema and
 * the admin form run, and stored in the canonical form it returns. Every
 * other rule the schema applies to an account is checked here too, in its
 * wording: a service name over MAX_SOCIAL_LABEL_LENGTH, and the same
 * service with the same link twice. A pair that fails is refused by name so
 * the prompt asks again, rather than init aborting after the last question.
 * The handle ("@eventname") is not asked for here; an admin adds it later
 * from Event settings.
 *
 * @param {string} raw
 * @returns {Array<{ platform: string, url: string }>|Error}
 */
function parseSocialHandles(raw) {
  const parts = String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  const handles = [];
  for (const part of parts) {
    const at = part.indexOf('=');
    const platform = at === -1 ? '' : part.slice(0, at).trim();
    const url = at === -1 ? '' : safeUrlHref(part.slice(at + 1));
    if (!platform || !url) {
      return new Error(
        `"${part}" is not service=link (the link starts with https:// or http://)`,
      );
    }
    if (platform.length > MAX_SOCIAL_LABEL_LENGTH) {
      return new Error(
        `"${platform}": the service name must be at most ${MAX_SOCIAL_LABEL_LENGTH} characters`,
      );
    }
    if (handles.some((entry) => entry.platform === platform && entry.url === url)) {
      return new Error(`"${part}": this ${platform} account is already listed`);
    }
    handles.push({ platform, url });
  }
  return handles;
}

/**
 * Comma-separated addresses → a lowercased, de-duplicated list.
 * Lowercase is a storage invariant, not a nicety: firestore.rules compares
 * `adminEmails` against `request.auth.token.email.lower()`, so a
 * mixed-case entry is an admin who can never authenticate.
 *
 * @param {string} raw
 * @returns {string[]|Error}
 */
function parseEmailList(raw) {
  const parts = String(raw).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const bad = parts.filter((p) => !isEmailAddress(p));
  if (bad.length > 0) return new Error(`not email addresses: ${bad.join(', ')}`);
  return [...new Set(parts)];
}

/** Path segments that would reach an object's prototype. */
const FORBIDDEN_PATH_PARTS = Object.freeze(['__proto__', 'constructor', 'prototype']);

/**
 * Write `value` at a dotted path, making plain objects on the way. A
 * segment that names a prototype key is refused, because a path can come
 * from a caller of this shared module and must never reach Object.prototype.
 *
 * @param {object} target @param {string} path dotted @param {*} value
 */
function setPath(target, path, value) {
  const parts = path.split('.');
  const forbidden = parts.find((part) => FORBIDDEN_PATH_PARTS.includes(part));
  if (forbidden !== undefined) throw new Error(`setPath: the path segment "${forbidden}" is not allowed`);
  let node = target;
  for (const part of parts.slice(0, -1)) {
    if (typeof node[part] !== 'object' || node[part] === null) node[part] = {};
    node = node[part];
  }
  node[parts.at(-1)] = value;
}

/** @param {object} source @param {string} path dotted @returns {*} */
function getPath(source, path) {
  return path.split('.').reduce((node, part) => (node == null ? undefined : node[part]), source);
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** `fallback` for null/undefined/empty-string, otherwise `value`. */
function orDefault(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string' && value.trim() === '') return fallback;
  return value;
}

/**
 * Read the answers JSON text. Returns a typed failure instead of throwing
 * so the CLI prints one diagnostic shape for every input problem.
 *
 * @param {string} text
 * @returns {{ ok: true, answers: object } | { ok: false, errors: string[] }}
 */
function parseAnswersFile(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, errors: [`answers file is not valid JSON: ${err.message}`] };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, errors: ['answers file must contain a JSON object'] };
  }
  const errors = [];
  // `owner` is read only by `init-event.cjs --template` (issue #328): the
  // named person who answers for an event made from a past one.
  const known = ['adminEmails', 'staffEmails', 'event', 'features', 'theme', 'badges', 'providers', 'owner', 'organizer'];
  for (const key of Object.keys(parsed)) {
    if (!known.includes(key)) errors.push(`${key}: unknown top-level key in the answers file`);
  }
  if (parsed.adminEmails !== undefined && !Array.isArray(parsed.adminEmails)) {
    errors.push('adminEmails: must be an array of email addresses');
  }
  if (parsed.staffEmails !== undefined && !Array.isArray(parsed.staffEmails)) {
    errors.push('staffEmails: must be an array of email addresses');
  }
  if (parsed.owner !== undefined && !isPlainObject(parsed.owner)) {
    errors.push('owner: must be an object with name and email');
  }
  if (parsed.organizer !== undefined && !isPlainObject(parsed.organizer)) {
    errors.push('organizer: must be an object with at least a name');
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, answers: parsed };
}

/**
 * The new-site features doc includes the public directories, ticket approval,
 * badges, live updates, and change requests. Explicit answers override defaults.
 * Unknown keys are dropped
 * here rather than passed through, and each one comes back as a warning
 * naming the key, so a typo is never a silently ignored toggle.
 *
 * @param {object} [overrides]
 * @param {{ ticketingProvider?: string, organizationSite?: boolean }} [options]
 * @returns {{ features: object, warnings: string[] }}
 */
function buildFeatures(overrides = {}, { ticketingProvider, organizationSite = false } = {}) {
  const defaultOn = organizationSite ? ORGANIZATION_ON_FEATURES : DEFAULT_ON_FEATURES;
  const warnings = [];
  const features = {};
  for (const key of KNOWN_FEATURE_KEYS) {
    // Monitoring defaults on when the stored flag is absent. Write only a choice.
    if (key !== 'coreWebVitals') features[key] = defaultOn.includes(key);
  }
  features.autoApproveTicketHolders = ticketingProvider === 'stripe';
  for (const [key, value] of Object.entries(overrides || {})) {
    if (!KNOWN_FEATURE_KEYS.includes(key)) {
      warnings.push(`features.${key}: unknown feature key, ignored`);
      continue;
    }
    features[key] = value;
  }
  return { features, warnings };
}

/**
 * The providers doc. Tier A is the source of truth (§2.2); the answers
 * file may only supply the non-selection details (`messageStream`,
 * `announcementStream`, `operatorEmail`).
 *
 * @param {{ tierA: object, overrides?: object }} args
 * @returns {{ providers: object, warnings: string[] }}
 */
function buildProviders({ tierA, overrides = {} }) {
  const warnings = [];
  const over = isPlainObject(overrides) ? overrides : {};
  for (const [group, key] of [['email', 'provider'], ['ticketing', 'provider'], ['notifier', 'sink']]) {
    if (isPlainObject(over[group]) && over[group][key] !== undefined) {
      warnings.push(
        `providers.${group}.${key}: ignored — provider selection is Tier A ` +
        '(EVENT_EMAIL_PROVIDER / EVENT_TICKETING_PROVIDER / EVENT_OPERATOR_NOTIFIER)',
      );
    }
  }
  for (const key of ['externalEventId', 'stripeAccountId', 'livemode']) {
    if (isPlainObject(over.ticketing) && over.ticketing[key] !== undefined) {
      warnings.push(`providers.ticketing.${key}: ignored — event, Stripe account, and mode come from Tier A.`);
    }
  }
  return {
    providers: {
      email: {
        provider: tierA.emailProvider || 'console',
        messageStream: orDefault(isPlainObject(over.email) ? over.email.messageStream : null, null),
        // The Postmark broadcast stream announcement email uses (issue
        // #490). Unset means announcement email is refused on Postmark.
        announcementStream: orDefault(isPlainObject(over.email) ? over.email.announcementStream : null, null),
      },
      ticketing: {
        provider: tierA.ticketingProvider || 'none',
        externalEventId: tierA.ticketingEventId || null,
        ...(tierA.ticketingProvider === 'stripe'
          ? { stripeAccountId: tierA.stripeAccountId || null, livemode: tierA.stripeMode === 'live' }
          : {}),
        webhookRegisteredAt: null,
        webhookId: null,
      },
      notifier: {
        sink: tierA.operatorNotifier || 'none',
        operatorEmail: orDefault(isPlainObject(over.notifier) ? over.notifier.operatorEmail : null, null),
      },
    },
    warnings,
  };
}

/**
 * The settings of an organization site as `event` answers. The profile is
 * the one source of its name, description and website.
 */
function organizationSettings({ organizer, event }) {
  // The checked profile, so a blank summary counts as no summary here too.
  const settings = organizerSiteSettings(validateOrganizer(organizer).organizer ?? organizer);
  return {
    ...Object.fromEntries(Object.entries(isPlainObject(event) ? event : {})
      .filter(([key]) => ORGANIZATION_SETTINGS.includes(key))),
    ...settings,
    shortName: orDefault(event?.shortName, settings.name),
  };
}

/** What makes the answers of an organization site contradict themselves. */
function organizationErrors({ event, features }) {
  const errors = Object.keys(isPlainObject(event) ? event : {})
    .filter((key) => !ORGANIZATION_SETTINGS.includes(key))
    .map((key) => `event.${key}: an organization site has no conference, so leave this out`);
  if (features?.events === false) errors.push('features.events: an organization site needs small events on');
  return errors;
}

/**
 * The event doc, with every §2.2 field present so a half-seeded document
 * never makes a consumer guess whether a field is absent or empty.
 *
 * `legal.reviewRequired` is hardcoded true and cannot be answered away:
 * §5.5 says both legal pages seed as unreviewed templates on every fresh
 * deployment, and only an admin — after counsel signs off — clears it from
 * Settings. `sender.domainVerified` is false for the same reason: only
 * verify-sender-domain.cjs may set it (§1.3).
 *
 * @param {{ answers: object, tierA: object }} args
 * @returns {object} config/event
 */
function buildEvent({ answers, tierA }) {
  const given = isPlainObject(answers.organizer) ? organizationSettings(answers) : answers.event;
  const src = isPlainObject(given) ? given : {};
  const venue = isPlainObject(src.venue) ? src.venue : {};
  const sender = isPlainObject(src.sender) ? src.sender : {};
  const legal = isPlainObject(src.legal) ? src.legal : {};
  const social = isPlainObject(src.social) ? src.social : {};
  const seo = isPlainObject(src.seo) ? src.seo : {};
  const registration = isPlainObject(src.registration) ? src.registration : {};

  return {
    name: orDefault(src.name, ''),
    shortName: orDefault(src.shortName, ''),
    tagline: orDefault(src.tagline, ''),
    timezone: orDefault(src.timezone, 'UTC'),
    days: Array.isArray(src.days) ? src.days : [],
    // The event's concurrent tracks (design brief §4.6). Empty on a fresh
    // deployment: an event runs no lines until an operator says it does.
    tracks: Array.isArray(src.tracks) ? src.tracks : [],
    registration: {
      opensAt: orDefault(registration.opensAt, null),
      closesAt: orDefault(registration.closesAt, null),
      // The registration action (M7 issue 8): where the site's own register
      // control sends a reader, and what it says. Both null on a fresh
      // deployment — a client who has not been handed a link yet gets no
      // control at all rather than one that goes nowhere.
      externalUrl: orDefault(registration.externalUrl, null),
      actionLabel: orDefault(registration.actionLabel, null),
      // A new conference that sells no tickets takes registrations itself.
      registerAt: registration.registerAt !== undefined ? registration.registerAt
        : tierA?.ticketingProvider === 'none' && !registration.externalUrl && !isPlainObject(answers.organizer) ? 'site' : null,
      // Emails to the Owners about requests to attend (users/requestNotice.cjs).
      // Also the default of a NEW site only (scripts/lib/idempotency.cjs).
      requestEmails: orDefault(registration.requestEmails, true),
    },
    venue: {
      name: orDefault(venue.name, ''),
      addressLine1: orDefault(venue.addressLine1, ''),
      addressLine2: orDefault(venue.addressLine2, null),
      city: orDefault(venue.city, ''),
      region: orDefault(venue.region, ''),
      postalCode: orDefault(venue.postalCode, ''),
      country: orDefault(venue.country, ''),
      mapUrl: orDefault(venue.mapUrl, null),
      // THE MOVEMENT MODEL (shared/venue.cjs). Both empty on a fresh
      // deployment: a venue has no recorded places until somebody walks it
      // and writes them down, and an empty list is the honest starting
      // state — the schedule then states no movement at all, rather than
      // guessing one from two room names.
      places: Array.isArray(venue.places) ? venue.places : [],
      movements: Array.isArray(venue.movements) ? venue.movements : [],
      // The uploaded map, for the same reason: null on a fresh deployment,
      // because nobody has uploaded a plan of the building yet. An operator
      // adds one from admin Event settings, out of the media library.
      map: venue.map && typeof venue.map === 'object' && !Array.isArray(venue.map)
        ? venue.map
        : null,
    },
    sender: {
      email: orDefault(sender.email, ''),
      name: orDefault(sender.name, orDefault(src.shortName, '')),
      replyTo: orDefault(sender.replyTo, null),
      // Written only by verify-sender-domain.cjs (ADR 0001, decision 2).
      domainVerified: false,
      domainVerifiedAt: null,
    },
    legal: {
      operatorName: orDefault(legal.operatorName, ''),
      postalAddressHtml: orDefault(
        legal.postalAddressHtml,
        '[Replace] Operator postal address for the email footer.',
      ),
      supportEmail: orDefault(legal.supportEmail, ''),
      conductEmail: orDefault(legal.conductEmail, orDefault(legal.supportEmail, '')),
      // §5.5: true on every fresh deployment, by construction.
      reviewRequired: true,
    },
    social: {
      hashtag: orDefault(social.hashtag, null),
      handles: Array.isArray(social.handles) ? social.handles : [],
    },
    // §2.5: a fresh seed is never public by accident.
    announcedAt: null,
    archivedAt: null,
    seo: {
      // The event's own description from setup, where it gave one, so a
      // new site's search and link cards never carry the instruction.
      description: orDefault(
        seo.description,
        orDefault(src.tagline, '[Replace] One-sentence description of the event for search and social cards.'),
      ),
      defaultOgImagePath: orDefault(seo.defaultOgImagePath, 'branding/og-default.svg'),
      organizerName: orDefault(seo.organizerName, orDefault(legal.operatorName, '')),
      organizerUrl: orDefault(seo.organizerUrl, tierA.publicUrl || null),
    },
    // Operator attestation for the §5.1.1 Auth readiness row. Recorded by
    // `init-event.cjs --attest-auth` after the manual console steps (§5.6
    // items 1–2), never inferred: nothing in the Admin SDK reports whether
    // a sign-in provider is enabled.
    auth: {
      googleProviderEnabled: false,
      authorizedDomainsConfigured: false,
      attestedAt: null,
      attestedBy: null,
    },
  };
}

/**
 * Overlay a client's theme answers on the neutral defaults, one level
 * deep for the map-valued keys.
 *
 * A top-level spread is wrong here in a way that only shows up in the
 * browser: `{ colors: { brandPrimary } }` would REPLACE the whole default
 * palette, and the generated stylesheet would then be missing most of its
 * custom properties — every `rgb(var(--brand-ink-rgb))` utility resolving
 * to nothing. A client who names one brand color means "this one is
 * different", not "drop the other twelve".
 *
 * @param {object} base defaultTheme()
 * @param {*} overrides answers.theme
 * @returns {object}
 */
function mergeTheme(base, overrides) {
  if (!isPlainObject(overrides)) return base;
  const merged = { ...base, ...overrides };
  for (const key of ['colors', 'fonts', 'logos']) {
    if (isPlainObject(overrides[key])) merged[key] = { ...base[key], ...overrides[key] };
  }
  return merged;
}

/** The badges doc: an empty, valid skeleton a client fills in later. */
function defaultBadges() {
  return { categories: [] };
}

/**
 * Build and validate the documents init writes (§5.1 steps b–c): six, and
 * `config/organizer` too for an organization site.
 *
 * @param {{ answers: object, tierA: object, baseTheme: object, now?: () => number }} args
 *   `baseTheme` is the theme document the answers overlay (the seed passes
 *   `defaultTheme()`).
 * @returns {{ ok: boolean, errors: string[], warnings: string[], docs: object }}
 *   `docs` is `{ event, features, theme, badges, providers, bootstrap }`,
 *   with `organizer` for an organization site;
 *   it is returned even when `ok` is false so a caller can show what it
 *   would have written next to the errors.
 */
function buildConfigDocs({ answers, tierA, baseTheme, now = Date.now }) {
  if (!isPlainObject(baseTheme)) {
    throw new TypeError('buildConfigDocs: baseTheme must be the theme document to overlay');
  }
  const errors = [];
  const warnings = [];

  const organizationSite = isPlainObject(answers.organizer);
  const profile = organizationSite ? validateOrganizer(answers.organizer) : null;
  if (organizationSite) {
    errors.push(...profile.errors.map((e) => `config/organizer: ${e}`), ...organizationErrors(answers));
  }

  const event = buildEvent({ answers, tierA });
  const { features, warnings: featureWarnings } = buildFeatures(answers.features, {
    ticketingProvider: tierA.ticketingProvider, organizationSite,
  });
  const { providers, warnings: providerWarnings } = buildProviders({ tierA, overrides: answers.providers });
  warnings.push(...featureWarnings, ...providerWarnings);

  const theme = mergeTheme(baseTheme, answers.theme);
  const badges = isPlainObject(answers.badges) ? answers.badges : defaultBadges();

  // The two admin tiers (issue #186): adminEmails is the operator list,
  // staffEmails the staff list. Both lowercased and de-duplicated, because
  // firestore.rules matches the stored list against the lowercased token
  // email. An address on both lists is an operator, so it is dropped from
  // staff here rather than stored twice.
  const normalizeEmails = (list) => (Array.isArray(list)
    ? [...new Set(list.map((e) => String(e).trim().toLowerCase()).filter(Boolean))]
    : []);
  const adminEmails = normalizeEmails(answers.adminEmails);
  const staffEmails = normalizeEmails(answers.staffEmails).filter((e) => !adminEmails.includes(e));
  if (adminEmails.length === 0) {
    errors.push('adminEmails: at least one first-admin address is required (--admin or the answers file)');
  }
  for (const [label, list] of [['adminEmails', adminEmails], ['staffEmails', staffEmails]]) {
    for (const email of list) {
      if (!isEmailAddress(email)) {
        errors.push(`${label}: "${email}" is not an email address`);
      }
    }
  }

  for (const [label, verdict] of [
    ['config/event', validateEventConfig(event)],
    ['config/features', validateFeatures(features)],
    ['config/theme', validateTheme(theme)],
    ['config/badges', validateBadgesConfig(badges)],
  ]) {
    if (!verdict.ok) errors.push(...verdict.errors.map((e) => `${label}: ${e}`));
  }

  const createdAt = new Date(now()).toISOString();
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    docs: {
      event,
      features,
      theme,
      badges,
      providers,
      bootstrap: { adminEmails, staffEmails, createdAt },
      ...(profile?.ok ? { organizer: profile.organizer } : {}),
    },
  };
}

module.exports = {
  PROMPTS,
  DEFAULT_ON_FEATURES,
  parseAnswersFile,
  parseDayList,
  parseEmailList,
  parseSocialHandles,
  buildConfigDocs,
  buildEvent,
  buildFeatures,
  buildProviders,
  mergeTheme,
  defaultBadges,
  internals: { setPath, getPath, orDefault, isPlainObject },
};
