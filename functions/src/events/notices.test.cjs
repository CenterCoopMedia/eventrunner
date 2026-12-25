'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runEventNotices, internals: { MAX_TRIES, eventChanged, meetingChanged } } = require('./notices.cjs');
const { runScheduledReminders, internals: { BRANCHES } } = require('../reminders/run.cjs');
const { eventNews, meetingNews } = require('./eventEmail.cjs');
const { createSubmitEventSignupHandler, createCancelEventSignupHandler, internals: { signupIdFor } } = require('./signup.cjs');
const { createGetEventSignupsHandler, createResendEventNoticeHandler } = require('./signupList.cjs');
const { createEmailCore } = require('../email/send.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const START = Date.parse('2027-01-14T19:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const EVENT = Object.freeze({
  title: 'Records clinic', subtitle: null, visible: true, signup: true, capacity: null, cancelled: false,
  startsAt: '2027-01-14T19:00:00.000Z', endsAt: '2027-01-14T20:00:00.000Z', timezone: 'America/New_York',
  format: 'online', venueName: null, venueAddress: null, linkUrl: null,
});
const MEETING = Object.freeze({ joinUrl: 'https://meet.example.org/one', joinNotes: null, revision: 'a'.repeat(16) });

/** A site with one person signed up four days ahead, and an empty outbox. */
async function setup({ siteConfig = {} } = {}) {
  const db = makeFakeDb({
    'config/event': { name: 'Example site' }, 'config/features': { events: true },
    'cmsEvents/clinic': { ...EVENT }, 'event_private/clinic': { ...MEETING },
  });
  const sent = [];
  let result = { status: 'sent', providerMessageId: 'm' };
  const provider = {
    capabilities: { attachments: true },
    async send(message) {
      sent.push(message);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  const log = { error() {}, warn() {}, info() {} };
  const getConfig = async () => ({
    tierA: { publicUrl: 'https://events.example.org' },
    event: { name: 'Example site', sender: { email: 'hello@example.org', name: 'Example' } }, ...siteConfig,
  });
  const { send } = createEmailCore({ db, provider, getConfig, sleep: async () => {}, log });
  let clock = START - 4 * DAY;
  const deps = { db, getConfig, sendEmail: send, canAttach: true, now: () => clock, log };
  const respond = async (create, req) => {
    const res = { set() { return this; }, status(code) { this.statusCode = code; return this; }, json() { return this; }, send() { return this; } };
    await create(deps)({ headers: { 'x-forwarded-for': '203.0.113.5' }, ...req }, res);
    return res.statusCode;
  };
  const signup = (email = 'ada@example.org') => db.read('event_signups', signupIdFor('clinic', email));
  const site = {
    db, sent, signup,
    at(ms) { clock = ms; },
    provider(next) { result = next; },
    edit: (fields) => db.collection('cmsEvents').doc('clinic').update(fields),
    meeting: (fields) => db.collection('event_private').doc('clinic').update(fields),
    signUp: (email, submissionKey) => respond(createSubmitEventSignupHandler, {
      method: 'POST', body: { eventId: 'clinic', name: 'Ada', email, submissionKey },
    }),
    cancel: (email = 'ada@example.org') => respond(createCancelEventSignupHandler, {
      method: 'POST', query: { s: signupIdFor('clinic', email), t: signup(email).cancelToken },
    }),
    /** Run the job and return the subjects it sent. */
    async run(only) {
      sent.length = 0;
      await runEventNotices({ ...deps, ...only });
      return sent.map((mail) => mail.subject);
    },
    pass: () => runEventNotices(deps),
    deps,
  };
  assert.equal(await site.signUp('ada@example.org', 'key-00000001'), 200);
  return site;
}

const icsOf = (mail) => Buffer.from(mail.attachments[0].content, 'base64').toString('utf8');
const sequenceOf = (mail) => Number(/SEQUENCE:(\d+)/.exec(icsOf(mail))[1]);

test('one reminder a day before and one two hours before at the earliest, however often the job runs', async () => {
  const site = await setup();
  const seen = [];
  for (const before of [3 * DAY, DAY + 1, DAY, DAY - HOUR, 2 * HOUR + 1, 2 * HOUR, HOUR, HOUR / 2, 0, -HOUR / 2, -HOUR]) {
    site.at(START - before);
    for (const subject of [...await site.run(), ...await site.run()]) seen.push([before, subject]);
  }
  assert.deepEqual(seen, [[DAY, 'Reminder: Records clinic'], [2 * HOUR, 'Reminder: Records clinic']]);
});

test('a reminder that missed the start is dropped, and a change during the event still goes out', async () => {
  const site = await setup();
  site.at(START);
  assert.deepEqual(await site.run(), []);
  assert.match(site.signup().told, /^soon:/);
  await site.meeting({ joinUrl: 'https://meet.example.org/two' });
  assert.deepEqual(await site.run(), ['Changed: Records clinic']);
});

test('the reminder carries the meeting link and the reader’s own cancel link, and the log keeps neither', async () => {
  const site = await setup();
  site.at(START - HOUR);
  await site.run();
  const [mail] = site.sent;
  assert.equal(mail.to, 'ada@example.org');
  assert.match(mail.text, /When: Thursday, January 14, 2027, 2:00 PM to 3:00 PM EST/);
  assert.match(mail.text, /^Records clinic starts today at 2:00 PM EST\./m);
  assert.ok(mail.text.includes(MEETING.joinUrl) && mail.text.includes(site.signup().cancelToken));
  const rows = (await site.db.collection('sent_emails').get()).docs.map((doc) => JSON.stringify(doc.data()));
  assert.equal(rows.length, 2);
  for (const row of rows) assert.ok(!row.includes('meet.example.org/one') && !row.includes(site.signup().cancelToken));
});

test('a person who signs up late gets no reminder that has already passed', async () => {
  const site = await setup();
  site.at(START - 3 * HOUR);
  await site.signUp('bo@example.org', 'key-00000002');
  await site.run();
  assert.deepEqual(site.sent.map((mail) => mail.to), ['ada@example.org']);
  site.at(START - HOUR);
  await site.run();
  assert.deepEqual(site.sent.map((mail) => mail.to).sort(), ['ada@example.org', 'bo@example.org']);
});

test('a changed time, place or meeting link reaches everybody once, and the calendar file replaces the old one', async () => {
  const site = await setup();
  let sequence = 0;
  let minute = START - 3 * DAY;
  for (const change of [
    () => site.meeting({ joinUrl: 'https://meet.example.org/two' }),
    () => site.edit({ startsAt: '2027-01-14T18:30:00.000Z' }),
    () => site.edit({ format: 'hybrid', venueName: 'Library' }),
    () => site.meeting({ joinUrl: 'https://meet.example.org/one' }),
    () => site.meeting({ joinUrl: 'https://meet.example.org/two' }),
  ]) {
    minute += 5 * 60_000;
    site.at(minute);
    await change();
    assert.deepEqual(await site.run(), ['Changed: Records clinic']);
    const [mail] = site.sent;
    assert.ok(sequenceOf(mail) > sequence);
    sequence = sequenceOf(mail);
    assert.match(icsOf(mail), /UID:event-[0-9a-f]{32}@events\.example\.org\r\n[\s\S]*STATUS:CONFIRMED/);
    assert.deepEqual(await site.run(), []);
  }
});

test('an edit that is undone, or that touches other fields, sends nothing', async () => {
  const site = await setup();
  await site.meeting({ joinUrl: 'https://meet.example.org/wrong' });
  await site.meeting({ joinUrl: MEETING.joinUrl });
  await site.edit({ title: 'Records clinic!', subtitle: 'New', description: '<p>New</p>', capacity: 5, visible: false, flagship: true });
  await site.meeting({ joinNotes: 'Passcode 9' });
  assert.deepEqual(await site.run(), []);
});

test('a change on the day before is one email, not a change and a reminder', async () => {
  const site = await setup();
  site.at(START - DAY);
  await site.meeting({ joinUrl: 'https://meet.example.org/two' });
  assert.deepEqual([...await site.run(), ...await site.run()], ['Changed: Records clinic']);
});

test('a new date brings new reminders', async () => {
  const site = await setup();
  site.at(START - HOUR);
  await site.run();
  await site.edit({ startsAt: '2027-01-21T19:00:00.000Z', endsAt: '2027-01-21T20:00:00.000Z' });
  assert.deepEqual(await site.run(), ['Changed: Records clinic']);
  site.at(START + 6 * DAY);
  assert.deepEqual(await site.run(), ['Reminder: Records clinic']);
});

test('co-organizers are named in the email and its calendar file, and a change to them sends nothing', async () => {
  const site = await setup();
  await site.edit({ coOrganizers: [{ name: 'Example Library', website: null, logo: null }] });
  assert.deepEqual(await site.run(), []);
  site.at(START - DAY + HOUR);
  assert.deepEqual(await site.run(), ['Reminder: Records clinic']);
  const line = 'Organized by Example site and Example Library';
  const description = (mail) => /DESCRIPTION:(.*)/.exec(icsOf(mail).replaceAll('\r\n ', ''))[1];
  assert.ok(site.sent[0].text.includes(line) && site.sent[0].html.includes(line));
  assert.equal(site.sent[0].from.name, 'Example site');
  assert.ok(description(site.sent[0]).startsWith(`${line}\\n`));
  await site.edit({ cancelled: true });
  assert.deepEqual(await site.run(), ['Cancelled: Records clinic']);
  assert.ok(site.sent[0].text.includes(line));
  assert.ok(description(site.sent[0]).startsWith(`${line}\\n`));
});

test('an event moved from online to in person sends none of its old joining details', async () => {
  const site = await setup();
  await site.meeting({ joinNotes: 'Passcode 1234' });
  await site.edit({ format: 'in_person', venueName: 'Example Library' });
  const all = (mail) => mail.text + mail.html + icsOf(mail);
  const clean = (mail) => !all(mail).includes('Passcode 1234') && !all(mail).includes(MEETING.joinUrl);
  assert.deepEqual(await site.run(), ['Changed: Records clinic']);
  assert.ok(clean(site.sent[0]));
  site.at(START - DAY);
  assert.deepEqual(await site.run(), ['Reminder: Records clinic']);
  assert.ok(clean(site.sent[0]));
  await site.signUp('bo@example.org', 'key-00000002');
  assert.equal(site.sent.at(-1).to, 'bo@example.org');
  assert.ok(clean(site.sent.at(-1)));
  // People can still join a hybrid event online.
  await site.edit({ format: 'hybrid' });
  await site.run();
  assert.ok(site.sent.length && site.sent.every((mail) => mail.text.includes('Passcode 1234') && icsOf(mail).includes('Passcode 1234')));
});

test('a cancelled event tells everybody once, takes the event off calendars, and sends no reminder', async () => {
  const site = await setup();
  await site.edit({ cancelled: true, visible: false });
  assert.deepEqual(await site.run(), ['Cancelled: Records clinic']);
  const [mail] = site.sent;
  assert.match(icsOf(mail), /STATUS:CANCELLED/);
  assert.ok(!(mail.text + mail.html + icsOf(mail)).includes(MEETING.joinUrl));
  site.at(START - HOUR);
  assert.deepEqual(await site.run(), []);
  await site.edit({ cancelled: false });
  assert.deepEqual(await site.run(), ['Changed: Records clinic'], 'an event that is on again says so');
});

test('a person who cancelled gets nothing more', async () => {
  const site = await setup();
  await site.cancel();
  await site.edit({ cancelled: true });
  assert.deepEqual(await site.run(), []);
});

test('a person who cancels and signs up again while the email leaves keeps the new sign-up', async () => {
  const site = await setup();
  site.at(START - HOUR);
  let left;
  const leaving = new Promise((resolve) => { left = resolve; });
  site.provider(leaving);
  const running = site.run();
  while (site.sent.length === 0) await new Promise((resolve) => { setImmediate(resolve); });
  await site.cancel();
  site.provider({ status: 'sent', providerMessageId: 'm' });
  await site.signUp('ada@example.org', 'key-00000002');
  const again = site.signup();
  left({ status: 'sent', providerMessageId: 'm' });
  await running;
  assert.deepEqual(site.signup(), again, 'the old email changes nothing on the new sign-up');
});

test('a refused email is tried in three runs, and one that recovers is sent once', async () => {
  const refused = { status: 'failed', providerStatus: 422, error: 'refused', providerMessageId: null };
  const site = await setup();
  site.at(START - DAY);
  site.provider(refused);
  for (let run = 0; run < MAX_TRIES; run += 1) assert.equal((await site.run()).length, 1);
  assert.deepEqual(await site.run(), []);

  site.at(START - HOUR);
  await site.run();
  site.provider({ status: 'sent', providerMessageId: 'm' });
  assert.deepEqual([...await site.run(), ...await site.run()], ['Reminder: Records clinic']);
});

test('when the result of a sent email is not stored, that email is not repeated and the next one still goes out', async () => {
  const site = await setup();
  const before = site.signup();
  site.at(START - DAY);
  assert.equal((await site.run()).length, 1);
  await site.db.collection('event_signups').doc(signupIdFor('clinic', 'ada@example.org')).set(before);
  assert.deepEqual(await site.run(), []);
  assert.match(site.signup().told, /^day:/, 'the accepted email counts as told');
  await site.db.collection('event_signups').doc(signupIdFor('clinic', 'ada@example.org')).set(before);
  site.at(START - HOUR);
  assert.deepEqual(await site.run(), ['Reminder: Records clinic']);
});

test('a refused email whose result was not stored is still tried again', async () => {
  const site = await setup();
  const before = site.signup();
  site.at(START - DAY);
  site.provider({ status: 'failed', providerStatus: 422, error: 'refused', providerMessageId: null });
  await site.run();
  await site.db.collection('event_signups').doc(signupIdFor('clinic', 'ada@example.org')).set(before);
  site.provider({ status: 'sent', providerMessageId: 'm' });
  assert.deepEqual([...await site.run(), ...await site.run()], ['Reminder: Records clinic']);
});

test('one pass reaches everybody, however many batches that takes', async () => {
  const site = await setup();
  for (let i = 2; i <= 7; i += 1) await site.signUp(`p${i}@example.org`, `key-0000000${i}`);
  site.at(START - DAY);
  assert.equal((await site.run({ batchSize: 2 })).length, 7);
  assert.deepEqual(await site.run({ batchSize: 2 }), []);
  site.at(START - HOUR);
  site.provider({ status: 'failed', providerStatus: 422, error: 'refused', providerMessageId: null });
  assert.equal((await site.run({ batchSize: 20 })).length, 7, 'a refused email is tried once in a pass');
  assert.equal((await site.run({ batchSize: 2 })).length, 7, 'refused emails do not hide the people after them');
});

test('a pass that started before a cancellation does not undo it', async () => {
  const site = await setup();
  for (let i = 2; i <= 12; i += 1) await site.signUp(`p${i}@example.org`, `key-000000${10 + i}`);
  let left;
  const leaving = new Promise((resolve) => { left = resolve; });
  await site.meeting({ joinUrl: 'https://meet.example.org/two' });
  site.provider(leaving);
  const older = site.run();
  while (site.sent.length < 10) await new Promise((resolve) => { setImmediate(resolve); });
  await site.edit({ cancelled: true });
  left({ status: 'sent', providerMessageId: 'm' });
  await older;
  await site.pass();
  const last = new Map(site.sent.map((mail) => [mail.to, mail.subject]));
  assert.equal(last.size, 12);
  assert.deepEqual([...new Set(last.values())], ['Cancelled: Records clinic']);
});

test('a cancellation that leaves beside an older change is sent once, whichever finishes last', async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const site = await setup();
    const left = [];
    const send = async (subjects) => {
      const count = site.sent.length;
      site.provider(new Promise((resolve) => { left.push(() => resolve({ status: 'sent', providerMessageId: 'm' })); }));
      const pass = site.pass();
      while (site.sent.length === count) await new Promise((resolve) => { setImmediate(resolve); });
      assert.deepEqual(site.sent.slice(1).map((mail) => mail.subject), subjects);
      return pass;
    };
    await site.meeting({ joinUrl: 'https://meet.example.org/two' });
    const change = send(['Changed: Records clinic']);
    while (left.length < 1 || site.sent.length < 2) await new Promise((resolve) => { setImmediate(resolve); });
    await site.edit({ cancelled: true });
    const cancelled = send(['Changed: Records clinic', 'Cancelled: Records clinic']);
    while (left.length < 2 || site.sent.length < 3) await new Promise((resolve) => { setImmediate(resolve); });
    const passes = [change, cancelled];
    for (const index of order) { left[index](); await passes[index]; }
    site.provider({ status: 'sent', providerMessageId: 'm' });
    assert.deepEqual(await site.run(), [], `order ${order}`);
  }
});

test('an email whose pass stopped is given up after three passes, and the reminders still come', async () => {
  const site = await setup();
  await site.meeting({ joinUrl: 'https://meet.example.org/two' });
  site.provider(new Promise(() => {}));
  site.pass();
  while (site.sent.length < 2) await new Promise((resolve) => { setImmediate(resolve); });
  site.provider({ status: 'sent', providerMessageId: 'm' });
  for (let run = 0; run < MAX_TRIES; run += 1) assert.deepEqual(await site.run(), []);
  site.at(START - DAY);
  assert.deepEqual(await site.run(), ['Reminder: Records clinic']);
});

test('an email with an unknown result is not sent again', async () => {
  const site = await setup();
  site.at(START - HOUR);
  site.provider(new Error('timeout'));
  assert.equal((await site.run()).length, 1);
  assert.deepEqual(await site.run(), []);
});

test('nothing goes out with the feature off, on a historical demo, or with no site address', async () => {
  const off = await setup();
  off.at(START - HOUR);
  await off.db.collection('config').doc('features').set({ events: false });
  assert.deepEqual(await off.run(), []);
  assert.match(off.signup().told, /^planned:/);

  const demo = await setup();
  demo.at(START - HOUR);
  await demo.db.collection('config').doc('event').update({ historicalDemo: true });
  assert.deepEqual(await demo.run(), []);
  assert.match(demo.signup().told, /^planned:/);

  const noAddress = await setup({ siteConfig: { tierA: {} } });
  noAddress.at(START - HOUR);
  assert.deepEqual(await noAddress.run(), []);
  assert.match(noAddress.signup().told, /^planned:/, 'the news waits for the site to be able to send');
});

test('a Spanish site sends each notice in Spanish', async () => {
  const site = await setup({ siteConfig: { event: { name: 'Sitio', sender: { email: 'hola@example.org' }, contentLanguages: { default: 'es', available: ['en', 'es'] } } } });
  await site.meeting({ joinUrl: 'https://meet.example.org/two' });
  const subjects = await site.run();
  site.at(START - DAY);
  subjects.push(...await site.run());
  assert.match(site.sent[0].text, /empieza mañana a las 2:00 p\.\s?m\. EST\./);
  await site.edit({ cancelled: true });
  subjects.push(...await site.run());
  assert.deepEqual(subjects, ['Cambios: Records clinic', 'Recordatorio: Records clinic', 'Cancelado: Records clinic']);
});

test('each notice uses the language of the sign-up, and the email log names the notice and the event', async () => {
  const site = await setup({ siteConfig: { event: { name: 'Example site', sender: { email: 'hello@example.org' }, contentLanguages: { default: 'en', available: ['en', 'es'] } } } });
  await site.db.collection('event_signups').doc(signupIdFor('clinic', 'ada@example.org')).update({ language: 'es' });
  await site.meeting({ joinUrl: 'https://meet.example.org/two' });
  const subjects = await site.run();
  site.at(START - DAY);
  subjects.push(...await site.run());
  await site.edit({ cancelled: true });
  subjects.push(...await site.run());
  assert.deepEqual(subjects, ['Cambios: Records clinic', 'Recordatorio: Records clinic', 'Cancelado: Records clinic']);
  const logged = (await site.db.collection('sent_emails').get()).docs.map((doc) => doc.data().subject).sort();
  assert.deepEqual(logged, ['Event cancelled: Records clinic', 'Event change: Records clinic', 'Event reminder: Records clinic', 'Event sign-up: Records clinic']);
});

test('a change the organizer keeps quiet sends nothing, and the reminders still come with the new details', async () => {
  const site = await setup();
  const moved = { startsAt: '2027-01-14T21:00:00.000Z', endsAt: '2027-01-14T22:00:00.000Z' };
  await site.edit(moved);
  await site.meeting({ quietEvents: [eventNews(EVENT)] });
  assert.deepEqual(await site.run(), []);
  await site.meeting({ joinUrl: 'https://meet.example.org/two', quietLinks: [meetingNews(MEETING)] });
  assert.deepEqual(await site.run(), []);
  site.at(START - 12 * HOUR);
  assert.deepEqual(await site.run(), ['Reminder: Records clinic']);
  assert.match(site.sent[0].text, /starts today at 4:00 PM EST[\s\S]*meet\.example\.org\/two/);
  await site.edit({ cancelled: true });
  await site.meeting({ quietEvents: [eventNews({ ...EVENT, ...moved })] });
  assert.deepEqual(await site.run(), []);
  site.at(START);
  assert.deepEqual(await site.run(), []);
});

test('a loud change after a quiet one goes out', async () => {
  const site = await setup();
  await site.edit({ format: 'hybrid', venueName: 'Library' });
  await site.meeting({ quietEvents: [eventNews(EVENT)] });
  await site.meeting({ joinUrl: 'https://meet.example.org/two', quietLinks: null });
  assert.deepEqual(await site.run(), ['Changed: Records clinic']);
  await site.edit({ venueName: 'Town hall' });
  assert.deepEqual(await site.run(), ['Changed: Records clinic']);
});

test('new joining notes go out when the organizer chose to email them', async () => {
  const site = await setup();
  await site.meeting({ joinNotes: 'Passcode 2222', emailedNotes: 'b'.repeat(16) });
  assert.deepEqual([...await site.run(), ...await site.run()], ['Changed: Records clinic']);
  await site.meeting({ joinNotes: 'Passcode 3333', emailedNotes: 'c'.repeat(16) });
  assert.deepEqual(await site.run(), ['Changed: Records clinic']);
  assert.match(site.sent[0].text, /Passcode 3333/);
});

test('every pass leaves an event alone while a publish is under way, and sends the news when none comes', async () => {
  const two = { joinUrl: 'https://meet.example.org/two', waitsForPublish: true, updatedAt: new Date(START - 4 * DAY) };
  const site = await setup();
  await site.meeting(two);
  assert.deepEqual(await site.run(), []);
  await site.edit({ startsAt: '2027-01-14T17:00:00.000Z' });
  assert.deepEqual(await site.run(), []);
  await site.meeting({ waitsForPublish: false });
  assert.deepEqual(await site.run(), ['Changed: Records clinic']);
  assert.match(site.sent[0].text, /12:00 PM[\s\S]*meet\.example\.org\/two/);

  // The publish was refused after the link was saved, and staff left.
  const left = await setup();
  await left.meeting(two);
  left.at(START - 4 * DAY + HOUR);
  assert.deepEqual([...await left.run(), ...await left.run()], ['Changed: Records clinic']);

  // The link is saved while a pass is already sending an earlier change.
  const late = await setup();
  await late.edit({ venueName: 'Library', format: 'hybrid' });
  const getConfig = async () => { await late.meeting(two); return late.deps.getConfig(); };
  assert.deepEqual(await late.run({ getConfig }), []);
  await late.meeting({ waitsForPublish: false });
  assert.deepEqual(await late.run(), ['Changed: Records clinic']);
});

test('a "no" that the earlier version stored during a deploy sends nothing, and the next choice replaces it', async () => {
  const site = await setup();
  const library = { format: 'hybrid', venueName: 'Library' };
  await site.edit(library);
  await site.meeting({ joinUrl: 'https://meet.example.org/two', quietEvent: eventNews({ ...EVENT, ...library }), quietLink: true });
  assert.deepEqual(await site.run(), []);
  await site.meeting({ quietEvents: null });
  for (const venueName of ['Town hall', 'Library']) {
    await site.edit({ venueName });
    assert.deepEqual(await site.run(), ['Changed: Records clinic']);
  }
});

test('two passes at once send one email, also when a reminder comes due in between', async () => {
  const site = await setup();
  let left;
  const leaving = new Promise((resolve) => { left = resolve; });
  site.at(START - DAY - 1);
  await site.edit({ venueName: 'Library', format: 'hybrid' });
  site.provider(leaving);
  const first = site.run({ eventId: 'clinic' });
  while (site.sent.length === 0) await new Promise((resolve) => { setImmediate(resolve); });
  site.at(START - DAY);
  const before = site.signup();
  await site.pass();
  // The second pass counts its try and leaves the result to the first.
  assert.deepEqual(site.signup(), { ...before, noticeTries: before.noticeTries + 1 });
  left({ status: 'sent', providerMessageId: 'm' });
  assert.deepEqual(await first, ['Changed: Records clinic']);
});

test('the hourly reminder job runs the pass, and an ended or unknown event has none', async () => {
  const site = await setup();
  site.at(START - DAY);
  site.sent.length = 0;
  const branch = BRANCHES.filter(({ id }) => id === 'events');
  const result = await runScheduledReminders({ ...site.deps, provider: { capabilities: { attachments: true } } }, branch);
  assert.deepEqual(result, { events: { outcome: 'done' } });
  assert.deepEqual(site.sent.map((mail) => [mail.subject, mail.attachments.length]), [['Reminder: Records clinic', 1]]);
  assert.match(site.sent[0].text, /starts tomorrow at 2:00 PM EST\./);
  await site.edit({ cancelled: true });
  assert.deepEqual(await site.run({ eventId: 'other' }), []);
  site.at(START + HOUR);
  assert.deepEqual(await site.run({ eventId: 'clinic' }), []);
});

test('only a new time, place, link, notes to email or cancellation starts a pass', () => {
  assert.equal(eventChanged(EVENT, { ...EVENT, title: 'New', description: 'x', revision: 2 }), false);
  assert.equal(eventChanged(undefined, EVENT), false);
  assert.equal(eventChanged(EVENT, undefined), false);
  for (const change of [{ cancelled: true }, { startsAt: '2027-01-14T18:00:00.000Z' }, { venueName: 'Library' }]) {
    assert.equal(eventChanged(EVENT, { ...EVENT, ...change }), true);
  }
  assert.equal(meetingChanged(MEETING, { ...MEETING, joinNotes: 'x', quietEvents: ['y'] }), false);
  assert.equal(meetingChanged(MEETING, { ...MEETING, joinNotes: 'x', emailedNotes: 'y' }), true);
  assert.equal(meetingChanged(undefined, { quietEvents: null }), false);
  assert.equal(meetingChanged(undefined, MEETING), true);
  assert.equal(meetingChanged(MEETING, { ...MEETING, joinUrl: null }), true);
  assert.equal(meetingChanged(MEETING, undefined), false);
  // A link saved for a publish: the end of the publish starts the pass, not the save.
  const waiting = { ...MEETING, joinUrl: 'https://meet.example.org/two', waitsForPublish: true };
  assert.equal(meetingChanged(MEETING, waiting), false);
  assert.equal(meetingChanged(waiting, { ...waiting, quietEvents: null }), false);
  assert.equal(meetingChanged(waiting, { ...waiting, waitsForPublish: false }), true);
});

const REFUSED = Object.freeze({ status: 'failed', providerStatus: 422, error: 'refused', providerMessageId: null });
const ACCEPTED = Object.freeze({ status: 'sent', providerMessageId: 'm' });

/** The two staff calls on the sign-up list, on the site from setup(). */
function staffOf(site) {
  const call = async (create, body = {}) => {
    const bootstrap = { adminEmails: [], staffEmails: ['staff@example.test'] };
    const res = { set() { return this; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await create({
      ...site.deps,
      getConfig: async () => ({ ...await site.deps.getConfig(), bootstrap }),
      auth: { verifyIdToken: async () => ({ uid: 'staff', email: 'staff@example.test', email_verified: true }) },
    })({ method: 'POST', headers: { authorization: 'Bearer staff' }, body: { eventId: 'clinic', signupId: signupIdFor('clinic', 'ada@example.org'), ...body } }, res);
    return res;
  };
  return {
    notice: async () => (await call(createGetEventSignupsHandler)).body.signups[0].notice,
    list: async () => (await call(createGetEventSignupsHandler)).body,
    resend: async (body) => { const { statusCode, body: answer } = await call(createResendEventNoticeHandler, body); return [statusCode, answer.outcome ?? answer.error.code]; },
  };
}

/** Everybody's email about a cancelled event is refused until the pass gives up. */
async function missedCancellation() {
  const site = await setup();
  await site.db.collection('config').doc('bootstrap').set({ adminEmails: [], staffEmails: ['staff@example.test'] });
  await site.edit({ cancelled: true });
  site.provider(REFUSED);
  for (let run = 0; run < MAX_TRIES; run += 1) await site.run();
  site.sent.length = 0;
  return { site, staff: staffOf(site) };
}

test('staff see who did not get the cancellation, and one press sends it once', async () => {
  const { site, staff } = await missedCancellation();
  assert.deepEqual(await staff.notice(), { state: 'missed', about: 'event.cancelled' });
  assert.deepEqual(await site.run(), [], 'the hourly pass gave up');

  assert.deepEqual(await staff.resend(), [200, 'refused']);
  assert.deepEqual(await staff.notice(), { state: 'missed', about: 'event.cancelled' }, 'another refusal stays visible at once');

  site.provider(ACCEPTED);
  site.sent.length = 0;
  const answers = await Promise.all([staff.resend(), staff.resend()]);
  assert.deepEqual(answers.map(([, outcome]) => outcome).sort(), ['resend-nothing', 'sent']);
  assert.deepEqual(site.sent.map((mail) => mail.subject), ['Cancelled: Records clinic']);
  assert.equal(await staff.notice(), null);
  assert.deepEqual(await site.run(), []);
  assert.deepEqual(await staff.resend(), [409, 'resend-nothing']);
  const audit = (await site.db.collection('admin_logs').get()).docs.map((doc) => doc.data());
  assert.deepEqual(audit.map(({ action, details }) => [action, details.outcome]), [['resend-event-notice', 'refused'], ['resend-event-notice', 'sent']]);
  assert.ok(!JSON.stringify(audit).includes('ada@example.org'));
});

test('a press while the hourly pass runs still sends one email', async () => {
  const { site, staff } = await missedCancellation();
  let left;
  site.provider(new Promise((resolve) => { left = resolve; }));
  const press = staff.resend();
  while (site.sent.length === 0) await new Promise((resolve) => { setImmediate(resolve); });
  await site.pass();
  left(ACCEPTED);
  assert.deepEqual(await press, [200, 'sent']);
  await site.pass();
  assert.equal(site.sent.length, 1);
  assert.equal(await staff.notice(), null);
});

test('a press while the email about newer news is leaving does not send that email twice', async () => {
  const site = await setup();
  await site.db.collection('config').doc('bootstrap').set({ adminEmails: [], staffEmails: ['staff@example.test'] });
  const staff = staffOf(site);
  await site.edit({ venueName: 'Library', format: 'hybrid' });
  site.provider(REFUSED);
  for (let run = 0; run < MAX_TRIES; run += 1) await site.run();
  await site.meeting({ joinUrl: 'https://meet.example.org/two' });
  let left;
  site.provider(new Promise((resolve) => { left = resolve; }));
  const pass = site.run();
  while (site.sent.length === 0) await new Promise((resolve) => { setImmediate(resolve); });
  const answer = await staff.resend();
  left(ACCEPTED);
  assert.deepEqual(await pass, ['Changed: Records clinic']);
  assert.deepEqual(answer, [200, 'sending']);
  assert.equal(site.sent.length, 1);
  assert.equal(await staff.notice(), null);
});

test('a press while a publish is under way sends nothing, and the end of the publish does', async () => {
  const { site, staff } = await missedCancellation();
  site.provider(ACCEPTED);
  await site.meeting({ joinUrl: 'https://meet.example.org/two', waitsForPublish: true, updatedAt: new Date(START - 4 * DAY) });
  assert.deepEqual(await staff.resend(), [200, 'sending']);
  assert.deepEqual(site.sent, []);
  await site.meeting({ waitsForPublish: false });
  assert.deepEqual(await site.run(), ['Cancelled: Records clinic']);
  assert.equal(await staff.notice(), null);
});

test('a press sends the newer news that no pass has started, and the pass then has nothing to send', async () => {
  const { site, staff } = await missedCancellation();
  await site.edit({ cancelled: false, venueName: 'Library', format: 'hybrid' });
  site.provider(ACCEPTED);
  assert.deepEqual(await staff.resend(), [200, 'sent']);
  assert.deepEqual(site.sent.map((mail) => mail.subject), ['Changed: Records clinic']);
  assert.equal(await staff.notice(), null);
  assert.deepEqual(await site.run(), []);
});

test('an email that may have arrived is sent again only when staff confirm', async () => {
  const site = await setup();
  await site.db.collection('config').doc('bootstrap').set({ adminEmails: [], staffEmails: ['staff@example.test'] });
  const staff = staffOf(site);
  await site.meeting({ joinUrl: 'https://meet.example.org/two' });
  site.provider(new Error('timeout'));
  await site.run();
  assert.deepEqual(await staff.notice(), { state: 'unknown', about: 'event.changed' });
  site.provider(ACCEPTED);
  site.sent.length = 0;
  assert.deepEqual(await staff.resend(), [409, 'resend-confirm']);
  assert.equal(site.sent.length, 0);
  assert.deepEqual(await staff.resend({ confirmed: true }), [200, 'sent']);
  assert.deepEqual(site.sent.map((mail) => mail.subject), ['Changed: Records clinic']);
});

test('a reminder that is refused does not say that the earlier change never arrived', async () => {
  const site = await setup();
  await site.db.collection('config').doc('bootstrap').set({ adminEmails: [], staffEmails: ['staff@example.test'] });
  const staff = staffOf(site);
  await site.meeting({ joinUrl: 'https://meet.example.org/two' });
  site.provider(new Error('timeout'));
  await site.run();
  site.provider(REFUSED);
  site.at(START - DAY);
  for (let run = 0; run < MAX_TRIES; run += 1) await site.run();
  assert.deepEqual(await staff.notice(), { state: 'unknown', about: 'event.changed' });
  assert.deepEqual(await staff.resend(), [409, 'resend-confirm']);
});

test('a later email that arrives, or the end of the event, clears the mark', async () => {
  const site = await setup();
  await site.db.collection('config').doc('bootstrap').set({ adminEmails: [], staffEmails: ['staff@example.test'] });
  const staff = staffOf(site);
  await site.meeting({ joinUrl: 'https://meet.example.org/two' });
  assert.deepEqual(await staff.notice(), { state: 'pending', about: 'event.changed' });
  site.provider(REFUSED);
  for (let run = 0; run < MAX_TRIES; run += 1) await site.run();
  // A refused reminder does not hide the change that came before it.
  site.at(START - DAY);
  for (let run = 0; run < MAX_TRIES; run += 1) await site.run();
  assert.deepEqual(await staff.notice(), { state: 'missed', about: 'event.changed' });
  site.at(START + 2 * HOUR);
  assert.equal(await staff.notice(), null);
  assert.deepEqual(await staff.resend(), [409, 'resend-nothing']);
  site.at(START - HOUR);
  site.provider(ACCEPTED);
  assert.deepEqual(await site.run(), ['Reminder: Records clinic']);
  assert.equal(await staff.notice(), null);
});

test('a later change with no email keeps the mark of an earlier one that a person missed', async () => {
  const moved = { startsAt: '2027-01-14T17:00:00.000Z', endsAt: '2027-01-14T18:00:00.000Z' };
  const two = { ...MEETING, joinUrl: 'https://meet.example.org/two' };
  const changes = [
    [(site) => site.edit(moved), async (site) => {
      await site.edit({ format: 'hybrid', venueName: 'Library' });
      await site.meeting({ quietEvents: [eventNews({ ...EVENT, ...moved })] });
    }],
    [(site) => site.meeting(two), (site) => site.meeting({ joinUrl: 'https://meet.example.org/three', quietLinks: [meetingNews(two)] })],
  ];
  for (const [loud, quiet] of changes) {
    const site = await setup();
    await site.db.collection('config').doc('bootstrap').set({ adminEmails: [], staffEmails: ['staff@example.test'] });
    const staff = staffOf(site);
    await loud(site);
    site.provider(REFUSED);
    for (let run = 0; run < MAX_TRIES; run += 1) await site.run();
    await quiet(site);
    assert.deepEqual(await site.run(), []);
    assert.deepEqual(await staff.notice(), { state: 'missed', about: 'event.changed' });
    site.provider(ACCEPTED);
    assert.deepEqual(await staff.resend(), [200, 'sent']);
    assert.equal(await staff.notice(), null);

    // An email that still waits for its next try goes out too.
    const waiting = await setup();
    await loud(waiting);
    waiting.provider(REFUSED);
    await waiting.run();
    await quiet(waiting);
    waiting.provider(ACCEPTED);
    assert.deepEqual(await waiting.run(), ['Changed: Records clinic']);
  }
});

test('a site that cannot send says so on the list, and keeps the mark', async () => {
  const { site, staff } = await missedCancellation();
  assert.equal((await staff.list()).cannotEmail, false);
  const { getConfig } = site.deps;
  site.deps.getConfig = async () => ({ ...await getConfig(), tierA: {} });
  assert.equal((await staff.list()).cannotEmail, true);
  assert.deepEqual(await staff.resend(), [409, 'resend-cannot-send']);
  assert.deepEqual(await staff.notice(), { state: 'missed', about: 'event.cancelled' });
});
