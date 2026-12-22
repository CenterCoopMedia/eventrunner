'use strict';

/**
 * Admin approval and revocation of attendee registration
 * (issue #32).
 *
 *   approveUser  POST { uid } — admin-gated. Moves the account to
 *                `approved` and records `approvalSource: 'admin'`.
 *   revokeUser   POST { uid } — admin-gated. Moves the account to `revoked`
 *                and CLEARS `approvalSource`.
 *
 * approveUser also emails the attendee `attendee.approved` once, after the
 * approval commits; a failed send never fails the approval.
 *
 * These are the two edges of the §3.4 table no ticket can produce, and the
 * `approvalSource` they write is what makes the recomputation in
 * `ticketing/entitlement.cjs` behave correctly afterwards:
 *
 *   • `'admin'` makes `computeEntitlement` true on its own, so an explicit
 *     approval — a scholarship attendee, a volunteer, a press pass —
 *     survives every ticket refund. §3.4: "an organizer who approved a
 *     scholarship attendee … made a decision the ticketing provider knows
 *     nothing about, and a refund elsewhere in the order must not silently
 *     reverse it."
 *   • Clearing it on revocation is the other half: §3.4 calls an admin
 *     revocation "explicit and separate: it clears `approvalSource` and sets
 *     `revoked` directly, so it is never undone by a later ticket sync."
 *     Recomputation cannot leave an admin revocation (`revoked → approved` needs
 *     `admin_reapproval`), so re-approval is an organizer's decision, made
 *     here.
 *
 * Every edge is checked with the shared `isValidTransition` before it is
 * written — the same table the frontend gate reads — so an approval the
 * table does not allow is a 409, not a silently different state. Both
 * handlers are transactional and idempotent: an account already in the
 * target state is reported as unchanged rather than rewritten, so a double
 * click cannot produce two audit rows' worth of state churn.
 */

const { isValidTransition } = require('shared/registration');
const { requireAdmin } = require('../core/auth.cjs');
const { eventPageUrl } = require('../core/config.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { ConfirmationConflict, requireSeen } = require('../core/confirmation.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { internals: { GRANTS } } = require('../ticketing/resourceGrants.cjs');

const USERS = 'users';

const STATUS_NOW = {
  pending: 'This person has no ticket and is not approved now.',
  ticketed: 'This person has a ticket now.',
  approved: 'This person is approved now.',
  revoked: 'This person’s access is revoked now.',
};

/** Refuse a decision made from a screen that showed another status (#2265). */
function requireSeenStatus(seen, data) {
  const current = { registrationStatus: data.registrationStatus ?? null, approvalSource: data.approvalSource ?? null };
  const ticketApproved = current.registrationStatus === 'approved' && current.approvalSource === 'ticket';
  requireSeen({
    seen,
    current,
    now: () => (ticketApproved ? 'This person is approved through a ticket now.'
      : STATUS_NOW[current.registrationStatus] ?? 'This person has no registration status now.'),
  });
}

/** Longest uid this endpoint will look up (Firebase uids are 28 chars). */
const MAX_UID_LEN = 128;

/** @param {unknown} value @returns {string|null} */
function readUid(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_UID_LEN) return null;
  if (trimmed.includes('/')) return null;
  return trimmed;
}

/**
 * Apply an admin approval.
 *
 * `pending → approved` and `ticketed → approved` are `admin_approval`;
 * `revoked → approved` is `admin_reapproval` — one table, two trigger names,
 * both checked rather than assumed.
 *
 * An already-`approved` account is NOT an invalid transition: approving it
 * re-pins `approvalSource` to `'admin'`, which is the whole point when the
 * account was auto-approved from a ticket (`'ticket'`) and the organizer now
 * wants that approval to survive a refund. The status does not move, so no
 * edge is required.
 *
 * @param {{ db: object, uid: string, now?: () => Date }} deps
 * @returns {Promise<{ ok: true, changed: boolean, registrationStatus: string,
 *                     approvalSource: string, previousStatus: string|null } |
 *                    { ok: false, status: number, code: string, message: string }>}
 */
async function applyApproveUser({ db, uid, seen, now = () => new Date() }) {
  const ref = db.collection(USERS).doc(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      return { ok: false, status: 404, code: 'not-found', message: 'No such account.' };
    }
    const data = snap.data() || {};
    const current = data.registrationStatus ?? null;
    const approvalSource = data.approvalSource ?? null;

    if (current !== 'approved') {
      const trigger = current === 'revoked' ? 'admin_reapproval' : 'admin_approval';
      if (!isValidTransition(current, 'approved', trigger)) {
        return {
          ok: false,
          status: 409,
          code: 'invalid-transition',
          message: `An account with registration status "${current}" cannot be approved.`,
        };
      }
    }
    if (current === 'approved' && approvalSource === 'admin') {
      return {
        ok: true,
        changed: false,
        registrationStatus: 'approved',
        approvalSource: 'admin',
        previousStatus: current,
      };
    }
    requireSeenStatus(seen, data);
    tx.set(
      ref,
      { registrationStatus: 'approved', approvalSource: 'admin', updatedAt: now() },
      { merge: true },
    );
    return {
      ok: true,
      changed: true,
      registrationStatus: 'approved',
      approvalSource: 'admin',
      previousStatus: current,
      // For the approval email, so it needs no second read.
      account: { email: data.email ?? null, displayName: data.displayName ?? '',
        ...(data.registrationLanguage ? { registrationLanguage: data.registrationLanguage } : {}) },
    };
  });
}

/**
 * Apply an admin revocation.
 *
 * `approved → revoked` and `ticketed → revoked` under `admin_revocation`.
 * `pending → revoked` is NOT an edge of the table — an account that never
 * held a grant has nothing to revoke — so it is refused, except for a
 * removed speaker: a pending account with `removedSpeakerId` keeps attendee
 * access, and staff must be able to end it without approving first.
 *
 * @param {{ db: object, uid: string, now?: () => Date }} deps
 */
async function applyRevokeUser({ db, uid, seen, now = () => new Date() }) {
  const ref = db.collection(USERS).doc(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      return { ok: false, status: 404, code: 'not-found', message: 'No such account.' };
    }
    const data = snap.data() || {};
    const current = data.registrationStatus ?? null;
    const grantRef = db.collection(GRANTS).doc(uid);
    const grant = await tx.get(grantRef);

    if (current === 'revoked') {
      if (grant.exists) tx.delete(grantRef);
      if (data.revocationReason === 'entitlement_lost') {
        tx.set(ref, { revocationReason: 'admin_revocation', updatedAt: now() }, { merge: true });
        return { ok: true, changed: true, registrationStatus: 'revoked', approvalSource: null, previousStatus: current };
      }
      return {
        ok: true,
        changed: grant.exists,
        registrationStatus: 'revoked',
        approvalSource: null,
        previousStatus: current,
      };
    }
    const retainedSpeakerAccess = current === 'pending' && data.removedSpeakerId != null;
    if (!retainedSpeakerAccess && !isValidTransition(current, 'revoked', 'admin_revocation')) {
      return {
        ok: false,
        status: 409,
        code: 'invalid-transition',
        message: `An account with registration status "${current}" cannot be revoked.`,
      };
    }
    requireSeenStatus(seen, data);
    tx.set(
      ref,
      { registrationStatus: 'revoked', approvalSource: null, revocationReason: 'admin_revocation', updatedAt: now() },
      { merge: true },
    );
    if (grant.exists) tx.delete(grantRef);
    return {
      ok: true,
      changed: true,
      registrationStatus: 'revoked',
      approvalSource: null,
      previousStatus: current,
    };
  });
}

/** The values of attendee.approved; `registration_url` is empty when the form asks nothing. */
function approvedValues({ config, account, asksQuestions }) {
  const name = typeof account.displayName === 'string' ? account.displayName.trim() : '';
  return {
    attendee_name: name,
    dashboard_url: eventPageUrl(config, '/dashboard') ?? '',
    registration_url: asksQuestions ? eventPageUrl(config, '/registration') ?? '' : '',
  };
}

/**
 * Email the attendee that they are approved (ADR 0008 §5). Only when the
 * status moved to approved: a re-pin of a ticket approval or a replay
 * sends nothing, and the onceKey keeps a later re-approval quiet too.
 * Returns whether a message went out.
 */
async function sendAttendeeApproved({ db, sendEmail, getConfig, uid, result, now }) {
  if (!sendEmail || result.previousStatus === 'approved' || !result.account) return false;
  const to = typeof result.account.email === 'string' ? result.account.email.trim() : '';
  if (!to) return false;
  const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
  const { attendeeUrl, renderAttendeeTemplate } = require('../email/attendeeTemplates.cjs');
  const { loadTemplate } = require('../email/templates.cjs');
  const { activeQuestions } = require('shared/registrationForm');
  const config = await getConfig();
  // The email says "You are registered", and an organization site has no
  // conference to register for (ADR 0012).
  if (config?.features?.events === true) return false;
  const language = attendeeLanguage(result.account, config?.event);
  const formSnap = await db.collection('config').doc('registration_form').get();
  const asksQuestions = activeQuestions(formSnap.exists ? formSnap.data() : null).length > 0;
  const tokenValues = approvedValues({ config, account: result.account, asksQuestions });
  if (!tokenValues.dashboard_url) return false;
  tokenValues.dashboard_url = attendeeUrl(tokenValues.dashboard_url, language);
  tokenValues.registration_url = attendeeUrl(tokenValues.registration_url, language);
  const { template, override } = await loadTemplate({ db, id: 'attendee.approved', now: () => now().getTime() });
  const rendered = renderAttendeeTemplate({ template, override, tokenValues, config, language });
  const sent = await sendEmail({
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    tag: 'attendee.approved',
    source: 'attendee-approval',
    // Once per account, whatever happens to the approval later.
    onceKey: `attendee-approved:${uid}`,
    storeRendered: rendered.storeRendered,
    hasLegalFooterHtml: rendered.hasLegalFooterHtml,
    hasLegalFooterText: rendered.hasLegalFooterText,
  });
  return sent?.status === 'sent';
}

/**
 * Shared handler body for the two actions — same gate, same validation,
 * same audit row, so the pair cannot drift apart.
 *
 * @param {{ action: 'approveUser'|'revokeUser',
 *           apply: (deps: object) => Promise<object> }} spec
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           now?: () => Date, log?: object }} deps
 */
function createApprovalHandler({ action, apply, notify }, { db, auth, getConfig, sendEmail, now = () => new Date(), log = console }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!verdict.ok) return sendError(res, verdict.status, verdict.code, verdict.message);

    const uid = readUid(req.body?.uid);
    if (!uid) return badRequest(res, 'uid is required.');

    let result;
    try {
      result = await apply({ db, uid, seen: req.body?.expected, now });
    } catch (err) {
      if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message);
      log.error(`${action} failed`, err);
      return internal(res, 'The registration status could not be updated. Keep this page open and contact support for help.');
    }
    if (!result.ok) {
      return result.status === 404
        ? notFound(res, result.message)
        : sendError(res, result.status, result.code, result.message);
    }

    // Audit every accepted call, including the no-op: "an admin pressed
    // approve on this account" is the fact an audit log exists to record,
    // and whether the state happened to already match is not the actor's
    // doing. Best-effort, same contract as everywhere else.
    await logAdminAction({ db, action, docPath: `${USERS}/${uid}`, actor: verdict, now, log });

    const body = {
      ok: true,
      uid,
      changed: result.changed,
      registrationStatus: result.registrationStatus,
      approvalSource: result.approvalSource,
    };
    if (notify) {
      body.emailed = false;
      if (result.changed) {
        try {
          body.emailed = await notify({ db, sendEmail, getConfig, uid, result, now });
        } catch (err) {
          // The approval stands; the email is a courtesy.
          log.error(`${action} email failed`, err);
        }
      }
    }
    res.status(200).json(body);
  };
}

/** @param {object} deps */
function createApproveUserHandler(deps) {
  return createApprovalHandler({ action: 'approveUser', apply: applyApproveUser, notify: sendAttendeeApproved }, deps);
}

/** @param {object} deps */
function createRevokeUserHandler(deps) {
  return createApprovalHandler({ action: 'revokeUser', apply: applyRevokeUser }, deps);
}

/** Deployable exports: approveUser, revokeUser. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const { withEventCors } = require('../core/http.cjs');

  const buildAdminDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getEventConfig } = require('../core/config.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const db = getDb();
    const getConfig = () => getEventConfig({ db });
    // Built on first use, so a missing email provider fails only a send.
    const sendEmail = (message) => {
      const { createEmailCore } = require('../email/send.cjs');
      const { getEmailProvider } = require('../email/providers/index.cjs');
      return createEmailCore({ db, provider: getEmailProvider({ env: process.env }), getConfig }).send(message);
    };
    return { db, auth: getAuth(), getConfig, sendEmail };
  };
  const { defineSecret } = require('firebase-functions/params');
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  // Only approveUser sends mail, so only it is bound to the provider's secrets.
  const secrets = (SEND_SECRETS_BY_PROVIDER[(process.env.EVENT_EMAIL_PROVIDER || '').trim()] || []).map(defineSecret);

  return {
    approveUser: onRequest({ region, secrets }, withEventCors(async (req, res) => {
      await createApproveUserHandler(buildAdminDeps())(req, res);
    })),
    revokeUser: onRequest({ region }, withEventCors(async (req, res) => {
      await createRevokeUserHandler(buildAdminDeps())(req, res);
    })),
  };
}

module.exports = {
  applyApproveUser,
  applyRevokeUser,
  createApproveUserHandler,
  createRevokeUserHandler,
  requireSeenStatus,
  get handlers() {
    return buildHandlers();
  },
  internals: { readUid, approvedValues, USERS, MAX_UID_LEN },
};
