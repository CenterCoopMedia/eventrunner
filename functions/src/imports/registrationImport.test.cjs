'use strict';

// The Registrations import type (ADR 0008 §7): manual tickets with the
// registration answers held until each attendee claims.
const test = require('node:test');
const assert = require('node:assert/strict');

const { runImport, internals: { valueDigest } } = require('./recordImport.cjs');
const registrationImport = require('./registrationImport.cjs');
const { claimTicket } = require('../ticketing/registration.cjs');
const { registrationAnswered } = require('shared/registrationForm');
const { makeDb, previewAndCommit, callImport, writtenCollections } = require('./importTestKit.cjs');

const FORM = {
  standard: { organization: { enabled: true, required: true }, photoConsent: { enabled: true, required: true } },
  custom: [{ id: 'q_meal', kind: 'one_choice', label: 'Lunch', choices: ['Fish', 'Vegetable'], required: false }],
  revision: 3,
};
const MAPPING = {
  externalId: 'Ticket', email: 'Email', firstName: 'First', lastName: 'Last', ticketClass: 'Type',
  'answer:organization': 'Newsroom', 'answer:q_meal': 'Lunch',
};
const ROW = { Ticket: 'REG-1', Email: 'Ada@Example.org', First: 'Ada', Last: 'Lovelace', Type: 'Full pass', Newsroom: 'Gazette', Lunch: 'fish' };
const body = (rows = [ROW], mapping = MAPPING) => ({ type: 'registrations', mapping, rows });

function withProvider(name, fn) {
  return async () => {
    const before = process.env.EVENT_TICKETING_PROVIDER;
    process.env.EVENT_TICKETING_PROVIDER = name;
    try { await fn(); } finally {
      if (before === undefined) delete process.env.EVENT_TICKETING_PROVIDER;
      else process.env.EVENT_TICKETING_PROVIDER = before;
    }
  };
}
const dbWithForm = (seed = {}) => makeDb({ 'config/registration_form': FORM, 'users/uid-ada': { registrationStatus: 'pending' }, ...seed });

test('a new row makes a valid manual ticket and holds its answers, unclaimed', withProvider('manual', async () => {
  const db = dbWithForm();
  const dry = await callImport(db, { ...body(), dryRun: true });
  assert.equal(dry.statusCode, 200, JSON.stringify(dry.body));
  assert.deepEqual(dry.body.summary, { create: 1, update: 0, unchanged: 0, error: 0 });
  assert.equal(db.ids('tickets').length, 0, 'a preview writes nothing');
  const { commit } = await previewAndCommit(db, body());
  assert.equal(commit.statusCode, 200);
  const ticket = db.read('tickets', 'REG-1');
  assert.equal(ticket.provider, 'manual');
  assert.equal(ticket.status, 'valid');
  assert.equal(ticket.email, 'ada@example.org');
  assert.equal(ticket.ticketClass, 'Full pass');
  assert.equal(ticket.claimedByUid, null);
  const hold = db.read('ticket_answer_holds', 'REG-1');
  assert.deepEqual(hold.answers, { organization: 'Gazette', q_meal: 'Fish' });
  assert.equal(hold.formRevision, 3);
  assert.deepEqual(hold.questions.map((question) => question.id), ['organization', 'q_meal']);
  // A required question the file leaves out is not an error: the attendee answers it later.
  assert.equal(db.ids('ticket_answers').length, 0, 'answers belong to an account, so none before a claim');
}));

test('after the site deleted its attendee accounts, neither a preview nor a commit stores a person', withProvider('manual', async () => {
  const closed = { timezone: 'America/New_York', days: [{ date: '2026-10-21' }], accountsDeletedOn: '2027-10-21' };
  const refused = await callImport(dbWithForm({ 'config/event': closed }), { ...body(), dryRun: true });
  assert.deepEqual([refused.statusCode, refused.body.error.code], [403, 'accounts-deleted']);
  // A deletion that begins between the first look and the row.
  const db = dbWithForm({ 'config/event': closed });
  const { results } = await runImport({ db, importer: registrationImport, type: 'registrations', mapping: MAPPING, rows: [ROW], dryRun: false, actor: { email: 'desk@example.org' } });
  assert.deepEqual([results[0].verdict, results[0].reasons], ['error', ['This event is over, and the accounts were deleted on October 21, 2027.']]);
  assert.deepEqual([db.ids('tickets'), db.ids('ticket_answer_holds'), db.ids('record_imports')], [[], [], []]);
}));

test('the claim moves held answers to the account and removes the hold', withProvider('manual', async () => {
  const db = dbWithForm();
  await previewAndCommit(db, body());
  const result = await claimTicket({ db, externalId: 'REG-1', uid: 'uid-ada', email: 'ada@example.org' });
  assert.equal(result.claimed, true);
  const record = db.read('ticket_answers', 'REG-1');
  assert.equal(record.uid, 'uid-ada');
  assert.deepEqual(record.answers, { organization: 'Gazette', q_meal: 'Fish' });
  assert.equal(record.updatedBy, 'import');
  assert.equal(db.read('ticket_answer_holds', 'REG-1'), undefined);
}));

test('an international phone from the protected staff export imports privately, re-imports and survives claim', withProvider('manual', async () => {
  const db = dbWithForm({ 'config/registration_form': { ...FORM, standard: { ...FORM.standard, phone: { enabled: true } } } });
  const input = body([{ ...ROW, Phone: "'+44 20 7946 0958" }], { ...MAPPING, 'answer:phone': 'Phone' });
  const { commit } = await previewAndCommit(db, input);
  assert.equal(commit.statusCode, 200, JSON.stringify(commit.body));
  const phone = { entered: '+44 20 7946 0958', normalized: '+442079460958' };
  assert.deepEqual(db.read('ticket_answer_holds', 'REG-1').answers.phone, phone);
  const again = await previewAndCommit(db, input);
  assert.equal(again.commit.body.summary.unchanged, 1);
  await claimTicket({ db, externalId: 'REG-1', uid: 'uid-ada', email: 'ada@example.org' });
  assert.deepEqual(db.read('ticket_answers', 'REG-1').answers.phone, phone);
  assert.equal(db.read('ticket_answer_holds', 'REG-1'), undefined);
  assert.equal(db.read('users', 'uid-ada').phone, undefined);
}));

test('an answer the attendee saved before the claim wins over the held one', withProvider('manual', async () => {
  const db = dbWithForm();
  await previewAndCommit(db, body());
  await db.collection('ticket_answers').doc('REG-1').set({ ticketId: 'REG-1', uid: 'uid-ada', answers: { organization: 'Own words' } });
  await claimTicket({ db, externalId: 'REG-1', uid: 'uid-ada', email: 'ada@example.org' });
  assert.deepEqual(db.read('ticket_answers', 'REG-1').answers, { organization: 'Own words' });
  assert.equal(db.read('ticket_answer_holds', 'REG-1'), undefined);
}));

test('a re-import changes nothing; a new file value lands unless the attendee changed it', withProvider('manual', async () => {
  const db = dbWithForm();
  await previewAndCommit(db, body());
  const again = await previewAndCommit(db, body());
  assert.deepEqual(again.commit.body.summary, { create: 0, update: 0, unchanged: 1, error: 0 });

  await claimTicket({ db, externalId: 'REG-1', uid: 'uid-ada', email: 'ada@example.org' });
  // The attendee changed their newsroom; the file changes lunch.
  await db.collection('ticket_answers').doc('REG-1').set({ answers: { organization: 'Courier', q_meal: 'Fish' } }, { merge: true });
  const changed = await previewAndCommit(db, body([{ ...ROW, Newsroom: 'Herald', Lunch: 'Vegetable' }]));
  const row = changed.commit.body.rows[0];
  assert.equal(row.verdict, 'update');
  assert.ok(row.notes.some((note) => /answer:organization/.test(note)), JSON.stringify(row.notes));
  assert.deepEqual(db.read('ticket_answers', 'REG-1').answers, { organization: 'Courier', q_meal: 'Vegetable' });
  assert.equal(db.read('ticket_answers', 'REG-1').uid, 'uid-ada');
}));

test('a re-import keeps a ticket finished when its holder left photo consent blank', withProvider('manual', async () => {
  const form = { ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true, required: false } } };
  const holder = { uid: 'uid-ada', email: 'ada@example.org' };
  const answered = (db) => registrationAnswered(db.read('ticket_answers', 'REG-1'), form, holder);
  // Saved by the holder: with the list of what they were asked, and from before that list.
  for (const [saved, expected] of [[{ holderAsked: ['photoConsent'] }, true], [{}, true], [{ holderAsked: [] }, false]]) {
    const db = dbWithForm({ 'config/registration_form': form });
    await previewAndCommit(db, body());
    await claimTicket({ db, externalId: 'REG-1', uid: 'uid-ada', email: 'ada@example.org' });
    assert.equal(answered(db), false);
    const { holderAsked: _claimed, ...record } = db.read('ticket_answers', 'REG-1');
    await db.collection('ticket_answers').doc('REG-1').set({ ...record, answerRevision: 1, updatedBy: 'ada@example.org', ...saved });
    const { commit } = await previewAndCommit(db, body([{ ...ROW, Lunch: 'Vegetable' }]));
    assert.equal(commit.body.rows[0].verdict, 'update');
    assert.equal(db.read('ticket_answers', 'REG-1').answers.q_meal, 'Vegetable');
    assert.equal(answered(db), expected);
  }
}));

test('an import keeps a ticket and its answers intact when the row names a different address', withProvider('manual', async () => {
  const db = dbWithForm();
  await previewAndCommit(db, body());
  const correctedEmail = 'corrected@example.org';
  await db.collection('tickets').doc('REG-1').set({ email: correctedEmail }, { merge: true });
  const savedTicket = db.read('tickets', 'REG-1');
  const savedHold = db.read('ticket_answer_holds', 'REG-1');
  const changed = { ...ROW, First: 'Grace', Newsroom: 'Herald', Lunch: 'Vegetable' };

  const unlinked = dbWithForm({ 'tickets/REG-1': savedTicket });
  for (const target of [db, unlinked]) {
    const before = target.writes.length;
    const { preview, commit } = await previewAndCommit(target, body([changed]));
    for (const result of [preview, commit]) {
      assert.equal(result.body.rows[0].verdict, 'error');
      assert.match(result.body.rows[0].reasons[0], /email: .*different address/);
    }
    assert.deepEqual(writtenCollections(target, before), ['admin_logs']);
  }
  assert.deepEqual(db.read('tickets', 'REG-1'), savedTicket);
  assert.deepEqual(db.read('ticket_answer_holds', 'REG-1'), savedHold);

  const corrected = await previewAndCommit(db, body([{ ...changed, Email: correctedEmail }]));
  assert.equal(corrected.commit.body.rows[0].verdict, 'update');
  assert.equal(db.read('tickets', 'REG-1').firstName, 'Grace');
  assert.deepEqual(db.read('ticket_answer_holds', 'REG-1').answers, { organization: 'Herald', q_meal: 'Vegetable' });
}));

test('the email of a claimed ticket never changes by import', withProvider('manual', async () => {
  const db = dbWithForm();
  await previewAndCommit(db, body());
  await claimTicket({ db, externalId: 'REG-1', uid: 'uid-ada', email: 'ada@example.org' });
  const moved = await previewAndCommit(db, body([{ ...ROW, Email: 'someone@example.org' }]));
  assert.equal(moved.commit.body.rows[0].verdict, 'error');
  assert.match(moved.commit.body.rows[0].reasons.join(' '), /claimed/);
  assert.equal(db.read('tickets', 'REG-1').email, 'ada@example.org');
}));

test('bad cells, unknown questions and bad ids are row errors that name the field', withProvider('manual', async () => {
  const db = dbWithForm();
  const res = await callImport(db, { ...body([
    { ...ROW, Lunch: 'Soup' },
    { ...ROW, Ticket: 'REG-2', Email: 'not-an-email' },
    { ...ROW, Ticket: 'bad/id' },
  ]), dryRun: true });
  const reasons = res.body.rows.map((row) => row.reasons.join(' '));
  assert.match(reasons[0], /answer:q_meal/);
  assert.match(reasons[1], /email/);
  assert.match(reasons[2], /externalId/);
  const unknown = await callImport(db, { ...body([ROW], { ...MAPPING, 'answer:q_gone': 'Lunch' }), dryRun: true });
  assert.equal(unknown.statusCode, 200);
  assert.match(unknown.body.rows[0].reasons.join(' '), /answer:q_gone: the registration form does not ask this question/);
}));

test('another ticketing provider refuses every row and writes nothing', withProvider('stripe', async () => {
  const db = dbWithForm();
  const before = db.writes.length;
  const { preview, commit } = await previewAndCommit(db, body());
  assert.equal(preview.body.rows[0].verdict, 'error');
  assert.match(preview.body.rows[0].reasons[0], /manual/);
  assert.equal(commit.body.summary.error, 1);
  assert.deepEqual(writtenCollections(db, before).filter((name) => name !== 'admin_logs'), []);
}));

test('a new email on an unclaimed ticket drops the old answers: a new email is a new person', withProvider('manual', async () => {
  const db = dbWithForm();
  await previewAndCommit(db, body());
  // Only the ticket ID and email are mapped: the old answers must not pass to the new address.
  const moved = await previewAndCommit(db, body([{ Ticket: 'REG-1', Email: 'carl@example.org' }], { externalId: 'Ticket', email: 'Email' }));
  assert.equal(moved.commit.body.rows[0].verdict, 'update');
  assert.equal(db.read('tickets', 'REG-1').email, 'carl@example.org');
  assert.equal(db.read('ticket_answer_holds', 'REG-1'), undefined);
  await claimTicket({ db, externalId: 'REG-1', uid: 'uid-carl', email: 'carl@example.org' });
  assert.equal(db.read('ticket_answers', 'REG-1'), undefined);

  // With answers on the same row, the hold holds only those.
  await previewAndCommit(db, body([{ ...ROW, Ticket: 'REG-2' }]));
  await previewAndCommit(db, body([{ ...ROW, Ticket: 'REG-2', Email: 'dee@example.org', Newsroom: '', Lunch: 'Vegetable' }]));
  assert.deepEqual(db.read('ticket_answer_holds', 'REG-2').answers, { q_meal: 'Vegetable' });
}));

test('an email cell with characters nobody sees is the same person, and one with anything else is refused', withProvider('manual', async () => {
  const db = dbWithForm();
  await previewAndCommit(db, body());
  await db.collection('ticket_answer_holds').doc('REG-1').set({ answers: { organization: 'Herald' } }, { merge: true });
  const onlyEmail = (Email) => body([{ Ticket: 'REG-1', Email }], { externalId: 'Ticket', email: 'Email' });
  const held = db.read('ticket_answer_holds', 'REG-1');
  await previewAndCommit(db, onlyEmail('ada@example.org\u200b'));
  assert.deepEqual(db.read('ticket_answer_holds', 'REG-1'), held);
  // A ticket, and its import record, stored before such characters were left out.
  await db.collection('tickets').doc('REG-1').set({ email: 'ada@example.org\u200b' }, { merge: true });
  const [key] = db.ids('record_imports');
  await db.collection('record_imports').doc(key).set({ values: { email: valueDigest('ada@example.org\u200b') } }, { merge: true });
  await previewAndCommit(db, onlyEmail('ada@example.org\u200b'));
  assert.equal(db.read('tickets', 'REG-1').email, 'ada@example.org');
  assert.deepEqual(db.read('ticket_answer_holds', 'REG-1'), held);
  for (const cell of ['<ada@example.org>', 'mailto:ada@example.org', 'ada@example.org,']) {
    const refused = await previewAndCommit(db, onlyEmail(cell));
    assert.deepEqual(refused.preview.body.rows[0].reasons, ['email: enter a valid email address'], cell);
  }
  assert.deepEqual(db.read('ticket_answer_holds', 'REG-1'), held);
}));

test('the directory question cannot be imported: the attendee chooses their listing', withProvider('manual', async () => {
  const db = makeDb({ 'config/registration_form': { ...FORM, standard: { ...FORM.standard, directoryListing: { enabled: true } } } });
  const res = await callImport(db, { ...body([{ ...ROW, Listing: 'public' }], { ...MAPPING, 'answer:directoryListing': 'Listing' }), dryRun: true });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error.message, /answer:directoryListing/);
}));

test('an imported ticket carries its ID as the order reference, so the claim page finds it', withProvider('manual', async () => {
  const db = dbWithForm();
  await previewAndCommit(db, body());
  assert.equal(db.read('tickets', 'REG-1').orderId, 'REG-1');
}));

test('an update keeps the saved question for answers the import did not change', withProvider('manual', async () => {
  const db = dbWithForm();
  await previewAndCommit(db, body());
  // The lunch question changes kind after the answer was held.
  await db.collection('config').doc('registration_form').set({
    ...FORM, revision: 4, custom: [{ id: 'q_meal', kind: 'short_text', label: 'Lunch notes' }],
  });
  const updated = await previewAndCommit(db, body([{ ...ROW, Newsroom: 'Herald' }], { externalId: 'Ticket', email: 'Email', 'answer:organization': 'Newsroom' }));
  assert.equal(updated.commit.body.rows[0].verdict, 'update');
  const hold = db.read('ticket_answer_holds', 'REG-1');
  assert.deepEqual(hold.answers, { organization: 'Herald', q_meal: 'Fish' });
  assert.equal(hold.questions.find((question) => question.id === 'q_meal').kind, 'one_choice');
}));

test('an update leaves an unchanged answer held without a question without one, so its wording stays not recorded', withProvider('manual', async () => {
  const db = dbWithForm();
  await previewAndCommit(db, body());
  const held = db.read('ticket_answer_holds', 'REG-1');
  await db.collection('ticket_answer_holds').doc('REG-1').set({ ...held, questions: held.questions.filter((question) => question.id !== 'q_meal') });
  await previewAndCommit(db, body([{ ...ROW, Newsroom: 'Herald' }], { externalId: 'Ticket', email: 'Email', 'answer:organization': 'Newsroom' }));
  const hold = db.read('ticket_answer_holds', 'REG-1');
  assert.deepEqual(hold.answers, { organization: 'Herald', q_meal: 'Fish' });
  assert.deepEqual(hold.questions.map((question) => question.id), ['organization']);
}));
