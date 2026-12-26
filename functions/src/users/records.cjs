'use strict';

/**
 * Attendee administration beyond approve and revoke (issue #185).
 *
 *   updateAttendee  POST { uid, pastAttendance } — staff tier. Writes the
 *                   organizer-owned fields of an account (ORGANIZER_OWNED_FIELDS)
 *                   and nothing else.
 *   deleteAttendee  POST { uid } — staff tier. A guarded delete that takes
 *                   the account out of the directory atomically, then clears
 *                   every other per-account store.
 *
 * ORGANIZER-OWNED FIELDS. `pastAttendance` is the one field of the approved
 * export set that no other process writes: the attendee owns their profile
 * fields (the rules allowlist, SELF_EDITABLE_PROFILE_FIELDS), and the
 * registration and speaker processes own theirs. The rules deny it to every
 * client by omission from `editsOnlySelfProfileFields` — its owner
 * included, to set or to remove — and admins have no client write on
 * `users` at all, so this endpoint is its only writer. It is not on
 * PUBLIC_PROFILE_FIELDS, so it never reaches `users_public`.
 *
 * THE DELETE, in two phases, both inline in the request. No queue and no
 * scheduled retry (CONTRIBUTING.md, "There is exactly one queue"): the
 * admin retries a part-way delete from the page, and every step is
 * idempotent.
 *
 *   1. One transaction reads the account, the admin lists, and the claimed
 *      tickets, and checks the guards on THAT read: not the caller, not an
 *      admin address, not linked to a speaker. The invite acceptance and
 *      deleteSpeaker transactions read the same account document, so a
 *      concurrent link aborts one side instead of racing the guard (seam
 *      #3, speakers/lifecycle.cjs). The commit deletes the account, its
 *      directory profile, and its schedule share, releases its ticket
 *      claims, and writes the audit row — together. After it, the account
 *      is out of the directory.
 *   2. The sweep deletes the sign-in, the saved sessions (lowering each
 *      session's count), the private notes, the profile photo files, the
 *      change requests the account sent with their rate-limit window, the
 *      session pitches it sent with theirs, and its active attendee feed
 *      posts and the feed reports it sent. The pitch rate-limit row is
 *      replaced by a fence first, which the pitch transaction refuses on.
 *      These can outgrow one transaction's 500-write ceiling, which would
 *      strand an account that could never be deleted, so they run after
 *      the commit, each step on its own. The sweep also releases any ticket
 *      claim made after the commit: a deleted sign-in's ID token stays
 *      valid for up to an hour, and claimTicket needs no account document
 *      (a new sign-up may verify an order before its account exists).
 *
 * A call for an account whose document is already gone takes the RESUME
 * path: it re-checks the guards against the sign-in if one remains, writes
 * its own audit row first, and runs the sweep again. When nothing of the
 * account remains, it writes nothing and answers 200 with nothing removed,
 * the same success as the press that did the delete (#1790).
 *
 * Approve and revoke (approval.cjs) are not touched.
 */

const { requireAdmin, listedOnTeam } = require('../core/auth.cjs');
const {
  sendError, badRequest, notFound, methodNotAllowed, internal,
} = require('../core/errors.cjs');
const { ConfirmationConflict } = require('../core/confirmation.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const {
  requireSeenStatus,
  internals: { readUid },
} = require('./approval.cjs');
const { waitingGrantRefs } = require('../cms/representativeGrants.cjs');
const {
  internals: { rateLimitIdFor: pitchRateLimitIdFor, ACCOUNT_FENCE_FIELD: pitchFenceField },
} = require('../sessions/pitches.cjs');

const USERS = 'users';
const ADMIN_LOGS = 'admin_logs';

/**
 * The account fields an organizer owns and the attendee cannot change. The
 * rules deny each of them to the owner by leaving it off the self-edit
 * allowlist; tests/firestore.rules.test.js pins that for every name here.
 */
const ORGANIZER_OWNED_FIELDS = Object.freeze(['pastAttendance']);

/** Limits on the past attendance list. */
const MAX_PAST_ATTENDANCE = 20;
const MAX_EDITION_LENGTH = 40;
// eslint-disable-next-line no-control-regex -- the point is to find control characters
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Every per-account store an attendee delete clears besides `users/{uid}`
 * itself, in the order the delete runs them. ONE list: the transaction, the
 * sweep, the resume check, the write budget, and the `removed` counts all
 * read it, so a store added later is added HERE and nowhere else.
 *
 *   phase 'directory' — cleared in the transaction that deletes the account,
 *                       so the person leaves the directory in one commit.
 *   phase 'sweep'     — cleared after that commit, idempotently, and again
 *                       on a resumed delete.
 *
 *   A 'claim' store is released in the transaction AND by every sweep, so
 *   a claim the deleted session makes after the commit does not stay on
 *   the record; a resumed delete that finds one does not answer 404.
 *
 *   kind 'doc'        — the document `{collection}/{uid}`, or
 *                       `{collection}/{idOf(uid)}` when the store keys it
 *                       by a hash of the uid. With `fence`, the document is
 *                       replaced by `{ [fence]: deletedAt }` instead of
 *                       deleted, and a fence alone is not account data.
 *   kind 'owned'      — every `{collection}` document whose `{field}` is the
 *                       uid. The documents are deleted.
 *   kind 'activeOwned' — every `{collection}` document whose `{field}` is the
 *                       uid and whose `{stateField}` is `{activeState}`. Each
 *                       page is read again in a transaction and a row is
 *                       deleted only if it still matches both, so a row
 *                       another writer changed after the page was read (a
 *                       moderation tombstone, which has no owner field) is
 *                       left as it is.
 *   kind 'claim'      — every `{collection}` document whose `{field}` is the
 *                       uid. The document stays; the claim fields are set
 *                       to null, the shape ticketing/sync.cjs creates.
 *   kind 'counted'    — `users/{uid}/{subcollection}`, each member lowering
 *                       `{counter}/{memberId}.count` (never below 0).
 *   kind 'subcollection' — `users/{uid}/{subcollection}`.
 *   kind 'files'      — Storage objects under `{prefix}/{uid}/`.
 *
 * `key` names the store's count in the response's `removed`.
 */
const PER_ACCOUNT_STORES = Object.freeze([
  { phase: 'directory', kind: 'doc', collection: 'users_public' },
  { phase: 'directory', kind: 'doc', collection: 'schedule_shares' },
  // Directory, not sweep: the calendar address stops with the account.
  { phase: 'directory', kind: 'doc', collection: 'calendar_addresses' },
  // Organization representative access (issue #334). Directory, not sweep:
  // the account stops being a representative in the same commit that
  // deletes it, so no edit lands between the two.
  { phase: 'directory', kind: 'doc', collection: 'organization_representatives' },
  {
    phase: 'directory',
    kind: 'claim',
    collection: 'tickets',
    field: 'claimedByUid',
    clear: ['claimedByUid', 'claimedAt'],
    key: 'tickets',
  },
  { phase: 'sweep', kind: 'counted', subcollection: 'bookmarks', counter: 'sessionBookmarks', key: 'bookmarks' },
  { phase: 'sweep', kind: 'subcollection', subcollection: 'sessionNotes', key: 'notes' },
  { phase: 'sweep', kind: 'subcollection', subcollection: 'notifications', key: 'notifications' },
  { phase: 'sweep', kind: 'files', prefix: 'profile-photos', key: 'photos' },
  { phase: 'sweep', kind: 'doc', collection: 'profile_photo_uploads', key: 'photoUploads' },
  { phase: 'sweep', kind: 'doc', collection: 'ticket_access_grants', key: 'ticketResourceGrants' },
  // The change requests the account sent (issue #188) and its rate-limit
  // window. A request is free text, so it must not outlive the identity it
  // was stored against. Sweep, not directory: the account can hold more
  // requests than one transaction can delete. The store reads users/{uid} in
  // its transaction, so none lands after the account document goes.
  { phase: 'sweep', kind: 'owned', collection: 'change_requests', field: 'uid', key: 'changeRequests' },
  // Each screenshot record may carry 768 KiB of image data.
  { phase: 'sweep', kind: 'owned', collection: 'request_screenshots', field: 'uid', key: 'requestScreenshots', pageSize: 8 },
  { phase: 'sweep', kind: 'doc', collection: 'change_request_rate_limits', key: 'changeRequestLimits' },
  // A representative's edit waiting for review names its sender (issue
  // #334). The edit transaction reads the grant, which the directory phase
  // deletes, so none lands after it.
  {
    phase: 'sweep', kind: 'owned', collection: 'organization_edit_requests', field: 'submittedByUid',
    key: 'organizationEdits',
  },
  // Registration answers (ADR 0008 §4), which hold diet and access needs.
  // saveTicketAnswers checks the ticket's claim in its transaction, and the
  // directory phase clears that claim, so no answer lands after this sweep.
  { phase: 'sweep', kind: 'owned', collection: 'ticket_answers', field: 'uid', key: 'registrationAnswers' },
  // The pitch rate-limit window and the session pitches the account sent.
  // A pitch holds the address and free text, so it goes with the account.
  // A pitch needs no account document, and its revocation check cannot see
  // a delete that lands after it. So the window is replaced by a fence that
  // the pitch transaction reads and refuses on, BEFORE the pitches are
  // swept: a pitch that commits first is swept, one that reads after it is
  // refused. The fence stays; it holds no data of the person.
  {
    phase: 'sweep', kind: 'doc', collection: 'session_pitch_rate_limits', idOf: pitchRateLimitIdFor,
    fence: pitchFenceField, key: 'sessionPitchLimits',
  },
  { phase: 'sweep', kind: 'owned', collection: 'session_pitches', field: 'uid', key: 'sessionPitches' },
  // The attendee feed (issue #506, social/feed.cjs). The account's active
  // posts and replies go; a removed post is a tombstone with no author and
  // no text, so it is not account data and stays, and other authors'
  // replies stay. A staff removal can tombstone a row after this sweep read
  // its page, so each row is checked again in the transaction that deletes
  // it. The reports the account sent and its post rate-limit window go too.
  // A post or report reads users/{uid} in its transaction, and the directory
  // phase deletes that document first, so neither lands after this sweep.
  {
    phase: 'sweep', kind: 'activeOwned', collection: 'social_posts', field: 'authorUid',
    stateField: 'state', activeState: 'active', key: 'socialPosts',
  },
  { phase: 'sweep', kind: 'owned', collection: 'social_reports', field: 'reporterUid', key: 'socialReports' },
  { phase: 'sweep', kind: 'doc', collection: 'social_post_rate_limits', key: 'socialPostLimits' },
  // Custom badge removal decisions (ADR 0011 section 4): kept until the
  // account is deleted, then deleted with it. A removal or reversal reads
  // users/{uid} in its transaction, so none lands after the account goes.
  { phase: 'sweep', kind: 'doc', collection: 'custom_badge_blocks', key: 'customBadgeBlocks' },
  { phase: 'sweep', kind: 'owned', collection: 'custom_badge_decisions', field: 'uid', key: 'customBadgeDecisions' },
  // Custom badge reports (ADR 0011 section 6, admin/customBadgeReports.cjs):
  // the reports the account sent and the reports about its badges, and its
  // report rate-limit window. A report reads users/{reporter} and
  // users_public/{target} in its transaction, and the directory phase
  // deletes both first, so none lands after this sweep.
  {
    phase: 'sweep', kind: 'owned', collection: 'custom_badge_reports', field: 'reporterUid',
    key: 'customBadgeReportsSent',
  },
  {
    phase: 'sweep', kind: 'owned', collection: 'custom_badge_reports', field: 'targetUid',
    key: 'customBadgeReportsReceived',
  },
  { phase: 'sweep', kind: 'doc', collection: 'custom_badge_report_rate_limits', key: 'customBadgeReportLimits' },
]);

/** The id of a 'doc' store's document for the account. */
function docIdOf(store, uid) {
  return store.idOf ? store.idOf(uid) : uid;
}

/** Firestore's per-transaction write ceiling. */
const MAX_TRANSACTION_WRITES = 500;
/**
 * Sweep page sizes: a counted member costs two writes, a note one. Every
 * sweep reads one page, clears it, and reads again until a page comes back
 * empty, because the owner can create notes and photo files without limit
 * and one read of all of them could exhaust the function's memory.
 */
const COUNTED_CHUNK = 200;
const SUBCOLLECTION_CHUNK = 400;
const FILES_CHUNK = 500;
const CLAIMS_CHUNK = 400;
const OWNED_CHUNK = 400;
const ACTIVE_OWNED_CHUNK = 400;

const DIRECTORY_STORES = PER_ACCOUNT_STORES.filter((store) => store.phase === 'directory');
/**
 * What every sweep clears: the sweep stores, and the claims and directory
 * documents again. A directory document that outlived users/{uid} (another
 * writer removed the account alone) is then found and removed by the next
 * delete, not reported as gone (#2136).
 */
const SWEEP_STORES = PER_ACCOUNT_STORES.filter((store) => store.phase === 'sweep' || store.phase === 'directory');

/**
 * The writes phase 1 spends before any claim: the account, the audit row,
 * a waiting grant for each of its two addresses (the profile's and the
 * sign-in's), and one per directory document. What is left is the claim
 * budget.
 */
const FIXED_DIRECTORY_WRITES = 4 + DIRECTORY_STORES.filter((store) => store.kind === 'doc').length;
const MAX_RELEASED_CLAIMS = MAX_TRANSACTION_WRITES - FIXED_DIRECTORY_WRITES;

const DELETE_INCOMPLETE_MESSAGE =
  'The account is out of the directory. Some of its data could not be cleared. Try again.';

const REFUSALS = Object.freeze({
  self: { status: 409, code: 'own-account', message: 'You cannot delete your own account.' },
  admin: {
    status: 409,
    code: 'admin-account',
    message: 'This account has admin access. An operator must remove that access before the account can be deleted.',
  },
  speaker: {
    status: 409,
    code: 'speaker-linked',
    message: 'This account is linked to a speaker. Delete the speaker record first.',
  },
});

// ------------------------------------------------------------ updateAttendee

/**
 * Validate an updateAttendee body. Every problem is named, in the
 * `field: reason` form the admin client splits (adminApi.js fieldErrorsOf).
 *
 * @param {unknown} body
 * @returns {{ ok: true, uid: string, pastAttendance: string[] } | { ok: false, errors: string[] }}
 */
function readUpdateRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, errors: ['body: must be a JSON object with uid and pastAttendance.'] };
  }
  const errors = [];
  for (const key of Object.keys(body)) {
    if (key === 'uid' || ORGANIZER_OWNED_FIELDS.includes(key)) continue;
    errors.push(`${String(key).slice(0, 60)}: cannot be set here. Only pastAttendance is an organizer field.`);
  }
  const uid = readUid(body.uid);
  if (!uid) errors.push('uid: is required.');

  const pastAttendance = [];
  const raw = body.pastAttendance;
  if (!Array.isArray(raw)) {
    errors.push('pastAttendance: must be a list of editions.');
  } else if (raw.length > MAX_PAST_ATTENDANCE) {
    errors.push(`pastAttendance: at most ${MAX_PAST_ATTENDANCE} editions.`);
  } else {
    const seen = new Set();
    for (const entry of raw) {
      if (typeof entry !== 'string') {
        errors.push('pastAttendance: every edition must be text.');
        break;
      }
      const text = entry.trim();
      if (text.length === 0) {
        errors.push('pastAttendance: an edition cannot be blank.');
        break;
      }
      if (CONTROL_CHARACTERS.test(text)) {
        errors.push('pastAttendance: an edition cannot contain a line break, a tab, or another control character.');
        break;
      }
      if ([...text].length > MAX_EDITION_LENGTH) {
        errors.push(`pastAttendance: "${text.slice(0, MAX_EDITION_LENGTH)}…" is longer than ${MAX_EDITION_LENGTH} characters.`);
        break;
      }
      const folded = text.toLowerCase();
      if (seen.has(folded)) {
        errors.push(`pastAttendance: "${text}" is listed twice.`);
        break;
      }
      seen.add(folded);
      pastAttendance.push(text);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, uid, pastAttendance };
}

/**
 * Merge the organizer fields into the account, in a transaction that reads
 * it first so a missing account is a 404 and never a created one.
 *
 * @param {{ db: object, uid: string, pastAttendance: string[], now?: () => Date }} args
 * @returns {Promise<{ ok: true } | { ok: false }>}
 */
async function applyUpdateAttendee({ db, uid, pastAttendance, now = () => new Date() }) {
  const ref = db.collection(USERS).doc(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false };
    tx.set(ref, { pastAttendance, updatedAt: now() }, { merge: true });
    return { ok: true };
  });
}

/**
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           now?: () => Date, log?: object }} deps
 */
function createUpdateAttendeeHandler({ db, auth, getConfig, now = () => new Date(), log = console }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!verdict.ok) return sendError(res, verdict.status, verdict.code, verdict.message);

    const request = readUpdateRequest(req.body);
    if (!request.ok) return badRequest(res, request.errors.join('; '));
    const { uid, pastAttendance } = request;

    let result;
    try {
      result = await applyUpdateAttendee({ db, uid, pastAttendance, now });
    } catch (err) {
      log.error('updateAttendee failed', err);
      return internal(res, 'The record could not be saved. Try again.');
    }
    if (!result.ok) return notFound(res, 'No such account.');

    // Best effort, the same contract as approveUser.
    await logAdminAction({ db, action: 'updateAttendee', docPath: `${USERS}/${uid}`, actor: verdict, now, log });

    res.status(200).json({ ok: true, uid, pastAttendance });
  };
}

// ------------------------------------------------------------ deleteAttendee

/** @param {unknown} value @returns {string} lowercased address or '' */
function normalizedEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * True when `code` is Firebase Auth's "no such user". firebase-admin 14
 * dropped the public `errorInfo` field, so `code` is the only place to read.
 */
function isUserNotFound(err) {
  return err?.code === 'auth/user-not-found';
}

/**
 * The sign-in, if one remains.
 *
 * @param {{ auth: object, uid: string }} args
 * @returns {Promise<{ exists: boolean, email: string }>}
 */
async function readSignIn({ auth, uid }) {
  try {
    const record = await auth.getUser(uid);
    return { exists: true, email: normalizedEmail(record?.email) };
  } catch (err) {
    if (isUserNotFound(err)) return { exists: false, email: '' };
    throw err;
  }
}

/**
 * Whether either address is on either admin list of `bootstrap` or is a viewer. A staff
 * grant whose end time has passed still counts (issue #331): the address
 * is still on the list, and only an operator takes it off.
 */
function holdsAdminAccess(bootstrap, emails) {
  return emails.some((email) => email && listedOnTeam(bootstrap, email));
}

/** Why an account is not deleted: the person runs the site or is a speaker. Null for an attendee. */
function refusalFor({ bootstrap, user, signInEmail = '' }) {
  if (holdsAdminAccess(bootstrap, [normalizedEmail(user.email), signInEmail])) return REFUSALS.admin;
  const linked = typeof user.speakerId === 'string' ? user.speakerId.length > 0 : user.speakerId != null;
  return linked ? REFUSALS.speaker : null;
}

/**
 * Phase 1: the guarded, atomic removal from the directory.
 *
 * @param {{ db: object, uid: string, signInEmail: string,
 *           actor: { uid: string, email: string }, now: () => Date }} args
 * @returns {Promise<{ outcome: 'deleted', released: Record<string, number> } |
 *                   { outcome: 'absent' } |
 *                   { outcome: 'refused', refusal: { status: number, code: string, message: string } }>}
 */
async function removeFromDirectory({ db, uid, signInEmail, seen, actor, now }) {
  const userRef = db.collection(USERS).doc(uid);
  const bootstrapRef = db.collection('config').doc('bootstrap');

  return db.runTransaction(async (tx) => {
    // Every read first, as Firestore requires.
    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) return { outcome: 'absent' };
    // What a stale view could get wrong is read again here, inside the
    // transaction, and refused below: admin access, a speaker link, the
    // claims, and the registration status the screen showed (#2265).
    const bootstrapSnap = await tx.get(bootstrapRef);
    const claims = [];
    for (const store of DIRECTORY_STORES) {
      if (store.kind !== 'claim') continue;
      const snap = await tx.get(db.collection(store.collection).where(store.field, '==', uid));
      claims.push({ store, docs: snap.docs });
    }

    const user = userSnap.data() || {};
    const bootstrap = bootstrapSnap.exists ? bootstrapSnap.data() : null;
    const refusal = refusalFor({ bootstrap, user, signInEmail });
    if (refusal) return { outcome: 'refused', refusal };
    requireSeenStatus(seen, user);
    const claimCount = claims.reduce((sum, { docs }) => sum + docs.length, 0);
    if (claimCount > MAX_RELEASED_CLAIMS) {
      return {
        outcome: 'refused',
        refusal: {
          status: 409,
          code: 'too-many-claims',
          message: `This account holds ${claimCount} claimed tickets. One delete can release at most ${MAX_RELEASED_CLAIMS}.`,
        },
      };
    }

    const at = now();
    const released = {};
    for (const { store, docs } of claims) {
      const cleared = Object.fromEntries(store.clear.map((field) => [field, null]));
      for (const doc of docs) tx.set(doc.ref, { ...cleared, updatedAt: at }, { merge: true });
      released[store.key] = docs.length;
    }
    for (const store of DIRECTORY_STORES) {
      if (store.kind === 'doc') tx.delete(db.collection(store.collection).doc(docIdOf(store, uid)));
    }
    // Organization access that waits for this person's sign-in (issue #1780).
    // In this commit: after it, nothing on the site holds the address.
    for (const ref of waitingGrantRefs(db, [normalizedEmail(user.email), signInEmail])) tx.delete(ref);
    tx.delete(userRef);
    tx.set(db.collection(ADMIN_LOGS).doc(), {
      action: 'deleteAttendee',
      docPath: `${USERS}/${uid}`,
      uid: actor.uid,
      email: actor.email,
      at,
    });
    return { outcome: 'deleted', released };
  });
}

/** One page of `users/{uid}/{name}`, in document id order. */
async function pageOfMembers(db, uid, name, size) {
  const snap = await db.collection(`${USERS}/${uid}/${name}`).orderBy('__name__').limit(size).get();
  return snap.docs;
}

/** One page of the Storage objects under `{prefix}/{uid}/`. */
async function pageOfFiles(bucket, prefix, uid, size) {
  const [files] = await bucket.getFiles({ prefix: `${prefix}/${uid}/`, maxResults: size, autoPaginate: false });
  return Array.isArray(files) ? files : [];
}

/**
 * Remove a counted membership subcollection a page at a time, one
 * transaction per page: it reads each member and its counter, deletes the
 * member, and lowers the count only when the member was still there — so a
 * retried page never lowers a count twice.
 */
async function sweepCounted({ db, uid, store, now }) {
  let removed = 0;
  for (;;) {
    const page = await pageOfMembers(db, uid, store.subcollection, COUNTED_CHUNK);
    if (page.length === 0) return removed;
    removed += await db.runTransaction(async (tx) => {
      const memberRefs = page.map((member) => member.ref);
      const counterRefs = page.map((member) => db.collection(store.counter).doc(member.id));
      const memberSnaps = await tx.getAll(...memberRefs);
      const counterSnaps = await tx.getAll(...counterRefs);
      const at = now();
      let count = 0;
      memberSnaps.forEach((memberSnap, index) => {
        if (!memberSnap.exists) return;
        count += 1;
        tx.delete(memberRefs[index]);
        const counterSnap = counterSnaps[index];
        if (!counterSnap.exists) return;
        const stored = counterSnap.data()?.count;
        const current = typeof stored === 'number' && Number.isFinite(stored) ? stored : 0;
        tx.set(counterRefs[index], { count: Math.max(0, current - 1), updatedAt: at }, { merge: true });
      });
      return count;
    });
  }
}

/** Delete a plain subcollection a page at a time, one batch per page. */
async function sweepSubcollection({ db, uid, store }) {
  let removed = 0;
  for (;;) {
    const page = await pageOfMembers(db, uid, store.subcollection, SUBCOLLECTION_CHUNK);
    if (page.length === 0) return removed;
    const batch = db.batch();
    for (const member of page) batch.delete(member.ref);
    await batch.commit();
    removed += page.length;
  }
}

/** Delete the Storage objects under the store's prefix, a page at a time. */
async function sweepFiles({ getBucket, uid, store }) {
  const bucket = getBucket();
  let removed = 0;
  for (;;) {
    const files = await pageOfFiles(bucket, store.prefix, uid, FILES_CHUNK);
    if (files.length === 0) return removed;
    for (const file of files) await file.delete({ ignoreNotFound: true });
    removed += files.length;
  }
}

/** The claims a store holds on the account, as a query. */
function claimsOn(db, uid, store) {
  return db.collection(store.collection).where(store.field, '==', uid);
}

/**
 * Release a claim store's claims on the account, a page at a time, one
 * transaction per page. The documents stay; the claim fields go to null.
 */
async function sweepClaims({ db, uid, store, now }) {
  const cleared = Object.fromEntries(store.clear.map((field) => [field, null]));
  let released = 0;
  for (;;) {
    const count = await db.runTransaction(async (tx) => {
      const snap = await tx.get(claimsOn(db, uid, store).limit(CLAIMS_CHUNK));
      const at = now();
      for (const doc of snap.docs) tx.set(doc.ref, { ...cleared, updatedAt: at }, { merge: true });
      return snap.docs.length;
    });
    if (count === 0) return released;
    released += count;
  }
}

/** The documents a store holds by the account's uid in a field, as a query. */
function ownedBy(db, uid, store) {
  return db.collection(store.collection).where(store.field, '==', uid);
}

/** Delete an owned store's documents, a page at a time, one batch per page. */
async function sweepOwned({ db, uid, store }) {
  let removed = 0;
  for (;;) {
    const page = (await ownedBy(db, uid, store).limit(store.pageSize ?? OWNED_CHUNK).get()).docs;
    if (page.length === 0) return removed;
    const batch = db.batch();
    for (const doc of page) batch.delete(doc.ref);
    await batch.commit();
    removed += page.length;
  }
}

/** The documents an 'activeOwned' store holds by the account in the active state, as a query. */
function activeOwnedBy(db, uid, store) {
  return ownedBy(db, uid, store).where(store.stateField, '==', store.activeState);
}

/**
 * Delete an 'activeOwned' store's documents, a page at a time. The page
 * query only finds candidates: one transaction per page reads each row
 * again and deletes it only while it still has the owner and the active
 * state. A row that changed in between no longer matches the query either,
 * so the loop still ends.
 */
async function sweepActiveOwned({ db, uid, store }) {
  let removed = 0;
  for (;;) {
    const page = (await activeOwnedBy(db, uid, store).limit(ACTIVE_OWNED_CHUNK).get()).docs;
    if (page.length === 0) return removed;
    removed += await db.runTransaction(async (tx) => {
      const refs = page.map((doc) => doc.ref);
      const snaps = await tx.getAll(...refs);
      let count = 0;
      snaps.forEach((snap, index) => {
        const data = snap.exists ? snap.data() : null;
        if (data?.[store.field] !== uid || data?.[store.stateField] !== store.activeState) return;
        tx.delete(refs[index]);
        count += 1;
      });
      return count;
    });
  }
}

/** Whether a 'doc' store's snapshot holds account data, not only a fence. */
function holdsAccountData(store, snap) {
  return snap.exists && !(store.fence && snap.data()?.[store.fence]);
}

/**
 * Delete the store's document for the account, counting it when it was
 * there. A fenced store writes its fence even when no document is there:
 * a first request already in flight must still meet it.
 */
async function sweepDoc({ db, uid, store, now }) {
  const ref = db.collection(store.collection).doc(docIdOf(store, uid));
  const snap = await ref.get();
  const held = holdsAccountData(store, snap);
  if (store.fence) {
    if (held || !snap.exists) await ref.set({ [store.fence]: now() });
  } else if (held) {
    await ref.delete();
  }
  return held ? 1 : 0;
}

const SWEEPERS = Object.freeze({
  claim: sweepClaims,
  counted: sweepCounted,
  subcollection: sweepSubcollection,
  files: sweepFiles,
  owned: sweepOwned,
  activeOwned: sweepActiveOwned,
  doc: sweepDoc,
});

/** Whether a sweep store still holds anything for the account. */
async function holdsAnything({ db, getBucket, uid, store }) {
  if (store.kind === 'claim') return !(await claimsOn(db, uid, store).limit(1).get()).empty;
  if (store.kind === 'files') return (await pageOfFiles(getBucket(), store.prefix, uid, 1)).length > 0;
  if (store.kind === 'owned') return !(await ownedBy(db, uid, store).limit(1).get()).empty;
  if (store.kind === 'activeOwned') return !(await activeOwnedBy(db, uid, store).limit(1).get()).empty;
  if (store.kind === 'doc') return holdsAccountData(store, await db.collection(store.collection).doc(docIdOf(store, uid)).get());
  return (await pageOfMembers(db, uid, store.subcollection, 1)).length > 0;
}

/**
 * Phase 2: every step on its own, every step idempotent. A failed step does
 * not stop the next one; the caller reports the delete incomplete and the
 * admin's retry takes the resume path.
 *
 * @returns {Promise<{ removed: Record<string, number>, failed: string[] }>}
 */
async function sweepAccount({ db, auth, getBucket, uid, now, log }) {
  const failed = [];

  try {
    await auth.deleteUser(uid);
  } catch (err) {
    if (!isUserNotFound(err)) {
      failed.push('sign-in');
      log.error('deleteAttendee: the sign-in could not be deleted', err);
    }
  }

  const stores = await clearAccountStores({ db, getBucket, uid, now, log });
  return { removed: stores.removed, failed: [...failed, ...stores.failed] };
}

/**
 * Release the account's ticket claims and clear every sweep store, a page
 * at a time. Each store is tried even when an earlier one fails. Used by
 * deleteAttendee and by the auth onDelete trigger, so an account removed
 * straight from Firebase Auth is cleared the same way. Idempotent.
 *
 * @returns {Promise<{ removed: Record<string, number>, failed: string[] }>}
 */
async function clearAccountStores({ db, getBucket, uid, now, log }) {
  const removed = {};
  const failed = [];
  for (const store of SWEEP_STORES) {
    const sweep = SWEEPERS[store.kind];
    if (!sweep) throw new TypeError(`deleteAttendee: no sweep for store kind "${store.kind}"`);
    // A directory document has no key: phase 1 removes it uncounted, so a
    // sweep that finds one removes it uncounted too.
    const name = store.key ?? store.collection;
    try {
      const count = await sweep({ db, getBucket, uid, store, now });
      if (store.key) removed[store.key] = count;
    } catch (err) {
      if (store.key) removed[store.key] = 0;
      failed.push(name);
      log.error(`deleteAttendee: the ${name} could not be cleared`, err);
    }
  }
  return { removed, failed };
}

/**
 * Whether anything of an account whose document is gone remains. A store
 * that cannot be checked counts as remaining: the resume path then runs,
 * and a sweep that still fails says so.
 */
async function anythingRemains({ db, getBucket, uid, signIn, log }) {
  if (signIn.exists) return true;
  for (const store of SWEEP_STORES) {
    try {
      if (await holdsAnything({ db, getBucket, uid, store })) return true;
    } catch (err) {
      log.error(`deleteAttendee: the ${store.key ?? store.collection} could not be checked`, err);
      return true;
    }
  }
  return false;
}

/** The `removed` counts, zero for a store this call did not touch. */
function removedCounts(...parts) {
  const out = {};
  for (const store of PER_ACCOUNT_STORES) if (store.key) out[store.key] = 0;
  for (const part of parts) {
    // A claim store counts twice: the transaction and the sweep.
    for (const [key, value] of Object.entries(part || {})) out[key] = (out[key] ?? 0) + value;
  }
  return out;
}

/**
 * @param {{ db: object, auth: object, getConfig: () => Promise<object>,
 *           getBucket: () => object, now?: () => Date, log?: object }} deps
 */
function createDeleteAttendeeHandler({
  db, auth, getConfig, getBucket, now = () => new Date(), log = console,
}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

    const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!verdict.ok) return sendError(res, verdict.status, verdict.code, verdict.message);

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return badRequest(res, 'body: must be a JSON object with uid.');
    }
    const extra = Object.keys(body).filter((key) => key !== 'uid' && key !== 'expected');
    if (extra.length > 0) {
      return badRequest(res, extra.map((key) => `${String(key).slice(0, 60)}: is not accepted. Send uid and expected only.`).join('; '));
    }
    const uid = readUid(body.uid);
    if (!uid) return badRequest(res, 'uid: is required.');

    const refuse = ({ status, code, message }) => sendError(res, status, code, message);
    if (uid === verdict.uid) return refuse(REFUSALS.self);

    let signIn;
    try {
      signIn = await readSignIn({ auth, uid });
    } catch (err) {
      log.error('deleteAttendee: the sign-in could not be read', err);
      return internal(res, 'The account could not be checked. Try again.');
    }
    if (signIn.exists && signIn.email && signIn.email === verdict.email) return refuse(REFUSALS.self);

    let phase1;
    try {
      phase1 = await removeFromDirectory({ db, uid, signInEmail: signIn.email, seen: body.expected, actor: verdict, now });
    } catch (err) {
      if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message);
      log.error('deleteAttendee: the account could not be removed', err);
      return internal(res, 'The account could not be deleted. Nothing was removed. Try again.');
    }
    if (phase1.outcome === 'refused') return refuse(phase1.refusal);

    if (phase1.outcome === 'absent') {
      // Resume. The account document is gone (an earlier delete got this
      // far), so the guards run against the sign-in, if one remains.
      if (signIn.exists) {
        let bootstrap;
        try {
          const snap = await db.collection('config').doc('bootstrap').get();
          bootstrap = snap.exists ? snap.data() : null;
        } catch (err) {
          log.error('deleteAttendee: config/bootstrap could not be read', err);
          return internal(res, 'The account could not be checked. Try again.');
        }
        if (holdsAdminAccess(bootstrap, [signIn.email])) return refuse(REFUSALS.admin);
      }
      // Nothing remains: an earlier press, here or in another tab, already
      // deleted it. The goal holds, so this press gets the same success.
      if (!(await anythingRemains({ db, getBucket, uid, signIn, log }))) {
        return res.status(200).json({ ok: true, uid, removed: removedCounts() });
      }
      // The resumed delete records itself BEFORE it removes anything.
      try {
        await db.collection(ADMIN_LOGS).doc().set({
          action: 'deleteAttendee',
          docPath: `${USERS}/${uid}`,
          uid: verdict.uid,
          email: verdict.email,
          at: now(),
          details: { resumed: true },
        });
      } catch (err) {
        log.error('deleteAttendee: the resumed delete could not be recorded; nothing was removed', err);
        return internal(res, 'The delete could not be recorded, so nothing was removed. Try again.');
      }
    }

    const { removed, failed } = await sweepAccount({ db, auth, getBucket, uid, now, log });
    if (failed.length > 0) {
      log.error(`deleteAttendee: incomplete; failed steps: ${failed.join(', ')}`);
      return sendError(res, 500, 'delete-incomplete', DELETE_INCOMPLETE_MESSAGE);
    }

    res.status(200).json({
      ok: true,
      uid,
      removed: removedCounts(phase1.outcome === 'deleted' ? phase1.released : {}, removed),
    });
  };
}

/** Deployable exports: updateAttendee, deleteAttendee. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const { withEventCors } = require('../core/http.cjs');

  const buildAdminDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getEventConfig } = require('../core/config.cjs');
    const { getBucket } = require('../core/storage.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }), getBucket: () => getBucket() };
  };

  return {
    updateAttendee: onRequest({ region }, withEventCors(async (req, res) => {
      await createUpdateAttendeeHandler(buildAdminDeps())(req, res);
    })),
    // The sweep can outlast the 60 second default on a large account, and a
    // gateway timeout answers the admin with nothing. The page keeps a
    // retry for any failure that may come after the directory commit.
    deleteAttendee: onRequest({ region, timeoutSeconds: 540 }, withEventCors(async (req, res) => {
      await createDeleteAttendeeHandler(buildAdminDeps())(req, res);
    })),
  };
}

module.exports = {
  ORGANIZER_OWNED_FIELDS,
  PER_ACCOUNT_STORES,
  clearAccountStores,
  refusalFor,
  createUpdateAttendeeHandler,
  createDeleteAttendeeHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    readUpdateRequest,
    removeFromDirectory,
    sweepAccount,
    MAX_RELEASED_CLAIMS,
    MAX_PAST_ATTENDANCE,
    MAX_EDITION_LENGTH,
    DELETE_INCOMPLETE_MESSAGE,
  },
};
