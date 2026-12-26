'use strict';

/**
 * exportAttendees — the attendee list as a spreadsheet file (issue #184).
 *
 * A PII egress point, so three rules hold here and nowhere else:
 *
 *   1. EXACTLY the owner-approved field set leaves the deployment:
 *      name, email, organization, role, registration status, badges,
 *      past attendance, social handles, profile visibility, whether a ticket
 *      waits for a claim, and the name on the ticket. The columns
 *      are one list (EXPORT_COLUMNS), and each column reads one named field
 *      — no spread of the account document, so a field added to `users`
 *      later is private until it is added to that list. No uid, pronouns,
 *      bio, photo path, approval source, speaker id, or timestamp. After
 *      those columns comes one "Answer: …" column per registration
 *      question (csvHeader), which can hold diet and access answers.
 *   2. A cell a spreadsheet would read as a formula is escaped (escapeCell).
 *   3. Every export writes an admin_logs row, and the file is refused when
 *      that write fails. This is a deliberate exception to the
 *      logAdminAction contract in cms/store.cjs ("a failed audit write NEVER
 *      fails the mutation"): an export is an egress, not a mutation, and an
 *      egress with no record is the failure this audit exists to prevent.
 *
 * The client sends the uids on screen, in screen order, then the ids of the
 * unclaimed tickets on screen whose holder has no account (#1776), and the
 * server re-reads each one. The file therefore matches the screen by
 * construction, with no second copy of the page's filter. The search text
 * is never sent: it can hold a person's name or address, and an audit row
 * outlives the account it names. The row records the status filter and
 * whether a search narrowed the list, and nothing else.
 *
 * WHOSE ROW IT IS (accountRows). Name and Email are always the account's. An
 * account can hold tickets for other people, so it has one row for each valid
 * ticket, and Ticket holder names the person whose answers the row holds.
 *
 * The file lives only in the response body. It is never written to
 * Firestore or Storage (storage.rules makes `exports/` world-readable).
 * Function logs carry counts only, never a cell value.
 */

const { buildPublicProfile } = require('shared/publicProfile');
const { activeQuestions, answerText } = require('shared/registrationForm');
const { requireAdmin } = require('../core/auth.cjs');
const { sendError, badRequest, methodNotAllowed, internal } = require('../core/errors.cjs');
const {
  internals: { readUid },
} = require('./approval.cjs');
const { isValidDocId } = require('../cms/store.cjs');
const { readStaffRegistration, ticketClaimLabel } = require('./staffRegistration.cjs');
const { textKey } = require('../imports/writtenValues.cjs');
const { hasTicketLimits } = require('../ticketing/ticketAccessView.cjs');

const USERS = 'users';
const ADMIN_LOGS = 'admin_logs';

/** Most attendees one export may name. */
const MAX_EXPORT_ROWS = 10000;

/**
 * The largest file one export may carry, in bytes of CSV. The rules put no
 * length limit on profile fields, so the row cap alone does not bound the
 * file (connector review of PR 274); this keeps it well inside what a
 * function holds in memory and answers in one response.
 */
const MAX_EXPORT_BYTES = 10 * 1024 * 1024;

/** The file would pass MAX_EXPORT_BYTES. */
class ExportTooLargeError extends Error {
  constructor(maxBytes) {
    super(`the export would pass ${maxBytes} bytes`);
    this.name = 'ExportTooLargeError';
  }
}

/** Firestore's getAll batch size. */
const READ_CHUNK = 500;
/** The attendees page's status filter values (AdminAttendees.jsx STATUS_FILTERS). */
const STATUS_FILTER_VALUES = Object.freeze(['all', 'pending', 'ticketed', 'approved', 'revoked', 'unclaimed']);

/** The body keys this endpoint accepts. Any other key is refused by name. */
const BODY_KEYS = Object.freeze(['uids', 'ticketIds', 'filter']);
const FILTER_KEYS = Object.freeze(['status', 'searched']);

/** Joins the entries of a list cell. */
const LIST_SEPARATOR = '; ';

/**
 * The leading characters a spreadsheet reads as the start of a formula:
 * `=`, `+`, `-`, `@`, and a tab or carriage return, which some programs
 * strip before they look at the next character. A cell whose first
 * character is one of these, or whose first character after leading
 * whitespace is one of the first four, gains a leading apostrophe. The
 * apostrophe is the spreadsheet's own "this is text" mark, so the value
 * still reads correctly; an `=` inside a value is not a formula and is
 * left alone.
 */
const FORMULA_TRIGGER = /^(?:[\t\r]|\s*[=+\-@])/;

/** @param {unknown} value @returns {string} */
function asText(value) {
  return typeof value === 'string' ? value : '';
}

/** @param {unknown} value @returns {string[]} */
function textList(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry.trim()) : [];
}

/**
 * The configured label for each badge id, from config/badges. A badge with
 * no label keeps its id, so a half-seeded config never exports a blank.
 *
 * @param {object|null|undefined} badgesConfig
 * @returns {Map<string, string>}
 */
function badgeLabels(badgesConfig) {
  const labels = new Map();
  const categories = Array.isArray(badgesConfig?.categories) ? badgesConfig.categories : [];
  for (const category of categories) {
    for (const badge of Array.isArray(category?.badges) ? category.badges : []) {
      if (badge && typeof badge.id === 'string' && !labels.has(badge.id)) {
        labels.set(badge.id, typeof badge.label === 'string' && badge.label ? badge.label : badge.id);
      }
    }
  }
  return labels;
}

// One export builds every row from the same config, so the label map is
// built once per config/badges object rather than once per account.
const labelsByConfig = new WeakMap();
function labelsFor(badgesConfig) {
  if (!badgesConfig || typeof badgesConfig !== 'object') return badgeLabels(badgesConfig);
  if (!labelsByConfig.has(badgesConfig)) labelsByConfig.set(badgesConfig, badgeLabels(badgesConfig));
  return labelsByConfig.get(badgesConfig);
}

/**
 * The export's columns, in file order. Each reads one named field of the
 * account document (`user`) or of its public projection (`profile`, for the
 * configured badges and the flag-gated custom badges). Changing this list
 * changes what leaves the deployment: the field set is the owner's decision
 * (docs/plans/2026-09-09-cjs-parity-gap.md, M9 item 7).
 */
const EXPORT_COLUMNS = Object.freeze([
  { header: 'Name', value: ({ user, ticketName }) => asText(user.displayName).trim() ? user.displayName : ticketName },
  { header: 'Email', value: ({ user }) => asText(user.email) },
  { header: 'Organization', value: ({ user }) => asText(user.organization) },
  // "Role" is the profile form's label for jobTitle. users.role is an
  // access input and is never exported.
  { header: 'Role', value: ({ user }) => asText(user.jobTitle) },
  { header: 'Registration status', value: ({ user }) => asText(user.registrationStatus) },
  {
    header: 'Badges',
    value: ({ profile, labels }) => [
      ...profile.badges.map((id) => labels.get(id) ?? id),
      ...(Array.isArray(profile.customBadges) ? profile.customBadges : []),
    ].join(LIST_SEPARATOR),
  },
  { header: 'Past attendance', value: ({ user }) => textList(user.pastAttendance).join(LIST_SEPARATOR) },
  {
    header: 'Social handles',
    value: ({ profile }) => Object.entries(profile.socialHandles)
      .filter(([label, handle]) => label && handle.trim())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([label, handle]) => `${label}: ${handle}`)
      .join(LIST_SEPARATOR),
  },
  { header: 'Profile visibility', value: ({ user }) => asText(user.profileVisibility) },
  { header: 'Name source', value: ({ user, ticketName }) => !asText(user.displayName).trim() && ticketName ? 'Ticket holder' : '' },
  // The words of the page's own label (#1776), or blank.
  { header: 'Ticket claim', value: ({ ticketClaim }) => ticketClaim },
  { header: 'Ticket holder', value: ({ ticketHolder }) => ticketHolder },
]);

/**
 * Escape one cell for a spreadsheet, then quote it for CSV. Runs on the
 * whole cell, so a list cell is checked once, on its first entry.
 *
 * @param {string} value
 * @returns {string} the quoted CSV field
 */
function escapeCell(value) {
  const text = asText(value);
  const safe = FORMULA_TRIGGER.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * The export's rows as values, one array per account, from the account
 * document alone. Pure; the handler and the tests share it.
 *
 * @param {object} user the users/{uid} document
 * @param {{ badges?: object|null, features?: object|null }} config
 * @returns {string[]}
 */
function exportRow(user, config, { ticketName = '', ticketClaim = '', ticketHolder = '' } = {}) {
  const source = user && typeof user === 'object' ? user : {};
  const profile = buildPublicProfile(source, config?.badges ?? null, config?.features ?? null);
  const context = { user: source, profile, labels: labelsFor(config?.badges), ticketName, ticketClaim, ticketHolder };
  return EXPORT_COLUMNS.map((column) => column.value(context));
}

/**
 * The whole file: a byte-order mark (so a spreadsheet reads UTF-8), the
 * header, one line per account, CRLF line ends, every cell quoted.
 *
 * @param {object[]} users
 * @param {{ badges?: object|null, features?: object|null }} config
 * @returns {string}
 */
function buildCsv(users, config, ticketNames = []) {
  const lines = [csvHeader()];
  for (const [index, user] of users.entries()) lines.push(csvLine(user, config, [], null, { ticketName: ticketNames[index] }));
  return joinCsv(lines);
}

/**
 * The header line. `questions` are the registration questions the form
 * asks (ADR 0008 §4); each is one column after the account's own fields,
 * headed "Answer: …" so it is never mistaken for one of them.
 */
function csvHeader(questions = []) {
  return [...EXPORT_COLUMNS.map((column) => column.header), ...questions.map((question) => `Answer: ${question.name}`)]
    .map(escapeCell).join(',');
}

/** One line of the file: the exported cells only, escaped and quoted. */
function csvLine(user, config, questions = [], record = null, ticket = {}) {
  const answers = record?.answers ?? {};
  const answered = Array.isArray(record?.questions) ? record.questions : [];
  return [
    ...exportRow(user, config, ticket),
    // Each answer is read with the question as it was answered.
    ...questions.map((question) => answerText(question, answers[question.id], answered.find((entry) => entry.id === question.id))),
  ].map(escapeCell).join(',');
}

/**
 * The rows of one account, as csvLine's last two arguments: one for each valid
 * ticket, a claimed one first, then one for answers saved without a ticket,
 * unless the account's person has answered on a ticket since. An account with
 * none of these shows the answers of its ended tickets.
 * `sharedName` is the one name on its valid tickets, which the page shows for
 * a blank profile.
 */
function accountRows({ user, sharedName, tickets, records, unclaimed }) {
  const waiting = new Map(unclaimed.map((ticket) => [ticket.id, ticket]));
  const answers = new Map(records.map((record) => [record.id, record]));
  const known = new Set(tickets.map(({ id }) => id));
  const rows = [
    ...tickets.toSorted((a, b) => (waiting.has(a.id) - waiting.has(b.id)) || (a.id < b.id ? -1 : 1))
      .map(({ id, name, status }) => ({ ticket: true, record: answers.get(id) ?? null, status, holder: name, waits: waiting.get(id) })),
    ...records.filter(({ id }) => !known.has(id)).map((record) => ({ record, status: record.ticketStatus ?? 'valid', holder: '' })),
  ];
  const name = textKey(asText(user.displayName).trim() || sharedName);
  const onlyTicket = tickets.filter(({ status }) => status === 'valid').length === 1;
  // A claimed ticket can have an empty record, which holds only a consent.
  const answeredSince = rows.some(({ record, status, holder, ticket }) => ticket && status === 'valid' &&
    Object.keys(record?.answers ?? {}).length > 0 && (holder ? textKey(holder) === name : onlyTicket));
  const valid = rows.filter(({ status, ticket }) => status === 'valid' && (ticket || !answeredSince));
  const shown = valid.length ? valid : rows.filter(({ record }) => record);
  return (shown.length ? shown : [{ record: null, holder: '' }]).map(({ record, holder, waits }) => ({
    record, ticket: { ticketName: sharedName, ticketHolder: holder, ticketClaim: waits ? ticketClaimLabel([waits]) : '' },
  }));
}

/** The byte-order mark, the lines, CRLF line ends. */
function joinCsv(lines) {
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** `attendees-YYYY-MM-DD.csv`, the UTC date of the export. */
function exportFilename(at) {
  return `attendees-${at.toISOString().slice(0, 10)}.csv`;
}

/**
 * Validate the request body. Returns the cleaned request, or the list of
 * `field: reason` messages the admin client splits with fieldErrorsOf.
 *
 * @param {unknown} body
 * @returns {{ ok: true, uids: string[], ticketIds: string[], filter: { status: string, searched: boolean } } |
 *           { ok: false, errors: string[] }}
 */
function readExportRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, errors: ['body: must be a JSON object with uids, ticketIds and filter.'] };
  }
  const errors = [];
  for (const key of Object.keys(body)) {
    if (!BODY_KEYS.includes(key)) errors.push(`${key}: is not accepted. Send uids, ticketIds and filter only.`);
  }

  // Duplicates are dropped and the first position is kept. One bad id is
  // named, not ten thousand.
  const idList = (field, read, message) => {
    const ids = new Set();
    const sent = body[field] ?? [];
    if (!Array.isArray(sent)) errors.push(`${field}: must be a list.`);
    else if (sent.length <= MAX_EXPORT_ROWS) {
      const bad = sent.findIndex((value) => {
        const id = read(value);
        if (id) ids.add(id);
        return !id;
      });
      if (bad >= 0) errors.push(`${field}[${bad}]: ${message}`);
    }
    return { ids: [...ids], sent: Array.isArray(sent) ? sent.length : 0 };
  };
  const { ids: uids, sent: sentAccounts } = idList('uids', readUid, 'must be an account id.');
  const { ids: ticketIds, sent: sentTickets } = idList('ticketIds', (id) => (isValidDocId(id) ? id : null), 'must be a ticket id.');
  if (sentAccounts + sentTickets === 0) errors.push('uids: must list at least one attendee.');
  if (sentAccounts + sentTickets > MAX_EXPORT_ROWS) errors.push('uids: at most 10,000 attendees per export. Narrow the filter.');

  const filter = body.filter;
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
    errors.push('filter: must be an object with status and searched.');
  } else {
    for (const key of Object.keys(filter)) {
      if (!FILTER_KEYS.includes(key)) errors.push(`filter.${key}: is not accepted. Send status and searched only.`);
    }
    if (!STATUS_FILTER_VALUES.includes(filter.status)) {
      errors.push(`filter.status: must be one of ${STATUS_FILTER_VALUES.join(', ')}.`);
    }
    if (typeof filter.searched !== 'boolean') {
      errors.push('filter.searched: must be true or false.');
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, uids, ticketIds, filter: { status: filter.status, searched: filter.searched } };
}

/**
 * Read the accounts in request order, a getAll chunk at a time, and turn
 * each into its lines as it arrives, so no whole account document outlives
 * its chunk. An absent account is skipped and counted. The file is refused
 * as soon as it would pass `maxBytes`.
 *
 * @param {{ db: object, uids: string[], ticketIds?: string[], config: object, maxBytes?: number }} args
 * @returns {Promise<{ csv: string, rowCount: number, skipped: number }>}
 * @throws {ExportTooLargeError}
 */
async function buildExport({ db, uids, ticketIds = [], config, maxBytes = MAX_EXPORT_BYTES }) {
  const formSnap = await db.collection('config').doc('registration_form').get();
  const questions = activeQuestions(formSnap.exists ? formSnap.data() : null);
  const lines = [csvHeader(questions)];
  // The byte-order mark, the header and its line end.
  let bytes = Buffer.byteLength(joinCsv(lines));
  let skipped = 0;
  const add = (line) => {
    bytes += Buffer.byteLength(line) + 2;
    if (bytes > maxBytes) throw new ExportTooLargeError(maxBytes);
    lines.push(line);
  };
  const includeAnswers = questions.length > 0;
  for (let start = 0; start < uids.length; start += READ_CHUNK) {
    const chunk = uids.slice(start, start + READ_CHUNK);
    const refs = chunk.map((uid) => db.collection(USERS).doc(uid));
    const snaps = await db.getAll(...refs);
    const accounts = snaps.filter((snap) => snap.exists).map((snap) => ({ id: snap.id, data: snap.data() }));
    const { names, tickets, records, unclaimed } = await readStaffRegistration({ db, accounts, includeAnswers });
    const [ticketsOf, recordsOf, unclaimedOf] = [tickets, records, unclaimed].map((list) => Map.groupBy(list, ({ uid }) => uid));
    for (const snap of snaps) {
      if (!snap.exists) {
        skipped += 1;
        continue;
      }
      const rows = accountRows({
        user: snap.data() || {}, sharedName: names.get(snap.id) || '', tickets: ticketsOf.get(snap.id) ?? [],
        records: recordsOf.get(snap.id) ?? [], unclaimed: unclaimedOf.get(snap.id) ?? [],
      });
      for (const { record, ticket } of rows) add(csvLine(snap.data() || {}, config, questions, record, ticket));
    }
  }
  // Holders with no account follow, one line for each unclaimed ticket. A
  // ticket that was claimed or ended, or whose holder has an account now, is
  // skipped and counted, so nobody is in the file twice.
  for (let start = 0; start < ticketIds.length; start += READ_CHUNK) {
    const chunk = ticketIds.slice(start, start + READ_CHUNK);
    const { records, unclaimed } = await readStaffRegistration({ db, accounts: [], ticketIds: chunk, includeAnswers });
    const holders = new Map(unclaimed.filter(({ uid }) => !uid).map((ticket) => [ticket.id, ticket]));
    const answers = new Map(records.map((record) => [record.id, record]));
    for (const id of chunk) {
      const holder = holders.get(id);
      if (holder) add(csvLine({ email: holder.email }, config, questions, answers.get(id) ?? null,
        { ticketName: holder.name, ticketHolder: holder.name, ticketClaim: ticketClaimLabel([holder]) }));
      else skipped += 1;
    }
  }
  return { csv: joinCsv(lines), rowCount: lines.length - 1, skipped };
}

function createGetAttendeeRegistrationHandler({ db, auth, getConfig, log = console }) {
  return async function getAttendeeRegistration(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff', view: true });
    if (!verdict.ok) return sendError(res, verdict.status, verdict.code, verdict.message);
    try {
      const { names, records, unclaimed, tickets } = await readStaffRegistration({ db });
      const validTicketUids = [...new Set(tickets.filter((ticket) => ticket.status === 'valid' && ticket.uid).map((ticket) => ticket.uid))];
      const form = (await db.collection('config').doc('registration_form').get()).data() ?? null;
      const ticketLimits = await hasTicketLimits(db);
      res.set('Cache-Control', 'no-store');
      return res.status(200).json({
        ticketLimits, names: Object.fromEntries(names), records, form, validTicketUids,
        unclaimed: unclaimed.map((ticket) => ({ ...ticket, label: ticketClaimLabel([ticket]) })),
      });
    } catch (err) {
      log.error('getAttendeeRegistration: registration details could not be read', err);
      return internal(res, 'Registration details could not be read. Try again.');
    }
  };
}

/**
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           now?: () => Date, log?: Pick<Console, 'info'|'error'>, maxExportBytes?: number }} deps
 */
function createExportAttendeesHandler({
  db, auth, getConfig, now = () => new Date(), log = console, maxExportBytes = MAX_EXPORT_BYTES,
}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!verdict.ok) return sendError(res, verdict.status, verdict.code, verdict.message);

    const request = readExportRequest(req.body);
    if (!request.ok) return badRequest(res, request.errors.join('; '));

    const at = now();
    let csv;
    let rowCount;
    let skipped;
    try {
      const config = await getConfig();
      ({ csv, rowCount, skipped } = await buildExport({
        db, uids: request.uids, ticketIds: request.ticketIds, config, maxBytes: maxExportBytes,
      }));
    } catch (err) {
      // Refused before the audit row: no row, no file.
      if (err instanceof ExportTooLargeError) {
        return sendError(res, 413, 'too-large', `This export is larger than ${MAX_EXPORT_BYTES / 1024 / 1024} MB. Narrow the filter and export again.`);
      }
      log.error('exportAttendees: the accounts could not be read', err);
      return internal(res, 'The attendee list could not be read. Try again.');
    }

    // The audit row is written, and awaited, BEFORE the file leaves. No
    // row, no file.
    try {
      await db.collection(ADMIN_LOGS).doc().set({
        action: 'exportAttendees',
        docPath: USERS,
        uid: verdict.uid,
        email: verdict.email,
        at,
        details: { rowCount, filter: request.filter },
      });
    } catch (err) {
      log.error('exportAttendees: the admin_logs row could not be written; no file was sent', err);
      return internal(res, 'The export could not be recorded, so no file was made. Try again.');
    }

    log.info?.(`exportAttendees: ${rowCount} rows, ${skipped} skipped`);
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ filename: exportFilename(at), csv, rowCount, skipped });
  };
}

/** Deployable export: exportAttendees. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const { withEventCors } = require('../core/http.cjs');

  const buildAdminDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getEventConfig } = require('../core/config.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }) };
  };

  return {
    exportAttendees: onRequest({ region }, withEventCors(async (req, res) => {
      await createExportAttendeesHandler(buildAdminDeps())(req, res);
    })),
    getAttendeeRegistration: onRequest({ region }, withEventCors(async (req, res) => {
      await createGetAttendeeRegistrationHandler(buildAdminDeps())(req, res);
    })),
  };
}

module.exports = {
  createExportAttendeesHandler,
  createGetAttendeeRegistrationHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    EXPORT_COLUMNS,
    MAX_EXPORT_BYTES,
    MAX_EXPORT_ROWS,
    buildExport,
    STATUS_FILTER_VALUES,
    buildCsv,
    escapeCell,
    exportRow,
    exportFilename,
    readExportRequest,
  },
};
