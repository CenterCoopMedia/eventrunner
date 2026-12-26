'use strict';

/**
 * Registration state machine and access predicates.
 *
 * One provider-neutral vocabulary shared by the frontend gate and the
 * server gate so they cannot diverge (the reference implementation carried
 * three different status lists across three files, plus a fourth value one
 * admin tab wrote).
 *
 * NOTE: `hasAttendeeAccess` is NOT the authorization boundary — it is
 * JavaScript running in the browser and in Cloud Functions and cannot gate
 * a direct Firestore read. The Firestore rules are the
 * boundary; this predicate exists so UI gating and server handlers agree
 * with them.
 */

const { registrationClosed } = require('./config/lifecycle.cjs');
const { httpsUrlHref } = require('./config/values.cjs');

/** The four registration statuses, in lifecycle order. */
const REGISTRATION_STATUSES = ['pending', 'ticketed', 'approved', 'revoked'];
const DEFAULT_TICKET_BUTTON_LABEL = 'Get tickets';
const MAX_TICKET_BUTTON_LABEL_LENGTH = 30;

/**
 * Where people register when the site sells no tickets
 * (`config/event.registration.registerAt`): with an account on this site, at
 * `externalUrl`, or nowhere. Null is a site from before the choice: its button
 * follows `externalUrl` alone.
 */
const REGISTER_PLACES = ['site', 'link', 'none'];

// Transition table, keyed "from->to" with the triggers that
// permit each edge. `null` from-state is account creation.
const TRANSITIONS = [
  { from: null, to: 'pending', triggers: ['account_created'] },
  { from: 'pending', to: 'ticketed', triggers: ['ticket_claimed'] },
  { from: 'ticketed', to: 'approved', triggers: ['admin_approval', 'auto_approve'] },
  { from: 'pending', to: 'approved', triggers: ['admin_approval'] },
  // Only where a new account is a request to attend (takesRequestsToAttend).
  { from: 'pending', to: 'revoked', triggers: ['admin_decline'] },
  { from: 'approved', to: 'ticketed', triggers: ['auto_approval_disabled'] },
  { from: 'approved', to: 'revoked', triggers: ['admin_revocation', 'entitlement_lost'] },
  { from: 'ticketed', to: 'revoked', triggers: ['admin_revocation', 'entitlement_lost'] },
  { from: 'revoked', to: 'approved', triggers: ['admin_reapproval'] },
  { from: 'revoked', to: 'ticketed', triggers: ['ticket_restored'] },
];

/**
 * True when (from → to) under the named trigger is an edge of the spec
 * §3.4 table. Account creation passes `from` as null/undefined. Total —
 * unknown states, targets, or triggers are simply false.
 *
 * @param {string | null | undefined} from - current status, or null for a new account
 * @param {string} to - proposed status
 * @param {string} trigger - one of: 'account_created', 'ticket_claimed',
 *   'admin_approval', 'auto_approve', 'admin_revocation',
 *   'entitlement_lost', 'admin_reapproval', 'auto_approval_disabled',
 *   'admin_decline'
 * @returns {boolean}
 */
function isValidTransition(from, to, trigger) {
  const normalizedFrom = from == null ? null : from;
  return TRANSITIONS.some(
    (t) => t.from === normalizedFrom && t.to === to && t.triggers.includes(trigger)
  );
}

/**
 * Recompute whether a user is entitled to attendee access from the two
 * grant sources. An explicit admin approval survives every
 * ticket refund — a scholarship/volunteer/press grant is a decision the
 * ticketing provider knows nothing about. Only `false` here may move a
 * ticketed/approved user to 'revoked'.
 *
 * @param {{ hasValidTicket?: boolean, approvalSource?: string | null }} input
 * @returns {boolean}
 */
function computeEntitlement(input) {
  if (!input || typeof input !== 'object') return false;
  return input.hasValidTicket === true || input.approvalSource === 'admin';
}

/**
 * UI/handler access predicate: true for approved attendees, speakers
 * (profile.speakerId set), removed speakers who keep their attendee account
 * (profile.removedSpeakerId set and not revoked, #1815), and admins. Not an authorization
 * boundary — see the module doc; the Firestore rules enforce the same
 * policy server-side.
 *
 * @param {{ registrationStatus?: string, speakerId?: string | null, removedSpeakerId?: string | null, role?: string } | null | undefined} profile
 * @returns {boolean}
 */
function hasAttendeeAccess(profile) {
  if (!profile || typeof profile !== 'object') return false;
  if (profile.registrationStatus === 'approved') return true;
  if (profile.speakerId != null) return true;
  // A revocation outranks the kept account of a removed speaker.
  if (profile.removedSpeakerId != null && profile.registrationStatus !== 'revoked') return true;
  return profile.role === 'admin' || profile.role === 'super_admin';
}

/** Whether people register with an account on this site. */
function registersOnSite(eventConfig) {
  return eventConfig?.registration?.registerAt === 'site';
}

/**
 * Whether a new account is a request to attend that staff approve or decline.
 * A site that sells tickets through Stripe registers by ticket, and an
 * organization site registers for each event (ADR 0012), also when the choice
 * is still stored. A read-only demo takes nobody.
 */
function takesRequestsToAttend(eventConfig, { features, ticketingProvider } = {}) {
  return registersOnSite(eventConfig) && eventConfig.historicalDemo !== true
    && features?.events !== true && ticketingProvider !== 'stripe';
}

/**
 * Whether this account's request waits for staff. A speaker, and a removed
 * speaker who kept the account (#1815), has access without an approval, so
 * that account is not a request.
 */
function isWaitingRequest(account) {
  return account?.registrationStatus === 'pending' && account.speakerId == null && account.removedSpeakerId == null;
}

/**
 * The event's configured registration action (M7 issue 8), or null when
 * there is nowhere to send anybody.
 *
 * ONE READER, THREE SURFACES. `config/event.registration` holds the
 * destination and the wording for the control the site draws on the home
 * lead and in the header, AND for the registration email a ticket provider
 * sends (functions/src/ticketing/providers/*). Each of those used to read
 * the field for itself with a `typeof === 'string'` check of its own, which
 * is how the page came to refuse a plain-http destination while the email
 * still put one in front of a reader.
 *
 * THE https CHECK IS THE VALIDATOR'S OWN. `config/event` is validated at the
 * save (config/schema.cjs), but a runtime document is unvalidated Firestore
 * data that may predate the rule, so every reader checks again — and checks
 * with the same function, because a second opinion about what counts as a
 * safe destination is how the surfaces drift apart again.
 *
 * THE URL COMES BACK CANONICAL, not as the string that was stored (Codex
 * review: P2). The stored value is unvalidated Firestore data and may be
 * anything an older rule allowed, so what every surface renders is the
 * href `httpsUrlHref` parsed and approved — not the raw text beside it. A
 * value that validates as one URL and resolves as another is the whole
 * hazard here: `https:register.example.org` reads as https to a protocol
 * test and resolves against the current page in an `href`.
 *
 * THE LABEL COMES BACK UNRESOLVED, as null where a client has written none.
 * The wording around the action is not the same sentence everywhere — a
 * page draws a button, an email writes a line of its own — so each surface
 * states its own default rather than inheriting one from here. What they
 * must agree on is the destination, and that is what this returns.
 *
 * A link that stays stored after staff chose this site or no button is not an
 * action: neither a page nor an email sends anyone there. Nor is a link after
 * registration closed here, although the other site may still take people.
 *
 * @param {object|null|undefined} eventConfig the config/event document
 * @param {Date} [now]
 * @returns {{ url: string, label: string|null } | null}
 */
function resolveRegistrationAction(eventConfig, now = new Date()) {
  const registration = eventConfig?.registration;
  if (registersOnSite(eventConfig) || registration?.registerAt === 'none' || registrationClosed(eventConfig, now)) return null;
  const url = httpsUrlHref(registration?.externalUrl);
  if (!url) return null;
  const stated = registration?.actionLabel;
  return {
    url,
    label: typeof stated === 'string' && stated.trim() ? stated.trim() : null,
  };
}

/**
 * The ticket price the home page shows beside the ticket button (#1739): the
 * cheapest paid type among the types on sale now that anyone can buy, or null.
 * `regularAmount` is display text for a struck-out price; no charge reads it.
 *
 * @param {Array<object>} onSale public ticket types on sale now
 * @returns {{ name: string, unitAmount: number, regularAmount: number|null } | null}
 */
function homeTicketPrice(onSale) {
  const [type] = onSale
    .filter((entry) => entry.unitAmount > 0 && !entry.emailEndings?.length)
    .sort((a, b) => a.unitAmount - b.unitAmount);
  return type ? { name: type.name, unitAmount: type.unitAmount, regularAmount: type.regularAmount ?? null } : null;
}

module.exports = {
  REGISTRATION_STATUSES,
  DEFAULT_TICKET_BUTTON_LABEL,
  MAX_TICKET_BUTTON_LABEL_LENGTH,
  REGISTER_PLACES,
  registersOnSite,
  takesRequestsToAttend,
  isWaitingRequest,
  isValidTransition,
  computeEntitlement,
  hasAttendeeAccess,
  resolveRegistrationAction,
  homeTicketPrice,
};
