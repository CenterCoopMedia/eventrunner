'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSaveTicketAnswersHandler } = require('./ticketAnswers.cjs');
const { claimTicket } = require('./registration.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { registrationAnswered } = require('shared/registrationForm');

const bootstrap = { adminEmails: ['operator@example.test'], staffEmails: ['staff@example.test'] };
const auth = { async verifyIdToken(token) {
  return { uid: token, email: `${token}@example.test`, email_verified: true };
} };
const FORM = {
  revision: 4,
  standard: { organization: { enabled: true, required: true }, dietary: { enabled: true }, directoryListing: { enabled: true } },
  custom: [{ id: 'q_shirt', kind: 'one_choice', label: 'T-shirt size', choices: ['S', 'M'], required: false }],
};
const OPEN_EVENT = { timezone: 'America/New_York', announcedAt: '2026-01-01T09:00', registration: { closesAt: '2027-05-01T17:00' }, days: [] };
const CLOSED_EVENT = { ...OPEN_EVENT, registration: { closesAt: '2026-10-01T17:00' } };
const NOW = Date.parse('2026-11-03T15:00:00Z');

function world(extra = {}) {
  return makeFakeDb({
    'config/bootstrap': bootstrap,
    'config/registration_form': FORM,
    'tickets/t-1': { externalId: 't-1', status: 'valid', claimedByUid: 'ada', email: 'ada@example.test' },
    'tickets/t-2': { externalId: 't-2', status: 'refunded', claimedByUid: 'ada' },
    'users/ada': { uid: 'ada', profileVisibility: 'attendees_only' },
    ...extra,
  });
}
async function save(db, token, body, { event = OPEN_EVENT, features = {}, providerName = 'manual' } = {}) {
  const res = { statusCode: null, body: null, headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await createSaveTicketAnswersHandler({ db, auth, getConfig: async () => ({ bootstrap, event, features }), now: () => NOW, providerName, log: { error() {}, warn() {} } })({
    method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body,
  }, res);
  return res;
}
const ANSWERS = { organization: ' Example News ', dietary: { choices: ['Vegan'] }, directoryListing: 'private', q_shirt: 'M' };
const { directoryListing: _holderAnswer, ...STAFF_ANSWERS } = ANSWERS;

test('the ticket holder saves checked answers privately, and the directory answer sets the profile', async () => {
  const db = world();
  const res = await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: ANSWERS });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const stored = db.read('ticket_answers', 't-1');
  assert.equal(stored.uid, 'ada');
  assert.equal(stored.formRevision, 4);
  assert.deepEqual(stored.answers, { organization: 'Example News', dietary: { choices: ['Vegan'], other: null }, directoryListing: 'private', q_shirt: 'M' });
  assert.equal(db.read('users', 'ada').profileVisibility, 'private');
});

test('a replay returns the original receipt without writing, even after the form changes and registration closes', async () => {
  const db = world();
  const request = { ticketId: 't-1', formRevision: 4, answers: ANSWERS, expectedAnswerRevision: null, requestId: 'first-save' };
  const first = await save(db, 'ada', request);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.answerRevision, 1);
  await db.collection('config').doc('registration_form').update({ revision: 5 });
  await db.collection('users').doc('ada').update({ profileVisibility: 'attendees_only' });
  const writes = db.writes.length;

  const replay = await save(db, 'ada', request, { event: CLOSED_EVENT });
  assert.equal(replay.statusCode, 200);
  assert.deepEqual(replay.body, first.body);
  const reused = await save(db, 'ada', { ...request, answers: { ...ANSWERS, organization: 'Different' } });
  assert.equal(reused.statusCode, 409);
  assert.equal(reused.body.error.code, 'answers-changed');
  assert.equal((await save(db, 'bo', request)).statusCode, 403);
  assert.equal(db.writes.length, writes);
  assert.equal(db.read('users', 'ada').profileVisibility, 'attendees_only');
});

test('neither an old replay nor a different stale request can overwrite a newer save', async () => {
  const db = world();
  const first = { ticketId: 't-1', formRevision: 4, answers: ANSWERS, expectedAnswerRevision: null, requestId: 'first-save' };
  const stale = { ...first, requestId: 'stale-save' };
  assert.equal((await save(db, 'ada', first)).statusCode, 200);
  const newer = { ticketId: 't-1', formRevision: 4, answers: { ...ANSWERS, organization: 'New answer' } };
  assert.equal((await save(db, 'staff', newer)).statusCode, 200);
  const writes = db.writes.length;

  for (const request of [first, stale]) {
    const res = await save(db, 'ada', request);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error.code, 'answers-changed');
  }
  assert.equal(db.writes.length, writes);
  assert.equal(db.read('ticket_answers', 't-1').answers.organization, 'New answer');
  assert.equal(db.read('ticket_answers', 't-1').answerRevision, 2);
  assert.equal(db.read('users', 'ada').profileVisibility, 'private');
});

test('public listing can be chosen only while enabled and survives a later unrelated edit', async () => {
  const db = world();
  const body = { ticketId: 't-1', formRevision: 4, answers: { ...ANSWERS, directoryListing: 'public' } };
  assert.equal((await save(db, 'ada', body)).statusCode, 400);
  assert.equal(db.read('users', 'ada').profileVisibility, 'attendees_only');
  assert.equal((await save(db, 'ada', body, { features: { publicAttendeeProfiles: true } })).statusCode, 200);
  assert.equal((await save(db, 'ada', { ...body, answers: { ...body.answers, organization: 'Other News' } })).statusCode, 200);
  assert.equal(db.read('users', 'ada').profileVisibility, 'public');
});

test('the same directory answer sets the profile when it is chosen again, and otherwise takes the profile setting', async () => {
  const db = world();
  const body = { ticketId: 't-1', formRevision: 4, answers: ANSWERS };
  const publish = () => db.collection('users').doc('ada').set({ profileVisibility: 'public' }, { merge: true });
  await save(db, 'ada', body);
  await publish();
  await save(db, 'ada', { ...body, reanswered: ['directoryListing'] });
  assert.equal(db.read('users', 'ada').profileVisibility, 'private');
  await publish();
  // A page opened before the profile changed sends the old answer again.
  const repeated = await save(db, 'ada', body);
  assert.equal(repeated.body.answers.directoryListing, 'public');
  assert.equal(db.read('ticket_answers', 't-1').answers.directoryListing, 'public');
  assert.equal(db.read('users', 'ada').profileVisibility, 'public');
});

test('a profile hidden on the profile page stays hidden when another answer is edited', async () => {
  const db = world();
  const listed = { ...ANSWERS, directoryListing: 'attendees_only' };
  await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: listed });
  assert.equal(db.read('users', 'ada').profileVisibility, 'attendees_only');
  await db.collection('users').doc('ada').set({ profileVisibility: 'private' }, { merge: true });
  // The page sends every saved answer again, the old directory answer included.
  await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: { ...listed, organization: 'New Desk' } });
  assert.equal(db.read('ticket_answers', 't-1').answers.organization, 'New Desk');
  assert.equal(db.read('users', 'ada').profileVisibility, 'private');
  // A new choice still counts.
  await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: { ...listed, directoryListing: 'private' } });
  await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: listed });
  assert.equal(db.read('users', 'ada').profileVisibility, 'attendees_only');
});

test('registration answers keep the first valid attendee locale across later edits', async () => {
  const db = world();
  const event = { ...OPEN_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const body = { ticketId: 't-1', formRevision: 4, answers: ANSWERS };
  assert.equal((await save(db, 'ada', { ...body, lang: 'es' }, { event })).statusCode, 200);
  assert.equal((await save(db, 'ada', { ...body, lang: 'en' }, { event })).statusCode, 200);
  assert.equal((await save(db, 'staff', body, { event })).statusCode, 200);
  assert.equal(db.read('users', 'ada').registrationLanguage, 'es');
  assert.equal(db.read('ticket_answers', 't-1').registrationLanguage, 'es');
  assert.equal(db.read('users_public', 'ada'), undefined);
});

test('answers saved from a Spanish page keep the Spanish words, and a save in English of the same answers keeps them', async () => {
  const db = world();
  const event = { ...OPEN_EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const body = { ticketId: 't-1', formRevision: 4, answers: ANSWERS };
  assert.equal((await save(db, 'ada', { ...body, lang: 'es' }, { event })).statusCode, 200);
  const directory = () => db.read('ticket_answers', 't-1').questions.find((question) => question.id === 'directoryListing');
  assert.equal(directory().label, 'Directorio de asistentes');
  assert.equal(directory().language, 'es');
  assert.equal((await save(db, 'ada', { ...body, lang: 'en' }, { event })).statusCode, 200);
  assert.equal(directory().label, 'Directorio de asistentes');
  // A site without Spanish keeps English words, whatever the request says.
  const english = world();
  assert.equal((await save(english, 'ada', { ...body, lang: 'es' })).statusCode, 200);
  assert.equal(english.read('ticket_answers', 't-1').questions.find((question) => question.id === 'directoryListing').language, 'en');
});

test('phone is normalized in private answers and never copied into account or public profile records', async () => {
  const originalUser = { uid: 'ada', profileVisibility: 'public', displayName: 'Ada' };
  const publicUser = { displayName: 'Ada', profileVisibility: 'public' };
  const db = world({
    'config/registration_form': { ...FORM, standard: { phone: { enabled: true, required: true } } },
    'users/ada': originalUser,
    'users_public/ada': publicUser,
  });
  const res = await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: { phone: { entered: '(201) 555-0123', normalized: 'forged' } } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual(db.read('ticket_answers', 't-1').answers.phone, { entered: '(201) 555-0123', normalized: '2015550123' });
  assert.deepEqual(db.read('users', 'ada'), originalUser);
  assert.deepEqual(db.read('users_public', 'ada'), publicUser);
  assert.equal((await save(db, 'bo', { ticketId: 't-1', formRevision: 4, answers: { phone: '2015550123' } })).statusCode, 403);
  const bad = await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: { phone: 'call me' } });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body.error.message, /answers\.phone: Enter a phone number/);
});

test('nobody else may answer for a ticket, and staff may', async () => {
  const db = world();
  assert.equal((await save(db, 'bo', { ticketId: 't-1', formRevision: 4, answers: ANSWERS })).statusCode, 403);
  assert.equal((await save(db, 'bo', { ticketId: 'missing', formRevision: 4, answers: ANSWERS })).statusCode, 403, 'a missing ticket answers like someone else\'s');
  assert.equal((await save(db, null, { ticketId: 't-1', formRevision: 4, answers: ANSWERS })).statusCode, 401);
  assert.equal(db.read('ticket_answers', 't-1'), undefined);
  assert.equal((await save(db, 'staff', { ticketId: 't-1', formRevision: 4, answers: STAFF_ANSWERS })).statusCode, 200);
  assert.equal(db.read('ticket_answers', 't-1').updatedBy, 'staff@example.test');
});

test('answers are refused after registration closes, for a changed form, a bad answer or a ticket that is not valid', async () => {
  const db = world();
  const closed = await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: ANSWERS }, { event: CLOSED_EVENT });
  assert.equal(closed.statusCode, 409);
  assert.equal(closed.body.error.code, 'registration-closed');
  assert.equal((await save(db, 'staff', { ticketId: 't-1', formRevision: 4, answers: STAFF_ANSWERS }, { event: CLOSED_EVENT })).statusCode, 200, 'staff can still correct answers');
  const db2 = world();
  const stale = await save(db2, 'ada', { ticketId: 't-1', formRevision: 3, answers: ANSWERS });
  assert.equal(stale.body.error.code, 'form-changed');
  const bad = await save(db2, 'ada', { ticketId: 't-1', formRevision: 4, answers: { ...ANSWERS, organization: '', q_gone: 'x' } });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body.error.message, /answers\.organization: Answer this question\./);
  assert.match(bad.body.error.message, /answers\.q_gone: This question is no longer asked\./);
  assert.equal((await save(db2, 'ada', { ticketId: 't-2', formRevision: 4, answers: ANSWERS })).body.error.code, 'ticket-not-valid');
  assert.equal(db2.read('ticket_answers', 't-1'), undefined);
});

const { syncAnswerStatus } = require('./ticketAnswers.cjs');

test('staff answers for an unclaimed ticket wait in a hold and reach the account at claim', async () => {
  const orderId = `ord_${'a'.repeat(40)}`;
  const id = `${orderId}_0_0`;
  const db = world({
    'config/event': { historicalDemo: false },
    'users/bo': { uid: 'bo' },
    [`tickets/${id}`]: { externalId: id, orderId, status: 'valid', claimedByUid: null, email: 'Bo@example.test' },
    [`ticket_orders/${orderId}`]: { registrationFormRevision: 3, registrationQuestions: [{ id: 'photoConsent' }, { id: 'q_old', name: 'Old question' }],
      seats: [{ externalId: id, email: 'bo@example.test', answers: { photoConsent: true, q_old: 'Kept', q_shirt: 'S' } }] },
  });
  const { directoryListing: _holderOnly, ...given } = ANSWERS;
  assert.equal((await save(db, 'bo', { ticketId: id, formRevision: 4, answers: given })).statusCode, 403, 'the holder claims first');
  const consent = await save(db, 'staff', { ticketId: id, formRevision: 4, answers: ANSWERS });
  assert.equal(consent.statusCode, 400);
  assert.match(consent.body.error.message, /Only the ticket holder/);
  assert.equal(db.read('ticket_answer_holds', id), undefined);

  const res = await save(db, 'staff', { ticketId: id, formRevision: 4, answers: given, requestId: 'staff-save', expectedAnswerRevision: null });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.answerRevision, 1);
  assert.equal((await save(db, 'staff', { ticketId: id, formRevision: 4, answers: given, requestId: 'staff-save', expectedAnswerRevision: null })).body.answerRevision, 1, 'a replay writes nothing');
  const hold = db.read('ticket_answer_holds', id);
  assert.deepEqual(hold.answers, { q_old: 'Kept', organization: 'Example News', dietary: { choices: ['Vegan'], other: null }, q_shirt: 'M' });
  assert.equal(hold.uid, undefined);
  assert.equal(db.read('ticket_answers', id), undefined);
  assert.equal(db.read('admin_logs', db.ids('admin_logs').at(-1)).docPath, `ticket_answer_holds/${id}`);

  assert.deepEqual(await claimTicket({ db, externalId: id, uid: 'bo', email: 'bo@example.test' }), { claimed: true });
  const claimed = db.read('ticket_answers', id);
  assert.deepEqual([claimed.uid, claimed.answers.q_shirt, claimed.updatedBy], ['bo', 'M', 'staff@example.test']);
  assert.equal(db.read('ticket_answer_holds', id), undefined);
  assert.equal(db.read('ticket_orders', orderId).seats[0].answers, undefined);
});

test('a claimed ticket with checkout or staff answers still asks its holder the directory question, until they save', async () => {
  const orderId = `ord_${'b'.repeat(40)}`;
  const seat = (n) => `${orderId}_0_${n}`;
  const ticket = (n) => ({ externalId: seat(n), orderId, status: 'valid', claimedByUid: null, email: 'bo@example.test' });
  const { directoryListing: _holderOnly, ...given } = ANSWERS;
  const db = world({
    'config/event': { historicalDemo: false },
    'users/bo': { uid: 'bo' },
    [`tickets/${seat(0)}`]: ticket(0),
    [`tickets/${seat(1)}`]: ticket(1),
    [`ticket_orders/${orderId}`]: { registrationFormRevision: 4, registrationQuestions: [],
      seats: [0, 1].map((n) => ({ externalId: seat(n), email: 'bo@example.test', answers: { organization: 'Example News' } })) },
  });
  assert.equal((await save(db, 'staff', { ticketId: seat(1), formRevision: 4, answers: given })).statusCode, 200);
  const holder = { uid: 'bo', email: 'bo@example.test' };
  for (const id of [seat(0), seat(1)]) {
    assert.deepEqual(await claimTicket({ db, externalId: id, uid: 'bo', email: 'bo@example.test' }), { claimed: true });
    assert.equal(registrationAnswered(db.read('ticket_answers', id), FORM, holder), false, id);
    assert.equal((await save(db, 'staff', { ticketId: id, formRevision: 4, answers: given })).statusCode, 200);
    assert.equal(registrationAnswered(db.read('ticket_answers', id), FORM, holder), false, 'a staff correction asks the holder nothing');
    assert.equal((await save(db, 'bo', { ticketId: id, formRevision: 4, answers: given })).statusCode, 200);
    assert.equal(registrationAnswered(db.read('ticket_answers', id), FORM, holder), true, 'the holder left it blank');
  }
});

test('staff who claim a ticket they answered for are still asked the directory question', async () => {
  const { directoryListing: _holderOnly, ...given } = ANSWERS;
  const db = world({
    'config/event': { historicalDemo: false },
    'users/staff': { uid: 'staff' },
    'tickets/t-open': { externalId: 't-open', status: 'valid', claimedByUid: null, email: 'staff@example.test' },
  });
  await save(db, 'staff', { ticketId: 't-open', formRevision: 4, answers: given });
  assert.deepEqual(await claimTicket({ db, externalId: 't-open', uid: 'staff', email: 'staff@example.test' }), { claimed: true });
  assert.equal(registrationAnswered(db.read('ticket_answers', 't-open'), FORM, { uid: 'staff', email: 'staff@example.test' }), false);
});

test('a holder question that staff turn on later is asked, and a staff correction keeps what the holder was asked', async () => {
  const holder = { uid: 'ada', email: 'ada@example.test' };
  const answers = { organization: 'Example News' };
  const answered = (db, form) => registrationAnswered(db.read('ticket_answers', 't-1'), form, holder);
  const before = { ...FORM, standard: { ...FORM.standard, directoryListing: { enabled: false } } };
  const db = world({ 'config/registration_form': before });
  await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers });
  assert.equal(answered(db, before), true);
  assert.equal(answered(db, FORM), false);
  await db.collection('config').doc('registration_form').set(FORM);
  await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers });
  await save(db, 'staff', { ticketId: 't-1', formRevision: 4, answers });
  assert.equal(answered(db, FORM), true);
  // A record from before the list, saved by the holder.
  const old = world({ 'ticket_answers/t-1': { ticketId: 't-1', uid: 'ada', answers, answerRevision: 1, updatedBy: 'ada@example.test' } });
  await save(old, 'staff', { ticketId: 't-1', formRevision: 4, answers });
  assert.equal(answered(old, FORM), true);
});

test('staff cannot choose photo consent for the holder of a claimed ticket', async () => {
  const form = { ...FORM, standard: { photoConsent: { enabled: true, required: true } } };
  const db = world({ 'config/registration_form': form });
  const body = { ticketId: 't-1', formRevision: 4, answers: { photoConsent: false } };
  assert.equal((await save(db, 'staff', body)).statusCode, 400);
  assert.equal((await save(db, 'ada', body)).statusCode, 200);
  assert.equal((await save(db, 'staff', { ...body, answers: { photoConsent: true } })).statusCode, 400);
  assert.equal((await save(db, 'staff', { ...body, answers: {} })).statusCode, 200);
  assert.equal(db.read('ticket_answers', 't-1').answers.photoConsent, false);
});

test('an unrelated account save preserves the original words of an earlier photo answer', async () => {
  const original = 'May the organizers photograph you and use the photos?';
  const answers = { organization: 'Example News', photoConsent: false };
  const db = world({
    'config/registration_form': { revision: 4, standard: {
      organization: { enabled: true }, photoConsent: { enabled: true, label: 'May we film you?' },
    } },
    'ticket_answers/account-ada': {
      uid: 'ada', ticketId: null, account: true, answers, updatedBy: 'ada@example.test',
      questions: [{ id: 'photoConsent', kind: 'yes_no', label: original, choices: [] }],
    },
  });
  const response = await save(db, 'ada', {
    account: true, formRevision: 4, answers: { ...answers, organization: 'Another Newsroom' },
  }, { providerName: 'none' });
  assert.equal(response.statusCode, 200);
  const saved = db.read('ticket_answers', 'account-ada');
  assert.equal(saved.answers.photoConsent, false);
  assert.equal(saved.questions.find(({ id }) => id === 'photoConsent').label, original);
});

test('staff answers held for one email never pass to another', async () => {
  const db = world({
    'config/event': { historicalDemo: false },
    'users/bo': { uid: 'bo' },
    'tickets/t-open': { externalId: 't-open', status: 'valid', claimedByUid: null, email: 'first@example.test' },
  });
  const { directoryListing: _holderOnly, ...given } = ANSWERS;
  await save(db, 'staff', { ticketId: 't-open', formRevision: 4, answers: given });
  await db.collection('tickets').doc('t-open').update({ email: 'bo@example.test' });
  assert.deepEqual(await claimTicket({ db, externalId: 't-open', uid: 'bo', email: 'bo@example.test' }), { claimed: true });
  assert.equal(db.read('ticket_answers', 't-open'), undefined);
  assert.equal(db.read('ticket_answer_holds', 't-open'), undefined);
});

test('each record keeps the questions as they were answered, and the ticket status', async () => {
  const db = world();
  await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: ANSWERS });
  const stored = db.read('ticket_answers', 't-1');
  assert.equal(stored.ticketStatus, 'valid');
  assert.deepEqual(stored.questions.map((q) => [q.id, q.kind, q.name]), [
    ['organization', 'short_text', 'Organization'], ['dietary', 'dietary', 'Dietary needs'],
    ['directoryListing', 'directory', 'Attendee directory'], ['q_shirt', 'one_choice', 'T-shirt size'],
  ]);
  assert.deepEqual(stored.questions.find((q) => q.id === 'q_shirt').choices, ['S', 'M']);
});

test('an answer the attendee did not change keeps the wording it was given under after staff reword the question', async () => {
  const db = world();
  await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: ANSWERS });
  await db.collection('config').doc('registration_form').set({
    ...FORM, revision: 5,
    standard: { ...FORM.standard, organization: { enabled: true, required: true, label: 'Organization or school' } },
    custom: [{ ...FORM.custom[0], label: 'Shirt size', help: 'Unisex sizes.' }],
  });
  const res = await save(db, 'ada', { ticketId: 't-1', formRevision: 5, answers: { ...ANSWERS, q_shirt: 'S' } });
  assert.equal(res.statusCode, 200);
  const questions = new Map(db.read('ticket_answers', 't-1').questions.map((question) => [question.id, question]));
  // Unchanged: the wording the attendee answered. Changed: the current wording.
  assert.equal(questions.get('organization').label, 'Organization');
  assert.equal(questions.get('q_shirt').label, 'Shirt size');
  assert.equal(questions.get('q_shirt').help, 'Unisex sizes.');
});

test('a save keeps the answers and snapshots of questions staff removed or turned off since (issue 1845)', async () => {
  const db = world();
  await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: ANSWERS });
  await db.collection('config').doc('registration_form').set({
    ...FORM, revision: 5, standard: { ...FORM.standard, dietary: { enabled: false } }, custom: [],
  });
  const res = await save(db, 'ada', { ticketId: 't-1', formRevision: 5, answers: { organization: 'Example Times', directoryListing: 'private' } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const stored = db.read('ticket_answers', 't-1');
  const kept = { organization: 'Example Times', dietary: { choices: ['Vegan'], other: null }, directoryListing: 'private', q_shirt: 'M' };
  assert.deepEqual(stored.answers, kept);
  assert.deepEqual(res.body.answers, kept);
  const questions = new Map(stored.questions.map((question) => [question.id, question]));
  assert.deepEqual([...questions.keys()].sort(), ['dietary', 'directoryListing', 'organization', 'q_shirt']);
  assert.equal(questions.get('q_shirt').label, 'T-shirt size');
  assert.deepEqual(questions.get('q_shirt').choices, ['S', 'M']);
});

test('a consent answer given again on new wording records that wording; a bad list is refused (issue 1520)', async () => {
  const db = world();
  await save(db, 'ada', { ticketId: 't-1', formRevision: 4, answers: ANSWERS });
  await db.collection('config').doc('registration_form').set({
    ...FORM, revision: 5,
    standard: { ...FORM.standard, directoryListing: { ...FORM.standard.directoryListing, label: 'List me in the new attendee guide' } },
  });
  for (const reanswered of ['directoryListing', ['x'.repeat(101)], Array.from({ length: 21 }, (_, i) => `q${i}`)]) {
    assert.equal((await save(db, 'ada', { ticketId: 't-1', formRevision: 5, answers: ANSWERS, reanswered })).statusCode, 400);
  }
  const before = db.read('ticket_answers', 't-1').questions.find((question) => question.id === 'directoryListing').label;
  const res = await save(db, 'ada', { ticketId: 't-1', formRevision: 5, answers: ANSWERS, reanswered: ['directoryListing'] });
  assert.equal(res.statusCode, 200);
  const after = db.read('ticket_answers', 't-1').questions.find((question) => question.id === 'directoryListing');
  assert.notEqual(before, 'List me in the new attendee guide');
  assert.equal(after.label, 'List me in the new attendee guide');
});

test('a refund or cancellation marks the answers, and a ticket made valid again unmarks them', async () => {
  const db = world({ 'ticket_answers/t-1': { ticketId: 't-1', uid: 'ada', answers: {}, ticketStatus: 'valid' } });
  await db.collection('tickets').doc('t-1').update({ status: 'refunded' });
  await syncAnswerStatus({ db, ticketId: 't-1' });
  assert.equal(db.read('ticket_answers', 't-1').ticketStatus, 'refunded');
  await db.collection('tickets').doc('t-1').update({ status: 'valid' });
  await syncAnswerStatus({ db, ticketId: 't-1' });
  assert.equal(db.read('ticket_answers', 't-1').ticketStatus, 'valid');
  // No answers, no write; a deleted ticket reads as cancelled.
  const writes = db.writes.length;
  await syncAnswerStatus({ db, ticketId: 't-2' });
  assert.equal(db.writes.length, writes);
  await db.collection('tickets').doc('t-1').delete();
  await syncAnswerStatus({ db, ticketId: 't-1' });
  assert.equal(db.read('ticket_answers', 't-1').ticketStatus, 'cancelled');
});

// Events with no ticketing provider: the attendee answers for their account.
const NONE = { providerName: 'none' };

test('versioned account saves distinguish a missing record from an existing unversioned record', async () => {
  const db = world({ 'ticket_answers/account-ada': { account: true, uid: 'ada', answers: { organization: 'Existing' } } });
  const request = { account: true, formRevision: 4, answers: ANSWERS, expectedAnswerRevision: null, requestId: 'account-save' };
  const stale = await save(db, 'ada', request, NONE);
  assert.equal(stale.body.error.code, 'answers-changed');
  assert.equal(db.read('ticket_answers', 'account-ada').answers.organization, 'Existing');
  const current = { ...request, expectedAnswerRevision: 0 };
  const res = await save(db, 'ada', current, NONE);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.answerRevision, 1);
  assert.deepEqual((await save(db, 'ada', current, NONE)).body, res.body);
});

test('with no ticketing provider, the attendee answers for their account', async () => {
  const db = world();
  const res = await save(db, 'ada', { account: true, formRevision: 4, answers: ANSWERS }, NONE);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const stored = db.read('ticket_answers', 'account-ada');
  assert.equal(stored.ticketId, null);
  assert.equal(stored.account, true);
  assert.equal(stored.uid, 'ada');
  assert.equal(stored.ticketStatus, 'valid');
  assert.equal(stored.answers.organization, 'Example News');
  assert.equal(stored.questions.length, 4);
  assert.equal(db.read('users', 'ada').profileVisibility, 'private');
});

test('account answers are refused when the event sells tickets, or combined with a ticket', async () => {
  const db = world();
  const manual = await save(db, 'ada', { account: true, formRevision: 4, answers: ANSWERS });
  assert.equal(manual.statusCode, 409);
  assert.equal(manual.body.error.code, 'account-answers-unavailable');
  const both = await save(db, 'staff', { account: true, ticketId: 't-1', formRevision: 4, answers: ANSWERS }, NONE);
  assert.equal(both.statusCode, 400);
  assert.equal(db.read('ticket_answers', 'account-ada'), undefined);
});

test('account answers follow the same closing date and form revision as ticket answers', async () => {
  const db = world();
  const closed = await save(db, 'ada', { account: true, formRevision: 4, answers: ANSWERS }, { ...NONE, event: CLOSED_EVENT });
  assert.equal(closed.statusCode, 409);
  assert.equal(closed.body.error.code, 'registration-closed');
  const stale = await save(db, 'ada', { account: true, formRevision: 3, answers: ANSWERS }, NONE);
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.body.error.code, 'form-changed');
  assert.equal(db.read('ticket_answers', 'account-ada'), undefined);
});

test('syncAnswerStatus leaves account answers alone: no ticket stands behind them', async () => {
  const db = world({ 'ticket_answers/account-ada': { ticketId: null, account: true, uid: 'ada', answers: {}, ticketStatus: 'valid' } });
  const writes = db.writes.length;
  assert.deepEqual(await syncAnswerStatus({ db, ticketId: 'account-ada' }), { changed: false });
  assert.equal(db.writes.length, writes);
  assert.equal(db.read('ticket_answers', 'account-ada').ticketStatus, 'valid');
});

test('a staff member at an event with no tickets answers for their own account, under the same closing date', async () => {
  const db = world({ 'users/staff': { uid: 'staff', profileVisibility: 'attendees_only' } });
  const own = await save(db, 'staff', { account: true, formRevision: 4, answers: ANSWERS }, NONE);
  assert.equal(own.statusCode, 200, JSON.stringify(own.body));
  assert.equal(db.read('ticket_answers', 'account-staff').uid, 'staff');
  assert.equal(db.writes.filter((write) => write.path.startsWith('admin_logs/')).length, 0, 'answering for oneself is not an admin action');
  const closed = await save(db, 'staff', { account: true, formRevision: 4, answers: ANSWERS }, { ...NONE, event: CLOSED_EVENT });
  assert.equal(closed.body.error.code, 'registration-closed');
});

test('a real ticket whose id starts with "account-" still follows its refunds; only account records are skipped', async () => {
  const db = world({
    'tickets/account-123': { externalId: 'account-123', status: 'refunded', claimedByUid: 'ada' },
    'ticket_answers/account-123': { ticketId: 'account-123', uid: 'ada', answers: {}, ticketStatus: 'valid' },
    'ticket_answers/account-ada': { ticketId: null, account: true, uid: 'ada', answers: {}, ticketStatus: 'valid' },
  });
  assert.deepEqual(await syncAnswerStatus({ db, ticketId: 'account-123' }), { changed: true });
  assert.equal(db.read('ticket_answers', 'account-123').ticketStatus, 'refunded');
  assert.deepEqual(await syncAnswerStatus({ db, ticketId: 'account-ada' }), { changed: false });
  assert.equal(db.read('ticket_answers', 'account-ada').ticketStatus, 'valid');
});
