'use strict';

/**
 * Template registry + Firestore override loader (ADR 0001, decision 9).
 *
 * Defaults ship as code so a fresh deployment can send an OTP before
 * seeding completes. Speaker editors store plain fields in
 * `email_templates/{id}`; the renderer builds them with the current frame.
 * Other templates store subject/html/text. Tokens, requiredTokens and
 * storeRendered stay fixed in code.
 *
 * validateOverridePayload is the save-time gate for saveEmailTemplate: it
 * rejects the write with specific messages so a broken override never
 * reaches storage; render.cjs re-runs the same checks at render time as
 * the backstop.
 */

const { validateTemplateBody } = require('./render.cjs');

/** @type {Record<string, object>} shipped defaults, keyed by template id */
const DEFAULTS = {
  'auth.otp': require('./templates/auth.otp.cjs'),
  'admin.access_granted': require('./templates/admin.access_granted.cjs'),
  'admin.conference_deletion': require('./templates/admin.conference_deletion.cjs'),
  'admin.signup_deletion': require('./templates/admin.signup_deletion.cjs'),
  'account.welcome': require('./templates/account.welcome.cjs'),
  // ADR 0008 §5: an organizer approved an attendee (users/approval.cjs).
  'attendee.approved': require('./templates/attendee.approved.cjs'),
  'feedback.confirmation': require('./templates/feedback.confirmation.cjs'),
  // Issue #330: fixed wording, rendered without an override
  // (admin/changeRequestNotices.cjs).
  'changeRequest.received': require('./templates/changeRequest.received.cjs'),
  'changeRequest.done': require('./templates/changeRequest.done.cjs'),
  'changeRequest.declined': require('./templates/changeRequest.declined.cjs'),
  // A small event (events/signup.cjs and events/notices.cjs). Fixed wording.
  'event.signup_confirmation': require('./templates/event.signup_confirmation.cjs'),
  'event.reminder': require('./templates/event.reminder.cjs'),
  'event.changed': require('./templates/event.changed.cjs'),
  'event.cancelled': require('./templates/event.cancelled.cjs'),
  // The event email list (events/subscribers.cjs). Fixed wording.
  'event.email_confirmation': require('./templates/event.email_confirmation.cjs'),
  'invoice.send': require('./templates/invoice.send.cjs'),
  'speaker.invite': require('./templates/speaker.invite.cjs'),
  'speaker.accepted': require('./templates/speaker.accepted.cjs'),
  'speaker.confirmation': require('./templates/speaker.confirmation.cjs'),
  'speaker.discussion_points': require('./templates/speaker.discussion_points.cjs'),
  // ADR 0008 §3: a submitted speaker profile (speakers/profileSteps.cjs).
  'speaker.profile_received': require('./templates/speaker.profile_received.cjs'),
  'speaker.reminder': require('./templates/speaker.reminder.cjs'),
  'ticket.get_ticket': require('./templates/ticket.get_ticket.cjs'),
  'ticket.claim_prompt': require('./templates/ticket.claim_prompt.cjs'),
  'ticket.order_confirmation': require('./templates/ticket.order_confirmation.cjs'),
  'ticket.attendee_confirmation': require('./templates/ticket.attendee_confirmation.cjs'),
  'ticket.cancelled': require('./templates/ticket.cancelled.cjs'),
  'ticket.payment_processing': require('./templates/ticket.payment_processing.cjs'),
  'ticket.payment_failed': require('./templates/ticket.payment_failed.cjs'),
  'pitch.receipt': require('./templates/pitch.receipt.cjs'),
  'pitch.accepted': require('./templates/pitch.accepted.cjs'),
  'pitch.declined': require('./templates/pitch.declined.cjs'),
};

const OVERRIDE_KEYS = ['subject', 'html', 'text'];
const CACHE_TTL_MS = 5 * 60 * 1000;

/** @type {Map<string, { loadedAt: number, override: object|null }>} per-id override cache */
const overrideCache = new Map();

/** @param {string} id @returns {object|null} the shipped module or null */
function getDefaultTemplate(id) {
  return DEFAULTS[id] || null;
}

/** @returns {string[]} ids of all shipped defaults */
function listTemplateIds() {
  return Object.keys(DEFAULTS);
}

/**
 * Load a template with its Firestore override. Invite and acceptance copy
 * is read on each send so a completed edit applies to the next email.
 * Other templates cache for 5 minutes per id, including absent overrides.
 *
 * `fresh: true` skips the cache and refills it. A staff preview must show the
 * wording saved a moment ago on another instance, and the send that follows
 * the preview must use the same wording the preview showed.
 *
 * @param {{ db: FirebaseFirestore.Firestore, id: string, now?: () => number,
 *           fresh?: boolean }} deps
 * @returns {Promise<{ template: object, override: object|null }>}
 * @throws {Error} for an id no default ships — a code bug, not a data state
 */
async function loadTemplate({ db, id, now = Date.now, fresh = false }) {
  const template = getDefaultTemplate(id);
  if (!template) {
    throw new Error(`unknown template id: ${id}`);
  }
  const cacheable = id !== 'speaker.invite' && id !== 'speaker.accepted';
  const cached = cacheable ? overrideCache.get(id) : null;
  if (!fresh && cached && now() - cached.loadedAt < CACHE_TTL_MS) {
    return { template, override: cached.override };
  }
  const snap = await db.collection('email_templates').doc(id).get();
  const override = snap.exists ? snap.data() : null;
  if (cacheable) overrideCache.set(id, { loadedAt: now(), override });
  return { template, override };
}

/** Test hook: drop the per-id override cache. */
function resetTemplateCacheForTest() {
  overrideCache.clear();
}

/**
 * Save-time validation for an email_templates/{id} override payload
 * (ADR 0001, decision 9): only subject/html/text, each a non-empty string, and the
 * effective merged bodies must pass both token checks.
 *
 * @param {string} id
 * @param {object} payload candidate override document
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validateOverridePayload(id, payload) {
  const template = getDefaultTemplate(id);
  if (!template) {
    return { ok: false, errors: [`unknown template id: ${id}`] };
  }
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, errors: ['payload must be an object'] };
  }

  const errors = [];
  for (const key of Object.keys(payload)) {
    if (OVERRIDE_KEYS.includes(key)) continue;
    if (['tokens', 'requiredTokens', 'storeRendered'].includes(key)) {
      errors.push(`${key} may not be overridden`);
    } else {
      errors.push(`unknown key: ${key}`);
    }
  }
  if (!OVERRIDE_KEYS.some((key) => key in payload)) {
    // A no-op override would be blessed by every later check but change
    // nothing — a "saved!" that lies to the admin.
    errors.push(`payload must set at least one of ${OVERRIDE_KEYS.join(', ')}`);
  }
  for (const key of OVERRIDE_KEYS) {
    if (!(key in payload)) continue;
    const value = payload[key];
    if (typeof value !== 'string' || value.trim().length === 0) {
      errors.push(`${key} must be a non-empty string`);
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const candidate = {
    subject: typeof payload.subject === 'string' ? payload.subject : template.subject,
    html: typeof payload.html === 'string' ? payload.html : template.html,
    text: typeof payload.text === 'string' ? payload.text : template.text,
  };
  return validateTemplateBody(template, candidate);
}

module.exports = {
  getDefaultTemplate,
  listTemplateIds,
  loadTemplate,
  validateOverridePayload,
  resetTemplateCacheForTest,
  internals: { CACHE_TTL_MS, OVERRIDE_KEYS },
};
