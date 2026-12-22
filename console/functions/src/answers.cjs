'use strict';

/**
 * The shape of an application's answers (ADR 0007), and how one step's
 * answers from the browser become that shape.
 *
 *   answers = {
 *     site: { kind: 'conference'|'smallEvents'|null },
 *     organization: { name, website, address },
 *     event: { name, shortName, tagline, timezone,
 *              days: [{ date, startTime, endTime, label? }],
 *              venue: { name, address } },
 *     organizer: { summary, description, contactEmail, timezone },
 *     webAddress: { name },
 *     tickets: { choice: 'stripe'|'eventbrite'|'spreadsheet'|'none'|null },
 *     email: { senderName, replyTo },
 *   }
 *
 * A small-events site (ADR 0012) answers `organizer`, and a conference
 * answers `event` and `tickets`. Both keep what the client typed for the
 * other, so a change of mind loses nothing; `applicableAnswers` leaves it out.
 *
 * The team step has no answers: it uses the organization's members and
 * invites. Cleaning keeps only known keys, makes every value the right
 * type, and caps text so one document stays small. It does not cut the
 * list of days: saveApplicationStep refuses more than MAX_DAYS. It does
 * not decide what is valid: checks.cjs does that, with the shared rules.
 */

const ANSWER_STEPS = Object.freeze(['site', 'organization', 'event', 'organizer', 'webAddress', 'tickets', 'email']);
const SITE_KINDS = Object.freeze(['conference', 'smallEvents']);
const TICKET_CHOICES = Object.freeze(['stripe', 'eventbrite', 'spreadsheet', 'none']);
const MAX_DAYS = 14;
// A hard cap on stored text, above every limit checks.cjs reports, so a
// reader sees "too long" and the text they typed is not cut.
const STORE_MAX = 1000;
const STORE_MAX_DESCRIPTION = 4000;

const text = (value, max = STORE_MAX) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/** A new application's answers. */
function emptyAnswers({ organizationName = '', timezone = '' } = {}) {
  return {
    site: { kind: null },
    organization: { name: organizationName, website: '', address: '' },
    event: { name: '', shortName: '', tagline: '', timezone, days: [], venue: { name: '', address: '' } },
    organizer: { summary: '', description: '', contactEmail: '', timezone },
    webAddress: { name: '' },
    tickets: { choice: null },
    email: { senderName: '', replyTo: '' },
  };
}

function cleanDay(raw) {
  const day = plain(raw);
  const clean = { date: text(day.date), startTime: text(day.startTime), endTime: text(day.endTime) };
  const label = text(day.label);
  if (label) clean.label = label;
  return clean;
}

const CLEANERS = Object.freeze({
  site: (raw) => ({ kind: SITE_KINDS.includes(raw.kind) ? raw.kind : null }),
  organization: (raw) => ({ name: text(raw.name), website: text(raw.website), address: text(raw.address) }),
  event: (raw) => ({
    name: text(raw.name),
    shortName: text(raw.shortName),
    tagline: text(raw.tagline),
    timezone: text(raw.timezone),
    days: (Array.isArray(raw.days) ? raw.days : []).map(cleanDay),
    venue: { name: text(plain(raw.venue).name), address: text(plain(raw.venue).address) },
  }),
  organizer: (raw) => ({
    summary: text(raw.summary),
    description: text(raw.description, STORE_MAX_DESCRIPTION),
    contactEmail: text(raw.contactEmail).toLowerCase(),
    timezone: text(raw.timezone),
  }),
  webAddress: (raw) => ({ name: text(raw.name).toLowerCase() }),
  tickets: (raw) => ({ choice: TICKET_CHOICES.includes(raw.choice) ? raw.choice : null }),
  email: (raw) => ({ senderName: text(raw.senderName), replyTo: text(raw.replyTo).toLowerCase() }),
});

/**
 * @param {string} step one of ANSWER_STEPS
 * @param {*} raw the step's answers from the browser
 * @returns {object} the cleaned answers of that step
 */
function cleanStep(step, raw) {
  const cleaner = CLEANERS[step];
  if (!cleaner) throw new TypeError(`cleanStep: unknown step ${step}`);
  return cleaner(plain(raw));
}

/** Stored answers, completed with empty values for any missing part. */
function withDefaults(answers) {
  const base = emptyAnswers();
  const stored = plain(answers);
  return Object.fromEntries(ANSWER_STEPS.map((step) => [step, stored[step] ? cleanStep(step, stored[step]) : base[step]]));
}

/** Whether the client starts with small events and no conference. */
const isSmallEventsSite = (answers) => answers?.site?.kind === 'smallEvents';

/** The answers that count for this kind of site: a small-events site has no conference and sells no tickets. */
function applicableAnswers(stored) {
  const answers = withDefaults(stored);
  if (!isSmallEventsSite(answers)) return answers;
  return { ...answers, event: emptyAnswers().event, tickets: { choice: 'none' } };
}

/** What a request is called in a list and in an email: its conference, or the organization. */
function requestTitle(stored) {
  const answers = withDefaults(stored);
  return isSmallEventsSite(answers) ? answers.organization.name : answers.event.name;
}

module.exports = {
  ANSWER_STEPS, MAX_DAYS, SITE_KINDS, TICKET_CHOICES, applicableAnswers, cleanStep, emptyAnswers, isSmallEventsSite, requestTitle, withDefaults,
};
