'use strict';

const { mergeOpenedFields, EditConflict } = require('../core/confirmation.cjs');

/**
 * Admin CRUD over the canonical `speakers/{speakerId}` store
 * (ADR 0001, decision 8; issue #20).
 *
 *   createSpeaker  admin POST — a new canonical record; 409 if the id or
 *                  the slug is taken
 *   updateSpeaker  admin POST — a partial merge onto an existing record
 *
 * Deletion is ./lifecycle.cjs (`deleteSpeaker`), because it is not a write
 * to one document: it is the atomic unlink of every reference to it.
 *
 * `speakers` is NOT part of the two-revision publish model (§8.4). A
 * speaker is not site copy with a draft and a live revision; it is one
 * record with a pipeline `status`, and the public surface is the
 * `speakers_public` projection the onSpeakerWritten trigger maintains. So
 * these handlers write the canonical document directly and never touch
 * `speakers_public` — the projection is one-way, and a handler that wrote
 * both would be the copied-data drift §4.3 exists to remove.
 *
 * Validation, the editable/server-owned field split, and the status
 * vocabulary all live in packages/shared/src/speaker.cjs so the demo
 * fixture and the web app cannot drift from the server.
 */

const {
  BOOTSTRAP_UNAVAILABLE, BootstrapUnavailableError, loadBootstrap, requireAdmin, resolveAdminTier, verifyAuthToken,
} = require('../core/auth.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { logAdminAction, isValidDocId, isAlreadyExistsError } = require('../cms/store.cjs');
const { validateSpeaker, SELF_EDITABLE_SPEAKER_FIELDS, canMoveSpeaker, accountOwnsSpeaker } = require('shared/speaker');
const { readLogistics } = require('shared/speakerLogistics');

const SPEAKER_LOGISTICS = 'speaker_logistics';
const { generateSpeakerSlug } = require('shared/slug');
const { readLinkedUser, readRemovedUser } = require('./lifecycle.cjs');

const SPEAKERS = 'speakers';
// The admin editor's words for each stored status.
const STATUS_LABELS = Object.freeze({
  draft: 'Draft',
  invited: 'Invitation sent',
  accepted: 'Accepted, awaiting approval',
  approved: 'Published',
  removed: 'Removed',
});
/**
 * Slug reservations: `speaker_slugs/{slug}` holds `{ speakerId }`.
 *
 * A `where('slug','==',x)` query inside a transaction is NOT a lock — a
 * query that matches nothing puts nothing in the read set, so two
 * concurrent creates of different documents can both see the slug free and
 * both commit it. A document at a DETERMINISTIC id is the lock: Firestore
 * tracks the non-existence of a document that was read, so the second
 * transaction aborts, and `create()` refuses outright on the retry.
 *
 * Server-only (firestore.rules); nothing reads it but these handlers.
 */
const SPEAKER_SLUGS = 'speaker_slugs';

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

/**
 * True when `path` is null, a Storage object path this speaker actually
 * owns (issue #22 review finding P2-4), or one of the bundled neutral
 * default avatars (issue #175). Self-service headshotPath was previously
 * checked only for "is it a string" — a speaker could submit another
 * speaker's `speaker-photos/{otherId}/…` path (or an arbitrary bucket
 * path) and have it accepted onto their own record, and once approved that
 * other speaker's photo would render as theirs on the public page.
 * Prefix-scoped rather than existence-checked: speakerPhotoUpload already
 * guarantees anything under this prefix was written for this speaker (by
 * the speaker themselves or an admin), so the prefix check is sufficient
 * and needs no extra Storage read. `default-avatars/` names a bundled site
 * asset, never a bucket object — nothing of anybody's is reachable
 * through it, which is exactly why the prefix is safe to allow wholesale.
 *
 * @param {string} speakerId
 * @param {unknown} path
 * @returns {boolean}
 */
function isOwnHeadshotPath(speakerId, path) {
  if (path === null) return true;
  return (
    typeof path === 'string' &&
    (path.startsWith(`speaker-photos/${speakerId}/`) || path.startsWith('default-avatars/'))
  );
}

/** The signed-in account is the speaker this record is linked to, and the speaker is not removed. */
const callerOwnsSpeaker = accountOwnsSpeaker;

/** Defaults a brand-new canonical record carries for every optional field. */
function newSpeakerDefaults() {
  return {
    email: null,
    bio: '',
    headshotPath: null,
    organization: '',
    jobTitle: '',
    socialHandles: {},
    status: 'draft',
  };
}

/** Shared admin-POST preamble. Sends the response itself on failure. */
async function gateAdminPost({ auth, db, getConfig }, req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return null;
  }
  const verdict = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
  if (!verdict.ok) {
    sendError(res, verdict.status, verdict.code, verdict.message);
    return null;
  }
  return { uid: verdict.uid, email: verdict.email };
}

/**
 * Another speaker already holding `slug`, or null.
 *
 * Slugs address the public speaker page, so two speakers cannot share one.
 * TWO checks, both inside the caller's transaction, because they catch
 * different things:
 *
 *   1. The `speaker_slugs/{slug}` reservation document. This is the actual
 *      lock — reading a deterministic id puts its (non-)existence in the
 *      transaction's read set, so concurrent creates serialize.
 *   2. A `where('slug','==',…)` query over `speakers`. This is NOT a lock
 *      (an empty query result locks nothing), but it still catches a
 *      record written outside these handlers — a seed script, a console
 *      edit, anything predating reservations — which the reservation
 *      collection knows nothing about.
 *
 * @param {{ tx: object, db: object, slug: string, exceptId?: string }} args
 * @returns {Promise<string|null>} the conflicting doc id
 */
async function findSlugOwner({ tx, db, slug, exceptId = null }) {
  const reservation = await tx.get(db.collection(SPEAKER_SLUGS).doc(slug));
  if (reservation.exists) {
    const owner = reservation.data()?.speakerId;
    if (typeof owner === 'string' && owner && owner !== exceptId) return owner;
  }
  const snap = await tx.get(db.collection(SPEAKERS).where('slug', '==', slug).limit(2));
  for (const doc of snap.docs) {
    if (doc.id !== exceptId) return doc.id;
  }
  return null;
}

/**
 * Create one canonical speaker.
 *
 * The document id is minted here. A caller-chosen id, and the slug, are
 * both guessable, and a guessable id lets a later 403 confirm that a
 * speaker exists. Issue #361. The public URL stays the slug.
 *
 * @param {{ db: object, speakerId?: unknown, payload: unknown,
 *           actor: { uid: string, email: string }, now?: () => number,
 *           newId?: () => string }} args
 * @returns {Promise<{ ok: true, speakerId: string, docPath: string } |
 *                    { ok: false, status: number, code: string, message: string }>}
 */
async function applyCreateSpeaker({
  db,
  speakerId,
  payload,
  actor,
  now = Date.now,
  newId = () => require('node:crypto').randomBytes(12).toString('hex'),
}) {
  const verdict = validateSpeaker(payload);
  if (!verdict.ok) {
    return { ok: false, status: 400, code: 'bad-request', message: verdict.errors.join('; ') };
  }
  const fields = { ...newSpeakerDefaults(), ...verdict.fields };

  if (speakerId !== undefined && speakerId !== null && speakerId !== '') {
    return {
      ok: false,
      status: 400,
      code: 'bad-request',
      message: 'speakerId: the server assigns the document id',
    };
  }
  const docId = newId();
  if (!isValidDocId(docId)) {
    return { ok: false, status: 500, code: 'internal', message: 'The speaker id could not be assigned.' };
  }
  // The document id does not exist until this function mints it, so the
  // caller cannot name speaker-photos/{id}/ yet. A bucket path here is
  // refused. Null and a default avatar are safe. Set a speaker photo on
  // a later update, when the id is known. Issue #361.
  if (!(fields.headshotPath === null || (typeof fields.headshotPath === 'string' && fields.headshotPath.startsWith('default-avatars/')))) {
    return {
      ok: false,
      status: 400,
      code: 'bad-request',
      message: 'headshotPath: must be null or a default avatar. Set a speaker photo after the speaker is created.',
    };
  }

  const at = new Date(now());
  const ref = db.collection(SPEAKERS).doc(docId);
  const doc = {
    ...fields,
    // Server-owned from here down (§4.3 rule 3). `uid` is one half of the
    // users.speakerId ↔ speakers.uid pair: it is seeded null and only ever
    // moves inside the invite/acceptance transaction or deleteSpeaker,
    // never through this handler.
    uid: null,
    inviteToken: null,
    approvedAt: fields.status === 'approved' ? at : null,
    createdAt: at,
    updatedAt: at,
    updatedBy: actor.email,
  };

  try {
    await db.runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      if (existing.exists) {
        const err = new Error(`ALREADY_EXISTS: ${SPEAKERS}/${docId}`);
        err.conflict = { status: 409, code: 'already-exists', message: `A speaker with id "${docId}" already exists.` };
        throw err;
      }
      const owner = await findSlugOwner({ tx, db, slug: doc.slug });
      if (owner) {
        const err = new Error('SLUG_TAKEN');
        err.conflict = { status: 409, code: 'already-exists', message: `slug: "${doc.slug}" is already used by speaker "${owner}"` };
        throw err;
      }
      // create(), not set(): even if two transactions somehow both read the
      // reservation as free, only one create can land.
      tx.create(db.collection(SPEAKER_SLUGS).doc(doc.slug), { speakerId: docId, updatedAt: at });
      tx.set(ref, doc);
    });
  } catch (err) {
    if (err?.conflict) return { ok: false, ...err.conflict };
    if (isAlreadyExistsError(err)) {
      return { ok: false, status: 409, code: 'already-exists', message: `A speaker with id "${docId}" already exists.` };
    }
    throw err;
  }

  return { ok: true, speakerId: docId, docPath: `${SPEAKERS}/${docId}` };
}

/**
 * Merge a partial payload onto an existing speaker.
 *
 * Read-and-write in ONE transaction, because the stored `status` decides
 * whether `approvedAt` is stamped and the slug check must see the same
 * collection the write lands in.
 *
 * @param {{ db: object, speakerId: unknown, payload: unknown,
 *           actor: { uid: string, email: string }, now?: () => number }} args
 * @returns {Promise<{ ok: true, speakerId: string, docPath: string } |
 *                    { ok: false, status: number, code: string, message: string }>}
 */
async function applyUpdateSpeaker({
  db, bucket = null, speakerId, payload, expectedStatus, expected, actor, now = Date.now, log = console,
}) {
  if (!isValidDocId(speakerId)) {
    return { ok: false, status: 400, code: 'bad-request', message: 'speakerId: required' };
  }
  const verdict = validateSpeaker(payload, { partial: true });
  if (!verdict.ok) {
    return { ok: false, status: 400, code: 'bad-request', message: verdict.errors.join('; ') };
  }
  if (Object.keys(verdict.fields).length === 0) {
    return { ok: false, status: 400, code: 'bad-request', message: 'speaker: no editable fields in the payload' };
  }
  // A status change names the status the caller saw. Status moves the
  // account link and the invitation, so a stale tab must not replay it.
  if ('status' in verdict.fields && typeof expectedStatus !== 'string') {
    return { ok: false, status: 400, code: 'bad-request', message: 'expectedStatus: required with a status change' };
  }
  // The values the editor opened. Omitted: last save wins on the sent fields.
  if (expected !== undefined && (expected === null || typeof expected !== 'object' || Array.isArray(expected))) {
    return { ok: false, status: 400, code: 'bad-request', message: 'expected: must be an object' };
  }
  const at = new Date(now());
  const ref = db.collection(SPEAKERS).doc(speakerId);
  let oldHeadshotPath = null;
  let newHeadshotPath;

  try {
    await db.runTransaction(async (tx) => {
      // A retry runs this function again. Keep only the attempt that commits.
      oldHeadshotPath = null;
      newHeadshotPath = undefined;
      const snap = await tx.get(ref);
      if (!snap.exists) {
        const err = new Error('NOT_FOUND');
        err.conflict = { status: 404, code: 'not-found', message: `No speaker with id "${speakerId}".` };
        throw err;
      }
      const stored = snap.data();
      const patch = mergeOpenedFields({
        sent: verdict.fields,
        expected,
        stored,
        // The open editor holds a name or email as typed, not as saved.
        comparable: (value, key) => validateSpeaker({ [key]: value }, { partial: true }).fields?.[key] ?? value,
      });

      // Same prefix rule as create and the self-service path, for the same
      // reason — applied to a CHANGE only. A record written before the rule
      // may hold any Storage path, and the admin editor sends the current
      // headshotPath on every save, so the stored value is always allowed
      // back; only a move to a path that is not this speaker's is refused.
      if ('headshotPath' in patch && patch.headshotPath !== stored.headshotPath
        && !isOwnHeadshotPath(speakerId, patch.headshotPath)) {
        const err = new Error('HEADSHOT_PATH');
        err.conflict = {
          status: 400,
          code: 'bad-request',
          message: `headshotPath: must be null or under speaker-photos/${speakerId}/`,
        };
        throw err;
      }

      // A name change with no explicit slug re-derives the slug, so the
      // public URL follows the name instead of silently keeping the old
      // one. An explicit slug in the payload always wins.
      // A full-form save sends the name unchanged; only a different name moves the slug.
      const renamed = (patch.firstName !== undefined && patch.firstName !== stored.firstName)
        || (patch.lastName !== undefined && patch.lastName !== stored.lastName);
      if (patch.slug === undefined && renamed) {
        const derived = generateSpeakerSlug(
          patch.firstName ?? stored.firstName,
          patch.lastName ?? stored.lastName,
        );
        if (derived) patch.slug = derived;
      }
      const slugMoved = patch.slug !== undefined && patch.slug !== stored.slug;
      if (slugMoved) {
        const owner = await findSlugOwner({ tx, db, slug: patch.slug, exceptId: speakerId });
        if (owner) {
          const err = new Error('SLUG_TAKEN');
          err.conflict = { status: 409, code: 'already-exists', message: `slug: "${patch.slug}" is already used by speaker "${owner}"` };
          throw err;
        }
      }

      // Entering `removed` takes the speaker listing away and nothing else
      // from the person (Joe, Dec. 17, 2026, #1815). `users.speakerId !=
      // null` is what firestore.rules and the server read as "this account
      // is a speaker", so it is cleared, and every speaker-only grant fails
      // closed. `speakers.uid` stays, and `users.removedSpeakerId` names
      // this record, which keeps the account's attendee access and lets a
      // later "Draft" relink it without a new invitation. All of it moves
      // in this commit (seam #3). Read before write.
      // Staff unpublish with "Draft" (draft, approved and removed are all an
      // admin can set). For a speaker with an account that stores 'accepted':
      // linked but not published. They keep their dashboard and the access
      // users.speakerId grants, and staff can publish them again without a
      // new invite. 'draft' stays the state of a record with no account, so
      // the dashboard check (accepted or approved) and the rules agree.
      const hasAccount = typeof stored.uid === 'string' && stored.uid !== '';
      if (patch.status === 'draft' && hasAccount && ['accepted', 'approved'].includes(stored.status)) {
        patch.status = 'accepted';
      }
      // A removed speaker whose account still names this record goes back
      // linked: "Draft" stores 'accepted' and restores users.speakerId. An
      // account that is gone, or that has since linked another speaker,
      // leaves an unlinked draft, as a removal did before #1815.
      const restoring = patch.status === 'draft' && stored.status === 'removed' && hasAccount;
      const restoreUser = restoring ? await readRemovedUser({ tx, db, speakerId, uid: stored.uid }) : null;
      if (restoring) {
        if (restoreUser?.relink) patch.status = 'accepted';
        else patch.uid = null;
      }

      // The shared table decides which moves exist. A removed speaker goes
      // back only to draft, or to accepted through the relink above.
      // A record with no stored status reads as draft everywhere else.
      const fromStatus = typeof stored.status === 'string' ? stored.status : 'draft';
      // A status that is stored already moves nothing: a save whose answer was lost is sent again.
      if (patch.status !== undefined && patch.status !== fromStatus && expectedStatus !== fromStatus) {
        const err = new Error('STATUS_STALE');
        err.conflict = {
          status: 409,
          code: 'status-conflict',
          message: `status: Someone changed this speaker’s status to ${STATUS_LABELS[fromStatus] ?? fromStatus}. Reload the speaker before you change the status.`,
        };
        throw err;
      }
      if (patch.status !== undefined && !canMoveSpeaker(fromStatus, patch.status)) {
        const err = new Error('STATUS_MOVE');
        err.conflict = {
          status: 409,
          code: 'status-conflict',
          message: fromStatus === 'removed'
            ? 'A removed speaker can only go back to Draft. Save it as Draft first, then publish or invite it.'
            : `A speaker cannot move from ${fromStatus} to ${patch.status}.`,
        };
        throw err;
      }

      const removing = patch.status === 'removed' && stored.status !== 'removed';
      const linked = removing ? await readLinkedUser({ tx, db, speaker: stored }) : null;
      // An account that is already gone leaves nothing to restore.
      if (removing && !linked) patch.uid = null;

      // An admin status edit that moves a speaker OFF `invited` kills the
      // outstanding invitation in this same commit (issue #21). Acceptance
      // already refuses a speaker whose status is not `invited`, so the
      // stale token was inert either way — but leaving it would keep a row
      // reading `pending` in the admin invite list for an invitation nobody
      // can act on, and a later re-invite would then show two live-looking
      // invitations for one speaker. One commit moves both, the same
      // discipline seam #3 applies to the account-link pair.
      //
      // Changing the EMAIL of an invited speaker kills it too, and that one
      // is a security fix rather than tidiness: the outstanding token was
      // mailed to the OLD address, and acceptance authorizes against the
      // address stored here (invites.cjs). Left live, the old recipient
      // could still accept and bind their account — so re-pointing a
      // speaker at a new address would silently hand the old one a working
      // credential for it. Retyping an address is also exactly what an
      // admin does after mistyping it, or after a speaker changes jobs.
      //
      // The speaker drops back to `draft`, which is honest: `draft` is the
      // §4.3 state for "a record that has not been invited", and there is
      // now no invitation outstanding. The admin list then offers Invite
      // again, which mails the new address.
      const emailChanged = patch.email !== undefined &&
        String(patch.email ?? '').toLowerCase() !== String(stored.email ?? '').toLowerCase();
      const leavingInvited = patch.status !== undefined && patch.status !== 'invited';
      if (stored.status === 'invited' && (leavingInvited || emailChanged)) {
        const { invalidateInviteInTx } = require('./inviteTokens.cjs');
        Object.assign(patch, invalidateInviteInTx({
          tx, db, speaker: stored, at, status: 'superseded', actorEmail: actor.email,
        }));
        if (!leavingInvited) patch.status = 'draft';
      }

      // approvedAt is server-owned and records the FIRST approval: stamped
      // only when there is none stored. A speaker who is removed and later
      // re-approved keeps their original date — the field is history, and
      // a later save is not a new fact about when they were first approved.
      if (patch.status === 'approved' && stored.approvedAt == null) {
        patch.approvedAt = at;
      }

      if (slugMoved) {
        tx.set(db.collection(SPEAKER_SLUGS).doc(patch.slug), { speakerId, updatedAt: at });
        if (typeof stored.slug === 'string' && stored.slug) {
          tx.delete(db.collection(SPEAKER_SLUGS).doc(stored.slug));
        }
      }
      if (linked) tx.set(linked.ref, { speakerId: null, removedSpeakerId: speakerId, updatedAt: at }, { merge: true });
      if (restoreUser?.patch) tx.set(restoreUser.ref, { ...restoreUser.patch, updatedAt: at }, { merge: true });
      if ('headshotPath' in patch) {
        oldHeadshotPath = typeof stored.headshotPath === 'string' ? stored.headshotPath : null;
        newHeadshotPath = patch.headshotPath;
      }
      // An update replaces the links. A merged set would keep a removed one.
      tx.update(ref, { ...patch, updatedAt: at, updatedBy: actor.email });
    });
  } catch (err) {
    if (err?.conflict) return { ok: false, ...err.conflict };
    if (err instanceof EditConflict) return { ok: false, status: err.status, code: err.code, message: err.message, details: err.details };
    throw err;
  }

  // speaker-photos allows public get. A replaced object would stay readable
  // after this save. Delete only this speaker's own object, and only after
  // the write commits. A legacy path outside that prefix is left alone.
  // speakerPhotoDelete would refuse while speakers_public still names the
  // old path, so this uses the Admin SDK, the same as applying a queued edit.
  const ownOldPhoto = typeof oldHeadshotPath === 'string'
    && oldHeadshotPath.startsWith(`speaker-photos/${speakerId}/`);
  if (bucket && ownOldPhoto && newHeadshotPath !== undefined && newHeadshotPath !== oldHeadshotPath) {
    try {
      await bucket.file(oldHeadshotPath).delete({ ignoreNotFound: true });
    } catch (err) {
      log.warn('applyUpdateSpeaker: old headshot cleanup failed', err);
    }
  }

  return { ok: true, speakerId, docPath: `${SPEAKERS}/${speakerId}`, savedAt: at.getTime() };
}

/**
 * The self-service view of a speaker's OWN record (ADR 0001, decision 8;
 * issue #22). Deliberately narrower than PUBLIC_SPEAKER_FIELDS
 * PLUS PUBLIC_SPEAKER_FIELDS: it adds `status` (so the wizard can say "an
 * organizer is reviewing this" versus "this is live"), but never `email`,
 * `inviteToken`, or `approvedAt` — the module doc's "NOT anonymously or
 * attendee-readable" line applies to the speaker's own client just as much
 * as to anyone else's, so those stay server-side even for the owner.
 *
 * @param {object} speaker stored `speakers/{id}` document
 * @param {string} speakerId
 * @returns {object}
 */
/** The queued edits a speaker may see: the self-editable fields only, or null. */
function ownPendingEdits(pendingEdits) {
  if (!isPlainObject(pendingEdits)) return null;
  const own = Object.fromEntries(
    Object.entries(pendingEdits).filter(([field]) => SELF_EDITABLE_SPEAKER_FIELDS.includes(field)),
  );
  return Object.keys(own).length > 0 ? own : null;
}

function buildOwnSpeakerView(speaker, speakerId) {
  return {
    speakerId,
    // The LIVE canonical values — what speakers_public currently carries (or
    // will, the moment status becomes 'approved'). NEVER pre-merged with
    // pendingEdits: the wizard needs to tell "what is public right now" from
    // "what I asked to change" apart, so it knows which photo object is safe
    // to delete when it is superseded (see SpeakerPhotoField's cleanup call
    // in apps/web/src/pages/SpeakerProfile.jsx).
    firstName: typeof speaker.firstName === 'string' ? speaker.firstName : '',
    lastName: typeof speaker.lastName === 'string' ? speaker.lastName : '',
    pronouns: typeof speaker.pronouns === 'string' ? speaker.pronouns : '',
    slug: typeof speaker.slug === 'string' ? speaker.slug : '',
    bio: typeof speaker.bio === 'string' ? speaker.bio : '',
    headshotPath: typeof speaker.headshotPath === 'string' && speaker.headshotPath
      ? speaker.headshotPath
      : null,
    organization: typeof speaker.organization === 'string' ? speaker.organization : '',
    jobTitle: typeof speaker.jobTitle === 'string' ? speaker.jobTitle : '',
    socialHandles: speaker.socialHandles && typeof speaker.socialHandles === 'object'
      ? { ...speaker.socialHandles }
      : {},
    status: typeof speaker.status === 'string' ? speaker.status : 'draft',
    // A queued self-service edit awaiting admin review (§4.3, issue #22
    // review finding P1-1), or null when there is none. Cut to
    // SELF_EDITABLE_SPEAKER_FIELDS here: a staff import
    // (imports/speakerImport.cjs) also queues fields the speaker cannot
    // edit, `email` among them, and this view never carries an email.
    pendingEdits: ownPendingEdits(speaker.pendingEdits),
    // When the speaker last submitted the profile steps (ADR 0008 §3), or
    // null. Written only by speakers/profileSteps.cjs.
    profileSubmittedAt: isoOf(speaker.profileSubmittedAt),
  };
}

function isoOf(value) {
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value.toDate === 'function') return value.toDate().toISOString();
  return null;
}

/**
 * Authenticate the caller for the self-service speaker endpoints and decide
 * whether they are acting as an admin. Deliberately does NOT decide
 * ownership of a particular speaker record — that check needs the record
 * itself, which each caller reads on its own (a transaction for the write
 * path, a plain get for the read path), so this only answers "who is this
 * and are they an admin" once per request.
 *
 * @param {{ auth: object, db?: object, getConfig: () => Promise<object> }} deps
 * @param {object} req
 * @returns {Promise<{ ok: true, uid: string, email: string, isAdmin: boolean } |
 *                    { ok: false, status: 401|500, code: string, message: string }>}
 */
async function gateSpeakerSelfOrAdmin({ auth, db, getConfig }, req) {
  const decoded = await verifyAuthToken({ auth }, req);
  if (!decoded?.uid) {
    return { ok: false, status: 401, code: 'unauthorized', message: 'Authentication required.' };
  }
  // Either tier counts: speakers are staff work (core/auth.cjs
  // resolveAdminTier is the one predicate both tiers are read through).
  let isAdmin = false;
  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  if (email && decoded.email_verified === true) {
    try {
      isAdmin = resolveAdminTier(await loadBootstrap({ db, getConfig }), email) !== null;
    } catch (err) {
      // Fail closed as a 500, not as "not an admin": a speaker editing
      // their own record would still pass, and an admin would be told the
      // check failed rather than that they are not an admin.
      if (err instanceof BootstrapUnavailableError) return { ...BOOTSTRAP_UNAVAILABLE };
      throw err;
    }
  }
  return {
    ok: true,
    uid: decoded.uid,
    email: typeof decoded.email === 'string' ? decoded.email : '',
    isAdmin,
  };
}

/**
 * Read the caller's own speaker record (or, for an admin, any record —
 * support and the admin UI both need to see what a speaker currently has
 * without going through the admin CRUD's server-owned fields).
 *
 * @param {{ db: object, speakerId: unknown, uid: string, isAdmin: boolean }} args
 */
async function applyGetOwnSpeakerProfile({ db, speakerId, uid, isAdmin }) {
  if (!isValidDocId(speakerId)) {
    return { ok: false, status: 400, code: 'bad-request', message: 'speakerId: required' };
  }
  const snap = await db.collection(SPEAKERS).doc(speakerId).get();
  const stored = snap.exists ? snap.data() : null;
  // A missing record and someone else's record answer the same way.
  // A 404 here would confirm that the id exists. Issue #361.
  if (!isAdmin && !callerOwnsSpeaker(stored, uid)) {
    return { ok: false, status: 403, code: 'forbidden', message: 'You may only view your own speaker profile.' };
  }
  if (!snap.exists) {
    return { ok: false, status: 404, code: 'not-found', message: `No speaker with id "${speakerId}".` };
  }
  // The private logistics answers (ADR 0008 §3) come back with the
  // profile so the steps can show them. They are never in speakers_public.
  const logistics = await db.collection(SPEAKER_LOGISTICS).doc(speakerId).get();
  return { ok: true, speaker: buildOwnSpeakerView(stored, speakerId), logistics: readLogistics(logistics.exists ? logistics.data() : null) };
}

/**
 * Self-service edit of the caller's OWN canonical speaker record — the
 * server half of the profile wizard (ADR 0001, decision 8; issue #22). Same
 * transaction shape as applyUpdateSpeaker, but:
 *
 *   - the editable surface is SELF_EDITABLE_SPEAKER_FIELDS, enforced by
 *     validateSpeaker's `fieldsAllowed` — a payload naming `slug`, `email`,
 *     `status`, or any SERVER_OWNED_SPEAKER_FIELDS entry is rejected by
 *     name rather than silently dropped;
 *   - the slug is NEVER re-derived here, unlike the admin path: a speaker
 *     correcting their own name must not move their public URL out from
 *     under a link already shared;
 *   - there is no invite-invalidation branch, because neither `email` nor
 *     `status` — the two fields that branch reacts to — is reachable
 *     through this payload at all;
 *   - `headshotPath` must be null or under this speaker's own
 *     `speaker-photos/{speakerId}/` prefix (issue #22 review finding P2-4) —
 *     otherwise a self-service save could point the public page at a
 *     DIFFERENT speaker's photo.
 *
 * STAGED EDITS (ADR 0001, decision 8; issue #22 review finding P1-1). Once a speaker
 * is `approved`, onSpeakerWritten republishes `speakers_public` on every
 * write to the canonical doc — so a self-service save that landed straight
 * on the live fields would go public immediately, bypassing the review the
 * wizard's own copy promises ("your speaker profile appears publicly once
 * an organizer has reviewed it"). Design chosen: an approved speaker's edit
 * is written into `pendingEdits` — a patch map holding only the keys this
 * save touched, merged onto any earlier still-unapplied patch — and NOT
 * onto the live fields. The live fields (and therefore the projection) are
 * untouched, so onSpeakerWritten's trigger fires, re-reads the same public
 * fields, and writes nothing (its existing idempotence — see
 * projection.cjs's `sameProjection` check). An admin resolves the queue
 * with applySpeakerPendingEdits (merge onto the live fields) or
 * applyDiscardSpeakerPendingEdits (drop it), both below.
 *
 * A speaker who is NOT yet approved (draft/invited/accepted) has no public
 * projection to protect, so their edits still land directly on the live
 * fields — exactly the pre-review-finding behavior, and what lets an
 * accepted speaker actually build their profile before the first approval.
 *
 * Ownership is checked INSIDE the transaction against the record it is
 * about to write, not against a value the caller passed in — the same
 * "read the thing you're about to gate on, in the same transaction"
 * discipline applyUpdateSpeaker's removal branch follows.
 *
 * @param {{ db: object, speakerId: unknown, uid: string, isAdmin: boolean,
 *           payload: unknown, actor: { uid: string, email: string },
 *           now?: () => number }} args
 * @returns {Promise<{ ok: true, speakerId: string, docPath: string, staged: boolean } |
 *                    { ok: false, status: number, code: string, message: string }>}
 */
async function applyUpdateOwnSpeakerProfile({ db, speakerId, uid, isAdmin, payload, actor, now = Date.now }) {
  if (!isValidDocId(speakerId)) {
    return { ok: false, status: 400, code: 'bad-request', message: 'speakerId: required' };
  }
  const verdict = validateSpeaker(payload, { partial: true, fieldsAllowed: SELF_EDITABLE_SPEAKER_FIELDS });
  if (!verdict.ok) {
    return { ok: false, status: 400, code: 'bad-request', message: verdict.errors.join('; ') };
  }
  if (Object.keys(verdict.fields).length === 0) {
    return { ok: false, status: 400, code: 'bad-request', message: 'speaker: no editable fields in the payload' };
  }
  if ('headshotPath' in verdict.fields && !isOwnHeadshotPath(speakerId, verdict.fields.headshotPath)) {
    return {
      ok: false,
      status: 400,
      code: 'bad-request',
      message: `headshotPath: must be null or under speaker-photos/${speakerId}/`,
    };
  }

  const at = new Date(now());
  const ref = db.collection(SPEAKERS).doc(speakerId);
  let staged = false;

  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const stored = snap.exists ? snap.data() : null;
      // Same answer for a missing record and someone else's record.
      // Issue #361.
      if (!isAdmin && !callerOwnsSpeaker(stored, uid)) {
        const err = new Error('FORBIDDEN');
        err.conflict = { status: 403, code: 'forbidden', message: 'You may only edit your own speaker profile.' };
        throw err;
      }
      if (!snap.exists) {
        const err = new Error('NOT_FOUND');
        err.conflict = { status: 404, code: 'not-found', message: `No speaker with id "${speakerId}".` };
        throw err;
      }

      // speakerPhotoDelete claims a path in the same transaction that proves
      // it is unused. A save that lands after that claim must not point the
      // profile at an object the delete is about to remove (issue #392).
      if ('headshotPath' in verdict.fields && typeof verdict.fields.headshotPath === 'string') {
        const claims = Array.isArray(stored.headshotDeleteClaims) ? stored.headshotDeleteClaims : [];
        if (claims.includes(verdict.fields.headshotPath)) {
          const err = new Error('PHOTO_IN_USE');
          err.conflict = {
            status: 409,
            code: 'photo-in-use',
            message: 'That photo was removed. Upload it again to use it.',
          };
          throw err;
        }
      }

      if (stored.status === 'approved') {
        staged = true;
        const existingPending = isPlainObject(stored.pendingEdits) ? stored.pendingEdits : {};
        // An update replaces the whole queue, so the fields queued earlier
        // (e.g. a bio last week) are written again with this save. A merged
        // set would keep a link the speaker removed: it merges nested maps.
        tx.update(ref, {
          pendingEdits: { ...existingPending, ...verdict.fields },
          pendingEditsAt: at,
          pendingEditsBy: actor.email,
        });
      } else {
        const patch = { ...verdict.fields, updatedAt: at, updatedBy: actor.email };
        // An older queued value of a field saved here would replace the newer one on Apply.
        if (isPlainObject(stored.pendingEdits)) {
          const left = Object.entries(stored.pendingEdits).filter(([field]) => !(field in verdict.fields));
          if (left.length > 0) patch.pendingEdits = Object.fromEntries(left);
          else Object.assign(patch, { pendingEdits: null, pendingEditsAt: null, pendingEditsBy: null });
        }
        // An update replaces the queue. A merged set would keep the removed fields in it.
        tx.update(ref, patch);
      }
    });
  } catch (err) {
    if (err?.conflict) return { ok: false, ...err.conflict };
    throw err;
  }

  return { ok: true, speakerId, docPath: `${SPEAKERS}/${speakerId}`, staged };
}

/**
 * Admin: merge a speaker's queued `pendingEdits` onto their live fields —
 * "approve the changes" (issue #22 review finding P1-1). One transaction:
 * read the queue, write it onto the live fields, clear the queue. The old
 * headshot object (if the queue changed it) is deleted AFTER the
 * transaction commits, best-effort, the same "never block or fail the
 * state change over a Storage cleanup" rule mediaUpload's rollback and
 * ProfilePhotoField's deferred deletion both follow.
 *
 * @param {{ db: object, bucket: object, speakerId: unknown,
 *           actor: { uid: string, email: string }, now?: () => number,
 *           log?: Console, reviewedAt?: number|null }} args
 * @returns {Promise<{ ok: true, speakerId: string, docPath: string, appliedFields: string[], savedAt: number } |
 *                    { ok: false, status: number, code: string, message: string }>}
 */
/**
 * The stamp the admin list sends for the queued edits it showed: their
 * `pendingEditsAt` in milliseconds, or null for edits with no stamp.
 * Anything else (a list that sent nothing) is undefined and never matches.
 */
function readReviewedEditsAt(value) {
  return value === null || Number.isFinite(value) ? value : undefined;
}

/**
 * Why apply or discard must not act on these queued edits, or null (#1790).
 * The list reads speakers live, so a press can come after another admin
 * applied or discarded the edits, or after the speaker queued new ones; it
 * then acts only on the edits the admin reviewed, named by their stamp.
 */
function pendingEditsRefusal(stored, pending, reviewedAt) {
  if (Object.keys(pending).length === 0) {
    return { status: 409, code: 'edits-resolved', message: 'These edits were already applied or discarded. The list now shows the speaker as saved.' };
  }
  const queuedAt = stored.pendingEditsAt;
  const stamp = queuedAt instanceof Date ? queuedAt.getTime()
    : typeof queuedAt?.toMillis === 'function' ? queuedAt.toMillis() : null;
  if (stamp !== reviewedAt) {
    return { status: 409, code: 'stale-confirmation', message: 'The speaker changed these edits after you opened them. Review them again.' };
  }
  return null;
}

async function applyApplySpeakerPendingEdits({ db, bucket, speakerId, actor, now = Date.now, log = console, reviewedAt }) {
  if (!isValidDocId(speakerId)) {
    return { ok: false, status: 400, code: 'bad-request', message: 'speakerId: required' };
  }
  const at = new Date(now());
  const ref = db.collection(SPEAKERS).doc(speakerId);
  let appliedFields = [];
  let oldHeadshotPath = null;
  let newHeadshotPath;

  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        const err = new Error('NOT_FOUND');
        err.conflict = { status: 404, code: 'not-found', message: `No speaker with id "${speakerId}".` };
        throw err;
      }
      const stored = snap.data();
      const pending = isPlainObject(stored.pendingEdits) ? stored.pendingEdits : {};
      const refusal = pendingEditsRefusal(stored, pending, reviewedAt);
      if (refusal) {
        const err = new Error('PENDING_EDITS_CHANGED');
        err.conflict = refusal;
        throw err;
      }
      appliedFields = Object.keys(pending);
      oldHeadshotPath = typeof stored.headshotPath === 'string' ? stored.headshotPath : null;
      if ('headshotPath' in pending) newHeadshotPath = pending.headshotPath;
      // An update replaces the links. A merged set would keep a removed one.
      tx.update(ref, {
        ...pending,
        pendingEdits: null,
        pendingEditsAt: null,
        pendingEditsBy: null,
        updatedAt: at,
        updatedBy: actor.email,
      });
    });
  } catch (err) {
    if (err?.conflict) return { ok: false, ...err.conflict };
    throw err;
  }

  // Only the speaker's OWN superseded photo is ever deleted. A stored path
  // outside speaker-photos/{speakerId}/ — a branding file, another speaker's
  // photo, a bundled avatar — is not this record's object whatever put it
  // there: the admin paths refuse such a value now, and a row written
  // before they did must not become a way to delete somebody else's file.
  const ownOldPhoto = typeof oldHeadshotPath === 'string'
    && oldHeadshotPath.startsWith(`speaker-photos/${speakerId}/`);
  if (bucket && ownOldPhoto && newHeadshotPath !== undefined && newHeadshotPath !== oldHeadshotPath) {
    try {
      await bucket.file(oldHeadshotPath).delete({ ignoreNotFound: true });
    } catch (err) {
      log.warn('applySpeakerPendingEdits: old headshot cleanup failed', err);
    }
  }

  return { ok: true, speakerId, docPath: `${SPEAKERS}/${speakerId}`, appliedFields, savedAt: at.getTime() };
}

/**
 * Admin: discard a speaker's queued `pendingEdits` without applying them
 * (issue #22 review finding P1-1) — "reject the changes". Live fields are
 * untouched; only the queue and its stamps are cleared. `updatedAt` is
 * deliberately NOT bumped: nothing about the published record changed, and
 * that timestamp exists to say when it last did.
 *
 * A photo in the queue is deleted after the commit, best-effort, as an applied
 * edit deletes the photo it replaces.
 *
 * @param {{ db: object, bucket: object, speakerId: unknown, log?: Console,
 *           reviewedAt?: number|null }} args
 * @returns {Promise<{ ok: true, speakerId: string, docPath: string } |
 *                    { ok: false, status: number, code: string, message: string }>}
 */
async function applyDiscardSpeakerPendingEdits({ db, bucket, speakerId, log = console, reviewedAt }) {
  if (!isValidDocId(speakerId)) {
    return { ok: false, status: 400, code: 'bad-request', message: 'speakerId: required' };
  }
  const ref = db.collection(SPEAKERS).doc(speakerId);
  let discardedPhoto = null;

  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        const err = new Error('NOT_FOUND');
        err.conflict = { status: 404, code: 'not-found', message: `No speaker with id "${speakerId}".` };
        throw err;
      }
      const stored = snap.data();
      const pending = isPlainObject(stored.pendingEdits) ? stored.pendingEdits : {};
      const refusal = pendingEditsRefusal(stored, pending, reviewedAt);
      if (refusal) {
        const err = new Error('PENDING_EDITS_CHANGED');
        err.conflict = refusal;
        throw err;
      }
      // A queued edit of the bio alone names the live photo too, which stays.
      const queuedPhoto = pending.headshotPath;
      discardedPhoto = typeof queuedPhoto === 'string' && queuedPhoto !== stored.headshotPath
        && queuedPhoto.startsWith(`speaker-photos/${speakerId}/`) ? queuedPhoto : null;
      const claims = Array.isArray(stored.headshotDeleteClaims) ? stored.headshotDeleteClaims : [];
      tx.set(ref, {
        pendingEdits: null,
        pendingEditsAt: null,
        pendingEditsBy: null,
        // The speaker's open page still holds the path. The claim refuses a
        // save of it (applyUpdateOwnSpeakerProfile).
        ...(discardedPhoto ? { headshotDeleteClaims: [...claims, discardedPhoto] } : {}),
      }, { merge: true });
    });
  } catch (err) {
    if (err?.conflict) return { ok: false, ...err.conflict };
    throw err;
  }

  if (bucket && discardedPhoto) {
    try {
      await bucket.file(discardedPhoto).delete({ ignoreNotFound: true });
    } catch (err) {
      log.warn('discardSpeakerPendingEdits: discarded headshot cleanup failed', err);
    }
  }

  return { ok: true, speakerId, docPath: `${SPEAKERS}/${speakerId}` };
}

/**
 * @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps
 */
function createGetOwnSpeakerProfileHandler({ db, auth, getConfig, log = console }) {
  return async function getOwnSpeakerProfile(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await gateSpeakerSelfOrAdmin({ auth, db, getConfig }, req);
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    let result;
    try {
      result = await applyGetOwnSpeakerProfile({
        db, speakerId: req.body?.speakerId, uid: gate.uid, isAdmin: gate.isAdmin,
      });
    } catch (err) {
      log.error('getOwnSpeakerProfile failed', err);
      return internal(res, 'Your speaker profile could not be loaded. Keep this page open and contact support for help.');
    }
    if (!result.ok) return sendError(res, result.status, result.code, result.message);
    res.status(200).json({ speaker: result.speaker, logistics: result.logistics });
  };
}

/**
 * @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps
 */
function createUpdateOwnSpeakerProfileHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function updateOwnSpeakerProfile(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const speakerId = req.body?.speakerId;
    if (!isValidDocId(speakerId)) return badRequest(res, 'speakerId: required');
    const gate = await gateSpeakerSelfOrAdmin({ auth, db, getConfig }, req);
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    let result;
    try {
      result = await applyUpdateOwnSpeakerProfile({
        db,
        speakerId,
        uid: gate.uid,
        isAdmin: gate.isAdmin,
        payload: req.body?.speaker,
        actor: { uid: gate.uid, email: gate.email },
        now,
      });
    } catch (err) {
      log.error('updateOwnSpeakerProfile failed', err);
      return internal(res, 'Your speaker profile could not be saved. Keep this page open and contact support for help.');
    }
    if (!result.ok) {
      return result.status === 404
        ? notFound(res, result.message)
        : sendError(res, result.status, result.code, result.message);
    }
    await logAdminAction({
      db,
      action: result.staged ? 'stageOwnSpeakerProfileEdit' : 'updateOwnSpeakerProfile',
      docPath: result.docPath,
      actor: { uid: gate.uid, email: gate.email },
      now,
      log,
    });
    res.status(200).json({ speakerId: result.speakerId, docPath: result.docPath, staged: result.staged });
  };
}

/**
 * @param {{ db, bucket, auth, getConfig, now?: () => number, log?: Console }} deps
 */
function createApplySpeakerPendingEditsHandler({ db, bucket, auth, getConfig, now = Date.now, log = console }) {
  return async function applySpeakerPendingEdits(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;
    let result;
    try {
      result = await applyApplySpeakerPendingEdits({
        db, bucket, speakerId: req.body?.speakerId, actor, now, log,
        reviewedAt: readReviewedEditsAt(req.body?.pendingEditsAt),
      });
    } catch (err) {
      log.error('applySpeakerPendingEdits failed', err);
      return internal(res, 'The pending changes could not be applied. Keep this page open and contact support for help.');
    }
    if (!result.ok) {
      return result.status === 404
        ? notFound(res, result.message)
        : sendError(res, result.status, result.code, result.message);
    }
    await logAdminAction({ db, action: 'applySpeakerPendingEdits', docPath: result.docPath, actor, now, log });
    res.status(200).json({
      speakerId: result.speakerId,
      docPath: result.docPath,
      appliedFields: result.appliedFields,
      savedAt: result.savedAt,
    });
  };
}

/**
 * @param {{ db, bucket, auth, getConfig, now?: () => number, log?: Console }} deps
 */
function createDiscardSpeakerPendingEditsHandler({ db, bucket, auth, getConfig, now = Date.now, log = console }) {
  return async function discardSpeakerPendingEdits(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;
    let result;
    try {
      result = await applyDiscardSpeakerPendingEdits({
        db, bucket, speakerId: req.body?.speakerId, log, reviewedAt: readReviewedEditsAt(req.body?.pendingEditsAt),
      });
    } catch (err) {
      log.error('discardSpeakerPendingEdits failed', err);
      return internal(res, 'The pending changes could not be discarded. Keep this page open and contact support for help.');
    }
    if (!result.ok) {
      return result.status === 404
        ? notFound(res, result.message)
        : sendError(res, result.status, result.code, result.message);
    }
    await logAdminAction({ db, action: 'discardSpeakerPendingEdits', docPath: result.docPath, actor, now, log });
    res.status(200).json({ speakerId: result.speakerId, docPath: result.docPath });
  };
}

/**
 * @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps
 */
function createCreateSpeakerHandler({ db, auth, getConfig, now = Date.now, log = console, newId }) {
  return async function createSpeaker(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;
    let result;
    try {
      result = await applyCreateSpeaker({
        db,
        speakerId: req.body?.speakerId,
        payload: req.body?.speaker,
        actor,
        now,
        newId,
      });
    } catch (err) {
      log.error('createSpeaker failed', err);
      return internal(res, 'The speaker could not be saved. Keep this page open and contact support for help.');
    }
    if (!result.ok) return sendError(res, result.status, result.code, result.message);
    await logAdminAction({ db, action: 'createSpeaker', docPath: result.docPath, actor, now, log });
    res.status(200).json({ speakerId: result.speakerId, docPath: result.docPath });
  };
}

/**
 * @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps
 */
function createUpdateSpeakerHandler({ db, bucket = null, auth, getConfig, now = Date.now, log = console }) {
  return async function updateSpeaker(req, res) {
    const actor = await gateAdminPost({ auth, db, getConfig }, req, res);
    if (!actor) return;
    let result;
    try {
      result = await applyUpdateSpeaker({
        db,
        bucket,
        speakerId: req.body?.speakerId,
        payload: req.body?.speaker,
        expectedStatus: req.body?.expectedStatus,
        expected: req.body?.expected,
        actor,
        now,
        log,
      });
    } catch (err) {
      log.error('updateSpeaker failed', err);
      return internal(res, 'The speaker could not be saved. Keep this page open and contact support for help.');
    }
    if (!result.ok) {
      return result.status === 404
        ? notFound(res, result.message)
        : sendError(res, result.status, result.code, result.message, result.details);
    }
    await logAdminAction({ db, action: 'updateSpeaker', docPath: result.docPath, actor, now, log });
    res.status(200).json({ speakerId: result.speakerId, docPath: result.docPath, savedAt: result.savedAt });
  };
}

/** Deployable exports. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getBucket } = require('../core/storage.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return {
      db,
      bucket: getBucket(),
      auth: getAuth(),
      getConfig: () => getEventConfig({ db }),
      now: Date.now,
      log: console,
    };
  };

  const { withEventCors } = require('../core/http.cjs');
  const withCors = (handler) => withEventCors(handler, ['POST']);

  return {
    createSpeaker: onRequest({ region }, withCors(async (req, res) => {
      await createCreateSpeakerHandler(buildDeps())(req, res);
    })),
    updateSpeaker: onRequest({ region }, withCors(async (req, res) => {
      await createUpdateSpeakerHandler(buildDeps())(req, res);
    })),
    getOwnSpeakerProfile: onRequest({ region }, withCors(async (req, res) => {
      await createGetOwnSpeakerProfileHandler(buildDeps())(req, res);
    })),
    updateOwnSpeakerProfile: onRequest({ region }, withCors(async (req, res) => {
      await createUpdateOwnSpeakerProfileHandler(buildDeps())(req, res);
    })),
    applySpeakerPendingEdits: onRequest({ region }, withCors(async (req, res) => {
      await createApplySpeakerPendingEditsHandler(buildDeps())(req, res);
    })),
    discardSpeakerPendingEdits: onRequest({ region }, withCors(async (req, res) => {
      await createDiscardSpeakerPendingEditsHandler(buildDeps())(req, res);
    })),
  };
}

module.exports = {
  applyCreateSpeaker,
  applyUpdateSpeaker,
  applyGetOwnSpeakerProfile,
  applyUpdateOwnSpeakerProfile,
  applyApplySpeakerPendingEdits,
  applyDiscardSpeakerPendingEdits,
  createCreateSpeakerHandler,
  createUpdateSpeakerHandler,
  createGetOwnSpeakerProfileHandler,
  createUpdateOwnSpeakerProfileHandler,
  createApplySpeakerPendingEditsHandler,
  createDiscardSpeakerPendingEditsHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    SPEAKERS, SPEAKER_SLUGS, newSpeakerDefaults, findSlugOwner, gateAdminPost,
    gateSpeakerSelfOrAdmin, buildOwnSpeakerView, isOwnHeadshotPath, callerOwnsSpeaker,
  },
};
