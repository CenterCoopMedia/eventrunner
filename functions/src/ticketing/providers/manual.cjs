'use strict';
const { PROMPT_COPY } = require('../promptCopy.cjs');

/**
 * The `manual`/CSV ticketing provider (ADR 0001, decision 6; issue #31).
 *
 * There is no external ticketing platform behind this adapter. Its ticket
 * data lives entirely in `tickets/{externalId}` (§4.2, `provider: 'manual'`
 * rows) — an admin uploads a CSV through `ticketingImportCsv`
 * (../csvImport.cjs), which upserts rows into that collection through the
 * SAME `upsertTickets` helper sync.cjs uses for every other provider. This
 * adapter therefore has no store of its own to maintain; it reads the one
 * collection the rest of the system already reads and writes.
 *
 * Unlike `eventbrite`, `manual` needs a Firestore handle to answer
 * `listTickets`/`lookupByOrderNumber`/`fetchOrder` — so, breaking with the
 * `{ env, fetchImpl }` shape those two use, this factory also takes `db`
 * (and `getConfig`, for §3.5). Nothing here imports firebase-admin directly
 * (core/firestore.cjs's job); the registry (providers/index.cjs) is what
 * threads `db`/`getConfig` from the caller into the factory.
 *
 *   • verifyWebhook   → `{ valid: false, reason: 'no webhook' }` (§3.3):
 *     there is no webhook to verify, ever — capability-gated provisioning
 *     (`registerWebhook` absent) skips registration entirely.
 *   • listTickets     → `tickets/{externalId}` where `provider == 'manual'`,
 *     paginated by `createdAt`. A full sync (`ticketingSync`) walking this
 *     provider is therefore a no-op confirmation, never a duplicate import.
 *   • lookupByOrderNumber → exact match on `orderId` among manual tickets
 *     that are still valid (§3.3). A refunded, cancelled, or undecided row
 *     stays stored. fetchOrder still returns it so a sync can record the
 *     status. This lookup does not hand it to a claim.
 *   • fetchOrder      → the manual tickets for one orderId. `complete` is
 *     always `true`: a CSV row is either imported or it is not, and there
 *     is no eventually-consistent read to wait out. §3.3's retry queue
 *     exists for a different problem — an order a webhook announced before
 *     the provider's own API could serve it — which cannot happen here,
 *     because there is no webhook and no provider API.
 *   • getRegistrationPrompt → §3.5's `manual` row, implemented in full: an
 *     unticketed new signup is pointed at the client's own registration
 *     form when `config/event.registration.externalUrl` is set, or told an
 *     organizer will confirm them when it is not; an unclaimed ticket gets
 *     the claim prompt pointed at `/ticket/claim` (issue #33) — the
 *     attendee-facing page that calls `ticketingVerifyOrder` with the order
 *     number they type in.
 */

const { resolveRegistrationAction } = require('shared/registration');
const { eventPageUrl } = require('../../core/config.cjs');

const TICKETS = 'tickets';
const PROVIDER_NAME = 'manual';

/** Ticket rows one `listTickets()` page returns. Bounds a full sync's read cost. */
const LIST_PAGE_SIZE = 200;

/**
 * The self-service claim page (issue #33): `/ticket/claim`, reserved in
 * `shared/routing` alongside `/speaker/accept`. `config.tierA.publicUrl` is
 * the deploy-time public base (ADR 0001, decision 2); a deployment with none configured has
 * bigger problems than a missing CTA link, so this degrades to null rather
 * than emitting a bare path.
 * @param {object|null} config @returns {string|null}
 */
function claimUrl(config) {
  return eventPageUrl(config, '/ticket/claim');
}

/** @param {FirebaseFirestore.QueryDocumentSnapshot} doc @returns {object} TicketRecord (§3.3) */
function ticketRecordFromDoc(doc) {
  const data = doc.data() || {};
  return {
    externalId: doc.id,
    orderId: typeof data.orderId === 'string' ? data.orderId : null,
    email: typeof data.email === 'string' ? data.email : null,
    firstName: typeof data.firstName === 'string' ? data.firstName : null,
    lastName: typeof data.lastName === 'string' ? data.lastName : null,
    ticketClass: typeof data.ticketClass === 'string' ? data.ticketClass : null,
    ticketClassId: typeof data.ticketClassId === 'string' ? data.ticketClassId : null,
    eventId: typeof data.eventId === 'string' ? data.eventId : null,
    quantity: Number.isInteger(data.quantity) && data.quantity > 0 ? data.quantity : 1,
    purchasedAt: typeof data.purchasedAt === 'string' ? data.purchasedAt : null,
    status: typeof data.status === 'string' ? data.status : 'pending_info',
    raw: data.raw && typeof data.raw === 'object' ? data.raw : null,
  };
}

/**
 * @param {{ env?: Record<string, string|undefined>, db?: object,
 *           getConfig?: () => Promise<object> }} [deps]
 * @returns {object} TicketingProvider (ADR 0001, decision 6)
 */
function createManualProvider({ env = process.env, db = null, getConfig = null } = {}) {
  const externalEventId = typeof env.EVENT_TICKETING_EVENT_ID === 'string' &&
    env.EVENT_TICKETING_EVENT_ID.trim().length > 0
    ? env.EVENT_TICKETING_EVENT_ID.trim()
    : null;

  /** @returns {FirebaseFirestore.CollectionReference} */
  function ticketsCollection() {
    if (!db) {
      // A configuration bug, not a runtime one — every deployable path
      // (buildTicketingDeps) supplies db. Failing loudly here beats a
      // TypeError three calls deep.
      throw new Error('ticketing provider "manual" was constructed without a db handle');
    }
    return db.collection(TICKETS);
  }

  return {
    name: PROVIDER_NAME,
    externalEventId,

    /** @returns {Promise<object>} WebhookVerification */
    async verifyWebhook() {
      // deliveryId is part of the shape even on the refusal path; an empty
      // string is honest — there is no delivery, ever (§3.3).
      return { valid: false, deliveryId: '', eventType: 'unknown', resourceId: null, reason: 'no webhook' };
    },

    /** @param {string} orderId */
    async fetchOrder(orderId) {
      const id = typeof orderId === 'string' ? orderId.trim() : '';
      if (!id) return { orderId: id, externalEventId, tickets: [], complete: true };
      const snap = await ticketsCollection()
        .where('provider', '==', PROVIDER_NAME)
        .where('orderId', '==', id)
        .get();
      return {
        orderId: id,
        externalEventId,
        tickets: snap.docs.map(ticketRecordFromDoc),
        // Always complete: a CSV import either wrote the row or it did not.
        // There is no placeholder-attendee state to retry (see module doc).
        complete: true,
      };
    },

    /**
     * Paginated by `createdAt` — a real field on every `tickets/{externalId}`
     * row (§4.2), and one both the real SDK and the in-memory test fake
     * (cms/firestoreFake.cjs) can order and `startAfter()` on. The page
     * token is the last row's `createdAt` as an ISO string; an unparsable
     * or absent token is treated as "start from the first page" rather than
     * thrown on, since a caller round-tripping a stale/garbled token should
     * degrade to a fresh sync, not fail one.
     *
     * @param {{ since?: string, pageToken?: string }} [opts]
     */
    async listTickets(opts = {}) {
      let query = ticketsCollection()
        .where('provider', '==', PROVIDER_NAME)
        .orderBy('createdAt')
        .limit(LIST_PAGE_SIZE);
      const pageToken = typeof opts?.pageToken === 'string' ? opts.pageToken.trim() : '';
      const cursor = pageToken ? new Date(pageToken) : null;
      if (cursor && !Number.isNaN(cursor.getTime())) query = query.startAfter(cursor);
      const snap = await query.get();
      const tickets = snap.docs.map(ticketRecordFromDoc);
      let nextPageToken = null;
      if (snap.docs.length === LIST_PAGE_SIZE) {
        const last = snap.docs[snap.docs.length - 1].data() || {};
        const createdAt = last.createdAt instanceof Date
          ? last.createdAt
          : (typeof last.createdAt?.toDate === 'function' ? last.createdAt.toDate() : null);
        nextPageToken = createdAt ? createdAt.toISOString() : null;
      }
      return { tickets, nextPageToken };
    },

    /** @param {string} orderNumber @returns {Promise<object[]|null>} */
    async lookupByOrderNumber(orderNumber) {
      const id = typeof orderNumber === 'string' ? orderNumber.trim() : '';
      if (!id) return null;
      const snap = await ticketsCollection()
        .where('provider', '==', PROVIDER_NAME)
        .where('orderId', '==', id)
        .get();
      if (snap.empty) return null;
      const tickets = snap.docs
        .map(ticketRecordFromDoc)
        .filter((ticket) => ticket.status === 'valid');
      return tickets.length > 0 ? tickets : null;
    },

    // No registerWebhook: capability, not enablement, is the gate (§3.3) —
    // manual never has a webhook to register, and §8.2 never binds
    // TICKETING_WEBHOOK_SECRET for it.

    /** @param {object} ctx RegistrationPromptContext (§3.5) @returns {Promise<object>} */
    async getRegistrationPrompt(ctx = {}) {
      const suppressed = {
        send: false, templateId: null, ctaLabel: null, ctaUrl: null, action: null, bodyNote: null,
      };
      // Universal skip, every provider (§3.5): a speaker or an already-
      // claimed-ticket user is never told to go get one.
      if (ctx?.isSpeaker === true || ctx?.hasClaimedTicket === true) return suppressed;

      if (ctx?.trigger === 'ticket_unclaimed') {
        const config = typeof getConfig === 'function' ? await getConfig() : null;
        return {
          send: true,
          templateId: 'ticket.claim_prompt',
          ctaLabel: PROMPT_COPY.claim,
          ctaUrl: claimUrl(config),
          action: 'claim',
          bodyNote: null,
        };
      }

      // trigger === 'account_created' (or unset, treated the same as the
      // common case §3.5's table describes).
      const config = typeof getConfig === 'function' ? await getConfig() : null;
      // THE SAME READER THE PAGE USES (shared/registration, M7 issue 8).
      // This used to be a `typeof === 'string'` check of its own, which
      // meant a legacy config/event written before the https rule existed
      // was refused by the page and still put in front of a reader here —
      // in an email, where nobody can see the address before they click.
      // The reader also carries the client's own wording for the action, so
      // the button in this email and the control on the site say the same
      // words.
      const action = resolveRegistrationAction(config?.event);

      if (action) {
        // "some clients register through their own form" (§3.5) — the same
        // shape eventbrite's no-ticket row uses, pointed at the client's
        // own external registration URL instead of a ticket checkout.
        return {
          send: true,
          templateId: 'ticket.get_ticket',
          ctaLabel: action.label ?? PROMPT_COPY.register,
          ctaUrl: action.url,
          action: 'purchase',
          bodyNote: null,
        };
      }

      return {
        send: true,
        templateId: 'ticket.get_ticket',
        ctaLabel: PROMPT_COPY.contactOrganizers,
        ctaUrl: null,
        action: 'await_approval',
        bodyNote: PROMPT_COPY.organizerConfirms,
      };
    },
  };
}

module.exports = {
  createManualProvider,
  internals: { TICKETS, PROVIDER_NAME, LIST_PAGE_SIZE, ticketRecordFromDoc, claimUrl },
};
