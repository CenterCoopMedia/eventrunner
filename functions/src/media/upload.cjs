'use strict';


/**
 * `mediaUpload` and `mediaDelete` (ADR 0001, decision 5) — the server
 * half of the media library.
 *
 * WHY THE BYTES COME THROUGH THE FUNCTION. §8.5 offers two shapes for a
 * server-authorized upload: "either writes through the Admin SDK or returns
 * a short-lived resumable upload URL scoped to one object path". This module
 * takes the first. A resumable-session URL is issued by the bucket, not
 * signed locally, but the alternative form (`getSignedUrl`) needs
 * `iam.serviceAccounts.signBlob` on the runtime service account — a
 * deploy-time IAM grant §8 does not provision, so an upload path built on it
 * would work in the emulator and 403 on a fresh client project. Posting the
 * bytes to an admin-gated endpoint needs no extra IAM, and it lets the
 * server see the size and the content type BEFORE anything lands in the
 * bucket, which a pre-issued URL cannot (the client picks what it PUTs).
 * The cost is the request-size ceiling below.
 *
 * What the endpoint enforces, in order: admin token (core/auth requireAdmin
 * — a verified ID token, never a React conditional), a known folder, a
 * known content type, a size cap, and a filename it derives itself. The
 * client never chooses the object path: it is `{folder}/{assetId}/{name}`
 * with a server-generated assetId, so two uploads of `logo.png` cannot
 * collide and no payload can traverse into another namespace.
 *
 * Object metadata mirrors scripts/lib/branding.cjs's convention: init marks
 * what it seeds with `metadata.seeded = 'true'` and refuses to overwrite
 * anything else, so uploads here stamp `seeded: 'false'` explicitly. An
 * operator re-running `init-event --force` after replacing a logo therefore
 * leaves the replacement alone.
 */

const {
  BOOTSTRAP_UNAVAILABLE, BootstrapUnavailableError, loadBootstrap, requireAdmin, resolveAdminTier, verifyAuthToken,
} = require('../core/auth.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { sendError, badRequest, notFound, methodNotAllowed, internal } = require('../core/errors.cjs');
const { saveNewObject } = require('../core/storage.cjs');
const { MAX_CAPTION_LENGTH, MAX_CREDIT_LENGTH } = require('shared/imageCaption');
const { scanUsage } = require('./usage.cjs');
const { accountOwnsSpeaker } = require('shared/speaker');
const { speakerCreationStamp, requestSpeakerPhotoCleanup } = require('../speakers/photoOwnership.cjs');

/**
 * Storage namespaces the media library owns, and the content types each
 * accepts (§8.5 lists them as `cms-images/**` and `branding/**`).
 *
 * SVG is accepted for `branding/` ONLY. The four seeded placeholder logos
 * are SVG (scripts/lib/branding.cjs), so a client replacing its logo with a
 * PNG-only library would be downgrading its own branding — and the objects
 * are served from the Storage host, a different origin from the site, so a
 * hostile SVG there cannot reach the site's DOM or cookies. `cms-images/`
 * has no such need and does not take the trade: an image dropped into a
 * page body is the surface most editors use most often.
 */
const FOLDERS = Object.freeze({
  'cms-images': Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  branding: Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']),
});

/** Extensions written onto the object path, one per accepted type. */
const EXTENSIONS = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
});

/**
 * 5 MiB of image, which is ~6.7 MB of base64 in the request body — inside
 * the platform's HTTP request limit with room for the JSON envelope, and
 * well above any sensible web image. Profile photos are capped lower
 * (2 MiB) by their own upload endpoint, users/photos.cjs.
 */
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/** Title cap; the alt text cap is shared (shared/imageCaption). */
const { MAX_ALT_LENGTH } = require('shared/imageCaption');

const MAX_TITLE_LENGTH = 200;

const CACHE_CONTROL = 'public, max-age=3600';

/**
 * Branding is the operator's (issue #186 review): the logo slots on
 * config/theme point into `branding/`, so a staff member who could upload
 * there, delete from there, or delete an object a theme slot references
 * would be changing the site's identity without the Branding page. Every
 * media write that touches branding therefore gates at staff and then
 * asks for the operator tier, the same way admin/config.cjs holds the
 * sender block back.
 */
const BRANDING_FOLDER = 'branding';
const BRANDING_REFUSAL = 'branding: operator access required';

/** @param {object} stored a media_assets row @returns {boolean} */
function isBrandingAsset(stored) {
  return stored?.folder === BRANDING_FOLDER
    || (typeof stored?.path === 'string' && stored.path.startsWith(`${BRANDING_FOLDER}/`));
}

/**
 * The one config/event field that is a branding surface: the social
 * sharing card (public/og.cjs reads it after theme.logos.ogDefault).
 * admin/config.cjs holds the same key back from staff.
 */
const OG_IMAGE_FIELD = 'seo.defaultOgImagePath';

/**
 * Whether the usage scan shows an asset on a branding surface: any theme
 * slot, or the social card. Such an asset is branding whatever folder it
 * sits in.
 *
 * @param {Array<{ docPath: string, field?: string }>} references
 * @returns {boolean}
 */
function referencedByBranding(references) {
  return references.some((reference) => typeof reference?.docPath === 'string'
    && (reference.docPath.startsWith('config/theme')
      || (reference.docPath === 'config/event' && reference.field === OG_IMAGE_FIELD)));
}

/**
 * Speaker headshots (ADR 0001, decision 5; issue #22).
 *
 * NOT one of FOLDERS above: this namespace is scoped by `speakerId`, not by
 * a generated `assetId`, and it is not indexed in `media_assets` — a
 * headshot is addressed the same way a profile photo is, straight off
 * `speakers.headshotPath`, and mediaDelete's usage scan has no business
 * over a namespace `speakers/{id}` already owns as a foreign key. Its
 * storage.rules match block is `write: if false` in BOTH directions — the
 * comment there names this handler by design, so the object path and the
 * authorization it enforces are the only things standing between a public
 * `get: if true` namespace and an arbitrary write.
 *
 * SVG is excluded: an SVG served from the bucket is a script-execution
 * surface, and unlike `branding/` there is no seeded placeholder here that
 * needs the format.
 */
const SPEAKER_PHOTO_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);

/** Matches profilePhoto.cjs's input cap for the same class of asset. */
const SPEAKER_PHOTO_MAX_BYTES = 2 * 1024 * 1024;

/** Base64 with optional padding, nothing else. */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * A filename safe to append to an object path: basename only, lowercased,
 * non-alphanumerics collapsed to hyphens, extension forced to match the
 * declared content type. Never trusted for uniqueness — the assetId segment
 * provides that — so a name that sanitizes to nothing simply becomes
 * `asset.<ext>`.
 *
 * @param {unknown} filename
 * @param {string} contentType
 * @returns {string}
 */
function safeObjectName(filename, contentType) {
  const ext = EXTENSIONS[contentType] || 'bin';
  const raw = typeof filename === 'string' ? filename : '';
  const base = raw.split(/[\\/]/).pop() || '';
  const stem = base
    .replace(/\.[^.]*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${stem || 'asset'}.${ext}`;
}

/**
 * Decode the request's base64 payload, refusing anything that is not
 * plainly base64 or that exceeds the cap. The length check runs on the
 * ENCODED string first, so an oversize payload is rejected without
 * allocating its decoded buffer.
 *
 * A `data:` URL prefix is accepted and stripped: it is what a browser's
 * FileReader hands the caller, and rejecting it would only push the same
 * strip into every client.
 *
 * @param {unknown} data
 * @returns {{ ok: true, buffer: Buffer } | { ok: false, message: string }}
 */
function decodeUpload(data) {
  if (typeof data !== 'string' || data.length === 0) {
    return { ok: false, message: 'data: must be a base64-encoded string' };
  }
  const body = data.startsWith('data:') ? data.slice(data.indexOf(',') + 1) : data;
  const compact = body.replace(/\s+/g, '');
  if (!BASE64_RE.test(compact)) {
    return { ok: false, message: 'data: must be a base64-encoded string' };
  }
  // 4 base64 chars → 3 bytes; a cheap upper bound before decoding.
  if ((compact.length / 4) * 3 > MAX_UPLOAD_BYTES + 3) {
    return { ok: false, message: `data: exceeds the ${MAX_UPLOAD_BYTES} byte limit` };
  }
  const buffer = Buffer.from(compact, 'base64');
  if (buffer.length === 0) {
    return { ok: false, message: 'data: decoded to zero bytes' };
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return { ok: false, message: `data: exceeds the ${MAX_UPLOAD_BYTES} byte limit` };
  }
  return { ok: true, buffer };
}

/** @param {unknown} value @param {number} max @returns {string} */
function trimmedText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * Validate one upload request into everything the write needs. Pure —
 * every rejection names the offending field, matching the message contract
 * adminApi.js splits on.
 *
 * @param {object} body
 * @param {() => string} newId
 * @returns {{ ok: true, asset: object, buffer: Buffer } |
 *            { ok: false, message: string }}
 */
function validateUpload(body, newId) {
  if (!isPlainObject(body)) return { ok: false, message: 'body: must be a JSON object' };

  const folder = typeof body.folder === 'string' ? body.folder.trim() : '';
  if (!Object.prototype.hasOwnProperty.call(FOLDERS, folder)) {
    return {
      ok: false,
      message: `folder: must be one of ${Object.keys(FOLDERS).join(', ')}`,
    };
  }

  const contentType = typeof body.contentType === 'string' ? body.contentType.trim() : '';
  if (!FOLDERS[folder].includes(contentType)) {
    return {
      ok: false,
      message: `contentType: ${folder} accepts ${FOLDERS[folder].join(', ')}`,
    };
  }

  const decoded = decodeUpload(body.data);
  if (!decoded.ok) return decoded;

  const alt = trimmedText(body.alt, MAX_ALT_LENGTH);
  const title = trimmedText(body.title, MAX_TITLE_LENGTH);
  const caption = trimmedText(body.caption, MAX_CAPTION_LENGTH);
  const credit = trimmedText(body.credit, MAX_CREDIT_LENGTH);
  const assetId = newId();
  const name = safeObjectName(body.filename, contentType);

  return {
    ok: true,
    buffer: decoded.buffer,
    asset: {
      assetId,
      // The client never supplies this. A server-built path is what keeps
      // `folder: 'cms-images'` from being talked into `../branding`.
      path: `${folder}/${assetId}/${name}`,
      folder,
      filename: name,
      contentType,
      size: decoded.buffer.length,
      alt,
      title,
      ...(caption ? { caption } : {}),
      ...(credit ? { credit } : {}),
    },
  };
}

/**
 * Write the object, then index it. In that order on purpose: an object with
 * no row is invisible in the library and costs storage, while a row with no
 * object renders as a broken image on a live page. If the row fails, the
 * object is removed again (best effort) so neither state persists.
 *
 * @param {{ db: object, bucket: object, asset: object, buffer: Buffer,
 *           actor: { uid: string, email: string }, now?: () => number,
 *           log?: Pick<Console,'warn'|'error'> }} args
 * @returns {Promise<object>} the stored asset row, with its id
 */
async function storeAsset({ db, bucket, asset, buffer, actor, now = Date.now, log = console }) {
  const at = new Date(now());
  const file = bucket.file(asset.path);
  await saveNewObject(file, buffer, {
    contentType: asset.contentType,
    metadata: {
      contentType: asset.contentType,
      cacheControl: CACHE_CONTROL,
      metadata: {
        // scripts/lib/branding.cjs overwrites ONLY objects stamped
        // seeded='true'. Stamping 'false' here (rather than omitting it)
        // states the provenance explicitly: an init --force re-run must
        // never replace a logo an admin uploaded.
        seeded: 'false',
        uploadedBy: actor.email,
        assetId: asset.assetId,
      },
    },
  });

  const row = {
    path: asset.path,
    folder: asset.folder,
    filename: asset.filename,
    contentType: asset.contentType,
    size: asset.size,
    alt: asset.alt,
    title: asset.title,
    ...(asset.caption ? { caption: asset.caption } : {}),
    ...(asset.credit ? { credit: asset.credit } : {}),
    uploadedBy: actor.email,
    uploadedByUid: actor.uid,
    createdAt: at,
    updatedAt: at,
    updatedBy: actor.email,
  };
  try {
    // Caption and credit are public; media_captions is the copy pages read.
    const batch = db.batch();
    batch.set(db.collection('media_assets').doc(asset.assetId), row);
    if (row.caption || row.credit) {
      batch.set(db.collection('media_captions').doc(asset.assetId), { caption: row.caption ?? '', credit: row.credit ?? '' });
    }
    await batch.commit();
  } catch (err) {
    try {
      await file.delete();
    } catch (cleanupErr) {
      log.warn('media upload rollback failed; orphaned object left in the bucket', cleanupErr);
    }
    throw err;
  }
  return { id: asset.assetId, ...row };
}

/** `mediaUpload`: POST a base64 image, get back the indexed asset. */
function createMediaUploadHandler({
  db,
  bucket,
  auth,
  getConfig,
  now = Date.now,
  newId = () => require('node:crypto').randomBytes(12).toString('hex'),
  log = console,
}) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const verdict = validateUpload(req.body, newId);
    if (!verdict.ok) return badRequest(res, verdict.message);
    if (verdict.asset.folder === BRANDING_FOLDER && gate.tier !== 'operator') {
      return sendError(res, 403, 'forbidden', BRANDING_REFUSAL);
    }

    const actor = { uid: gate.uid, email: gate.email };
    let asset;
    try {
      asset = await storeAsset({
        db,
        bucket,
        asset: verdict.asset,
        buffer: verdict.buffer,
        actor,
        now,
        log,
      });
    } catch (err) {
      log.error('mediaUpload failed', err);
      return internal(res, 'The file could not be uploaded. Keep this page open and contact support for help.');
    }

    await logAdminAction({
      db,
      action: 'mediaUpload',
      docPath: `media_assets/${asset.id}`,
      actor,
      now,
      log,
    });
    res.status(200).json({ asset });
  };
}

async function removeMediaFile({ db, bucket, ref, path, batch = db.batch() }) {
  // A half-finished delete can resume after Storage has removed the object.
  if (path) await bucket.file(path).delete({ ignoreNotFound: true });
  batch.delete(ref);
  batch.delete(db.collection('media_captions').doc(ref.id));
  await batch.commit();
}

/** The usage list the page reviewed, as sorted keys, or null when none was sent. */
function readReviewedUsage(value) {
  if (!Array.isArray(value)) return null;
  const keys = [];
  for (const entry of value) {
    if (typeof entry?.docPath !== 'string' || typeof entry?.field !== 'string') return null;
    keys.push(JSON.stringify([entry.docPath, entry.field]));
  }
  return keys.sort();
}

function sameUsage(reviewedKeys, references) {
  if (reviewedKeys === null) return false;
  const current = references.map(({ docPath, field }) => JSON.stringify([docPath, field])).sort();
  return current.length === reviewedKeys.length && current.every((key, index) => key === reviewedKeys[index]);
}

/**
 * `mediaDelete`: remove an asset and its object.
 *
 * Refuses by default when the scan finds the path referenced anywhere
 * (§9 "so deletion can warn"), answering 409 with the reference list so the
 * UI can show WHERE it is used. `{ force: true }` is the admin saying they
 * read the list — the same two-step the CMS delete flow uses, not a silent
 * cascade that blanks a live page.
 */
function createMediaDeleteHandler({ db, bucket, auth, getConfig, now = Date.now, log = console }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const assetId = typeof req.body?.assetId === 'string' ? req.body.assetId.trim() : '';
    if (!assetId || assetId.includes('/')) return badRequest(res, 'assetId: required');
    const force = req.body?.force === true;
    const reviewedUsage = readReviewedUsage(req.body?.reviewedUsage);

    const ref = db.collection('media_assets').doc(assetId);
    let snap;
    try {
      snap = await ref.get();
    } catch (err) {
      log.error('mediaDelete could not read the asset', err);
      return internal(res, 'The file could not be deleted. Keep this page open and contact support for help.');
    }
    // Already gone: an earlier press deleted it, so this one gets the same
    // success and records nothing (#1790).
    if (!snap.exists) return res.status(200).json({ assetId, path: '', usage: [] });
    const stored = snap.data() || {};
    const path = typeof stored.path === 'string' ? stored.path : '';
    const operator = gate.tier === 'operator';
    if (isBrandingAsset(stored) && !operator) return sendError(res, 403, 'forbidden', BRANDING_REFUSAL);

    let references = [];
    if (path) {
      try {
        const usage = await scanUsage({ db, paths: [path] });
        references = usage[path] ?? [];
      } catch (err) {
        // A scan that cannot run is not permission to delete blindly: the
        // whole point of the warning is that the admin sees the references
        // first. Only --force gets past it, and only for an operator — a
        // staff member cannot prove the asset is not a theme slot's.
        log.error('mediaDelete usage scan failed', err);
        if (!force || !operator) return internal(res, 'The file could not be checked for usage. Keep this page open and contact support for help.');
      }
    }
    // A theme slot's asset is branding whatever folder it sits in, and
    // force does not change whose it is.
    if (!operator && referencedByBranding(references)) {
      return sendError(res, 403, 'forbidden', BRANDING_REFUSAL);
    }
    if (references.length > 0 && !force) {
      return res.status(409).json({
        error: {
          code: 'asset-in-use',
          message: `That asset is used by ${references.length} document${
            references.length === 1 ? '' : 's'
          }. Delete it anyway to remove it from the library and the bucket.`,
        },
        usage: references,
      });
    }
    // A forced delete breaks the references the admin reviewed, and only
    // those (#1790): the page sends the list it showed. A reference added
    // since then is refused with the new list, so the admin reviews it.
    if (references.length > 0 && !sameUsage(reviewedUsage, references)) {
      return res.status(409).json({
        error: {
          code: 'usage-changed',
          message: 'Where this file is used changed after you checked. Review the new list, then delete again.',
        },
        usage: references,
      });
    }

    let gone = false;
    try {
      await db.runTransaction(async (tx) => {
        const current = await tx.get(ref);
        if (!current.exists) {
          gone = true;
          return;
        }
        // The row stays available for an idempotent retry if Storage fails.
        if (current.data().deleting !== true) tx.update(ref, { deleting: true });
      });
      if (!gone) await removeMediaFile({ db, bucket, ref, path });
    } catch (err) {
      log.error('mediaDelete failed', err);
      return internal(res, 'The file could not be deleted. Keep this page open and contact support for help.');
    }
    if (gone) return res.status(200).json({ assetId, path, usage: references });

    await logAdminAction({
      db,
      action: 'mediaDelete',
      docPath: `media_assets/${assetId}`,
      actor: { uid: gate.uid, email: gate.email },
      now,
      log,
    });
    res.status(200).json({ assetId, path, usage: references });
  };
}

/**
 * Write a speaker's headshot object at a FRESH versioned path —
 * `speaker-photos/{speakerId}/{assetId}/{name}`, the same shape mediaUpload
 * uses for cms-images/branding (issue #22 review finding P1-2).
 *
 * NOT a fixed `speaker-photos/{speakerId}/photo.<ext>` path, on purpose:
 * that path IS `speakers.headshotPath` the moment it is approved and
 * published, so a fixed path would mean choosing a file in the wizard
 * overwrites the LIVE public object instantly — before the speaker ever
 * clicks "Save", and even if they abandon the edit. A versioned path is an
 * ordinary orphan-until-referenced upload, exactly like the media library's:
 * invisible until `headshotPath` is saved to point at it (and, once a
 * speaker is `approved`, until an admin applies the staged edit — see
 * profile.cjs's applyApplySpeakerPendingEdits, which is what deletes the
 * now-superseded old object once the new one actually goes live).
 *
 * @param {{ bucket: object, speakerId: string, contentType: string,
 *           buffer: Buffer, filename: unknown, speakerCreated?: string|null,
 *           newId?: () => string }} args
 * @returns {Promise<{ path: string }>}
 */
async function storeSpeakerPhoto({
  bucket,
  speakerId,
  contentType,
  buffer,
  filename,
  speakerCreated,
  newId = () => require('node:crypto').randomBytes(12).toString('hex'),
}) {
  const assetId = newId();
  const name = safeObjectName(filename, contentType);
  const path = `speaker-photos/${speakerId}/${assetId}/${name}`;
  // speaker-photos allows public get, and a public get returns custom
  // metadata. Do not stamp the uploader email (or any account identifier)
  // on the object. Issue #362.
  await saveNewObject(bucket.file(path), buffer, {
    contentType,
    metadata: {
      contentType,
      cacheControl: CACHE_CONTROL,
      ...(speakerCreated ? { metadata: { speakerCreated } } : {}),
    },
  });
  return { path };
}

// A non-expiring budget bounds abandoned objects as well as processing work.
// This server-only collection is covered by firestore.rules' deny-all fallback.
// Charge before storage, including failed saves: an ambiguous storage failure
// may already have created an object. Deletion must not replenish the budget.
// Operators may reset a budget only after auditing/removing abandoned objects.
const SPEAKER_PHOTO_UPLOAD_LIMIT = 100;

/**
 * `speakerPhotoUpload`: POST a base64 image for a speaker's headshot.
 *
 * Authorized two ways, checked in this order: an admin of either tier
 * (the same `config/bootstrap` check `requireAdmin` runs, through
 * `resolveAdminTier`, inlined here so a non-admin does not pay for an
 * admin-only rejection path), or the
 * speaker who OWNS the record — `speakers/{speakerId}.uid` equals the
 * caller's uid, the same pair `functions/src/speakers/profile.cjs`'s
 * `updateOwnSpeakerProfile` checks. Nobody else may reach the object path,
 * which is what makes storage.rules' `write: if false` on `speaker-photos/`
 * safe to leave permanently closed to clients.
 *
 * The response carries only `{ path }` — the wizard sets it as the form's
 * `headshotPath` and saves it through `updateOwnSpeakerProfile`, the same
 * "upload lands before the record is saved" ordering `ProfilePhotoField`
 * uses for attendee photos (an object with no record pointing at it is
 * cheap and invisible; a saved path with no object is a broken image).
 */
function createSpeakerPhotoUploadHandler({
  db,
  bucket,
  auth,
  getConfig,
  newId = () => require('node:crypto').randomBytes(12).toString('hex'),
  log = console,
}) {
  return async function speakerPhotoUpload(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

    const decoded = await verifyAuthToken({ auth }, req);
    if (!decoded?.uid) return sendError(res, 401, 'unauthorized', 'Authentication required.');

    const speakerId = typeof req.body?.speakerId === 'string' ? req.body.speakerId.trim() : '';
    if (!speakerId || speakerId.includes('/')) return badRequest(res, 'speakerId: required, without slashes');

    let isAdmin = false;
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
    if (email && decoded.email_verified === true) {
      try {
        isAdmin = resolveAdminTier(await loadBootstrap({ db, getConfig }), email) !== null;
      } catch (err) {
        if (err instanceof BootstrapUnavailableError) {
          return sendError(res, BOOTSTRAP_UNAVAILABLE.status, BOOTSTRAP_UNAVAILABLE.code, BOOTSTRAP_UNAVAILABLE.message);
        }
        throw err;
      }
    }

    const speakerRef = db.collection('speakers').doc(speakerId);
    const speakerSnap = await speakerRef.get();
    const speaker = speakerSnap.exists ? (speakerSnap.data() || {}) : null;
    // A missing speaker and someone else's speaker answer the same way.
    // Issue #361.
    if (!isAdmin && !accountOwnsSpeaker(speaker, decoded.uid)) {
      return sendError(res, 403, 'forbidden', 'You may only upload a photo for your own speaker profile.');
    }
    // An editor left open on a deleted speaker: a photo stored now would stay
    // public, because the delete already removed the folder.
    if (!speaker) return notFound(res, 'This speaker is not in the list any more, so the photo was not saved.');

    const contentType = typeof req.body?.contentType === 'string' ? req.body.contentType.trim() : '';
    if (!SPEAKER_PHOTO_TYPES.includes(contentType)) {
      return badRequest(res, `contentType: must be one of ${SPEAKER_PHOTO_TYPES.join(', ')}`);
    }
    const decodedUpload = decodeUpload(req.body?.data);
    if (!decodedUpload.ok) return badRequest(res, decodedUpload.message);
    // A photo of EXACTLY the cap is refused, the same as the attendee
    // photo upload (users/photos.cjs), so the two paths agree.
    if (decodedUpload.buffer.length >= SPEAKER_PHOTO_MAX_BYTES) {
      return badRequest(res, `data: must be under ${SPEAKER_PHOTO_MAX_BYTES} bytes`);
    }

    let stored;
    try {
      const budgetRef = db.collection('speaker_photo_upload_budgets').doc(speakerId);
      const reserved = await db.runTransaction(async (tx) => {
        const snap = await tx.get(budgetRef);
        const count = snap.exists ? snap.data().count : 0;
        // Corrupt counters fail closed rather than silently resetting a budget.
        if (!Number.isSafeInteger(count) || count < 0 || count >= SPEAKER_PHOTO_UPLOAD_LIMIT) return false;
        tx.set(budgetRef, { count: count + 1 });
        return true;
      });
      if (!reserved) {
        return sendError(res, 429, 'photo-upload-limit', 'Photo upload limit reached. Contact an event organizer.');
      }
      stored = await storeSpeakerPhoto({
        bucket,
        speakerId,
        contentType,
        buffer: decodedUpload.buffer,
        filename: req.body?.filename,
        speakerCreated: speakerCreationStamp(speakerSnap),
        newId,
      });
      // A delete can sweep the folder while Storage is still finishing this
      // upload. Only this upload's fresh object belongs to this request.
      const latest = await speakerRef.get();
      if (!latest.exists || (speakerSnap.createTime && !speakerSnap.createTime.isEqual(latest.createTime))) {
        try {
          await bucket.file(stored.path).delete({ ignoreNotFound: true });
        } catch {
          // The speaker delete event already ran. Persist the failed cleanup
          // so a Storage outage cannot leave an object with no speaker.
          await requestSpeakerPhotoCleanup(db, stored.path);
        }
        return notFound(res, 'This speaker is not in the list any more, so the photo was not saved.');
      }
    } catch (err) {
      log.error('speakerPhotoUpload failed', err);
      return internal(res, 'The photo could not be uploaded. Keep this page open and contact support for help.');
    }
    res.status(200).json({ path: stored.path });
  };
}

/**
 * `speakerPhotoDelete`: remove one object under a speaker's own
 * `speaker-photos/{speakerId}/` prefix (issue #22 review finding P2-3).
 *
 * Exists because deferred deletion — "delete the OLD object once a save no
 * longer points at it", the same rule ProfilePhotoField follows for
 * attendee photos — needs a delete PATH for a namespace storage.rules
 * closes to every client (`write, delete: if false`). Without this, a
 * removed or replaced headshot stayed in the bucket, publicly readable
 * (`allow get: if true`), forever.
 *
 * Same two-way authorization as the upload: an admin, or the speaker who
 * owns the record. The path is additionally checked to actually be under
 * THIS speaker's prefix — belt-and-suspenders against a caller (or a client
 * bug) naming a path outside their own folder, since the object's speakerId
 * segment is client-supplied even though the caller is authorized for that
 * segment specifically.
 *
 * The in-use check and the delete claim share one transaction. A one-time
 * read can miss a public projection that still names the object, and it can
 * miss a second tab that saves the same path again before Storage deletes
 * it. `headshotDeleteClaims` is an array because a Storage path contains
 * slashes, which Firestore rejects in a field name. The claim stays after a
 * successful delete. A failed delete clears it so a later save is not stuck.
 */
function photoDeleteClaims(stored) {
  if (!Array.isArray(stored?.headshotDeleteClaims)) return [];
  return stored.headshotDeleteClaims.filter((item) => typeof item === 'string');
}

function speakerNamesPhoto(stored, path) {
  if (!stored) return false;
  if (stored.headshotPath === path) return true;
  const pending = stored.pendingEdits;
  return Boolean(pending) && typeof pending === 'object' && pending.headshotPath === path;
}

function publicNamesPhoto(publicData, path) {
  return Boolean(publicData) && publicData.headshotPath === path;
}

function httpFailure(status, code, message) {
  const err = new Error(code);
  err.http = { status, code, message };
  return err;
}

function createSpeakerPhotoDeleteHandler({ db, bucket, auth, getConfig, log = console }) {
  return async function speakerPhotoDelete(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

    const decoded = await verifyAuthToken({ auth }, req);
    if (!decoded?.uid) return sendError(res, 401, 'unauthorized', 'Authentication required.');

    const speakerId = typeof req.body?.speakerId === 'string' ? req.body.speakerId.trim() : '';
    if (!speakerId) return badRequest(res, 'speakerId: required');
    const path = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
    const prefix = `speaker-photos/${speakerId}/`;
    if (!path || !path.startsWith(prefix) || path.includes('..')) {
      return badRequest(res, `path: must be under ${prefix}`);
    }

    let isAdmin = false;
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
    if (email && decoded.email_verified === true) {
      try {
        isAdmin = resolveAdminTier(await loadBootstrap({ db, getConfig }), email) !== null;
      } catch (err) {
        if (err instanceof BootstrapUnavailableError) {
          return sendError(res, BOOTSTRAP_UNAVAILABLE.status, BOOTSTRAP_UNAVAILABLE.code, BOOTSTRAP_UNAVAILABLE.message);
        }
        throw err;
      }
    }
    const speakerRef = db.collection('speakers').doc(speakerId);
    const publicRef = db.collection('speakers_public').doc(speakerId);
    let claimed = false;
    try {
      await db.runTransaction(async (tx) => {
        // Reset on every attempt. A conflict discards the previous write,
        // so a flag set by the failed attempt must not survive the retry.
        claimed = false;
        const snap = await tx.get(speakerRef);
        const stored = snap.exists ? (snap.data() || {}) : null;
        if (!isAdmin) {
          if (!accountOwnsSpeaker(stored, decoded.uid)) {
            throw httpFailure(403, 'forbidden', 'You may only delete a photo from your own speaker profile.');
          }
        }
        const publicSnap = await tx.get(publicRef);
        const publicData = publicSnap.exists ? (publicSnap.data() || {}) : null;
        // Live field, queued edit, or the public projection. The projection
        // lags the canonical write, and attendees still load it (issue #392).
        if (speakerNamesPhoto(stored, path) || publicNamesPhoto(publicData, path)) {
          throw httpFailure(409, 'photo-in-use', 'That photo is still on the speaker profile.');
        }
        // No speaker document: an admin may delete an unreferenced object.
        // Do not create a document only to store the claim.
        if (!stored) return;
        const claims = photoDeleteClaims(stored);
        if (!claims.includes(path)) {
          tx.set(speakerRef, { headshotDeleteClaims: [...claims, path] }, { merge: true });
        }
        claimed = true;
      });
    } catch (err) {
      if (err?.http) return sendError(res, err.http.status, err.http.code, err.http.message);
      throw err;
    }

    try {
      // ignoreNotFound: an object already gone (a retried request, or the
      // caller's own baseline pointing at something never actually
      // uploaded) must not surface as a failure to a caller only trying to
      // clean up.
      await bucket.file(path).delete({ ignoreNotFound: true });
    } catch (err) {
      log.error('speakerPhotoDelete failed', err);
      if (claimed) {
        try {
          await db.runTransaction(async (tx) => {
            const snap = await tx.get(speakerRef);
            if (!snap.exists) return;
            const claims = photoDeleteClaims(snap.data() || {});
            if (!claims.includes(path)) return;
            tx.set(speakerRef, {
              headshotDeleteClaims: claims.filter((item) => item !== path),
            }, { merge: true });
          });
        } catch (clearErr) {
          log.error('speakerPhotoDelete claim release failed', clearErr);
        }
      }
      return internal(res, 'The photo could not be deleted. Keep this page open and contact support for help.');
    }
    res.status(200).json({ path, deleted: true });
  };
}

function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { withMediaDeps } = require('./deps.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  return {
    mediaUpload: onRequest({ region, memory: '512MiB' }, withMediaDeps(createMediaUploadHandler)),
    mediaDelete: onRequest({ region }, withMediaDeps(createMediaDeleteHandler)),
    speakerPhotoUpload: onRequest({ region, memory: '512MiB' }, withMediaDeps(createSpeakerPhotoUploadHandler)),
    speakerPhotoDelete: onRequest({ region }, withMediaDeps(createSpeakerPhotoDeleteHandler)),
  };
}

module.exports = {
  createMediaUploadHandler,
  createMediaDeleteHandler,
  createSpeakerPhotoUploadHandler,
  createSpeakerPhotoDeleteHandler,
  storeAsset,
  removeMediaFile,
  storeSpeakerPhoto,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    isBrandingAsset,
    referencedByBranding,
    BRANDING_FOLDER,
    BRANDING_REFUSAL,
    validateUpload,
    decodeUpload,
    safeObjectName,
    trimmedText,
    FOLDERS,
    EXTENSIONS,
    MAX_UPLOAD_BYTES,
    MAX_ALT_LENGTH,
    MAX_TITLE_LENGTH,
    CACHE_CONTROL,
    SPEAKER_PHOTO_TYPES,
    SPEAKER_PHOTO_MAX_BYTES,
  },
};
