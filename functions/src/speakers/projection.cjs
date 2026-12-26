'use strict';

/**
 * speakers → speakers_public projection (ADR 0001, decision 8; issue #20).
 *
 * `onSpeakerWritten` is a Firestore onWrite trigger over `speakers/{id}`.
 * It maintains `speakers_public/{id}` — a projection carrying only
 * publicly-safe fields, and it is the only writer of that copy. That is the
 * design: there is no reverse trigger, no `sessionInfo` map, and no
 * `_deletedSessions` archive, because session→speaker is a foreign key
 * (`cmsSchedule.speakerIds`) and speaker→session is a query. With no
 * copied data there is nothing to fall out of step, which is what retires
 * the tri-sync trigger set, the drift detector, and the eight
 * reconciliation scripts.
 *
 * One direction only: the projection never writes `speakers`, so there is no
 * cycle (the same rule users/projection.cjs applies to attendees). After it,
 * the trigger runs the speaker link rule (accountLink.cjs), which sets `uid`
 * once; the write that makes has nothing left to link. When the record was
 * deleted, the trigger also deletes the speaker's photo folder.
 *
 * Only `status: 'approved'` publishes. Every other state — an
 * admin-created `draft`, an outstanding `invited`, an `accepted` speaker
 * awaiting approval, and the `removed` soft-delete tombstone — has NO
 * public document, which is what makes deleteSpeaker's soft-delete
 * fallback hide the speaker everywhere without touching sessions.
 *
 * Idempotent and self-limiting: a write that leaves the projection
 * byte-identical writes nothing, so trigger retries and unrelated speaker
 * churn do not amplify into writes.
 */

const { addressesToLink, linkSpeakerForEmail } = require('./accountLink.cjs');
const { namedSpeakerPhotos, speakerPhotosUsedByContent } = require('./photoOwnership.cjs');
const {
  REBUILD_WAIT_MS, publisherNotificationSecrets, requestSitePublish, resolvePublisherConfig, withPublisherNotifier,
} = require('../cms/publisher.cjs');
const { raiseContentVersions } = require('../cms/contentVersions.cjs');
const { removeObjects, removeListedObjects } = require('../core/storage.cjs');
const { imageSizePaths } = require('shared/imageSizes');
const { buildPublicSpeaker, isPubliclyVisibleSpeaker } = require('shared/speaker');

const SPEAKERS = 'speakers';
const SPEAKERS_PUBLIC = 'speakers_public';

/** Shallow-equal over the projection payload (scalars and a flat map). */
function sameProjection(a, b) {
  if (!a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const left = a[key];
    const right = b[key];
    if (left && right && typeof left === 'object' && typeof right === 'object') {
      if (!sameProjection(left, right)) return false;
      continue;
    }
    if (left !== right) return false;
  }
  return true;
}

/** Drop the fields the projection stamps rather than derives. */
function stripStamps(data) {
  if (!data || typeof data !== 'object') return data;
  const { updatedAt: _updatedAt, speakerId: _speakerId, ...rest } = data;
  return rest;
}

/**
 * Core of the trigger, driven directly by tests with a fake db.
 *
 * The event payload is NOT the input. Trigger deliveries are unordered and
 * may be retried, so projecting the `after` snapshot an event carries can
 * republish a stale state — an approve→remove edit whose older (approved)
 * delivery lands last would put the speaker back on the open web and leave
 * them there, which is precisely the soft delete failing to delete. Every
 * run therefore re-reads `speakers/{speakerId}` inside a transaction and
 * projects whatever is current, with the projection write in the same
 * transaction: the event is a wake-up, not data. Out-of-order and
 * duplicate deliveries then converge on the same document, and the last
 * writer is by definition the one that read the newest source.
 *
 * @param {{ db: object, now?: () => Date, log?: { error: Function } }} deps
 * @returns {(change: { speakerId: string }) =>
 *   Promise<{ action: 'deleted'|'written'|'unchanged' }>}
 */
function createSyncSpeakerPublic({ db, now = () => new Date(), log = console }) {
  return async function syncSpeakerPublic({ speakerId }) {
    if (typeof speakerId !== 'string' || speakerId.length === 0) {
      log.error('syncSpeakerPublic called without a speakerId');
      return { action: 'unchanged' };
    }

    const speakerRef = db.collection(SPEAKERS).doc(speakerId);
    const publicRef = db.collection(SPEAKERS_PUBLIC).doc(speakerId);

    return db.runTransaction(async (tx) => {
      const [speakerSnap, publicSnap] = await Promise.all([tx.get(speakerRef), tx.get(publicRef)]);

      // Gone, or not in a state that publishes: the public document must go
      // with it. A delete of an already-absent doc is a no-op in Firestore,
      // so this needs no existence check — but reporting `unchanged` when
      // there was nothing to delete keeps the return value honest.
      if (!speakerSnap.exists || !isPubliclyVisibleSpeaker(speakerSnap.data())) {
        if (!publicSnap.exists) return { action: 'unchanged' };
        tx.delete(publicRef);
        raiseContentVersions(tx, db, SPEAKERS_PUBLIC);
        return { action: 'deleted' };
      }

      const payload = buildPublicSpeaker(speakerSnap.data());
      if (publicSnap.exists && sameProjection(stripStamps(publicSnap.data()), payload)) {
        return { action: 'unchanged' };
      }
      tx.set(publicRef, { ...payload, speakerId, updatedAt: now() });
      raiseContentVersions(tx, db, SPEAKERS_PUBLIC);
      return { action: 'written' };
    });
  };
}

/**
 * Rebuild the site's built-in copy after the public list of speakers changed,
 * as a content publish does (cms/publish.cjs), so a first paint shows the new
 * speaker (#2253). A site without the publisher gets a row only for a removed
 * speaker: the row marks the copy as old (public/oldCopy.cjs), which a written
 * projection does by itself and a deleted one cannot. A rebuild that
 * was requested and has not started reads this change too, so a burst of
 * edits asks once: the job marks its row `running` before it reads
 * (scripts/publish-site.cjs). `goneSince` is when a hard delete took the public
 * document: a request from after it builds without the speaker, so a retry of
 * the trigger asks for no second one. Never throws: a retry for any other
 * change would find the projection unchanged, and visitors read the live
 * document meanwhile.
 */
async function rebuildForSpeaker({ db, env, now, log, requestPublish, removed, goneSince, ...deps }) {
  const { configured } = resolvePublisherConfig(env);
  if (!configured && !removed) return;
  try {
    const queue = db.collection('cmsPublishQueue');
    const ref = queue.doc();
    const requested = await db.runTransaction(async (tx) => {
      const latest = (await tx.get(queue.orderBy('requestedAt', 'desc').limit(1))).docs[0]?.data();
      const at = now();
      if (latest?.speakers === true && latest.publisher?.invoke?.status !== 'failed') {
        const requestedAt = latest.requestedAt.toMillis?.() ?? latest.requestedAt.getTime();
        const waiting = configured && !latest.publisher?.status && at.getTime() - requestedAt < REBUILD_WAIT_MS;
        if (waiting || requestedAt >= goneSince) return false;
      }
      tx.create(ref, {
        status: 'done', request: {}, speakers: true, progress: {}, plannedChunks: 0,
        requestedAt: at, updatedAt: at, finishedAt: at,
      });
      return true;
    });
    if (requested && configured) await requestPublish({ db, queueId: ref.id, env, now: () => now().getTime(), log, ...deps });
  } catch (err) {
    log.error('onSpeakerWritten could not request a site rebuild', err);
  }
}

/**
 * Delete the photos of a deleted speaker, with their display sizes: anyone who
 * has an address in speaker-photos/ can open it (storage.rules). Only this
 * speaker's own folder, whatever path the record named, because a shared asset
 * is never in it. A photo that a speaker record or site content still names
 * stays. When a speaker was made again with the same id, their new files
 * stay too. A failure is thrown: the trigger runs again, and nothing else
 * would find these files.
 */
async function deleteSpeakerPhotos({ db, getBucket, speakerId, changedAt }) {
  const folder = `speaker-photos/${speakerId}/`;
  const [files] = await getBucket().getFiles({ prefix: folder });
  if (!files.length) return;
  // Read after listing, so a recreation during the list protects its own files.
  const [again, named, usedByContent] = await db.runTransaction((transaction) => Promise.all([
    transaction.get(db.collection(SPEAKERS).doc(speakerId)),
    namedSpeakerPhotos({ db, transaction, path: folder, folder: true }),
    speakerPhotosUsedByContent({
      db, transaction, paths: files.map((file) => file.name),
    }),
  ]), { readOnly: true });
  for (const path of usedByContent) named.add(path);
  const sizesInUse = [...named].map((path) => imageSizePaths(path)?.prefix).filter(Boolean);
  await removeListedObjects(files, (path, file) => named.has(path) || sizesInUse.some((start) => path.startsWith(start))
    || (again.exists && !(Date.parse(file.metadata?.timeCreated) < changedAt)));
}

async function deleteClaimedPhotos({ db, getBucket, speakerId, before, after }) {
  const previous = new Set([before?.headshotPath, before?.pendingEdits?.headshotPath]);
  const current = [after.headshotPath, after.pendingEdits?.headshotPath];
  // The projection has caught up before the usage check. A photo kept for
  // the speaker's remaining queued or live value can be removed when that
  // value later goes away too.
  for (const path of previous) {
    if (typeof path === 'string' && path.startsWith(`speaker-photos/${speakerId}/`)
      && after.headshotDeleteClaims?.includes(path) && !current.includes(path)) {
      await deleteUnreferencedPhoto({ db, getBucket, path });
    }
  }
}

async function deleteUnreferencedPhoto({ db, getBucket, path }) {
  const inUse = await db.runTransaction(async (transaction) => {
    if ((await namedSpeakerPhotos({ db, transaction, path })).has(path)) return true;
    return (await speakerPhotosUsedByContent({ db, transaction, paths: [path] })).length > 0;
  }, { readOnly: true });
  if (inUse) return;
  const bucket = getBucket();
  await bucket.file(path).delete({ ignoreNotFound: true });
  const sizes = imageSizePaths(path);
  if (sizes) await removeObjects(bucket, sizes.prefix);
}

function createSpeakerPhotoCleanup({ db, getBucket }) {
  return async (request) => {
    const { path } = request.data();
    if (typeof path !== 'string' || !path.startsWith('speaker-photos/')) throw new Error('Invalid speaker photo cleanup path');
    await deleteUnreferencedPhoto({ db, getBucket, path });
    await request.ref.delete();
  };
}

/**
 * Core of the trigger: the projection, then the link rule for the addresses
 * this write may have made linkable. `before` and `after` only choose which
 * addresses to look at; the link reads the current records itself. A change
 * the public can see also asks the site publisher for a rebuild, and a hard
 * delete removes the speaker's photos. A soft delete keeps them: it can be
 * taken back (profile.cjs), and a hard delete cannot. `changedAt` is the time
 * of the write in milliseconds, the same on each retry.
 */
function createOnSpeakerWritten({
  db, auth, getBucket, now = () => new Date(), log = console,
  env = process.env, notifyOperator, requestPublish = requestSitePublish,
}) {
  const syncSpeakerPublic = createSyncSpeakerPublic({ db, now, log });
  return async function onSpeakerWritten({ speakerId, before = null, after = null, changedAt }) {
    const projected = await syncSpeakerPublic({ speakerId });
    // A hard delete takes the public document with it (lifecycle.cjs), so the
    // projection has nothing left to remove and reports no change.
    const removed = projected.action === 'deleted' || (after === null && isPubliclyVisibleSpeaker(before));
    const goneSince = projected.action === 'unchanged' ? changedAt : undefined;
    // Before the link: a retry after a failed link finds the projection unchanged.
    if (removed || projected.action !== 'unchanged') {
      await rebuildForSpeaker({ db, env, now, log, requestPublish, notifyOperator, removed, goneSince });
    }
    try {
      for (const email of addressesToLink(before, after)) await linkSpeakerForEmail({ db, auth, email, now });
    } finally {
      if (after === null) await deleteSpeakerPhotos({ db, getBucket, speakerId, changedAt });
      else await deleteClaimedPhotos({ db, getBucket, speakerId, before, after });
    }
    return projected;
  };
}

/** Deployable exports: onSpeakerWritten. */
function buildHandlers() {
  const { onDocumentCreated, onDocumentWritten } = require('firebase-functions/v2/firestore');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  return {
    onSpeakerPhotoCleanupRequested: onDocumentCreated({
      region, retry: true, document: 'speaker_photo_cleanup/{requestId}',
    }, async ({ data }) => {
      if (!data) return;
      const { getDb } = require('../core/firestore.cjs');
      const { getBucket } = require('../core/storage.cjs');
      await createSpeakerPhotoCleanup({ db: getDb(), getBucket })(data);
    }),
    onSpeakerWritten: onDocumentWritten({
      region,
      // Retry on failure. This projection is the ONLY thing that removes a
      // speaker from the public site — §4.3 deliberately leaves no periodic
      // reconciliation to heal it — so a single transient failure on a
      // soft-delete write would leave a removed speaker publicly readable
      // indefinitely. Retries are safe by construction: the handler
      // re-reads the source inside a transaction and writes nothing when
      // the projection is already correct, so a duplicate delivery is a
      // no-op rather than an amplification. (users/projection.cjs's
      // syncUserPublic does not set this; the difference is that a stale
      // users_public heals on the owner's next profile edit, while nothing
      // ever writes a deleted speaker again.)
      retry: true,
      document: 'speakers/{speakerId}',
      secrets: publisherNotificationSecrets(),
    }, async (event) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getBucket } = require('../core/storage.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const { getEventConfig } = require('../core/config.cjs');
      const db = getDb();
      await createOnSpeakerWritten(withPublisherNotifier({ db, auth: getAuth(), getBucket, getConfig: () => getEventConfig({ db }) }))({
        speakerId: event.params.speakerId,
        before: event.data?.before?.data() ?? null,
        after: event.data?.after?.data() ?? null,
        changedAt: Date.parse(event.time),
      });
    }),
  };
}

module.exports = {
  createSpeakerPhotoCleanup,
  createSyncSpeakerPublic,
  createOnSpeakerWritten,
  get handlers() {
    return buildHandlers();
  },
  internals: { sameProjection, stripStamps, SPEAKERS, SPEAKERS_PUBLIC },
};
