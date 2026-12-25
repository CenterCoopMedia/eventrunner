'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateSessionShape,
  normalizeSessionRecordingUrl,
  checkSessionTrack,
  checkSessionPlace,
  checkSessionParent,
  checkSessionChildren,
  checkSessionDeletable,
  checkSchedulePublishSet,
  validateSessionStructure,
} = require('./sessions.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

function session(overrides = {}) {
  return {
    dayId: 'day-2',
    title: 'Workshop',
    description: 'A practical workshop.',
    startTime: '13:30',
    endTime: '14:30',
    ...overrides,
  };
}

/** An event that defines the tracks named, plus whatever else is seeded. */
function dbWithTracks(letters, seed = {}) {
  return makeFakeDb({
    'config/event': { tracks: letters.map((letter) => ({ letter, name: `Line ${letter}` })) },
    ...seed,
  });
}

// --- reserved docId ("mine" collides with /schedule/mine, App.jsx) ---------

test('a docId of "mine" is refused, naming the reserved route', () => {
  const { ok, errors } = validateSessionShape(session(), 'mine');
  assert.equal(ok, false);
  assert.match(errors[0], /^docId: "mine" is reserved for the personal schedule route \(\/schedule\/mine\)/);
});

test('an ordinary docId is unaffected by the reserved-id check', () => {
  assert.equal(validateSessionShape(session(), 'session-1').ok, true);
  assert.equal(validateSessionShape(session(), 'mine-workshop').ok, true);
  assert.equal(validateSessionShape(session(), 'schedule-mine').ok, true);
});

test('the reserved-id check runs through validateSessionStructure too, and reports before any Firestore read', async () => {
  const db = makeFakeDb();
  const result = await validateSessionStructure({ db, docId: 'mine', fields: session() });
  assert.equal(result.ok, false);
  assert.match(result.message, /docId: "mine" is reserved/);
});

test('a session requires its title, day, and times in order; a lunch has no description', () => {
  const { ok, errors } = validateSessionShape(session({
    title: ' ',
    description: '',
    dayId: null,
    startTime: '15:00',
    endTime: '14:00',
  }), 'session-1');
  assert.equal(ok, false);
  assert.deepEqual(errors.slice(0, 4), [
    'title: must be a non-empty public title',
    'dayId: must name an event day',
    'endTime: must be after startTime',
  ]);
});

test('a session description may be absent or empty, but a supplied one must be text', () => {
  for (const description of [undefined, null, '', 'A talk.']) {
    assert.equal(validateSessionShape(session({ description }), 'session-1').ok, true);
  }
  for (const description of [{ text: 'Abstract' }, ['Abstract'], 5]) {
    assert.deepEqual(validateSessionShape(session({ description }), 'session-1').errors, ['description: must be text']);
  }
});

test('legacy 12-hour session clocks compare by time instead of by string', () => {
  assert.equal(validateSessionShape(session({
    startTime: '9:00 AM',
    endTime: '10:00 AM',
  }), 'session-1').ok, true);

  const reversed = validateSessionShape(session({
    startTime: '10:00 AM',
    endTime: '9:00 AM',
  }), 'session-1');
  assert.equal(reversed.ok, false);
  assert.ok(reversed.errors.includes('endTime: must be after startTime'));
});

test('a full ISO session time stays editable and still orders by the clock', async () => {
  const fields = session({
    startTime: '2027-06-10T09:00',
    endTime: '2027-06-10T10:30:00',
  });
  assert.equal(validateSessionShape(fields, 'session-1').ok, true);
  assert.deepEqual(
    await validateSessionStructure({ db: makeFakeDb(), docId: 'session-1', fields }),
    { ok: true },
  );

  const reversed = validateSessionShape(session({
    startTime: '2027-06-10T15:00',
    endTime: '2027-06-10T09:00',
  }), 'session-1');
  assert.equal(reversed.ok, false);
  assert.ok(reversed.errors.includes('endTime: must be after startTime'));
});

test('a full ISO time with trailing garbage is still an invalid clock', () => {
  const result = validateSessionShape(session({
    startTime: '2027-06-10T09:00garbage',
    endTime: '10:00',
  }), 'session-1');
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes('startTime: must be a valid clock time'));
});

test('malformed session clocks are rejected by field name', () => {
  const result = validateSessionShape(session({
    startTime: '25:00',
    endTime: '12:99 AM',
  }), 'session-1');
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes('startTime: must be a valid clock time'));
  assert.ok(result.errors.includes('endTime: must be a valid clock time'));
});

// --- track (design brief §4.6) ----------------------------------------------

test('a session may carry no track at all', () => {
  assert.equal(validateSessionShape(session(), 'session-1').ok, true);
  assert.equal(validateSessionShape(session({ track: null }), 'session-1').ok, true);
  assert.equal(validateSessionShape(session({ track: '' }), 'session-1').ok, true);
});

test('a track is one capital letter, A to Z', () => {
  for (const letter of ['A', 'B', 'Z']) {
    assert.equal(validateSessionShape(session({ track: letter }), 'session-1').ok, true, letter);
  }
});

test('anything else is rejected, naming the field and the value', () => {
  for (const bad of ['AB', 'a', '1', ' A', 3, {}]) {
    const { ok, errors } = validateSessionShape(session({ track: bad }), 'session-1');
    assert.equal(ok, false, `accepted ${JSON.stringify(bad)}`);
    assert.match(errors[0], /^track: /);
  }
});

// --- track membership (design brief §4.6) -----------------------------------

test('a track letter must name one of the event’s tracks', async () => {
  const db = dbWithTracks(['A', 'B']);
  assert.deepEqual(
    await checkSessionTrack({ db, fields: session({ track: 'B' }) }),
    { ok: true, errors: [] },
  );
});

test('a letter no track defines is rejected, naming the letters that are', async () => {
  const db = dbWithTracks(['A', 'B']);
  const verdict = await checkSessionTrack({ db, fields: session({ track: 'C' }) });
  assert.equal(verdict.ok, false);
  assert.match(verdict.errors[0], /^track: "C" is not one of this event's tracks \(A, B\)/);
});

test('an event with no tracks configured accepts no track letter at all', async () => {
  for (const db of [makeFakeDb(), makeFakeDb({ 'config/event': {} }), dbWithTracks([])]) {
    const verdict = await checkSessionTrack({ db, fields: session({ track: 'A' }) });
    assert.equal(verdict.ok, false);
    assert.match(verdict.errors[0], /^track: this event defines no tracks/);
  }
});

test('a session with no track never reads the config', async () => {
  const db = makeFakeDb();
  for (const track of [undefined, null, '']) {
    assert.deepEqual(
      await checkSessionTrack({ db, fields: session({ track }) }),
      { ok: true, errors: [] },
    );
  }
});

test('the track is read fresh from config/event, not from a cached config', async () => {
  // The staleness trap this check exists to avoid: an operator adds track C
  // in event settings and puts a session on it in the next breath. A
  // five-minute container cache would refuse the session; a document read
  // sees the track that is actually there.
  const db = dbWithTracks(['A']);
  assert.equal((await checkSessionTrack({ db, fields: session({ track: 'C' }) })).ok, false);
  await db.collection('config').doc('event').set({
    tracks: [{ letter: 'A', name: 'Line A' }, { letter: 'C', name: 'Line C' }],
  });
  assert.equal((await checkSessionTrack({ db, fields: session({ track: 'C' }) })).ok, true);
});

// --- placeId: the reference the movement model resolves through -------------

/** An event whose venue defines the places named. */
function dbWithPlaces(ids, seed = {}) {
  return makeFakeDb({
    'config/event': { venue: { places: ids.map((id) => ({ id, name: id })) } },
    ...seed,
  });
}

test('a save with a track and a place reads config/event once', async () => {
  const db = makeFakeDb({
    'config/event': { tracks: [{ letter: 'A', name: 'Main' }], venue: { places: [{ id: 'main-hall', name: 'Main hall' }] } },
  });
  let eventReads = 0;
  const collection = db.collection.bind(db);
  db.collection = (name) => {
    const col = collection(name);
    if (name !== 'config') return col;
    const doc = col.doc.bind(col);
    return { ...col, doc: (id) => {
      const ref = doc(id);
      const get = ref.get.bind(ref);
      return { ...ref, get: () => { eventReads += 1; return get(); } };
    } };
  };
  const result = await validateSessionStructure({
    db, docId: 'session-1', fields: session({ track: 'A', placeId: 'main-hall' }),
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(eventReads, 1);
});

test('a session may be in no recorded place at all', () => {
  // The ordinary state for most events: a venue that has recorded no places
  // has every session in none of them.
  for (const placeId of [undefined, null, '']) {
    assert.equal(validateSessionShape(session({ placeId }), 'session-1').ok, true);
  }
});

test('a placeId is a place id, and anything else is rejected by name', () => {
  assert.equal(validateSessionShape(session({ placeId: 'main-hall' }), 'session-1').ok, true);
  for (const bad of ['Main Hall', 'main_hall', 'main--hall', '-main', 42, {}]) {
    const { ok, errors } = validateSessionShape(session({ placeId: bad }), 'session-1');
    assert.equal(ok, false, `accepted ${JSON.stringify(bad)}`);
    assert.match(errors[0], /^placeId: /);
  }
});

test('a placeId must name one of the venue’s places', async () => {
  const db = dbWithPlaces(['main-hall', 'room-a']);
  assert.deepEqual(
    await checkSessionPlace({ db, fields: session({ placeId: 'room-a' }) }),
    { ok: true, errors: [] },
  );
});

test('a place the venue does not define is rejected, naming the ones it does', async () => {
  // Silence is what an unrecorded route looks like, so an id nothing
  // defines would be indistinguishable from "nobody walked that route".
  // The save is the only place the difference can still be said out loud.
  const db = dbWithPlaces(['main-hall', 'room-a']);
  const verdict = await checkSessionPlace({ db, fields: session({ placeId: 'room-z' }) });
  assert.equal(verdict.ok, false);
  assert.match(
    verdict.errors[0],
    /^placeId: "room-z" is not one of this venue's places \(main-hall, room-a\)/,
  );
});

test('a venue with no places accepts no placeId at all', async () => {
  for (const db of [makeFakeDb(), makeFakeDb({ 'config/event': {} }), dbWithPlaces([])]) {
    const verdict = await checkSessionPlace({ db, fields: session({ placeId: 'main-hall' }) });
    assert.equal(verdict.ok, false);
    assert.match(verdict.errors[0], /^placeId: this event's venue defines no places/);
  }
});

test('a session with no place never reads the config', async () => {
  const db = makeFakeDb();
  for (const placeId of [undefined, null, '']) {
    assert.deepEqual(
      await checkSessionPlace({ db, fields: session({ placeId }) }),
      { ok: true, errors: [] },
    );
  }
});

test('the place is read fresh from config/event, not from a cached config', async () => {
  const db = dbWithPlaces(['main-hall']);
  assert.equal((await checkSessionPlace({ db, fields: session({ placeId: 'room-a' }) })).ok, false);
  await db.collection('config').doc('event').set({
    venue: { places: [{ id: 'main-hall', name: 'Main hall' }, { id: 'room-a', name: 'Room A' }] },
  });
  assert.equal((await checkSessionPlace({ db, fields: session({ placeId: 'room-a' }) })).ok, true);
});

// --- materialsNotNeeded: a session whose speakers send no materials ---------

test('a session may say nothing about materials, or say yes or no', () => {
  for (const materialsNotNeeded of [undefined, null, true, false]) {
    assert.equal(validateSessionShape(session({ materialsNotNeeded }), 'session-1').ok, true, String(materialsNotNeeded));
  }
});

test('anything but true or false for materialsNotNeeded is refused by name', async () => {
  for (const value of ['yes', 'true', 1, 0, '', {}, []]) {
    const { ok, errors } = validateSessionShape(session({ materialsNotNeeded: value }), 'session-1');
    assert.equal(ok, false, `accepted ${JSON.stringify(value)}`);
    assert.match(errors[0], /^materialsNotNeeded: /);
  }
  // The same check guards every writer that goes through the structure
  // check: the editor save, the session import and a pitch conversion.
  const verdict = await validateSessionStructure({
    db: dbWithTracks(['A']),
    docId: 'session-1',
    fields: session({ materialsNotNeeded: 'yes' }),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.message, /^materialsNotNeeded: /);
});

// --- recordingUrl: where a finished session can be watched ------------------

test('a session may carry no recording link at all', () => {
  for (const recordingUrl of [undefined, null, '']) {
    assert.equal(validateSessionShape(session({ recordingUrl }), 'session-1').ok, true);
  }
});

test('a recording link may be http or https', () => {
  for (const url of ['https://video.example.org/watch?v=abc', 'http://video.example.org/abc']) {
    assert.equal(validateSessionShape(session({ recordingUrl: url }), 'session-1').ok, true, url);
  }
});

test('an unsafe or malformed recording link is rejected by name', () => {
  const bad = [
    'javascript:alert(1)',
    'data:text/html,x',
    'mailto:someone@example.org',
    'file:///etc/passwd',
    // Protocol-relative. It parses in a browser against whatever page it
    // sits on, so it must never be stored as "a link the operator meant".
    '//evil.com',
    // The scheme with no slashes. `new URL()` ACCEPTS this and reports
    // protocol 'https:', so the old protocol-only check let it through;
    // rendered in an href it resolves as a path on the event's own site,
    // and the reader never reaches video.example.org at all.
    'https:video.example.org/watch',
    'http:video.example.org',
    'https:/video.example.org/watch',
    'video.example.org/abc',
    'not a url',
    42,
    {},
  ];
  for (const value of bad) {
    const { ok, errors } = validateSessionShape(session({ recordingUrl: value }), 'session-1');
    assert.equal(ok, false, `accepted ${JSON.stringify(value)}`);
    assert.match(errors[0], /^recordingUrl: /);
  }
});

test('a bad recording link fails the whole structure check', async () => {
  const db = dbWithTracks(['A']);
  const verdict = await validateSessionStructure({
    db,
    docId: 'session-1',
    fields: session({ recordingUrl: 'javascript:alert(1)' }),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.message, /^recordingUrl: /);
});

test('a scheme without its slashes fails the whole structure check too', async () => {
  const db = dbWithTracks(['A']);
  const verdict = await validateSessionStructure({
    db,
    docId: 'session-1',
    fields: session({ recordingUrl: 'https:video.example.org/watch' }),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.message, /^recordingUrl: /);
});

test('what is stored is the canonical href, not the string as typed', () => {
  assert.deepEqual(
    normalizeSessionRecordingUrl(session({ recordingUrl: 'HTTPS://Video.Example.ORG/watch?v=abc' })),
    session({ recordingUrl: 'https://video.example.org/watch?v=abc' }),
  );
  assert.equal(
    normalizeSessionRecordingUrl(session({ recordingUrl: 'https://video.example.org' })).recordingUrl,
    'https://video.example.org/',
  );
});

test('normalizing leaves every other session alone, and never repairs a refused link', () => {
  // An unset key, a cleared field, and a link already in canonical form all
  // come back as the SAME object, so a merge patch cannot gain a key it
  // never mentioned.
  for (const fields of [
    session(),
    session({ recordingUrl: null }),
    session({ recordingUrl: '' }),
    session({ recordingUrl: 'https://video.example.org/watch' }),
  ]) {
    assert.equal(normalizeSessionRecordingUrl(fields), fields);
  }
  // A value validateSessionShape refuses is passed through untouched rather
  // than tidied into something that looks safe. The write never reaches
  // here, and if it ever did, the bad value would still be visible as bad.
  const bad = session({ recordingUrl: 'https:video.example.org/watch' });
  assert.equal(normalizeSessionRecordingUrl(bad), bad);
});

// --- parentId ---------------------------------------------------------------

test('a parentId must be a document id, and never the session itself', () => {
  assert.equal(validateSessionShape(session({ parentId: 'session-2' }), 'session-1').ok, true);
  assert.match(
    validateSessionShape(session({ parentId: 'a/b' }), 'session-1').errors[0],
    /^parentId: must be a session document id/,
  );
  for (const bad of ['', '.', '..', 'a/b', 'x'.repeat(301), 42, null]) {
    const fields = { ...session(), parentId: bad };
    if (bad === '' || bad === null) {
      // Clearing the field is how an editor says "no parent".
      assert.equal(validateSessionShape(fields, 'session-1').ok, true, JSON.stringify(bad));
      continue;
    }
    assert.equal(validateSessionShape(fields, 'session-1').ok, false, JSON.stringify(bad));
  }
  const self = validateSessionShape(session({ parentId: 'session-1' }), 'session-1');
  assert.equal(self.ok, false);
  assert.match(self.errors[0], /^parentId: a session cannot be part of itself/);
});

test('any session that can be created can be named as a parent', async () => {
  // The endpoints key a session by isValidDocId, so ids with dots, spaces
  // and capitals are creatable — and therefore have to be nameable. A
  // narrower rule here would strand those sessions with no way to point at
  // them.
  for (const id of ['keynote.day1', 'Session 3', 'a'.repeat(300)]) {
    const shape = validateSessionShape(session({ parentId: id }), 'session-child');
    assert.deepEqual(shape, { ok: true, errors: [] }, id);
    const db = makeFakeDb({ [`cmsSchedule/${id}`]: { dayId: 'day-2' } });
    const verdict = await checkSessionParent({
      db,
      docId: 'session-child',
      fields: session({ parentId: id }),
    });
    assert.deepEqual(verdict, { ok: true, errors: [] }, id);
  }
});

test('an orphan parent is rejected, on the field that names it', async () => {
  const db = makeFakeDb();
  const verdict = await checkSessionParent({
    db,
    docId: 'session-child',
    fields: session({ parentId: 'session-ghost' }),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.errors[0], /parentId: the session that this one is part of no longer exists/);
});

test('a live parent is enough, and so is a draft-only one', async () => {
  const live = makeFakeDb({ 'cmsSchedule/session-parent': { dayId: 'day-2' } });
  assert.equal(
    (await checkSessionParent({ db: live, docId: 'c', fields: session({ parentId: 'session-parent' }) })).ok,
    true,
  );
  const draftOnly = makeFakeDb({ 'cmsSchedule_drafts/session-parent': { dayId: 'day-2' } });
  assert.equal(
    (await checkSessionParent({ db: draftOnly, docId: 'c', fields: session({ parentId: 'session-parent' }) })).ok,
    true,
  );
});

test('the draft revision is what a parent is judged by', async () => {
  // The live doc still says day-2; the unpublished draft has moved it.
  const db = makeFakeDb({
    'cmsSchedule/session-parent': { dayId: 'day-2' },
    'cmsSchedule_drafts/session-parent': { dayId: 'day-3' },
  });
  const verdict = await checkSessionParent({
    db,
    docId: 'session-child',
    fields: session({ parentId: 'session-parent', dayId: 'day-2' }),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.errors[0], /^parentId: “Untitled” is on another day/);
});

test('a child runs on its parent’s day, and a mismatch names the parent by title, time and room', async () => {
  const db = makeFakeDb({ 'cmsSchedule/session-parent': { dayId: 'day-1', title: 'Workshop', startTime: '09:30', location: 'Room B' } });
  const verdict = await checkSessionParent({
    db,
    docId: 'session-child',
    fields: session({ parentId: 'session-parent', dayId: 'day-3' }),
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.errors[0],
    'parentId: “Workshop” (9:30 AM, Room B) is on another day. Choose a session on the same day, or change the day of this one.');
});

test('children are one level deep: a child cannot be a parent', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-top': { dayId: 'day-2' },
    'cmsSchedule/session-middle': { dayId: 'day-2', parentId: 'session-top' },
  });
  const verdict = await checkSessionParent({
    db,
    docId: 'session-bottom',
    fields: session({ parentId: 'session-middle' }),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.errors[0], /^parentId: “Untitled” is part of another session/);
});

test('a session that already has children cannot become a child — no cycles', async () => {
  // The second half of every cycle: A → B is already stored, so B → A is
  // the write that would close the loop, and it is refused.
  const db = makeFakeDb({
    'cmsSchedule/session-a': { dayId: 'day-2', parentId: 'session-b', title: 'Clinic' },
    'cmsSchedule/session-b': { dayId: 'day-2' },
  });
  const verdict = await checkSessionParent({
    db,
    docId: 'session-b',
    fields: session({ parentId: 'session-a' }),
  });
  assert.equal(verdict.ok, false);
  // Both halves are named: the parent is a child, and this session is a parent.
  assert.ok(verdict.errors.some((e) => e.startsWith('parentId: “Clinic” is part of this session')));
});

test('a draft child counts too — an unpublished child still makes this a parent', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-b': { dayId: 'day-2' },
    'cmsSchedule/session-c': { dayId: 'day-2' },
    'cmsSchedule_drafts/session-a': { dayId: 'day-2', parentId: 'session-b' },
  });
  const verdict = await checkSessionParent({
    db,
    docId: 'session-b',
    fields: session({ parentId: 'session-c' }),
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.errors.some((e) => e.includes('is part of this session')));
});

// --- a child runs on its parent's line (design brief §4.6) ------------------

test('a child may state no track at all: it inherits its parent’s', async () => {
  const db = makeFakeDb({ 'cmsSchedule/session-parent': { dayId: 'day-2', track: 'B' } });
  const verdict = await checkSessionParent({
    db,
    docId: 'session-child',
    fields: session({ parentId: 'session-parent' }),
  });
  assert.deepEqual(verdict, { ok: true, errors: [] });
});

test('a child may repeat its parent’s track', async () => {
  const db = makeFakeDb({ 'cmsSchedule/session-parent': { dayId: 'day-2', track: 'B' } });
  const verdict = await checkSessionParent({
    db,
    docId: 'session-child',
    fields: session({ parentId: 'session-parent', track: 'B' }),
  });
  assert.deepEqual(verdict, { ok: true, errors: [] });
});

test('a child on another line is rejected, naming both tracks', async () => {
  const db = makeFakeDb({ 'cmsSchedule/session-parent': { dayId: 'day-2', track: 'B' } });
  const verdict = await checkSessionParent({
    db,
    docId: 'session-child',
    fields: session({ parentId: 'session-parent', track: 'A' }),
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.errors[0], 'track: “Untitled”, which this session is part of, is in track B. Choose the same track, or none.');
});

test('a track on a child of a parent that runs on none is rejected too', async () => {
  const db = makeFakeDb({ 'cmsSchedule/session-parent': { dayId: 'day-2' } });
  const verdict = await checkSessionParent({
    db,
    docId: 'session-child',
    fields: session({ parentId: 'session-parent', track: 'A' }),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.errors[0], /is in no track\. Choose no track\.$/);
});

test('a session with no parent never reads anything', async () => {
  const db = makeFakeDb();
  const verdict = await checkSessionParent({ db, docId: 'session-1', fields: session() });
  assert.deepEqual(verdict, { ok: true, errors: [] });
});

// --- editing the PARENT (design brief §4.6) ---------------------------------

test('a session with no children is judged on itself alone', async () => {
  const db = makeFakeDb({ 'cmsSchedule/session-parent': { dayId: 'day-2' } });
  assert.deepEqual(
    await checkSessionChildren({ db, docId: 'session-parent', fields: session({ dayId: 'day-3' }) }),
    { ok: true, errors: [] },
  );
});

test('moving a parent to another day is rejected, naming the children by title', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-parent': { dayId: 'day-2' },
    'cmsSchedule/clinic-a': { dayId: 'day-2', parentId: 'session-parent', title: 'Clinic A' },
    'cmsSchedule/clinic-b': { dayId: 'day-2', parentId: 'session-parent', title: 'Clinic B' },
  });
  const verdict = await checkSessionChildren({
    db,
    docId: 'session-parent',
    fields: session({ dayId: 'day-3' }),
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.errors[0],
    'dayId: “Clinic A”, “Clinic B” are part of this session and on another day. Keep this session on that day, or first take those sessions out of it.');
});

test('one child reads as one session', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-parent': { dayId: 'day-2' },
    'cmsSchedule/clinic-a': { dayId: 'day-2', parentId: 'session-parent', title: 'Clinic A' },
  });
  const verdict = await checkSessionChildren({
    db,
    docId: 'session-parent',
    fields: session({ dayId: 'day-3' }),
  });
  assert.match(verdict.errors[0], /^dayId: “Clinic A” is part of this session and on another day.* that session out of it\.$/);
});

test('an unpublished child counts, and its draft revision is what it is judged by', async () => {
  const db = makeFakeDb({
    'cmsSchedule/clinic-a': { dayId: 'day-2', parentId: 'session-parent' },
    // The draft has already moved with its parent; the live doc has not.
    'cmsSchedule_drafts/clinic-a': { dayId: 'day-3', parentId: 'session-parent' },
    'cmsSchedule_drafts/clinic-b': { dayId: 'day-2', parentId: 'session-parent', title: 'Clinic B' },
  });
  const verdict = await checkSessionChildren({
    db,
    docId: 'session-parent',
    fields: session({ dayId: 'day-3' }),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.errors[0], /^dayId: “Clinic B” is part of/);
});

test('a draft that changed parent replaces the stale live child', async () => {
  // The live document still names session-old. The draft names session-new.
  // Parent checks read the draft, so session-old no longer carries clinic-a
  // and session-new does.
  const db = makeFakeDb({
    'cmsSchedule/session-old': { dayId: 'day-2' },
    'cmsSchedule/session-new': { dayId: 'day-2' },
    'cmsSchedule/session-top': { dayId: 'day-2' },
    'cmsSchedule/clinic-a': { dayId: 'day-2', parentId: 'session-old' },
    'cmsSchedule_drafts/clinic-a': { dayId: 'day-2', parentId: 'session-new', title: 'Clinic A' },
    'cmsSchedule/clinic-b': { dayId: 'day-2', parentId: 'session-old', title: 'Clinic B' },
  });

  const moved = await checkSessionChildren({
    db,
    docId: 'session-old',
    fields: session({ dayId: 'day-3' }),
  });
  assert.equal(moved.ok, false);
  assert.match(moved.errors[0], /^dayId: “Clinic B” is part of/);
  assert.equal(moved.errors[0].includes('Clinic A'), false);

  const held = await checkSessionChildren({
    db,
    docId: 'session-new',
    fields: session({ dayId: 'day-3' }),
  });
  assert.equal(held.ok, false);
  assert.match(held.errors[0], /^dayId: “Clinic A” is part of/);

  const cycle = await checkSessionParent({
    db,
    docId: 'session-old',
    fields: session({ parentId: 'session-top' }),
  });
  assert.equal(cycle.ok, false);
  assert.ok(cycle.errors.some((e) => e.startsWith('parentId: “Clinic B” is part of this session')));
  assert.equal(cycle.errors.some((e) => e.includes('Clinic A')), false);

  await db.runTransaction(async (tx) => {
    const inside = await checkSessionChildren({
      db,
      tx,
      docId: 'session-new',
      fields: session({ dayId: 'day-3' }),
    });
    assert.match(inside.errors[0], /^dayId: “Clinic A” is part of/);
  });
});

test('moving a parent to another line is rejected by the children that state one', async () => {
  const db = makeFakeDb({
    'cmsSchedule/inherits': { dayId: 'day-2', parentId: 'session-parent' },
    'cmsSchedule/states-b': { dayId: 'day-2', track: 'B', parentId: 'session-parent', title: 'States B' },
  });
  const verdict = await checkSessionChildren({
    db,
    docId: 'session-parent',
    fields: session({ dayId: 'day-2', track: 'A' }),
  });
  assert.equal(verdict.ok, false);
  // The child that states nothing inherits the new line; only the one that
  // states B is stranded by the move.
  assert.equal(verdict.errors[0],
    'track: “States B” is part of this session and in another track. Keep this session in that track, or first clear the track of that session.');
  assert.equal(verdict.errors.length, 1);
});

test('clearing a parent’s track strands the children that named it', async () => {
  const db = makeFakeDb({
    'cmsSchedule/states-b': { dayId: 'day-2', track: 'B', parentId: 'session-parent', title: 'States B' },
  });
  const verdict = await checkSessionChildren({
    db,
    docId: 'session-parent',
    fields: session({ dayId: 'day-2' }),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.errors[0], /^track: “States B” is part of this session and in another track/);
});

test('a parent that changes neither day nor line keeps its children', async () => {
  const db = makeFakeDb({
    'cmsSchedule/inherits': { dayId: 'day-2', parentId: 'session-parent' },
    'cmsSchedule/states-b': { dayId: 'day-2', track: 'B', parentId: 'session-parent', title: 'States B' },
  });
  assert.deepEqual(
    await checkSessionChildren({
      db,
      docId: 'session-parent',
      fields: session({ dayId: 'day-2', track: 'B', title: 'Renamed' }),
    }),
    { ok: true, errors: [] },
  );
});

// --- the publish set (ADR 0001, decision 4) -------------------------------------

test('a child in the publish set needs its parent live or published with it', async () => {
  const db = makeFakeDb({
    'cmsSchedule_drafts/parent': { title: 'Clinics', dayId: 'day-2', status: 'dirty' },
    'cmsSchedule_drafts/child': { dayId: 'day-2', parentId: 'parent', status: 'dirty' },
  });
  const alone = await checkSchedulePublishSet({ db, docIds: ['child'] });
  assert.equal(alone.ok, false);
  assert.equal(alone.refusals[0].error, 'parentId: this session is part of “Clinics”, which is not published. Publish “Clinics” first, or publish both together.');

  assert.deepEqual(
    await checkSchedulePublishSet({ db, docIds: ['child', 'parent'] }),
    { ok: true, refusals: [] },
  );
});

test('a parent in the set but with no draft of its own does not count as published', async () => {
  // Naming an id that has nothing to publish cannot satisfy the rule:
  // publishDocs would report it `no-draft` and the child would still land
  // alone.
  const db = makeFakeDb({
    'cmsSchedule_drafts/child': { dayId: 'day-2', parentId: 'parent', status: 'dirty' },
  });
  const verdict = await checkSchedulePublishSet({ db, docIds: ['child', 'parent'] });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.refusals[0].error, 'parentId: the session that this one is part of no longer exists. Choose another session, or none.');
});

test('every stranded child is named, not just the first', async () => {
  const db = makeFakeDb({
    'cmsSchedule_drafts/a': { dayId: 'day-2', parentId: 'parent', status: 'dirty' },
    'cmsSchedule_drafts/b': { dayId: 'day-2', parentId: 'parent', status: 'dirty' },
  });
  const verdict = await checkSchedulePublishSet({ db, docIds: ['a', 'b'] });
  assert.equal(verdict.refusals.length, 2);
});

test('an empty publish set reads nothing', async () => {
  const db = makeFakeDb();
  assert.deepEqual(await checkSchedulePublishSet({ db, docIds: [] }), { ok: true, refusals: [] });
});

test('deleting a parent still honors a live child whose draft moved', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-old': { dayId: 'day-2', title: 'Workshop' },
    'cmsSchedule/clinic-a': { dayId: 'day-2', parentId: 'session-old', title: 'Clinic A' },
    'cmsSchedule_drafts/clinic-a': { dayId: 'day-2', parentId: 'session-new' },
  });
  const verdict = await checkSessionDeletable({ db, docId: 'session-old' });
  assert.equal(verdict.ok, false);
  assert.match(verdict.message, /^“Clinic A” is part of this session/);
});

test('publishing a parent change leaves a moved live child behind unless its draft is in the set', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-old': { dayId: 'day-2', title: 'Workshop' },
    'cmsSchedule/session-new': { dayId: 'day-2', title: 'Other' },
    'cmsSchedule/clinic-a': { dayId: 'day-2', parentId: 'session-old', title: 'Clinic A' },
    'cmsSchedule_drafts/clinic-a': { dayId: 'day-2', parentId: 'session-new' },
    'cmsSchedule_drafts/session-old': { dayId: 'day-3', title: 'Workshop' },
  });
  const alone = await checkSchedulePublishSet({ db, docIds: ['session-old'] });
  assert.equal(alone.ok, false);
  assert.deepEqual(alone.refusals, [{ name: '“Workshop”', error: 'dayId: “Clinic A” is part of this session and is published on another day. Publish its change too, or keep this session on its day.' }]);

  const together = await checkSchedulePublishSet({ db, docIds: ['session-old', 'clinic-a'] });
  assert.deepEqual(together, { ok: true, refusals: [] });
});

test('a refusal tells sessions with the same title apart by start time and room (issue 2665)', async () => {
  const kid = { dayId: 'day-2', parentId: 'top', title: 'Clinic' };
  const db = makeFakeDb({
    'cmsSchedule/top': { dayId: 'day-2', title: 'Workshop' },
    'cmsSchedule/a': { ...kid, startTime: '09:30', location: 'Room; B' },
    'cmsSchedule/b': { ...kid, startTime: '13:00' },
    'cmsSchedule/c': { ...kid },
    'cmsSchedule/d': { ...kid, title: 'Panel', startTime: '00:05' },
    'cmsSchedule_drafts/top': { dayId: 'day-3', title: 'Workshop' },
  });
  const { refusals } = await checkSchedulePublishSet({ db, docIds: ['top'] });
  assert.deepEqual(refusals.map(({ error }) => error.slice(0, error.indexOf(' is part'))).sort(), [
    'dayId: “Clinic” (1:00 PM)', 'dayId: “Clinic” (9:30 AM, Room, B)', 'dayId: “Clinic”', 'dayId: “Panel”',
  ].sort());
});

test('two refused sessions with the same title are told apart in one publish (issue 2665)', async () => {
  const kid = { dayId: 'day-2', parentId: 'gone', title: 'Clinic' };
  const db = makeFakeDb({
    'cmsSchedule_drafts/a': { ...kid, startTime: '12:00' },
    'cmsSchedule_drafts/b': { ...kid, startTime: '15:15' },
  });
  const { refusals } = await checkSchedulePublishSet({ db, docIds: ['a', 'b'] });
  assert.deepEqual(refusals.map(({ name }) => name), ['“Clinic” (12:00 PM)', '“Clinic” (3:15 PM)']);
});

test('publishing a parent as a child leaves a live grandchild unless the child draft is in the set', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-old': { dayId: 'day-2', title: 'Workshop' },
    'cmsSchedule/session-top': { dayId: 'day-2', title: 'Block' },
    'cmsSchedule/session-new': { dayId: 'day-2', title: 'Other' },
    'cmsSchedule/clinic-a': { dayId: 'day-2', parentId: 'session-old', title: 'Clinic A' },
    'cmsSchedule_drafts/clinic-a': { dayId: 'day-2', parentId: 'session-new' },
    'cmsSchedule_drafts/session-old': { dayId: 'day-2', title: 'Workshop', parentId: 'session-top' },
  });
  const alone = await checkSchedulePublishSet({ db, docIds: ['session-old'] });
  assert.equal(alone.ok, false);
  assert.match(alone.refusals[0].error, /^parentId: “Clinic A” is part of this session/);

  const together = await checkSchedulePublishSet({
    db,
    docIds: ['session-old', 'clinic-a'],
  });
  assert.deepEqual(together, { ok: true, refusals: [] });
});

test('a title-only publish does not wait on a child draft that moved', async () => {
  const db = makeFakeDb({
    'cmsSchedule/session-old': { dayId: 'day-2', title: 'Workshop' },
    'cmsSchedule/clinic-a': { dayId: 'day-2', parentId: 'session-old' },
    'cmsSchedule_drafts/clinic-a': { dayId: 'day-2', parentId: 'session-new' },
    'cmsSchedule_drafts/session-old': { dayId: 'day-2', title: 'Workshop, renamed' },
  });
  assert.deepEqual(
    await checkSchedulePublishSet({ db, docIds: ['session-old'] }),
    { ok: true, refusals: [] },
  );
});

test('validateSessionStructure joins the halves, shape first', async () => {
  const db = dbWithTracks(['A']);
  const bad = await validateSessionStructure({
    db,
    docId: 'session-1',
    fields: session({ track: 'AA', parentId: 'session-ghost' }),
  });
  assert.equal(bad.ok, false);
  // The shape refusal comes back on its own: a malformed payload costs no
  // reads.
  assert.match(bad.message, /^track: /);
  assert.equal(bad.message.includes('parentId'), false);

  const good = await validateSessionStructure({
    db,
    docId: 'session-1',
    fields: session({ track: 'A' }),
  });
  assert.deepEqual(good, { ok: true });
});

test('one save reports everything wrong with it: track AND parent', async () => {
  const db = dbWithTracks(['A']);
  const verdict = await validateSessionStructure({
    db,
    docId: 'session-1',
    fields: session({ track: 'Z', parentId: 'session-ghost' }),
  });
  assert.equal(verdict.ok, false);
  assert.match(verdict.message, /track: "Z" is not one of this event's tracks/);
  assert.match(verdict.message, /parentId: the session that this one is part of no longer exists/);
});

test('cancelled is true, false or absent, and anything else is refused by name', () => {
  for (const cancelled of [undefined, null, true, false]) {
    assert.equal(validateSessionShape(session({ cancelled }), 'session-1').ok, true, String(cancelled));
  }
  for (const cancelled of ['yes', 1, {}]) {
    assert.match(validateSessionShape(session({ cancelled }), 'session-1').errors[0], /^cancelled: /);
  }
});
