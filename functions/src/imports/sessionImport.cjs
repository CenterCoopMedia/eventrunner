'use strict';

/**
 * Session rows for the record import (./recordImport.cjs).
 *
 * A session is a `cmsSchedule` record in the two-revision model, so the
 * import writes `cmsSchedule_drafts` only, through store.writeDraft, the
 * same primitive the session editor's save goes through. A new session is a
 * draft that a publish shows. An update writes the merged draft and
 * keeps the record's visibility.
 *
 * Validation is the editor's own: schedule/sessions.cjs
 * `validateSessionStructure` (title, description, day, times, track, place,
 * recording link, parent rules) and speakers/references.cjs
 * `validateSpeakerReferences`, both inside the row's transaction, judged on
 * the merged record.
 *
 * FRIENDLY VALUES. A file names a day, a track and a room the way people
 * do, so each one resolves against config/event before it is stored:
 *
 *   day      the day's id, its date (YYYY-MM-DD) or its label, or a written
 *            day that fits one event day ("Thursday", "May 13", "5/13/2027")
 *   track    the track letter or the track name
 *   place    the place id or the place name. A room the event does not have
 *            is kept as the public location text, with a note, so a new
 *            event does not have to enter its rooms before its sessions
 *   times    24-hour "09:30" or 12-hour "9:30 AM", stored as "09:30". The
 *            start column can hold both ends ("9 - 9:45 AM"). A time with no
 *            AM or PM that only fits the event day in the afternoon is read
 *            as PM, with a note
 *   speakers speaker external IDs (from a speaker import), speaker slugs or
 *            speaker names, separated by ";", "|", a line break, or a comma
 *            or "and" between names
 *   materialsNotNeeded  "yes" sets the mark; "no" or a blank cell clears
 *            it. y/n, true/false and 1/0 work too. The mark is stored as
 *            true or null, as the editor stores it, so a cleared mark and
 *            one never set compare equal on a re-import
 *
 * A value that resolves to nothing is a row error that names it. The parent
 * session is not importable: a parent must be a published top-level
 * session on the same day and track, and staff set it in the editor. A
 * speaker that was removed is a row error too: the session would link a
 * speaker the site never shows.
 *
 * A SESSION THAT ALREADY EXISTS. A row with no key is matched to an
 * existing session no import has linked (recordImport.cjs) when the row's
 * mapped session ID names it, or when the ID its title suggests names a
 * session with the same title on the same day. Titles such as "Lunch"
 * repeat across days, so a title alone does not match: the row then makes
 * a new session with a "-2" suffix and a note that names the other one.
 */

const { generateSlug, generateSpeakerSlug } = require('shared/slug');
const { contentFieldsOf, writeDraft, isValidDocId } = require('../cms/store.cjs');
const { withoutSeedFlag } = require('./seedFlag.cjs');
const { validateSpeakerReferences } = require('../speakers/references.cjs');
const {
  validateSessionStructure,
  normalizeSessionRecordingUrl,
  internals: { SESSIONS, SESSIONS_DRAFTS, RESERVED_SESSION_IDS },
} = require('../schedule/sessions.cjs');
const {
  reconcileFields,
  internals: {
    cell, cellOrNull, valueDigest, externalIdError, importKeyId, derivedKey, conflictNote, linkedByImport, matchNote, DELETED_NOTE, RECORD_IMPORTS,
  },
} = require('./recordImport.cjs');

const { daysNamed, splitName, splitTimeRange, textKey, withoutTitle } = require('./writtenValues.cjs');
const { internals: { nameReference } } = require('./speakerImport.cjs');

const TYPE = 'sessions';

const FIELDS = Object.freeze([
  { id: 'externalId' },
  { id: 'title', required: true },
  { id: 'description' },
  { id: 'day' },
  { id: 'startTime' },
  { id: 'endTime' },
  { id: 'track' },
  { id: 'place' },
  { id: 'location' },
  { id: 'recordingUrl' },
  { id: 'materialsNotNeeded' },
  { id: 'speakers' },
  { id: 'slug' },
]);

/** Mapping field → the stored session field it fills. */
const STORED_FIELD = Object.freeze({
  title: 'title',
  description: 'description',
  day: 'dayId',
  startTime: 'startTime',
  endTime: 'endTime',
  track: 'track',
  place: 'placeId',
  location: 'location',
  recordingUrl: 'recordingUrl',
  materialsNotNeeded: 'materialsNotNeeded',
  speakers: 'speakerIds',
});

const SESSION_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SESSION_ID_LENGTH = 100;
/** How many "-2", "-3"… suffixes a derived session id tries. */
const MAX_ID_SUFFIX = 50;
const SPEAKER_SPLIT_RE = /[;|\n]/;
// Between names in one cell, tried in this order: "Hopper, Grace and Ada Lovelace" is two people.
const NAME_SEPARATORS = [/\s*&\s*|\s+(?:and|y)\s+/i, /\s*,\s*/];

function mappingError(mapping) {
  if (!mapping.title) return 'mapping.title: map a column to the session title';
  return null;
}

/**
 * The days, tracks and places the event defines, read once per request.
 * The track and place checks in validateSessionStructure read the config
 * again inside each write, so a settings change mid-import is still caught.
 */
async function loadContext({ db, get = (ref) => ref.get() }) {
  const snap = await get(db.collection('config').doc('event'));
  const event = snap.exists ? snap.data() : {};
  const list = (value) => (Array.isArray(value) ? value.filter((entry) => entry && typeof entry === 'object') : []);
  return {
    days: list(event?.days),
    tracks: list(event?.tracks),
    places: list(event?.venue?.places),
  };
}

const lower = (value) => String(value ?? '').trim().toLowerCase();

function resolveDay(raw, days) {
  const wanted = lower(raw);
  // A date can hold more than one day (a main day and an evening event,
  // #1994), so a date names a day only when it names exactly one.
  // A date two days share is refused before the label match, so a label
  // that reads as that date cannot pick one of them silently.
  const onDate = days.filter((d) => lower(d.date) === wanted);
  const byId = days.find((d) => lower(d.id) === wanted);
  if (!byId && onDate.length > 1) {
    return {
      ok: false,
      reason: `day: "${raw}" has ${onDate.length} days. Use one of their IDs: ${onDate.map((d) => (d.label ? `${d.id} (${d.label})` : d.id)).join(', ')}.`,
    };
  }
  const exact = byId ?? onDate[0] ?? days.find((d) => lower(d.label) === wanted);
  const named = exact ? [] : daysNamed(raw, days);
  if (named.length > 1) {
    return {
      ok: false,
      reason: `day: "${raw}" fits ${named.length} event days. Use the date, or one of their IDs: ${named.map((d) => (d.label ? `${d.id} (${d.label})` : d.id)).join(', ')}.`,
    };
  }
  const day = exact ?? named[0];
  return day ? { ok: true, value: day.id } : {
    ok: false,
    reason: `day: "${raw}" is not one of the event's days. Use its date or its label from event settings.`,
  };
}

function resolveTrack(raw, tracks) {
  if (tracks.length === 0) return { ok: false, reason: 'track: the event has no tracks yet. Add them in event settings, or do not import this column.' };
  const wanted = lower(raw);
  const track = tracks.find((t) => lower(t.letter) === wanted) ?? tracks.find((t) => lower(t.name) === wanted);
  return track ? { ok: true, value: track.letter } : {
    ok: false,
    reason: `track: "${raw}" is not one of the event's tracks. Use the track letter or name from event settings.`,
  };
}

function resolvePlace(raw, places) {
  const wanted = lower(raw);
  const place = places.find((p) => lower(p.id) === wanted) ?? places.find((p) => lower(p.name) === wanted);
  return place ? { ok: true, value: place.id } : {
    ok: false,
    reason: `place: "${raw}" is not one of the venue's places. Use the place ID or name from event settings.`,
  };
}

const YES_WORDS = new Set(['yes', 'y', 'true', '1']);
const NO_WORDS = new Set(['no', 'n', 'false', '0']);

/**
 * A yes-or-no cell as the stored mark: true for yes, null for no or a
 * blank cell. Anything else is a row error.
 *
 * @param {string|null} raw
 * @returns {{ ok: true, value: true|null } | { ok: false, reason: string }}
 */
function resolveYesNo(field, raw) {
  if (raw === null) return { ok: true, value: null };
  const wanted = lower(raw);
  if (YES_WORDS.has(wanted)) return { ok: true, value: true };
  if (NO_WORDS.has(wanted)) return { ok: true, value: null };
  return { ok: false, reason: `${field}: "${raw}" is not yes or no. Write yes, no, or leave the cell empty.` };
}

/**
 * A clock time as the editor stores it ("HH:MM"), or the text unchanged
 * when it is not a time, so the shared validator names the problem.
 *
 * @param {string} raw
 * @returns {string}
 */
function normalizeClock(raw) {
  const text = raw.trim();
  let match = text.match(/^(\d{1,2}):(\d{2})$/);
  if (match) {
    const hour = Number(match[1]);
    if (hour <= 23 && Number(match[2]) <= 59) return `${String(hour).padStart(2, '0')}:${match[2]}`;
    return text;
  }
  match = text.match(/^(\d{1,2})(?::(\d{2}))?\s*([AaPp])\.?\s*[Mm]\.?$/);
  if (match) {
    let hour = Number(match[1]);
    const minute = match[2] ?? '00';
    if (hour < 1 || hour > 12 || Number(minute) > 59) return text;
    const pm = match[3].toLowerCase() === 'p';
    if (pm && hour !== 12) hour += 12;
    if (!pm && hour === 12) hour = 0;
    return `${String(hour).padStart(2, '0')}:${minute}`;
  }
  return text;
}

const HAS_HALF_RE = /[ap]\.?\s*m\.?$/i;
const minutes = (clock) => (/^\d{2}:\d{2}$/.test(clock ?? '') ? Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3)) : null);
const afternoon = (clock) => `${Number(clock.slice(0, 2)) + 12}${clock.slice(2)}`;

/**
 * The row's start and end. "1:00" on a day that runs 9 to 5 can only mean the
 * afternoon, and a sheet that writes it seldom says PM. A leading zero
 * ("01:00") is a 24-hour time and is left alone.
 */
function readTimes({ row, mapping, day, days }) {
  const text = (field) => (mapping[field] ? cellOrNull(row[mapping[field]]) : null);
  const raw = { startTime: text('startTime'), endTime: text('endTime') };
  const range = raw.endTime === null ? splitTimeRange(raw.startTime) : null;
  if (range) Object.assign(raw, { startTime: range.start, endTime: range.end });
  const values = {};
  if (mapping.startTime) values.startTime = raw.startTime && normalizeClock(raw.startTime);
  if (mapping.endTime || range) values.endTime = raw.endTime && normalizeClock(raw.endTime);

  const window = day ? [day] : days;
  const opens = Math.min(...window.map((d) => minutes(d.startTime) ?? 0));
  const closes = Math.max(...window.map((d) => minutes(d.endTime) ?? 0));
  const notes = [];
  const definite = (field) => {
    const at = minutes(values[field]);
    return at === null || at >= 720 || /^0/.test(raw[field]) || HAS_HALF_RE.test(raw[field]);
  };
  const shift = (field, tooEarly, latest) => {
    const at = minutes(values[field]);
    if (definite(field)) return;
    if (!tooEarly(at) || at + 720 > latest) return;
    values[field] = afternoon(values[field]);
    notes.push(`${field}: "${raw[field]}" is read as ${raw[field]} PM.`);
  };
  // "7:30" to "9:00 AM" is a morning, before the day opens or not.
  // So is "7:30" to "9:00" when the end cannot be an afternoon of this day.
  const end = minutes(values.endTime) ?? Infinity;
  const ends = definite('endTime') || end + 720 > closes ? end : Infinity;
  shift('startTime', (at) => at < opens && at + 720 < ends, closes);
  const start = minutes(values.startTime);
  if (start !== null && start < opens && /^0/.test(raw.startTime) && !HAS_HALF_RE.test(raw.startTime)) {
    notes.push(`startTime: "${raw.startTime}" is before the day opens. Add AM or PM if it is not.`);
  }
  if (start !== null) shift('endTime', (at) => at <= start, closes);
  return { values, notes };
}

const titleKey = ({ row, mapping }) => textKey(cell(row[mapping.title]));
const cellKeys = ({ row, mapping }, fields) => fields.map((field) => (mapping[field] ? textKey(cell(row[mapping[field]])) : ''));

/** The day a row names, however it writes it. */
function dayKey({ row, mapping, context }) {
  const raw = mapping.day ? cell(row[mapping.day]) : '';
  if (!raw) return '';
  const day = resolveDay(raw, context.days);
  return day.ok ? day.value : textKey(raw);
}

/** The room a row names: its ID when event settings have it, and its name or the text of the cell. */
function slotRoom({ row, mapping, context }) {
  const raw = mapping.place ? cell(row[mapping.place]) : '';
  const room = raw ? resolvePlace(raw, context.places) : { ok: false };
  return room.ok
    ? { id: room.value, name: textKey(context.places.find((place) => place.id === room.value).name) }
    : { id: null, name: textKey(raw) };
}

function slotStart({ row, mapping, context }) {
  const day = dayKey({ row, mapping, context });
  return textKey(readTimes({ row, mapping, day: context.days.find((one) => one.id === day), days: context.days }).values.startTime);
}

/**
 * A session is its title and day when the file has no IDs; a repeated one
 * adds its time, then its room. Never the title alone: a file for each day can
 * hold one "Lunch" each. The time and room are the ones the import reads, so
 * "9:00 AM" and "09:00" are one session. The room counts by its ID and by its
 * name, so a renamed room, or one set up later, still finds its session.
 */
const slot = (kind, args, ...parts) => titleKey(args) && `${kind}:${JSON.stringify([titleKey(args), dayKey(args), ...parts])}`;
const TITLE_DAY = 0;
const TITLE_TIME = 1;
const references = [
  (args) => slot('titleDay', args),
  (args) => slot('titleTime', args, slotStart(args)),
  // The room alone, so a changed location text still finds the session.
  (args) => slotRoom(args).id && slot('titleRoom', args, slotStart(args), slotRoom(args).id),
  (args) => slotRoom(args).name && slot('titleRoomName', args, slotStart(args), slotRoom(args).name),
  (args) => slotRoom(args).id && slot('titleRoomSlot', args, slotStart(args), slotRoom(args).id, ...cellKeys(args, ['location'])),
  (args) => slot('titleSlot', args, slotStart(args), slotRoom(args).name, ...cellKeys(args, ['location'])),
];

/** The session id a title suggests. */
function sessionIdFromTitle(title) {
  return generateSlug(String(title ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, ''))
    .slice(0, MAX_SESSION_ID_LENGTH)
    .replace(/-+$/, '');
}

/**
 * One row as the session fields it maps, with days, tracks, places and
 * times resolved. Speaker tokens are resolved in planRow, which can read.
 */
function mapRow({ row, mapping, context, reference = '' }) {
  const externalId = mapping.externalId ? cell(row[mapping.externalId]) : reference;
  if (!mapping.externalId && !reference) return { ok: false, reasons: ['title: the row has no title'] };
  const idError = mapping.externalId ? externalIdError(externalId) : null;
  if (idError) return { ok: false, externalId: externalId || null, reasons: [idError] };

  const reasons = [];
  const notes = [];
  const values = {};
  let roomText = null;
  for (const field of ['title', 'description', 'location', 'recordingUrl']) {
    if (mapping[field]) values[STORED_FIELD[field]] = cellOrNull(row[mapping[field]]);
  }
  for (const [field, resolve, list] of [
    ['day', resolveDay, context.days],
    ['track', resolveTrack, context.tracks],
    ['place', resolvePlace, context.places],
  ]) {
    if (!mapping[field]) continue;
    const raw = cellOrNull(row[mapping[field]]);
    if (raw === null) {
      values[STORED_FIELD[field]] = null;
      continue;
    }
    const resolved = resolve(raw, list);
    if (resolved.ok) values[STORED_FIELD[field]] = resolved.value;
    else if (field === 'place' && !values.location) {
      values.placeId = null;
      values.location = raw;
      roomText = raw;
      notes.push(`place: "${raw}" is not a room in event settings, so it is the location text, unless staff chose a room for this session.`);
    } else reasons.push(resolved.reason);
  }
  const times = readTimes({ row, mapping, day: context.days.find((d) => d.id === values.dayId), days: context.days });
  Object.assign(values, times.values);
  notes.push(...times.notes);
  if (mapping.materialsNotNeeded) {
    const resolved = resolveYesNo('materialsNotNeeded', cellOrNull(row[mapping.materialsNotNeeded]));
    if (resolved.ok) values.materialsNotNeeded = resolved.value;
    else reasons.push(resolved.reason);
  }
  let speakerTokens = null;
  if (mapping.speakers) {
    speakerTokens = [...new Set(cell(row[mapping.speakers]).split(SPEAKER_SPLIT_RE).map((t) => t.trim()).filter(Boolean))];
  }
  const slug = mapping.slug ? cell(row[mapping.slug]) : '';
  if (slug && (slug.length > MAX_SESSION_ID_LENGTH || !SESSION_ID_RE.test(slug) || RESERVED_SESSION_IDS.has(slug))) {
    reasons.push(`slug: "${slug}" is not a usable session ID. Use lowercase letters, digits and single hyphens.`);
  }
  if (reasons.length > 0) return { ok: false, externalId, reasons };
  const roomCell = mapping.place ? textKey(cell(row[mapping.place])) : null;
  return { ok: true, externalId, input: { values, speakerTokens, slug, roomText, roomCell }, notes };
}

/** More than one person has the written name, so the cell does not say who. */
const SEVERAL = Object.freeze({ several: true });

/** One token as a speaker: its external ID or slug, then the name a person has, then the name an import read. */
async function findSpeaker({ db, tx, token }) {
  const imported = async (key) => {
    const keySnap = await tx.get(db.collection(RECORD_IMPORTS).doc(importKeyId('speakers', key)));
    const docId = keySnap.exists ? keySnap.data()?.docId : null;
    const speaker = docId ? await tx.get(db.collection('speakers').doc(docId)) : null;
    return speaker?.exists ? speaker : null;
  };
  const withSlug = async (slug) => (slug
    ? (await tx.get(db.collection('speakers').where('slug', '==', slug).limit(1))).docs[0] ?? null : null);
  const named = async ({ firstName, lastName }) => {
    if (!firstName) return null;
    const { docs } = await tx.get(db.collection('speakers')
      .where('firstName', '==', firstName).where('lastName', '==', lastName ?? ''));
    // "MARIA GARCIA" is a second Maria Garcia: her page link is the same with a number.
    const slug = generateSpeakerSlug(firstName, lastName ?? '');
    const alike = slug ? (await tx.get(db.collection('speakers').where('slug', '>=', slug).where('slug', '<=', `${slug}-\uf8ff`))).docs
      .filter((doc) => textKey(`${doc.data().firstName} ${doc.data().lastName}`) === textKey(`${firstName} ${lastName ?? ''}`)) : [];
    const active = [...new Map([...docs, ...alike].map((doc) => [doc.id, doc])).values()].filter((doc) => doc.data()?.status !== 'removed');
    return active.length > 1 ? SEVERAL : active[0] ?? docs[0] ?? null;
  };

  const exact = await imported(token) ?? await withSlug(token);
  if (exact) return exact;
  const name = splitName(token);
  const names = [name, splitName(withoutTitle(token))];
  for (const one of names) {
    const speaker = await named(one);
    if (speaker) return speaker;
  }
  // Another spelling, or the name from before staff corrected it.
  let near = await imported(derivedKey(nameReference(name)));
  for (const one of names) near ??= await withSlug(generateSpeakerSlug(one.firstName, one.lastName));
  return near && (await named(near.data())) === SEVERAL ? SEVERAL : near;
}

/** One written cell part as [name, speaker or null] pairs: one person whole, or a list of names. */
async function findSpeakers({ db, tx, written, separators = NAME_SEPARATORS }) {
  const speaker = await findSpeaker({ db, tx, token: written });
  if (speaker || separators.length === 0) return [[written, speaker]];
  const [separator, ...rest] = separators;
  const found = [];
  for (const name of written.split(separator).filter(Boolean)) {
    found.push(...await findSpeakers({ db, tx, written: name, separators: rest }));
  }
  return found;
}

/** Speaker tokens → speaker document ids, read in the row's transaction. */
async function resolveSpeakers({ db, tx, tokens }) {
  const ids = [];
  const reasons = [];
  for (const written of tokens) {
    const found = await findSpeakers({ db, tx, written });
    // A cell of separators alone names nobody. It must not empty the list.
    for (const [token, speaker] of found.length ? found : [[written, null]]) {
      if (!speaker) {
        reasons.push(`speakers: "${token}" is not a speaker on this site. Add or import the speaker first, or correct the name.`);
      } else if (speaker === SEVERAL) {
        reasons.push(`speakers: more than one speaker is named "${token}". Write the page link of the right one, for example ada-lovelace-2.`);
      } else if (speaker.data()?.status === 'removed') {
        reasons.push(`speakers: "${token}" is a removed speaker. Restore the speaker on the Speakers page, or take them off this row.`);
      } else if (!ids.includes(speaker.id)) {
        ids.push(speaker.id);
      }
    }
  }
  return { ids, reasons };
}

/** The stored session at an id (draft first, then live), or null. */
async function storedSession({ db, tx, id }) {
  const [draft, live] = await Promise.all([
    tx.get(db.collection(SESSIONS_DRAFTS).doc(id)),
    tx.get(db.collection(SESSIONS).doc(id)),
  ]);
  if (draft.exists) return draft.data();
  return live.exists ? live.data() : null;
}

/**
 * The id a new row's session gets, or the existing session it matches
 * (module doc). `note` names an existing session the row did not match.
 *
 * @returns {Promise<{ ok: true, id: string, matched: boolean, note?: string } |
 *                   { ok: false, reason: string }>}
 */
async function allocateId({ db, tx, input, derived, claimed, alone = [], again }) {
  const linked = (id) => linkedByImport({ db, tx, type: TYPE, docId: id, derived: Boolean(derived) });
  // An ID made from a title does not reuse the one of another row's deleted
  // session, so that row can still say its session was deleted.
  const deletedOfAnother = async (id) => id !== again && linkedByImport({ db, tx, type: TYPE, docId: id });
  if (input.slug) {
    if (claimed.has(`session:${input.slug}`)) {
      return { ok: false, reason: `slug: an earlier row of this file uses "${input.slug}". Map a different session ID.` };
    }
    if (!(await storedSession({ db, tx, id: input.slug }))) return { ok: true, id: input.slug, matched: false };
    if (await linked(input.slug)) {
      return {
        ok: false,
        reason: derived
          ? `slug: an earlier import made the session "${input.slug}" from another title or day. Change that session in the admin panel, or map a different session ID.`
          : `slug: the session "${input.slug}" belongs to another external ID from an earlier import. Check the external ID, or map a different session ID.`,
      };
    }
    return { ok: true, id: input.slug, matched: true };
  }
  const base = sessionIdFromTitle(input.values.title) || 'session';
  let note;
  const exists = (id, step = `map a session ID column with "${id}"`) => (
    `A session with the ID "${id}" already exists. This row makes a new session. If it is the same session, ${step}.`);
  // Sessions of this title and day that no reference has.
  const free = [];
  // The one at this time and in this room. Then the only one at this time or
  // on this day, when no other row of the file can mean it too: the order of
  // the rows never decides.
  const { startTime, placeId, location } = input.values;
  const match = () => {
    const atTime = free.filter(({ session }) => startTime && startTime === session.startTime);
    const inRoom = atTime.find(({ session }) => (placeId
      ? placeId === session.placeId
      : location && !session.placeId && lower(location) === lower(session.location)));
    const found = inRoom
      ?? (atTime.length === 1 && alone.includes(TITLE_TIME) ? atTime[0] : null)
      ?? (free.length === 1 && alone.includes(TITLE_DAY) ? free[0] : null);
    return found && { ok: true, id: found.id, matched: true };
  };
  for (let n = 1; n <= MAX_ID_SUFFIX; n += 1) {
    const suffix = n === 1 ? '' : `-${n}`;
    const id = `${base.slice(0, MAX_SESSION_ID_LENGTH - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (RESERVED_SESSION_IDS.has(id) || !isValidDocId(id)) continue;
    if (claimed.has(`session:${id}`)) continue;
    const existing = await storedSession({ db, tx, id });
    if (!existing) {
      const matched = match();
      if (matched) return matched;
      if (await deletedOfAnother(id)) continue;
      return { ok: true, id, matched: false, note: note ?? (free.length > 0 ? exists(free[0].id) : undefined) };
    }
    const sameTitle = lower(existing.title) === lower(input.values.title);
    const dayId = input.values.dayId;
    const sameDay = dayId != null && dayId === existing.dayId;
    const taken = (n === 1 || (sameTitle && sameDay)) && await linked(id);
    if (sameTitle && sameDay && !taken) {
      free.push({ id, session: existing });
      continue;
    }
    if (n === 1) {
      note = exists(id, derived && taken ? 'leave this row out and change that session in the admin panel' : undefined);
    }
  }
  return { ok: false, reason: 'slug: no free session ID could be made from this title. Map a session ID column.' };
}

/** The merged record through the editor's own seams, in the row's transaction. */
async function checkSession({ db, tx, validationTx, docId, fields }) {
  let checked = fields;
  if (Object.prototype.hasOwnProperty.call(checked, 'speakerIds')) {
    const references = await validateSpeakerReferences({ db, tx, value: checked.speakerIds });
    if (!references.ok) return { ok: false, reasons: references.errors };
    checked = { ...checked, speakerIds: references.speakerIds };
  }
  // Earlier rows can write drafts for this session's parent or children.
  // Bind the row to the validation outcome while checking the relationships
  // against current data in the same transaction as the write.
  const structure = await validateSessionStructure({ db, tx: validationTx, docId, fields: checked });
  if (!structure.ok) return { ok: false, reasons: structure.message.split('; ') };
  return { ok: true, fields: normalizeSessionRecordingUrl(checked) };
}

/** The plan, with the room as the file writes it kept beside the imported values. */
async function planRow(args) {
  const planned = await planSession(args);
  if (planned.values && args.input.roomCell !== null) {
    planned.values = { ...planned.values, roomText: args.input.roomText, roomCell: args.input.roomCell };
  }
  return planned;
}

async function planSession({ db, tx, validationTx = tx, input, key, alone, again, derived, claimed, actor, now }) {
  const incoming = { ...input.values };
  if (input.speakerTokens) {
    const speakers = await resolveSpeakers({ db, tx, tokens: input.speakerTokens });
    if (speakers.reasons.length > 0) {
      return { verdict: 'error', label: incoming.title ?? null, reasons: speakers.reasons };
    }
    incoming.speakerIds = speakers.ids;
  }
  const last = key?.values;
  // The room was renamed in event settings and the file still has the old
  // name: the file did not change, so the session keeps its room.
  if (input.roomText && last?.roomCell === valueDigest(input.roomCell) && last.placeId !== valueDigest(null)) {
    delete incoming.placeId;
    delete incoming.location;
  }
  // The location text an unknown room left goes when the room is known. A
  // text from a location column stays.
  if ('placeId' in incoming && !('location' in incoming) && last?.location && last.location === last.roomText) incoming.location = null;
  if (incoming.recordingUrl) incoming.recordingUrl = normalizeSessionRecordingUrl(incoming).recordingUrl;

  if (!key) {
    const allocated = await allocateId({ db, tx, input, derived, claimed, alone, again });
    if (!allocated.ok) return { verdict: 'error', label: incoming.title ?? null, reasons: [allocated.reason] };
    const docId = allocated.id;
    if (allocated.matched) {
      return planUpdate({ db, tx, validationTx, incoming, roomText: input.roomText, key: { docId, values: null }, actor, now, matched: true });
    }
    const fields = { speakerIds: [], ...incoming };
    const checked = await checkSession({ db, tx, validationTx, docId, fields });
    if (!checked.ok) return { verdict: 'error', docId, label: incoming.title ?? null, reasons: checked.reasons };
    return {
      verdict: 'create',
      docId,
      label: checked.fields.title,
      changedFields: Object.keys(incoming),
      notes: allocated.note ? [allocated.note] : [],
      values: incoming,
      claims: [`session:${docId}`],
      async write(writeTx) {
        await writeDraft({
          db, tx: writeTx, collection: SESSIONS, docId, fields: checked.fields, visible: true, actor, now, createOnly: true,
        });
      },
    };
  }
  return planUpdate({ db, tx, validationTx, incoming, roomText: input.roomText, key, actor, now });
}

async function planUpdate({ db, tx, validationTx, incoming, roomText, key, actor, now, matched = false }) {
  const docId = key.docId;
  const [draftSnap, liveSnap] = await Promise.all([
    tx.get(db.collection(SESSIONS_DRAFTS).doc(docId)),
    tx.get(db.collection(SESSIONS).doc(docId)),
  ]);
  const base = draftSnap.exists ? draftSnap.data() : liveSnap.exists ? liveSnap.data() : null;
  if (!base) return { verdict: 'unchanged', docId, label: incoming.title ?? null, deleted: true, notes: [DELETED_NOTE] };
  const current = withoutSeedFlag(contentFieldsOf(base));

  const { patch, conflicts } = reconcileFields({ incoming, last: key.values, current });
  // The text of an unknown room is that same room, so it goes with it: the
  // site shows a location text in place of the room that staff chose.
  if (roomText && ('placeId' in patch ? patch.placeId : current.placeId)) delete patch.location;
  const notes = conflicts.map(conflictNote);
  if (matched) notes.unshift(matchNote('session', docId, 'session ID'));
  const changedFields = Object.keys(patch);
  const label = patch.title ?? current.title ?? null;
  const claims = matched ? [`session:${docId}`] : [];
  if (changedFields.length === 0) {
    // A matched row still links the record, so it is an update.
    return { verdict: matched ? 'update' : 'unchanged', matched, docId, label, notes, values: incoming, claims };
  }

  const checked = await checkSession({ db, tx, validationTx, docId, fields: { ...current, ...patch } });
  if (!checked.ok) return { verdict: 'error', docId, label, reasons: checked.reasons };
  return {
    verdict: 'update',
    matched,
    claims,
    docId,
    label,
    changedFields,
    notes,
    values: incoming,
    async write(writeTx) {
      // No `visible`: writeDraft keeps the record's own visibility.
      await writeDraft({ db, tx: writeTx, collection: SESSIONS, docId, fields: checked.fields, actor, now });
    },
  };
}

module.exports = {
  type: TYPE,
  docPath: SESSIONS_DRAFTS,
  fields: FIELDS,
  mappingError,
  loadContext,
  references,
  mapRow,
  planRow,
  internals: { STORED_FIELD, normalizeClock, sessionIdFromTitle, resolveDay, resolveTrack, resolvePlace, resolveYesNo },
};
