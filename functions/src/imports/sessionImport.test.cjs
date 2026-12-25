'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const sessionImport = require('./sessionImport.cjs');
const { internals: { importKeyId } } = require('./recordImport.cjs');
const {
  T0,
  EVENT_CONFIG,
  FORBIDDEN_COLLECTIONS,
  makeDb,
  callImport,
  previewAndCommit,
  writtenCollections,
} = require('./importTestKit.cjs');

const { normalizeClock, sessionIdFromTitle } = sessionImport.internals;

const MAPPING = {
  externalId: 'Ref',
  title: 'Title',
  description: 'Abstract',
  day: 'Day',
  startTime: 'Start',
  endTime: 'End',
  track: 'Track',
  place: 'Room',
  speakers: 'Speakers',
};
const ROW = {
  Ref: 'SES-1',
  Title: 'Verification at speed',
  Abstract: 'How a desk checks claims on deadline.',
  Day: '2026-11-12',
  Start: '9:30 AM',
  End: '10:15',
  Track: 'Main hall',
  Room: 'Hall 1',
  Speakers: '',
};
const body = (rows, mapping = MAPPING) => ({ type: 'sessions', mapping, rows });

/** A speaker an earlier speaker import created, plus one made in the editor. */
function speakerSeed() {
  return {
    'speakers/spk-a': { firstName: 'Ada', lastName: 'Lovelace', slug: 'ada-lovelace', status: 'draft' },
    'speakers/spk-b': { firstName: 'Grace', lastName: 'Hopper', slug: 'grace-hopper', status: 'approved' },
    [`record_imports/${importKeyId('speakers', 'SPK-1')}`]: { type: 'speakers', externalId: 'SPK-1', docId: 'spk-a', values: {} },
  };
}

function sessionKey(db, externalId) {
  return db.read('record_imports', importKeyId('sessions', externalId));
}

/* ---------------------------------------------------------------- */
/* Parsing and mapping                                              */
/* ---------------------------------------------------------------- */

test('normalizeClock: 24-hour and 12-hour times become HH:MM; anything else is left for the validator', () => {
  assert.equal(normalizeClock('9:30'), '09:30');
  assert.equal(normalizeClock('09:30'), '09:30');
  assert.equal(normalizeClock('9:30 AM'), '09:30');
  assert.equal(normalizeClock('12:00 pm'), '12:00');
  assert.equal(normalizeClock('12 AM'), '00:00');
  assert.equal(normalizeClock('3pm'), '15:00');
  assert.equal(normalizeClock('25:00'), '25:00');
  assert.equal(normalizeClock('soon'), 'soon');
});

test('sessionIdFromTitle: the editor rule, accents dropped', () => {
  assert.equal(sessionIdFromTitle('Café: Data & Désks!'), 'cafe-data-desks');
});

test('mapRow: day by date or label, track by name or letter, place by name or id', () => {
  const context = { days: EVENT_CONFIG.days, tracks: EVENT_CONFIG.tracks, places: EVENT_CONFIG.venue.places };
  const one = sessionImport.mapRow({ row: ROW, mapping: MAPPING, context });
  assert.equal(one.ok, true);
  assert.deepEqual(one.input.values, {
    title: 'Verification at speed',
    description: 'How a desk checks claims on deadline.',
    startTime: '09:30',
    endTime: '10:15',
    dayId: 'day-1',
    track: 'A',
    placeId: 'hall-1',
  });
  const two = sessionImport.mapRow({
    row: { ...ROW, Day: 'opening day', Track: 'b', Room: 'room-2' },
    mapping: MAPPING,
    context,
  });
  assert.deepEqual([two.input.values.dayId, two.input.values.track, two.input.values.placeId], ['day-1', 'B', 'room-2']);
});

test('mapRow: a day or track the event does not define is a row error that names it; an unknown room is kept as the location text', () => {
  const context = { days: EVENT_CONFIG.days, tracks: EVENT_CONFIG.tracks, places: EVENT_CONFIG.venue.places };
  const mapped = sessionImport.mapRow({
    row: { ...ROW, Day: '2027-01-01', Track: 'Z', Room: 'Annex' },
    mapping: MAPPING,
    context,
  });
  assert.equal(mapped.ok, false);
  assert.deepEqual(mapped.reasons.map((r) => r.split(':')[0]), ['day', 'track']);
  const room = sessionImport.mapRow({ row: { ...ROW, Room: 'Annex' }, mapping: MAPPING, context });
  assert.deepEqual([room.input.values.placeId, room.input.values.location], [null, 'Annex']);
  assert.match(room.notes[0], /^place: "Annex" is not a room in event settings/);
});

test('mapRow: a date two days share is a row error that names them; their labels and ids still match, issue 1994', () => {
  const days = [
    { id: 'main', label: 'Summit day', date: '2027-03-12', startTime: '08:30', endTime: '17:00' },
    { id: 'evening', label: 'Happy hour', date: '2027-03-12', startTime: '17:30', endTime: '19:30' },
  ];
  const context = { days, tracks: EVENT_CONFIG.tracks, places: EVENT_CONFIG.venue.places };
  const byDate = sessionImport.mapRow({ row: { ...ROW, Day: '2027-03-12' }, mapping: MAPPING, context });
  assert.equal(byDate.ok, false);
  assert.ok(byDate.reasons.includes('day: "2027-03-12" has 2 days. Use one of their IDs: main (Summit day), evening (Happy hour).'));
  // A label that reads as the shared date does not pick one of them.
  const dated = { ...context, days: [{ ...days[0], label: '2027-03-12' }, days[1]] };
  assert.equal(sessionImport.mapRow({ row: { ...ROW, Day: '2027-03-12' }, mapping: MAPPING, context: dated }).ok, false);
  for (const [Day, dayId] of [['happy hour', 'evening'], ['main', 'main']]) {
    assert.equal(sessionImport.mapRow({ row: { ...ROW, Day }, mapping: MAPPING, context }).input.values.dayId, dayId);
  }
});

test('mapRow: the no-materials column reads yes as the mark; no or a blank cell clears it; anything else is a row error', () => {
  const context = { days: EVENT_CONFIG.days, tracks: EVENT_CONFIG.tracks, places: EVENT_CONFIG.venue.places };
  const mapping = { ...MAPPING, materialsNotNeeded: 'No materials' };
  const read = (cell) => sessionImport.mapRow({ row: { ...ROW, 'No materials': cell }, mapping, context });
  for (const yes of ['yes', 'Yes', 'Y', 'true', 'TRUE', '1']) assert.equal(read(yes).input.values.materialsNotNeeded, true, yes);
  for (const no of ['no', 'No', 'n', 'false', '0']) assert.equal(read(no).input.values.materialsNotNeeded, null, no);
  assert.equal(read('').input.values.materialsNotNeeded, null);
  assert.equal(read('   ').input.values.materialsNotNeeded, null);
  const bad = read('maybe');
  assert.equal(bad.ok, false);
  assert.match(bad.reasons[0], /^materialsNotNeeded: "maybe"/);
  // Not mapped: the stored value is left alone.
  assert.equal('materialsNotNeeded' in sessionImport.mapRow({ row: ROW, mapping: MAPPING, context }).input.values, false);
});

test('an imported session that needs no materials is stored with the mark, and "no" on a re-import changes nothing on a session without it', async () => {
  const db = makeDb();
  const mapping = { ...MAPPING, materialsNotNeeded: 'No materials' };
  const { commit } = await previewAndCommit(db, body([{ ...ROW, 'No materials': 'yes' }], mapping));
  assert.equal(commit.body.rows[0].verdict, 'create');
  assert.equal(db.read('cmsSchedule_drafts', 'verification-at-speed').materialsNotNeeded, true);

  // A session the editor saved with the box clear (null) and a file that
  // says "no" agree: the row is unchanged, with no conflict note.
  const other = makeDb();
  await previewAndCommit(other, body([{ ...ROW, 'No materials': '' }], mapping));
  const again = await previewAndCommit(other, body([{ ...ROW, 'No materials': 'no' }], mapping));
  assert.equal(again.preview.body.rows[0].verdict, 'unchanged');
  assert.deepEqual(again.preview.body.rows[0].notes ?? [], []);
});

/* ---------------------------------------------------------------- */
/* Create                                                           */
/* ---------------------------------------------------------------- */

test('a new session is a draft that a publish shows; no live document is written', async () => {
  const db = makeDb();
  const { preview, commit } = await previewAndCommit(db, body([ROW]));
  assert.equal(preview.body.rows[0].verdict, 'create');
  assert.equal(commit.body.rows[0].verdict, 'create');
  assert.equal(commit.body.rows[0].docId, 'verification-at-speed');

  const draft = db.read('cmsSchedule_drafts', 'verification-at-speed');
  assert.equal(draft.visible, true);
  assert.equal(draft.status, 'dirty');
  assert.equal(draft.title, 'Verification at speed');
  assert.equal(draft.dayId, 'day-1');
  assert.equal(draft.startTime, '09:30');
  assert.deepEqual(draft.speakerIds, []);
  assert.equal(db.read('cmsSchedule', 'verification-at-speed'), undefined);

  const written = writtenCollections(db);
  for (const forbidden of FORBIDDEN_COLLECTIONS) assert.ok(!written.includes(forbidden), forbidden);
});

test('speakers link by speaker external ID or by slug; an unknown one is a row error', async () => {
  const db = makeDb(speakerSeed());
  const input = body([
    { ...ROW, Speakers: 'SPK-1; grace-hopper' },
    { ...ROW, Ref: 'SES-2', Title: 'Second', Speakers: 'SPK-404' },
  ]);
  const preview = await callImport(db, input);
  assert.equal(preview.body.rows[0].verdict, 'create');
  const commit = await callImport(db, {
    ...input, dryRun: false, confirmDigest: preview.body.digest, expectedPlan: preview.body.plan,
  });
  assert.equal(commit.statusCode, 200);
  assert.equal(commit.body.rows[0].verdict, 'create');
  assert.deepEqual(db.read('cmsSchedule_drafts', 'verification-at-speed').speakerIds, ['spk-a', 'spk-b']);
  assert.equal(commit.body.rows[1].verdict, 'error');
  assert.deepEqual(commit.body.rows[1].reasons, [
    'speakers: "SPK-404" is not a speaker on this site. Add or import the speaker first, or correct the name.',
  ]);
});

test('a confirmed import can update a parent and child in either row order', async () => {
  const session = {
    description: ROW.Abstract, dayId: 'day-1', startTime: '09:30', endTime: '10:15',
    track: 'A', visible: true, revision: 1,
  };
  const seed = {
    'cmsSchedule/workshop': { ...session, title: 'Workshop' },
    'cmsSchedule/clinic': { ...session, title: 'Clinic', parentId: 'workshop' },
  };
  const parent = { Ref: 'parent', Slug: 'workshop', Title: 'Workshop', Location: 'Main hall' };
  const child = { Ref: 'child', Slug: 'clinic', Title: 'Clinic', Location: 'Room 1' };
  const mapping = { externalId: 'Ref', title: 'Title', slug: 'Slug', location: 'Location' };

  for (const rows of [[child, parent], [parent, child]]) {
    const db = makeDb(seed);
    const input = body(rows, mapping);
    const preview = await callImport(db, input);
    assert.deepEqual(preview.body.rows.map((r) => r.verdict), ['update', 'update']);
    const commit = await callImport(db, {
      ...input, dryRun: false, confirmDigest: preview.body.digest, expectedPlan: preview.body.plan,
    });
    assert.equal(commit.statusCode, 200);
    assert.deepEqual(commit.body.rows.map((r) => r.verdict), ['update', 'update']);
    assert.equal(db.read('cmsSchedule_drafts', 'workshop').location, 'Main hall');
    assert.equal(db.read('cmsSchedule_drafts', 'clinic').location, 'Room 1');
    assert.equal(db.read('cmsSchedule_drafts', 'clinic').parentId, 'workshop');
  }

  const db = makeDb(seed);
  const input = body([parent], mapping);
  const preview = await callImport(db, input);
  const runTransaction = db.runTransaction.bind(db);
  db.runTransaction = async (tx) => {
    // Inject the change after preflight and before the parent row's write.
    if (db.ids('admin_logs').length > 0) {
      await db.collection('cmsSchedule').doc('clinic').update({ dayId: 'day-2' });
    }
    return runTransaction(tx);
  };
  const stale = await callImport(db, {
    ...input, dryRun: false, confirmDigest: preview.body.digest, expectedPlan: preview.body.plan,
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.body.error.code, 'stale-confirmation');
  assert.equal(db.read('cmsSchedule_drafts', 'workshop'), undefined);
  assert.equal(sessionKey(db, 'parent'), undefined);
});

test('the shared session validator refuses a bad row, and its message reaches the preview', async () => {
  const db = makeDb();
  const { preview } = await previewAndCommit(db, body([{ ...ROW, Start: '11:00', End: '10:00', Abstract: '' }]));
  assert.equal(preview.body.rows[0].verdict, 'error');
  assert.deepEqual(preview.body.rows[0].reasons, [
    'endTime: must be after startTime',
  ]);
  assert.deepEqual(db.ids('cmsSchedule_drafts'), []);
});

test('a title whose id is taken by another session gets the next free suffix, with a note', async () => {
  const db = makeDb({ 'cmsSchedule/verification-at-speed': { title: 'Older', visible: true, revision: 1 } });
  const { preview, commit } = await previewAndCommit(db, body([ROW, { ...ROW, Ref: 'SES-2' }]));
  assert.deepEqual(commit.body.rows.map((r) => r.docId), ['verification-at-speed-2', 'verification-at-speed-3']);
  assert.match(preview.body.rows[0].notes[0], /^A session with the ID "verification-at-speed" already exists/);
});

test('a session typed in the editor is matched, not made twice: by its title and day, or by a mapped ID', async () => {
  const typed = {
    title: 'Verification at speed', description: 'Typed by staff.', dayId: 'day-1', visible: true, revision: 1,
  };
  const db = makeDb({ 'cmsSchedule/verification-at-speed': typed });
  const { preview, commit } = await previewAndCommit(db, body([ROW]));
  for (const res of [preview, commit]) {
    assert.equal(res.body.rows[0].verdict, 'update');
    assert.equal(res.body.rows[0].matched, true);
    assert.equal(res.body.rows[0].docId, 'verification-at-speed');
  }
  assert.match(commit.body.rows[0].notes[0], /^Matches the existing session "verification-at-speed" by its session ID/);
  assert.equal(sessionKey(db, 'SES-1').docId, 'verification-at-speed');
  const draft = db.read('cmsSchedule_drafts', 'verification-at-speed');
  assert.equal(draft.description, 'Typed by staff.', 'a value the record has is kept');
  assert.equal(draft.startTime, '09:30', 'an empty field is filled');
  assert.deepEqual(db.ids('cmsSchedule_drafts'), ['verification-at-speed'], 'no second session');

  // The same title on another day is another session.
  const otherDay = makeDb({ 'cmsSchedule/verification-at-speed': { ...typed, dayId: 'day-2' } });
  const second = await previewAndCommit(otherDay, body([ROW]));
  assert.equal(second.commit.body.rows[0].verdict, 'create');
  assert.equal(second.commit.body.rows[0].docId, 'verification-at-speed-2');

  // A mapped session ID matches whatever the title.
  const mapped = makeDb({ 'cmsSchedule_drafts/keynote': { title: 'Keynote' } });
  const byId = await previewAndCommit(mapped, body([{ ...ROW, Slug: 'keynote' }], { ...MAPPING, slug: 'Slug' }));
  assert.equal(byId.commit.body.rows[0].verdict, 'update');
  assert.equal(byId.commit.body.rows[0].docId, 'keynote');
  assert.equal(mapped.read('cmsSchedule_drafts', 'keynote').title, 'Keynote');
});

test('a row without an event day needs an explicit link to update a same-title session', async () => {
  const id = 'verification-at-speed';
  const existing = {
    title: ROW.Title, description: ROW.Abstract, dayId: 'day-1',
    startTime: '09:30', endTime: '10:15', visible: true, revision: 1,
  };
  const db = makeDb({ [`cmsSchedule/${id}`]: existing });
  const row = { Ref: ROW.Ref, Title: ROW.Title, Recording: 'https://video.example.org/1', Day: '' };
  const mapping = { externalId: 'Ref', title: 'Title', recordingUrl: 'Recording' };

  for (const columns of [mapping, { ...mapping, day: 'Day' }]) {
    const { preview, commit } = await previewAndCommit(db, body([row], columns));
    for (const result of [preview, commit]) {
      assert.equal(result.body.rows[0].verdict, 'error');
      assert.ok(result.body.rows[0].reasons.includes('dayId: must name an event day'));
    }
    assert.deepEqual(db.ids('cmsSchedule_drafts'), []);
    assert.equal(db.ids('record_imports').length, 0);
  }

  const linked = await previewAndCommit(db, body([{ ...row, Id: id }], { ...mapping, slug: 'Id' }));
  assert.equal(linked.commit.body.rows[0].verdict, 'update');
  assert.equal(sessionKey(db, row.Ref).docId, id);
  assert.equal(db.read('cmsSchedule_drafts', id).recordingUrl, row.Recording);

  const nextRecording = 'https://video.example.org/2';
  const reimport = await previewAndCommit(db, body([{ ...row, Recording: nextRecording }], mapping));
  assert.equal(reimport.commit.body.rows[0].verdict, 'update');
  assert.equal(db.read('cmsSchedule_drafts', id).recordingUrl, nextRecording);
  assert.deepEqual(db.read('cmsSchedule', id), existing);
});

test('a mapped ID that another external ID imported, or an earlier row uses, is a row error', async () => {
  const db = makeDb();
  const withId = { ...MAPPING, slug: 'Slug' };
  await previewAndCommit(db, body([{ ...ROW, Slug: 'keynote' }], withId));
  const { commit } = await previewAndCommit(db, body([{ ...ROW, Ref: 'SES-9', Slug: 'keynote' }], withId));
  assert.equal(commit.body.rows[0].verdict, 'error');
  assert.match(commit.body.rows[0].reasons[0], /^slug: the session "keynote" belongs to another external ID/);

  const twin = makeDb();
  const rows = [{ ...ROW, Slug: 'keynote' }, { ...ROW, Ref: 'SES-2', Slug: 'keynote' }];
  const second = await previewAndCommit(twin, body(rows, withId));
  assert.deepEqual(second.commit.body.rows.map((r) => r.verdict), ['create', 'error']);
  assert.match(second.commit.body.rows[1].reasons[0], /^slug: an earlier row of this file uses "keynote"/);
});

test('a removed speaker is a row error, by external ID or by slug', async () => {
  const db = makeDb({
    ...speakerSeed(),
    'speakers/spk-a': { firstName: 'Ada', lastName: 'Lovelace', slug: 'ada-lovelace', status: 'removed' },
  });
  for (const token of ['SPK-1', 'ada-lovelace']) {
    const { commit } = await previewAndCommit(db, body([{ ...ROW, Speakers: token }]));
    assert.equal(commit.body.rows[0].verdict, 'error');
    assert.match(commit.body.rows[0].reasons[0], new RegExp(`^speakers: "${token}" is a removed speaker`));
  }
  assert.deepEqual(db.ids('cmsSchedule_drafts'), []);
});

/* ---------------------------------------------------------------- */
/* Idempotency and reconciliation                                   */
/* ---------------------------------------------------------------- */

test('importing the same file again changes nothing and writes no draft', async () => {
  const db = makeDb(speakerSeed());
  const rows = [{ ...ROW, Speakers: 'SPK-1' }];
  await previewAndCommit(db, body(rows));
  const before = db.writes.length;
  const { commit } = await previewAndCommit(db, body(rows));
  assert.deepEqual(commit.body.summary, { create: 0, update: 0, unchanged: 1, error: 0 });
  assert.deepEqual(writtenCollections(db, before), ['admin_logs']);
});

test('an update after publish writes the draft only, keeps the visibility, and keeps unmapped edits', async () => {
  const db = makeDb();
  await previewAndCommit(db, body([ROW]));
  const id = sessionKey(db, 'SES-1').docId;
  // Staff publish the session visibly and give it a recording link, which
  // the file does not map.
  const draft = db.read('cmsSchedule_drafts', id);
  await db.collection('cmsSchedule').doc(id).set({ ...draft, visible: true, recordingUrl: 'https://video.example.org/1', revision: 1 });
  await db.collection('cmsSchedule_drafts').doc(id).delete();

  const { commit } = await previewAndCommit(db, body([{ ...ROW, End: '10:30' }]));
  assert.equal(commit.body.rows[0].verdict, 'update');
  assert.deepEqual(commit.body.rows[0].changedFields, ['endTime']);
  const next = db.read('cmsSchedule_drafts', id);
  assert.equal(next.endTime, '10:30');
  assert.equal(next.visible, true, 'the record keeps its visibility');
  assert.equal(next.recordingUrl, 'https://video.example.org/1');
  assert.equal(db.read('cmsSchedule', id).endTime, '10:15', 'the live session waits for a publish');
});

test('a staff edit to a mapped field is kept when the file changes it too', async () => {
  const db = makeDb();
  await previewAndCommit(db, body([ROW]));
  const id = sessionKey(db, 'SES-1').docId;
  await db.collection('cmsSchedule_drafts').doc(id).set({ title: 'Verification on deadline' }, { merge: true });

  const { commit } = await previewAndCommit(db, body([{ ...ROW, Title: 'Verification, fast' }]));
  assert.equal(commit.body.rows[0].verdict, 'unchanged');
  assert.match(commit.body.rows[0].notes[0], /^title: kept the value in the admin panel/);
  assert.equal(db.read('cmsSchedule_drafts', id).title, 'Verification on deadline');
});

test('a session staff deleted is not created again', async () => {
  const db = makeDb();
  await previewAndCommit(db, body([ROW]));
  const id = sessionKey(db, 'SES-1').docId;
  await db.collection('cmsSchedule_drafts').doc(id).delete();
  const { commit } = await previewAndCommit(db, body([ROW]));
  assert.equal(commit.body.rows[0].verdict, 'unchanged');
  assert.match(commit.body.rows[0].notes[0], /deleted in the admin panel/);
  assert.deepEqual(db.ids('cmsSchedule_drafts'), []);
});

// The event runs on Thursday, November 12 and Friday, November 13, 2026, 8 to 6.
const SHEET_MAPPING = { title: 'Session', day: 'Day', startTime: 'Time', place: 'Room', speakers: 'Speakers' };
const SHEET = [
  { Session: 'Opening keynote', Day: 'Thursday', Time: '9:00 AM - 9:45 AM', Room: 'Hall 1', Speakers: 'Ada Lovelace' },
  { Session: 'Lunch', Day: '11/12/2026', Time: '12 – 1', Room: '', Speakers: '' },
  { Session: 'Data clinic', Day: 'Fri Nov 13', Time: '1:30-2:15', Room: 'Annex', Speakers: 'Hopper, Grace and Ada Lovelace' },
  { Session: 'Lunch', Day: 'viernes', Time: '12pm to 1pm', Room: '', Speakers: '' },
];
const sheetBody = (rows) => ({ type: 'sessions', mapping: SHEET_MAPPING, rows });

test('a plain sheet with no IDs imports: written days, one time column, rooms not set up yet and speaker names', async () => {
  const db = makeDb(speakerSeed());
  const { commit } = await previewAndCommit(db, sheetBody(SHEET));
  assert.deepEqual(commit.body.rows.map((r) => [r.verdict, r.externalId, r.docId]), [
    ['create', null, 'opening-keynote'], ['create', null, 'lunch'], ['create', null, 'data-clinic'], ['create', null, 'lunch-2'],
  ]);
  const drafts = commit.body.rows.map((r) => db.read('cmsSchedule_drafts', r.docId));
  assert.deepEqual(drafts.map((d) => [d.dayId, d.startTime, d.endTime]), [
    ['day-1', '09:00', '09:45'], ['day-1', '12:00', '13:00'], ['day-2', '13:30', '14:15'], ['day-2', '12:00', '13:00'],
  ]);
  assert.deepEqual(drafts[2].speakerIds, ['spk-b', 'spk-a']);
  assert.equal(drafts[2].location, 'Annex');
  // A time read as the afternoon says so.
  assert.ok(commit.body.rows[2].notes.includes('startTime: "1:30" is read as 1:30 PM.'));

  // The title finds the same sessions again; a corrected row changes only its own.
  const again = await previewAndCommit(db, sheetBody(SHEET.map((row, i) => (i === 3 ? { ...row, Time: '12:30pm - 1pm' } : row))));
  assert.deepEqual(again.commit.body.rows.map((r) => r.verdict), ['unchanged', 'unchanged', 'unchanged', 'update']);
  assert.equal(db.read('cmsSchedule_drafts', 'lunch-2').startTime, '12:30');
});

test('a sheet finds a speaker whose address is not their name, and keeps a 24-hour start before a marked end', async () => {
  const db = makeDb({ ...speakerSeed(), 'speakers/spk-c': { firstName: 'Ada', lastName: 'King', slug: 'countess', status: 'draft' } });
  const { commit } = await previewAndCommit(db, sheetBody([{ ...SHEET[0], Time: '09:15 - 10:00 AM', Speakers: 'Ada King, Dr. Grace Hopper' }]));
  const draft = db.read('cmsSchedule_drafts', commit.body.rows[0].docId);
  assert.deepEqual([draft.speakerIds, draft.startTime], [['spk-c', 'spk-b'], '09:15']);
  const early = await callImport(db, { ...sheetBody([{ ...SHEET[0], Time: '01:00 - 2:00 PM' }]), dryRun: true });
  assert.ok(!JSON.stringify(early.body.rows[0]).includes('01:00 PM'));
  assert.match(early.body.rows[0].notes.join(' '), /"01:00" is before the day opens/);
});

test('a second session with the same title, and a room set up later, keep the session the first file made', async () => {
  const db = makeDb(speakerSeed());
  const first = await previewAndCommit(db, sheetBody([SHEET[0], SHEET[1], { ...SHEET[2], Room: 'Annex' }]));
  const ids = first.commit.body.rows.map((r) => r.docId);
  const { commit } = await previewAndCommit(db, sheetBody([SHEET[0], SHEET[1], { ...SHEET[2], Room: 'Hall 1' }, SHEET[3]]));
  assert.deepEqual(commit.body.rows.map((r) => r.verdict), ['unchanged', 'unchanged', 'update', 'create']);
  assert.deepEqual(commit.body.rows.slice(0, 3).map((r) => r.docId), ids);
  assert.equal(db.read('cmsSchedule_drafts', ids[2]).location ?? null, null);
  // Back to one lunch, at another time: still the first one.
  const last = await previewAndCommit(db, sheetBody([{ ...SHEET[1], Time: '12:15 – 1' }]), { now: () => T0 + 1 });
  assert.deepEqual([last.commit.body.rows[0].verdict, last.commit.body.rows[0].docId], ['update', ids[1]]);
  // And the first time again: the old key does not say that nothing changed.
  const back = await previewAndCommit(db, sheetBody([SHEET[1]]), { now: () => T0 + 2 });
  assert.deepEqual([back.commit.body.rows[0].verdict, back.commit.body.rows[0].docId], ['update', ids[1]]);
  const same = await previewAndCommit(db, sheetBody([SHEET[1]]), { now: () => T0 + 2 });
  assert.equal(same.commit.body.rows[0].verdict, 'unchanged');
});

test('a file for each day keeps both sessions, and a location column keeps its text', async () => {
  const db = makeDb(speakerSeed());
  const row = { ...SHEET[1], Room: 'Hall 1', Where: 'Second floor' };
  const wide = sheetBody([row]);
  await previewAndCommit(db, { ...wide, mapping: { ...wide.mapping, location: 'Where' } });
  const other = await previewAndCommit(db, sheetBody([SHEET[3]]), { now: () => T0 + 1 });
  assert.deepEqual([other.commit.body.rows[0].verdict, other.commit.body.rows[0].docId], ['create', 'lunch-2']);
  await previewAndCommit(db, sheetBody([row]), { now: () => T0 + 2 });
  assert.equal(db.read('cmsSchedule_drafts', 'lunch').location, 'Second floor');
  // Two sessions later: the first keeps its own time.
  await previewAndCommit(db, sheetBody([{ ...row, Time: '12:30pm - 1pm' }]), { now: () => T0 + 3 });
  const two = await previewAndCommit(db, sheetBody([row, { ...row, Time: '3 – 3:15' }]), { now: () => T0 + 4 });
  assert.deepEqual(two.commit.body.rows.map((r) => [r.verdict, r.docId]), [['update', 'lunch'], ['create', 'lunch-3']]);
  assert.equal(db.read('cmsSchedule_drafts', 'lunch').startTime, '12:00');
});

test('a start before opening stays a morning when the end says so, and a row with no day never finds a session of an unlabelled day', async () => {
  const db = makeDb(speakerSeed());
  const rows = [{ ...SHEET[1], Time: '4:30', End: '8:00 AM' }, { ...SHEET[3], End: '' }];
  const { commit } = await previewAndCommit(db, { ...sheetBody(rows), mapping: { ...SHEET_MAPPING, endTime: 'End' } });
  assert.deepEqual(commit.body.rows.map((r) => r.verdict), ['create', 'create']);
  assert.equal(db.read('cmsSchedule_drafts', 'lunch').startTime, '04:30');
  const base = sheetBody([{ ...SHEET[3], Day: '' }]);
  assert.equal((await callImport(db, { ...base, dryRun: true })).body.rows[0].verdict, 'error');
});

test('a name two speakers share is a row error, and their page links still work', async () => {
  const twin = { firstName: 'Maria', lastName: 'Garcia', status: 'draft' };
  const db = makeDb({ 'speakers/m1': { ...twin, slug: 'maria-garcia' }, 'speakers/m2': { ...twin, slug: 'maria-garcia-2' } });
  const loud = makeDb({ 'speakers/m1': { ...twin, slug: 'maria-garcia' }, 'speakers/m2': { ...twin, firstName: 'MARIA', lastName: 'GARCIA', slug: 'maria-garcia-2' } });
  const heard = await callImport(loud, { ...sheetBody([{ ...SHEET[0], Speakers: 'Maria Garcia' }]), dryRun: true });
  assert.match(heard.body.rows[0].reasons[0], /more than one speaker is named/);
  const preview = async (Speakers) => (await callImport(db, { ...sheetBody([{ ...SHEET[0], Speakers }]), dryRun: true })).body.rows[0];
  for (const written of ['Maria Garcia', 'MARIA GARCIA']) assert.match((await preview(written)).reasons[0], /more than one speaker is named/);
  assert.equal((await preview('maria-garcia-2')).verdict, 'create');
});

test('a repeated title stays with its own session when the file is sorted another way', async () => {
  const db = makeDb(speakerSeed());
  const rows = [...SHEET, { ...SHEET[1], Session: 'Break', Time: '10 – 10:15' }, { ...SHEET[1], Session: 'Break', Time: '3 – 3:15' }];
  await previewAndCommit(db, sheetBody(rows));
  const sorted = await previewAndCommit(db, sheetBody([...rows].reverse()));
  assert.deepEqual(sorted.commit.body.rows.map((r) => r.verdict), rows.map(() => 'unchanged'));
  // The same session written twice is one row too many.
  const twice = await callImport(db, { ...sheetBody([SHEET[1], SHEET[1]]), dryRun: true });
  assert.equal(twice.body.rows[1].verdict, 'error');
});

test('a repeated title keeps its own session when an earlier row with that title had an error', async () => {
  const db = makeDb();
  const rows = [{ ...SHEET[1], Day: 'someday' }, SHEET[3]];
  const first = await previewAndCommit(db, sheetBody(rows));
  assert.deepEqual(first.commit.body.rows.map((r) => r.verdict), ['error', 'create']);
  const fixed = await previewAndCommit(db, sheetBody([SHEET[1], SHEET[3]]));
  assert.deepEqual(fixed.commit.body.rows.map((r) => r.verdict), ['create', 'unchanged']);
});

test('two sessions with one title keep their own records when the file writes the times and rooms another way', async () => {
  const db = makeDb();
  const at = (Time, Room = 'Hall 1') => ({ ...SHEET[1], Session: 'Break', Time, Room });
  await previewAndCommit(db, sheetBody([at('09:00 - 09:15'), at('15:00 - 15:15')]));
  const { commit } = await previewAndCommit(db, sheetBody([at('9:00 AM - 9:15 AM', 'hall-1'), at('3:00 PM - 3:15 PM', 'HALL 1')]));
  assert.deepEqual(commit.body.rows.map((r) => r.verdict), ['unchanged', 'unchanged']);
});

test('two sessions with one title are found again after their room is renamed', async () => {
  const db = makeDb();
  const rows = ['hall-1', 'Room 2'].map((Room) => ({ ...SHEET[1], Session: 'Breakout', Time: '9:00 - 9:45', Room }));
  await previewAndCommit(db, sheetBody([...rows, { ...rows[0], Time: '15:00 - 15:45' }]));
  const places = [{ id: 'hall-1', name: 'Grand Hall' }, { id: 'room-2', name: 'Room 2' }];
  await db.collection('config').doc('event').update({ venue: { places } });
  const { commit } = await previewAndCommit(db, sheetBody([...rows, { ...rows[0], Time: '15:00 - 15:45' }]));
  assert.deepEqual(commit.body.rows.map((r) => r.verdict), ['unchanged', 'unchanged', 'unchanged']);
  // The file can also keep the old name.
  await db.collection('config').doc('event').update({ venue: { places: [places[0], { id: 'room-2', name: 'Studio' }] } });
  const old = await previewAndCommit(db, sheetBody([{ ...rows[1], Session: 'Breakout' }]));
  const again = await previewAndCommit(db, sheetBody([{ ...rows[1], Session: 'Breakout' }]));
  for (const { body: result } of [old.commit, again.commit]) {
    assert.equal(result.rows[0].verdict, 'unchanged');
    const draft = db.read('cmsSchedule_drafts', result.rows[0].docId);
    assert.deepEqual([draft.placeId, draft.location ?? null], ['room-2', null]);
  }
});

test('a file with references finds its sessions again without them, and merges with the last import of either', async () => {
  const db = makeDb();
  const rows = [{ ...SHEET[1], Ref: 'L1' }, { ...SHEET[3], Ref: 'L2' }];
  const withRef = (list) => ({ ...sheetBody(list), mapping: { ...SHEET_MAPPING, externalId: 'Ref' } });
  const ids = (await previewAndCommit(db, withRef(rows))).commit.body.rows.map((r) => r.docId);
  const plain = await previewAndCommit(db, sheetBody(rows), { now: () => T0 + 1 });
  assert.deepEqual(plain.commit.body.rows.map((r) => r.docId), ids);
  await previewAndCommit(db, sheetBody([{ ...rows[0], Time: '12:30 - 13:00' }]), { now: () => T0 + 2 });
  await previewAndCommit(db, withRef([{ ...rows[0], Time: '12:45 - 13:00' }]), { now: () => T0 + 3 });
  assert.equal(db.read('cmsSchedule_drafts', ids[0]).startTime, '12:45');
  // A new link keeps what the first import read, so a later change is the file's, not staff's.
  const about = (Abstract) => {
    const file = withRef([{ ...SHEET[0], Speakers: '', Ref: 'K', Abstract }]);
    return { ...file, mapping: { ...file.mapping, description: 'Abstract' } };
  };
  const { docId } = (await previewAndCommit(db, about('One'), { now: () => T0 + 4 })).commit.body.rows[0];
  await previewAndCommit(db, sheetBody([{ ...SHEET[0], Speakers: '' }]), { now: () => T0 + 5 });
  await previewAndCommit(db, about('Two'), { now: () => T0 + 6 });
  assert.equal(db.read('cmsSchedule_drafts', docId).description, 'Two');
});

test('references added to sessions with one title and day go by the time, in any order', async () => {
  const db = makeDb();
  const rows = ['9:00 - 9:15', '15:00 - 15:15'].map((Time, i) => ({ ...SHEET[1], Session: 'Break', Time, Ref: `B${i}` }));
  const ids = (await previewAndCommit(db, sheetBody(rows))).commit.body.rows.map((r) => r.docId);
  const { commit } = await previewAndCommit(db, { ...sheetBody([...rows].reverse()), mapping: { ...SHEET_MAPPING, externalId: 'Ref' } });
  assert.deepEqual(commit.body.rows.map((r) => r.docId), [...ids].reverse());
});

test('an early session stays a morning when its end cannot be in the afternoon', async () => {
  const db = makeDb();
  const { commit } = await previewAndCommit(db, sheetBody([{ ...SHEET[1], Time: '5:30 - 7:00' }]));
  const draft = db.read('cmsSchedule_drafts', commit.body.rows[0].docId);
  assert.deepEqual([draft.startTime, draft.endTime], ['05:30', '07:00']);
});

test('a room that is not in event settings does not cover the room staff chose', async () => {
  const db = makeDb();
  const row = { ...SHEET[1], Room: 'Hall 1' };
  const { docId } = (await previewAndCommit(db, sheetBody([row]))).commit.body.rows[0];
  const blank = (await previewAndCommit(db, sheetBody([{ ...row, Session: 'Tea', Room: '' }]))).commit.body.rows[0].docId;
  for (const id of [docId, blank]) await db.collection('cmsSchedule_drafts').doc(id).update({ placeId: 'room-2' });
  await previewAndCommit(db, sheetBody([{ ...row, Session: 'Tea', Room: 'Main Stage' }]), { now: () => T0 + 1 });
  assert.equal(db.read('cmsSchedule_drafts', blank).location ?? null, null);
  const { commit } = await previewAndCommit(db, sheetBody([{ ...row, Room: 'Main Stage' }]), { now: () => T0 + 1 });
  assert.match(commit.body.rows[0].notes.join(' '), /placeId: kept the value in the admin panel/);
  const draft = db.read('cmsSchedule_drafts', docId);
  assert.deepEqual([draft.placeId, draft.location ?? null], ['room-2', null]);
});

test('an import that goes back to old times is the last import for the next file', async () => {
  const db = makeDb();
  const at = (Time) => ({ ...SHEET[1], Room: 'Hall 1', Time });
  await previewAndCommit(db, sheetBody([at('12:00 - 13:00')]));
  await previewAndCommit(db, sheetBody([at('12:30 - 13:30')]), { now: () => T0 + 1 });
  await previewAndCommit(db, sheetBody([at('12:00 - 13:00'), at('15:00 - 15:15')]), { now: () => T0 + 2 });
  const { commit } = await previewAndCommit(db, sheetBody([at('12:30 - 13:30')]), { now: () => T0 + 3 });
  assert.equal(commit.body.rows[0].verdict, 'update');
  assert.equal(db.read('cmsSchedule_drafts', 'lunch').startTime, '12:30');
});

test('a reference column added later finds the sessions a file without one made', async () => {
  const db = makeDb();
  const keynote = { ...SHEET[0], Speakers: '' };
  const { docId } = (await previewAndCommit(db, sheetBody([keynote]))).commit.body.rows[0];
  const run = async (Ref) => (await previewAndCommit(db, { ...sheetBody([{ ...keynote, Ref }]), mapping: { ...SHEET_MAPPING, externalId: 'Ref' } })).commit.body.rows[0];
  assert.equal((await run('A')).docId, docId);
  // Each of two sessions with one title is found again on its own day.
  const lunches = [SHEET[1], SHEET[3]];
  const ids = (await previewAndCommit(db, sheetBody(lunches))).commit.body.rows.map((r) => r.docId);
  const named = await previewAndCommit(db, { ...sheetBody(lunches.map((row, i) => ({ ...row, Ref: `L${i}` }))), mapping: { ...SHEET_MAPPING, externalId: 'Ref' } });
  assert.deepEqual(named.commit.body.rows.map((r) => r.docId), ids);
  // The record now belongs to that reference, so another one makes its own.
  assert.notEqual((await run('B')).docId, docId);
});

const REF_MAPPING = { ...SHEET_MAPPING, externalId: 'Ref' };
const docIds = ({ commit }) => commit.body.rows.map((r) => r.docId);
const lunchAt = (Time, more = {}) => ({ ...SHEET[1], Time, ...more });

test('a new session does not take the ID of a deleted one, so the first file still changes nothing', async () => {
  for (const mapping of [SHEET_MAPPING, REF_MAPPING]) {
    const db = makeDb();
    const [first, second] = [{ ...SHEET[1], Ref: 'E1' }, { ...SHEET[3], Ref: 'E2' }];
    const run = (list, at) => previewAndCommit(db, { ...sheetBody(list), mapping }, { now: () => T0 + at });
    assert.deepEqual(docIds(await run([first], 0)), ['lunch']);
    await db.collection('cmsSchedule_drafts').doc('lunch').delete();
    assert.deepEqual(docIds(await run([second], 1)), ['lunch-2']);
    const before = db.read('cmsSchedule_drafts', 'lunch-2');
    await run([first, second], 2);
    assert.deepEqual(db.read('cmsSchedule_drafts', 'lunch-2'), before);
    // A row with a reference stays deleted; one without makes its own session again.
    assert.equal(db.read('cmsSchedule_drafts', 'lunch') === undefined, mapping === REF_MAPPING);
  }
});

test('a row at an old time leaves the session to the row at its current time, in any order', async () => {
  for (const order of [(rows) => rows, (rows) => [...rows].reverse()]) {
    const db = makeDb();
    await previewAndCommit(db, sheetBody([lunchAt('12:00 - 12:15')]));
    await previewAndCommit(db, sheetBody([lunchAt('12:30 - 12:45')]), { now: () => T0 + 1 });
    const input = sheetBody(order([lunchAt('12:00 - 12:15'), lunchAt('12:30 - 12:45')]));
    const preview = await callImport(db, { ...input, dryRun: true });
    // A key that the first row moves is not a change since the preview.
    const commit = await callImport(db, {
      ...input, dryRun: false, confirmDigest: preview.body.digest, expectedPlan: preview.body.plan,
    }, { now: () => T0 + 2 });
    assert.equal(commit.statusCode, 200);
    assert.equal(db.read('cmsSchedule_drafts', 'lunch').startTime, '12:30');
    assert.equal(db.read('cmsSchedule_drafts', 'lunch-2').startTime, '12:00');
  }
});

test('a reference column and a second session added together keep the first session, in any order', async () => {
  for (const order of [(rows) => rows, (rows) => [...rows].reverse()]) {
    const db = makeDb();
    await previewAndCommit(db, sheetBody([lunchAt('9:00 - 9:15')]));
    const rows = order([lunchAt('15:00 - 15:15', { Ref: 'R2' }), lunchAt('9:00 - 9:15', { Ref: 'R1' })]);
    await previewAndCommit(db, { ...sheetBody(rows), mapping: REF_MAPPING }, { now: () => T0 + 1 });
    assert.equal(db.read('cmsSchedule_drafts', 'lunch').startTime, '09:00');
    assert.equal(db.read('cmsSchedule_drafts', 'lunch-2').startTime, '15:00');
  }
});

test('sessions at one time are told apart by their rooms: with new location text, and when references go away', async () => {
  const rows = ['Hall 1', 'room-2'].map((Room, i) => lunchAt('9:00 - 9:15', { Room, Ref: `R${i}`, Where: `Floor ${i}` }));
  const db = makeDb();
  const ids = docIds(await previewAndCommit(db, sheetBody(rows)));
  const located = { ...sheetBody(rows), mapping: { ...SHEET_MAPPING, location: 'Where' } };
  assert.deepEqual(docIds(await previewAndCommit(db, located, { now: () => T0 + 1 })), ids);

  const other = makeDb();
  const named = docIds(await previewAndCommit(other, { ...sheetBody(rows), mapping: REF_MAPPING }));
  const plain = await previewAndCommit(other, sheetBody([...rows].reverse()), { now: () => T0 + 1 });
  assert.deepEqual(docIds(plain), [...named].reverse());
});

test('a deleted session with its own session ID is made again by a new reference, and the old one cannot change it', async () => {
  const db = makeDb();
  const mapping = { ...REF_MAPPING, slug: 'Page' };
  const row = lunchAt('9:00 - 9:15', { Ref: 'A', Page: 'the-lunch' });
  await previewAndCommit(db, { ...sheetBody([row]), mapping });
  await db.collection('cmsSchedule_drafts').doc('the-lunch').delete();
  const renewed = lunchAt('10:00 - 10:15', { Ref: 'B', Page: 'the-lunch' });
  assert.equal((await previewAndCommit(db, { ...sheetBody([renewed]), mapping })).commit.body.rows[0].verdict, 'create');
  const both = await previewAndCommit(db, { ...sheetBody([row, renewed]), mapping });
  assert.deepEqual(both.commit.body.rows.map((r) => r.verdict), ['error', 'unchanged']);
  assert.equal(db.read('cmsSchedule_drafts', 'the-lunch').startTime, '10:00');
});

test('two rows that could both be the session in the editor make new ones, and a note names it', async () => {
  const db = makeDb();
  const { docId } = (await previewAndCommit(db, sheetBody([lunchAt('10:00 - 10:15')]))).commit.body.rows[0];
  for (const id of db.ids('record_imports')) await db.collection('record_imports').doc(id).delete();
  const { preview } = await previewAndCommit(db, sheetBody([lunchAt('10:15 - 10:30'), lunchAt('15:00 - 15:15')]));
  for (const result of preview.body.rows) {
    assert.equal(result.verdict, 'create');
    assert.match(result.notes.join(' '), new RegExp(`"${docId}" already exists`));
  }
});

test('two rows that give one session ID by mistake stay apart, also when the file is imported again', async () => {
  const db = makeDb();
  const rows = [{ ...SHEET[0], Speakers: '', Page: 'keynote' }, { ...SHEET[1], Session: 'Panel', Page: 'keynote' }];
  const input = { ...sheetBody(rows), mapping: { ...SHEET_MAPPING, slug: 'Page' } };
  for (const verdicts of [['create', 'error'], ['unchanged', 'error']]) {
    assert.deepEqual((await previewAndCommit(db, input)).commit.body.rows.map((r) => r.verdict), verdicts);
  }
  // A corrected day: the note names a step that works.
  const moved = await callImport(db, { ...sheetBody([{ ...rows[0], Session: 'Keynote', Day: 'Friday' }]), dryRun: true });
  assert.match(moved.body.rows[0].notes.join(' '), /leave this row out and change that session in the admin panel/);
});
