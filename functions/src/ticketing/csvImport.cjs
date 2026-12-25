'use strict';

/**
 * `ticketingImportCsv` and `ticketingListTickets` (ADR 0001, decision 6; issue
 * #31) — the admin surface the `manual` provider's ticket set is built and
 * read through.
 *
 * FLEXIBLE COLUMN MAPPING (maintainer decision, issue #31). A client's CSV
 * export names its columns however it likes ("Email", "E-mail Address",
 * "Attendee Email"…), so this endpoint does not assume a header shape. The
 * browser parses the file and sends `{ mapping, rows }`: `mapping` maps our
 * fixed vocabulary (`email`, `id`, `orderId`, `firstName`, `lastName`,
 * `name`, `ticketClass`, `ticketClassId`, `status`, `purchasedAt`) to the CSV's own column
 * names, and `rows` are the parsed records keyed by THOSE original column
 * names. Only `email` and `id` are required — "order/ticket id" is
 * deliberately one field: most CSV exports have one row per ticket with no
 * separate order concept, so `id` doubles as `orderId` unless the admin maps
 * a distinct order column.
 *
 * Dry runs and commits share validation, normalization and deduplication.
 * Both read the tickets, and the answers a new holder ends, and project the
 * same fields. A commit reads them again in the transaction that writes, and
 * keeps the creation time (§4.2), and claim state while the ticket keeps its
 * address.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { sendError, badRequest, methodNotAllowed, internal } = require('../core/errors.cjs');
const { confirmationVersion, requireConfirmation, ConfirmationConflict } = require('../core/confirmation.cjs');
const { checkAccountsOpen } = require('../core/demoWrites.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const {
  internals: { TICKETS, isSafeDocId, TICKET_STATUSES },
} = require('./index.cjs');
const {
  ticketForUpdate, hasNewHolder, ticketEmail, answerRefsOf, logReleased, ownedByOtherProvider, writeTicket,
  internals: { normalizeTicket },
} = require('./sync.cjs');
const { iso } = require('./stripeCommerce.cjs');
const { normalizeTicketClassId } = require('shared/ticketAccess');

const PROVIDER_NAME = 'manual';
const PROVIDER_LABELS = { stripe: 'Stripe', eventbrite: 'Eventbrite' };

const { isBareEmailAddress, normalizeEmail } = require('shared/email');

/** A CSV pasted from a full platform export can be large; bound it. */
const MAX_IMPORT_ROWS = 500;
/** Guards against one absurd cell (a pasted document, not a ticket record). */
const MAX_CELL_LENGTH = 500;
/**
 * A confirmed import commits every row in one transaction, and Firestore
 * refuses a transaction over 10 MiB, index entries included, which would
 * import nothing. Every field of a ticket, each `raw` subfield too, gets an
 * ascending and a descending index entry, so a ticket costs about three
 * times its document. The estimate is refused at preview above 8 MiB, so a
 * file that cannot commit is never offered for confirmation.
 */
const MAX_COMMIT_BYTES = 8 * 1024 * 1024;
/** Firestore's per-transaction write ceiling. A ticket with a new holder also deletes its answers. */
const MAX_COMMIT_WRITES = 500;
// The document name, provider fields and timestamps writeTicket adds.
const TICKET_OVERHEAD_BYTES = 1024;
const commitBytes = (ticket) => 3 * (Buffer.byteLength(JSON.stringify(ticket)) + TICKET_OVERHEAD_BYTES);
const TOO_LARGE_MESSAGE = 'This file is too large to import at once. Split it into smaller files and import each one.';
/** Every mapping target the admin may point at a CSV column. */
const REQUIRED_MAPPING_FIELDS = ['email', 'id'];
const OPTIONAL_MAPPING_FIELDS = [
  'orderId', 'firstName', 'lastName', 'name', 'ticketClass', 'ticketClassId', 'status', 'purchasedAt',
];
const MAPPING_FIELDS = [...REQUIRED_MAPPING_FIELDS, ...OPTIONAL_MAPPING_FIELDS];

/** Common CSV status spellings, normalized the way sync.cjs's normalizeTicket does for unknowns. */
const STATUS_ALIASES = {
  valid: 'valid', paid: 'valid', complete: 'valid', completed: 'valid', confirmed: 'valid', active: 'valid',
  refunded: 'refunded', refund: 'refunded',
  cancelled: 'cancelled', canceled: 'cancelled', cancel: 'cancelled', void: 'cancelled', voided: 'cancelled',
  pending: 'pending_info', unpaid: 'pending_info', 'pending_info': 'pending_info',
};

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** @param {unknown} v @returns {string} trimmed, capped */
function cell(v) {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return typeof v === 'string' ? v.trim().slice(0, MAX_CELL_LENGTH) : '';
}

/**
 * Validate the request envelope: mapping shape and row count/shape. Does
 * NOT validate individual field values — that is per-row, in `mapRow`,
 * because a bad email in row 4 is a preview finding, not a 400.
 *
 * @param {unknown} body
 * @returns {{ ok: true, mapping: Record<string,string>, rows: object[], dryRun: boolean } |
 *            { ok: false, message: string }}
 */
function validateImportRequest(body) {
  if (!isPlainObject(body)) return { ok: false, message: 'body: must be a JSON object' };

  const mapping = body.mapping;
  if (!isPlainObject(mapping)) return { ok: false, message: 'mapping: must be a JSON object' };
  const cleanMapping = {};
  for (const field of MAPPING_FIELDS) {
    const value = mapping[field];
    if (typeof value === 'string' && value.trim()) cleanMapping[field] = value;
  }
  for (const field of REQUIRED_MAPPING_FIELDS) {
    if (!cleanMapping[field]) {
      return {
        ok: false,
        message: `mapping.${field}: required — map a CSV column to this field`,
      };
    }
  }

  const rows = body.rows;
  if (!Array.isArray(rows)) return { ok: false, message: 'rows: must be an array' };
  if (rows.length === 0) return { ok: false, message: 'rows: must contain at least one row' };
  if (rows.length > MAX_IMPORT_ROWS) {
    return { ok: false, message: `rows: at most ${MAX_IMPORT_ROWS} rows per import — split larger files` };
  }
  if (!rows.every(isPlainObject)) return { ok: false, message: 'rows: every row must be a JSON object' };
  const estimate = rows.reduce((sum, row) => {
    const mapped = mapRow({ row, mapping: cleanMapping });
    return mapped.ok ? sum + commitBytes(mapped.ticket) : sum;
  }, 0);
  if (estimate > MAX_COMMIT_BYTES) return { ok: false, message: TOO_LARGE_MESSAGE };

  return { ok: true, mapping: cleanMapping, rows, dryRun: body.dryRun !== false };
}

/** @param {string} raw @returns {string} one of TICKET_STATUSES */
function normalizeStatus(raw) {
  const key = raw.toLowerCase();
  if (STATUS_ALIASES[key]) return STATUS_ALIASES[key];
  if (TICKET_STATUSES.includes(key)) return key;
  // Empty values default to valid for new tickets and mapped updates.
  // Unmapped updates keep the current known status in the same ticket scope.
  // An unrecognized non-empty value is treated the
  // conservative way sync.cjs's normalizeTicket treats it — "we don't know
  // yet" confers no entitlement (§3.4).
  return raw ? 'pending_info' : 'valid';
}

/** Split "Ada Lovelace" into { firstName: 'Ada', lastName: 'Lovelace' }. */
function splitName(name) {
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: null, lastName: null };
  if (parts.length === 1) return { firstName: parts[0], lastName: null };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

/**
 * Map + validate one CSV row into a TicketRecord (§3.3), or a list of
 * reasons it cannot be imported.
 *
 * @param {{ row: object, mapping: Record<string,string> }} args
 * @returns {{ ok: true, ticket: object, unmappedCsvFields: string[] } | { ok: false, reasons: string[] }}
 */
function mapRow({ row, mapping }) {
  const reasons = [];

  const email = ticketEmail(cell(row[mapping.email]));
  if (!email) reasons.push('missing email');
  else if (!isBareEmailAddress(email)) reasons.push('invalid email address');

  const rawId = cell(row[mapping.id]);
  if (!rawId) reasons.push('missing order/ticket id');
  else if (!isSafeDocId(rawId)) reasons.push('order/ticket id is not usable as an identifier');

  if (reasons.length > 0) return { ok: false, reasons };

  const orderId = mapping.orderId ? cell(row[mapping.orderId]) || rawId : rawId;

  let firstName = mapping.firstName ? cell(row[mapping.firstName]) || null : null;
  let lastName = mapping.lastName ? cell(row[mapping.lastName]) || null : null;
  const useFullName = !firstName && !lastName && Boolean(mapping.name);
  if (useFullName) {
    const split = splitName(cell(row[mapping.name]));
    firstName = split.firstName;
    lastName = split.lastName;
  }

  const ticketClass = mapping.ticketClass ? cell(row[mapping.ticketClass]) || null : null;
  const classIdCell = mapping.ticketClassId ? cell(row[mapping.ticketClassId]) : '';
  const ticketClassId = normalizeTicketClassId(classIdCell);
  if (classIdCell && !ticketClassId) return { ok: false, reasons: ['ticket type ID is not usable as an identifier'] };
  const purchasedAt = mapping.purchasedAt ? cell(row[mapping.purchasedAt]) || null : null;
  const status = normalizeStatus(mapping.status ? cell(row[mapping.status]) : '');
  const unmappedCsvFields = OPTIONAL_MAPPING_FIELDS.filter((field) =>
    field !== 'name' && !mapping[field] && !(useFullName && (field === 'firstName' || field === 'lastName')),
  );
  // The CSV has no quantity column. One is the default for new tickets.
  unmappedCsvFields.push('quantity');

  return {
    ok: true,
    unmappedCsvFields,
    ticket: {
      externalId: rawId,
      orderId,
      email,
      firstName,
      lastName,
      ticketClass,
      ticketClassId,
      quantity: 1,
      purchasedAt,
      status,
      // Original row, for support forensics (§3.3 TicketRecord.raw) —
      // capped the same way every cell is, so an oversized paste cannot
      // balloon one ticket document.
      raw: Object.fromEntries(Object.entries(row).map(([k, v]) => [cell(k) || k, cell(v)])),
    },
  };
}

/** Why a row whose ticket another provider owns was left unchanged. */
function conflictReason(current) {
  return `This ticket came from ${PROVIDER_LABELS[current.provider] ?? current.provider}; the import left it unchanged.`;
}

const NEW_HOLDER_NOTE = 'This row gives the ticket to a new person. The current account loses the ticket and the answers saved with it.';
const WAITING_ANSWERS_NOTE = 'This row gives the ticket to a new person. The answers waiting with the ticket are removed.';

/** Each ticket id in the file, with every address its rows name and the first row of each. */
function addressesByTicket(rows, mapping) {
  const addresses = new Map();
  rows.forEach((row, index) => {
    const id = cell(row[mapping.id]);
    // An address that cannot be read counts too: it may name someone else.
    const email = ticketEmail(cell(row[mapping.email]));
    if (!email) return;
    if (!addresses.has(id)) addresses.set(id, new Map());
    if (!addresses.get(id).has(email)) addresses.get(id).set(email, index);
  });
  return addresses;
}

/**
 * Validate and dedupe rows, then preview or apply each surviving row. A
 * commit passes `commitAt` and the transaction it runs in. `released` names
 * each claimed ticket that gets a new holder, and the account that loses it.
 *
 * @param {{ db: object, mapping: Record<string,string>, rows: object[], eventId?: string|null,
 *           commitAt?: () => Date, tx?: object, expectedVersion?: string }} args
 * @returns {Promise<{ results: object[], summary: Record<string, number>, released: { externalId: string, uid: string }[] } |
 *                   { refusal: { status: number, code: string, message: string } }>}
 */
async function processImport({ db, mapping, rows, eventId = null, commitAt, tx, expectedVersion }) {
  const seenAt = new Map();
  const addresses = addressesByTicket(rows, mapping);
  const results = [];
  const candidates = [];

  rows.forEach((row, index) => {
    const mapped = mapRow({ row, mapping });
    if (!mapped.ok) {
      results.push({ index, verdict: 'invalid', reasons: mapped.reasons });
      return;
    }
    const { ticket, unmappedCsvFields } = mapped;
    const { externalId, email } = ticket;
    // The file does not say who has this ticket, so no row of it applies.
    const other = [...addresses.get(externalId)].find(([address]) => address !== email);
    if (other) {
      results.push({
        index, verdict: 'conflict', externalId, email,
        reasons: [`Row ${other[1] + 1} has another email for this ticket; the import left it unchanged.`],
      });
      return;
    }
    if (seenAt.has(externalId)) {
      results.push({
        index,
        verdict: 'duplicate',
        externalId,
        reasons: [`duplicate of row ${seenAt.get(externalId) + 1}`],
      });
      return;
    }
    seenAt.set(externalId, index);
    candidates.push({ index, ticket: normalizeTicket(ticket, PROVIDER_NAME, eventId), unmappedCsvFields });
  });

  const reader = tx ?? db;
  const readAll = async (refs) => (refs.length ? reader.getAll(...refs) : []);
  const snapshots = await readAll(candidates.map(({ ticket }) => db.collection(TICKETS).doc(ticket.externalId)));
  const state = snapshots.map((snap) => snap.data() ?? null);
  const plans = candidates.map(({ ticket, unmappedCsvFields }, i) => {
    const current = state[i];
    if (!current) return { action: 'created', ticket };
    if (ownedByOtherProvider(current, ticket)) return { action: 'conflict', current };
    const updated = ticketForUpdate(current, ticket, unmappedCsvFields);
    return { action: 'updated', ticket: updated, current, newHolder: hasNewHolder(current, updated) };
  });
  // The answers the import would delete, so the preview can name them and the commit confirms them.
  const answers = (await readAll(plans.flatMap(({ newHolder }, i) => (newHolder ? answerRefsOf(db, snapshots[i].id) : []))))
    .filter((snap) => snap.exists);
  const reviewed = [mapping, rows, state, answers.map((snap) => [snap.ref.path, snap.data()])];
  // A commit confirms the preview it was shown; the preview confirms nothing.
  if (commitAt) requireConfirmation(expectedVersion, ...reviewed);

  const written = plans.filter(({ action }) => action !== 'conflict').map(({ ticket }) => ticket);
  const bytes = [...written, ...answers.map((snap) => snap.data())].reduce((sum, doc) => sum + commitBytes(doc), 0);
  if (written.length + answers.length > MAX_COMMIT_WRITES || bytes > MAX_COMMIT_BYTES) {
    return { refusal: { status: 400, code: 'bad-request', message: TOO_LARGE_MESSAGE } };
  }

  const released = [];
  plans.forEach(({ action, ticket: effective, current, newHolder }, i) => {
    const { index, ticket, unmappedCsvFields } = candidates[i];
    if (action === 'conflict') {
      results.push({
        index, verdict: 'conflict', externalId: ticket.externalId, email: ticket.email, reasons: [conflictReason(current)],
      });
      return;
    }
    const answerRefs = answers.filter((snap) => snap.id === ticket.externalId).map((snap) => snap.ref);
    if (commitAt) writeTicket({ tx, snap: snapshots[i], ticket, at: commitAt(), unmappedCsvFields, answerRefs });
    const accountLosesTicket = newHolder && current.claimedByUid;
    if (accountLosesTicket) released.push({ externalId: ticket.externalId, uid: current.claimedByUid });
    const note = accountLosesTicket ? NEW_HOLDER_NOTE : answerRefs.length > 0 ? WAITING_ANSWERS_NOTE : null;
    results.push({
      index,
      verdict: action === 'updated' ? 'update' : 'create',
      externalId: effective.externalId,
      email: effective.email,
      orderId: effective.orderId,
      firstName: effective.firstName,
      lastName: effective.lastName,
      ticketClass: effective.ticketClass,
      ticketClassId: effective.ticketClassId,
      purchasedAt: effective.purchasedAt,
      status: effective.status,
      quantity: effective.quantity,
      ...(note ? { notes: [note] } : {}),
    });
  });

  results.sort((a, b) => a.index - b.index);
  const summary = { create: 0, update: 0, conflict: 0, duplicate: 0, invalid: 0 };
  for (const row of results) summary[row.verdict] += 1;

  return { results, summary, released, ...(commitAt ? {} : { confirmationVersion: confirmationVersion(...reviewed) }) };
}

/** Shared admin-POST preamble, mirroring speakers/invites.cjs's gateAdminPost. */
async function gateAdminPost({ auth, db, getConfig }, req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return null;
  }
  const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
  if (!verdict.ok) {
    sendError(res, verdict.status, verdict.code, verdict.message);
    return null;
  }
  return { uid: verdict.uid, email: verdict.email };
}

/** @param {{ db, auth, getConfig, eventId?, now?, log? }} deps */
function createTicketingImportCsvHandler({ db, auth, getConfig, eventId = null, now = Date.now, log = console }) {
  return async function ticketingImportCsv(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;

    const validated = validateImportRequest(req.body);
    if (!validated.ok) return badRequest(res, validated.message);
    const { mapping, rows, dryRun } = validated;

    let result;
    try {
      const args = { db, mapping, rows, eventId, commitAt: dryRun ? undefined : () => new Date(now()) };
      const expectedVersion = req.body.expectedVersion;
      // Read in the transaction, so an import cannot store people while the site deletes them.
      const open = dryRun ? await checkAccountsOpen({ db }) : null;
      result = dryRun
        ? (open.ok ? await processImport(args) : { refusal: open })
        : await db.runTransaction(async (tx) => {
          const policy = await checkAccountsOpen({ db, transaction: tx });
          return policy.ok ? processImport({ ...args, tx, expectedVersion }) : { refusal: policy };
        });
      const { refusal } = result;
      if (refusal) return sendError(res, refusal.status, refusal.code, refusal.message);
    } catch (err) {
      if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message);
      log.error(`ticketingImportCsv ${dryRun ? 'preview' : 'commit'} failed`, err);
      return internal(res, dryRun
        ? 'The import could not be checked. Keep this page open and contact support for help.'
        : 'The import could not be committed. Keep this page open and contact support for help.');
    }

    const accountsLosingTicket = new Set(result.released.map(({ uid }) => uid)).size;
    if (dryRun) {
      res.status(200).json({
        ok: true, dryRun: true, total: rows.length, summary: result.summary, accountsLosingTicket, rows: result.results,
        confirmationVersion: result.confirmationVersion,
      });
      return;
    }

    if (result.released.length) logReleased(log, result.released.map(({ externalId }) => externalId));

    await logAdminAction({
      db,
      action: 'ticketingImportCsv',
      docPath: TICKETS,
      actor,
      now,
      log,
    });

    res.status(200).json({
      ok: true,
      dryRun: false,
      total: rows.length,
      summary: result.summary,
      created: result.summary.create,
      updated: result.summary.update,
      accountsLosingTicket,
      rows: result.results,
    });
  };
}

/** Cap on one page of the admin ticket list. */
const MAX_LIST_LIMIT = 100;

/**
 * `ticketingListTickets` — admin read path over `tickets/{externalId}`,
 * which firestore.rules denies to every client (`allow read, write: if
 * false`, same reasoning as the other two ticketing collections). Mirrors
 * `listSpeakerInvites` (speakers/invites.cjs): admin-gated POST, filtered
 * and capped IN THE QUERY, ordered newest first.
 *
 * "Searchable" here means exact-match, not full text — Firestore has no
 * text search, and an admin support flow ("does this attendee's address
 * have a ticket", "what does order 4821 look like") only ever needs exact
 * lookups. `email` and `status` filter; `externalId` looks up one document
 * directly, short-circuiting the rest.
 *
 * @param {{ db, auth, getConfig, log? }} deps
 */
function createTicketingListTicketsHandler({ db, auth, getConfig, log = console }) {
  return async function ticketingListTickets(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;

    const body = isPlainObject(req.body) ? req.body : {};
    const externalId = typeof body.externalId === 'string' ? body.externalId.trim() : '';
    if (externalId) {
      if (!isSafeDocId(externalId)) return badRequest(res, 'externalId: not a usable identifier');
      let snap;
      try {
        snap = await db.collection(TICKETS).doc(externalId).get();
      } catch (err) {
        log.error('ticketingListTickets lookup failed', err);
        return internal(res, 'The ticket could not be looked up. Keep this page open and contact support for help.');
      }
      res.status(200).json({ tickets: snap.exists ? [{ id: snap.id, ...rowOf(snap.data()) }] : [], nextCursor: null });
      return;
    }

    const email = normalizeEmail(body.email);
    const status = typeof body.status === 'string' ? body.status.trim() : '';
    if (status && !TICKET_STATUSES.includes(status)) {
      return badRequest(res, `status: must be one of ${TICKET_STATUSES.join(', ')}`);
    }
    const limit = Number.isInteger(body.limit) && body.limit > 0
      ? Math.min(body.limit, MAX_LIST_LIMIT)
      : MAX_LIST_LIMIT;
    const cursor = typeof body.cursor === 'string' && body.cursor.trim() ? new Date(body.cursor.trim()) : null;
    if (cursor && Number.isNaN(cursor.getTime())) return badRequest(res, 'cursor: not a valid timestamp');

    let query = db.collection(TICKETS);
    if (email) query = query.where('email', '==', email);
    if (status) query = query.where('status', '==', status);
    query = query.orderBy('createdAt', 'desc').limit(limit);
    if (cursor) query = query.startAfter(cursor);

    let snap;
    try {
      snap = await query.get();
    } catch (err) {
      log.error('ticketingListTickets query failed', err);
      return internal(res, 'The tickets could not be listed. Keep this page open and contact support for help.');
    }

    const tickets = snap.docs.map((doc) => ({ id: doc.id, ...rowOf(doc.data()) }));
    const last = snap.docs[snap.docs.length - 1]?.data();
    const nextCursor = snap.docs.length === limit ? iso(last?.createdAt) : null;
    res.status(200).json({ tickets, nextCursor });
  };
}

/** One `tickets/{externalId}` doc, shaped for the admin list — timestamps as ISO strings. */
function rowOf(data = {}) {
  return {
    orderId: data.orderId ?? null,
    email: data.email ?? null,
    firstName: data.firstName ?? null,
    lastName: data.lastName ?? null,
    ticketClass: data.ticketClass ?? null,
    ticketClassId: data.ticketClassId ?? null,
    eventId: data.eventId ?? null,
    quantity: data.quantity ?? 1,
    status: data.status ?? null,
    provider: data.provider ?? null,
    claimedByUid: data.claimedByUid ?? null,
    claimedAt: iso(data.claimedAt),
    createdAt: iso(data.createdAt),
    updatedAt: iso(data.updatedAt),
  };
}

/** Deployable exports: ticketingImportCsv, ticketingListTickets. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { defineSecret } = require('firebase-functions/params');
  const { ticketingSecretNames } = require('./providers/index.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const secrets = ticketingSecretNames(process.env).map(defineSecret);

  const { withEventCors } = require('../core/http.cjs');
  const withCors = (handler) => withEventCors(handler, ['POST']);

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }),
      eventId: normalizeTicketClassId(process.env.EVENT_TICKETING_EVENT_ID), now: Date.now, log: console };
  };

  return {
    ticketingImportCsv: onRequest({ region, secrets }, withCors(async (req, res) => {
      await createTicketingImportCsvHandler(buildDeps())(req, res);
    })),
    ticketingListTickets: onRequest({ region, secrets }, withCors(async (req, res) => {
      await createTicketingListTicketsHandler(buildDeps())(req, res);
    })),
  };
}

module.exports = {
  createTicketingImportCsvHandler,
  createTicketingListTicketsHandler,
  processImport,
  validateImportRequest,
  mapRow,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    PROVIDER_NAME,
    MAX_IMPORT_ROWS,
    MAX_CELL_LENGTH,
    MAX_LIST_LIMIT,
    MAPPING_FIELDS,
    REQUIRED_MAPPING_FIELDS,
    OPTIONAL_MAPPING_FIELDS,
    STATUS_ALIASES,
    normalizeStatus,
    splitName,
    rowOf,
  },
};
