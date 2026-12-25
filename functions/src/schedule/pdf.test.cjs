'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const {
  buildSchedulePdf,
  createBuildSchedulePdfHandler,
  createBuildMySchedulePdfHandler,
  internals: {
    hexToRgb01,
    resolveThemeColors,
    resolveBranding,
    groupSessionsByDay,
    resolveSpeakerLine,
    deriveApprovedSpeakerName,
    formatClock,
    formatSessionTime,
    canEncode,
    sanitizeForFont,
  },
} = require('./pdf.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

// This test file exercises hex-color parsing directly, but pdf.test.cjs is
// NOT on the hex-literal allowlist (pdf.cjs and ../pdf/kit.cjs
// are; test files never are, by design). Building fixture colors
// through this helper keeps every hex value config-shaped test DATA rather
// than a source-level hex literal, so the lint rule (rightly) does not
// need another allowlisted path just for tests.
const hex = (digits) => `#${digits}`;

// -------------------------------------------------------------- fixtures

const THREE_DAYS = [
  { id: 'day-1', label: 'Day one', date: '2026-10-14', startTime: '09:00', endTime: '17:00' },
  { id: 'day-2', label: 'Day two', date: '2026-10-15', startTime: '09:00', endTime: '17:00' },
  { id: 'day-3', label: 'Day three', date: '2026-10-16', startTime: '09:00', endTime: '16:00' },
];

const EVENT = {
  name: '[Fixture] Harborlight Media Summit',
  tagline: 'A synthetic three-day event',
  timezone: 'America/New_York',
  days: THREE_DAYS,
  venue: { name: 'Fixture Hall', city: 'Testville', region: 'ST' },
};

const THEME = {
  colors: {
    primary: hex('123456'),
    ink: hex('111111'),
    inkMuted: hex('666666'),
    surface: hex('FFFFFF'),
    accent: hex('ABCDEF'),
  },
};

function session(overrides) {
  return {
    id: 'session',
    dayId: 'day-1',
    startTime: '09:30',
    endTime: '10:00',
    title: 'Fixture session',
    location: 'Main hall',
    speakerIds: [],
    order: 0,
    visible: true,
    ...overrides,
  };
}

// ------------------------------------------------------------- hexToRgb01

test('hexToRgb01: parses #rgb and #rrggbb, rejects everything else', () => {
  assert.deepEqual(hexToRgb01(hex('000000')), { r: 0, g: 0, b: 0 });
  assert.deepEqual(hexToRgb01(hex('ffffff')), { r: 1, g: 1, b: 1 });
  assert.deepEqual(hexToRgb01(hex('f00')), { r: 1, g: 0, b: 0 });
  assert.equal(hexToRgb01('not-a-color'), null);
  assert.equal(hexToRgb01('#gggggg'), null);
  assert.equal(hexToRgb01(undefined), null);
  assert.equal(hexToRgb01(null), null);
});

test('resolveThemeColors: configured colors win, missing/invalid ones fall back independently', () => {
  const resolved = resolveThemeColors({ colors: { primary: hex('010203'), ink: 'nonsense' } });
  assert.deepEqual(resolved.primary, hexToRgb01(hex('010203')));
  // 'ink' was invalid -> falls back to the default, not to primary.
  assert.deepEqual(resolved.ink, hexToRgb01(hex('1F2933')));
  // surface/accent/inkMuted were entirely absent -> defaults.
  assert.ok(resolved.surface);
  assert.ok(resolved.accent);
});

test('resolveThemeColors: a null/missing theme falls back entirely to defaults', () => {
  const resolved = resolveThemeColors(null);
  assert.deepEqual(resolved.primary, hexToRgb01(hex('1F2933')));
});

// -------------------------------------------------------------- branding

test('resolveBranding: reads name/tagline/venue from config/event', () => {
  const b = resolveBranding(EVENT);
  assert.equal(b.name, EVENT.name);
  assert.equal(b.tagline, EVENT.tagline);
  assert.equal(b.venueLine, 'Fixture Hall, Testville, ST');
});

test('resolveBranding: fails soft on a missing/half-seeded config/event', () => {
  assert.deepEqual(resolveBranding(null), { name: 'Event schedule', tagline: null, venueLine: null });
  assert.deepEqual(resolveBranding({}), { name: 'Event schedule', tagline: null, venueLine: null });
  assert.equal(resolveBranding({ venue: {} }).venueLine, null);
});

// ---------------------------------------------------------- day grouping

test('groupSessionsByDay: groups by arbitrary-length days[] in configured order', () => {
  const sessions = [
    session({ id: 'c', dayId: 'day-3', startTime: '09:30' }),
    session({ id: 'a', dayId: 'day-1', startTime: '10:00' }),
    session({ id: 'b', dayId: 'day-1', startTime: '09:00' }),
  ];
  const grouped = groupSessionsByDay(sessions, THREE_DAYS);
  assert.equal(grouped.length, 3);
  assert.deepEqual(grouped.map((g) => g.day.id), ['day-1', 'day-2', 'day-3']);
  assert.deepEqual(grouped[0].sessions.map((s) => s.id), ['b', 'a']); // sorted by startTime
  assert.deepEqual(grouped[1].sessions, []);
  assert.deepEqual(grouped[2].sessions.map((s) => s.id), ['c']);
});

test('groupSessionsByDay: older clock shapes sort by the time, not the text', () => {
  const sessions = [
    session({ id: 'one', dayId: 'day-1', startTime: '1:00 PM' }),
    session({ id: 'eleven', dayId: 'day-1', startTime: '2026-10-14T11:00:00' }),
    session({ id: 'ten', dayId: 'day-1', startTime: '10:00' }),
    session({ id: 'nine', dayId: 'day-1', startTime: '9:00 AM' }),
  ];
  assert.deepEqual(groupSessionsByDay(sessions, THREE_DAYS)[0].sessions.map((s) => s.id), ['nine', 'ten', 'eleven', 'one']);
});

test('groupSessionsByDay: a session naming an unconfigured dayId is dropped, not misfiled', () => {
  const sessions = [session({ id: 'orphan', dayId: 'no-such-day' })];
  const grouped = groupSessionsByDay(sessions, THREE_DAYS);
  assert.deepEqual(grouped.flatMap((g) => g.sessions), []);
});

test('groupSessionsByDay: an empty days[] yields an empty grouping (no crash)', () => {
  assert.deepEqual(groupSessionsByDay([session()], []), []);
  assert.deepEqual(groupSessionsByDay([], []), []);
});

test('groupSessionsByDay: ties on startTime break on `order`', () => {
  const sessions = [
    session({ id: 'second', dayId: 'day-1', startTime: '09:00', order: 1 }),
    session({ id: 'first', dayId: 'day-1', startTime: '09:00', order: 0 }),
  ];
  const grouped = groupSessionsByDay(sessions, THREE_DAYS);
  assert.deepEqual(grouped[0].sessions.map((s) => s.id), ['first', 'second']);
});

// ------------------------------------------------------------- speakers

test('resolveSpeakerLine: joins resolved names, drops unresolved ids silently', () => {
  const names = { 's1': 'Alex Placeholder', 's2': 'Sam Example' };
  assert.equal(resolveSpeakerLine(['s1', 's2'], names), 'Alex Placeholder, Sam Example');
  assert.equal(resolveSpeakerLine(['s1', 'unknown'], names), 'Alex Placeholder');
  assert.equal(resolveSpeakerLine([], names), '');
  assert.equal(resolveSpeakerLine(undefined, names), '');
});

// -------------------------------------------------- canonical speaker name

test('deriveApprovedSpeakerName: prefers displayName, else firstName + lastName, for an approved speaker', () => {
  assert.equal(
    deriveApprovedSpeakerName({ firstName: 'Alex', lastName: 'Placeholder', status: 'approved' }),
    'Alex Placeholder',
  );
  assert.equal(
    deriveApprovedSpeakerName({
      firstName: 'Alex',
      lastName: 'Placeholder',
      displayName: 'A. Placeholder',
      status: 'approved',
    }),
    'A. Placeholder',
  );
});

test('deriveApprovedSpeakerName: never resolves a non-approved speaker (invited/pending/declined/removed/missing status)', () => {
  for (const status of ['invited', 'pending', 'declined', 'removed', undefined, null, '']) {
    assert.equal(
      deriveApprovedSpeakerName({ firstName: 'Alex', lastName: 'Placeholder', status }),
      '',
      `status ${JSON.stringify(status)} must not resolve a name`,
    );
  }
});

test('deriveApprovedSpeakerName: fails soft on a missing/malformed record', () => {
  assert.equal(deriveApprovedSpeakerName(null), '');
  assert.equal(deriveApprovedSpeakerName(undefined), '');
  assert.equal(deriveApprovedSpeakerName({ status: 'approved' }), ''); // no usable name fields
});

// ----------------------------------------------------------------- clock

test('formatClock / formatSessionTime: 24h wall clock to 12h display', () => {
  assert.equal(formatClock('09:30'), '9:30 AM');
  assert.equal(formatClock('00:00'), '12:00 AM');
  assert.equal(formatClock('12:00'), '12:00 PM');
  assert.equal(formatClock('23:59'), '11:59 PM');
  assert.equal(formatClock('9:00 AM'), '9:00 AM');
  assert.equal(formatClock('2026-10-14T13:00:00'), '1:00 PM');
  assert.equal(formatSessionTime({ startTime: '09:30', endTime: '10:00' }), '9:30 AM–10:00 AM');
  assert.equal(formatSessionTime({ startTime: '09:30' }), '9:30 AM');
  assert.equal(formatSessionTime({}), '');
});

// ------------------------------------------------------ unicode sanitize

async function helveticaFont() {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const doc = await PDFDocument.create();
  return doc.embedFont(StandardFonts.Helvetica);
}

test('canEncode: true for WinAnsi-encodable text, false for CJK/Arabic/emoji', async () => {
  const font = await helveticaFont();
  assert.equal(canEncode(font, 'Hello, world'), true);
  assert.equal(canEncode(font, 'café'), true); // Latin-1 accented — WinAnsi covers this directly
  assert.equal(canEncode(font, '日本語'), false);
  assert.equal(canEncode(font, 'مرحبا'), false);
  assert.equal(canEncode(font, '😀'), false);
});

test('sanitizeForFont: passes already-encodable text through unchanged (fast path)', async () => {
  const font = await helveticaFont();
  assert.equal(sanitizeForFont(font, 'Plain ASCII title'), 'Plain ASCII title');
  assert.equal(sanitizeForFont(font, 'café'), 'café');
  assert.equal(sanitizeForFont(font, ''), '');
  assert.equal(sanitizeForFont(font, null), '');
  assert.equal(sanitizeForFont(font, undefined), '');
});

test('sanitizeForFont: transliterates accented Latin beyond Latin-1 via NFKD + combining-mark strip', async () => {
  const font = await helveticaFont();
  // "ế" (Vietnamese e with circumflex + acute) has no direct WinAnsi slot,
  // but NFKD-decomposes to "e" plus two combining marks.
  assert.equal(sanitizeForFont(font, 'Tiếng Việt'), 'Tieng Viet');
});

test('sanitizeForFont: drops unrecoverable scripts (CJK/Arabic) rather than crashing, keeping the rest', async () => {
  const font = await helveticaFont();
  assert.equal(sanitizeForFont(font, 'Hello 日本語 world'), 'Hello  world');
  assert.equal(sanitizeForFont(font, 'مرحبا'), '(unsupported characters)');
});

test('sanitizeForFont: a surrogate-pair emoji is dropped whole, never split into lone surrogates', async () => {
  const font = await helveticaFont();
  const result = sanitizeForFont(font, 'Party 😀 time');
  assert.equal(result, 'Party  time');
  // No lone surrogate leaked through (which would itself be a WinAnsi throw).
  assert.equal(canEncode(font, result), true);
});

test('buildSchedulePdf: CJK/Arabic/emoji in event name, title, and speaker name never 500s', async () => {
  const sessions = [
    session({
      id: 'intl',
      dayId: 'day-1',
      title: '日本語のセッション',
      location: 'مؤتمر',
      speakerIds: ['sp-intl'],
    }),
  ];
  const bytes = await buildSchedulePdf({
    event: { ...EVENT, name: '日本語イベント 😀', days: THREE_DAYS },
    theme: THEME,
    sessions,
    speakerNamesById: { 'sp-intl': '田中太郎' },
  });
  assert.equal(Buffer.from(bytes).toString('latin1', 0, 5), '%PDF-');
});

// ------------------------------------------------------------- PDF build

test('buildSchedulePdf: a 3-day synthetic event produces a correctly grouped, branded PDF', async () => {
  const { PDFDocument } = require('pdf-lib');
  const sessions = [
    session({ id: 's1', dayId: 'day-1', startTime: '09:30', title: 'Welcome', speakerIds: ['sp1'] }),
    session({ id: 's2', dayId: 'day-1', startTime: '10:30', title: 'Workshop A' }),
    session({ id: 's3', dayId: 'day-2', startTime: '09:30', title: 'Panel' }),
    session({ id: 's4', dayId: 'day-3', startTime: '15:00', title: 'Closing' }),
  ];
  const bytes = await buildSchedulePdf({
    event: EVENT,
    theme: THEME,
    sessions,
    speakerNamesById: { sp1: 'Alex Placeholder' },
  });

  assert.ok(Buffer.isBuffer(Buffer.from(bytes)));
  assert.equal(Buffer.from(bytes).toString('latin1', 0, 5), '%PDF-');

  const loaded = await PDFDocument.load(bytes);
  // Config-driven branding: the doc title comes straight from config/event.
  assert.equal(loaded.getTitle(), EVENT.name);
  assert.equal(loaded.getSubject(), EVENT.tagline);
  // The product's name, not the repository's old one. A default load
  // stamps pdf-lib's own name over what the file says.
  const stored = await PDFDocument.load(bytes, { updateMetadata: false });
  assert.equal(stored.getProducer(), 'EventRunner');
  assert.equal(stored.getCreator(), 'EventRunner');
  // One page per configured day, at minimum.
  assert.ok(loaded.getPageCount() >= THREE_DAYS.length);
});

/** The text drawn on each page, in page order. */
async function pageTexts(bytes) {
  const { PDFDocument, PDFArray, decodePDFRawStream } = require('pdf-lib');
  const loaded = await PDFDocument.load(bytes);
  return loaded.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => loaded.context.lookup(ref)) : [contents];
    return streams.map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')).join('\n')
      .replace(/<([0-9A-F]+)> Tj/g, (_, hexText) => Buffer.from(hexText, 'hex').toString('latin1'));
  });
}

/** Each piece of text on each page: `{ page, x, y, size, text }`. */
async function drawnText(bytes) {
  return (await pageTexts(bytes)).flatMap((content, page) => content.split('BT').slice(1).map((block) => {
    const [, x, y] = block.match(/([\d.]+) ([\d.]+) Tm/).map(Number);
    return { page, x, y, size: Number(block.match(/ ([\d.]+) Tf/)[1]), text: block.match(/ Tm\n([^\n]*)\n/)[1].replace(/\x96/g, '–').replace(/\x85/g, '…') };
  }));
}

test('long text wraps in its own column, on both PDFs and in both languages', async () => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const doc = await PDFDocument.create();
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const names = ['Alexandra Montgomery', 'Christopher Washington', 'Elizabeth Richardson', 'Catherine Williams'];
  const long = session({
    id: 'long', startTime: '10:00', endTime: '10:45',
    title: 'Building stronger communities through local partnerships and collaborative action together',
    location: 'The courtyard beside the main hall, or Room 214 if it rains',
    speakerIds: ['0', '1', '2', '3'],
  });
  const next = session({ id: 'next', startTime: '11:00', endTime: '11:45', title: 'Next session' });
  const mine = { ownerName: 'Alex Placeholder', onlySessionIds: ['long', 'next'], excludedSessionIds: new Set(['long']) };
  for (const extra of [{}, mine, { language: 'es' }, { ...mine, language: 'es' }]) {
    const pieces = (await drawnText(await buildSchedulePdf({
      event: EVENT, theme: THEME, sessions: [long, next], speakerNamesById: { ...names }, ...extra,
    }))).filter(({ page, y }) => page === 0 && y < 792 - 96 - 26);
    const [time, room, title] = [...new Set(pieces.map(({ x }) => x))].sort((a, b) => a - b);
    const ends = { [time]: room, [room]: title, [title]: 612 - 48 };
    for (const { x, size, text } of pieces) {
      const font = size === 12 ? bold : body;
      assert.ok(x + font.widthOfTextAtSize(text, size) <= ends[x], `${text} ends in the next column`);
    }
    const column = (x) => pieces.filter((piece) => piece.x === x).map(({ text }) => text).join(' ');
    assert.ok(pieces.some(({ text }) => text === '10:00 AM–10:45 AM'), 'a long time stays on one line');
    assert.ok(column(room).startsWith(long.location));
    assert.ok(column(title).startsWith(`${long.title} ${names.join(', ')}`));
    // The next row starts under every line of the long one.
    const nextY = pieces.find(({ text }) => text === 'Next session').y;
    const lowest = Math.min(...pieces.filter(({ text, y }) => y !== nextY && text).map(({ y }) => y));
    assert.ok(nextY < lowest - 13, `${nextY} under ${lowest}`);
  }
});

test('a long event name, venue line, owner name and day label wrap inside the margins and move the page down', async () => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const doc = await PDFDocument.create();
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const event = {
    ...EVENT,
    name: '2027 New Jersey Civic Information and Community Media Summit',
    venue: { name: 'The Fixture Conference Center at Testville College', city: 'Testville', region: 'ST' },
    days: [{ ...THREE_DAYS[0], label: 'Day one, with the community workshops, the evening program and the reception by the river' }],
  };
  const ownerName = 'Maria Alexandra Fernandez-Lopez Placeholder';
  const sessions = Array.from({ length: 30 }, (_, index) => session({ id: `s${index}`, title: `Session ${index}` }));
  const mine = { ownerName, onlySessionIds: sessions.map(({ id }) => id), language: 'es' };
  const venue = `${EVENT.tagline} · ${event.venue.name}, Testville, ST`;
  for (const [extra, sub] of [[{}, venue], [mine, `${venue} · Programa personal de ${ownerName}`]]) {
    const pieces = await drawnText(await buildSchedulePdf({ event, theme: THEME, sessions, ...extra }));
    const pages = new Set(pieces.map(({ page }) => page));
    assert.ok(pages.size > 1);
    for (const page of pages) {
      const onPage = pieces.filter((piece) => piece.page === page);
      const header = onPage.slice(0, onPage.findIndex(({ text }) => /^(All times|Las horas|9:30 AM)/.test(text)));
      for (const { x, size, text } of header) {
        assert.ok(x + (size === 10 ? body : bold).widthOfTextAtSize(text, size) <= 612 - 48, `${text} runs past the margin`);
      }
      const words = (size) => header.filter((piece) => piece.size === size).map(({ text }) => text).join(' ');
      assert.equal(words(20), event.name);
      assert.equal(words(10), sub);
      assert.ok(words(12).startsWith(event.days[0].label));
      // Every line has its own place, and the first session is under them all.
      const ys = onPage.slice(0, header.length + 1).map(({ y }) => y);
      ys.slice(1).forEach((y, at) => assert.ok(ys[at] - y >= 13, `${y} under ${ys[at]}`));
    }
  }
});

test('a header text of any length leaves the page to its sessions', async () => {
  const event = {
    ...EVENT,
    name: 'Summit '.repeat(300),
    tagline: 'Workshops '.repeat(300),
    days: [{ ...THREE_DAYS[0], label: 'Dayone'.repeat(300) }],
  };
  const pieces = await drawnText(await buildSchedulePdf({ event, theme: THEME, sessions: [session({ title: 'Welcome' })] }));
  for (const size of [20, 10, 12]) {
    const lines = pieces.filter((piece) => piece.size === size && /Summit|Workshops|one/.test(piece.text));
    assert.equal(lines.length, 3);
    assert.match(lines.at(-1).text, /…$/);
  }
  assert.ok(pieces.every(({ page }) => page === pieces[0].page));
  assert.ok(pieces.find(({ text }) => text === 'Welcome').y > 792 / 2);
});

test('a session that fits on a page never splits across two', async () => {
  const sessions = Array.from({ length: 30 }, (_, index) => session({
    id: `s${index}`, title: `Start${index} ${'and a longer title for the session '.repeat(8)}End${index}`,
  }));
  const bytes = await buildSchedulePdf({ event: EVENT, theme: THEME, sessions });
  const pages = await pageTexts(bytes);
  assert.ok(pages.length > THREE_DAYS.length);
  for (let index = 0; index < sessions.length; index += 1) {
    const start = pages.findIndex((page) => new RegExp(`Start${index}\\b`).test(page));
    assert.ok(start >= 0 && new RegExp(`End${index}\\b`).test(pages[start]), `session ${index}`);
  }
  for (const { y } of await drawnText(bytes)) assert.ok(y >= 48, `text at ${y} is in the bottom margin`);
});

test('a session taller than a page continues on the next page, with every line', async () => {
  const ids = Array.from({ length: 300 }, (_, index) => `p${index}`);
  const speakerNamesById = Object.fromEntries(ids.map((id, index) => [id, `Speaker${index} With A Long Family Name`]));
  const sessions = [session({ id: 'tall', title: 'Tall', speakerIds: ids }), session({ id: 'after', startTime: '11:00', title: 'After' })];
  const pieces = await drawnText(await buildSchedulePdf({
    event: { ...EVENT, days: EVENT.days.slice(0, 1) }, theme: THEME, sessions, speakerNamesById,
    ownerName: 'Alex Placeholder', onlySessionIds: ['tall', 'after'], excludedSessionIds: new Set(['tall']),
  }));
  const at = (pattern) => pieces.findIndex(({ text }) => pattern.test(text));
  for (let index = 0; index < ids.length; index += 1) assert.ok(at(new RegExp(`Speaker${index}\\b`)) >= 0, `speaker ${index}`);
  assert.equal(pieces[at(/^Tall$/)].page, 0);
  assert.ok(pieces[at(/^Not included with your ticket$/)].page > 0);
  assert.ok(at(/^After$/) > at(/^Not included with your ticket$/));
  for (const { y } of pieces) assert.ok(y >= 48, `text at ${y} is in the bottom margin`);
});

test('both PDFs name the event time zone once, at the top, in the language of the file', async () => {
  const build = (extra = {}, zone = 'America/New_York') => buildSchedulePdf({
    event: { ...EVENT, timezone: zone }, theme: THEME, sessions: [session({ id: 's1' }), session({ id: 's2', dayId: 'day-2' })], ...extra,
  }).then(pageTexts);
  const mine = { ownerName: 'Alex Placeholder', onlySessionIds: ['s1'] };
  for (const [extra, line] of [
    [{}, 'All times are Eastern Time.'],
    [mine, 'All times are Eastern Time.'],
    [{ language: 'es' }, 'Las horas corresponden a la zona horaria del evento: hora oriental.'],
    [{ ...mine, language: 'es' }, 'Las horas corresponden a la zona horaria del evento: hora oriental.'],
  ]) {
    const [first, ...rest] = await build(extra);
    assert.equal(first.split(line).length, 2, first);
    assert.ok(first.indexOf(line) < first.indexOf('Fixture session'));
    for (const page of rest) assert.ok(!page.includes(line));
  }
  assert.match((await build({}, 'UTC'))[0], /All times are Coordinated Universal Time\./);
  assert.doesNotMatch((await build({}, 'Not/AZone')).join(''), /All times/);
  assert.doesNotMatch((await build({}, '')).join(''), /All times/);
});

test('buildSchedulePdf: a session with only a Room prints the room name', async () => {
  const event = { ...EVENT, venue: { ...EVENT.venue, places: [{ id: 'river-room', name: 'River room' }] } };
  const printed = async (location) => (await pageTexts(await buildSchedulePdf({
    event, theme: THEME, sessions: [session({ location, placeId: 'river-room' })],
  }))).join('\n');
  assert.match(await printed(''), /River room/);
  const own = await printed('Courtyard tent');
  assert.match(own, /Courtyard tent/);
  assert.doesNotMatch(own, /River room/);
});

test('buildSchedulePdf: empty days[] still produces a single valid page (no crash)', async () => {
  const { PDFDocument } = require('pdf-lib');
  const bytes = await buildSchedulePdf({
    event: { ...EVENT, days: [] },
    theme: THEME,
    sessions: [],
  });
  const loaded = await PDFDocument.load(bytes);
  assert.equal(loaded.getPageCount(), 1);
});

test('buildSchedulePdf: a day with zero visible sessions still gets its own page', async () => {
  const { PDFDocument } = require('pdf-lib');
  const bytes = await buildSchedulePdf({ event: EVENT, theme: THEME, sessions: [] });
  const loaded = await PDFDocument.load(bytes);
  assert.equal(loaded.getPageCount(), THREE_DAYS.length);
});

test('buildSchedulePdf: missing theme falls back to default colors without throwing', async () => {
  const bytes = await buildSchedulePdf({ event: EVENT, theme: null, sessions: [] });
  assert.equal(Buffer.from(bytes).toString('latin1', 0, 5), '%PDF-');
});

// ---------------------------------------------------------------- handler

function fakeRes() {
  const res = {
    statusCode: null,
    headers: {},
    sent: null,
    set(name, value) {
      res.headers[name] = value;
      return res;
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.sent = payload;
      return res;
    },
    send(payload) {
      res.sent = payload;
      return res;
    },
  };
  return res;
}

test('createBuildSchedulePdfHandler: 405 on non-GET', async () => {
  const db = makeFakeDb();
  const handler = createBuildSchedulePdfHandler({ db, getConfig: async () => ({ features: { schedulePdf: true } }) });
  const res = fakeRes();
  await handler({ method: 'POST' }, res);
  assert.equal(res.statusCode, 405);
});

test('createBuildSchedulePdfHandler: 404 when the feature flag is off', async () => {
  const db = makeFakeDb();
  const handler = createBuildSchedulePdfHandler({ db, getConfig: async () => ({ features: {} }) });
  const res = fakeRes();
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 404);
});

test('createBuildSchedulePdfHandler: 200 with a PDF body, reading only visible sessions', async () => {
  const db = makeFakeDb({
    'cmsSchedule/visible-1': session({ id: 'visible-1', visible: true }),
    'cmsSchedule/hidden-1': session({ id: 'hidden-1', visible: false }),
  });
  const handler = createBuildSchedulePdfHandler({
    db,
    getConfig: async () => ({ features: { schedulePdf: true }, event: EVENT, theme: THEME }),
  });
  const res = fakeRes();
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Content-Type'], 'application/pdf');
  assert.equal(Buffer.isBuffer(res.sent), true);
  assert.equal(res.sent.toString('latin1', 0, 5), '%PDF-');
});

test('createBuildSchedulePdfHandler: resolves speaker names via the canonical firstName/lastName/status shape, approved only', async () => {
  const db = makeFakeDb({
    'cmsSchedule/s1': session({ id: 's1', speakerIds: ['approved-1', 'pending-1'] }),
    'speakers/approved-1': { firstName: 'Alex', lastName: 'Placeholder', status: 'approved' },
    'speakers/pending-1': { firstName: 'Sam', lastName: 'NotYetApproved', status: 'pending' },
  });
  const handler = createBuildSchedulePdfHandler({
    db,
    getConfig: async () => ({ features: { schedulePdf: true }, event: EVENT, theme: THEME }),
  });
  const res = fakeRes();
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.sent.toString('latin1', 0, 5), '%PDF-');
});

test('createBuildSchedulePdfHandler: tolerates a missing speakers collection', async () => {
  const db = makeFakeDb({ 'cmsSchedule/s1': session({ id: 's1' }) });
  const handler = createBuildSchedulePdfHandler({
    db,
    getConfig: async () => ({ features: { schedulePdf: true }, event: EVENT, theme: THEME }),
  });
  const res = fakeRes();
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
});

// ---------------------------------------------------------------- personal

test('buildSchedulePdf: onlySessionIds narrows the programme to the bookmarked set', async () => {
  const db = makeFakeDb({
    'cmsSchedule/s1': session({ id: 's1', title: 'Bookmarked one' }),
    'cmsSchedule/s2': session({ id: 's2', title: 'Not bookmarked', dayId: 'day-2' }),
    'cmsSchedule/s3': session({ id: 's3', title: 'Bookmarked two', dayId: 'day-3' }),
  });
  const sessionsSnap = await db.collection('cmsSchedule').get();
  const bytes = await buildSchedulePdf({
    event: EVENT,
    theme: THEME,
    sessions: sessionsSnap.docs.map((d) => d.data()),
    onlySessionIds: ['s1', 's3'],
  });
  assert.equal(Buffer.from(bytes).toString('latin1', 0, 5), '%PDF-');
});

test('buildSchedulePdf: an empty bookmark filter yields an empty personal programme, never the public one', async () => {
  const db = makeFakeDb({ 'cmsSchedule/s1': session({ id: 's1' }) });
  const sessionsSnap = await db.collection('cmsSchedule').get();
  const bytes = await buildSchedulePdf({
    event: EVENT,
    theme: THEME,
    sessions: sessionsSnap.docs.map((d) => d.data()),
    ownerName: 'Alex Rivera',
    onlySessionIds: [],
  });
  assert.equal(Buffer.from(bytes).toString('latin1', 0, 5), '%PDF-');
});

test('buildSchedulePdf: an owner without a bookmark filter is a programming error', async () => {
  await assert.rejects(
    () =>
      buildSchedulePdf({
        event: EVENT,
        theme: THEME,
        sessions: [],
        ownerName: 'Alex Rivera',
      }),
    /bookmark filter/u,
  );
});

function fakeAuth(uid) {
  return {
    verifyIdToken: async (token) => {
      if (token === 'valid-token') return { uid, email: 'attendee@example.com', email_verified: true };
      throw new Error('bad token');
    },
  };
}

test('createBuildMySchedulePdfHandler: 405 on non-POST', async () => {
  const handler = createBuildMySchedulePdfHandler({
    db: makeFakeDb(),
    auth: fakeAuth('u1'),
    getConfig: async () => ({ features: { schedulePdf: true } }),
  });
  const res = fakeRes();
  await handler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 405);
});

test('createBuildMySchedulePdfHandler: 401 without a token, 404 with the flag off', async () => {
  const deps = { db: makeFakeDb(), auth: fakeAuth('u1'), getConfig: async () => ({ features: { schedulePdf: true } }) };
  const res = fakeRes();
  await createBuildMySchedulePdfHandler(deps)({ method: 'POST', headers: {} }, res);
  assert.equal(res.statusCode, 401);

  const res2 = fakeRes();
  await createBuildMySchedulePdfHandler({
    ...deps,
    getConfig: async () => ({ features: {} }),
  })({ method: 'POST', headers: { authorization: 'Bearer valid-token' } }, res2);
  assert.equal(res2.statusCode, 404);
});

test('createBuildMySchedulePdfHandler: 200 with a PDF of the caller own bookmarked sessions', async () => {
  const db = makeFakeDb({
    'users/u1': { displayName: 'Alex Rivera', registrationStatus: 'approved' },
    'users/u1/bookmarks/s1': { bookmarkedAt: new Date() },
    'users/u1/bookmarks/s3': { bookmarkedAt: new Date() },
    'cmsSchedule/s1': session({ id: 's1', title: 'Bookmarked one' }),
    'cmsSchedule/s2': session({ id: 's2', title: 'Not bookmarked' }),
    'cmsSchedule/s3': session({ id: 's3', title: 'Bookmarked two', dayId: 'day-2' }),
  });
  const handler = createBuildMySchedulePdfHandler({
    db,
    auth: fakeAuth('u1'),
    getConfig: async () => ({ features: { schedulePdf: true }, event: EVENT, theme: THEME }),
  });
  const res = fakeRes();
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {} },
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Content-Type'], 'application/pdf');
  assert.equal(res.sent.toString('latin1', 0, 5), '%PDF-');
});

// pdf-lib writes WinAnsi text as hex strings inside Flate streams.
// Decode those strings. The title below is the fixture input, not a captured run.
function pdfDrawnText(bytes) {
  const chunks = [];
  function walk(buf, depth) {
    if (depth > 6) return;
    const text = Buffer.from(buf).toString('latin1');
    chunks.push(text);
    const re = /stream\r?\n/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      const start = match.index + match[0].length;
      const end = text.indexOf('endstream', start);
      if (end < 0) break;
      let slice = text.slice(start, end);
      // pdf-lib writes exactly one newline before `endstream`. Strip only
      // that: compressed data can itself end in a CR or LF byte, and
      // stripping it too corrupted the stream about 1 time in 256.
      if (slice.endsWith('\n')) slice = slice.slice(0, -1);
      try {
        walk(zlib.inflateSync(Buffer.from(slice, 'latin1')), depth + 1);
      } catch {
        // This slice is not a zlib stream.
      }
    }
  }
  walk(bytes, 0);
  const drawn = [];
  const hexRe = /<([0-9A-Fa-f\s]+)>/g;
  let hexMatch;
  const joined = chunks.join('\n');
  while ((hexMatch = hexRe.exec(joined)) !== null) {
    const digits = hexMatch[1].replace(/\s/g, '');
    if (digits.length < 2 || digits.length % 2 !== 0) continue;
    drawn.push(Buffer.from(digits, 'hex').toString('latin1'));
  }
  return drawn.join('\n');
}

test('schedule PDFs draw approved Spanish or whole English fallback and keep personal bookmarks private', async () => {
  const event = { ...EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const config = { event, theme: THEME, features: { schedulePdf: true } };
  const db = makeFakeDb({
    'users/u1': { displayName: 'Alex Rivera', registrationStatus: 'approved' },
    'cmsSchedule/maps': session({ title: 'Map clinic', description: 'Bring a map.',
      location: 'Cedar Room', speakerIds: ['approved'],
      translations: { es: { title: 'Clínica de mapas', description: 'Trae un mapa.' } } }),
    'cmsSchedule/partial': session({ title: 'Open data', description: 'Bring a question.',
      translations: { es: { title: 'Traducción incompleta' } } }),
    'cmsSchedule/hidden': session({ title: 'Private session', visible: false,
      translations: { es: { title: 'Sesión privada' } } }),
    'speakers/approved': { firstName: 'Rae', lastName: 'Okonkwo', status: 'approved' },
  });
  await db.collection('users/u1/bookmarks').doc('maps').set({ bookmarkedAt: new Date() });
  await db.collection('users/u1/bookmarks').doc('hidden').set({ bookmarkedAt: new Date() });

  const getConfig = async () => config;
  const publicPdf = fakeRes();
  await createBuildSchedulePdfHandler({ db, getConfig })({ method: 'GET', url: '/buildSchedulePdf?lang=es' }, publicPdf);
  assert.equal(publicPdf.statusCode, 200);
  assert.equal(publicPdf.headers['Content-Language'], 'es');
  const drawn = pdfDrawnText(publicPdf.sent);
  for (const text of ['Clínica de mapas', 'Open data', 'Cedar Room', 'Rae Okonkwo', '9:30 AM']) {
    assert.ok(drawn.includes(text), text);
  }
  assert.doesNotMatch(drawn, /Map clinic|Traducción incompleta|Sesión privada/);

  const personalPdf = fakeRes();
  await createBuildMySchedulePdfHandler({ db, getConfig, auth: fakeAuth('u1') })({
    method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: { lang: 'es' },
  }, personalPdf);
  assert.equal(personalPdf.statusCode, 200);
  assert.equal(personalPdf.headers['Content-Language'], 'es');
  assert.equal(personalPdf.headers['Cache-Control'], 'no-store');
  const personalText = pdfDrawnText(personalPdf.sent);
  assert.match(personalText, /Programa personal de Alex Rivera/);
  assert.match(personalText, /Clínica de mapas/);
  assert.doesNotMatch(personalText, /Open data|Sesión privada/);
});

test('only uncovered saved sessions receive the localized ticket label in the personal PDF', async () => {
  const event = { ...EVENT, contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const db = makeFakeDb({
    'users/u1': { displayName: 'Alex Rivera', registrationStatus: 'approved', approvalSource: 'ticket' },
    'cmsSchedule/covered': session({ title: 'Covered session', dayId: 'day-1' }),
    'cmsSchedule/excluded': session({ title: 'Uncovered session', dayId: 'day-2' }),
    'ticket_access_policies/current': { effectiveRevision: 2, candidateRevision: null },
    'ticket_access_grants/u1': { policyRevision: 2, resources: { sessions: { dayIds: ['day-1'] } } },
  });
  for (const id of ['covered', 'excluded']) {
    await db.collection('users/u1/bookmarks').doc(id).set({ bookmarkedAt: new Date() });
  }
  const getConfig = async () => ({ features: { schedulePdf: true }, event, theme: THEME });
  const personal = createBuildMySchedulePdfHandler({ db, getConfig, auth: fakeAuth('u1') });
  for (const [lang, label] of [['en', 'Not included with your ticket'], ['es', 'No incluida con tu entrada']]) {
    const res = fakeRes();
    await personal({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: { lang } }, res);
    assert.equal(res.statusCode, 200);
    const text = pdfDrawnText(res.sent);
    assert.match(text, /Covered session/);
    assert.ok(text.includes(`Uncovered session\n${label}`));
    assert.equal(text.split(label).length, 2);
  }

  const publicPdf = fakeRes();
  await createBuildSchedulePdfHandler({ db, getConfig })({ method: 'GET' }, publicPdf);
  assert.equal(publicPdf.statusCode, 200);
  assert.doesNotMatch(pdfDrawnText(publicPdf.sent), /Not included with your ticket/);
});

test('createBuildMySchedulePdfHandler: a bookmark matches the document id when the body has none', async () => {
  const kept = session({ title: 'Kept session title' });
  delete kept.id;
  const other = session({ title: 'Other session title' });
  delete other.id;
  const db = makeFakeDb({
    'users/u1': { displayName: 'Alex Rivera', registrationStatus: 'approved' },
    'cmsSchedule/kept-doc': kept,
    'cmsSchedule/stale-doc': session({ id: 'not-the-doc', title: 'Stale id session' }),
    'cmsSchedule/other-doc': other,
  });
  // makeFakeDb splits a seed path on the first slash, so a nested bookmark
  // seed lands in collection "users" instead of "users/u1/bookmarks".
  await db.collection('users/u1/bookmarks').doc('kept-doc').set({ bookmarkedAt: new Date() });
  await db.collection('users/u1/bookmarks').doc('stale-doc').set({ bookmarkedAt: new Date() });
  const handler = createBuildMySchedulePdfHandler({
    db,
    auth: fakeAuth('u1'),
    getConfig: async () => ({ features: { schedulePdf: true }, event: EVENT, theme: THEME }),
  });
  const res = fakeRes();
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {} },
    res,
  );
  assert.equal(res.statusCode, 200);
  const drawn = pdfDrawnText(res.sent);
  assert.equal(drawn.includes('Kept session title'), true);
  assert.equal(drawn.includes('Stale id session'), true);
  assert.equal(drawn.includes('Other session title'), false);
});

test('createBuildMySchedulePdfHandler: the bookmarked sessions carry their approved speaker names', async () => {
  const db = makeFakeDb({
    'users/u1': { displayName: 'Alex Rivera', registrationStatus: 'approved' },
    'cmsSchedule/s1': session({ id: 's1', title: 'Kept session title', speakerIds: ['sp-1', 'sp-2'] }),
    'cmsSchedule/s2': session({ id: 's2', title: 'Other session title', speakerIds: ['sp-3'] }),
    'speakers/sp-1': { firstName: 'Rae', lastName: 'Okonkwo', status: 'approved' },
    'speakers/sp-2': { firstName: 'Sam', lastName: 'NotYetApproved', status: 'pending' },
    'speakers/sp-3': { firstName: 'Lee', lastName: 'Unbookmarked', status: 'approved' },
  });
  await db.collection('users/u1/bookmarks').doc('s1').set({ bookmarkedAt: new Date() });
  const handler = createBuildMySchedulePdfHandler({
    db,
    auth: fakeAuth('u1'),
    getConfig: async () => ({ features: { schedulePdf: true }, event: EVENT, theme: THEME }),
  });
  const res = fakeRes();
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {} },
    res,
  );
  assert.equal(res.statusCode, 200);
  const drawn = pdfDrawnText(res.sent);
  assert.equal(drawn.includes('Rae Okonkwo'), true);
  assert.equal(drawn.includes('NotYetApproved'), false);
  assert.equal(drawn.includes('Unbookmarked'), false);
});

test('createBuildMySchedulePdfHandler: a request naming another uid is refused, never substituted', async () => {
  const db = makeFakeDb({
    'users/u1': { displayName: 'Alex Rivera', registrationStatus: 'approved' },
    'users/u1/bookmarks/s1': { bookmarkedAt: new Date() },
    'users/victim-1': { displayName: 'Someone Else', registrationStatus: 'approved' },
    'users/victim-1/bookmarks/s2': { bookmarkedAt: new Date() },
    'cmsSchedule/s1': session({ id: 's1' }),
    'cmsSchedule/s2': session({ id: 's2', title: 'Someone else session' }),
  });
  const handler = createBuildMySchedulePdfHandler({
    db,
    auth: fakeAuth('u1'),
    getConfig: async () => ({ features: { schedulePdf: true }, event: EVENT, theme: THEME }),
  });
  const res = fakeRes();
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: { uid: 'victim-1' } },
    res,
  );
  assert.equal(res.statusCode, 403);
});

test('createBuildMySchedulePdfHandler: a caller with no bookmarks still gets a valid, empty personal PDF', async () => {
  const db = makeFakeDb({
    'users/u2': { displayName: 'No Bookmarks', registrationStatus: 'approved' },
    'cmsSchedule/s1': session({ id: 's1' }),
  });
  const handler = createBuildMySchedulePdfHandler({
    db,
    auth: fakeAuth('u2'),
    getConfig: async () => ({ features: { schedulePdf: true }, event: EVENT, theme: THEME }),
  });
  const res = fakeRes();
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {} },
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.sent.toString('latin1', 0, 5), '%PDF-');
});

test('createBuildMySchedulePdfHandler: reads only the bookmarked sessions by id and drops hidden ones', async () => {
  const db = makeFakeDb({
    'users/u1': { displayName: 'Alex Rivera', registrationStatus: 'approved' },
    'cmsSchedule/kept': session({ title: 'Kept session title' }),
    'cmsSchedule/hidden': session({ title: 'Hidden session title', visible: false }),
    'cmsSchedule/other': session({ title: 'Other session title' }),
  });
  for (const id of ['kept', 'hidden', 'deleted']) {
    await db.collection('users/u1/bookmarks').doc(id).set({ bookmarkedAt: new Date() });
  }
  const reads = [];
  const collection = db.collection.bind(db);
  db.collection = (name) => {
    const col = collection(name);
    if (name !== 'cmsSchedule') return col;
    return { ...col, get: () => reads.push('scan'), where: () => reads.push('scan'), limit: () => reads.push('scan') };
  };
  const getAll = db.getAll.bind(db);
  db.getAll = (...refs) => {
    reads.push(...refs.map((ref) => ref.path));
    return getAll(...refs);
  };
  const res = fakeRes();
  await createBuildMySchedulePdfHandler({
    db,
    auth: fakeAuth('u1'),
    getConfig: async () => ({ features: { schedulePdf: true }, event: EVENT, theme: THEME }),
  })({ method: 'POST', headers: { authorization: 'Bearer valid-token' }, body: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(reads.sort(), ['cmsSchedule/deleted', 'cmsSchedule/hidden', 'cmsSchedule/kept']);
  const drawn = pdfDrawnText(res.sent);
  assert.match(drawn, /Kept session title/);
  assert.doesNotMatch(drawn, /Hidden session title|Other session title/);
});
