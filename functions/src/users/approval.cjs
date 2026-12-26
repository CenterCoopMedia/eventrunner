'use strict';

/**
 * Admin approval and revocation of attendee registration
 * (issue #32).
 *
 *   approveUser  POST { uid } — admin-gated. Moves the account to
 *                `approved` and records `approvalSource: 'admin'`.
 *   revokeUser   POST { uid } — admin-gated. Moves the account to `revoked`
 *                and CLEARS `approvalSource`. Where a new account is a
 *                request to attend, this also declines a request that waits
 *                (`revocationReason: 'declined'`). It sends no email.
 *
 *   resendApprovalEmail  POST { uid, seenRound, confirmed } — admin-gated.
 *                Sends the approval email again after it failed.
 *
 * approveUser also emails the attendee `attendee.approved` once, after the
 * approval commits; a failed send never fails the approval. It leaves
 * `approvalEmail` on the account, which the attendee list shows:
 *
 *   state  'refused', or 'unknown' when the email may have arrived, or
 *          'sent' once a send again worked
 *   round  how many times staff asked for a send again; each round has a
 *          send-once key of its own, so two presses from one view send once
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

const { isValidTransition, isWaitingRequest, takesRequestsToAttend } = require('shared/registration');
const { isCommerceOrderId } = require('shared/ticketCommerce');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { requireAdmin } = require('../core/auth.cjs');
const { eventPageUrl } = require('../core/config.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { ConfirmationConflict, requireSeen } = require('../core/confirmation.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { internals: { GRANTS, POLICIES } } = require('../ticketing/resourceGrants.cjs');
const { internals: { TICKETS } } = require('../ticketing/index.cjs');
const { ORDERS } = require('../ticketing/stripeCommerce.cjs');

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

/** Ticket or speaker access can change while the approval still reads "admin". */
async function approvalAccessVersion({ db, tx, uid, account }) {
  const docs = [
    db.collection(GRANTS).doc(uid),
    db.collection(POLICIES).doc('current'),
    db.collection('config').doc('features'),
  ];
  if (account.speakerId) docs.push(db.collection('speakers').doc(account.speakerId));
  const [tickets, ...snapshots] = await Promise.all([
    tx.get(db.collection(TICKETS).where('claimedByUid', '==', uid)),
    ...docs.map((ref) => tx.get(ref)),
  ]);
  const orderIds = [...new Set(tickets.docs.map((ticket) => ticket.data().orderId).filter(isCommerceOrderId))].sort();
  const orders = await Promise.all(orderIds.map((id) => tx.get(db.collection(ORDERS).doc(id))));
  return {
    role: account.role ?? null,
    speakerId: account.speakerId ?? null,
    removedSpeakerId: account.removedSpeakerId ?? null,
    revocationReason: account.revocationReason ?? null,
    documents: [...snapshots, ...orders].map((snap) => snap.exists ? String(snap.updateTime.valueOf()) : null),
    tickets: tickets.docs.map((snap) => [snap.id, String(snap.updateTime.valueOf())]).sort(),
  };
}

const millis = (value) => value?.toMillis?.() ?? value?.getTime?.();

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
    const at = now();
    const approvalId = randomUUID();
    const approvalUndo = {
      id: approvalId, at,
      previous: { registrationStatus: current, approvalSource },
      access: await approvalAccessVersion({ db, tx, uid, account: data }),
    };
    tx.update(
      ref,
      { registrationStatus: 'approved', approvalSource: 'admin', updatedAt: at, approvalUndo },
    );
    return {
      ok: true,
      changed: true,
      registrationStatus: 'approved',
      approvalSource: 'admin',
      approvalId,
      previousStatus: current,
      // For the approval email, so it needs no second read.
      account: data,
    };
  });
}

async function applyUndoApproval({ db, uid, approvalId, now }) {
  if (typeof approvalId !== 'string' || approvalId.length !== 36) {
    return { ok: false, status: 400, code: 'bad-request', message: 'The approval to undo is required.' };
  }
  const ref = db.collection(USERS).doc(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const account = snap.data();
    if (!account) return { ok: false, status: 404, code: 'not-found', message: 'No such account.' };
    const { approvalUndo, registrationStatus, approvalSource } = account;
    if (approvalUndo?.id === approvalId && approvalUndo.undone) {
      return { ok: true, changed: false, registrationStatus, approvalSource };
    }
    if (approvalUndo?.id !== approvalId || registrationStatus !== 'approved' || approvalSource !== 'admin'
      || millis(account.updatedAt) !== millis(approvalUndo.at)
      || !isDeepStrictEqual(approvalUndo.access, await approvalAccessVersion({ db, tx, uid, account }))) {
      return { ok: false, status: 409, code: 'edit-conflict', message: 'This person’s access changed after the approval. Review their current access.' };
    }
    const previous = approvalUndo.previous;
    tx.update(ref, { ...previous, approvalUndo: { id: approvalId, undone: true }, updatedAt: now() });
    return { ok: true, changed: true, ...previous };
  });
}

/**
 * Apply an admin revocation.
 *
 * `approved → revoked` and `ticketed → revoked` under `admin_revocation`.
 * `pending → revoked` is NOT an edge of the table — an account that never
 * held a grant has nothing to revoke — so it is refused, except for a
 * removed speaker: a pending account with `removedSpeakerId` keeps attendee
 * access, and staff must be able to end it without approving first. The other
 * exception is a request to attend, which staff decline (`admin_decline`).
 *
 * @param {{ db: object, uid: string, getConfig?: () => Promise<object>, env?: object, now?: () => Date }} deps
 */
async function applyRevokeUser({ db, uid, seen, getConfig, env = process.env, now = () => new Date() }) {
  const config = await getConfig?.();
  const takesRequests = takesRequestsToAttend(config?.event, {
    features: config?.features, ticketingProvider: (env.EVENT_TICKETING_PROVIDER || '').trim(),
  });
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
    const declines = takesRequests && isWaitingRequest(data);
    if (!retainedSpeakerAccess && !isValidTransition(current, 'revoked', declines ? 'admin_decline' : 'admin_revocation')) {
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
      { registrationStatus: 'revoked', approvalSource: null, revocationReason: declines ? 'declined' : 'admin_revocation', updatedAt: now(), approvalUndo: null },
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

/** The approval email for this account, or null when this site or account can have none. */
async function approvedEmail({ db, getConfig, account, now }) {
  const to = typeof account.email === 'string' ? account.email.trim() : '';
  if (!to) return null;
  const { attendeeLanguage } = require('../email/attendeeLanguage.cjs');
  const { attendeeUrl, renderAttendeeTemplate } = require('../email/attendeeTemplates.cjs');
  const { loadTemplate } = require('../email/templates.cjs');
  const { activeQuestions } = require('shared/registrationForm');
  const config = await getConfig();
  // The email says "You are registered", and an organization site has no
  // conference to register for (ADR 0012).
  if (config?.features?.events === true) return null;
  const language = attendeeLanguage(account, config?.event);
  const formSnap = await db.collection('config').doc('registration_form').get();
  const asksQuestions = activeQuestions(formSnap.exists ? formSnap.data() : null).length > 0;
  const tokenValues = approvedValues({ config, account, asksQuestions });
  if (!tokenValues.dashboard_url) return null;
  tokenValues.dashboard_url = attendeeUrl(tokenValues.dashboard_url, language);
  tokenValues.registration_url = attendeeUrl(tokenValues.registration_url, language);
  const { template, override } = await loadTemplate({ db, id: 'attendee.approved', now: () => now().getTime() });
  const rendered = renderAttendeeTemplate({ template, override, tokenValues, config, language });
  return {
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    tag: 'attendee.approved',
    source: 'attendee-approval',
    storeRendered: rendered.storeRendered,
    hasLegalFooterHtml: rendered.hasLegalFooterHtml,
    hasLegalFooterText: rendered.hasLegalFooterText,
  };
}

/** Send one round. @returns {Promise<'sent'|'refused'|'unknown'>} */
async function sendRound({ sendEmail, uid, message, round }) {
  const key = `attendee-approved:${uid}`;
  const sent = await sendEmail({ ...message, onceKey: round ? `${key}:resend-${round}` : key }, { reportPreviousFailure: true });
  if (sent?.status === 'sent') return 'sent';
  return sent?.ambiguous || sent?.uncertain ? 'unknown' : 'refused';
}

/** Store how a round went, unless a later round has started. */
async function recordEmail({ db, uid, state, round }) {
  const ref = db.collection(USERS).doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || (snap.data().approvalEmail?.round ?? 0) > round) return;
    tx.update(ref, { approvalEmail: { state, round } });
  });
}

/**
 * Email the attendee that they are approved (ADR 0008 §5). Only when the
 * status moved to approved: a re-pin of a ticket approval or a replay
 * sends nothing, and the onceKey keeps a later re-approval quiet too. An
 * account whose email failed before keeps that result for staff to act on.
 *
 * @returns {Promise<'none'|'sent'|'refused'|'unknown'>} 'none' when there was nothing to send
 */
async function sendAttendeeApproved({ db, sendEmail, getConfig, uid, result, now, log }) {
  if (!sendEmail || result.previousStatus === 'approved' || !result.account) return 'none';
  const earlier = result.account.approvalEmail;
  if (earlier) return earlier.state === 'sent' ? 'none' : earlier.state;
  let state;
  try {
    const message = await approvedEmail({ db, getConfig, account: result.account, now });
    if (!message) return 'none';
    state = await sendRound({ sendEmail, uid, message, round: 0 });
  } catch (err) {
    log.error('approval email failed', err);
    state = 'unknown';
  }
  if (state !== 'sent') await recordEmail({ db, uid, state, round: 0 });
  return state;
}

/**
 * Send a failed approval email again, for staff. The new round is taken in a
 * transaction before the email leaves, so of two presses from the same view
 * one sends. The account says `unknown` until the result is stored, so a call
 * that stops half way stays visible. It stays `unknown` when an earlier round
 * may have arrived and this one is refused: the refusal says nothing about it.
 *
 * @returns {Promise<'nothing'|'confirm'|'cannot-send'|'sent'|'refused'|'unknown'>}
 */
async function resendApprovalEmail({ db, sendEmail, getConfig, uid, seenRound, confirmed, now }) {
  const ref = db.collection(USERS).doc(uid);
  const refusalFor = (account) => {
    const { state, round } = account?.approvalEmail ?? {};
    if (account?.registrationStatus !== 'approved' || !['refused', 'unknown'].includes(state) || round !== seenRound) return 'nothing';
    return state === 'unknown' && !confirmed ? 'confirm' : null;
  };
  // Written before the claim, so a site that cannot send leaves the account as it was.
  const account = (await ref.get()).data();
  const early = refusalFor(account);
  if (early) return early;
  const message = await approvedEmail({ db, getConfig, account, now });
  if (!message) return 'cannot-send';
  const round = seenRound + 1;
  const { refusal, doubt } = await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    const refused = refusalFor(current);
    if (refused) return { refusal: refused };
    tx.update(ref, { approvalEmail: { state: 'unknown', round } });
    return { doubt: current.approvalEmail.state === 'unknown' };
  });
  if (refusal) return refusal;
  const state = await sendRound({ sendEmail, uid, message, round });
  await recordEmail({ db, uid, state: state === 'refused' && doubt ? 'unknown' : state, round });
  return state;
}

/**
 * Registration decisions share the same staff gate, validation and audit.
 *
 * @param {{ action: 'approveUser'|'revokeUser'|'undoApproval',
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
      result = await apply({ db, uid, seen: req.body?.expected, approvalId: req.body?.approvalId, getConfig, now });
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
      let state = 'none';
      if (result.changed) {
        try {
          state = await notify({ db, sendEmail, getConfig, uid, result, now, log });
        } catch (err) {
          // The approval stands, and the screen says what is known of the email.
          log.error(`${action} email failed`, err);
          state = 'unknown';
        }
      }
      body.emailed = state === 'sent';
      body.emailProblem = ['refused', 'unknown'].includes(state) ? state : null;
      if (result.approvalId) body.approvalId = result.approvalId;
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

function createUndoApprovalHandler(deps) {
  return createApprovalHandler({ action: 'undoApproval', apply: applyUndoApproval }, deps);
}

const RESEND_REFUSALS = Object.freeze({
  nothing: 'There is no email to send again. It was sent since this list was read, or the person is not approved now.',
  confirm: 'This email may have arrived. Confirm that you want to send it again.',
  'cannot-send': 'This site cannot send this email now. Contact support for help.',
});

/** @param {{ db: object, auth: object, getConfig: () => Promise<object>, sendEmail: Function, now?: () => Date, log?: object }} deps */
function createResendApprovalEmailHandler({ db, auth, getConfig, sendEmail, now = () => new Date(), log = console }) {
  return async function resendApprovalEmailHandler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!verdict.ok) return sendError(res, verdict.status, verdict.code, verdict.message);
    const uid = readUid(req.body?.uid);
    if (!uid) return badRequest(res, 'uid is required.');
    const { seenRound, confirmed } = req.body;
    if (!Number.isSafeInteger(seenRound) || seenRound < 0) return badRequest(res, 'seenRound: must be the round that the list showed.');
    try {
      const policy = await checkDemoWrites({ db });
      if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);
      const outcome = await resendApprovalEmail({ db, sendEmail, getConfig, uid, seenRound, confirmed: confirmed === true, now });
      if (RESEND_REFUSALS[outcome]) return sendError(res, 409, `resend-${outcome}`, RESEND_REFUSALS[outcome]);
      await logAdminAction({ db, action: 'resendApprovalEmail', docPath: `${USERS}/${uid}`, actor: verdict, now, details: { outcome }, log });
      return res.status(200).json({ outcome });
    } catch (err) {
      log.error('resendApprovalEmail failed', err);
      return internal(res, 'The email may not have been sent. Reload the list to see what is known.');
    }
  };
}

/** Deployable exports: approveUser, revokeUser, resendApprovalEmail. */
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
    const sendEmail = (message, options) => {
      const { createEmailCore } = require('../email/send.cjs');
      const { getEmailProvider } = require('../email/providers/index.cjs');
      return createEmailCore({ db, provider: getEmailProvider({ env: process.env }), getConfig }).send(message, options);
    };
    return { db, auth: getAuth(), getConfig, sendEmail };
  };
  const { defineSecret } = require('firebase-functions/params');
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  // Bound to the functions that send mail.
  const secrets = (SEND_SECRETS_BY_PROVIDER[(process.env.EVENT_EMAIL_PROVIDER || '').trim()] || []).map(defineSecret);

  return {
    approveUser: onRequest({ region, secrets }, withEventCors(async (req, res) => {
      await createApproveUserHandler(buildAdminDeps())(req, res);
    })),
    resendApprovalEmail: onRequest({ region, secrets }, withEventCors(async (req, res) => {
      await createResendApprovalEmailHandler(buildAdminDeps())(req, res);
    })),
    revokeUser: onRequest({ region }, withEventCors(async (req, res) => {
      await createRevokeUserHandler(buildAdminDeps())(req, res);
    })),
    undoApproval: onRequest({ region }, withEventCors(async (req, res) => {
      await createUndoApprovalHandler(buildAdminDeps())(req, res);
    })),
  };
}

module.exports = {
  applyApproveUser,
  applyRevokeUser,
  createApproveUserHandler,
  createRevokeUserHandler,
  createUndoApprovalHandler,
  createResendApprovalEmailHandler,
  requireSeenStatus,
  get handlers() {
    return buildHandlers();
  },
  internals: { readUid, approvedValues, USERS, MAX_UID_LEN },
};
