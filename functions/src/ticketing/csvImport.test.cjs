'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed (issue
// #186 review: it fails closed on an absent document), so every fake this
// file builds carries the document the file's getConfig describes.
const BOOTSTRAP_DOC = { adminEmails: ['admin@example.com'] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC, ...seed });
const { createOnTicketWritten } = require('./entitlement.cjs');
const {
  createTicketingImportCsvHandler,
  createTicketingListTicketsHandler,
  processImport,
  validateImportRequest,
  mapRow,
  internals,
} = require('./csvImport.cjs');

const QUIET = { warn() {}, error() {}, info() {} };
const T0 = new Date('2026-08-22T10:00:00.000Z');
const MAPPING = { email: 'Email', id: 'Order ID', name: 'Name', ticketClass: 'Type', status: 'Status' };

function makeRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    set(n, v) { res.headers[n] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(p) { res.body = p; return res; },
  };
  return res;
}

const ADMIN_EMAIL = 'admin@example.com';
function makeAuthDeps({ admin = true } = {}) {
  // The gate reads the admin list live off the db, so "not an admin" is a
  // token whose address is not on it.
  const email = admin ? ADMIN_EMAIL : 'stranger@example.com';
  const auth = { async verifyIdToken() { return { uid: 'admin-1', email, email_verified: true }; } };
  const getConfig = async () => ({ bootstrap: { adminEmails: [ADMIN_EMAIL] } });
  return { auth, getConfig };
}

function req({ body = {}, headers = { authorization: 'Bearer tok' }, method = 'POST' } = {}) {
  return { method, body, headers };
}

/** Commit the way the admin page does: dry run first, then confirm its version. */
async function commitPreviewed(handler, body) {
  const preview = makeRes();
  await handler(req({ body: { ...body, dryRun: true } }), preview);
  assert.equal(preview.statusCode, 200);
  const res = makeRes();
  await handler(req({ body: { ...body, dryRun: false, expectedVersion: preview.body.confirmationVersion } }), res);
  return res;
}

test('a confirmed ticket import refuses a changed target before writing any row', async () => {
  const db = makeFakeDb();
  const handler = createTicketingImportCsvHandler({ db, ...makeAuthDeps(), now: () => T0.getTime(), log: QUIET });
  const body = { mapping: MAPPING, rows: [
    { Email: 'first@example.test', 'Order ID': 'ticket-1' },
    { Email: 'second@example.test', 'Order ID': 'ticket-2' },
  ] };
  async function call(extra = {}) {
    const res = makeRes();
    await handler(req({ body: { ...body, ...extra } }), res);
    return res;
  }
  const original = (await call()).body.confirmationVersion;
  await db.collection('tickets').doc('ticket-2').set({ provider: 'manual', email: 'changed@example.test', status: 'valid' });
  const before = db.writes.length;
  const stale = await call({ dryRun: false, expectedVersion: original });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.body.error.code, 'stale-confirmation');
  assert.equal(db.writes.length, before);
  const expectedVersion = (await call()).body.confirmationVersion;
  const accepted = await call({ dryRun: false, expectedVersion });
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.body.created, 1);
  assert.equal(accepted.body.updated, 1);
});

test('a ticket import commit with no preview version is refused and writes no ticket', async () => {
  const db = makeFakeDb();
  const handler = createTicketingImportCsvHandler({ db, ...makeAuthDeps(), now: () => T0.getTime(), log: QUIET });
  const res = makeRes();
  await handler(req({ body: { mapping: MAPPING, dryRun: false, rows: [{ Email: 'a@example.com', 'Order ID': 'ord-1' }] } }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error.code, 'stale-confirmation');
  assert.deepEqual(db.ids('tickets'), []);
  assert.deepEqual(db.ids('admin_logs'), []);
  assert.equal(db.writes.length, 0);
});

/* ---------------------------------------------------------------- */
/* mapRow / validateImportRequest                                    */
/* ---------------------------------------------------------------- */

test('mapRow: id doubles as orderId when no separate order column is mapped', () => {
  const mapped = mapRow({ row: { Email: 'a@example.com', 'Order ID': 'ord-1' }, mapping: { email: 'Email', id: 'Order ID' } });
  assert.equal(mapped.ok, true);
  assert.equal(mapped.ticket.externalId, 'ord-1');
  assert.equal(mapped.ticket.orderId, 'ord-1');
  assert.equal(mapped.ticket.status, 'valid'); // unmapped status defaults to valid — an admin roster is asserted good
  assert.equal(mapped.ticket.ticketClassId, null);
});

test('mapRow keeps a separately mapped class ID and refuses a malformed ID without using the label', () => {
  const mapping = { ...MAPPING, ticketClassId: 'Type ID' };
  const row = { Email: 'riley@example.test', 'Order ID': 'seat-555', Type: 'Full event', 'Type ID': 'workshop-only' };
  const mapped = mapRow({ row, mapping });
  assert.equal(mapped.ok, true);
  assert.equal(mapped.ticket.ticketClass, 'Full event');
  assert.equal(mapped.ticket.ticketClassId, 'workshop-only');
  assert.equal(mapRow({ row: { ...row, 'Type ID': '../full' }, mapping }).ok, false);
  assert.equal(mapRow({ row, mapping: MAPPING }).ticket.ticketClassId, null);
});

test('mapRow: a distinct order column overrides the id-as-orderId default', () => {
  const mapped = mapRow({
    row: { Email: 'a@example.com', 'Ticket ID': 'tkt-1', 'Order #': 'ord-9' },
    mapping: { email: 'Email', id: 'Ticket ID', orderId: 'Order #' },
  });
  assert.equal(mapped.ticket.externalId, 'tkt-1');
  assert.equal(mapped.ticket.orderId, 'ord-9');
});

test('mapRow: missing email and missing id are both reported', () => {
  const mapped = mapRow({ row: {}, mapping: MAPPING });
  assert.equal(mapped.ok, false);
  assert.deepEqual(mapped.reasons, ['missing email', 'missing order/ticket id']);
});

test('mapRow: an invalid email shape is rejected', () => {
  const mapped = mapRow({ row: { Email: 'not-an-email', 'Order ID': 'ord-1' }, mapping: MAPPING });
  assert.equal(mapped.ok, false);
  assert.deepEqual(mapped.reasons, ['invalid email address']);
});

test('mapRow: a cell with anything beside one address is refused, and characters nobody sees are left out', () => {
  const read = (Email) => mapRow({ row: { Email, 'Order ID': 'ord-1' }, mapping: MAPPING });
  for (const cell of ['ada@example.com,', '<ada@example.com>', 'mailto:ada@example.com', 'Ada <ada@example.com>', 'ada@example.com;grace@example.com']) {
    assert.deepEqual(read(cell).reasons, ['invalid email address'], cell);
  }
  for (const cell of ['ada@example.com\u200b', '\ufeffAda@example.com', '\u200e ada@example.com \u2060', 'ada@exam\u00adple.com']) {
    assert.equal(read(cell).ticket?.email, 'ada@example.com', JSON.stringify(cell));
  }
});

test('mapRow: an id containing a slash is not usable as a document id', () => {
  const mapped = mapRow({ row: { Email: 'a@example.com', 'Order ID': 'a/b' }, mapping: MAPPING });
  assert.equal(mapped.ok, false);
  assert.ok(mapped.reasons[0].includes('not usable'));
});

test('mapRow: a name column splits into first/last when firstName/lastName are not mapped', () => {
  const mapped = mapRow({
    row: { Email: 'a@example.com', 'Order ID': 'ord-1', Name: 'Ada Lovelace' },
    mapping: MAPPING,
  });
  assert.equal(mapped.ticket.firstName, 'Ada');
  assert.equal(mapped.ticket.lastName, 'Lovelace');
});

test('mapRow: status aliases normalize the way the manual sheet actually spells them', () => {
  for (const [raw, expect] of Object.entries({ Paid: 'valid', REFUND: 'refunded', Canceled: 'cancelled', pending: 'pending_info' })) {
    const mapped = mapRow({
      row: { Email: 'a@example.com', 'Order ID': 'ord-1', Status: raw },
      mapping: MAPPING,
    });
    assert.equal(mapped.ticket.status, expect, `${raw} -> ${expect}`);
  }
});

test('validateImportRequest: requires mapping.email and mapping.id', () => {
  assert.equal(validateImportRequest({ mapping: {}, rows: [{}] }).ok, false);
  assert.equal(validateImportRequest({ mapping: { email: 'E' }, rows: [{}] }).ok, false);
  assert.equal(validateImportRequest({ mapping: { email: 'E', id: 'I' }, rows: [{}] }).ok, true);
});

test('validateImportRequest: refuses at preview a file too large to commit in one transaction', () => {
  const mapping = { email: 'E', id: 'I' };
  // 20 extra 400-character columns: about 4 MB of documents, 12 MB with
  // their index entries.
  const wide = (i) => ({ E: `p${i}@example.org`, I: `t${i}`, ...Object.fromEntries(Array.from({ length: 20 }, (_, c) => [`extra${c}`, 'x'.repeat(400)])) });
  const tooLarge = validateImportRequest({ mapping, rows: Array.from({ length: 500 }, (_, i) => wide(i)) });
  assert.equal(tooLarge.ok, false);
  assert.match(tooLarge.message, /Split it into smaller files/);
  // Rows that cannot be imported write nothing and do not count.
  const invalid = Array.from({ length: 500 }, (_, i) => ({ ...wide(i), E: 'not an address' }));
  assert.equal(validateImportRequest({ mapping, rows: invalid }).ok, true);
  // Cells past the stored cap do not count: only what the commit would write.
  const longCells = Array.from({ length: 500 }, (_, i) => ({ E: `p${i}@example.org`, I: `t${i}`, note: 'y'.repeat(100000) }));
  assert.equal(validateImportRequest({ mapping, rows: longCells }).ok, true);
  assert.equal(validateImportRequest({ mapping, rows: Array.from({ length: 500 }, (_, i) => ({ E: `p${i}@example.org`, I: `t${i}` })) }).ok, true);
});

test('validateImportRequest: rejects too many rows and non-array rows', () => {
  const mapping = { email: 'E', id: 'I' };
  assert.equal(validateImportRequest({ mapping, rows: 'nope' }).ok, false);
  assert.equal(validateImportRequest({ mapping, rows: [] }).ok, false);
  const tooMany = Array.from({ length: internals.MAX_IMPORT_ROWS + 1 }, () => ({}));
  assert.equal(validateImportRequest({ mapping, rows: tooMany }).ok, false);
});

test('validateImportRequest: dryRun defaults true, only an explicit false commits', () => {
  const mapping = { email: 'E', id: 'I' };
  assert.equal(validateImportRequest({ mapping, rows: [{}] }).dryRun, true);
  assert.equal(validateImportRequest({ mapping, rows: [{}], dryRun: false }).dryRun, false);
  assert.equal(validateImportRequest({ mapping, rows: [{}], dryRun: 'no' }).dryRun, true);
});

/* ---------------------------------------------------------------- */
/* processImport                                                     */
/* ---------------------------------------------------------------- */

test('processImport: classifies create, update, duplicate, and invalid rows', async () => {
  const db = makeFakeDb({
    'tickets/ord-existing': { email: 'existing@example.com', provider: 'manual', status: 'valid' },
  });
  const rows = [
    { Email: 'a@example.com', 'Order ID': 'ord-new' }, // create
    { Email: 'b@example.com', 'Order ID': 'ord-existing' }, // update
    { Email: 'A@example.com', 'Order ID': 'ord-new' }, // duplicate of row 0
    { Email: 'not-an-email', 'Order ID': 'ord-bad' }, // invalid
  ];
  const preview = await processImport({ db, mapping: MAPPING, rows });
  assert.deepEqual(preview.summary, { create: 1, update: 1, conflict: 0, duplicate: 1, invalid: 1 });
  assert.equal(preview.results.length, 4);
  assert.equal(preview.results[0].verdict, 'create');
  assert.equal(preview.results[1].verdict, 'update');
  assert.equal(preview.results[2].verdict, 'duplicate');
  assert.equal(preview.results[3].verdict, 'invalid');
  const { confirmationVersion, ...planned } = preview;
  const committed = await db.runTransaction((tx) => processImport({ db, tx, mapping: MAPPING, rows, commitAt: () => T0, expectedVersion: confirmationVersion }));
  assert.match(confirmationVersion, /^[a-f0-9]{64}$/);
  assert.deepEqual(committed, planned);
  assert.deepEqual(db.ids('tickets').sort(), ['ord-existing', 'ord-new']);
  assert.equal(db.read('tickets', 'ord-new').email, 'a@example.com');
  assert.equal(db.read('tickets', 'ord-existing').email, 'b@example.com');
});

/* ---------------------------------------------------------------- */
/* ticketingImportCsv handler                                        */
/* ---------------------------------------------------------------- */

test('ticketingImportCsv: non-admin is refused before anything is read', async () => {
  const db = makeFakeDb();
  const { auth, getConfig } = makeAuthDeps({ admin: false });
  const handler = createTicketingImportCsvHandler({ db, auth, getConfig, now: () => T0, log: QUIET });
  const res = makeRes();
  await handler(req({ body: { mapping: MAPPING, rows: [{ Email: 'a@example.com', 'Order ID': 'ord-1' }] } }), res);
  assert.equal(res.statusCode, 403);
});

test('ticketingImportCsv: GET is refused', async () => {
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingImportCsvHandler({ db: makeFakeDb(), auth, getConfig, now: () => T0, log: QUIET });
  const res = makeRes();
  await handler(req({ method: 'GET' }), res);
  assert.equal(res.statusCode, 405);
});

test('ticketingImportCsv: a bad mapping is a 400, not a 500', async () => {
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingImportCsvHandler({ db: makeFakeDb(), auth, getConfig, now: () => T0, log: QUIET });
  const res = makeRes();
  await handler(req({ body: { mapping: {}, rows: [{}] } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /mapping\.email/);
});

test('ticketingImportCsv: dry run writes nothing', async () => {
  const db = makeFakeDb();
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingImportCsvHandler({ db, auth, getConfig, now: () => T0, log: QUIET });
  const res = makeRes();
  await handler(req({
    body: {
      mapping: MAPPING,
      dryRun: true,
      rows: [
        { Email: 'a@example.com', 'Order ID': 'ord-1' },
        { Email: 'not-an-email', 'Order ID': 'ord-2' },
      ],
    },
  }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.dryRun, true);
  assert.deepEqual(res.body.summary, { create: 1, update: 0, conflict: 0, duplicate: 0, invalid: 1 });
  assert.deepEqual(db.ids('tickets'), []);
});

test('ticketingImportCsv: commit upserts through sync.cjs semantics and logs an admin action', async () => {
  const db = makeFakeDb();
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingImportCsvHandler({ db, auth, getConfig, eventId: 'server-event', now: () => T0, log: QUIET });
  const res = await commitPreviewed(handler, {
    mapping: { ...MAPPING, ticketClassId: 'Type ID' },
    eventId: 'browser-event',
    rows: [{ Email: 'A@Example.com', 'Order ID': 'ord-1', Name: 'Ada Lovelace', 'Type ID': 'workshop-only' }],
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.created, 1);
  assert.equal(res.body.updated, 0);

  const ticket = db.read('tickets', 'ord-1');
  assert.equal(ticket.email, 'a@example.com'); // lowercased by sync.cjs's normalizeTicket
  assert.equal(ticket.provider, 'manual');
  assert.equal(ticket.firstName, 'Ada');
  assert.equal(ticket.ticketClassId, 'workshop-only');
  assert.equal(ticket.eventId, 'server-event', 'the browser cannot choose the event scope');
  assert.equal(ticket.claimedByUid, null); // server-owned field, initialized on create
  assert.deepEqual(ticket.createdAt, T0);

  const logs = db.ids('admin_logs');
  assert.equal(logs.length, 1);
});

test('ticketingImportCsv: the default clock stores ticket dates as dates, not epoch numbers', async () => {
  // The handler shares one clock between the admin log (epoch milliseconds)
  // and the ticket upsert (a Date). With the deployed default, Date.now, the
  // upsert must still get a Date: Firestore sorts numbers before timestamps,
  // so a numeric createdAt breaks the list order and its cursor.
  const db = makeFakeDb();
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingImportCsvHandler({ db, auth, getConfig, log: QUIET });
  const res = await commitPreviewed(handler, { mapping: MAPPING, rows: [{ Email: 'a@example.com', 'Order ID': 'ord-1' }] });
  assert.equal(res.statusCode, 200);

  const ticket = db.read('tickets', 'ord-1');
  assert.ok(ticket.createdAt instanceof Date);
  assert.ok(ticket.updatedAt instanceof Date);
});

test('ticketingImportCsv: commit idempotence — re-importing the same file is a no-op update, not a duplicate write', async () => {
  const db = makeFakeDb();
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingImportCsvHandler({ db, auth, getConfig, now: () => T0, log: QUIET });
  const body = {
    mapping: MAPPING,
    rows: [{ Email: 'a@example.com', 'Order ID': 'ord-1' }],
  };

  assert.equal((await commitPreviewed(handler, body)).statusCode, 200);
  const firstCreatedAt = db.read('tickets', 'ord-1').createdAt;

  // Simulate the ticket having since been claimed — a re-import must not
  // unclaim it (§4.2 claim-preserving upsert, via sync.cjs).
  await db.collection('tickets').doc('ord-1').set({ claimedByUid: 'uid-1', claimedAt: T0 }, { merge: true });

  const res2 = await commitPreviewed(handler, body);
  assert.equal(res2.statusCode, 200);
  assert.equal(res2.body.created, 0);
  assert.equal(res2.body.updated, 1);

  const after = db.read('tickets', 'ord-1');
  assert.equal(after.claimedByUid, 'uid-1'); // survived the re-import
  assert.deepEqual(after.createdAt, firstCreatedAt); // createdAt survives too
  assert.equal(db.ids('tickets').length, 1); // no duplicate document
});

/** Ada and Grace have verified accounts, and Grace takes Ada's place in the file. */
function newHolderFixture(ticketOverrides, docs) {
  const people = { 'ada@example.com': 'uid-ada', 'grace@example.com': 'uid-grace' };
  const auth = {
    ...makeAuthDeps().auth,
    async getUserByEmail(email) { return { uid: people[email], email, emailVerified: true }; },
  };
  const db = makeFakeDb({
    'config/event': { historicalDemo: false },
    'users/uid-ada': { email: 'ada@example.com', registrationStatus: 'pending', approvalSource: null },
    'users/uid-grace': { email: 'grace@example.com', registrationStatus: 'pending', approvalSource: null },
    'tickets/T-1': ticket({ externalId: 'T-1', email: 'ada@example.com', ...ticketOverrides }),
    ...docs,
  });
  const lines = [];
  const handler = createTicketingImportCsvHandler({ db, auth, getConfig: makeAuthDeps().getConfig, now: () => T0, log: { ...QUIET, warn: (line) => lines.push(line) } });
  const trigger = createOnTicketWritten({ db, auth, env: {}, now: () => T0, log: QUIET });
  const body = { mapping: MAPPING, rows: [{ Email: 'grace@example.com', 'Order ID': 'T-1', Name: 'Grace Hopper' }] };
  return { db, handler, trigger, body, lines };
}

test('ticketingImportCsv: a ticket with a new email waits for that person, and access follows it', async () => {
  const { db, handler, trigger, body, lines } = newHolderFixture({ claimedByUid: 'uid-ada', claimedAt: T0 }, {
    'users/uid-ada': { email: 'ada@example.com', registrationStatus: 'approved', approvalSource: 'ticket' },
    'ticket_answers/T-1': { ticketId: 'T-1', uid: 'uid-ada', answers: { phone: '555 0100' }, ticketStatus: 'valid' },
  });
  const before = db.read('tickets', 'T-1');
  const preview = makeRes();
  await handler(req({ body: { ...body, dryRun: true } }), preview);
  assert.deepEqual(preview.body.rows[0].notes, [
    'This row gives the ticket to a new person. The current account loses the ticket and the answers saved with it.',
  ]);
  assert.equal(preview.body.accountsLosingTicket, 1);
  assert.deepEqual(db.read('tickets', 'T-1'), before);
  const committed = await commitPreviewed(handler, body);
  assert.equal(committed.statusCode, 200);
  assert.deepEqual(committed.body.rows, preview.body.rows);
  assert.equal(committed.body.accountsLosingTicket, 1);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /: T-1$/);
  assert.doesNotMatch(lines[0], /@/);

  const waiting = db.read('tickets', 'T-1');
  assert.equal(waiting.email, 'grace@example.com');
  assert.equal(waiting.claimedByUid, null);
  assert.equal(waiting.claimedAt, null);
  assert.equal(db.read('ticket_answers', 'T-1'), undefined);

  await trigger({ before, after: waiting });
  assert.equal(db.read('tickets', 'T-1').claimedByUid, 'uid-grace');
  assert.equal(db.read('users', 'uid-ada').registrationStatus, 'revoked');
  await trigger({ before: waiting, after: db.read('tickets', 'T-1') });
  assert.equal(db.read('users', 'uid-grace').registrationStatus, 'ticketed');
  assert.equal(db.read('ticket_answers', 'T-1'), undefined);
});

test('ticketingImportCsv: answers waiting with a ticket stay with the person they were given for', async () => {
  const { db, handler, trigger, body } = newHolderFixture({}, {
    // The hold as the registration import writes it.
    'ticket_answer_holds/T-1': { ticketId: 'T-1', answers: { phone: '555 0100' }, questions: [], formRevision: 1, ticketStatus: 'valid', updatedBy: 'import' },
  });
  const before = db.read('tickets', 'T-1');
  const committed = await commitPreviewed(handler, body);
  assert.equal(committed.statusCode, 200);
  assert.equal(committed.body.accountsLosingTicket, 0);
  assert.deepEqual(committed.body.rows[0].notes, [
    'This row gives the ticket to a new person. The answers waiting with the ticket are removed.',
  ]);
  await trigger({ before, after: db.read('tickets', 'T-1') });

  assert.equal(db.read('tickets', 'T-1').claimedByUid, 'uid-grace');
  assert.equal(db.read('ticket_answers', 'T-1'), undefined);
  assert.equal(db.read('ticket_answer_holds', 'T-1'), undefined);
});

test('ticketingImportCsv: answers saved after the preview refuse a commit that would remove them', async () => {
  const { db, handler, body } = newHolderFixture({}, {});
  const preview = makeRes();
  await handler(req({ body: { ...body, dryRun: true } }), preview);
  assert.equal(preview.body.rows[0].notes, undefined);
  const hold = { ticketId: 'T-1', holderEmail: 'ada@example.com', answers: { phone: '555 0100' } };
  await db.collection('ticket_answer_holds').doc('T-1').set(hold);
  const res = makeRes();
  await handler(req({ body: { ...body, dryRun: false, expectedVersion: preview.body.confirmationVersion } }), res);
  assert.equal(res.body.error.code, 'stale-confirmation');
  assert.equal(db.read('tickets', 'T-1').email, 'ada@example.com');
  assert.deepEqual(db.read('ticket_answer_holds', 'T-1'), hold);
});

test('ticketingImportCsv: rows that name different people for one ticket leave it unchanged', async () => {
  const answers = { ticketId: 'T-1', uid: 'uid-ada', answers: { phone: '555 0100' }, ticketStatus: 'valid' };
  const row = (Email, id = 'T-1') => ({ Email, 'Order ID': id, Name: 'Grace Hopper' });
  const { db, handler } = newHolderFixture({ claimedByUid: 'uid-ada', claimedAt: T0 }, { 'ticket_answers/T-1': answers });
  const before = db.read('tickets', 'T-1');
  const res = await commitPreviewed(handler, { mapping: MAPPING, rows: [
    row('grace@example.com'), row('ada@example.com'), row('grace@example.com'),
    // A new ticket is not made for one of two people either. An address that cannot be read may be the other one.
    row('grace@example.com', 'T-2'), row('ada@example.com,', 'T-2'),
    // A row with no address names nobody.
    row('grace@example.com', 'T-3'), row('', 'T-3'),
  ] });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.rows.map(({ verdict }) => verdict), ['conflict', 'conflict', 'conflict', 'conflict', 'invalid', 'create', 'invalid']);
  assert.deepEqual(res.body.rows.slice(0, 4).map(({ reasons }) => reasons[0]), [2, 1, 2, 5].map((n) =>
    `Row ${n} has another email for this ticket; the import left it unchanged.`));
  assert.deepEqual(db.read('tickets', 'T-1'), before);
  assert.deepEqual(db.read('ticket_answers', 'T-1'), answers);
  assert.deepEqual(db.ids('tickets').sort(), ['T-1', 'T-3']);
});

test('ticketingImportCsv: a new holder does not get the name or the row of the earlier one', async () => {
  const { db, handler } = newHolderFixture({ claimedByUid: 'uid-ada', claimedAt: T0, raw: { Phone: '555 0100', Email: 'ada@example.com' } }, {});
  const row = { Email: 'grace@example.com', 'Order ID': 'T-1' };
  const res = await commitPreviewed(handler, { mapping: { email: 'Email', id: 'Order ID' }, rows: [row] });
  assert.equal(res.body.rows[0].firstName, null);
  const stored = db.read('tickets', 'T-1');
  assert.equal(stored.firstName, null);
  assert.equal(stored.lastName, null);
  assert.deepEqual(stored.raw, row);
  assert.equal(stored.ticketClass, 'General');
  assert.deepEqual(stored.createdAt, T0);
});

test('ticketingImportCsv: a file whose changes do not fit in one transaction is refused at preview', async () => {
  const importOf = async (count) => {
    const ids = Array.from({ length: count }, (_, i) => `T-${i}`);
    const db = makeFakeDb(Object.fromEntries(ids.flatMap((id) => [
      [`tickets/${id}`, ticket({ externalId: id, claimedByUid: `uid-${id}` })],
      [`ticket_answers/${id}`, { ticketId: id, answers: {} }],
    ])));
    const handler = createTicketingImportCsvHandler({ db, ...makeAuthDeps(), now: () => T0, log: QUIET });
    const body = { mapping: MAPPING, rows: ids.map((id) => ({ Email: `new-${id}@example.com`, 'Order ID': id })) };
    const res = makeRes();
    await handler(req({ body: { ...body, dryRun: true } }), res);
    return { db, handler, body, res };
  };
  // Each row writes its ticket and deletes one answer record.
  const over = await importOf(251);
  assert.equal(over.res.statusCode, 400);
  assert.match(over.res.body.error.message, /Split it into smaller files/);
  const full = await importOf(250);
  assert.equal(full.res.statusCode, 200);
  const writes = full.db.writes.length;
  assert.equal((await commitPreviewed(full.handler, full.body)).statusCode, 200);
  assert.equal(full.db.writes.length - writes, 501, 'the import, and the log entry after it');
});

test('ticketingImportCsv: re-import preserves unmapped class and status in the same ticket scope', async () => {
  const eventId = 'server-event';
  const claimed = ticket({ eventId, ticketClassId: 'workshop-only', claimedByUid: 'uid-1' });
  const db = makeFakeDb({
    'tickets/claimed': claimed,
    'tickets/pending': { ...claimed, status: 'pending_info' },
    'tickets/other-event': { ...claimed, eventId: 'other-event' },
    'tickets/other-provider': { ...claimed, provider: 'eventbrite' },
  });
  const handler = createTicketingImportCsvHandler({ db, ...makeAuthDeps(), eventId, now: () => T0, log: QUIET });
  const mapping = { email: 'Email', id: 'Order ID', name: 'Name' };
  const row = (id, cells = {}) => ({ Email: 'a@example.com', 'Order ID': id, Name: 'Ada Byron', ...cells });
  const rows = ['claimed', 'pending', 'other-event', 'other-provider', 'new'].map((id) => row(id));
  const runImport = async (body) => {
    const res = makeRes();
    await handler(req({ body }), res);
    assert.equal(res.statusCode, 200);
    return res.body;
  };

  const preview = await runImport({ mapping, rows, dryRun: true });
  assert.equal(db.read('tickets', 'claimed').lastName, 'Lovelace');
  const committed = await runImport({ mapping, rows, dryRun: false, expectedVersion: preview.confirmationVersion });
  assert.deepEqual(committed.rows, preview.rows);
  assert.equal(committed.rows[1].status, 'pending_info');
  assert.equal(db.read('tickets', 'pending').status, 'pending_info');
  assert.equal(db.read('tickets', 'pending').ticketClassId, 'workshop-only');
  assert.equal(db.read('tickets', 'claimed').ticketClassId, 'workshop-only');
  assert.equal(db.read('tickets', 'claimed').ticketClass, 'General');
  assert.equal(db.read('tickets', 'claimed').orderId, 'ord-1');
  assert.equal(db.read('tickets', 'claimed').claimedByUid, 'uid-1');
  assert.equal(db.read('tickets', 'claimed').lastName, 'Byron');
  assert.deepEqual(committed.rows.map((r) => r.verdict), ['update', 'update', 'update', 'conflict', 'create']);
  assert.deepEqual(db.read('tickets', 'other-provider'), { ...claimed, provider: 'eventbrite' });
  for (const id of ['other-event', 'new']) {
    assert.equal(db.read('tickets', id).ticketClassId, null);
    assert.equal(db.read('tickets', id).ticketClass, null);
    assert.equal(db.read('tickets', id).orderId, id);
  }
  assert.equal(db.read('tickets', 'new').status, 'valid');

  const second = {
    mapping: { ...mapping, ticketClassId: 'Type ID', status: 'Status' },
    rows: [row('claimed', { 'Type ID': '' }), row('pending', { 'Type ID': 'day-pass', Status: 'Paid' })],
  };
  const secondPreview = await runImport({ ...second, dryRun: true });
  await runImport({ ...second, dryRun: false, expectedVersion: secondPreview.confirmationVersion });
  assert.equal(db.read('tickets', 'claimed').ticketClassId, null);
  assert.equal(db.read('tickets', 'pending').ticketClassId, 'day-pass');
  assert.equal(db.read('tickets', 'pending').status, 'valid');
});

test('ticketingImportCsv: a row naming a Stripe or Eventbrite ticket leaves it unchanged in preview and commit', async () => {
  const stripe = ticket({ provider: 'stripe', email: 'buyer@example.com', orderId: 'pi_1', eventId: 'server-event' });
  const eventbrite = ticket({ provider: 'eventbrite', email: 'eb@example.com', orderId: 'eb-order', eventId: 'server-event' });
  const manual = ticket({ eventId: 'server-event' });
  const seed = { 'tickets/stripe-1': stripe, 'tickets/eb-1': eventbrite, 'tickets/manual-1': manual };
  const rows = ['stripe-1', 'eb-1', 'manual-1', 'new-1'].map((id) => ({ Email: 'staff-edit@example.com', 'Order ID': id }));
  const reasons = {
    'stripe-1': [0, 'This ticket came from Stripe; the import left it unchanged.'],
    'eb-1': [1, 'This ticket came from Eventbrite; the import left it unchanged.'],
  };

  for (const confirmed of [false, true]) {
    const db = makeFakeDb(seed);
    const handler = createTicketingImportCsvHandler({ db, ...makeAuthDeps(), eventId: 'server-event', now: () => T0, log: QUIET });
    const preview = makeRes();
    await handler(req({ body: { mapping: MAPPING, rows, dryRun: true } }), preview);
    assert.deepEqual(preview.body.summary, { create: 1, update: 1, conflict: 2, duplicate: 0, invalid: 0 });
    const body = { mapping: MAPPING, rows, dryRun: false };
    if (confirmed) body.expectedVersion = preview.body.confirmationVersion;
    const commit = makeRes();
    await handler(req({ body }), commit);
    if (!confirmed) {
      // A commit that never confirmed the preview is refused and writes nothing.
      assert.equal(commit.statusCode, 409);
      assert.equal(commit.body.error.code, 'stale-confirmation');
      assert.equal(db.writes.length, 0);
      assert.deepEqual(db.ids('tickets').sort(), ['eb-1', 'manual-1', 'stripe-1']);
      continue;
    }
    assert.equal(commit.statusCode, 200);
    assert.deepEqual(commit.body.rows, preview.body.rows);
    for (const [id, [index, reason]] of Object.entries(reasons)) {
      const row = commit.body.rows.find((r) => r.externalId === id);
      assert.deepEqual(row, { index, verdict: 'conflict', externalId: id, email: 'staff-edit@example.com', reasons: [reason] });
    }
    assert.deepEqual(db.read('tickets', 'stripe-1'), stripe);
    assert.deepEqual(db.read('tickets', 'eb-1'), eventbrite);
    assert.equal(db.read('tickets', 'manual-1').email, 'staff-edit@example.com');
    assert.equal(db.read('tickets', 'new-1').provider, 'manual');
  }
});

test('ticketingImportCsv: each mapping projects the values a re-import stores', async (t) => {
  const externalId = 'ticket-1';
  const original = {
    externalId, email: 'ada@example.com', orderId: 'order-1', firstName: 'Ada', lastName: 'Lovelace',
    ticketClass: 'General', ticketClassId: 'general', purchasedAt: '2026-08-01',
    status: 'pending_info', quantity: 2,
  };
  const required = { id: 'Ticket', email: 'Email' };
  const cells = { Ticket: externalId, Email: original.email };
  const cases = [
    ['orderId', 'order-2', { orderId: 'order-2' }, { orderId: externalId }],
    ['firstName', 'Grace', { firstName: 'Grace' }, { firstName: null }],
    ['lastName', 'Hopper', { lastName: 'Hopper' }, { lastName: null }],
    ['name', 'Grace Hopper', { firstName: 'Grace', lastName: 'Hopper' }, { firstName: null, lastName: null }],
    ['ticketClass', 'Workshop', { ticketClass: 'Workshop' }, { ticketClass: null }],
    ['ticketClassId', 'workshop', { ticketClassId: 'workshop' }, { ticketClassId: null }],
    ['purchasedAt', '2026-08-02', { purchasedAt: '2026-08-02' }, { purchasedAt: null }],
    ['status', 'Refunded', { status: 'refunded' }, { status: 'valid' }],
  ];

  async function verify(mapping, row, expected, overrides = {}) {
    const before = ticket({ ...original, ...overrides, raw: { Previous: 'retained' } });
    const db = makeFakeDb({ [`tickets/${externalId}`]: before });
    const handler = createTicketingImportCsvHandler({ db, ...makeAuthDeps(), now: () => T0, log: QUIET });
    const preview = makeRes();
    await handler(req({ body: { mapping, rows: [row], dryRun: true } }), preview);
    assert.equal(preview.statusCode, 200);
    assert.deepEqual(db.read('tickets', externalId), before);

    const commit = makeRes();
    await handler(req({ body: { mapping, rows: [row], dryRun: false, expectedVersion: preview.body.confirmationVersion } }), commit);
    assert.equal(commit.statusCode, 200);
    assert.equal(commit.body.updated, 1);
    assert.deepEqual(commit.body.rows, preview.body.rows);
    assert.deepEqual(preview.body.rows, [{ index: 0, verdict: 'update', ...expected }]);
    const stored = db.read('tickets', externalId);
    for (const [field, value] of Object.entries(expected)) {
      assert.equal(stored[field], value, field);
    }
    // The earlier row belongs to the earlier holder.
    assert.deepEqual(stored.raw, expected.email === before.email ? { Previous: 'retained', ...row } : row);
  }

  for (const [field, value, mapped, empty] of cases) {
    await t.test(field, async () => {
      await verify(required, { ...cells, Value: value }, original);
      await verify({ ...required, [field]: 'Value' }, { ...cells, Value: value }, { ...original, ...mapped });
      await verify({ ...required, [field]: 'Value' }, { ...cells, Value: '' }, { ...original, ...empty });
    });
  }

  await t.test('email updates while the ticket ID selects the record', async () => {
    await verify(required, { ...cells, Email: 'GRACE@example.com' }, { ...original, email: 'grace@example.com', firstName: null, lastName: null });
    const db = makeFakeDb({ [`tickets/${externalId}`]: original });
    const handler = createTicketingImportCsvHandler({ db, ...makeAuthDeps(), log: QUIET });
    for (const [field, column] of Object.entries(required)) {
      const { [field]: omitted, ...mapping } = required;
      let expectedVersion;
      for (const dryRun of [true, false]) {
        const unmapped = makeRes();
        await handler(req({ body: { mapping, rows: [cells], dryRun } }), unmapped);
        assert.equal(unmapped.statusCode, 400, omitted);

        const empty = makeRes();
        await handler(req({ body: { mapping: required, rows: [{ ...cells, [column]: '' }], dryRun, expectedVersion } }), empty);
        assert.equal(empty.statusCode, 200);
        assert.equal(empty.body.rows[0].verdict, 'invalid');
        expectedVersion = empty.body.confirmationVersion;
      }
    }
    assert.deepEqual(db.read('tickets', externalId), original);
    assert.deepEqual(db.ids('tickets'), [externalId]);
  });

  await t.test('full name is used only when both direct name cells are empty', async () => {
    const mapping = { ...required, firstName: 'First', name: 'Full' };
    await verify(mapping, { ...cells, First: 'Grace', Full: 'Katherine Johnson' }, { ...original, firstName: 'Grace' });
    await verify(mapping, { ...cells, First: '', Full: 'Katherine Johnson' }, { ...original, firstName: 'Katherine', lastName: 'Johnson' });
    await verify(mapping, { ...cells, First: '', Full: 'Katherine' }, { ...original, firstName: 'Katherine', lastName: null });
  });

  await t.test('a blank status cannot reactivate a cancelled ticket', async () => {
    const cancelled = { status: 'cancelled' };
    await verify({ ...required, status: 'Status' }, { ...cells, Status: '' }, { ...original, ...cancelled }, cancelled);
  });
});

test('ticketingImportCsv: too many rows is refused with a clear cap message', async () => {
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingImportCsvHandler({ db: makeFakeDb(), auth, getConfig, now: () => T0, log: QUIET });
  const res = makeRes();
  const rows = Array.from({ length: internals.MAX_IMPORT_ROWS + 1 }, (_, i) => ({ Email: `a${i}@example.com`, 'Order ID': `ord-${i}` }));
  await handler(req({ body: { mapping: MAPPING, rows } }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /rows/);
});

/* ---------------------------------------------------------------- */
/* ticketingListTickets handler                                      */
/* ---------------------------------------------------------------- */

function ticket(overrides = {}) {
  return {
    orderId: 'ord-1', email: 'a@example.com', firstName: 'Ada', lastName: 'Lovelace',
    ticketClass: 'General', quantity: 1, status: 'valid', provider: 'manual',
    claimedByUid: null, claimedAt: null, createdAt: T0, updatedAt: T0,
    ...overrides,
  };
}

test('ticketingListTickets: non-admin refused', async () => {
  const { auth, getConfig } = makeAuthDeps({ admin: false });
  const handler = createTicketingListTicketsHandler({ db: makeFakeDb(), auth, getConfig, log: QUIET });
  const res = makeRes();
  await handler(req({ body: {} }), res);
  assert.equal(res.statusCode, 403);
});

test('ticketingListTickets: exact externalId lookup short-circuits filters', async () => {
  const db = makeFakeDb({ 'tickets/tkt-1': ticket() });
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingListTicketsHandler({ db, auth, getConfig, log: QUIET });
  const res = makeRes();
  await handler(req({ body: { externalId: 'tkt-1' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.tickets.length, 1);
  assert.equal(res.body.tickets[0].id, 'tkt-1');

  const miss = makeRes();
  await handler(req({ body: { externalId: 'nope' } }), miss);
  assert.deepEqual(miss.body.tickets, []);
});

test('ticketingListTickets: filters by email and status, newest first', async () => {
  const later = new Date(T0.getTime() + 60_000);
  const db = makeFakeDb({
    'tickets/tkt-1': ticket({ email: 'a@example.com', status: 'valid', createdAt: T0 }),
    'tickets/tkt-2': ticket({ email: 'a@example.com', status: 'refunded', createdAt: later }),
    'tickets/tkt-3': ticket({ email: 'b@example.com', status: 'valid', createdAt: T0 }),
  });
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingListTicketsHandler({ db, auth, getConfig, log: QUIET });

  const byEmail = makeRes();
  await handler(req({ body: { email: 'A@Example.com' } }), byEmail);
  assert.equal(byEmail.body.tickets.length, 2);
  assert.equal(byEmail.body.tickets[0].id, 'tkt-2'); // newest first

  const byStatus = makeRes();
  await handler(req({ body: { status: 'valid' } }), byStatus);
  assert.equal(byStatus.body.tickets.length, 2);
  assert.ok(byStatus.body.tickets.every((t) => t.status === 'valid'));
});

test('ticketingListTickets: a stored Firestore Timestamp reads as an ISO string and gives a cursor', async () => {
  // The Admin SDK returns a Timestamp, not a Date, for a stored date.
  const stored = (date) => ({ toMillis: () => date.getTime(), toDate: () => date });
  const db = makeFakeDb({
    'tickets/tkt-1': ticket({ createdAt: stored(T0), updatedAt: stored(T0), claimedAt: stored(T0) }),
  });
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingListTicketsHandler({ db, auth, getConfig, log: QUIET });

  const res = makeRes();
  await handler(req({ body: { limit: 1 } }), res);
  assert.equal(res.body.tickets.length, 1);
  assert.equal(res.body.tickets[0].createdAt, T0.toISOString());
  assert.equal(res.body.tickets[0].updatedAt, T0.toISOString());
  assert.equal(res.body.tickets[0].claimedAt, T0.toISOString());
  assert.equal(res.body.nextCursor, T0.toISOString());
});

test('ticketingListTickets: an invalid status is a 400', async () => {
  const { auth, getConfig } = makeAuthDeps();
  const handler = createTicketingListTicketsHandler({ db: makeFakeDb(), auth, getConfig, log: QUIET });
  const res = makeRes();
  await handler(req({ body: { status: 'bogus' } }), res);
  assert.equal(res.statusCode, 400);
});
