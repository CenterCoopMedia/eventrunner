'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildConfigDocs, buildEvent, parseAnswersFile } = require('shared/answers');
const { validateEventConfig } = require('shared/config');
const { applicableAnswers, cleanStep, emptyAnswers, requestTitle, withDefaults } = require('./answers.cjs');
const { addMailErrors, checkAnswers, stepErrors, toInitAnswers } = require('./checks.cjs');
const { smallEventsAnswers, validAnswers } = require('./testData.cjs');

test('a complete set of answers passes every check', () => {
  assert.deepEqual(checkAnswers(validAnswers(), { stripe: { connected: true } }), {});
});

test('empty answers name every required field, by path, in plain words', () => {
  const errors = checkAnswers(emptyAnswers());
  assert.deepEqual(Object.keys(errors).sort(), [
    'email.replyTo', 'email.senderName', 'event.days', 'event.name', 'event.shortName', 'event.timezone',
    'organization.address', 'organization.name', 'site.kind', 'tickets.choice', 'webAddress.name',
  ]);
  assert.equal(errors['event.days'], 'Add at least one day.');
  for (const message of Object.values(errors)) {
    assert.ok(!/firebase|project|tenant|must be|nonempty/i.test(message), message);
  }
});

test('the event step uses the shared rules: a real date, a real time zone, times in order, days in order', () => {
  const answers = validAnswers();
  answers.event.timezone = 'Mars/Olympus';
  answers.event.days = [
    { date: '2027-05-14', startTime: '09:00', endTime: '17:00' },
    { date: '2027-05-13', startTime: '10:00', endTime: '09:00' },
    { date: '2027-02-30', startTime: '9am', endTime: '17:00' },
  ];
  const errors = checkAnswers(answers);
  assert.equal(errors['event.timezone'], 'Choose a time zone.');
  assert.equal(errors['event.days.1.date'], 'Day 2 is dated before Day 1. List the days in date order.');
  assert.equal(errors['event.days.1.endTime'], 'The end time must be after the start time.');
  assert.equal(errors['event.days.2.date'], 'Enter a real date.');
  assert.equal(errors['event.days.2.startTime'], 'Enter a start time.');

  // Two parts of one date (#1994): fine in time order, refused in plain words when they overlap.
  answers.event.timezone = 'America/New_York';
  answers.event.days = [
    { date: '2027-03-12', startTime: '08:30', endTime: '17:00' },
    { date: '2027-03-12', startTime: '17:30', endTime: '19:30' },
  ];
  assert.equal(checkAnswers(answers)['event.days.1.startTime'], undefined);
  answers.event.days[1].startTime = '16:00';
  assert.equal(checkAnswers(answers)['event.days.1.startTime'],
    'Day 2 starts before Day 1 ends on the same date. Start it at 5:00 PM or later, or give it a later date.');
});

test('the console agrees with init-event.cjs: what passes here passes validateEventConfig', () => {
  const event = buildEvent({ answers: toInitAnswers(validAnswers()), tierA: {} });
  assert.deepEqual(validateEventConfig(event), { ok: true, errors: [] });
  assert.equal(event.sender.email, 'hello@nclocal.eventrunner.org');
  assert.equal(event.sender.replyTo, 'ops@nclocal.org');
  assert.equal(event.legal.operatorName, 'NC Local');
  assert.equal(event.legal.postalAddressHtml, '1 Main Street<br>Raleigh, NC 27601');
  assert.equal(event.seo.organizerUrl, 'https://nclocal.org/');
  assert.deepEqual(event.days, [{ id: 'day-1', label: 'Day 1', date: '2027-05-13', startTime: '09:00', endTime: '17:00' }]);
});

test('toInitAnswers escapes the mailing address for the email footer', () => {
  const answers = validAnswers();
  answers.organization.address = '<b>1 Main</b> & Co';
  assert.equal(toInitAnswers(answers).event.legal.postalAddressHtml, '&lt;b&gt;1 Main&lt;/b&gt; &amp; Co');
});

test('the organization, web address, tickets and email steps have their own checks', () => {
  const answers = validAnswers();
  answers.organization.website = 'javascript:alert(1)';
  answers.organization.address = 'short';
  answers.webAddress.name = 'admin';
  answers.tickets.choice = 'cash';
  answers.email.replyTo = 'not an address';
  answers.email.senderName = 'x'.repeat(81);
  const errors = checkAnswers(answers);
  assert.match(errors['organization.website'], /Enter a website address/);
  assert.equal(errors['organization.address'], 'Use at least 10 characters.');
  assert.equal(errors['webAddress.name'], 'This name is not available. Choose another name.');
  assert.equal(errors['tickets.choice'], 'Choose how you sell tickets.');
  assert.equal(errors['email.replyTo'], 'Enter a valid email address.');
  assert.equal(errors['email.senderName'], 'Use 80 characters or fewer.');
});

test('stepErrors keeps one step', () => {
  const errors = { 'event.name': 'a', 'event.days.0.date': 'b', 'email.replyTo': 'c', event: 'd' };
  assert.deepEqual(stepErrors(errors, 'event'), { 'event.name': 'a', 'event.days.0.date': 'b', event: 'd' });
});

test('cleanStep keeps known keys, trims text and drops what it does not know', () => {
  assert.deepEqual(cleanStep('organization', { name: '  NC  ', website: 5, extra: 'x', address: ' a ' }), {
    name: 'NC', website: '', address: 'a',
  });
  assert.deepEqual(cleanStep('tickets', { choice: 'cash' }), { choice: null });
  assert.deepEqual(cleanStep('webAddress', { name: ' NCLocal ' }), { name: 'nclocal' });
  const event = cleanStep('event', { days: [{ date: '2027-01-01', label: '' }, 'junk'], venue: 'x' });
  assert.deepEqual(event.days, [{ date: '2027-01-01', startTime: '', endTime: '' }, { date: '', startTime: '', endTime: '' }]);
  assert.deepEqual(event.venue, { name: '', address: '' });
  assert.equal(cleanStep('event', { days: Array.from({ length: 15 }, () => ({})) }).days.length, 15, 'days are not cut short');
  assert.equal(cleanStep('email', { senderName: 'x'.repeat(5000) }).senderName.length, 1000);
  assert.throws(() => cleanStep('team', {}), TypeError);
});

test('withDefaults fills a missing step', () => {
  const answers = withDefaults({ tickets: { choice: 'none' } });
  assert.equal(answers.tickets.choice, 'none');
  assert.deepEqual(answers.webAddress, { name: '' });
});

test('a ticket provider needs a live connection, and Eventbrite a chosen event', () => {
  const choosing = (choice) => ({ ...validAnswers(), tickets: { choice } });
  assert.equal(checkAnswers(choosing('stripe'))['tickets.connection'], 'Connect your Stripe account.');
  assert.equal(checkAnswers(choosing('stripe'), {})['tickets.connection'], 'Connect your Stripe account.');
  assert.equal(checkAnswers(choosing('stripe'), { stripe: { connected: false } })['tickets.connection'], 'Connect your Stripe account.');
  assert.equal(checkAnswers(choosing('stripe'), { eventbrite: { connected: true, event: { id: 'e1' } } })['tickets.connection'], 'Connect your Stripe account.');
  assert.equal(checkAnswers(choosing('eventbrite'))['tickets.connection'], 'Connect your Eventbrite account.');
  const noEvent = { eventbrite: { connected: true, event: null } };
  assert.equal(checkAnswers(choosing('eventbrite'), noEvent)['tickets.event'], 'Choose your Eventbrite event.');
  assert.deepEqual(checkAnswers(choosing('eventbrite'), { eventbrite: { connected: true, event: { id: 'e1' } } }), {});
});

test('a spreadsheet or no tickets needs no connection', () => {
  for (const choice of ['spreadsheet', 'none']) {
    assert.deepEqual(checkAnswers({ ...validAnswers(), tickets: { choice } }), {}, choice);
  }
});

test('a small-events site needs a profile and no conference, and init-event.cjs takes its answers', () => {
  assert.deepEqual(checkAnswers(smallEventsAnswers()), {});
  const file = parseAnswersFile(JSON.stringify(toInitAnswers(smallEventsAnswers())));
  assert.equal(file.ok, true);
  const built = buildConfigDocs({
    answers: { ...file.answers, adminEmails: ['ops@nclocal.org'] }, tierA: {}, baseTheme: { placeholderLogos: [] },
  });
  assert.deepEqual(built.errors.filter((error) => !error.startsWith('config/theme')), []);
  assert.deepEqual(built.docs.organizer, {
    name: 'NC Local', logo: null, summary: 'Training for local newsrooms.', description: 'A nonprofit in Raleigh.',
    website: 'https://nclocal.org/', links: [], contactEmail: 'hello@nclocal.org',
  });
  assert.equal(built.docs.event.sender.email, 'hello@nclocal.eventrunner.org');
});

test('empty small-events answers name only the steps that the client sees', () => {
  const errors = checkAnswers({ site: { kind: 'smallEvents' } });
  assert.deepEqual(Object.keys(errors).sort(), [
    'email.replyTo', 'email.senderName', 'organization.address', 'organization.name',
    'organizer.summary', 'organizer.timezone', 'webAddress.name',
  ]);
});

test('the profile step says which answer is wrong', () => {
  const answers = smallEventsAnswers();
  Object.assign(answers.organizer, { summary: 'x'.repeat(201), contactEmail: 'nobody', timezone: 'Mars/Olympus' });
  assert.deepEqual(checkAnswers(answers), {
    'organizer.summary': 'Use 200 characters or fewer.',
    'organizer.contactEmail': 'Enter a valid email address.',
    'organizer.timezone': 'Choose a time zone.',
  });
});

test('a conference typed before a change to small events is kept in the draft and never built', () => {
  const stored = { ...validAnswers(), ...smallEventsAnswers() };
  assert.equal(withDefaults(stored).event.name, 'NC Local News Summit');
  assert.deepEqual(checkAnswers(stored), {});
  const used = applicableAnswers(stored);
  assert.equal(used.tickets.choice, 'none');
  assert.deepEqual(used.event, emptyAnswers().event);
  assert.equal(requestTitle(stored), 'NC Local');
  assert.equal(requestTitle(validAnswers()), 'NC Local News Summit');
});

test("the new site's own address is refused as an address people write to", () => {
  const own = 'hello@nclocal.eventrunner.org';
  const conference = validAnswers();
  assert.match(checkAnswers({ ...conference, email: { ...conference.email, replyTo: own } }, { stripe: { connected: true } })['email.replyTo'], /own address/);
  const small = smallEventsAnswers();
  assert.deepEqual(Object.keys(checkAnswers({ ...small, organizer: { ...small.organizer, contactEmail: own } })), ['organizer.contactEmail']);
});

test('only an address that counts and has no other error is looked up', async () => {
  const asked = [];
  const mailProblem = async (address) => { asked.push(address); return 'cannot arrive'; };
  const small = smallEventsAnswers();
  assert.deepEqual(await addMailErrors({ 'email.replyTo': 'first' }, small, mailProblem), {
    'email.replyTo': 'first', 'organizer.contactEmail': 'cannot arrive',
  });
  // A conference does not use the organizer profile it may still hold.
  await addMailErrors({}, { ...validAnswers(), organizer: small.organizer }, mailProblem);
  assert.deepEqual(asked, [small.organizer.contactEmail, validAnswers().email.replyTo]);
});
