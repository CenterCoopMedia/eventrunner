'use strict';


/**
 * Speaker delete / unlink and the users.speakerId ↔ speakers.uid pair
 * (ADR 0001, decision 8; issue #20).
 *
 * Replaces `cmsDeleteSpeaker` + `cleanupRevokedInviteSessionIds` + eight
 * reconciliation scripts with ONE transaction.
 *
 * Seam #2 — **speaker delete is an atomic unlink.** `deleteSpeaker` runs a
 * single transaction that:
 *
 *   1. queries `cmsSchedule.where('speakerIds','array-contains', id)` and
 *      removes the id from every session it names,
 *   2. does the same for `cmsSchedule_drafts` — a draft is a session save
 *      waiting to happen, and seam #1 REJECTS a save naming a missing
 *      speaker, so a dangling draft reference would make the session
 *      un-saveable until an admin hand-edited it,
 *   3. clears `users/{uid}.speakerId` when `speakers.uid` is set, and keeps
 *      that account's attendee access,
 *   4. deletes `speakers_public/{id}`,
 *   5. deletes `speakers/{id}`, logistics, the slug reservation, and the
 *      speaker's invitation records.
 *
 * Above the transaction's write limit the operation REFUSES, naming the
 * count, and directs the admin to the soft delete
 * (`speakers.status = 'removed'`), which hides the speaker everywhere —
 * the projection trigger removes `speakers_public` — without touching
 * sessions. A speaker on 500-plus sessions is not a real case, but failing
 * loudly beats a half-applied unlink.
 *
 * Seam #3 — **the `users.speakerId` ↔ `speakers.uid` pair is written only
 * by the invite/acceptance transaction and by `deleteSpeaker`.** Both
 * halves are set or cleared in the SAME commit, never independently.
 * `applySpeakerLinkInTx` below is that primitive; the invite pipeline
 * (issue #21) calls it rather than writing either document itself, and
 * the admin CRUD in ./profile.cjs rejects `uid` in a payload by name.
 * firestore.rules already makes both documents server-write-only, so there
 * is no client path that can set one half.
 */

const { requireAdmin } = require('../core/auth.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { ConfirmationConflict, requireSeen } = require('../core/confirmation.cjs');
const { logAdminAction, isValidDocId, draftStamp } = require('../cms/store.cjs');
const { raiseContentVersions } = require('../cms/contentVersions.cjs');
const { SPEAKER_INVITES, invalidateInviteInTx } = require('./inviteTokens.cjs');
const { hasAttendeeAccess } = require('shared/registration');

const SPEAKERS = 'speakers';
const SPEAKERS_PUBLIC = 'speakers_public';
const SPEAKER_SLUGS = 'speaker_slugs';
const SESSIONS = 'cmsSchedule';
const SESSION_DRAFTS = 'cmsSchedule_drafts';
const USERS = 'users';

/**
 * Firestore's per-transaction write ceiling. Reserve six writes for the
 * user link, projection, speaker record, logistics, slug reservation, and
 * content versions.
 * Sessions and invitation records share the remaining budget.
 */
const MAX_TRANSACTION_WRITES = 500;
const MAX_RELATED_WRITES = MAX_TRANSACTION_WRITES - 6;

/**
 * Read the account a speaker is linked to, INSIDE `tx`, so a caller can
 * clear both halves of the users.speakerId ↔ speakers.uid pair in the same
 * commit (§4.3 seam #3). Returns null when the speaker has no link, or
 * when the account document is already gone — the link is broken in that
 * direction either way, and a missing account must not fail a removal.
 *
 * Separate from the write on purpose: Firestore requires every read before
 * every write, so the read has to be visible at the call site.
 *
 * @param {{ tx: object, db: object, speaker: object }} args
 * @returns {Promise<{ uid: string, ref: object, user: object }|null>}
 */
async function readLinkedUser({ tx, db, speaker }) {
  const uid = typeof speaker?.uid === 'string' && speaker.uid ? speaker.uid : null;
  if (!uid) return null;
  const ref = db.collection(USERS).doc(uid);
  const snap = await tx.get(ref);
  return snap.exists ? { uid, ref, user: snap.data() || {} } : null;
}

/**
 * Read, INSIDE `tx`, the account a removed speaker still names in
 * `speakers.uid`, and decide what restoring the speaker writes to it. The
 * account relinks when it holds no other speaker. Otherwise only its
 * `removedSpeakerId` is cleared if it names this speaker. Returns null when
 * the account document is gone.
 *
 * @param {{ tx: object, db: object, speakerId: string, uid: string }} args
 * @returns {Promise<{ ref: object, relink: boolean, patch: object|null }|null>}
 */
async function readRemovedUser({ tx, db, speakerId, uid }) {
  const ref = db.collection(USERS).doc(uid);
  const snap = await tx.get(ref);
  if (!snap.exists) return null;
  const data = snap.data() || {};
  const occupant = typeof data.speakerId === 'string' && data.speakerId ? data.speakerId : null;
  if (!occupant || occupant === speakerId) {
    return { ref, relink: true, patch: { speakerId, removedSpeakerId: null } };
  }
  return { ref, relink: false, patch: data.removedSpeakerId === speakerId ? { removedSpeakerId: null } : null };
}

/** Sessions in one collection referencing `speakerId`, read in `tx`. */
async function readReferencingSessions({ tx, db, collection, speakerId }) {
  const snap = await tx.get(
    db.collection(collection).where('speakerIds', 'array-contains', speakerId),
  );
  return snap.docs.map((doc) => ({
    ref: doc.ref ?? db.collection(collection).doc(doc.id),
    id: doc.id,
    speakerIds: Array.isArray(doc.data()?.speakerIds) ? doc.data().speakerIds : [],
  }));
}

const STATUS_NOW = { draft: 'a draft', invited: 'invited', accepted: 'accepted', approved: 'published', removed: 'removed' };

function speakerNow(speaker) {
  const name = [speaker.firstName, speaker.lastName].filter(Boolean).join(' ') || 'This speaker';
  const by = typeof speaker.updatedBy === 'string' && speaker.updatedBy.includes('@') ? `, last saved by ${speaker.updatedBy}` : '';
  return `${name} is ${STATUS_NOW[speaker.status] ?? 'on the speaker list'} now${by}. Check the record, then try again.`;
}

/**
 * Delete a speaker, or soft-delete them. `seen` holds the `updatedAt` of the
 * record the person's screen showed, in milliseconds (#2265).
 *
 * The unlink writes each session's filtered `speakerIds` array rather than
 * an `arrayRemove` sentinel: the array was read inside this same
 * transaction, so the filtered value is exactly as safe against concurrent
 * writes as the sentinel would be, and it keeps this module free of a
 * firebase-admin import (house rule — the injected db is the only Firestore
 * seam).
 *
 * @param {{ db: object, speakerId: unknown, soft?: boolean, seen?: { updatedAt: number|null },
 *           actor: { uid: string, email: string }, now?: () => number }} args
 * @returns {Promise<{ ok: true, mode: 'hard'|'soft', speakerId: string,
 *                     unlinkedSessions: string[], unlinkedDrafts: string[],
 *                     clearedUid: string|null, keptAccess?: boolean, already?: true } |
 *                    { ok: false, status: number, code: string, message: string }>}
 *   `keptAccess` is whether the linked account still has attendee access
 */
async function applyDeleteSpeaker({ db, speakerId, soft = false, seen, actor, now = Date.now }) {
  if (!isValidDocId(speakerId)) {
    return { ok: false, status: 400, code: 'bad-request', message: 'speakerId: required' };
  }
  const at = new Date(now());
  const speakerRef = db.collection(SPEAKERS).doc(speakerId);
  const publicRef = db.collection(SPEAKERS_PUBLIC).doc(speakerId);

  let outcome;
  try {
    outcome = await db.runTransaction(async (tx) => {
      const speakerSnap = await tx.get(speakerRef);
      // Already done: a hard delete of a speaker that is gone, or a soft
      // delete of one already removed, gets the same success and writes
      // nothing (#1790). A hard delete still acts on a soft-removed speaker.
      const nothingDone = { mode: soft ? 'soft' : 'hard', unlinkedSessions: [], unlinkedDrafts: [], clearedUid: null, already: true };
      if (!speakerSnap.exists) return nothingDone;
      const speaker = speakerSnap.data();
      if (soft && speaker.status === 'removed') return nothingDone;
      requireSeen({ seen, current: { updatedAt: draftStamp(speaker) }, now: () => speakerNow(speaker) });

      if (soft) {
        // The soft delete deliberately does NOT touch sessions: the whole
        // point of the fallback is that it fits in a handful of writes. The
        // projection trigger sees `removed` and deletes speakers_public,
        // so the speaker disappears from every public surface; the
        // sessions keep a reference to a record that still exists, so
        // seam #1 stays satisfiable.
        //
        // It takes away the speaker listing and nothing else from the
        // person (Joe, Dec. 17, 2026, #1815). `users.speakerId != null` is
        // what firestore.rules and the server read as "this account is a
        // speaker", so it is cleared and every speaker-only grant fails
        // closed. `speakers.uid` stays, and `users.removedSpeakerId` names
        // this record, which keeps the account's attendee access and lets
        // a later "Draft" relink it (profile.cjs). All of it moves in this
        // commit (seam #3).
        //
        // It also kills any outstanding invitation (issue #21): a removed
        // speaker must not leave a `pending` row in the admin invite list,
        // and the same one-commit rule applies to the token as to the pair.
        const linked = await readLinkedUser({ tx, db, speaker });
        const invalidation = invalidateInviteInTx({
          tx, db, speaker, at, status: 'superseded', actorEmail: actor.email,
        });
        tx.set(
          speakerRef,
          // An account that is already gone leaves nothing to restore.
          { ...invalidation, status: 'removed', ...(linked ? {} : { uid: null }), updatedAt: at, updatedBy: actor.email },
          { merge: true },
        );
        const patch = { speakerId: null, removedSpeakerId: speakerId };
        if (linked) tx.set(linked.ref, { ...patch, updatedAt: at }, { merge: true });
        return {
          mode: 'soft',
          unlinkedSessions: [],
          unlinkedDrafts: [],
          clearedUid: linked?.uid ?? null,
          keptAccess: linked !== null && hasAttendeeAccess({ ...linked.user, ...patch }),
        };
      }

      const linkedUid = typeof speaker.uid === 'string' && speaker.uid ? speaker.uid : null;
      const userRef = linkedUid ? db.collection(USERS).doc(linkedUid) : null;
      // Every read before every write — Firestore transactions require it,
      // and the user read must be part of this transaction so the pair is
      // cleared against the state the delete actually saw.
      // Acceptance clears speakers.inviteToken. Query by speaker id to
      // delete the invite history for this speaker, reading only references.
      const [sessions, drafts, userSnap, invites] = await Promise.all([
        readReferencingSessions({ tx, db, collection: SESSIONS, speakerId }),
        readReferencingSessions({ tx, db, collection: SESSION_DRAFTS, speakerId }),
        userRef ? tx.get(userRef) : Promise.resolve(null),
        tx.get(db.collection(SPEAKER_INVITES).where('speakerId', '==', speakerId)
          .select().limit(MAX_RELATED_WRITES + 1)),
      ]);

      const relatedCount = sessions.length + drafts.length + invites.size;
      if (relatedCount > MAX_RELATED_WRITES) {
        const err = new Error('TOO_MANY_REFERENCES');
        err.conflict = {
          status: 409,
          code: 'too-many-references',
          message:
            `This speaker has at least ${relatedCount} linked session and invitation records combined. ` +
            `A single transaction can handle at most ${MAX_RELATED_WRITES}. Nothing was changed. ` +
            'Retry with { "soft": true } to mark the speaker removed, which hides them everywhere ' +
            'without touching sessions.',
        };
        throw err;
      }

      for (const session of sessions) {
        tx.set(session.ref, { speakerIds: session.speakerIds.filter((id) => id !== speakerId) }, { merge: true });
      }
      // A draft's stamp moves with its content (#1790): a publish bound to
      // the stamp the admin saw stops rather than publishing this change.
      for (const draft of drafts) {
        tx.set(draft.ref, {
          speakerIds: draft.speakerIds.filter((id) => id !== speakerId),
          updatedAt: at,
          updatedBy: actor.email,
        }, { merge: true });
      }
      // Both halves of the pair in the same commit (seam #3). A `uid` that
      // names an account which no longer exists clears nothing rather than
      // failing the delete — the link is already broken in that direction.
      // As in the soft delete above, the person loses the speaker listing and
      // not their attendee access (#1815), so `removedSpeakerId` stays after
      // the record is gone. It is only a mark: nothing looks the record up by
      // it. A revoked account gets no mark, also when a refund revoked it, and
      // an account that now holds another speaker has its access from that one.
      let keptAccess = false;
      if (userRef && userSnap?.exists) {
        const user = userSnap.data() || {};
        const linked = user.speakerId === speakerId;
        const marked = user.removedSpeakerId === speakerId;
        const patch = linked ? { speakerId: null } : {};
        if (user.registrationStatus !== 'revoked' && (linked || (marked && user.speakerId == null))) {
          patch.removedSpeakerId = speakerId;
        } else if (marked) patch.removedSpeakerId = null;
        if (Object.keys(patch).length) tx.set(userRef, { ...patch, updatedAt: at }, { merge: true });
        keptAccess = hasAttendeeAccess({ ...user, ...patch });
      }
      tx.delete(publicRef);
      raiseContentVersions(tx, db, SPEAKERS_PUBLIC, ...(sessions.length > 0 ? [SESSIONS] : []));
      tx.delete(speakerRef);
      tx.delete(db.collection('speaker_logistics').doc(speakerId));
      // Release the slug reservation (see profile.cjs findSlugOwner): a
      // hard delete frees the name for reuse. A SOFT delete deliberately
      // does not — the record still exists and still owns its slug.
      if (typeof speaker.slug === 'string' && speaker.slug) {
        tx.delete(db.collection(SPEAKER_SLUGS).doc(speaker.slug));
      }
      for (const invite of invites.docs) {
        tx.delete(invite.ref);
      }

      return {
        mode: 'hard',
        unlinkedSessions: sessions.map((s) => s.id),
        unlinkedDrafts: drafts.map((s) => s.id),
        clearedUid: userSnap?.exists ? linkedUid : null,
        keptAccess,
      };
    });
  } catch (err) {
    if (err?.conflict) return { ok: false, ...err.conflict };
    throw err;
  }

  return { ok: true, speakerId, ...outcome };
}

/**
 * Write both halves of the `users.speakerId` ↔ `speakers.uid` pair inside
 * the CALLER'S transaction (seam #3), returning the patch the caller must
 * merge onto the speaker document.
 *
 * The acceptance path (issue #21) needs the in-transaction form:
 * validating the invite in one transaction and writing the pair in
 * another leaves a window where an admin cancel, resend, or removal lands
 * in between — and the pair write
 * would then commit against a speaker who is no longer invited, leaving an
 * account permanently holding speaker identity (and the attendee access
 * §3.4 grants for `speakerId != null`) for a record the organizer just
 * revoked. One commit closes it.
 *
 * Reads before writes, as Firestore requires: this does all of its own
 * reads before any tx.set, so a caller may call it after its own reads and
 * write the returned patch afterwards.
 *
 * Throws an Error carrying `.conflict` ({ status, code, message }) for the
 * two refusals — `link-target-missing` and `link-occupied` — so a caller
 * that already catches conflicts handles them the same way as its own.
 *
 * @param {{ tx: object, db: object, speakerId: string, speaker: object,
 *           uid: string|null, at: Date }} args
 * @returns {Promise<{ uid: string|null }>} the speakers/{id} patch
 */
async function applySpeakerLinkInTx({ tx, db, speakerId, speaker, uid, at }) {
  const previousUid = typeof speaker?.uid === 'string' ? speaker.uid : null;
  const targetUid = uid;

  // Reads first, all of them: the account losing the link and the one
  // gaining it are both read before anything is written.
  const refs = [...new Set([previousUid, targetUid].filter(Boolean))]
    .map((id) => [id, db.collection(USERS).doc(id)]);
  const snaps = await Promise.all(refs.map(([, ref]) => tx.get(ref)));
  const snapFor = (id) => snaps[refs.findIndex(([candidate]) => candidate === id)] ?? null;

  if (targetUid) {
    const targetSnap = snapFor(targetUid);
    // A link to an account document that does not exist yet must FAIL,
    // not half-apply. The account is seeded asynchronously by the auth
    // onCreate trigger, so during a sign-in race there is genuinely
    // nothing to write the other half onto — and writing speakers.uid
    // anyway would leave a permanent one-sided link that no later write
    // repairs, because every writer of this pair assumes both halves
    // move together. Refusing leaves the caller free to retry once the
    // account exists.
    if (!targetSnap?.exists) {
      const err = new Error('LINK_TARGET_MISSING');
      err.conflict = {
        status: 409,
        code: 'link-target-missing',
        message:
          `No account document for uid "${targetUid}" yet. Nothing was changed; ` +
          'retry once the account has been created.',
      };
      throw err;
    }
    // The account is already claimed by a DIFFERENT speaker record.
    // Refuse rather than steal the link: `users.speakerId` is
    // single-valued, so taking it would silently orphan the other
    // record (its `uid` would still name this account) or, if we
    // cleared that too, silently revoke a third party's speaker access
    // as a side effect of somebody accepting an invitation. Either is a
    // data problem an operator has to resolve deliberately: removing or
    // deleting the other speaker clears its link. Refusing keeps the
    // evidence.
    const occupant = targetSnap.data()?.speakerId;
    if (typeof occupant === 'string' && occupant && occupant !== speakerId) {
      const err = new Error('LINK_OCCUPIED');
      err.conflict = {
        status: 409,
        code: 'link-occupied',
        message:
          `Account "${targetUid}" is already linked to speaker "${occupant}". ` +
          'Nothing was changed; remove that speaker first.',
      };
      throw err;
    }
  }

  snaps.forEach((snap, i) => {
    const [id, ref] = refs[i];
    // A previous account that no longer exists needs no clearing — the
    // link is already broken in that direction. Only the TARGET must
    // exist, and that was checked above.
    if (!snap.exists) return;
    tx.set(ref, { speakerId: id === targetUid ? speakerId : null, updatedAt: at }, { merge: true });
  });
  return { uid: targetUid };
}

/**
 * @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps
 */
function createDeleteSpeakerHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function deleteSpeaker(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const actor = { uid: gate.uid, email: gate.email };

    const soft = req.body?.soft;
    if (soft !== undefined && typeof soft !== 'boolean') {
      return badRequest(res, 'soft: must be true or false');
    }

    let result;
    try {
      result = await applyDeleteSpeaker({
        db,
        speakerId: req.body?.speakerId,
        soft: soft === true,
        seen: req.body?.expected,
        actor,
        now,
      });
    } catch (err) {
      if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message);
      log.error('deleteSpeaker failed', err);
      return internal(res, 'The speaker could not be deleted. Keep this page open and contact support for help.');
    }
    if (!result.ok) {
      return result.status === 404
        ? notFound(res, result.message)
        : sendError(res, result.status, result.code, result.message);
    }
    if (!result.already) await logAdminAction({
      db,
      action: result.mode === 'soft' ? 'softDeleteSpeaker' : 'deleteSpeaker',
      docPath: `${SPEAKERS}/${result.speakerId}`,
      actor,
      now,
      log,
    });
    res.status(200).json({
      speakerId: result.speakerId,
      mode: result.mode,
      unlinkedSessions: result.unlinkedSessions,
      unlinkedDrafts: result.unlinkedDrafts,
      clearedUid: result.clearedUid,
      keptAccess: result.keptAccess,
    });
  };
}

/** Deployable exports: deleteSpeaker. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  return {
    deleteSpeaker: onRequest({ region }, async (req, res) => {
      const { applyCors, eventAllowedOrigins } = require('../core/http.cjs');
      const handled = applyCors(req, res, {
        allowedOrigins: eventAllowedOrigins(process.env),
        methods: ['POST'],
      });
      if (handled) return;
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const { getEventConfig } = require('../core/config.cjs');
      const db = getDb();
      await createDeleteSpeakerHandler({
        db,
        auth: getAuth(),
        getConfig: () => getEventConfig({ db }),
      })(req, res);
    }),
  };
}

module.exports = {
  applyDeleteSpeaker,
  applySpeakerLinkInTx,
  readLinkedUser,
  readRemovedUser,
  createDeleteSpeakerHandler,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    SPEAKERS,
    SPEAKERS_PUBLIC,
    SPEAKER_SLUGS,
    SESSIONS,
    SESSION_DRAFTS,
    USERS,
    MAX_TRANSACTION_WRITES,
    MAX_RELATED_WRITES,
    readReferencingSessions,
  },
};
