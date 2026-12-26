'use strict';

/**
 * saveTicketAnswers: one attendee's answers to the registration questions
 * (ADR 0008 §4), stored privately in `ticket_answers/{ticketId}` (one per
 * ticket, so each attendee on a group order answers for themselves).
 *
 * Who may save: the account that holds the ticket (`claimedByUid`), until
 * registration closes, or staff at any time. The answers are checked with
 * shared/registrationForm against the form revision the attendee answered;
 * a form changed since then is refused (409), so an answer is never stored
 * against questions the attendee did not see.
 *
 * Staff may also answer for a valid ticket nobody has claimed (#1776). Those
 * answers wait in HOLDS under the holder's email, without the directory and
 * photo questions, and the claim moves them to the holder's record.
 *
 * The record carries `uid` so firestore.rules can let the holder read their
 * own answers, and so deleteAttendee removes them with the account
 * (users/records.cjs PER_ACCOUNT_STORES). Answers never reach users_public.
 * `holderAsked` lists the photo and directory questions that were on the form
 * when the holder saved, so the page can ask one they have not seen.
 *
 * An event with no ticketing provider (`none`) has no tickets, so the
 * attendee sends `{ account: true }` and the answers are stored under
 * `ticket_answers/account-{uid}` with `ticketId: null`. Only then.
 *
 * A directory answer that is new, changed or in `reanswered` sets the
 * account's `profileVisibility`. The page sends every saved answer again, so
 * any other one sets nothing: the person may have changed the setting on the
 * profile page since, and the record takes that setting. `public` is stored as
 * chosen before config/features.publicAttendeeProfiles was turned off, because
 * users/projection.cjs then shows the profile to attendees only.
 */

const { createHash } = require('node:crypto');
const { BOOTSTRAP_UNAVAILABLE, BootstrapUnavailableError, loadBootstrap, resolveAdminTier, verifyAuthToken } = require('../core/auth.cjs');
const { normalizeEmail } = require('shared/email');
const { sendError, badRequest, methodNotAllowed, internal } = require('../core/errors.cjs');
const { isValidDocId, logAdminAction } = require('../cms/store.cjs');
const { HOLDER_QUESTIONS, checkAnswers, formForOthers, holderAskedIn, holderQuestionsOn, readRegistrationForm, savedAnswerRecord } = require('shared/registrationForm');
const { registrationAnswersClosed } = require('shared/config/lifecycle');
const { isCommerceOrderId } = require('shared/ticketCommerce');
const { isValidProfileVisibility } = require('shared/profile');
const { registrationLanguage, requestLanguage } = require('../email/attendeeLanguage.cjs');

const ANSWERS = 'ticket_answers';
// Answers from the registration import, and answers staff enter for a ticket
// nobody has claimed (#1776), wait here, server-only, until the ticket is
// claimed (ADR 0008 §7); claimTicket moves them to ANSWERS.
const HOLDS = 'ticket_answer_holds';

// These choices require a response from the authenticated ticket holder.
function holderAnswers(answers) {
  return Object.fromEntries(Object.entries(answers).filter(([key]) => !HOLDER_QUESTIONS.includes(key)));
}

/** A hold staff entered names the holder's email. After a new email it is another person's, so it counts for nothing. */
function heldAnswers(hold, ticket) {
  if (!hold?.answers || typeof hold.answers !== 'object') return null;
  return hold.holderEmail === undefined || hold.holderEmail === normalizeEmail(ticket?.email) ? hold : null;
}

const MAX_BODY_BYTES = 32 * 1024;
// A form asks at most 10 custom questions plus the standard ones, so a longer list is malformed.
const MAX_REANSWERED = 20;
const CLOSED_MESSAGE = 'Registration has closed, so these answers can no longer be changed. Contact the organizers.';

function refuse(status, code, message) {
  const err = new Error(code);
  err.conflict = { status, code, message };
  throw err;
}

function refuseChangedAnswers() {
  refuse(409, 'answers-changed', 'Your saved answers changed. Reload the page to review them before saving again.');
}

async function callerOf({ auth, db, getConfig }, req) {
  const decoded = await verifyAuthToken({ auth }, req);
  if (!decoded?.uid) return { ok: false, status: 401, code: 'unauthorized', message: 'Sign in to answer the registration questions.' };
  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  let staff = false;
  if (email && decoded.email_verified === true) {
    try {
      staff = resolveAdminTier(await loadBootstrap({ db, getConfig }), email) !== null;
    } catch (err) {
      if (err instanceof BootstrapUnavailableError) return { ...BOOTSTRAP_UNAVAILABLE };
      throw err;
    }
  }
  return { ok: true, uid: decoded.uid, email, staff };
}

/** Answers for an event with no tickets live under the account, not a ticket. */
const ACCOUNT_PREFIX = 'account-';

/** What the answers belong to when they are saved against a ticket. */
function ticketTarget(db, caller, ticketId) {
  return {
    recordId: ticketId,
    // `hold: true` keeps the answers in HOLDS, for a ticket nobody has claimed.
    async load(tx) {
      const ticketSnap = await tx.get(db.collection('tickets').doc(ticketId));
      const ticket = ticketSnap.exists ? ticketSnap.data() : null;
      // Same answer for a missing ticket and someone else's.
      if (!caller.staff && (!ticket || ticket.claimedByUid !== caller.uid)) refuse(403, 'forbidden', 'You can answer only for a ticket you hold.');
      if (!ticket) refuse(404, 'not-found', 'No such ticket.');
      if (ticket.status !== 'valid') refuse(409, 'ticket-not-valid', 'This ticket is not valid, so it takes no answers.');
      // Only staff get here for an unclaimed ticket. Their answers wait in a
      // hold and join the account that claims the ticket.
      if (typeof ticket.claimedByUid !== 'string' || !ticket.claimedByUid) {
        const [holdSnap, orderSnap] = await Promise.all([
          tx.get(db.collection(HOLDS).doc(ticketId)),
          isCommerceOrderId(ticket.orderId) ? tx.get(db.collection('ticket_orders').doc(ticket.orderId)) : null,
        ]);
        const order = orderSnap?.exists ? orderSnap.data() : null;
        const seat = order?.seats?.find((entry) => entry?.externalId === ticketId);
        const held = heldAnswers(holdSnap.exists ? holdSnap.data() : null, ticket);
        return {
          uid: null, hold: true, fields: { ticketId, ticketStatus: ticket.status, holderEmail: normalizeEmail(ticket.email) },
          previous: held ?? (seat?.answers ? { answers: holderAnswers(seat.answers), questions: order.registrationQuestions } : null),
        };
      }
      // Kept in step with the ticket by syncAnswerStatus.
      return { uid: ticket.claimedByUid, email: ticket.email, fields: { ticketId, ticketStatus: ticket.status } };
    },
  };
}

/** What the answers belong to when the event has no tickets: the caller's own account. */
function accountTarget(caller) {
  return {
    recordId: `${ACCOUNT_PREFIX}${caller.uid}`,
    // No ticket can be refunded, so the record always counts as valid.
    async load() { return { uid: caller.uid, email: caller.email, fields: { ticketId: null, account: true, ticketStatus: 'valid' } }; },
  };
}

/** Check the answers against the current form and store them for `target`. One body for both kinds of record. */
function saveAnswers({ db, config, caller, at, target, answers, formRevision, language, closed, request, expectedAnswerRevision, reanswered = [] }) {
  const formRef = db.collection('config').doc('registration_form');
  return db.runTransaction(async (tx) => {
    const owner = await target.load(tx);
    const answersRef = db.collection(owner.hold ? HOLDS : ANSWERS).doc(target.recordId);
    const [previousSnap, formSnap] = await Promise.all([tx.get(answersRef), tx.get(formRef)]);
    const previous = owner.hold ? owner.previous : previousSnap.data();
    // A missing record and an existing record from before versioned saves
    // have distinct baselines. Unkeyed saves also advance the revision.
    const revision = previousSnap.exists ? (previousSnap.data()?.answerRevision ?? 0) : null;
    if (request && previous?.answerRequest?.id === request.id) {
      if ((previous.uid ?? null) !== owner.uid || previous.ticketId !== owner.fields.ticketId || previous.answerRequest.hash !== request.hash) {
        refuseChangedAnswers();
      }
      return { answers: previous.answers, answerRevision: revision, replay: true };
    }
    if (closed) refuse(409, 'registration-closed', CLOSED_MESSAGE);
    if ((request && revision !== expectedAnswerRevision) || revision === Number.MAX_SAFE_INTEGER) refuseChangedAnswers();
    const asked = readRegistrationForm(formSnap.exists ? formSnap.data() : null);
    const byHolder = owner.uid === caller.uid;
    const form = byHolder ? asked : formForOthers(asked);
    if (form.revision !== formRevision) refuse(409, 'form-changed', 'The registration questions changed. Reload the page to see the current questions; your answers are still on the page.');
    if (!byHolder && HOLDER_QUESTIONS.some((id) => Object.hasOwn(answers ?? {}, id) && answers[id] !== previous?.answers?.[id])) {
      refuse(400, 'bad-request', 'Only the ticket holder can answer the directory and photo questions. They can do so after they claim the ticket.');
    }
    const checked = checkAnswers(byHolder ? answers : holderAnswers(answers ?? {}), form);
    if (!checked.ok) refuse(400, 'bad-request', Object.entries(checked.errors).map(([id, message]) => `answers.${id}: ${message}`).join('; '));
    const locale = owner.uid === caller.uid ? registrationLanguage(config?.event, language) : null;
    const userRef = owner.uid ? db.collection('users').doc(owner.uid) : null;
    const user = userRef ? (await tx.get(userRef)).data() : null;
    const recordedLocale = user?.registrationLanguage ?? (user ? locale : null);
    const answerRevision = (revision ?? 0) + 1;
    // The questions as the attendee saw them, so a later change to the form
    // never misreads these answers. An answer the attendee did not change
    // keeps the question it was given under, even if staff have reworded
    // that question since, and an answer to a removed question stays. The
    // words are kept in the language the page showed them in.
    const earlierAsked = holderAskedIn(previous, owner);
    const currentWording = byHolder && Object.hasOwn(checked.answers, 'photoConsent') && !earlierAsked.includes('photoConsent')
      ? [...reanswered, 'photoConsent'] : reanswered;
    const stored = savedAnswerRecord(form, previous, checked.answers, currentWording, requestLanguage(config?.event, language));
    const { directoryListing } = checked.answers;
    const directoryChosen = directoryListing !== previous?.answers?.directoryListing || reanswered.includes('directoryListing');
    if (directoryListing === 'public' && directoryChosen && config?.features?.publicAttendeeProfiles !== true) {
      refuse(400, 'bad-request', 'answers.directoryListing: Public listing is unavailable. Choose another option.');
    }
    // After savedAnswerRecord: the setting was not chosen under this form's words, so the earlier ones stay.
    if (directoryListing && !directoryChosen && isValidProfileVisibility(user?.profileVisibility)) stored.answers.directoryListing = user.profileVisibility;
    const holderAsked = byHolder ? holderQuestionsOn(form) : earlierAsked;
    tx.set(answersRef, {
      ...owner.fields, ...(owner.uid ? { uid: owner.uid, holderAsked } : {}), answers: stored.answers, formRevision, answerRevision,
      ...(request ? { answerRequest: request } : {}),
      questions: stored.questions,
      ...(recordedLocale ? { registrationLanguage: recordedLocale } : {}),
      updatedAt: at, updatedBy: caller.email || caller.uid,
    });
    const profile = {};
    if (user && directoryListing && directoryChosen) profile.profileVisibility = directoryListing;
    if (user && locale && !user.registrationLanguage) profile.registrationLanguage = locale;
    if (Object.keys(profile).length > 0) tx.set(userRef, { ...profile, updatedAt: at }, { merge: true });
    // The stored answers, as a replay of this save returns them.
    return { answers: stored.answers, answerRevision, store: owner.hold ? HOLDS : ANSWERS };
  });
}

function createSaveTicketAnswersHandler({ db, auth, getConfig, providerName = null, now = Date.now, log = console }) {
  return async function saveTicketAnswers(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    if (Buffer.byteLength(JSON.stringify(req.body ?? {})) > MAX_BODY_BYTES) return sendError(res, 413, 'payload-too-large', 'The answers are too long.');
    const { ticketId, answers, formRevision, account, lang, requestId, expectedAnswerRevision, reanswered = [] } = req.body || {};
    const forAccount = account === true;
    if (forAccount && ticketId !== undefined) return badRequest(res, 'Send either ticketId or account, not both.');
    if (!forAccount && !isValidDocId(ticketId)) return badRequest(res, 'ticketId: required');
    if (!Number.isSafeInteger(formRevision) || formRevision < 0) return badRequest(res, 'formRevision: the form revision you answered is required.');
    // Consent questions the attendee answered again on their new wording (#1520).
    if (!Array.isArray(reanswered) || reanswered.length > MAX_REANSWERED || reanswered.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id))) {
      return badRequest(res, 'reanswered: list the question ids you answered again.');
    }
    const keyed = requestId !== undefined || expectedAnswerRevision !== undefined;
    if (keyed && (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(requestId)
      || (expectedAnswerRevision !== null && (!Number.isSafeInteger(expectedAnswerRevision) || expectedAnswerRevision < 0)))) {
      return badRequest(res, 'requestId and expectedAnswerRevision: both are required for a replayable save.');
    }
    // With tickets on sale, answers belong to a ticket so each attendee on a
    // group order answers for themselves.
    if (forAccount && providerName !== 'none') {
      return sendError(res, 409, 'account-answers-unavailable', 'This event uses tickets, so the answers are saved with your ticket.');
    }
    const caller = await callerOf({ auth, db, getConfig }, req);
    if (!caller.ok) return sendError(res, caller.status, caller.code, caller.message);
    const config = await getConfig();
    const at = new Date(now());
    // The account form always answers for the caller's own account, so a
    // staff member there is an attendee like any other, closing time included.
    // Staff are exempt only when they correct an attendee's ticket answers.
    const closed = (forAccount || !caller.staff) && registrationAnswersClosed(config?.event, at);
    if (closed && !keyed) return sendError(res, 409, 'registration-closed', CLOSED_MESSAGE);
    const target = forAccount ? accountTarget(caller) : ticketTarget(db, caller, ticketId);
    const request = keyed ? {
      id: requestId,
      hash: createHash('sha256').update(JSON.stringify([caller.uid, expectedAnswerRevision, formRevision, answers, lang, ...(reanswered.length ? [reanswered] : [])])).digest('hex'),
    } : null;
    let saved;
    try {
      saved = await saveAnswers({ db, config, caller, at, target, answers, formRevision, language: lang, closed, request, expectedAnswerRevision, reanswered });
    } catch (err) {
      if (err?.conflict) return sendError(res, err.conflict.status, err.conflict.code, err.conflict.message);
      log.error('saveTicketAnswers failed', err);
      return internal(res, 'Your answers could not be saved. They are still on the page; try again.');
    }
    if (caller.staff && !forAccount && !saved.replay) {
      await logAdminAction({ db, action: 'saveTicketAnswers', docPath: `${saved.store}/${ticketId}`, actor: { uid: caller.uid, email: caller.email }, now, log });
    }
    const result = { answers: saved.answers, formRevision, ...(keyed ? { answerRevision: saved.answerRevision } : {}) };
    if (forAccount) return res.status(200).json({ account: true, ticketId: null, ...result });
    return res.status(200).json({ ticketId, ...result });
  };
}

/**
 * Keep an answer record's `ticketStatus` in step with its ticket, so a
 * refunded or cancelled ticket drops out of the planning counts while its
 * answers stay on record. Run from onTicketWritten (ticketing/
 * entitlement.cjs). Idempotent: it re-reads both records and writes only a
 * change. A deleted ticket reads as cancelled.
 */
async function syncAnswerStatus({ db, ticketId }) {
  if (!isValidDocId(ticketId)) return { changed: false };
  return db.runTransaction(async (tx) => {
    const answersRef = db.collection(ANSWERS).doc(ticketId);
    const [ticketSnap, answersSnap] = await Promise.all([tx.get(db.collection('tickets').doc(ticketId)), tx.get(answersRef)]);
    if (!answersSnap.exists) return { changed: false };
    // Account answers (an event with no tickets) have no ticket to follow.
    // Told by the record's own field, not the id: a CSV import may give a
    // real ticket an id that starts with "account-".
    if (answersSnap.data().account === true) return { changed: false };
    const status = ticketSnap.exists && typeof ticketSnap.data().status === 'string' ? ticketSnap.data().status : 'cancelled';
    if (answersSnap.data().ticketStatus === status) return { changed: false };
    tx.update(answersRef, { ticketStatus: status });
    return { changed: true };
  });
}

function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { applyCors, eventAllowedOrigins } = require('../core/http.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  return {
    saveTicketAnswers: onRequest({ region }, async (req, res) => {
      if (applyCors(req, res, { allowedOrigins: eventAllowedOrigins(process.env), methods: ['POST'] })) return;
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const { getEventConfig } = require('../core/config.cjs');
      const db = getDb();
      const providerName = (process.env.EVENT_TICKETING_PROVIDER || '').trim();
      await createSaveTicketAnswersHandler({ db, auth: getAuth(), getConfig: () => getEventConfig({ db }), providerName })(req, res);
    }),
  };
}

module.exports = { ANSWERS, HOLDS, heldAnswers, holderAnswers, createSaveTicketAnswersHandler, syncAnswerStatus, get handlers() { return buildHandlers(); } };
