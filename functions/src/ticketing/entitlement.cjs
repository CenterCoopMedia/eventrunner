'use strict';

/**
 * Entitlement recomputation and the ticket trigger that drives it
 * (issue #32).
 *
 * `packages/shared/src/registration.cjs` owns the VOCABULARY — the four
 * statuses, the transition table (`isValidTransition`), and the
 * `entitled = hasValidTicket || approvalSource == 'admin'` formula
 * (`computeEntitlement`). This module is the ORCHESTRATION: the one place
 * that reads both grant sources for a uid, applies those two functions, and
 * writes `users/{uid}.registrationStatus` / `.approvalSource`.
 *
 * Two properties the spec insists on, and how they are obtained here:
 *
 *   1. **Revocation recomputes over the whole set, never reacts to one
 *      ticket** (§3.4). A user can hold several claimed tickets — a group
 *      order, a replacement, a workshop add-on — so "a ticket became
 *      refunded" is a reason to recompute, not a revocation condition. The
 *      recomputation therefore never looks at the ticket that woke it; it
 *      queries every ticket claimed by the uid.
 *
 *   2. **An explicit admin approval survives every ticket refund** (§3.4).
 *      `approvalSource == 'admin'` makes `entitled` true on its own, so no
 *      ticket change can ever move an admin-approved attendee to `revoked`.
 *      That is enforced by the shared formula, not by a branch here.
 *
 * The trigger is a wake-up, not data (same contract as
 * `users/projection.cjs`): `onTicketWritten` takes only the affected uid(s)
 * from the event and re-reads the live ticket set and account document
 * inside a transaction. Out-of-order and replayed deliveries therefore
 * converge — the last writer is by definition the one that read the newest
 * state — and `retry: true` is safe because a run that computes no change
 * writes nothing.
 */

const { isValidTransition, computeEntitlement } = require('shared/registration');
const { isCommerceOrderId } = require('shared/ticketCommerce');
const {
  internals: { TICKETS },
} = require('./index.cjs');
const { ORDERS, isPaidSeat } = require('./stripeCommerce.cjs');
const { deriveTicketResourceGrant } = require('shared/ticketAccess');
const { readTicketResourcePolicy, internals: { GRANTS } } = require('./resourceGrants.cjs');
const { isDeepStrictEqual } = require('node:util');
const { normalizeEmail } = require('shared/email');

const USERS = 'users';

/** The ticket status that confers entitlement (§3.3 TicketRecord, §3.4). */
const VALID = 'valid';

/**
 * "We do not know yet" (§3.3): a ticket the provider has not fully
 * described, and the bucket every unrecognized provider status normalizes
 * into (`sync.cjs` normalizeTicket).
 */
const UNDECIDED = 'pending_info';

/**
 * The uid(s) whose entitlement one ticket write can have changed.
 *
 * BOTH images matter. A claim that moves (an organizer re-assigning a
 * ticket) or clears (an account deleted, a mis-claim undone) leaves the
 * PREVIOUS holder with one fewer claimed ticket, and nothing else will ever
 * wake a recomputation for them — the ticket no longer names them.
 *
 * @param {{ claimedByUid?: unknown } | null | undefined} before
 * @param {{ claimedByUid?: unknown } | null | undefined} after
 * @returns {string[]} unique, non-empty uids
 */
function affectedUids(before, after) {
  const uids = new Set();
  for (const image of [before, after]) {
    const uid = image?.claimedByUid;
    if (typeof uid === 'string' && uid.length > 0) uids.add(uid);
  }
  return [...uids];
}

/**
 * Whether the account holds a valid ticket that may approve it without staff.
 * A free or complimentary Stripe seat does not: anyone could claim one and read
 * the attendee list. An organizer can accept that with
 * `autoApproveFreeTickets`, which skips this check. One order can mix paid and free seats, so this reads the
 * price of the claimed seat, not the order total. Other providers record no
 * price here, so their valid tickets count, and the admin setting warns about
 * free tickets. A Stripe seat that cannot be read does not count.
 *
 * Reads only, inside the caller's transaction.
 *
 * @param {{ db: object, tx: object, tickets: object[] }} deps current valid set
 * @returns {Promise<boolean>}
 */
async function holdsPaidTicket({ db, tx, tickets }) {
  for (const ticket of tickets) {
    const { orderId, externalId } = ticket;
    if (!isCommerceOrderId(orderId)) return true;
    const order = (await tx.get(db.collection(ORDERS).doc(orderId))).data();
    if (isPaidSeat(order, externalId)) return true;
  }
  return false;
}

/**
 * Recompute one account's registration state from both grant sources,
 * transactionally and idempotently.
 *
 * The algorithm, exactly as §3.4 states it:
 *
 *     hasValidTicket = tickets.where('claimedByUid','==',uid)
 *                             .where('status','==','valid') is non-empty
 *     hasAdminGrant  = users/{uid}.approvalSource == 'admin'
 *     entitled       = hasValidTicket || hasAdminGrant
 *
 * `entitled === false` is the only thing that may move a `ticketed` or
 * `approved` user to `revoked`, and every edge it writes is checked against
 * the shared transition table first, so this module can never invent a
 * transition the table does not have. Three consequences worth naming,
 * because each is a rule read straight off that table:
 *
 *   • `pending` never becomes `revoked` — there is no such edge. An account
 *     that never held a ticket simply stays `pending`.
 *   • Only an `entitlement_lost` revocation can return to `ticketed` when a
 *     valid ticket returns. An explicit or unclassified admin revocation
 *     stays revoked until admin reapproval.
 *   • Auto-approval writes `approvalSource: 'ticket'`, NEVER `'admin'`:
 *     only an explicit organizer decision may survive a refund.
 *
 * Disabling automatic approval returns ticket-derived approvals to `ticketed`
 * for staff review; it does not revoke the ticket or an explicit admin grant.
 *
 * ONE deliberate departure from a literal reading, and it is a narrowing:
 * when the user is not entitled but still holds a `pending_info` ticket, the
 * account is HELD at its current state instead of being revoked.
 * `pending_info` is §3.3's explicit "we do not know yet" bucket (it is also
 * where every unrecognized provider status lands), and a claimed ticket can become
 * `pending_info` later, when a sync can no longer describe it. Revoking on
 * ignorance would strand that holder in a state only an admin could leave
 * (a claim itself needs a `valid` ticket, registration.cjs). Revocation
 * here waits for evidence (`refunded`/`cancelled`, or no claimed ticket at
 * all), never absence of it.
 *
 * @param {{ db: object, uid: string,
 *           now?: () => Date }} deps
 * @returns {Promise<{ uid: string, action: 'updated'|'unchanged'|'held'|'missing',
 *                     registrationStatus: string|null, approvalSource: string|null }>}
 */
async function recomputeEntitlement({ db, uid, env = process.env, now = () => new Date() }) {
  if (typeof uid !== 'string' || uid.length === 0) {
    return { uid: '', action: 'missing', registrationStatus: null, approvalSource: null };
  }

  const userRef = db.collection(USERS).doc(uid);
  const claimed = db.collection(TICKETS).where('claimedByUid', '==', uid);

  return db.runTransaction(async (tx) => {
    // Reads first, all inside the transaction: the account document and the
    // ticket set have to be seen at one consistent instant, or a concurrent
    // claim could be counted by neither this run nor the one it races.
    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) {
      return { uid, action: 'missing', registrationStatus: null, approvalSource: null };
    }
    const features = (await tx.get(db.collection('config').doc('features'))).data();
    const autoApprove = features?.autoApproveTicketHolders === true;
    // The organizer accepted that anyone who claims a free seat can read the attendee list.
    const approveFree = autoApprove && features?.autoApproveFreeTickets === true;
    const tickets = (await tx.get(claimed)).docs.map((ticket) => ticket.data() || {});
    const validTickets = tickets.filter((ticket) => ticket.status === VALID);
    const resourcePolicy = await readTicketResourcePolicy({ db, tx, env });
    const grantRef = db.collection(GRANTS).doc(uid);
    const storedGrant = resourcePolicy ? (await tx.get(grantRef)).data() : null;
    const data = userSnap.data() || {};
    const current = data.registrationStatus ?? null;
    const approvalSource = data.approvalSource ?? null;

    const hasValidTicket = validTickets.length > 0;
    const entitled = computeEntitlement({ hasValidTicket, approvalSource });
    const ticketApproves = autoApprove && hasValidTicket && (approveFree || await holdsPaidTicket({ db, tx, tickets: validTickets }));

    let next = current;
    let nextSource = approvalSource;

    // A ticket remains valid when automatic approval is disabled, or when only
    // a free ticket is left and free tickets need review, but it no longer
    // supplies staff approval. Explicit
    // admin grants remain intact.
    if ((!autoApprove || (hasValidTicket && !ticketApproves)) && approvalSource === 'ticket' &&
        isValidTransition(current, 'ticketed', 'auto_approval_disabled')) {
      next = 'ticketed';
      nextSource = null;
    }

    if (entitled) {
      if (hasValidTicket && data.revocationReason === 'entitlement_lost' &&
          isValidTransition(current, 'ticketed', 'ticket_restored')) next = 'ticketed';
      // A claimed ticket is what makes a pending account `ticketed`; the
      // flag is what may then carry it to `approved` (§3.4 table).
      if (hasValidTicket && isValidTransition(current, 'ticketed', 'ticket_claimed')) {
        next = 'ticketed';
      }
      if (ticketApproves && isValidTransition(next, 'approved', 'auto_approve')) {
        next = 'approved';
        nextSource = 'ticket';
      }
    } else {
      const hasUndecidedTicket = tickets.some((ticket) => ticket.status === UNDECIDED);
      // Binary status remains held for pending information. Granular
      // contributions still settle to the current valid set below.
      if (!hasUndecidedTicket && isValidTransition(current, 'revoked', 'entitlement_lost')) {
        next = 'revoked';
        // The grant that is gone stops being recorded. `approvalSource` says
        // which source GRANTED access (§3.4); with no grant left there is
        // none to name. This can only ever clear a `'ticket'` source —
        // `'admin'` makes `entitled` true, so this branch is unreachable for
        // an admin-approved account.
        nextSource = null;
      }
    }

    const grant = resourcePolicy && deriveTicketResourceGrant({ ...resourcePolicy, tickets, uid,
      registration: { ...data, registrationStatus: next } });
    const grantChanged = resourcePolicy && !isDeepStrictEqual(grant, storedGrant ?? null);
    const userChanged = next !== current || nextSource !== approvalSource;
    if (grantChanged) {
      if (grant === null) tx.delete(grantRef);
      else tx.set(grantRef, grant);
    }
    if (userChanged) tx.set(
      userRef,
      { registrationStatus: next, approvalSource: nextSource,
        revocationReason: next === 'revoked' ? 'entitlement_lost' : null, updatedAt: now() },
      { merge: true },
    );
    const held = !entitled && tickets.some((ticket) => ticket.status === UNDECIDED);
    return { uid, action: userChanged || grantChanged ? 'updated' : held ? 'held' : 'unchanged',
      registrationStatus: next, approvalSource: nextSource,
      ...(resourcePolicy && grant === null ? { grantStatus: 'invalid' } : {}) };
  });
}

/**
 * Core of the `onTicketWritten` trigger, driven directly by tests with a
 * fake db.
 *
 * The event carries only WHO to recompute; every value is re-read inside
 * `recomputeEntitlement`'s transaction. A replayed delivery therefore
 * recomputes the same answer and writes nothing, which is what makes
 * `retry: true` safe.
 *
 * Failures are rethrown, not swallowed: a recomputation that did not happen
 * leaves an account's access wrong, and the retry is the recovery.
 *
 * @param {{ db: object, now?: () => Date,
 *           log?: { error: Function } }} deps
 * @returns {(change: { before?: object|null, after?: object|null }) =>
 *   Promise<{ recomputed: Array<object> }>}
 */
/**
 * Whether this write made a ticket linkable to an account: it is now
 * valid, unclaimed and addressed, and the write changed one of those
 * (a new ticket, a restored one, a corrected address). An unrelated
 * rewrite of an unchanged unclaimed ticket does not look the address up
 * again; sign-in links that ticket.
 */
function becameLinkable(before, after) {
  const linkable = (ticket) => ticket?.status === VALID && !ticket.claimedByUid && normalizeEmail(ticket.email);
  const address = linkable(after);
  return Boolean(address) && linkable(before) !== address;
}

/**
 * `auth` lets a written ticket join the account with its verified address
 * (#1775, registration.cjs `linkTicketsForEmail`). The claim it makes is
 * itself a ticket write, which wakes this trigger again to recompute.
 */
function createOnTicketWritten({ db, auth, env = process.env, now = () => new Date(), log = console, notifyOperator }) {
  return async function onTicketWritten({ before = null, after = null } = {}) {
    if (auth && becameLinkable(before, after)) {
      // Lazy: registration.cjs requires this module.
      const { linkTicketsForEmail } = require('./registration.cjs');
      await linkTicketsForEmail({ db, auth, email: after.email, env, now });
    }
    const uids = affectedUids(before, after);
    const recomputed = [];
    for (const uid of uids) {
      try {
        const result = await recomputeEntitlement({ db, uid, env, now });
        recomputed.push(result);
        const newlyValid = after?.claimedByUid === uid && after?.status === VALID &&
          (before?.claimedByUid !== uid || before?.status !== VALID);
        if (newlyValid && result.registrationStatus === 'ticketed' && notifyOperator) {
          await notifyOperator({ kind: 'approval-required', title: 'A ticket holder is waiting for approval',
            summary: 'Review this account in Attendees.', fields: { uid }, dedupeKey: `approval-required:${uid}`,
            owner: {
              title: 'A ticket holder is waiting for approval',
              paragraphs: [
                'A person with a valid ticket has an account on your event site. Your site asks staff to approve ticket holders.',
                'This person cannot use the pages for approved attendees until somebody approves the account. The ticket stays valid.',
                'Open Attendees, find the person in the Ticketed list and approve the account.',
              ],
              path: '/admin/attendees?status=ticketed',
              linkText: 'Open Attendees',
            } });
        }
      } catch (err) {
        // Name the account before rethrowing: the retry is automatic, but an
        // operator reading logs needs to know whose entitlement is stale.
        log.error(`onTicketWritten: recompute failed for ${uid}`, err);
        throw err;
      }
    }
    return { recomputed };
  };
}

/**
 * The accounts an approval-policy change can move: ticket-derived approvals
 * (back to `ticketed` when the policy turns off) and `ticketed` accounts
 * (to `approved` when it turns on with a paid ticket held, #1779, or with
 * any valid ticket once free tickets are approved too).
 */
const POLICY_SWEEP = [['approvalSource', 'ticket'], ['registrationStatus', 'ticketed']];

/**
 * Policy events are wake-ups only, and a change in either direction wakes
 * the same sweep. Each account re-reads current policy and grants
 * transactionally, so retries, delayed events, and admin decisions made
 * during the sweep cannot overwrite newer authorization state.
 */
function createOnApprovalPolicyWritten({ db, env = process.env, now = () => new Date() }) {
  return async function onApprovalPolicyWritten() {
    for (const [field, value] of POLICY_SWEEP) {
      let cursor = null;
      while (true) {
        let query = db.collection(USERS).where(field, '==', value).orderBy('__name__').limit(100);
        if (cursor !== null) query = query.startAfter(cursor);
        const page = await query.get();
        if (page.empty) break;
        for (const account of page.docs) {
          await recomputeEntitlement({ db, uid: account.id, env, now });
        }
        cursor = page.docs[page.docs.length - 1].id;
      }
    }
  };
}

/** Deployable exports: ticket and approval-policy reconciliation triggers. */
function buildHandlers() {
  const { onDocumentWritten } = require('firebase-functions/v2/firestore');
  const { defineSecret } = require('firebase-functions/params');
  const { notifierSecretNames } = require('../telemetry/systemErrors.cjs').internals;
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  return {
    onApprovalPolicyWritten: onDocumentWritten({
      region,
      retry: true,
      timeoutSeconds: 540,
      document: 'config/features',
    }, async () => {
      const { getDb } = require('../core/firestore.cjs');
      await createOnApprovalPolicyWritten({ db: getDb() })();
    }),
    onTicketWritten: onDocumentWritten({
      region,
      secrets: notifierSecretNames(process.env).map(defineSecret),
      // Same crash-recovery model as the projection triggers: a dropped
      // delivery would leave an account entitled after a refund (or shut out
      // after a claim), and the recomputation is idempotent by construction.
      retry: true,
      document: 'tickets/{externalId}',
    }, async (event) => {
      const { getDb } = require('../core/firestore.cjs');
      const db = getDb();
      const before = event.data?.before;
      const after = event.data?.after;
      // The snapshots are used ONLY to identify the affected accounts — the
      // handler re-reads every value it acts on.
      const { getAuth } = require('firebase-admin/auth');
      const { notifyOperator } = require('../telemetry/systemErrors.cjs').internals.buildNotifyDeps();
      await createOnTicketWritten({ db, auth: getAuth(), notifyOperator })({
        before: before && before.exists ? before.data() : null,
        after: after && after.exists ? after.data() : null,
      });
      // A refund or cancellation also takes the ticket's registration
      // answers out of the planning counts (ADR 0008 §4).
      const { syncAnswerStatus } = require('./ticketAnswers.cjs');
      await syncAnswerStatus({ db, ticketId: event.params.externalId });
    }),
  };
}

module.exports = {
  recomputeEntitlement,
  createOnTicketWritten,
  createOnApprovalPolicyWritten,
  get handlers() {
    return buildHandlers();
  },
  internals: { affectedUids, becameLinkable, holdsPaidTicket, USERS, VALID, UNDECIDED },
};
