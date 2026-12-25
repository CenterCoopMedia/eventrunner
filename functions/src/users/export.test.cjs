'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { makeFakeDb: makeBareFakeDb } = require('../cms/firestoreFake.cjs');
const {
  createExportAttendeesHandler,
  createGetAttendeeRegistrationHandler,
  internals: { escapeCell, EXPORT_COLUMNS, buildCsv },
} = require('./export.cjs');

// requireAdmin reads config/bootstrap LIVE from the db it is handed and
// fails closed on an absent document, so every fake carries it.
const ADMIN = 'admin@example.com';
const STAFF = 'staff@example.com';
const BOOTSTRAP_DOC = { adminEmails: [ADMIN], staffEmails: [STAFF] };
const makeFakeDb = (seed = {}) => makeBareFakeDb({ 'config/bootstrap': BOOTSTRAP_DOC, ...seed });

const QUIET = { warn() {}, error() {}, info() {} };
const T0 = new Date('2026-09-23T22:30:00.000Z');

const HEADER = [
  'Name', 'Email', 'Organization', 'Role', 'Registration status', 'Badges',
  'Past attendance', 'Social handles', 'Profile visibility', 'Name source', 'Ticket claim',
];

const BADGES_CONFIG = {
  categories: [
    {
      id: 'role',
      maxPicks: 3,
      badges: [
        { id: 'writer', label: 'Writer' },
        { id: 'editor', label: 'Editor' },
      ],
    },
  ],
};

function makeRes() {
  const res = {
    statusCode: null, body: null, headers: {},
    set(n, v) { res.headers[n] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(p) { res.body = p; return res; },
  };
  return res;
}

const auth = {
  async verifyIdToken(token) {
    const table = {
      admin: { uid: 'admin-1', email: ADMIN, email_verified: true },
      staff: { uid: 'staff-1', email: STAFF, email_verified: true },
      ada: { uid: 'uid-ada', email: 'ada@example.com', email_verified: true },
      'admin-unverified': { uid: 'admin-1', email: ADMIN, email_verified: false },
    };
    if (!table[token]) throw new Error('invalid token');
    return table[token];
  },
};

function configWith(features = {}) {
  return async () => ({ bootstrap: BOOTSTRAP_DOC, badges: BADGES_CONFIG, features });
}

const FILTER = { status: 'all', searched: false };

const req = (token, body = { uids: ['uid-ada'], filter: FILTER }, method = 'POST') => ({
  method,
  headers: token ? { authorization: `Bearer ${token}` } : {},
  body,
});

/**
 * Every field an account document can carry, private ones included, with
 * a value no exported column should ever contain.
 */
function fullAccount(overrides = {}) {
  return {
    uid: 'uid-ada',
    email: 'ada@example.com',
    displayName: 'Ada Quill',
    pronouns: 'PRIVATE-pronouns',
    bio: 'PRIVATE-bio',
    organization: 'The Weekly Ledger',
    jobTitle: 'Data editor',
    photoPath: 'profile-photos/uid-ada/PRIVATE-photo.jpg',
    socialHandles: { mastodon: '@ada@example.social', bluesky: '@ada.example.com' },
    badges: ['writer', 'not-configured'],
    customBadges: ['Night owl'],
    profileVisibility: 'attendees_only',
    profileComplete: true,
    registrationStatus: 'approved',
    approvalSource: 'PRIVATE-approval-source',
    speakerId: 'PRIVATE-speaker-id',
    role: 'PRIVATE-role',
    pastAttendance: ['2024', '2025'],
    createdAt: new Date('2020-01-02T03:04:05.000Z'),
    updatedAt: new Date('2021-01-02T03:04:05.000Z'),
    lastSeenAt: new Date('2022-01-02T03:04:05.000Z'),
    ...overrides,
  };
}

/**
 * RFC 4180 reader for the file the endpoint returns: quoted fields, doubled
 * quotes, commas and line breaks inside a quote, CRLF records. The test
 * reads the real file with it rather than trusting the builder.
 */
function parseCsv(text) {
  assert.ok(text.startsWith('\uFEFF'), 'the file starts with a byte-order mark');
  const body = text.slice(1);
  assert.ok(body.endsWith('\r\n'), 'the file ends with a CRLF');
  const rows = [];
  let row = [];
  let i = 0;
  while (i < body.length) {
    assert.equal(body[i], '"', `every cell is quoted (offset ${i})`);
    i += 1;
    let cell = '';
    for (;;) {
      if (body[i] === '"' && body[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (body[i] === '"') { i += 1; break; }
      cell += body[i];
      i += 1;
    }
    row.push(cell);
    if (body[i] === ',') { i += 1; continue; }
    assert.equal(body.slice(i, i + 2), '\r\n', 'records end with CRLF');
    i += 2;
    rows.push(row);
    row = [];
  }
  return rows;
}

function adminLogs(db) {
  return db.ids('admin_logs').map((id) => db.read('admin_logs', id));
}

async function run(db, request, { getConfig = configWith(), now = () => T0, maxExportBytes } = {}) {
  const res = makeRes();
  await createExportAttendeesHandler({ db, auth, getConfig, now, log: QUIET, maxExportBytes })(request, res);
  return res;
}

// ---------------------------------------------------------------------------
// The file: exactly the approved field set.
// ---------------------------------------------------------------------------

test('the columns are the approved fields, name source and ticket claim, in order', () => {
  assert.deepEqual(EXPORT_COLUMNS.map((column) => column.header), HEADER);
});

test('the real file carries exactly the approved fields: the header and every row, nothing else', async () => {
  const db = makeFakeDb({
    'users/uid-ada': fullAccount(),
    'users/uid-bo': fullAccount({
      uid: 'uid-bo',
      email: 'bo@example.com',
      displayName: 'Bo Reyes',
      organization: '',
      jobTitle: '',
      badges: [],
      customBadges: [],
      socialHandles: {},
      pastAttendance: [],
      registrationStatus: 'pending',
      profileVisibility: 'private',
    }),
  });

  const res = await run(db, req('admin', { uids: ['uid-ada', 'uid-bo'], filter: FILTER }));

  assert.equal(res.statusCode, 200);
  const rows = parseCsv(res.body.csv);
  assert.deepEqual(rows, [
    HEADER,
    [
      'Ada Quill',
      'ada@example.com',
      'The Weekly Ledger',
      'Data editor',
      'approved',
      // The unconfigured id is dropped; custom badges are off by default.
      'Writer',
      '2024; 2025',
      // Sorted by label.
      'bluesky: @ada.example.com; mastodon: @ada@example.social',
      'attendees_only',
      '',
      '',
    ],
    ['Bo Reyes', 'bo@example.com', '', '', 'pending', '', '', '', 'private', '', ''],
  ]);

  // Not one private value reaches the file, in any cell.
  for (const secret of [
    'PRIVATE', 'uid-ada', 'uid-bo', 'profile-photos', '2020', '2021', '2022', 'not-configured',
  ]) {
    assert.ok(!res.body.csv.includes(secret), `the file leaks ${secret}`);
  }
});

test('custom badges are exported only while the custom badges feature is on', async () => {
  const seed = { 'users/uid-ada': fullAccount() };

  const off = await run(makeFakeDb(seed), req('admin'));
  assert.equal(parseCsv(off.body.csv)[1][5], 'Writer');

  const on = await run(makeFakeDb(seed), req('admin'), { getConfig: configWith({ customBadges: true }) });
  assert.equal(parseCsv(on.body.csv)[1][5], 'Writer; Night owl');
});

test('social handles are sorted by label and non-string handles are dropped', async () => {
  const db = makeFakeDb({
    'users/uid-ada': fullAccount({
      socialHandles: { web: 'example.com/ada', bluesky: '@ada', mastodon: { url: 'x' }, linkedin: 7 },
    }),
  });
  const res = await run(db, req('admin'));
  assert.equal(parseCsv(res.body.csv)[1][7], 'bluesky: @ada; web: example.com/ada');
});

// ---------------------------------------------------------------------------
// Formula escaping.
// ---------------------------------------------------------------------------

test('each leading formula character gains an apostrophe', () => {
  for (const [value, expected] of [
    ['=HYPERLINK("http://example.com")', `"'=HYPERLINK(""http://example.com"")"`],
    ['+1 555 0100', `"'+1 555 0100"`],
    ['-2+3', `"'-2+3"`],
    ['@SUM(A1:A2)', `"'@SUM(A1:A2)"`],
    ['\t=1+1', `"'\t=1+1"`],
    ['\rcmd', `"'\rcmd"`],
    ['\ttext', `"'\ttext"`],
  ]) {
    assert.equal(escapeCell(value), expected, JSON.stringify(value));
  }
});

test('a formula character after leading whitespace is escaped too', () => {
  for (const [value, expected] of [
    [' =1+1', `"' =1+1"`],
    ['   +1', `"'   +1"`],
    ['\n-1', `"'\n-1"`],
    ['\u00a0@x', `"'\u00a0@x"`],
  ]) {
    assert.equal(escapeCell(value), expected, JSON.stringify(value));
  }
});

test('an inner formula character is not escaped', () => {
  assert.equal(escapeCell('a=b'), '"a=b"');
  assert.equal(escapeCell('Rae-Okonkwo'), '"Rae-Okonkwo"');
  assert.equal(escapeCell('rae@example.com'), '"rae@example.com"');
  assert.equal(escapeCell(''), '""');
});

test('quotes are doubled, and commas and line breaks stay inside the cell', () => {
  assert.equal(escapeCell('The "Weekly", Ledger'), '"The ""Weekly"", Ledger"');
  assert.equal(escapeCell('line one\r\nline two'), '"line one\r\nline two"');
});

test('every exported field is escaped in the real file, and a list cell is escaped once', async () => {
  const db = makeFakeDb({
    'users/uid-ada': fullAccount({
      displayName: '=cmd|"/C calc"!A0',
      email: '@evil@example.com',
      organization: '+Org, "quoted"',
      jobTitle: '-Editor',
      registrationStatus: '\tapproved',
      pastAttendance: ['=2024', '=2025'],
      socialHandles: { '=label': '=handle' },
      profileVisibility: '\rpublic',
    }),
  });

  const res = await run(db, req('admin'));
  assert.equal(res.statusCode, 200);
  const [, row] = parseCsv(res.body.csv);
  assert.deepEqual(row, [
    `'=cmd|"/C calc"!A0`,
    `'@evil@example.com`,
    `'+Org, "quoted"`,
    `'-Editor`,
    `'\tapproved`,
    'Writer',
    // Checked once, on the joined cell: the second entry is inside it.
    `'=2024; =2025`,
    `'=label: =handle`,
    `'\rpublic`,
    '',
    '',
  ]);
});

// ---------------------------------------------------------------------------
// The gate and the request.
// ---------------------------------------------------------------------------

test('refuses a wrong method, a stranger, an attendee, and an unverified admin', async () => {
  const db = makeFakeDb({ 'users/uid-ada': fullAccount() });

  assert.equal((await run(db, req('admin', undefined, 'GET'))).statusCode, 405);
  assert.equal((await run(db, req(null))).statusCode, 401);
  assert.equal((await run(db, req('ada'))).statusCode, 403);
  assert.equal((await run(db, req('admin-unverified'))).statusCode, 403);
  assert.deepEqual(adminLogs(db), []);
});

test('a staff admin may export: attendees are staff work', async () => {
  const db = makeFakeDb({ 'users/uid-ada': fullAccount() });
  const res = await run(db, req('staff'));
  assert.equal(res.statusCode, 200);
  assert.equal(adminLogs(db)[0].email, STAFF);
});

test('refuses an empty, oversized, or malformed uid list, a bad filter, and any other key', async () => {
  const db = makeFakeDb({ 'users/uid-ada': fullAccount() });
  const tooMany = Array.from({ length: 10001 }, (_, i) => `uid-${i}`);

  for (const [body, fragment] of [
    [{ uids: [], filter: FILTER }, 'uids: must list at least one attendee.'],
    [{ filter: FILTER }, 'uids: must list at least one attendee.'],
    [{ uids: tooMany, filter: FILTER }, 'uids: at most 10,000 attendees per export. Narrow the filter.'],
    [{ uids: ['uid-ada', 7], filter: FILTER }, 'uids[1]: must be an account id.'],
    [{ uids: ['users/uid-ada'], filter: FILTER }, 'uids[0]: must be an account id.'],
    [{ uids: ['uid-ada'] }, 'filter: must be an object'],
    [{ uids: ['uid-ada'], filter: { status: 'everyone', searched: false } }, 'filter.status: must be one of all, pending, ticketed, approved, revoked, unclaimed.'],
    [{ ticketIds: ['tickets/one'], filter: FILTER }, 'ticketIds[0]: must be a ticket id.'],
    [{ uids: tooMany.slice(1), ticketIds: ['one'], filter: FILTER }, 'uids: at most 10,000 attendees per export. Narrow the filter.'],
    [{ uids: ['uid-ada'], filter: { status: 'all', searched: 'yes' } }, 'filter.searched: must be true or false.'],
    [{ uids: ['uid-ada'], filter: { status: 'all', searched: true, query: 'ada' } }, 'filter.query: is not accepted.'],
    [{ uids: ['uid-ada'], filter: FILTER, query: 'Ada Quill' }, 'query: is not accepted.'],
    [['uid-ada'], 'body: must be a JSON object'],
  ]) {
    const res = await run(db, req('admin', body));
    assert.equal(res.statusCode, 400, JSON.stringify(body).slice(0, 80));
    assert.ok(res.body.error.message.includes(fragment), `${res.body.error.message} names ${fragment}`);
    assert.equal(res.body.csv, undefined);
  }
  assert.deepEqual(adminLogs(db), []);
});

test('exactly 10,000 uids is accepted', async () => {
  const db = makeFakeDb({ 'users/uid-ada': fullAccount() });
  const uids = ['uid-ada', ...Array.from({ length: 9999 }, (_, i) => `uid-missing-${i}`)];
  const res = await run(db, req('admin', { uids, filter: FILTER }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.rowCount, 1);
  assert.equal(res.body.skipped, 9999);
});

// ---------------------------------------------------------------------------
// The response and the audit row.
// ---------------------------------------------------------------------------

test('a 200 keeps request order, drops duplicates, skips absent accounts, and is never cached', async () => {
  const db = makeFakeDb({
    'users/uid-ada': fullAccount(),
    'users/uid-bo': fullAccount({ uid: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' }),
  });

  const res = await run(db, req('admin', {
    uids: ['uid-bo', 'uid-gone', 'uid-ada', 'uid-bo'],
    filter: FILTER,
  }));

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.body.filename, 'attendees-2026-09-23.csv');
  assert.equal(res.body.rowCount, 2);
  assert.equal(res.body.skipped, 1);
  const rows = parseCsv(res.body.csv);
  assert.deepEqual(rows.slice(1).map((row) => row[0]), ['Bo Reyes', 'Ada Quill']);
});

// Profile fields have no length limit in the rules, so ten thousand rows
// can still be a file too large to hold or send (connector review of PR
// 274). The file is refused by its size, before the audit row, and no
// account document is kept past the chunk it was read in.
test('a file past the byte limit is refused with 413, and no audit row or file is written', async () => {
  const db = makeFakeDb({
    'users/uid-ada': fullAccount({ organization: 'x'.repeat(1500) }),
    'users/uid-bo': fullAccount({ uid: 'uid-bo', displayName: 'Bo Reyes', organization: 'y'.repeat(1500) }),
  });
  const res = await run(db, req('admin', { uids: ['uid-ada', 'uid-bo'], filter: FILTER }), { maxExportBytes: 2000 });
  assert.equal(res.statusCode, 413);
  assert.equal(res.body.error.code, 'too-large');
  assert.match(res.body.error.message, /Narrow the filter/);
  assert.equal(res.body.csv, undefined);
  assert.deepEqual(adminLogs(db), []);
});

test('the file built a chunk at a time is the same file buildCsv writes', async () => {
  const accounts = {
    'users/uid-ada': fullAccount(),
    'users/uid-bo': fullAccount({ uid: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' }),
  };
  const db = makeFakeDb(accounts);
  const res = await run(db, req('admin', { uids: ['uid-ada', 'uid-bo'], filter: FILTER }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.csv, buildCsv([accounts['users/uid-ada'], accounts['users/uid-bo']], await configWith()()));
});

test('the filename carries the UTC date of the export', async () => {
  const db = makeFakeDb({ 'users/uid-ada': fullAccount() });
  // 23:30 in UTC-05:00 is already the next day in UTC.
  const res = await run(db, req('admin'), { now: () => new Date('2026-09-24T04:30:00.000Z') });
  assert.equal(res.body.filename, 'attendees-2026-09-24.csv');
});

test('writes exactly one audit row with the actor, the row count, and the filter, and never the search text', async () => {
  const db = makeFakeDb({ 'users/uid-ada': fullAccount() });

  const res = await run(db, req('admin', { uids: ['uid-ada'], filter: { status: 'approved', searched: true } }));

  assert.equal(res.statusCode, 200);
  const logs = adminLogs(db);
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0], {
    action: 'exportAttendees',
    docPath: 'users',
    uid: 'admin-1',
    email: ADMIN,
    at: T0,
    details: { rowCount: 1, filter: { status: 'approved', searched: true } },
  });
  assert.ok(!JSON.stringify(logs[0]).includes('Ada'), 'no attendee name in the audit row');
});

test('a failed audit write refuses the file: 500 and no csv', async () => {
  const db = makeFakeDb({ 'users/uid-ada': fullAccount() });
  const collection = db.collection.bind(db);
  db.collection = (name) => {
    if (name !== 'admin_logs') return collection(name);
    return {
      doc: () => ({
        async set() { throw new Error('admin_logs unavailable'); },
      }),
    };
  };

  const res = await run(db, req('admin'));

  assert.equal(res.statusCode, 500);
  assert.equal(res.body.csv, undefined);
  assert.equal(res.body.filename, undefined);
  assert.match(res.body.error.message, /could not be recorded/);
});

test('logs counts only, never a cell value', async () => {
  const db = makeFakeDb({ 'users/uid-ada': fullAccount() });
  const lines = [];
  const log = { info: (...args) => lines.push(args.join(' ')), error: (...args) => lines.push(args.join(' ')) };
  const res = makeRes();
  await createExportAttendeesHandler({ db, auth, getConfig: configWith(), now: () => T0, log })(req('admin'), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(lines, ['exportAttendees: 1 rows, 0 skipped']);
});

test('staff and the audited export share ticket names and unclaimed answers without attributing consent', async () => {
  const orderId = `ord_${'c'.repeat(40)}`;
  const ticketId = `${orderId}_0_0`;
  const db = makeFakeDb({
    'users/uid-ada': fullAccount({ displayName: '   ' }),
    'users/uid-bo': fullAccount({ uid: 'uid-bo', email: 'bo@example.com', displayName: 'Bo Reyes' }),
    'config/registration_form': { revision: 4, standard: { accessNeeds: { enabled: true }, photoConsent: { enabled: true } }, custom: [] },
    [`tickets/${ticketId}`]: { email: 'ada@example.com', firstName: 'Ada', lastName: 'Ticket Name', status: 'valid', orderId },
    [`ticket_orders/${orderId}`]: { seats: [{ externalId: ticketId, email: 'ada@example.com',
      answers: { accessNeeds: 'Ramp request', photoConsent: true, directoryListing: true } }] },
    'tickets/import-bo': { email: 'bo@example.com', firstName: 'Robert', status: 'valid' },
    'ticket_answer_holds/import-bo': { answers: { accessNeeds: 'Front row' } },
    'tickets/import-no-account': { email: 'guest@example.com', status: 'valid' },
    'ticket_answer_holds/import-no-account': { answers: { accessNeeds: 'Level access' } },
  });
  const read = createGetAttendeeRegistrationHandler({ db, auth, getConfig: configWith(), log: QUIET });
  const denied = makeRes();
  await read(req(null), denied);
  assert.equal(denied.statusCode, 401);
  const staff = makeRes();
  await read(req('admin'), staff);
  assert.equal(staff.statusCode, 200);
  assert.equal(staff.headers['Cache-Control'], 'no-store');
  assert.equal(staff.body.names['uid-ada'], 'Ada Ticket Name');
  assert.deepEqual(staff.body.records.find(({ id }) => id === ticketId).answers, { accessNeeds: 'Ramp request' });
  assert.equal(staff.body.records.find(({ id }) => id === 'import-no-account').uid, null);

  assert.deepEqual(staff.body.unclaimed.map(({ id, uid, label }) => [id, uid, label]).sort(), [
    ['import-bo', 'uid-bo', 'Ticket not yet claimed'],
    ['import-no-account', null, 'Ticket not yet claimed'],
    [ticketId, 'uid-ada', 'Ticket not yet claimed'],
  ]);

  const res = await run(db, req('admin', { uids: ['uid-ada', 'uid-bo'], ticketIds: ['import-no-account', 'gone'], filter: FILTER }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.rowCount, 3);
  assert.equal(res.body.skipped, 1);
  const [header, ada, bo, guest] = parseCsv(res.body.csv);
  const claim = header.indexOf('Ticket claim');
  assert.deepEqual([ada[claim], bo[claim], guest[claim]], Array(3).fill('Ticket not yet claimed'));
  assert.equal(guest[1], 'guest@example.com');
  assert.equal(guest[header.indexOf('Registration status')], '');
  assert.equal(guest[header.indexOf('Answer: Access needs')], 'Level access');
  assert.equal(ada[0], 'Ada Ticket Name');
  assert.equal(ada[header.indexOf('Name source')], 'Ticket holder');
  assert.equal(ada[header.indexOf('Answer: Access needs')], 'Ramp request');
  assert.equal(ada[header.indexOf('Answer: Photo consent')], '');
  assert.equal(bo[0], 'Bo Reyes');
  assert.equal(bo[header.indexOf('Answer: Access needs')], 'Front row');
  assert.equal(adminLogs(db).length, 1);
});

test('a holder who has an account by the time of the export is skipped, and so is a site-team address', async () => {
  const ticket = (email) => ({ email, status: 'valid', provider: 'manual' });
  const db = makeFakeDb({
    'users/uid-ada': fullAccount(),
    'users/uid-owner': { email: 'owner@example.com', role: 'site_team' },
    'tickets/joined': ticket('ada@example.com'),
    'tickets/owner': ticket('owner@example.com'),
    'tickets/guest': ticket('guest@example.com'),
  });
  const res = await run(db, req('admin', { uids: [], ticketIds: ['joined', 'owner', 'guest'], filter: FILTER }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.skipped, 2);
  assert.deepEqual(parseCsv(res.body.csv).slice(1).map((line) => line[1]), ['guest@example.com']);
});

// ADR 0008 §4: each registration question the form asks is one column,
// headed "Answer: …" so it is never mistaken for the account's own field.
test('the export adds one column per registration question, filled from each account\'s answers', async () => {
  const db = makeFakeDb({
    'users/uid-ada': fullAccount(),
    'users/uid-bo': fullAccount({ uid: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' }),
    'config/registration_form': {
      revision: 2,
      standard: { phone: { enabled: true }, dietary: { enabled: true, required: false }, accessNeeds: { enabled: true, required: false } },
      custom: [{ id: 'q_shirt', kind: 'one_choice', label: 'T-shirt size', choices: ['S', 'M'], required: false }],
    },
    'ticket_answers/t-ada': { ticketId: 't-ada', uid: 'uid-ada', answers: { phone: { entered: '+44 20 7946 0958', normalized: '+442079460958' }, dietary: { choices: ['Vegan', 'Other'], other: 'Low sodium' }, q_shirt: 'M' } },
    'ticket_answers/t-gone': { ticketId: 't-gone', uid: 'uid-gone', answers: { q_shirt: 'S' } },
    // Bo's refunded ticket comes second to his valid one; its answer was a
    // yes/no before the question became one choice, and still reads as one.
    'ticket_answers/t-bo-a': { ticketId: 't-bo-a', uid: 'uid-bo', ticketStatus: 'refunded', answers: { q_shirt: 'S' } },
    'ticket_answers/t-bo-b': { ticketId: 't-bo-b', uid: 'uid-bo', ticketStatus: 'valid', answers: { q_shirt: true },
      questions: [{ id: 'q_shirt', name: 'Shirt?', kind: 'yes_no', choices: [] }] },
  });
  const res = await run(db, req('admin', { uids: ['uid-ada', 'uid-bo'], filter: FILTER }));
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const [header, ada, bo] = parseCsv(res.body.csv);
  assert.deepEqual(header.slice(-4), ['Answer: Phone number', 'Answer: Dietary needs', 'Answer: Access needs', 'Answer: T-shirt size']);
  assert.deepEqual(ada.slice(-4), ["'+44 20 7946 0958", 'Vegan; Other: Low sodium', '', 'M']);
  assert.deepEqual(bo.slice(-4), ['', '', '', 'Yes']);
});

test('an account with answers on several valid tickets has a row for each, under its own ticket holder', async () => {
  const claimed = (firstName, lastName, status = 'valid') => ({ email: 'ada@example.com', firstName, lastName, status, claimedByUid: 'uid-ada' });
  const db = makeFakeDb({
    'users/uid-ada': fullAccount(),
    'users/uid-bo': fullAccount({ uid: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' }),
    'config/registration_form': { revision: 1, standard: { dietary: { enabled: true }, accessNeeds: { enabled: true } }, custom: [] },
    // The guest's ticket sorts first, so its answers must not read as Ada's.
    'tickets/t-1': claimed('Ben', '=Ode'),
    'ticket_answers/t-1': { ticketId: 't-1', uid: 'uid-ada', answers: { dietary: { choices: ['Other'], other: 'Nut allergy' }, accessNeeds: '=Ramp' } },
    'tickets/t-2': claimed('ada', 'quill'),
    'ticket_answers/t-2': { ticketId: 't-2', uid: 'uid-ada', answers: { dietary: { choices: ['Vegan'] } } },
    'tickets/t-3': claimed('Cy', 'Park', 'refunded'),
    'ticket_answers/t-3': { ticketId: 't-3', uid: 'uid-ada', answers: { dietary: { choices: ['Halal'] } } },
    // A valid ticket with no answers adds no row.
    'tickets/t-4': claimed('Dee', 'Lowe'),
  });
  const res = await run(db, req('admin', { uids: ['uid-ada', 'uid-bo'], filter: FILTER }));
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const [header, ...rows] = parseCsv(res.body.csv);
  const cells = (name) => rows.map((row) => row[header.indexOf(name)]);
  assert.deepEqual(cells('Name'), ['Ben =Ode', 'Ada Quill', 'Bo Reyes']);
  assert.deepEqual(cells('Name source'), ['Ticket holder', '', '']);
  assert.deepEqual(cells('Email'), ['ada@example.com', 'ada@example.com', 'bo@example.com']);
  assert.deepEqual(cells('Answer: Dietary needs'), ['Other: Nut allergy', 'Vegan', '']);
  assert.deepEqual(cells('Answer: Access needs'), ["'=Ramp", '', '']);
  assert.deepEqual([res.body.rowCount, res.body.skipped, adminLogs(db)[0].details.rowCount], [3, 0, 3]);
});

// Each case is one account: its profile name, then its tickets as
// [holder, answer, ticket fields]. A row is [name, name source, claim, answer].
async function rowsOfAccount(displayName, tickets, more = {}) {
  const docs = tickets.flatMap(([holder, answer, fields = {}], index) => {
    const [id, [firstName, lastName]] = [`t-${index}`, holder.split(' ')];
    const ticket = { email: 'ada@example.com', firstName, lastName, status: 'valid', claimedByUid: 'uid-ada', ...fields };
    const answers = { accessNeeds: answer };
    return [[`tickets/${id}`, ticket], ...(!answer ? [] : ticket.claimedByUid
      ? [[`ticket_answers/${id}`, { ticketId: id, uid: 'uid-ada', answers }]] : [[`ticket_answer_holds/${id}`, { answers }]])];
  });
  const res = await run(makeFakeDb({
    'users/uid-ada': fullAccount({ displayName }),
    'config/registration_form': { revision: 1, standard: { accessNeeds: { enabled: true } }, custom: [] },
    ...Object.fromEntries(docs), ...more,
  }), req('admin'));
  const [header, ...rows] = parseCsv(res.body.csv);
  assert.equal(res.body.rowCount, rows.length);
  assert.ok(rows.every((row) => row[1] === 'ada@example.com'));
  return rows.map((row) => ['Name', 'Name source', 'Ticket claim', 'Answer: Access needs'].map((name) => row[header.indexOf(name)]));
}

test('one answered ticket of several has its row under its own holder, and the account has its own row', async () => {
  const ben = ['Ben Ode', 'Ticket holder', '', 'Ramp'];
  const ada = ['Ada Quill', '', '', ''];
  assert.deepEqual(await rowsOfAccount('Ada Quill', [['Ada Quill'], ['Ben Ode', 'Ramp']]), [ada, ben]);
  assert.deepEqual(await rowsOfAccount('Ada Quill', [['Ada Quill'], ['Ben Ode', 'Ramp', { status: 'refunded' }]]), [ada, ben]);
  assert.deepEqual(await rowsOfAccount('', [['Ada Quill'], ['Ben Ode', 'Ramp']]), [['', '', '', ''], ben]);
  assert.deepEqual(await rowsOfAccount('Ada Quill', [['Ada Quill'], ['Ben Ode', 'Ramp'], ['Cy Park', 'Lift']]),
    [ada, ben, ['Cy Park', 'Ticket holder', '', 'Lift']]);
  // Nobody is left out, so there is no more row.
  assert.deepEqual(await rowsOfAccount('', [['Ada Quill', 'Lift'], ['Ben Ode', 'Ramp']]), [['Ada Quill', 'Ticket holder', '', 'Lift'], ben]);
  assert.deepEqual(await rowsOfAccount('Ána  Quill', [['Ana Quill', 'Lift'], ['Ben Ode', 'Ramp']]), [['Ána  Quill', '', '', 'Lift'], ben]);
  // Answers saved for the account, before the event had tickets, are its own.
  assert.deepEqual(await rowsOfAccount('Ada Quill', [['Ben Ode', 'Ramp'], ['Cy Park']],
    { 'ticket_answers/account-uid-ada': { ticketId: 'account-uid-ada', uid: 'uid-ada', answers: { accessNeeds: 'Lift' } } }), [['Ada Quill', '', '', 'Lift'], ben]);
});

test('a ticket with no name, one of several, leaves the name blank', async () => {
  const nameless = ['', '', '', 'Lift'];
  assert.deepEqual(await rowsOfAccount('', [['Ben Ode', 'Ramp'], ['', 'Lift']]), [['Ben Ode', 'Ticket holder', '', 'Ramp'], nameless]);
  assert.deepEqual(await rowsOfAccount('Ada Quill', [['Ada Quill', 'Ramp'], ['', 'Lift']]), [['Ada Quill', '', '', 'Ramp'], nameless]);
});

test('the claim label on the row of one ticket is for that ticket, and no label is lost', async () => {
  const waits = { claimedByUid: null };
  const label = 'Ticket not yet claimed';
  assert.deepEqual(await rowsOfAccount('Ada Quill', [['Ada Quill', 'Lift'], ['Ben Ode', 'Ramp', waits]]),
    [['Ada Quill', '', '', 'Lift'], ['Ben Ode', 'Ticket holder', label, 'Ramp']]);
  assert.deepEqual(await rowsOfAccount('Ada Quill', [['Ada Quill', 'Lift'], ['Ben Ode', '', waits]]),
    [['Ada Quill', '', label, ''], ['Ada Quill', '', '', 'Lift']]);
  assert.deepEqual(await rowsOfAccount('Ada Quill', [['Ada Quill', '', waits], ['Ben Ode', '', waits]]), [['Ada Quill', '', label, '']]);
});
