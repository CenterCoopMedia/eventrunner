'use strict';

const { contentLanguages } = require('shared/contentLanguages');
const { registrationLanguage, requestLanguage } = require('../email/attendeeLanguage.cjs');

/**
 * Ticketing → registration orchestration (ADR 0001, decision 6).
 *
 * One claim path for self-service, staff and automatic claims:
 *   • `ticketingVerifyOrder` — the attendee's self-service claim ("I have
 *     order 1234"). The reference implementation's `verifyEventbriteOrder`
 *     lived here and rejected any order belonging to a different event;
 *     that rule survives, expressed once against `provider.externalEventId`
 *     (§3.3).
 *   • `createUserFromTicket` — the organizer's path: turn a ticket nobody
 *     has claimed into an account, then claim it for that account.
 *   • Automatic links (`linkTicketsForAccount`) — the one link rule
 *     (#1775): every valid, unclaimed ticket joins the account whose
 *     verified email is the ticket's email, whatever its provider or
 *     price. It runs at verified sign-in, when an account record is
 *     created, and when a ticket is written. Payment decides approval
 *     (entitlement.cjs `holdsPaidTicket`), never linking.
 *
 * Provider-specific behavior stays in the adapters: this module never
 * parses a provider payload, only the normalized TicketRecord shape.
 */

const { isCommerceOrderId } = require('shared/ticketCommerce');
const { normalizeEmail } = require('shared/email');
const { checkDemoWrites, checkAccountsOpen, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { sendError, methodNotAllowed, unauthorized, forbidden } = require('../core/errors.cjs');
const {
  internals: { TICKETS, safeDocId },
} = require('./index.cjs');
const { upsertTickets } = require('./sync.cjs');
const { createManualProvider } = require('./providers/manual.cjs');
const { recomputeEntitlement } = require('./entitlement.cjs');
const { ANSWERS, HOLDS, heldAnswers, holderAnswers } = require('./ticketAnswers.cjs');
const { ORDERS } = require('./stripeCommerce.cjs');

const USERS = 'users';

/** Longest order number this endpoint will look up. */
const MAX_ORDER_NUMBER_LEN = 128;

/**
 * Advance `users/{uid}` for a freshly claimed ticket (§3.4).
 *
 * `pending → ticketed` on a claim; `ticketed → approved` only when
 * `config/features.autoApproveTicketHolders` is on, and then with
 * `approvalSource: 'ticket'` — never `'admin'`, because only an explicit
 * organizer decision may survive a later refund (§3.4).
 *
 * Every edge is checked against the shared transition table so the server
 * and the frontend cannot disagree about what the state machine allows.
 *
 * @param {{ db: object, uid: string,
 *           now?: () => Date }} deps
 * @returns {Promise<{ registrationStatus: string|null, changed: boolean }>}
 */
async function applyTicketClaimToUser({ db, uid, env = process.env, now = () => new Date() }) {
  const result = await recomputeEntitlement({ db, uid, env, now });
  return { registrationStatus: result.registrationStatus, changed: result.action === 'updated' };
}

/**
 * Claim one ticket for one uid, atomically.
 *
 * Refusals are values, not exceptions: a ticket already claimed by
 * somebody else is an ordinary outcome of a mistyped order number, not an
 * error condition.
 *
 * @param {{ db: object, externalId: string, uid: string, email?: string|null,
 *           automatic?: boolean, now?: () => Date }} deps
 * @returns {Promise<{ claimed: boolean, reason?: string }>}
 */
async function claimTicket({ db, externalId, uid, email = null, language, automatic = false, now = () => new Date() }) {
  const id = safeDocId(externalId);
  if (!id) return { claimed: false, reason: 'invalid_id' };
  const ref = db.collection(TICKETS).doc(id);
  const wanted = normalizeEmail(email) || null;

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { claimed: false, reason: 'not_found' };
    const data = snap.data() || {};
    if (data.claimedByUid && data.claimedByUid !== uid) return { claimed: false, reason: 'claimed_by_other' };
    // The address is the identity link between a ticket and an account,
    // so a claim for a different address is refused even when the caller
    // knows the order number.
    if (wanted && normalizeEmail(data.email) !== wanted) {
      return { claimed: false, reason: 'email_mismatch' };
    }
    // Refunded, cancelled, and not-yet-described tickets stay in the
    // collection so a sync can record them. A claim is what marks the
    // account ticketed and, when the flag is on, approved. Only a valid
    // ticket may do that (issues #358, #359, #360).
    if (data.status !== 'valid') return { claimed: false, reason: 'not_valid' };
    const userRef = db.collection(USERS).doc(uid);
    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) return { claimed: false, reason: 'account_missing' };
    if (data.claimedByUid === uid) return { claimed: false, reason: 'already_mine' };
    if (automatic) {
      const policy = await checkDemoWrites({ db, transaction: tx });
      throwIfDemoPolicyUnavailable(policy);
      if (!policy.ok) return { claimed: false, reason: policy.code };
    }
    // ADR 0008 §5: answers given at checkout wait on the order's seat until
    // this attendee claims; they then belong to the account. Every read
    // comes before any write, as a Firestore transaction requires.
    let move = null;
    let purchaserLanguage;
    if (isCommerceOrderId(data.orderId)) {
      const orderRef = db.collection(ORDERS).doc(data.orderId);
      const answersRef = db.collection(ANSWERS).doc(id);
      const [orderSnap, answersSnap] = await tx.getAll(orderRef, answersRef);
      const order = orderSnap.exists ? orderSnap.data() : null;
      if (order?.purchaserUid === uid && ['en', 'es'].includes(order.registrationLanguage)) {
        purchaserLanguage = order.registrationLanguage;
      }
      const seats = Array.isArray(order?.seats) ? order.seats : [];
      const seat = seats.find((entry) => entry?.externalId === id);
      if (seat && seat.answers && typeof seat.answers === 'object') {
        move = { order, orderRef, answersRef, seats, seat, recordExists: answersSnap.exists };
      }
    }
    // ADR 0008 §7: answers from the registration import, or from staff
    // (#1776), wait in a hold. Staff start from the checkout answers, so a
    // hold is the newer copy and wins over the seat.
    const holdRef = db.collection(HOLDS).doc(id);
    const heldAnswersRef = db.collection(ANSWERS).doc(id);
    const [holdSnap, heldAnswersSnap] = await tx.getAll(holdRef, heldAnswersRef);
    // A hold never carries the directory answer, so it sets no profile visibility.
    const hold = holdSnap.exists
      ? { holdRef, answersRef: heldAnswersRef, data: heldAnswers(holdSnap.data(), data), recordExists: heldAnswersSnap.exists } : null;
    const event = language === 'es' && !purchaserLanguage && !userSnap.data()?.registrationLanguage
      ? (await tx.get(db.collection('config').doc('event'))).data() : null;
    const selected = purchaserLanguage || (language !== undefined ? registrationLanguage(event, language) : null);
    const at = now();
    tx.set(ref, { claimedByUid: uid, claimedAt: at, updatedAt: at }, { merge: true });
    if (selected && !userSnap.data()?.registrationLanguage) tx.update(userRef, { registrationLanguage: selected });
    if (move) {
      const { order, seat } = move;
      // An answer record already there is the attendee's own later answer; it wins.
      if (!move.recordExists && !hold?.data) {
        // Privacy and consent require the holder's own authenticated answer.
        const answers = holderAnswers(seat.answers);
        const ids = Object.keys(answers);
        tx.create(move.answersRef, {
          ticketId: id, uid, answers,
          formRevision: order.registrationFormRevision ?? null,
          questions: (Array.isArray(order.registrationQuestions) ? order.registrationQuestions : [])
            .filter((question) => ids.includes(question?.id)),
          ticketStatus: data.status, updatedAt: at, updatedBy: 'checkout',
        });
      }
      // Sensitive answers stay on the order only until the claim.
      tx.update(move.orderRef, {
        seats: move.seats.map((entry) => {
          if (entry !== seat) return entry;
          const { answers: _moved, ...rest } = entry;
          return rest;
        }),
      });
    }
    if (hold) {
      // An answer record already there is the attendee's own; it wins.
      if (!hold.recordExists && hold.data) {
        tx.create(hold.answersRef, {
          ticketId: id, uid, answers: hold.data.answers, formRevision: hold.data.formRevision ?? null,
          questions: Array.isArray(hold.data.questions) ? hold.data.questions : [],
          // Staff can hold the ticket they answered for, so `updatedBy` does not show that the holder was asked.
          holderAsked: [],
          ticketStatus: data.status, updatedAt: at, updatedBy: hold.data.updatedBy ?? 'import',
        });
      }
      tx.delete(hold.holdRef);
    }
    return { claimed: true };
  });
}

/**
 * Claim a set of tickets for a uid and advance the account's registration
 * state once, at the end (§3.4 recomputes over the whole set, never per
 * ticket).
 *
 * @param {{ db: object, uid: string, email?: string|null, externalIds: string[],
 *           automatic?: boolean, now?: () => Date }} deps
 */
async function claimTicketsForUser({ db, uid, email = null, externalIds, language, automatic = false, env = process.env, now = () => new Date() }) {
  const claimed = [];
  const refused = [];
  for (const externalId of Array.isArray(externalIds) ? externalIds : []) {
    const result = await claimTicket({ db, externalId, uid, email, language, automatic, now });
    if (result.claimed) claimed.push(externalId);
    else refused.push({ externalId, reason: result.reason });
  }
  const state = claimed.length > 0
    ? await applyTicketClaimToUser({ db, uid, env, now })
    : { registrationStatus: null, changed: false };
  return { claimed, refused, ...state };
}

/**
 * The one link rule (#1775): every valid ticket nobody has claimed whose
 * email is this account's VERIFIED address joins the account, for every
 * provider and price. The caller proves the address is verified; the claim
 * transaction re-checks the email, the status and the account record.
 * A ticket whose address has no account stays unlinked until that person
 * signs in. Read-only historical demos link nothing.
 *
 * @param {{ db: object, uid: string, email: string, env?: object, now?: () => Date }} deps
 */
async function linkTicketsForAccount({ db, uid, email, env = process.env, now = () => new Date() }) {
  const address = normalizeEmail(email);
  const none = { claimed: [], refused: [], registrationStatus: null, changed: false };
  if (!uid || !address) return none;
  const tickets = await db.collection(TICKETS).where('email', '==', address).get();
  const externalIds = tickets.docs.filter((doc) => {
    const ticket = doc.data() || {};
    return ticket.status === 'valid' && !ticket.claimedByUid;
  }).map((doc) => doc.id);
  return claimTicketsForUser({ db, uid, email: address, externalIds, automatic: true, env, now });
}

/**
 * The link rule for a ticket written without a signed-in holder (checkout
 * completion, sync, import, staff correction): find the account for the
 * address and link only when that account's email is verified and the
 * account is enabled. No account means no link; sign-in links later.
 *
 * @param {{ db: object, auth: object, email: string, env?: object,
 *           now?: () => Date }} deps
 */
async function linkTicketsForEmail({ db, auth, email, env = process.env, now = () => new Date() }) {
  const { verifiedAccountForEmail } = require('../core/auth.cjs');
  const account = await verifiedAccountForEmail({ auth, email });
  return account ? linkTicketsForAccount({ db, uid: account.uid, email: account.email, env, now }) : null;
}

/**
 * Keep the language of a new account's first sign-in as `signInLanguage`
 * (issue #2801), so its emails use it also when the person never saves the
 * profile form. `lang` is the language in the address of that page; empty or
 * not offered means the site's own language, which is stored too, so a later
 * sign-in cannot replace it.
 *
 * It is not `registrationLanguage`: that is the language a person used in a
 * checkout, an answer or the profile form, and it always comes first
 * (attendeeLanguage).
 */
async function keepSignInLanguage({ db, decoded, lang }) {
  if (typeof lang !== 'string') return;
  const event = (await db.collection('config').doc('event').get()).data();
  if (contentLanguages(event).available.length < 2) return;
  const ref = db.collection(USERS).doc(decoded.uid);
  // The auth trigger seeds the account a moment after a first sign-in.
  if (!(await ref.get()).exists) {
    const { createSignedInAccount } = require('../speakers/accountLink.cjs');
    await createSignedInAccount({ db, decoded });
  }
  await db.runTransaction(async (tx) => {
    const account = (await tx.get(ref)).data();
    // The account trigger can have claimed a waiting ticket before this.
    if (!['pending', 'ticketed'].includes(account?.registrationStatus) || account.signInLanguage) return;
    const policy = await checkDemoWrites({ db, transaction: tx });
    throwIfDemoPolicyUnavailable(policy);
    if (policy.ok) tx.update(ref, { signInLanguage: requestLanguage(event, lang) });
  });
}

/**
 * What a verified sign-in links: the account's speaker record (#1778) and
 * its tickets (#1775). `speakerId` is the record the account holds, so the
 * speaker pages open without waiting for the account listener.
 */
function createClaimOwnTicketsHandler({ db, auth, env = process.env, log = console }) {
  const { verifyAuthToken } = require('../core/auth.cjs');
  const { linkSpeakerAtSignIn } = require('../speakers/accountLink.cjs');
  return async function ticketingClaimOwnTickets(req, res) {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const decoded = await verifyAuthToken({ auth }, req);
    if (!decoded?.uid) return unauthorized(res);
    const email = normalizeEmail(decoded.email);
    if (!email || decoded.email_verified !== true) return forbidden(res, 'Verify your email address before claiming a ticket.');

    try {
      // First: a ticket that waits can approve the account at once.
      await keepSignInLanguage({ db, decoded, lang: req.body?.lang })
        .catch((err) => log.error('The language of a new account was not stored.', { code: err?.code || 'internal' }));
      const { speakerId } = await linkSpeakerAtSignIn({ db, decoded });
      await linkTicketsForAccount({ db, uid: decoded.uid, email, env });
      return res.status(200).json({ ok: true, speakerId });
    } catch (err) {
      log.error('Automatic account linking is unavailable.', { code: err?.code || 'internal' });
      return sendError(res, 503, 'unavailable', 'Account linking is temporarily unavailable. Try signing in again later.');
    }
  };
}

/**
 * Read an order from the provider for a self-service claim.
 *
 * `lookupByOrderNumber` is the optional, purpose-built call (§3.3) — the
 * manual adapter implements it as an exact match against imported rows.
 * Providers without it fall back to `fetchOrder`, whose result also
 * carries the event id the wrong-event rule needs.
 *
 * @returns {Promise<{ tickets: object[] } | { rejected: string }>}
 */
async function lookupOrder({ db, provider, orderNumber, email }) {
  if (typeof provider.lookupByOrderNumber === 'function') {
    let tickets = await provider.lookupByOrderNumber(orderNumber, email);
    // A site that began to sell tickets keeps the ones imported before.
    if (!tickets?.length && provider.name === 'stripe') tickets = await createManualProvider({ db }).lookupByOrderNumber(orderNumber);
    if (!Array.isArray(tickets) || tickets.length === 0) return { rejected: 'not_found' };
    return { tickets };
  }
  const order = await provider.fetchOrder(orderNumber);
  if (!order) return { rejected: 'not_found' };
  // The reference implementation's one durable rule: an order for another
  // event is not a ticket to this one, however valid it looks (§3.3).
  if (provider.externalEventId && order.externalEventId !== provider.externalEventId) {
    return { rejected: 'wrong_event' };
  }
  if (!Array.isArray(order.tickets) || order.tickets.length === 0) return { rejected: 'not_found' };
  return { tickets: order.tickets };
}

/**
 * `ticketingVerifyOrder` — attendee self-service claim.
 *
 * Requires a signed-in caller with a VERIFIED email: the address is what
 * binds a ticket to an account, so an unverified one would let anybody
 * claim a stranger's ticket by typing their address at sign-up.
 *
 * Every failure — unknown order, another event's order, a ticket
 * belonging to a different address or held by another account — returns
 * the SAME 404. An endpoint that distinguished them would answer "does
 * order 1234 exist" and "whose address is on it" for any signed-in
 * caller. A valid ticket already held by the verified caller is a success.
 *
 * @param {{ db: object, provider: object, auth: object,
 *           now?: () => Date, log?: object }} deps
 */
function createTicketingVerifyOrderHandler({ db, provider, auth, now = () => new Date(), log = console }) {
  const { verifyAuthToken } = require('../core/auth.cjs');
  const notFound = { error: { code: 'not-found', message: 'No ticket matches that order number.' } };

  return async function ticketingVerifyOrder(req, res) {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST');
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'Use POST.' } });
      return;
    }
    const decoded = await verifyAuthToken({ auth }, req);
    if (!decoded?.uid) {
      res.status(401).json({ error: { code: 'unauthorized', message: 'Authentication required.' } });
      return;
    }
    const email = normalizeEmail(decoded.email);
    if (!email || decoded.email_verified !== true) {
      res.status(403).json({
        error: { code: 'forbidden', message: 'Verify your email address before claiming a ticket.' },
      });
      return;
    }

    const orderNumber = typeof req.body?.orderNumber === 'string' ? req.body.orderNumber.trim() : '';
    if (!orderNumber || orderNumber.length > MAX_ORDER_NUMBER_LEN) {
      res.status(400).json({ error: { code: 'bad-request', message: 'orderNumber is required.' } });
      return;
    }
    // The lookup stores the provider's tickets.
    const open = await checkAccountsOpen({ db });
    if (!open.ok) return sendError(res, open.status, open.code, open.message);

    // Reject before spending shared external-provider credentials.
    if (provider.name !== 'manual') {
      try {
        const { acquireLookupBudget } = require('./lookupBudget.cjs');
        const budget = await acquireLookupBudget({ db, uid: decoded.uid, now });
        if (!budget.allowed) {
          res.set('Retry-After', String(budget.retryAfter));
          res.status(429).json({ error: { code: 'resource-exhausted', message: 'Too many ticket lookups. Try again later.' } });
          return;
        }
      } catch (err) {
        log.error('ticketing: lookup budget unavailable', err);
        res.status(503).json({ error: { code: 'unavailable', message: 'Ticket lookup is temporarily unavailable. Try again later.' } });
        return;
      }
    }

    let found = null;
    try {
      found = await lookupOrder({ db, provider, orderNumber, email });
    } catch (err) {
      log.error('ticketing: order lookup failed', err);
      res.status(502).json({
        error: { code: 'provider-error', message: 'The ticketing provider could not be reached. Try again later.' },
      });
      return;
    }
    if (found.rejected) {
      res.status(404).json(notFound);
      return;
    }

    // Persist what an external provider returned before claiming it: the
    // claim writes `tickets/{externalId}`, so the document has to exist.
    // A manual lookup already read that document. Writing the snapshot
    // back can restore a refund that a CSV import stored after the read.
    if (provider.name !== 'manual' && !provider.ownsTicketPersistence) {
      const { blocked } = await upsertTickets({ db, tickets: found.tickets, providerName: provider.name, now, log, respectDemoPolicy: true });
      if (blocked) {
        const policy = await checkDemoWrites({ db, people: true });
        return sendError(res, policy.status ?? 503, policy.code ?? 'unavailable', policy.message ?? 'Ticket lookup is temporarily unavailable. Try again later.');
      }
    }

    const mine = found.tickets
      .filter((t) => normalizeEmail(t?.email) === email)
      .filter((t) => t?.status === 'valid')
      .map((t) => t.externalId);
    if (mine.length === 0) {
      res.status(404).json(notFound);
      return;
    }

    const result = await claimTicketsForUser({
      db, uid: decoded.uid, email, externalIds: mine, language: req.body?.lang, now,
    });
    if (result.claimed.length === 0 && !result.refused.some(({ reason }) => reason === 'already_mine')) {
      res.status(404).json(notFound);
      return;
    }
    res.status(200).json({
      ok: true,
      claimed: result.claimed.length,
      registrationStatus: result.registrationStatus,
    });
  };
}

/**
 * `createUserFromTicket` — organizer path. Creates (or reuses) the account
 * for a ticket's email address and claims the ticket for it.
 *
 * `users/{uid}` is seeded through the SAME call the auth onCreate trigger
 * makes (users/lifecycle.cjs `createAccount`), so the two paths cannot
 * produce different accounts and whichever runs second is a no-op.
 *
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           now?: () => Date, log?: object }} deps
 */
function createCreateUserFromTicketHandler({ db, auth, getConfig, now = () => new Date(), log = console }) {
  const { requireAdmin } = require('../core/auth.cjs');
  const { createAccount } = require('../users/lifecycle.cjs');

  return async function createUserFromTicket(req, res) {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST');
      res.status(405).json({ error: { code: 'method-not-allowed', message: 'Use POST.' } });
      return;
    }
    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!verdict.ok) {
      res.status(verdict.status).json({ error: { code: verdict.code, message: verdict.message } });
      return;
    }

    const externalId = safeDocId(req.body?.externalId);
    if (!externalId) {
      res.status(400).json({ error: { code: 'bad-request', message: 'externalId is required.' } });
      return;
    }

    // Staff authorization does not override the historical account policy.
    const policy = await checkDemoWrites({ db, people: true });
    if (!policy.ok) return sendError(res, policy.status, policy.code, policy.message);

    const snap = await db.collection(TICKETS).doc(externalId).get();
    if (!snap.exists) {
      res.status(404).json({ error: { code: 'not-found', message: 'No such ticket.' } });
      return;
    }
    const ticket = snap.data() || {};
    if (ticket.claimedByUid) {
      res.status(200).json({ ok: true, uid: ticket.claimedByUid, created: false, alreadyClaimed: true });
      return;
    }
    if (ticket.status !== 'valid') {
      res.status(409).json({
        error: { code: 'conflict', message: 'Only a valid ticket can be claimed.' },
      });
      return;
    }
    const email = normalizeEmail(ticket.email);
    if (!email) {
      res.status(422).json({
        error: { code: 'unprocessable', message: 'That ticket carries no email address.' },
      });
      return;
    }

    let user = null;
    let created = false;
    try {
      user = await auth.getUserByEmail(email);
    } catch {
      // Not found (or an unusable record): create the account. A failure
      // here is a real error and propagates below.
      user = await auth.createUser({
        email,
        displayName: [ticket.firstName, ticket.lastName].filter(Boolean).join(' ') || undefined,
      });
      created = true;
    }

    // When the auth trigger got there first, this is a no-op.
    await createAccount({ db, authUser: { uid: user.uid, email, displayName: user.displayName || null }, now: now() });

    const result = await claimTicketsForUser({
      db, uid: user.uid, email, externalIds: [externalId], now,
    });
    if (result.claimed.length === 0) {
      // The status check above is not the claim. A sync can refund the
      // ticket after this request creates the account and before the
      // claim transaction commits. Remove only an account this request
      // just created. An account that already existed stays.
      if (created && result.refused[0]?.reason === 'not_valid') {
        try {
          await db.collection(USERS).doc(user.uid).delete();
        } catch (err) {
          log.warn(`ticketing: could not remove the unclaimed account ${user.uid}`, err);
        }
        try {
          await auth.deleteUser(user.uid);
        } catch (err) {
          log.warn(`ticketing: could not remove the unclaimed sign-in ${user.uid}`, err);
        }
      }
      log.warn(`ticketing: could not claim ${externalId} for ${user.uid}: ${result.refused[0]?.reason}`);
      res.status(409).json({
        error: { code: 'conflict', message: 'That ticket could not be claimed for this account.' },
      });
      return;
    }
    res.status(200).json({
      ok: true,
      uid: user.uid,
      created,
      registrationStatus: result.registrationStatus,
    });
  };
}

/** Deployable claim endpoints. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const { ticketingSecretNames } = require('./providers/index.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const secrets = ticketingSecretNames(process.env).map(defineSecret);

  const { withEventCors } = require('../core/http.cjs');

  return {
    ticketingClaimOwnTickets: onRequest({ region }, withEventCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      await createClaimOwnTicketsHandler({ db: getDb(), auth: getAuth() })(req, res);
    })),
    ticketingVerifyOrder: onRequest({ region, secrets }, withEventCors(async (req, res) => {
      const { buildTicketingDeps } = require('./index.cjs');
      await createTicketingVerifyOrderHandler(buildTicketingDeps())(req, res);
    })),
    createUserFromTicket: onRequest({ region, secrets }, withEventCors(async (req, res) => {
      const { buildTicketingDeps } = require('./index.cjs');
      const { db, getConfig, auth } = buildTicketingDeps();
      await createCreateUserFromTicketHandler({ db, getConfig, auth })(req, res);
    })),
  };
}

module.exports = {
  createClaimOwnTicketsHandler,
  createTicketingVerifyOrderHandler,
  createCreateUserFromTicketHandler,
  claimTicket,
  claimTicketsForUser,
  linkTicketsForAccount,
  linkTicketsForEmail,
  applyTicketClaimToUser,
  get handlers() {
    return buildHandlers();
  },
  internals: { lookupOrder, MAX_ORDER_NUMBER_LEN, USERS },
};
