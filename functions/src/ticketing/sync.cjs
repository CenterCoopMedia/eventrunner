'use strict';

const { TICKET_TERMINAL_STATUSES } = require('shared/ticketCommerce');
const { normalizeTicketClassId } = require('shared/ticketAccess');
const { isBareEmailAddress, normalizeEmail } = require('shared/email');
const { randomUUID } = require('node:crypto');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { millis } = require('./stripeCommerce.cjs');

/**
 * The sync queue and the ticket upsert (ADR 0001, decision 7).
 *
 * `ticket_sync_queue` is the ONLY queue in the system (§10 question 9, and
 * CONTRIBUTING.md says so). It exists for one reason: the ticketing
 * provider's own read APIs are eventually consistent, so an order that a
 * webhook announces is frequently not yet readable — `fetchOrder()` comes
 * back with `complete: false` and placeholder attendees. The reference
 * implementation skipped those attendees and dropped the order silently;
 * here the row stays until it succeeds, and exhausting the attempt cap
 * pages an operator.
 *
 * Crash safety, in order:
 *   1. LEASE FIRST. The attempt counter and the next `readyAt` are written
 *      BEFORE `fetchOrder()` is called. A container that dies mid-fetch
 *      therefore resumes with the attempt spent — a poison order cannot
 *      spin forever — and a concurrent drain sees a row that is not ready.
 *   2. The queue row is deleted only AFTER the tickets are upserted. A
 *      crash between the two replays the upsert, which is idempotent
 *      (`tickets/{externalId}` is keyed by the provider's own dedup key).
 *   3. An exhausted row is never deleted. It is the forensic record of the
 *      order that could not be read, and the operator alert points at it.
 */

const {
  internals: { TICKETS, SYNC_QUEUE, QUEUE_PENDING, QUEUE_EXHAUSTED, TICKET_STATUSES, safeDocId },
} = require('./index.cjs');

/** Attempt cap before an operator is paged. */
const MAX_ATTEMPTS = 6;

/** Exponential backoff, anchored on the 2-minute drain interval (§3.3). */
const BASE_BACKOFF_MS = 2 * 60 * 1000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;

/** Rows one drain touches. Bounded so a backlog cannot exceed the run's timeout. */
const DRAIN_LIMIT = 25;
const QUEUE_LEASE_MS = 5 * 60 * 1000;
const PAYMENT_RECHECK_LIMIT = 48;

/** Pages one manual full sync will walk before it reports itself truncated. */
const MAX_SYNC_PAGES = 50;

/**
 * Time after which a full sync starts no new page, and the Stripe
 * provider starts no new order. `ticketingSync` runs for at most 540
 * seconds. The 2 minutes left give the last page or order time to
 * finish. The run then answers with what it did.
 */
const SYNC_TIME_BUDGET_MS = 7 * 60 * 1000;
const SYNC_TIMEOUT_SECONDS = 540;

/**
 * Longest resume cursor a request may send. The cursor is the provider's
 * own page token (Eventbrite continuation, Stripe order id), opaque here.
 */
const MAX_CURSOR_LENGTH = 1024;

/**
 * Why the site takes no ticket now, or null. A Stripe order keeps its refunds
 * and disputes up to date after the site deleted its attendee accounts, and
 * brings back no ticket (stripeReconcile.cjs), so only a provider whose
 * tickets this file writes is refused then.
 */
async function refusalCode(db, { transaction, people = false } = {}) {
  const policy = await checkDemoWrites({ db, transaction, people });
  throwIfDemoPolicyUnavailable(policy);
  return policy.ok ? null : policy.code;
}

const writesAllowed = async (db, transaction) => (await refusalCode(db, { transaction })) === null;

/** @param {number} attempts 1-based @returns {number} ms */
function backoffMsFor(attempts) {
  const n = Math.max(1, Number.isFinite(attempts) ? attempts : 1);
  return Math.min(BASE_BACKOFF_MS * 2 ** (n - 1), MAX_BACKOFF_MS);
}

/**
 * Normalize one provider TicketRecord into the `tickets/{externalId}`
 * shape (§3.3, §4.2). Returns null for a record with no usable dedup key —
 * a ticket we cannot key is a ticket we cannot upsert idempotently, and
 * writing it under a generated id would create the duplicate class this
 * collection exists to remove.
 *
 * An unrecognized `status` becomes `pending_info` rather than being
 * dropped: `pending_info` is exactly the "we do not know yet" bucket
 * (§3.3), and it confers no entitlement (§3.4 counts only `valid`), so the
 * conservative mapping is also the safe one.
 *
 * @param {object} record @param {string} providerName @param {string|null} eventId trusted provider scope
 * @returns {object|null}
 */
function normalizeTicket(record, providerName, eventId = null) {
  const externalId = safeDocId(record?.externalId);
  if (!externalId) return null;
  const email = normalizeEmail(record?.email);
  const quantity = Number.isInteger(record?.quantity) && record.quantity > 0 ? record.quantity : 1;
  const status = TICKET_STATUSES.includes(record?.status) ? record.status : 'pending_info';
  const str = (v) => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : null);
  return {
    externalId,
    orderId: str(record?.orderId),
    email: email || null,
    firstName: str(record?.firstName),
    lastName: str(record?.lastName),
    ticketClass: str(record?.ticketClass),
    ticketClassId: normalizeTicketClassId(record?.ticketClassId),
    eventId: normalizeTicketClassId(record?.eventId ?? eventId),
    quantity,
    purchasedAt: str(record?.purchasedAt),
    status,
    provider: providerName,
    raw: record?.raw && typeof record.raw === 'object' ? record.raw : null,
  };
}

/** The file names another person than the account that claimed this ticket. The email links the two. */
const namesAnotherPerson = (current, ticket) => Boolean(current.claimedByUid) && normalizeEmail(current.email) !== ticket.email;

/**
 * Why a file leaves a stored ticket unchanged, or null: another provider owns
 * the ticket, or an account claimed it under another email. A new email would
 * leave the ticket with the first person and keep the second one out (#2820).
 * A cancelled or refunded status is stored whatever the email says, so that
 * access still ends, and the ticket keeps the person who claimed it.
 */
function importRefusal(current, ticket) {
  if (current.provider && current.provider !== ticket.provider) return 'other-provider';
  return namesAnotherPerson(current, ticket) && !TICKET_TERMINAL_STATUSES.includes(ticket.status) ? 'claimed' : null;
}

function ticketForUpdate(current, ticket, unmappedCsvFields, fromFile = false) {
  const updated = { ...ticket };
  // A provider snapshot cannot distinguish a transfer from an account email change.
  // Keep the claimed identity and apply financial status and ticket class updates.
  if (!fromFile && ticket.provider === 'eventbrite' && isBareEmailAddress(normalizeEmail(current.email))
      && namesAnotherPerson(current, ticket)) {
    for (const field of ['email', 'firstName', 'lastName', 'raw']) updated[field] = current[field] ?? null;
  }
  if (fromFile && namesAnotherPerson(current, ticket)) {
    for (const field of ['email', 'firstName', 'lastName']) updated[field] = current[field] ?? null;
  }
  // A ticket without an event ID is of this event: a spreadsheet site gets the ID when it connects Stripe.
  const sameScope = current.provider === ticket.provider && (current.eventId ?? ticket.eventId) === ticket.eventId;
  if (sameScope) {
    for (const field of unmappedCsvFields) {
      if (field === 'status' && !TICKET_STATUSES.includes(current.status)) continue;
      if (Object.hasOwn(current, field)) updated[field] = current[field];
    }
  }
  if (TICKET_TERMINAL_STATUSES.includes(current.status) && !TICKET_TERMINAL_STATUSES.includes(updated.status)) {
    updated.status = current.status;
  }
  return updated;
}

/**
 * Upsert one ticket. Idempotent by construction and claim-preserving: the
 * claim fields (`claimedByUid`, `claimedAt`, `claimPromptSentAt`) are
 * initialized only when the document is created, so a re-sync of an
 * already-claimed ticket can never unclaim it. `createdAt` survives for
 * the same reason.
 *
 * The read and the write are one transaction so that a concurrent claim
 * (registration.cjs) either happens entirely before or entirely after this
 * write — Firestore aborts and re-runs the loser.
 *
 * Provider snapshots have no ordering metadata. Once a refund or
 * cancellation is stored, a later-arriving valid or pending snapshot
 * cannot restore access or hold ticket-derived revocation. Check inside
 * the transaction so a racing terminal write also survives a retry.
 *
 * `fromFile` (CSV import only) leaves a ticket that importRefusal names
 * untouched and answers `conflict` with the stored ticket.
 *
 * @param {{ db: object, ticket: object, now?: () => Date, respectDemoPolicy?: boolean, unmappedCsvFields?: string[],
 *           fromFile?: boolean }} deps
 * @returns {Promise<{ action: 'created'|'updated', ticket: object } | { action: 'conflict', current: object } |
 *                   { action: 'blocked' }>}
 */
async function upsertTicket({ db, ticket, now = () => new Date(), respectDemoPolicy = false, unmappedCsvFields = [], fromFile = false }) {
  const ref = db.collection(TICKETS).doc(ticket.externalId);
  return db.runTransaction(async (tx) => {
    if (respectDemoPolicy && await refusalCode(db, { transaction: tx, people: true })) return { action: 'blocked' };
    const snap = await tx.get(ref);
    return writeTicket({ tx, snap, ticket, at: now(), unmappedCsvFields, fromFile });
  });
}

function writeTicket({ tx, snap, ticket, at, unmappedCsvFields, fromFile = false }) {
  if (!snap.exists) {
    tx.set(snap.ref, {
      ...ticket,
      claimedByUid: null,
      claimedAt: null,
      claimPromptSentAt: null,
      createdAt: at,
      updatedAt: at,
    });
    return { action: 'created', ticket };
  }
  const current = snap.data();
  if (fromFile && importRefusal(current, ticket)) return { action: 'conflict', current };
  const updated = ticketForUpdate(current, ticket, unmappedCsvFields, fromFile);
  tx.set(snap.ref, { ...updated, updatedAt: at }, { merge: true });
  return { action: 'updated', ticket: updated };
}

/**
 * Upsert a provider's ticket list. Unkeyable records are counted and
 * skipped, never guessed at.
 *
 * @param {{ db: object, tickets: object[], providerName: string, eventId?: string|null,
 *           now?: () => Date, log?: Pick<Console,'warn'> }} deps
 * @returns {Promise<{ created: number, updated: number, skipped: number }>}
 */
async function upsertTickets({ db, tickets, providerName, eventId = null, now = () => new Date(), log = console, respectDemoPolicy = false }) {
  let created = 0;
  let updated = 0;
  let skipped = 0;
  for (const record of Array.isArray(tickets) ? tickets : []) {
    const normalized = normalizeTicket(record, providerName, eventId);
    if (!normalized) {
      skipped += 1;
      log.warn('ticketing: skipped a ticket with no usable externalId');
      continue;
    }
    const { action } = await upsertTicket({ db, ticket: normalized, now, respectDemoPolicy });
    if (action === 'blocked') return { created, updated, skipped, blocked: true };
    if (action === 'created') created += 1;
    else updated += 1;
  }
  return { created, updated, skipped };
}


/** Take the lease transactionally, then fence every completion by token and generation. */
async function leaseQueueRow({ db, ref, providerName, now }) {
  const token = randomUUID();
  return db.runTransaction(async (tx) => {
    if (!await writesAllowed(db, tx)) return null;
    const snap = await tx.get(ref);
    const row = snap.data();
    const at = now();
    if (!snap.exists || row.status !== QUEUE_PENDING ||
        (row.provider && row.provider !== providerName) ||
        millis(row.readyAt) > at.getTime() || millis(row.leaseExpiresAt) > at.getTime()) return null;
    const attempts = (Number.isInteger(row.attempts) ? row.attempts : 0) + 1;
    tx.set(ref, {
      leaseId: token, leaseExpiresAt: new Date(at.getTime() + QUEUE_LEASE_MS),
      attempts, readyAt: new Date(at.getTime() + backoffMsFor(attempts)), lastAttemptAt: at, updatedAt: at,
    }, { merge: true });
    return { ...row, attempts, leaseId: token, generation: row.generation || 0 };
  });
}

async function finishQueueRow({ db, ref, lease, remove = false, patch = {}, now }) {
  return db.runTransaction(async (tx) => {
    if (!await writesAllowed(db, tx)) return false;
    const snap = await tx.get(ref);
    const row = snap.data();
    if (!snap.exists || row.leaseId !== lease.leaseId) return false;
    if ((row.generation || 0) !== lease.generation) {
      // A delivery accepted while we were reading is still durable work.
      const attemptsPatch = remove || patch.status === QUEUE_EXHAUSTED ? { attempts: 0, paymentChecks: 0 }
        : Number.isInteger(patch.attempts) && patch.attempts < row.attempts ? { attempts: patch.attempts } : {};
      tx.set(ref, { leaseId: null, leaseExpiresAt: null, readyAt: now(), ...attemptsPatch }, { merge: true });
      return false;
    }
    if (remove) tx.delete(ref);
    else tx.set(ref, { ...patch, leaseId: null, leaseExpiresAt: null }, { merge: true });
    return true;
  });
}

/** What happened, what it means and what to do, for the Owners. An unlisted code is a payment that does not match its order. */
const ORDER_WORDS = {
  'payment-disputed': [
    'A buyer disputed a ticket payment with their bank.',
    'The site did not cancel any tickets because of the dispute.',
    'Answer the dispute in the Stripe Dashboard. Then open the order and decide if its tickets stay valid.',
  ],
  'refund-allocation-required': [
    'Stripe refunded part of a ticket order, and the site does not know which tickets the refund is for.',
    'The site did not cancel any tickets because of this refund.',
    'Open the order and record which tickets the refund is for, or keep every ticket valid.',
  ],
  'refund-needs-attention': [
    'A refund for a ticket order did not finish.',
    'The buyer may not have the money yet.',
    'Open the order to see the refund. Then finish the refund in the Stripe Dashboard.',
  ],
  'checkout-outcome-unknown': [
    'The site could not tell if a buyer paid for a ticket order.',
    'The seats in this order stay reserved, so nobody else can buy them.',
    'Look for the payment in the Stripe Dashboard. If the buyer did not pay, open the order and release the held seats.',
  ],
  'payment-after-capacity-release': [
    'A buyer paid for a ticket order after the site released its seats.',
    'The buyer paid but has no tickets.',
    'Open the order, then refund the payment in the Stripe Dashboard. The buyer can then place a new order.',
  ],
  'stripe-connection-ended': [
    'Stripe no longer accepts the connection to your site, so the site cannot check the payment for a ticket order.',
    'The buyer may have paid. Attendees cannot buy paid tickets until Stripe is connected again.',
    'Look for the payment in the Stripe Dashboard before you change the order. Then connect Stripe again on the Ticketing page.',
  ],
};
const UNMATCHED_ORDER_WORDS = [
  'The payment for a ticket order does not match the order on your site.',
  'The buyer may have paid and may not have tickets yet.',
  'Open the order and compare it with the payment in the Stripe Dashboard before you change a ticket. If you cannot see why they differ, select Report a problem in the admin panel.',
];

async function notifySyncException({ notifyOperator, orderId, code, message, log }) {
  if (typeof notifyOperator !== 'function') return;
  try {
    await notifyOperator({ kind: 'ticket-order', title: `Ticket order ${orderId} needs attention`, summary: message,
      fields: { orderId, code }, dedupeKey: `ticketing-exception:${orderId}:${code}`,
      owner: {
        title: 'A ticket order needs your attention',
        paragraphs: Object.hasOwn(ORDER_WORDS, code) ? ORDER_WORDS[code] : UNMATCHED_ORDER_WORDS,
        path: `/admin/ticketing?order=${encodeURIComponent(orderId)}`,
        linkText: 'Open the order',
      } });
  } catch { log.warn('ticketing: operator notification unavailable'); }
}

/**
 * Drain the sync queue once. Scheduled every 2 minutes (§3.3 step 3).
 *
 * @param {{ db: object, provider: object,
 *           notifyOperator?: (e: object) => Promise<object>,
 *           now?: () => Date, limit?: number, log?: Pick<Console,'warn'|'error'> }} deps
 * @returns {Promise<{ scanned: number, completed: number, retried: number,
 *                     exhausted: number, skipped: number }>}
 */
async function drainTicketSyncQueue({
  db,
  provider,
  notifyOperator,
  now = () => new Date(),
  limit = DRAIN_LIMIT,
  log = console,
}) {
  const summary = { scanned: 0, completed: 0, retried: 0, exhausted: 0, skipped: 0 };
  if (await refusalCode(db, { people: !provider.ownsTicketPersistence })) return summary;
  const nowMs = now().getTime();
  // `status == pending` ordered by readyAt: the ready rows are a prefix of
  // that ordering, so an over-read plus an in-memory cutoff is exact, and
  // it keeps the query to one composite index (firestore.indexes.json).
  const snap = await db.collection(SYNC_QUEUE)
    .where('status', '==', QUEUE_PENDING)
    .orderBy('readyAt')
    .limit(limit)
    .get();

  for (const doc of snap.docs) {
    const row = doc.data() || {};
    const readyAtMs = millis(row.readyAt);
    // An unparseable readyAt is treated as ready: a row that cannot be
    // scheduled must still be worked, not stranded.
    if (Number.isFinite(readyAtMs) && readyAtMs > nowMs) continue;

    const orderId = safeDocId(doc.id);
    if (!orderId) {
      summary.skipped += 1;
      continue;
    }
    const lease = await leaseQueueRow({ db, ref: doc.ref, providerName: provider.name, now });
    if (!lease) continue;
    summary.scanned += 1;
    const { attempts } = lease;

    const exhaust = async (reason, cappedAttempts = attempts) => {
      const at = now();
      const marked = await finishQueueRow({ db, ref: doc.ref, lease, now, patch: {
        status: QUEUE_EXHAUSTED, attempts: cappedAttempts, exhaustedAt: at, lastError: reason, updatedAt: at,
      } });
      if (marked && typeof notifyOperator === 'function') {
        // The fenced write owns exhaustion. Alerting never mutates the row.
        try {
          await notifyOperator({ kind: 'error', title: `ticket sync gave up on order ${orderId}`,
            summary: `${cappedAttempts} attempts failed to reconcile this order (${reason}). Review ${SYNC_QUEUE}/${orderId}.`,
            fields: { orderId, attempts: String(cappedAttempts), reason }, dedupeKey: `ticket-sync-exhausted:${orderId}` });
        } catch { log.warn('ticketing: operator notification unavailable'); }
      }
      if (marked) summary.exhausted += 1;
    };
    if (attempts > MAX_ATTEMPTS) {
      await exhaust('previous attempt ended before completion', MAX_ATTEMPTS);
      continue;
    }

    let order = null;
    try {
      order = await provider.fetchOrder(orderId);
    } catch (err) {
      const reason = `fetchOrder failed: ${String(err?.message || err)}`;
      log.warn(`ticketing: ${reason}`);
      if (attempts >= MAX_ATTEMPTS) {
        await exhaust(reason);
      } else {
        await finishQueueRow({ db, ref: doc.ref, lease, now });
        summary.retried += 1;
      }
      continue;
    }
    if (!await writesAllowed(db)) return summary;

    // Wrong-event orders are not our work and must not occupy the queue.
    // Same rule as the webhook's wrong-event branch (§3.3): one configured
    // event id, compared in one place per surface.
    if (provider.externalEventId && order?.externalEventId &&
        order.externalEventId !== provider.externalEventId) {
      log.warn(`ticketing: dropped order ${orderId} for a different event`);
      await finishQueueRow({ db, ref: doc.ref, lease, now, remove: true });
      summary.skipped += 1;
      continue;
    }

    if (order?.retryWithoutAttempt === true || order?.paymentPending === true) {
      const paymentChecks = (Number.isInteger(lease.paymentChecks) ? lease.paymentChecks : 0) +
        (order.paymentPending === true ? 1 : 0);
      if (paymentChecks > PAYMENT_RECHECK_LIMIT) {
        await exhaust('payment remained unconfirmed; inventory is still reserved', Math.max(0, attempts - 1));
      } else {
        await finishQueueRow({ db, ref: doc.ref, lease, now, patch: {
          attempts: Math.max(0, attempts - 1), paymentChecks,
          readyAt: order.nextReconciliationAt || new Date(now().getTime() + BASE_BACKOFF_MS),
        } });
        summary.retried += 1;
      }
      continue;
    }
    if (order?.complete !== true) {
      // The provider says the attendee data is not populated yet — the
      // exact case the queue exists for. The backoff is already written.
      if (attempts >= MAX_ATTEMPTS) {
        await exhaust('order never became complete');
      } else {
        await finishQueueRow({ db, ref: doc.ref, lease, now });
        summary.retried += 1;
      }
      continue;
    }

    if (!provider.ownsTicketPersistence) {
      const upserted = await upsertTickets({ db, tickets: order.tickets, providerName: provider.name, eventId: provider.externalEventId, now, log, respectDemoPolicy: true });
      if (upserted.blocked) return summary;
    }
    // Only now: the row is the only durable record that this order still
    // needs work.
    await finishQueueRow({ db, ref: doc.ref, lease, now, remove: true });
    if (!await writesAllowed(db)) return summary;
    if (order.exception) await notifySyncException({ notifyOperator, orderId,
      code: order.exception.code, message: order.exception.message, log });
    summary.completed += 1;
  }

  return summary;
}

/**
 * Manual/admin-triggered full sync. Walks
 * `listTickets()` and upserts every page. Deliberately NOT a queue write:
 * the queue is for orders a webhook announced before the provider could
 * serve them; a full sync reads what the provider already has.
 *
 * Bounded by MAX_SYNC_PAGES so a provider that returns a non-terminating
 * page cursor cannot spin the function until its timeout, and by
 * SYNC_TIME_BUDGET_MS so a long walk answers before the function limit.
 *
 * A run that stops early returns `nextCursor`, the provider page token of
 * the first page it did not finish. The next request sends it back as
 * `cursor`. The cursor is never stored: ticket_sync_queue stays the only
 * record of work for a later run (§10 question 9).
 *
 * Each ticket is its own idempotent transaction, so a run that stops
 * part way leaves no ticket half written, and a retried page writes the
 * same values again. Counts are per ticket and per run.
 *
 * A provider that commits while it lists (Stripe) also gets the deadline
 * as `shouldStop`. It can stop inside a page (`stoppedEarly`), and on an
 * error it reports what it committed (`partialProgress`), so neither case
 * loses counts or restarts the page from its start.
 *
 * @param {{ db: object, provider: object, since?: string, cursor?: string,
 *           now?: () => Date, log?: object }} deps
 */
async function runFullSync({ db, provider, since, cursor, now = () => new Date(), log = console }) {
  const totals = { created: 0, updated: 0, skipped: 0, pages: 0, truncated: false, nextCursor: null };
  const startedAt = now().getTime();
  const shouldStop = () => now().getTime() - startedAt >= SYNC_TIME_BUDGET_MS;
  let pageToken = cursor || undefined;
  const people = !provider.ownsTicketPersistence;
  let refused;
  // True while the provider lists. A listing that fails has written
  // nothing, unless the provider commits while it lists.
  let listing = false;
  try {
    for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
      if (page > 0 && shouldStop()) {
        log.warn(`ticketing: full sync stopped at its time budget after ${totals.pages} pages`);
        return { ...totals, truncated: true, stoppedReason: 'time-limit', nextCursor: pageToken };
      }
      refused = await refusalCode(db, { people });
      if (refused) return { ...totals, skippedReason: refused };
      listing = true;
      const result = await provider.listTickets({ since, pageToken, shouldStop });
      listing = false;
      refused = await refusalCode(db, { people });
      if (refused) return { ...totals, skippedReason: refused };
      if (provider.ownsTicketPersistence) {
        // The provider committed these tickets itself while it listed them.
        totals.updated += result?.tickets?.length || 0;
      } else {
        for (const record of Array.isArray(result?.tickets) ? result.tickets : []) {
          const counts = await upsertTickets({ db, tickets: [record], providerName: provider.name, eventId: provider.externalEventId, now, log, respectDemoPolicy: true });
          totals.created += counts.created;
          totals.updated += counts.updated;
          totals.skipped += counts.skipped;
          if (counts.blocked) return { ...totals, skippedReason: await refusalCode(db, { people }) };
        }
      }
      totals.pages += 1;
      pageToken = result?.nextPageToken || null;
      if (result?.stoppedEarly && pageToken) {
        log.warn(`ticketing: full sync stopped at its time budget inside page ${totals.pages}`);
        return { ...totals, truncated: true, stoppedReason: 'time-limit', nextCursor: pageToken };
      }
      if (!pageToken) return totals;
    }
  } catch (err) {
    // A token the provider refuses cannot be retried: the caller says so.
    if (err?.code === 'invalid-page-token' && pageToken) throw err;
    // The provider committed part of the page before it failed. Count it,
    // and resume at the order that failed, not at the start of the page.
    const partial = err?.partialProgress;
    if (partial) {
      totals.updated += Array.isArray(partial.tickets) ? partial.tickets.length : 0;
      if (partial.nextPageToken) pageToken = partial.nextPageToken;
    }
    // Nothing counted and nothing to resume: the caller answers 502. It
    // says no tickets changed only when that is known.
    if (!pageToken && totals.created + totals.updated + totals.skipped === 0) {
      const nothingSaved = partial ? partial.outcomeKnown === true : listing && !provider.ownsTicketPersistence;
      throw Object.assign(new Error('The full sync failed before it saved a ticket it could count.', { cause: err }), { nothingSaved });
    }
    // Otherwise the run stopped part way. The cursor points at the page
    // or order that failed, so the next run retries it (a Stripe order
    // that was still reconciling, a rate limit, a failed write).
    log.error('ticketing: full sync stopped on an error', err);
    return { ...totals, truncated: true, stoppedReason: 'provider-error', nextCursor: pageToken || null };
  }
  log.warn(`ticketing: full sync stopped after ${MAX_SYNC_PAGES} pages`);
  return { ...totals, truncated: true, stoppedReason: 'page-limit', nextCursor: pageToken };
}

/** The resume cursor from a request: absent, a usable string, or refused. */
function readCursor(value) {
  if (value === undefined || value === null) return { ok: true, cursor: undefined };
  if (typeof value !== 'string') return { ok: false };
  const cursor = value.trim();
  // eslint-disable-next-line no-control-regex -- control characters are the thing refused
  if (!cursor || cursor.length > MAX_CURSOR_LENGTH || /[\u0000-\u001f\u007f]/.test(cursor)) return { ok: false };
  return { ok: true, cursor };
}

const BAD_CURSOR_MESSAGE = 'The sync cannot continue from this point. Start the sync again from the beginning.';
const NOTHING_SAVED_MESSAGE = 'The ticketing provider could not be read. No tickets changed. Try again in a few minutes.';
// A failed write, or a provider that commits while it lists, can leave
// tickets saved that the run could not count. Each write is idempotent.
const UNKNOWN_OUTCOME_MESSAGE = 'The sync stopped on an error. Some tickets may be saved. Run the sync again. It does not make duplicate tickets.';

/**
 * Admin-gated HTTP handler for `ticketingSync`.
 *
 * @param {{ db: object, provider: object, auth: object,
 *           getConfig: () => Promise<object>, now?: () => Date }} deps
 */
function createTicketingSyncHandler({ db, provider, auth, getConfig, now, log = console }) {
  const { requireAdmin } = require('../core/auth.cjs');
  return async function ticketingSync(req, res) {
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
    const since = typeof req.body?.since === 'string' && req.body.since.trim()
      ? req.body.since.trim()
      : undefined;
    const { ok: cursorOk, cursor } = readCursor(req.body?.cursor);
    if (!cursorOk) {
      res.status(400).json({ error: { code: 'bad-cursor', message: BAD_CURSOR_MESSAGE } });
      return;
    }
    try {
      const totals = await runFullSync({ db, provider, since, cursor, now, log });
      res.status(200).json({ ok: true, ...totals });
    } catch (err) {
      if (err?.code === 'invalid-page-token') {
        res.status(400).json({ error: { code: 'bad-cursor', message: BAD_CURSOR_MESSAGE } });
        return;
      }
      log.error('ticketing: full sync failed', err);
      res.status(502).json({
        error: {
          code: 'provider-error',
          message: err?.nothingSaved === true ? NOTHING_SAVED_MESSAGE : UNKNOWN_OUTCOME_MESSAGE,
        },
      });
    }
  };
}

/**
 * Deployable exports: ticketingSync, processTicketSyncQueue.
 *
 * The scheduled drain follows cleanupExpiredAuthChallenges's conventions
 * (auth/otp.cjs): onSchedule, region from EVENT_FIREBASE_REGION, and every
 * dependency required inside the callback so deploy analysis never touches
 * firebase-admin.
 */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { onSchedule } = require('firebase-functions/v2/scheduler');
  const { defineSecret } = require('firebase-functions/params');
  const { ticketingSecretNames } = require('./providers/index.cjs');

  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const secretNames = new Set(ticketingSecretNames(process.env));
  // Queue exceptions can alert through either configured sink. Send-only
  // email credentials belong here; delivery-ingest secrets do not.
  const notifierName = (process.env.EVENT_OPERATOR_NOTIFIER || '').trim();
  if (notifierName === 'webhook') {
    secretNames.add('OPERATOR_WEBHOOK_URL');
    secretNames.add('OPERATOR_WEBHOOK_SECRET');
  } else if (notifierName === 'email') {
    const { internals: { SEND_SECRETS_BY_PROVIDER } } = require('../email/send.cjs');
    const emailProvider = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
    for (const name of SEND_SECRETS_BY_PROVIDER[emailProvider] || []) secretNames.add(name);
  }
  const secrets = [...secretNames].map(defineSecret);

  const { withEventCors } = require('../core/http.cjs');

  return {
    ticketingSync: onRequest({ region, secrets, timeoutSeconds: SYNC_TIMEOUT_SECONDS }, withEventCors(async (req, res) => {
      const { buildTicketingDeps } = require('./index.cjs');
      await createTicketingSyncHandler(buildTicketingDeps())(req, res);
    })),
    processTicketSyncQueue: onSchedule(
      { region, schedule: 'every 2 minutes', secrets },
      async () => {
        const { buildTicketingDeps } = require('./index.cjs');
        const { db, provider, notifyOperator } = buildTicketingDeps();
        // The Stripe key checks run every drain, so a drain failure cannot skip them.
        const { checkStripeConnection } = require('./stripeConnection.cjs');
        await require('./stripeReconnect.cjs').reportStripeStart({ db, provider })
          .catch((err) => console.error('ticketing: the console does not know yet that this site sells with Stripe', { code: err?.code || 'internal' }));
        await checkStripeConnection({ db, provider, notifyOperator })
          .catch((err) => console.error('ticketing: Stripe connection check failed', { code: err?.code || 'internal' }));
        await drainTicketSyncQueue({ db, provider, notifyOperator });
      },
    ),
  };
}

module.exports = {
  drainTicketSyncQueue,
  runFullSync,
  createTicketingSyncHandler,
  upsertTicket,
  writeTicket,
  upsertTickets,
  ticketForUpdate,
  importRefusal,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    normalizeTicket,
    backoffMsFor,
    MAX_ATTEMPTS,
    BASE_BACKOFF_MS,
    MAX_BACKOFF_MS,
    DRAIN_LIMIT,
    QUEUE_LEASE_MS,
    PAYMENT_RECHECK_LIMIT,
    MAX_SYNC_PAGES,
    SYNC_TIME_BUDGET_MS,
    SYNC_TIMEOUT_SECONDS,
    MAX_CURSOR_LENGTH,
  },
};
