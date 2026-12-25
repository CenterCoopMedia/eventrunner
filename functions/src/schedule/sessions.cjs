'use strict';

/**
 * The session schedule shape: tracks and parent sessions (design brief
 * §4.6, §7 PR3).
 *
 * A `cmsSchedule` document is otherwise free-form — the generic content
 * endpoints write it, and no key list guards it — so this module validates
 * exactly the two fields that carry structure, and nothing else:
 *
 *   track     'A' … 'Z' — which concurrent line this session runs on. The
 *             LETTER only. The name lives once, in `config/event.tracks`,
 *             so renaming a line is one edit rather than a sweep of every
 *             session. A session with no track runs on its own, and a
 *             letter no track defines is refused: see checkSessionTrack.
 *
 *   parentId  the id of a top-level session on the same day and the same
 *             line. A parent and its children read as a service and its
 *             calling points (brief §4.6): a workshop block and the
 *             workshops inside it, a plenary and its breakouts.
 *
 * PARENTS ARE ONE LEVEL DEEP, and that is a rule, not a limitation of the
 * check. A schedule is a timetable, not a tree: a reader scanning a grid
 * can hold "this session sits under that one" and nothing deeper. Holding
 * the depth at one is also what makes a cycle impossible to construct —
 * see checkSessionParent, which refuses BOTH halves of every cycle it
 * could otherwise take two writes to build.
 *
 * A RELATIONSHIP IS GUARDED FROM BOTH ENDS AND AT EVERY EDGE. Checking the
 * child's side alone left three ways to break the same rules without ever
 * writing an invalid child: edit the PARENT out from under its children
 * (checkSessionChildren), DELETE the parent (checkSessionDeletable), or
 * PUBLISH a child while its parent is still a draft
 * (checkSchedulePublishSet). Each one produced exactly the state the
 * child-side check exists to prevent, so each has its own refusal, and
 * each reads inside the transaction whose write it guards.
 *
 *   placeId   the id of one of the venue's places (`config/event.venue
 *             .places`, shared/venue.cjs). Which ROOM this session is in,
 *             said as a reference rather than as a string — the session's
 *             free-text `location` stays exactly what it was, a label an
 *             operator writes for a reader, and is not touched here.
 *
 *   recordingUrl  where the session can be watched afterwards. One http or
 *             https link, checked against the same protocol allowlist every
 *             other operator-supplied link goes through (shared/urlSafety
 *             isSafeUrl). It sits ON THE SESSION rather than in a lookup
 *             table keyed by session id: the recording is a fact about this
 *             session, and a separate table goes stale the moment a session
 *             is renamed or removed. No embargo applies — an operator adds
 *             the link when the recording is public, and a session with no
 *             link says nothing.
 *
 *   materialsNotNeeded  true when the session's speakers send no slides or
 *             other materials (a conversation, a break). Staff set it in the
 *             session editor. shared/speakerReadiness then leaves the
 *             session out of the materials a speaker owes (issue #332).
 *             true, false or absent; nothing else, so a typed "yes" or a 1
 *             never reads as a mark the readiness rule ignores.
 *
 *   cancelled  true when the session is cancelled (issue #2274). It stays
 *             on every schedule, marked in words. The bookmark, reaction
 *             and speaker confirmation endpoints refuse new ones, and
 *             speaker reminders leave it out. Earlier saves stay, so
 *             clearing the mark restores the session as it was. true,
 *             false or absent, like materialsNotNeeded.
 *
 * WALKING MINUTES ARE STILL NOT HERE, and now there is somewhere they are.
 * "Transfer to Line B · Hall 2 · 6 min walk" (brief §4.6) is a fact about a
 * PAIR of rooms in a building, not about a session, and a per-session
 * number would be wrong the moment either session moved. It lives in
 * `config/event.venue.movements` and is validated by shared/config
 * validateEventConfig. What a session carries is which place it is in, and
 * checkSessionPlace below refuses an id the venue does not define — for
 * exactly the reasons checkSessionTrack refuses an undefined letter.
 */

const { TRACK_LETTER_RE } = require('shared/config');
const { sessionClockMinutes } = require('shared/time');
const { PLACE_ID_RE } = require('shared/venue');
const { isSafeUrl, safeUrlHref } = require('shared/urlSafety');
const { isValidDocId } = require('../cms/store.cjs');
const { validateSpeakerIdsShape, findMissingSpeakerIds } = require('../speakers/references.cjs');

/** The live sessions collection and its draft sibling (§8.4). */
const SESSIONS = 'cmsSchedule';
const SESSIONS_DRAFTS = 'cmsSchedule_drafts';

/** getAll in fixed batches, so a 2000-id publish is not one giant read. */
const READ_CHUNK = 100;
/** Firestore `in` filters accept at most 30 values. */
const IN_QUERY = 30;

/** Where the event's track definitions live (shared/config validates them). */
const CONFIG_COLLECTION = 'config';
const CONFIG_EVENT_DOC = 'event';

/** The letter a field states, or null for "this session names no track". */
function statedTrack(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/**
 * A session document id App.jsx's static route tree already claims under
 * `/schedule`. `/schedule/mine` is the signed-in visitor's personal
 * schedule (apps/web/src/pages/MySchedule.jsx), mounted as its own
 * `<Route>` ahead of the dynamic `/schedule/:sessionId` route — a session
 * whose id is `mine` would not merely collide with something, it would be
 * permanently unreachable as itself, because react-router always resolves
 * `/schedule/mine` to the personal-schedule route first. The admin editor
 * derives a new session's id from its title
 * (apps/web/src/admin/sessionDoc.js `lockSessionId`), so a session
 * titled "Mine" is the ordinary way an operator would hit this by
 * accident, not an adversarial one — hence a clear, named error here
 * rather than a silent shadow. scripts/lib/site-manifest.cjs filters the
 * same id out of the sitemap as a second, independent guard.
 */
const RESERVED_SESSION_IDS = new Set(['mine']);

/**
 * Shape-check the three structural fields without touching Firestore.
 * Pure, so the cheap rejections cost no reads.
 *
 * All three are optional and all three accept null, which is how an editor
 * clears one: "this session is on no track", "this session has no parent",
 * and "this session is in no recorded place" are ordinary states, not
 * errors. The last one is the ordinary state for most events — a venue that
 * has recorded no places has every session in none of them.
 *
 * @param {object} fields the session's fields as they will be stored
 * @param {string} docId the session's own document id
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validateSessionShape(fields, docId) {
  const errors = [];
  if (RESERVED_SESSION_IDS.has(docId)) {
    errors.push(
      `docId: "${docId}" is reserved for the personal schedule route (/schedule/mine) ` +
      'and cannot be used as a session id',
    );
  }

  for (const [field, message] of [
    ['title', 'must be a non-empty public title'],
    ['dayId', 'must name an event day'],
    ['startTime', 'must be a non-empty start time'],
    ['endTime', 'must be a non-empty end time'],
  ]) {
    if (typeof fields?.[field] !== 'string' || fields[field].trim().length === 0) {
      errors.push(`${field}: ${message}`);
    }
  }
  // A lunch needs no description, but a page renders the value as text.
  if (fields?.description != null && typeof fields.description !== 'string') {
    errors.push('description: must be text');
  }
  const hasStart = typeof fields?.startTime === 'string' && fields.startTime.trim().length > 0;
  const hasEnd = typeof fields?.endTime === 'string' && fields.endTime.trim().length > 0;
  const startMinutes = hasStart ? sessionClockMinutes(fields.startTime) : null;
  const endMinutes = hasEnd ? sessionClockMinutes(fields.endTime) : null;
  if (hasStart && startMinutes === null) {
    errors.push('startTime: must be a valid clock time');
  }
  if (hasEnd && endMinutes === null) {
    errors.push('endTime: must be a valid clock time');
  }
  if (startMinutes !== null && endMinutes !== null && startMinutes >= endMinutes) {
    errors.push('endTime: must be after startTime');
  }

  const track = fields?.track;
  if (track !== undefined && track !== null && track !== '') {
    if (typeof track !== 'string' || !TRACK_LETTER_RE.test(track)) {
      errors.push(
        `track: must be a single capital letter A-Z naming one of the event's tracks, ` +
        `got ${JSON.stringify(track)}`,
      );
    }
  }

  const placeId = fields?.placeId;
  if (placeId !== undefined && placeId !== null && placeId !== '') {
    if (typeof placeId !== 'string' || !PLACE_ID_RE.test(placeId)) {
      errors.push(
        'placeId: must be a place id — lowercase letters, digits and single hyphens — ' +
        `got ${JSON.stringify(placeId)}`,
      );
    }
  }

  const recordingUrl = fields?.recordingUrl;
  if (recordingUrl !== undefined && recordingUrl !== null && recordingUrl !== '') {
    // The protocol allowlist is the whole check, and it runs HERE rather
    // than only in the editor: the client is one of several writers, and a
    // javascript: or data: target that reaches Firestore is rendered by
    // every reader from then on. Nothing is checked about the host — an
    // operator may host a recording anywhere, and a domain list would be a
    // guess about one deployment's video provider.
    //
    // isSafeUrl requires the two slashes as well as the scheme
    // (shared/urlSafety): `https:video.example.org/watch` parses, reports
    // protocol `https:`, and then resolves as a path on the EVENT's own
    // domain the moment a reader clicks it. What survives this check is
    // stored in canonical form — see normalizeSessionRecordingUrl, which
    // the content-write seam applies.
    if (typeof recordingUrl !== 'string' || !isSafeUrl(recordingUrl)) {
      errors.push(
        'recordingUrl: must be a link that starts with http:// or https://, ' +
        `got ${JSON.stringify(recordingUrl)}`,
      );
    }
  }

  const materialsNotNeeded = fields?.materialsNotNeeded;
  if (materialsNotNeeded !== undefined && materialsNotNeeded !== null && typeof materialsNotNeeded !== 'boolean') {
    errors.push(`materialsNotNeeded: must be true or false, got ${JSON.stringify(materialsNotNeeded)}`);
  }

  const cancelled = fields?.cancelled;
  if (cancelled !== undefined && cancelled !== null && typeof cancelled !== 'boolean') {
    errors.push(`cancelled: must be true or false, got ${JSON.stringify(cancelled)}`);
  }

  const parentId = fields?.parentId;
  if (parentId !== undefined && parentId !== null && parentId !== '') {
    // The SAME document-id contract the create/update endpoints apply to a
    // session's own id (cms/store.cjs isValidDocId, via resolveTarget), and
    // deliberately not a narrower one. A stricter rule here would make some
    // sessions unnameable as parents — a session created as `keynote.day1`
    // or `Session 3` exists, publishes, and renders, but could never be
    // pointed at, and the operator would be told its id was not "a session
    // document id" by the very system that let them create it.
    if (!isValidDocId(parentId)) {
      errors.push(`parentId: must be a session document id, got ${JSON.stringify(parentId)}`);
    } else if (parentId === docId) {
      errors.push(OWN_PARENT);
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * The letters `config/event.tracks` defines, in the order the config states
 * them (which is the order the schedule grid puts the columns in).
 *
 * READ FRESH, INSIDE THE CALLER'S TRANSACTION — deliberately NOT through
 * core/config.cjs getEventConfig. That loader caches per container for five
 * minutes, which is the right trade for a handler rendering a page and the
 * wrong one for a validator: an operator who adds track C in event settings
 * and immediately puts a session on it would be told, for up to five
 * minutes, that C is not one of the event's tracks — and worse, a track
 * DELETED in settings would keep accepting sessions for just as long, from
 * whichever containers still hold the old copy. A transactional read of the
 * document has neither problem, and it puts config/event in the write
 * transaction's read set: a concurrent settings save that drops the track
 * this session is claiming aborts the save rather than racing it.
 */
async function readTrackLetters({ db, tx, readEvent = () => readEventDoc({ db, tx }) }) {
  const snap = await readEvent();
  const tracks = snap.exists ? snap.data()?.tracks : null;
  if (!Array.isArray(tracks)) return [];
  return tracks.map((t) => statedTrack(t?.letter)).filter((letter) => letter !== null);
}

/** config/event, read in `tx` when there is one. */
async function readEventDoc({ db, tx }) {
  const ref = db.collection(CONFIG_COLLECTION).doc(CONFIG_EVENT_DOC);
  return tx ? tx.get(ref) : ref.get();
}

/**
 * The place ids `config/event.venue.places` defines.
 *
 * Read fresh inside the caller's transaction, for every reason
 * readTrackLetters is: a five-minute-stale config would tell an operator
 * who has just added a room that the room does not exist, and would go on
 * accepting sessions in a room they have just deleted. The transactional
 * read also puts config/event in the write's read set, so a settings save
 * that drops this place aborts the session write rather than racing it.
 */
async function readPlaceIds({ db, tx, readEvent = () => readEventDoc({ db, tx }) }) {
  const snap = await readEvent();
  const places = snap.exists ? snap.data()?.venue?.places : null;
  if (!Array.isArray(places)) return [];
  return places
    .map((place) => place?.id)
    .filter((id) => typeof id === 'string' && PLACE_ID_RE.test(id));
}

/**
 * The place, checked against the places the venue actually defines.
 *
 * A PLACE ID WITH NO DEFINITION IS REFUSED, including when the venue
 * defines no places at all — the same rule, and the same reasons, as
 * checkSessionTrack. A place id is what the movement model resolves a
 * transfer through (shared/venue.cjs resolveMovement): a session pointing
 * at an id nothing defines resolves to no place, therefore to no movement,
 * therefore to silence — and the operator who typed it would have no way to
 * tell that silence apart from "nobody recorded that route". Rejecting at
 * the save says which it is, while they can still fix it.
 *
 * Existing documents are untouched: this runs at the write, so a session
 * stored before its place was removed keeps publishing and rendering until
 * someone edits it.
 *
 * @param {{ db: object, tx?: object, fields: object,
 *           readEvent?: () => Promise<object> }} args a shared config/event read
 * @returns {Promise<{ ok: boolean, errors: string[] }>}
 */
async function checkSessionPlace({ db, tx = null, fields, readEvent }) {
  const placeId = fields?.placeId;
  if (typeof placeId !== 'string' || placeId.trim().length === 0) return { ok: true, errors: [] };

  const ids = await readPlaceIds({ db, tx, readEvent });
  if (ids.length === 0) {
    return {
      ok: false,
      errors: [
        `placeId: this event's venue defines no places, so no session can be in "${placeId}" — ` +
        'add the place in event settings first, or leave this session with no place',
      ],
    };
  }
  if (!ids.includes(placeId)) {
    return {
      ok: false,
      errors: [
        `placeId: "${placeId}" is not one of this venue's places (${ids.join(', ')}) — ` +
        'add it in event settings first, or pick one of those',
      ],
    };
  }
  return { ok: true, errors: [] };
}

/**
 * The track letter, checked against the tracks the event actually defines.
 *
 * A LETTER WITH NO DEFINITION IS REFUSED, including when the event defines
 * no tracks at all. A track is a line with a name (brief §4.6) — "Line B"
 * on a badge, in the grid header, in a route mark — and a session pointing
 * at a letter nothing names renders as a bare glyph the reader cannot
 * resolve. Rejecting says so while the operator is still in the editor,
 * with the letters that ARE defined in the message, rather than shipping a
 * schedule column with no heading.
 *
 * Existing documents are untouched: this runs at the write, exactly like
 * the stat contract, so a session stored before its track was removed keeps
 * publishing and rendering until someone edits it.
 *
 * @param {{ db: object, tx?: object, fields: object,
 *           readEvent?: () => Promise<object> }} args a shared config/event read
 * @returns {Promise<{ ok: boolean, errors: string[] }>}
 */
async function checkSessionTrack({ db, tx = null, fields, readEvent }) {
  const track = statedTrack(fields?.track);
  if (track === null) return { ok: true, errors: [] };

  const letters = await readTrackLetters({ db, tx, readEvent });
  if (letters.length === 0) {
    return {
      ok: false,
      errors: [
        `track: this event defines no tracks, so no session can run on track "${track}" — ` +
        'add the track in event settings first, or leave this session with no track',
      ],
    };
  }
  if (!letters.includes(track)) {
    return {
      ok: false,
      errors: [
        `track: "${track}" is not one of this event's tracks (${letters.join(', ')}) — ` +
        'add it in event settings first, or pick one of those',
      ],
    };
  }
  return { ok: true, errors: [] };
}

/** True when a stored session document names a parent. */
function hasParent(data) {
  return typeof data?.parentId === 'string' && data.parentId.trim().length > 0;
}

/**
 * The parent as an editor sees it: the draft revision when there is one,
 * the live document otherwise. A parent that exists only as an unpublished
 * draft is just as real to the person building the schedule as one already
 * live, which is the same reasoning cmsSavePage's path-uniqueness check
 * applies across both revisions.
 */
async function readSession({ db, tx, docId }) {
  const refs = [db.collection(SESSIONS_DRAFTS).doc(docId), db.collection(SESSIONS).doc(docId)];
  const [draft, live] = tx ? await tx.getAll(...refs) : await db.getAll(...refs);
  if (draft.exists) return draft.data();
  if (live.exists) return live.data();
  return null;
}

/**
 * The sessions naming `docId` as their parent, across both revisions, each
 * as the editor sees it: the draft revision when there is one, the live
 * document otherwise (same rule as readSession). A child that exists only
 * as an unpublished draft is a child. A draft that names a different parent
 * is not a child of this session, even when the live document still is.
 * Delete and publish do not use this set alone: a live child stays attached
 * until its draft is published.
 *
 * @returns {Promise<Array<{ id: string, data: object }>>}
 */
async function findChildren({ db, tx, docId }) {
  return (await readChildren({ db, tx, docId })).children;
}

/**
 * findChildren's set, plus the live sessions whose parentId is `docId`
 * (ignoring a draft that moved), from the same live query.
 *
 * @returns {Promise<{ children: Array<{ id: string, data: object }>,
 *                     published: Array<{ id: string, data: object }> }>}
 */
async function readChildren({ db, tx, docId }) {
  const queries = [
    db.collection(SESSIONS).where('parentId', '==', docId),
    db.collection(SESSIONS_DRAFTS).where('parentId', '==', docId),
  ];
  // Live first, drafts second: a draft revision overwrites the live one.
  const snaps = await Promise.all(queries.map((q) => (tx ? tx.get(q) : q.get())));
  const byId = new Map();
  for (const snap of snaps) for (const doc of snap.docs) byId.set(doc.id, doc.data());

  // A draft that changed parent is absent from the draft query above, so the
  // live row would stay attached here. Read those drafts by id and let them
  // replace the live row. The parentId filter below then drops them.
  const covered = new Set(snaps[1].docs.map((doc) => doc.id));
  const uncovered = snaps[0].docs
    .map((doc) => doc.id)
    .filter((id) => id !== docId && !covered.has(id));
  for (let i = 0; i < uncovered.length; i += READ_CHUNK) {
    const ids = uncovered.slice(i, i + READ_CHUNK);
    const refs = ids.map((id) => db.collection(SESSIONS_DRAFTS).doc(id));
    const drafts = tx ? await tx.getAll(...refs) : await db.getAll(...refs);
    drafts.forEach((draft, index) => {
      if (draft.exists) byId.set(ids[index], draft.data());
    });
  }

  const children = [...byId.entries()]
    .filter(([id, data]) => id !== docId && data?.parentId === docId)
    .map(([id, data]) => ({ id, data }));
  const published = snaps[0].docs
    .filter((doc) => doc.id !== docId)
    .map((doc) => ({ id: doc.id, data: doc.data() }));
  return { children, published };
}


/**
 * The line a child may state (brief §4.6).
 *
 * A child session runs inside its parent — a clinic inside a workshop
 * block, a breakout inside a plenary — so it runs on its parent's line.
 * Two answers are therefore correct, and only two: say nothing and inherit,
 * or say the same letter the parent says. Anything else is a session the
 * grid cannot place, because its parent puts it in one column and its own
 * field puts it in another.
 *
 * Absence stays first-class: a child with no track is not missing data, it
 * is a child that inherits, so nothing forces a letter onto it.
 *
 * @param {{ childTrack: unknown, parent: object, parentId: string }} args
 * @returns {string[]} at most one error
 */
function checkChildTrack({ childTrack, parent }) {
  const child = statedTrack(childTrack);
  if (child === null) return [];
  const parentLine = statedTrack(parent?.track);
  if (child === parentLine) return [];
  return [
    `track: ${describeSession(parent)}, which this session is part of, is in ${parentLine === null ? 'no track' : `track ${parentLine}`}. ` +
    `Choose ${parentLine === null ? 'no track' : 'the same track, or none'}.`,
  ];
}

/**
 * The parent reference, checked against what is actually stored. Reads run
 * inside the caller's transaction for the same reason the speaker seam's
 * do: a check in a separate round trip is only advisory, and the write it
 * guards can land after the world it checked has moved.
 *
 * Five refusals, each naming what is wrong:
 *
 *   - the parent does not exist (an orphan);
 *   - the parent is itself a child (depth is one);
 *   - the parent runs on another day (a child inherits its parent's day);
 *   - the child states a different track from its parent (a child runs on
 *     its parent's line — see checkChildTrack);
 *   - this session already has children of its own, so making it a child
 *     would build a cycle — this is the second half of every cycle, and
 *     refusing it is what makes "one level deep" hold across two writes
 *     rather than only within one.
 *
 * @param {{ db: object, tx?: object, docId: string, fields: object,
 *           children?: Array<{ id: string, data: object }>|null }} args
 *   `children` is the already-read child set when the caller has one
 *   (validateSessionStructure reads it once for both child checks); left
 *   out, this reads it itself.
 * @returns {Promise<{ ok: boolean, errors: string[] }>}
 */
async function checkSessionParent({ db, tx = null, docId, fields, children = null }) {
  const parentId = fields?.parentId;
  if (typeof parentId !== 'string' || parentId.trim().length === 0) return { ok: true, errors: [] };
  if (parentId === docId) {
    return { ok: false, errors: [OWN_PARENT] };
  }

  const parent = await readSession({ db, tx, docId: parentId });
  if (!parent) {
    return { ok: false, errors: [PARENT_GONE] };
  }

  const errors = [];
  if (hasParent(parent)) {
    errors.push(`parentId: ${describeSession(parent)} is part of another session. Choose a session that is not part of another one.`);
  }
  if (parent.dayId !== fields.dayId) {
    errors.push(`parentId: ${describeSession(parent)} is on another day. Choose a session on the same day, or change the day of this one.`);
  }
  errors.push(...checkChildTrack({ childTrack: fields.track, parent }));

  const own = children ?? (await findChildren({ db, tx, docId }));
  if (own.length > 0) {
    errors.push(`parentId: ${arePartOf(own)} this session, so this session cannot be part of another one. Move ${own.length === 1 ? 'that session' : 'those sessions'} first.`);
  }
  return { ok: errors.length === 0, errors };
}

/**
 * THE SAME INVARIANTS, READ FROM THE PARENT'S END (design brief §4.6).
 *
 * checkSessionParent judges a child against its parent, which covers every
 * write made from the child's side. The other side was unguarded: editing a
 * PARENT — moving it to another day, putting it on another line — silently
 * broke the same rules for every child attached to it, because nothing
 * re-checked the children the parent was carrying. A workshop block moved
 * to day 3 left its clinics on day 2, still pointing at it: each child
 * document then failed the rule its parent had just changed under it, and
 * nothing in the system would say so until someone next edited a child.
 *
 * So a save that has children validates the children too, and names the
 * count. The operator is told what is attached and what to do about it —
 * move the children or delete them — rather than being handed a schedule
 * that quietly stopped making sense.
 *
 * A child that states no track is not a mismatch: it inherits, so it
 * follows the parent onto its new line by construction.
 *
 * @param {{ db: object, tx?: object, docId: string, fields: object,
 *           children?: Array<{ id: string, data: object }>|null }} args
 * @returns {Promise<{ ok: boolean, errors: string[] }>}
 */
async function checkSessionChildren({ db, tx = null, docId, fields, children = null }) {
  const own = children ?? (await findChildren({ db, tx, docId }));
  if (own.length === 0) return { ok: true, errors: [] };

  const errors = [];
  const offDay = own.filter((child) => child.data?.dayId !== fields?.dayId);
  if (offDay.length > 0) {
    errors.push(`dayId: ${arePartOf(offDay)} this session and on another day. Keep this session on that day, or first take ${offDay.length === 1 ? 'that session' : 'those sessions'} out of it.`);
  }

  const track = statedTrack(fields?.track);
  const offTrack = own.filter((child) => {
    const childTrack = statedTrack(child.data?.track);
    return childTrack !== null && childTrack !== track;
  });
  if (offTrack.length > 0) {
    errors.push(`track: ${arePartOf(offTrack)} this session and in another track. Keep this session in that track, or first clear the track of ${offTrack.length === 1 ? 'that session' : 'those sessions'}.`);
  }
  return { ok: errors.length === 0, errors };
}

/**
 * May this session be deleted? (ADR 0001, decision 4; brief §4.6.)
 *
 * Deleting a parent used to be the one way to build the orphan every other
 * check in this module exists to prevent: deleteBoth removes the live
 * document and its draft, the children keep their `parentId`, and every
 * one of them now points at a session that does not exist. Nothing
 * reconciles it — the children are not touched by the delete, they are
 * still published, and the next reader gets a calling point with no
 * service. The cost lands on whoever notices, not on whoever caused it.
 *
 * Refusing is right rather than cascading. A cascade would delete content
 * the operator never named, from a button that says "delete this session";
 * the children may be the sessions actually worth keeping. So the refusal
 * names them and hands the decision back: re-parent them or delete them,
 * then delete this.
 *
 * A draft that already names another parent does not clear the live link.
 * The published child still points here until that draft is published.
 *
 * MUST RUN INSIDE THE DELETING TRANSACTION. As a pre-check it is only
 * advisory — a child can be created between the check and the batch, which
 * is exactly the window the session-save seam closes on its own writes.
 *
 * @param {{ db: object, tx?: object, docId: string }} args
 * @returns {Promise<{ ok: true } | { ok: false, message: string }>}
 */
async function checkSessionDeletable({ db, tx = null, docId }) {
  const { children: editor, published } = await readChildren({ db, tx, docId });
  const seen = new Set();
  const children = [...editor, ...published].filter(({ id }) => !seen.has(id) && seen.add(id));
  if (children.length === 0) return { ok: true };
  return {
    ok: false,
    message: `${arePartOf(children)} this session. Take ${children.length === 1 ? 'that session' : 'those sessions'} out of it, or delete ${children.length === 1 ? 'it' : 'them'} first.`,
  };
}

async function getAllChunked(db, refs) {
  const snaps = [];
  for (let i = 0; i < refs.length; i += READ_CHUNK) {
    snaps.push(...(await db.getAll(...refs.slice(i, i + READ_CHUNK))));
  }
  return snaps;
}

function parentLink(data) {
  return hasParent(data) ? data.parentId.trim() : '';
}

function structureChanged(liveSnap, draft) {
  if (!liveSnap?.exists) return false;
  const live = liveSnap.data();
  return live.dayId !== draft.dayId
    || statedTrack(live.track) !== statedTrack(draft.track)
    || parentLink(live) !== parentLink(draft);
}

async function sessionsWhereParentIn(db, parentIds) {
  const docs = [];
  for (let i = 0; i < parentIds.length; i += IN_QUERY) {
    const chunk = parentIds.slice(i, i + IN_QUERY);
    const snap = await db.collection(SESSIONS).where('parentId', 'in', chunk).get();
    docs.push(...snap.docs);
  }
  return docs;
}

/** A title inside a refusal. "; " divides the reasons of one answer, so a title may not hold it. */
function oneSegment(title) {
  const text = typeof title === 'string' ? title.trim().replace(/;/g, ',') : '';
  return text || 'Untitled';
}

/** Minutes after midnight as a person reads them: 570 is "9:30 AM". */
function clockWords(minutes) {
  const hour = Math.floor(minutes / 60);
  return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/**
 * A session as a refusal names it: its title, and its start time and room
 * when another session in `others` has the same title.
 */
function sessionName(fields, others) {
  const title = oneSegment(fields?.title);
  if (!others.some((other) => other !== fields && oneSegment(other?.title) === title)) return `“${title}”`;
  return describeSession(fields);
}

/** A session by its title, start time and room: a refusal about one session cannot know who shares its title. */
function describeSession(fields) {
  const name = `“${oneSegment(fields?.title)}”`;
  const start = sessionClockMinutes(fields?.startTime);
  const room = typeof fields?.location === 'string' && fields.location.trim() ? oneSegment(fields.location) : null;
  const details = [start === null ? null : clockWords(start), room].filter(Boolean);
  return details.length > 0 ? `${name} (${details.join(', ')})` : name;
}

/** "“Clinic” (9:30 AM) is part of", or "“Clinic A”, “Clinic B” are part of". */
function arePartOf(children) {
  return `${children.map((child) => describeSession(child.data)).join(', ')} ${children.length === 1 ? 'is' : 'are'} part of`;
}

const OWN_PARENT = 'parentId: a session cannot be part of itself. Choose another session, or none.';
const PARENT_GONE = 'parentId: the session that this one is part of no longer exists. Choose another session, or none.';

function liveChildPublishErrors(parentDraft, childFields, child) {
  const errors = [];
  if (childFields?.dayId !== parentDraft?.dayId) {
    errors.push(`dayId: ${child} is part of this session and is published on another day. Publish its change too, or keep this session on its day.`);
  }
  const parentTrack = statedTrack(parentDraft?.track);
  const childTrack = statedTrack(childFields?.track);
  if (childTrack !== null && childTrack !== parentTrack) {
    errors.push(`track: ${child} is part of this session and is published in another track. Publish its change too, or keep this session in its track.`);
  }
  if (parentLink(parentDraft) !== '') {
    errors.push(`parentId: ${child} is part of this session, so this session cannot be part of another one. Publish the change to ${child} too.`);
  }
  return errors;
}

/**
 * The publish set, checked for children that would go live ahead of their
 * parents (ADR 0001, decision 4; brief §4.6).
 *
 * Publishing is where the draft world and the live world meet, and the
 * parent rules were only ever enforced in the draft world. A child saved
 * against a parent that exists only as a draft is a legitimate draft — that
 * is the point of readSession reading the draft revision. Publishing THAT
 * CHILD ALONE put a live session on the public schedule whose parentId
 * names nothing live: the same orphan a delete would have made, arriving
 * through the one path that had no check at all.
 *
 * Two ways to satisfy it, and the message says both: the parent is already
 * live, or the parent is in this same publish set (its draft goes live in
 * the same run, so the pair lands together). `{ all: true }` — the ordinary
 * "publish everything" — satisfies it by construction.
 *
 * A docId with no draft publishes nothing (publishDocs reports it as
 * `no-draft`), so it neither needs a parent nor counts as one.
 *
 * A later draft may move a child to another parent before that draft is
 * published. The live child still points here. Publishing a day, line, or
 * parent change for this session has to take that live child with it, or
 * include the child draft in the same set. A title-only publish does not.
 *
 * @param {{ db: object, docIds: string[] }} args
 * @returns {Promise<{ ok: boolean, refusals: { name: string, error: string }[] }>} `name` is the session as a person knows it
 */
async function checkSchedulePublishSet({ db, docIds }) {
  const ids = [...new Set((docIds || []).filter((id) => typeof id === 'string' && id.length > 0))];
  if (ids.length === 0) return { ok: true, refusals: [] };

  const draftSnaps = await getAllChunked(db, ids.map((id) => db.collection(SESSIONS_DRAFTS).doc(id)));
  const publishing = new Set();
  const draftById = new Map();
  const parentOf = new Map();
  ids.forEach((id, i) => {
    if (!draftSnaps[i].exists) return;
    const data = draftSnaps[i].data();
    draftById.set(id, data);
    publishing.add(id);
    const parentId = data?.parentId;
    if (typeof parentId === 'string' && parentId.trim().length > 0) parentOf.set(id, parentId);
  });

  const refusals = [];
  const drafts = [...draftById.values()];
  const elsewhere = [...new Set([...parentOf.values()].filter((id) => !publishing.has(id)))];
  if (elsewhere.length > 0) {
    const liveSnaps = await getAllChunked(db, elsewhere.map((id) => db.collection(SESSIONS).doc(id)));
    const unpublished = elsewhere.filter((_, i) => !liveSnaps[i].exists);
    const parentDrafts = await getAllChunked(db, unpublished.map((id) => db.collection(SESSIONS_DRAFTS).doc(id)));
    // Two sessions in one publish can wait for two parents, so each is named.
    const refusalOf = new Map(unpublished.map((id, i) => {
      const parent = parentDrafts[i].exists ? describeSession(parentDrafts[i].data()) : null;
      return [id, parent
        ? `parentId: this session is part of ${parent}, which is not published. Publish ${parent} first, or publish both together.`
        : PARENT_GONE];
    }));
    refusals.push(...[...parentOf.entries()]
      .filter(([, parentId]) => refusalOf.has(parentId))
      .map(([childId, parentId]) => ({
        name: sessionName(draftById.get(childId), drafts),
        error: refusalOf.get(parentId),
      })));
  }

  const parentIds = [...publishing];
  if (parentIds.length > 0) {
    const liveParents = await getAllChunked(
      db,
      parentIds.map((id) => db.collection(SESSIONS).doc(id)),
    );
    const changed = parentIds.filter((id, i) => structureChanged(liveParents[i], draftById.get(id)));
    const changedSet = new Set(changed);
    const kids = changed.length === 0 ? [] : await sessionsWhereParentIn(db, changed);
    const kidFields = kids.map((kid) => (publishing.has(kid.id) ? draftById.get(kid.id) : kid.data()));
    for (const [i, kid] of kids.entries()) {
      const parentId = kid.data()?.parentId;
      if (!changedSet.has(parentId) || kid.id === parentId) continue;
      const draft = draftById.get(kid.id);
      const leaves = publishing.has(kid.id) && parentLink(draft) !== parentId;
      if (leaves) continue;
      const parent = draftById.get(parentId);
      const child = sessionName(kidFields[i], kidFields);
      refusals.push(...liveChildPublishErrors(parent, kidFields[i], child)
        .map((error) => ({ name: sessionName(parent, drafts), error })));
    }
  }

  return { ok: refusals.length === 0, refusals };
}

/**
 * Every half in one call, shape before reads: a malformed payload costs no
 * reads at all, and the checks that do read run together so one save reports
 * everything wrong with it rather than one thing per round trip.
 *
 * @param {{ db: object, tx?: object, docId: string, fields: object }} args
 * @returns {Promise<{ ok: true } | { ok: false, message: string }>}
 */
async function validateSessionStructure({ db, tx = null, docId, fields }) {
  const shape = validateSessionShape(fields, docId);
  if (!shape.ok) return { ok: false, message: shape.errors.join('; ') };

  // Read once, judge from both ends: the child set answers both "can this
  // session become a child" (no, if it is already a parent) and "do the
  // children it carries still hold after this edit".
  const children = await findChildren({ db, tx, docId });
  // The track and the place both read config/event: one read serves both.
  let eventRead = null;
  const readEvent = () => {
    eventRead ??= readEventDoc({ db, tx });
    return eventRead;
  };

  const errors = [];
  for (const check of [
    () => checkSessionTrack({ db, tx, fields, readEvent }),
    () => checkSessionPlace({ db, tx, fields, readEvent }),
    () => checkSessionParent({ db, tx, docId, fields, children }),
    () => checkSessionChildren({ db, tx, docId, fields, children }),
  ]) {
    const verdict = await check();
    errors.push(...verdict.errors);
  }
  if (errors.length > 0) return { ok: false, message: errors.join('; ') };
  return { ok: true };
}

/**
 * A restored version without the speakers, room, track and parent session that
 * were deleted after it was published. A deleted speaker or session cannot be
 * made again under its id, so the checks above would refuse the version for
 * good. Only a restore calls this: in any other save a missing record is a
 * mistake to name.
 *
 * @param {{ db: object, tx: object, fields: object }} args
 * @returns {Promise<{ fields: object, leftOut: { speakers?: number, place?: true, location?: string, track?: true, parent?: true }|null }>}
 *   `leftOut` is what the page tells the person, or null for nothing.
 *   `location` is the organizer's own text, which stays: attendees see it in
 *   place of the room's name (sessionRoom), so it can still name the room
 */
async function dropGoneReferences({ db, tx, fields }) {
  const kept = { ...fields };
  const leftOut = {};

  const speakers = validateSpeakerIdsShape(fields.speakerIds);
  const gone = speakers.ok ? await findMissingSpeakerIds({ db, tx, speakerIds: speakers.speakerIds }) : [];
  if (gone.length > 0) {
    kept.speakerIds = speakers.speakerIds.filter((id) => !gone.includes(id));
    leftOut.speakers = gone.length;
  }

  const event = await readEventDoc({ db, tx });
  const readEvent = async () => event;
  if (!(await checkSessionPlace({ db, tx, fields, readEvent })).ok) {
    kept.placeId = null;
    leftOut.place = true;
    const location = typeof fields.location === 'string' ? fields.location.trim() : '';
    if (location) leftOut.location = location;
  }
  if (!(await checkSessionTrack({ db, tx, fields, readEvent })).ok) {
    kept.track = null;
    leftOut.track = true;
  }
  if (hasParent(fields) && isValidDocId(fields.parentId) && !(await readSession({ db, tx, docId: fields.parentId }))) {
    kept.parentId = null;
    leftOut.parent = true;
  }
  return { fields: kept, leftOut: Object.keys(leftOut).length > 0 ? leftOut : null };
}

/**
 * The session's fields with `recordingUrl` in canonical form.
 *
 * Validation says whether a string MAY be stored; this says what gets
 * stored. Keeping the two apart is what lets validateSessionStructure stay
 * a pure verdict — it is called for its answer, not its output — while the
 * write seam still persists exactly the string the check approved, host
 * lower-cased and every component percent-encoded the way a browser will
 * read it back (shared/urlSafety safeUrlHref).
 *
 * Every other value passes through untouched, including `null` (an editor
 * clearing the field) and an unset key (a merge patch that never mentioned
 * it). A value this returns unchanged is one validateSessionShape has
 * already refused, so nothing unsafe is normalized into looking safe.
 *
 * @param {object} fields the session's fields as they will be stored
 * @returns {object} the same fields, or a copy with a canonical recordingUrl
 */
function normalizeSessionRecordingUrl(fields) {
  const raw = fields?.recordingUrl;
  if (typeof raw !== 'string' || raw.trim() === '') return fields;
  const href = safeUrlHref(raw);
  if (!href || href === raw) return fields;
  return { ...fields, recordingUrl: href };
}

module.exports = {
  validateSessionShape,
  normalizeSessionRecordingUrl,
  checkSessionTrack,
  checkSessionPlace,
  checkSessionParent,
  checkSessionChildren,
  checkSessionDeletable,
  checkSchedulePublishSet,
  oneSegment,
  validateSessionStructure,
  dropGoneReferences,
  internals: {
    SESSIONS,
    SESSIONS_DRAFTS,
    RESERVED_SESSION_IDS,
    findChildren,
    readSession,
    readTrackLetters,
    readPlaceIds,
    statedTrack,
    checkChildTrack,
  },
};
