'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  formatSessionTime, buildConfirmationTokenValues, namedSlotOf, sameNamedSlot, sendSessionConfirmationEmail,
} = require('./confirmation.cjs');
const { resetTemplateCacheForTest } = require('../email/templates.cjs');
const { makeSpeakersDb } = require('./speakersFake.cjs');

test.beforeEach(() => resetTemplateCacheForTest());

const CONFIG = {
  event: {
    name: 'Example Summit',
    days: [{ id: 'day-1', date: '2027-05-13' }],
    sender: { email: 's@example.org', name: 'Example Summit' },
    legal: { postalAddressHtml: 'Example Org<br>1 Main St', supportEmail: 'help@example.org' },
  },
  theme: { colors: { primary: 'BRAND', ink: 'INK' } },
  tierA: { publicUrl: 'https://summit.example.org' },
};

const SPEAKER = { firstName: 'Rae', lastName: 'Okonkwo', email: 'rae@example.org' };
const SESSION = { title: 'Reporting on Deadline', dayId: 'day-1', startTime: '10:00 AM', endTime: '10:45 AM', location: 'Room B' };

test('formatSessionTime joins the configured day date with the clock range', () => {
  assert.equal(formatSessionTime(CONFIG.event, SESSION), '2027-05-13 · 10:00 AM–10:45 AM');
});

test('formatSessionTime uses the assigned day and only the clock part of an old date and time', () => {
  const session = { dayId: 'day-1', startTime: '2027-05-12T10:00:00', endTime: '2027-05-12T10:45:00' };
  assert.equal(formatSessionTime(CONFIG.event, session), '2027-05-13 · 10:00–10:45');
});

test('a confirmation sent with the full date and time still names the same slot', () => {
  const slot = (time) => ({ title: 'Opening', time, room: 'Room B' });
  const sent = slot('2027-05-13 · 2027-05-12T10:00:00–2027-05-12T10:45:00');
  assert.equal(sameNamedSlot(sent, slot('2027-05-13 · 10:00–10:45')), true);
  assert.equal(sameNamedSlot(sent, slot('2027-05-13 · 10:00–11:00')), false);
  assert.equal(sameNamedSlot(sent, slot('2027-05-14 · 10:00–10:45')), false);
});

test('formatSessionTime falls back gracefully when the day or times are missing', () => {
  assert.equal(formatSessionTime(CONFIG.event, { dayId: 'nope', startTime: '', endTime: '' }), '');
  assert.equal(formatSessionTime(CONFIG.event, { dayId: 'day-1', startTime: '9 AM' }), '2027-05-13 · 9 AM');
});

test('buildConfirmationTokenValues assembles the four §6.2 per-template tokens', () => {
  const values = buildConfirmationTokenValues({ eventConfig: CONFIG.event, speaker: SPEAKER, session: SESSION });
  assert.deepEqual(values, {
    speaker_name: 'Rae Okonkwo',
    session_title: 'Reporting on Deadline',
    session_time: '2027-05-13 · 10:00 AM–10:45 AM',
    session_room: 'Room B',
  });
});

test('a session with only a Room gives the confirmation the room name', () => {
  const event = { ...CONFIG.event, venue: { places: [{ id: 'river-room', name: 'River room' }] } };
  assert.equal(namedSlotOf(event, { ...SESSION, location: '', placeId: 'river-room' }).room, 'River room');
});

test('namedSlotOf and sameNamedSlot describe the slot a confirmation names', () => {
  const named = namedSlotOf(CONFIG.event, SESSION);
  assert.deepEqual(named, { title: 'Reporting on Deadline', time: '2027-05-13 · 10:00 AM–10:45 AM', room: 'Room B' });
  assert.equal(sameNamedSlot(named, { ...named }), true);
  assert.equal(sameNamedSlot(named, { ...named, room: 'Room C' }), false);
  assert.equal(sameNamedSlot(named, null), false);
});

test('sendSessionConfirmationEmail renders and sends with the attempt’s onceKey and returns the outcome', async () => {
  const db = makeSpeakersDb();
  const sent = [];
  const outcome = await sendSessionConfirmationEmail({
    db,
    sendEmail: async (message) => {
      sent.push(message);
      return { status: 'sent' };
    },
    getConfig: async () => CONFIG,
    onceKey: 'speaker-confirmation:rae:sess-1:1',
    speaker: SPEAKER,
    named: namedSlotOf(CONFIG.event, SESSION),
    log: { error() {}, warn() {} },
  });

  assert.equal(outcome.status, 'sent');
  assert.equal(sent.length, 1);
  const [message] = sent;
  assert.equal(message.to, 'rae@example.org');
  assert.equal(message.tag, 'speaker.confirmation');
  assert.equal(message.source, 'speaker-confirmation');
  assert.equal(message.onceKey, 'speaker-confirmation:rae:sess-1:1');
  assert.equal(message.storeRendered, true);
  assert.ok(message.html.includes('Reporting on Deadline'));
  assert.ok(message.text.includes('Room B'));
});

test('sendSessionConfirmationEmail never throws: a sender throw is a failed outcome, an ambiguous one passes through', async () => {
  const base = {
    db: makeSpeakersDb(),
    getConfig: async () => CONFIG,
    onceKey: 'speaker-confirmation:rae:sess-1:1',
    speaker: SPEAKER,
    named: namedSlotOf(CONFIG.event, SESSION),
    log: { error() {}, warn() {} },
  };
  const failed = await sendSessionConfirmationEmail({ ...base, sendEmail: async () => { throw new Error('provider unavailable'); } });
  assert.deepEqual(failed, { status: 'failed', error: 'provider unavailable' });
  const ambiguous = await sendSessionConfirmationEmail({ ...base, sendEmail: async () => ({ status: 'failed', ambiguous: true, error: 'socket hang up' }) });
  assert.equal(ambiguous.ambiguous, true);
  const noKey = await sendSessionConfirmationEmail({ ...base, onceKey: '', sendEmail: async () => ({ status: 'sent' }) });
  assert.equal(noKey.status, 'failed');
});

test('a confirmation states a 24-hour clock in words and keeps a clock that cannot be read as staff wrote it', async () => {
  const { renderConfirmation } = require('./confirmation.cjs');
  const config = { ...CONFIG, event: { ...CONFIG.event, contentLanguages: { default: 'en', available: ['en', 'es'] } } };
  const lineFor = async (time, emailLanguage) => (await renderConfirmation({
    db: makeSpeakersDb(), config, speaker: { ...SPEAKER, emailLanguage }, named: { title: 'Opening', time, room: 'Room B' },
  })).text.split('\n').find((line) => line.includes('2027'));
  assert.equal(await lineFor('2027-05-13 · 09:00–13:30'), 'Thursday, May 13, 2027 · 9:00 AM–1:30 PM');
  assert.equal(await lineFor('2027-05-13 · 09:00'), 'Thursday, May 13, 2027 · 9:00 AM');
  assert.equal(await lineFor('2027-05-13 · after lunch'), 'Thursday, May 13, 2027 · after lunch');
  assert.equal(await lineFor('2027-05-13 · 09:00–1:30 PM', 'es'), 'jueves, 13 de mayo de 2027 · 09:00–1:30 p. m.');
});

test('a speaker whose emails are in Spanish gets the Spanish confirmation', async () => {
  const { renderConfirmation } = require('./confirmation.cjs');
  const config = { ...CONFIG, event: { ...CONFIG.event, contentLanguages: { default: 'en', available: ['en', 'es'] } } };
  const named = namedSlotOf(config.event, SESSION);
  const spanish = await renderConfirmation({ db: makeSpeakersDb(), config, speaker: { ...SPEAKER, emailLanguage: 'es' }, named });
  assert.equal(spanish.subject, 'Tu sesión en Example Summit está confirmada: Reporting on Deadline');
  assert.ok(spanish.text.startsWith('Hola, Rae Okonkwo:\n\nTu sesión en Example Summit está confirmada:\n\nReporting on Deadline\njueves, 13 de mayo de 2027 · 10:00 a. m.–10:45 a. m.\nRoom B'), spanish.text);
  const english = await renderConfirmation({ db: makeSpeakersDb(), config, speaker: SPEAKER, named });
  assert.equal(english.subject, 'Your session at Example Summit is confirmed: Reporting on Deadline');
  assert.ok(english.text.includes('\nThursday, May 13, 2027 · 10:00 AM–10:45 AM\n'), english.text);
  // The stored slot keeps its own form whatever language the email used.
  assert.equal(named.time, '2027-05-13 · 10:00 AM–10:45 AM');
  require('../email/templates.cjs').resetTemplateCacheForTest();
  const staffWords = makeSpeakersDb({ 'email_templates/speaker.confirmation': { subject: 'Confirmed: {{session_title}}', html: '<p>{{session_title}} {{session_time}} {{session_room}}</p>', text: 'When: {{session_time}} {{session_title}} {{session_room}}', updatedAt: new Date() } });
  const staff = await renderConfirmation({ db: staffWords, config, speaker: { ...SPEAKER, emailLanguage: 'es' }, named });
  assert.ok(staff.text.startsWith('When: Thursday, May 13, 2027 · 10:00 AM–10:45 AM'), staff.text);
});
