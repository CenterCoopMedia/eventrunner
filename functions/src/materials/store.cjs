'use strict';

const { mergeOpenedFields, ConfirmationConflict } = require('../core/confirmation.cjs');
const { AlreadyCreatedError, isCreateId, requireFirstCreate } = require('../core/createOnce.cjs');

const { createHash, randomUUID } = require('node:crypto');

/**
 * Session materials — canonical CRUD (issue #23).
 *
 * Two collections, not four: `session_materials/{id}` is the server-only
 * canonical record (every field, including the link URL, lives here —
 * `allow read, write: if false` in firestore.rules); `session_materials_public/{id}`
 * is a trigger-maintained projection (functions/src/materials/projection.cjs)
 * carrying exactly `{ sessionId, type, filename, reviewStatus }` for
 * approved materials. The per-session cap that used to need its own
 * `session_material_counts` collection is now `cmsSchedule/{sessionId}.materialCount`,
 * kept in the SAME transaction as the material write — no reconciler,
 * because there is no second document to drift.
 *
 * `session-materials/{sessionId}/{allPaths}` Storage writes stay closed to
 * every client (ADR 0001, decision 5). `uploadSessionMaterialBytes` therefore accepts
 * the speaker's bounded base64 payload, writes it through the Admin SDK to
 * a server-derived path, and registers that path through the same
 * `uploadSessionMaterial` primitive operator tooling already uses. A link
 * material (`addSessionMaterialLink`) needs no Storage interaction.
 *
 * **Who may write (judgment call — the spec table names the exports but not
 * the write ACL; this mirrors §3.4's `hasAttendeeAccess`-adjacent posture
 * for speaker-authored content elsewhere in the port):**
 *   - create (`addSessionMaterialLink`, `uploadSessionMaterial`): an admin,
 *     or a signed-in speaker whose `speakerId` appears in the session's
 *     `speakerIds` (cmsSchedule) — a speaker may only submit for their own
 *     session.
 *   - update (`updateSessionMaterial`): an admin (any field), or the
 *     submitting speaker while the material is still `pending` — once a
 *     material has been reviewed, only an admin may change it. This keeps a
 *     speaker from silently altering a link after admin sign-off.
 *   - delete (`deleteSessionMaterial`): an admin, or the submitting speaker
 *     for their own material at any review status (withdrawing a submission
 *     is always allowed, the same way a bookmark owner may always unbookmark).
 *
 * An admin's create, update, or delete writes an `admin_logs` row naming
 * the material and its session, never its file or link. A speaker's own
 * write is not an admin action and writes none.
 *
 * **The URL-shaped-filename scrub is applied here, at the write path**
 * (`scrubLinkLabel`, packages/shared/src/urlSafety.cjs) — a link material
 * whose trimmed label is empty or URL-shaped is stored with
 * `filename: 'External link'`. This is layer one of the two-layer defense;
 * the projection trigger (materials/projection.cjs) re-applies the same
 * scrub on every write, including Admin SDK writes that bypass this module
 * entirely.
 */

const { scrubLinkLabel, isSafeUrl } = require('shared/urlSafety');
const {
  MAX_MATERIAL_FILE_BYTES,
  MAX_MATERIAL_FILENAME_LENGTH,
  MaterialFileTooLargeError,
  MaterialFileSizeUnavailableError,
  isSessionMaterialStoragePath,
  requireAllowedMaterialFileSize,
} = require('./policy.cjs');
const {
  sendError,
  badRequest,
  notFound,
  forbidden,
  methodNotAllowed,
  internal,
} = require('../core/errors.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { requireSeenMaterial } = require('./review.cjs');

const SESSIONS = 'cmsSchedule';
const MATERIALS = 'session_materials';

/** Base64 with optional padding, nothing else. */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const CONTENT_TYPE_RE = /^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+$/i;
const PRIVATE_CACHE_CONTROL = 'private, max-age=0, no-store';
const UPLOAD_ATTEMPT_METADATA_KEY = 'eventrunnerUploadAttempt';

function hasControlCharacter(value) {
  return [...value].some((character) => {
    const code = character.codePointAt(0);
    return code <= 31 || code === 127;
  });
}

function normalizeFileMaterialFilename(filename, { fallback } = {}) {
  const normalized = typeof filename === 'string' ? filename.trim() : '';
  if (!normalized && fallback) return fallback;
  if (
    !normalized
    || normalized.length > MAX_MATERIAL_FILENAME_LENGTH
    || hasControlCharacter(normalized)
  ) {
    throw new InvalidMaterialUploadError(
      `filename: must be 1-${MAX_MATERIAL_FILENAME_LENGTH} characters without control characters.`,
    );
  }
  return normalized;
}

function storageErrorHasStatus(error, status) {
  return Number(error?.code) === status || Number(error?.response?.status) === status;
}

/** Whether the object at the path is the one this upload wrote. Unknown counts as no. */
async function holdsUpload(file, uploadAttempt) {
  try {
    const [metadata] = await file.getMetadata();
    return metadata?.metadata?.[UPLOAD_ATTEMPT_METADATA_KEY] === uploadAttempt;
  } catch {
    return false;
  }
}

async function removeOwnedUpload({ file, uploadAttempt, log }) {
  try {
    const [metadata] = await file.getMetadata();
    if (metadata?.metadata?.[UPLOAD_ATTEMPT_METADATA_KEY] !== uploadAttempt) return;
    if (metadata.generation == null) {
      log.error('uploadSessionMaterial: could not verify the unregistered object generation');
      return;
    }
    await file.delete({
      ignoreNotFound: true,
      ifGenerationMatch: metadata.generation,
    });
  } catch (cleanupError) {
    if (storageErrorHasStatus(cleanupError, 404)) return;
    log.error('uploadSessionMaterial: failed to remove an unregistered object', cleanupError);
  }
}

/**
 * Per-session cap on the number of materials (spec: "the per-session cap
 * moves to a materialCount field", §4.4 — the ADR names the field but not
 * the number; the reference implementation's four-collection design had
 * one too, and this is a judgment call on the value, chosen generously for
 * a conference session's realistic slide-deck/handout/link count while
 * still bounding `listSessionMaterials`' response size and the projection
 * trigger's fan-out). Enforced INSIDE the create transaction so a burst of
 * concurrent creates cannot all read the same under-cap count and all
 * commit.
 */
const MAX_MATERIALS_PER_SESSION = 25;

class SessionNotFoundError extends Error {
  constructor(sessionId) {
    super(`cmsSchedule/${sessionId} does not exist or is not visible`);
    this.name = 'SessionNotFoundError';
  }
}

class MaterialNotFoundError extends Error {
  constructor(materialId) {
    super(`session_materials/${materialId} does not exist`);
    this.name = 'MaterialNotFoundError';
  }
}

/** Thrown when the caller is neither admin nor a speaker of the session. */
class NotAuthorizedError extends Error {
  constructor(message = 'Not authorized to manage materials for this session.') {
    super(message);
    this.name = 'NotAuthorizedError';
  }
}

/**
 * Thrown when a link material's `url` is not a safe http(s) target. The
 * `url:` prefix names the field, so the admin form marks and links it
 * (adminApi fieldErrorsOf, #2616).
 */
class InvalidUrlError extends Error {
  constructor(message = 'url: must be an http:// or https:// address.') {
    super(message);
    this.name = 'InvalidUrlError';
  }
}

/** Thrown when a session is already at MAX_MATERIALS_PER_SESSION. */
class MaterialCapExceededError extends Error {
  // The words name no internal id; people read them on the form (#2616).
  constructor() {
    super(`This session already has the maximum of ${MAX_MATERIALS_PER_SESSION} materials. Remove one to add another.`);
    this.name = 'MaterialCapExceededError';
  }
}

/** Thrown when a file is not under its session's Storage folder. */
class InvalidStoragePathError extends Error {
  constructor(sessionId) {
    super(`storagePath: must be inside session-materials/${sessionId}/`);
    this.name = 'InvalidStoragePathError';
  }
}

class InvalidMaterialUploadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidMaterialUploadError';
  }
}

/** Thrown when registration names no object in Storage. */
class MaterialFileNotFoundError extends Error {
  constructor() {
    super('storagePath: no file exists at this path.');
    this.name = 'MaterialFileNotFoundError';
  }
}

/** True when `speakerId` appears in the session doc's `speakerIds` array. */
function isSpeakerOfSession(sessionData, speakerId) {
  if (!speakerId || !sessionData) return false;
  const ids = Array.isArray(sessionData.speakerIds) ? sessionData.speakerIds : [];
  return ids.includes(speakerId);
}

/**
 * Create a link-type material. Runs the session existence check, the
 * write-path filename scrub, and the `materialCount` increment all inside
 * one transaction.
 *
 * @param {{ db: object, sessionId: string, url: string, label: string,
 *           actor: { uid: string, email?: string|null, isAdmin: boolean, speakerId: string|null },
 *           now?: () => number }} args
 * @returns {Promise<{ id: string, material: object }>}
 */
async function addSessionMaterialLink({ db, sessionId, url, label, createId, actor, now = Date.now }) {
  // Server-side protocol allowlist (spec's isSafeUrl, shared/urlSafety) —
  // a client-only check would let javascript:/data:/file: through a
  // hand-crafted request, get stored, get approved, and eventually reach
  // window.open post-embargo. Checked here, before the transaction: it is
  // a pure format check, independent of any stored state.
  if (!isSafeUrl(url)) throw new InvalidUrlError();
  return createMaterial({
    db,
    sessionId,
    actor,
    now,
    createId,
    type: 'link',
    url,
    storagePath: null,
    filename: scrubLinkLabel(label),
  });
}

/**
 * Register metadata for a file material whose bytes already exist at
 * `storagePath` (this function verifies but never writes the Storage
 * object). These objects stay operator-managed when the material is
 * deleted. File material filenames are NOT scrubbed:
 * a URL-shaped filename like `slides.pdf` is a display label,
 * not a secret, because the bytes are always signed-URL gated.
 *
 * @param {{ db: object, bucket: object, sessionId: string, storagePath: string, filename: string,
 *           actor: { uid: string, email?: string|null, isAdmin: boolean, speakerId: string|null },
 *           now?: () => number }} args
 * @returns {Promise<{ id: string, material: object }>}
 */
async function uploadSessionMaterial({
  db,
  bucket,
  sessionId,
  storagePath,
  filename,
  createId,
  actor,
  now = Date.now,
  managedStorageObject = false,
}) {
  if (!isSessionMaterialStoragePath(storagePath, sessionId)) {
    throw new InvalidStoragePathError(sessionId);
  }
  // Check authorization before Storage so a caller cannot use registration
  // errors to probe files for a session they do not own. The transaction
  // below repeats this check so a session change cannot race the write.
  const sessionSnap = await db.collection(SESSIONS).doc(sessionId).get();
  assertMaterialCreateAllowed({ sessionSnap, sessionId, actor });
  const normalizedFilename = normalizeFileMaterialFilename(filename, { fallback: 'Untitled file' });

  const file = bucket.file(storagePath);
  const [exists] = await file.exists();
  if (!exists) throw new MaterialFileNotFoundError();
  const [metadata] = await file.getMetadata();
  requireAllowedMaterialFileSize(metadata?.size);

  return createMaterial({
    db,
    sessionId,
    actor,
    now,
    createId,
    type: 'file',
    url: null,
    storagePath,
    filename: normalizedFilename,
    managedStorageObject,
  });
}

/** Decode one browser upload without allocating a buffer above the file cap. */
function decodeMaterialUpload(data) {
  if (typeof data !== 'string' || data.length === 0 || data.length % 4 !== 0) {
    throw new InvalidMaterialUploadError('data: must be a base64-encoded string.');
  }
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const decodedSize = (data.length / 4) * 3 - padding;
  if (decodedSize > MAX_MATERIAL_FILE_BYTES) throw new MaterialFileTooLargeError(decodedSize);
  if (!BASE64_RE.test(data)) {
    throw new InvalidMaterialUploadError('data: must be a base64-encoded string.');
  }
  const buffer = Buffer.from(data, 'base64');
  if (buffer.length === 0) throw new InvalidMaterialUploadError('data: must not be empty.');
  requireAllowedMaterialFileSize(buffer.length);
  return buffer;
}

/**
 * Select the backwards-compatible registration request or browser byte
 * upload from one HTTP body. Presence matters here: a caller may send one
 * variant only, even if the extra field is empty.
 */
async function uploadSessionMaterialRequest({ db, bucket, body, actor, now = Date.now, log = console }) {
  const { sessionId, storagePath, filename, data, contentType, createId } = body || {};
  if (typeof sessionId !== 'string' || !sessionId) {
    throw new InvalidMaterialUploadError('sessionId: must be a non-empty string.');
  }
  if (!isCreateId(createId)) throw new InvalidMaterialUploadError('createId: must be a new material id.');
  const hasData = Object.prototype.hasOwnProperty.call(body || {}, 'data');
  const hasStoragePath = Object.prototype.hasOwnProperty.call(body || {}, 'storagePath');
  if (hasData && hasStoragePath) {
    throw new InvalidMaterialUploadError('Send data or storagePath, not both.');
  }
  if (hasData) {
    return uploadSessionMaterialBytes({
      db,
      bucket,
      sessionId,
      data,
      contentType,
      filename: typeof filename === 'string' ? filename : '',
      createId,
      actor,
      now,
      log,
    });
  }
  if (createId !== undefined) throw new InvalidMaterialUploadError('createId: send it with data only.');
  if (typeof storagePath !== 'string' || !storagePath) {
    throw new InvalidMaterialUploadError('storagePath: must be a non-empty string.');
  }
  return uploadSessionMaterial({
    db,
    bucket,
    sessionId,
    storagePath,
    filename: typeof filename === 'string' ? filename : '',
    actor,
    now,
  });
}

/**
 * Store browser-supplied bytes at a server-derived path, then register the
 * material through the existing transactional create path. The stored row
 * marks the object as server-managed so the projection trigger removes it
 * when the row is deleted. Registration re-checks session ownership and
 * the per-session cap. If that check loses a race, the just-written object
 * is removed before the error is returned.
 */
async function uploadSessionMaterialBytes({
  db,
  bucket,
  sessionId,
  data,
  contentType,
  filename,
  createId,
  actor,
  now = Date.now,
  log = console,
}) {
  // Refuse a foreign session before decoding or writing any supplied bytes.
  const sessionSnap = await db.collection(SESSIONS).doc(sessionId).get();
  assertMaterialAuthor({ sessionSnap, sessionId, actor });

  const normalizedType = typeof contentType === 'string' && contentType.trim()
    ? contentType.trim().toLowerCase()
    : 'application/octet-stream';
  if (normalizedType.length > 100 || !CONTENT_TYPE_RE.test(normalizedType)) {
    throw new InvalidMaterialUploadError('contentType: must be a valid media type.');
  }
  const normalizedFilename = normalizeFileMaterialFilename(filename);
  const buffer = decodeMaterialUpload(data);
  // A repeat of an upload that is already registered stores no bytes, even
  // when the first one filled the session's last place.
  const first = createId === undefined ? null : await db.collection(MATERIALS).doc(createId).get();
  if (first?.exists) {
    return firstUpload({ bucket, id: createId, stored: first.data(), sessionId, filename: normalizedFilename, buffer, actor });
  }
  assertMaterialRoom({ sessionSnap, sessionId });

  const objectId = db.collection(MATERIALS).doc().id;
  const storagePath = `session-materials/${sessionId}/${objectId}`;
  const uploadAttempt = randomUUID();
  const file = bucket.file(storagePath);
  let saveCompleted = false;
  try {
    await file.save(buffer, {
      resumable: false,
      preconditionOpts: { ifGenerationMatch: 0 },
      metadata: {
        contentType: normalizedType,
        cacheControl: PRIVATE_CACHE_CONTROL,
        metadata: {
          uploadedBy: actor.uid,
          [UPLOAD_ATTEMPT_METADATA_KEY]: uploadAttempt,
        },
      },
    }).catch(async (err) => {
      // The Storage client sends a write again when the connection breaks. A
      // 412 over this upload's own object means that the first write was kept
      // and only its answer was lost (#2625).
      if (!storageErrorHasStatus(err, 412) || !await holdsUpload(file, uploadAttempt)) throw err;
    });
    saveCompleted = true;
    const result = await uploadSessionMaterial({
      db,
      bucket,
      sessionId,
      storagePath,
      filename: normalizedFilename,
      createId,
      actor,
      now,
      managedStorageObject: true,
    });
    if (result.material.storagePath === storagePath) return result;
    // The same upload, sent at the same time, was registered first.
    await removeOwnedUpload({ file, uploadAttempt, log });
    return await firstUpload({
      bucket, id: result.id, stored: result.material, sessionId, filename: normalizedFilename, buffer, actor,
    });
  } catch (err) {
    // The object at the path may be another upload's. The attempt marker and
    // the generation precondition keep that one.
    let canRemove = true;
    if (saveCompleted) {
      // The Firestore transaction can also commit before its response is lost.
      // Keep the bytes whenever a canonical row exists or cannot be ruled out.
      try {
        const registration = await db.collection(MATERIALS)
          .where('storagePath', '==', storagePath)
          .limit(1)
          .get();
        canRemove = registration.empty;
      } catch (registrationCheckError) {
        canRemove = false;
        log.error(
          'uploadSessionMaterial: could not verify whether the object was registered',
          registrationCheckError,
        );
      }
    }
    if (canRemove) await removeOwnedUpload({ file, uploadAttempt, log });
    throw err;
  }
}

/**
 * The answer to a repeated upload: the material the first one registered,
 * when it holds the same file. Storage's own checksum stands for the bytes.
 */
async function firstUpload({ bucket, id, stored, sessionId, filename, buffer, actor }) {
  requireFirstCreate({ createdBy: actor.uid, sessionId, type: 'file', filename }, stored);
  const [metadata] = await bucket.file(stored.storagePath).getMetadata();
  requireFirstCreate({ md5Hash: createHash('md5').update(buffer).digest('base64') }, metadata);
  return { id, material: stored };
}

function assertMaterialCreateAllowed({ sessionSnap, sessionId, actor }) {
  assertMaterialAuthor({ sessionSnap, sessionId, actor });
  return { currentCount: assertMaterialRoom({ sessionSnap, sessionId }) };
}

function assertMaterialAuthor({ sessionSnap, sessionId, actor }) {
  if (!sessionSnap.exists) throw new SessionNotFoundError(sessionId);
  const sessionData = sessionSnap.data() || {};
  if (!actor.isAdmin && !isSpeakerOfSession(sessionData, actor.speakerId)) {
    throw new NotAuthorizedError();
  }
}

function assertMaterialRoom({ sessionSnap }) {
  const { materialCount } = sessionSnap.data() || {};
  const currentCount = typeof materialCount === 'number' ? materialCount : 0;
  if (currentCount >= MAX_MATERIALS_PER_SESSION) {
    throw new MaterialCapExceededError();
  }
  return currentCount;
}

async function createMaterial({
  db,
  sessionId,
  actor,
  now,
  createId,
  type,
  url,
  storagePath,
  filename,
  managedStorageObject = false,
}) {
  const sessionRef = db.collection(SESSIONS).doc(sessionId);
  const materialRef = createId === undefined ? db.collection(MATERIALS).doc() : db.collection(MATERIALS).doc(createId);

  const result = await db.runTransaction(async (tx) => {
    const sessionSnap = await tx.get(sessionRef);
    assertMaterialAuthor({ sessionSnap, sessionId, actor });
    const first = createId === undefined ? null : await tx.get(materialRef);
    if (first?.exists) {
      requireFirstCreate({ createdBy: actor.uid, sessionId, type, url, filename }, first.data());
      return { id: materialRef.id, material: first.data(), repeat: true };
    }
    const currentCount = assertMaterialRoom({ sessionSnap, sessionId });

    const at = new Date(now());
    const material = {
      sessionId,
      type,
      url,
      storagePath,
      filename,
      reviewStatus: 'pending',
      submittedBySpeakerId: actor.speakerId ?? null,
      createdBy: actor.uid,
      createdAt: at,
      updatedAt: at,
    };
    if (managedStorageObject) material.managedStorageObject = true;
    tx.set(materialRef, material);
    tx.update(sessionRef, { materialCount: currentCount + 1 });
    return { id: materialRef.id, material };
  });
  if (result.repeat) return { id: result.id, material: result.material };
  const action = type === 'link' ? 'addSessionMaterialLink' : 'uploadSessionMaterial';
  await logAdminWrite({ db, action, materialId: result.id, sessionId, actor, now });
  return result;
}

/** The audit row of an admin's material write. A speaker's own write has none. */
async function logAdminWrite({ db, action, materialId, sessionId, actor, now }) {
  if (!actor.isAdmin) return;
  await logAdminAction({
    db,
    action,
    docPath: `${MATERIALS}/${materialId}`,
    actor: { uid: actor.uid, email: actor.email },
    now,
    details: { sessionId },
  });
}

/**
 * Update a material's `filename` and/or link `url`. Re-scrubs `filename`
 * for link materials on every update — the same invariant as create.
 *
 * @param {{ db: object, materialId: string, patch: { filename?: string, url?: string },
 *           actor: { uid: string, email?: string|null, isAdmin: boolean, speakerId: string|null },
 *           now?: () => number }} args
 * @returns {Promise<{ material: object }>}
 */
async function updateSessionMaterial({ db, materialId, patch, expected, actor, now = Date.now }) {
  const materialRef = db.collection(MATERIALS).doc(materialId);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(materialRef);
    if (!snap.exists) throw new MaterialNotFoundError(materialId);
    const current = snap.data();

    const isOwner = !actor.isAdmin && actor.speakerId != null && actor.speakerId === current.submittedBySpeakerId;
    if (!actor.isAdmin) {
      if (!isOwner) throw new NotAuthorizedError();
      if (current.reviewStatus !== 'pending') {
        throw new NotAuthorizedError('This material has already been reviewed; ask an admin to change it.');
      }
    }

    const sent = {};
    if (typeof patch?.url === 'string' && current.type === 'link') {
      // Same protocol allowlist as create — an update is just as capable of
      // smuggling in a javascript:/data:/file: target as the initial write.
      if (!isSafeUrl(patch.url)) throw new InvalidUrlError();
      sent.url = patch.url;
    }
    if (typeof patch?.filename === 'string') {
      sent.filename = current.type === 'link'
        ? scrubLinkLabel(patch.filename)
        : normalizeFileMaterialFilename(patch.filename);
    }
    // `expected` holds the url and filename the editor opened. Omitted: last save wins.
    const next = { ...mergeOpenedFields({ sent, expected, stored: current }), updatedAt: new Date(now()) };
    tx.update(materialRef, next);
    return { material: { ...current, ...next } };
  });
  await logAdminWrite({
    db, action: 'updateSessionMaterial', materialId, sessionId: result.material.sessionId, actor, now,
  });
  return result;
}

/**
 * Delete a material and decrement `cmsSchedule/{sessionId}.materialCount`
 * in the same transaction. `seen` is the material as the person's screen
 * showed it (review.cjs).
 *
 * @param {{ db: object, materialId: string,
 *           seen?: { filename: string, url: string|null, reviewStatus: string|null },
 *           actor: { uid: string, email?: string|null, isAdmin: boolean, speakerId: string|null },
 *           now?: () => number }} args
 * @returns {Promise<{ sessionId: string|null }>} null when it was already gone
 */
async function deleteSessionMaterial({ db, materialId, seen, actor, now = Date.now }) {
  const materialRef = db.collection(MATERIALS).doc(materialId);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(materialRef);
    // Already gone: an earlier press deleted it, so this one gets the same
    // success and records nothing (#1790).
    if (!snap.exists) return null;
    const current = snap.data();

    const isOwner = !actor.isAdmin && actor.speakerId != null && actor.speakerId === current.submittedBySpeakerId;
    if (!actor.isAdmin && !isOwner) throw new NotAuthorizedError();
    requireSeenMaterial(seen, current);

    const sessionRef = db.collection(SESSIONS).doc(current.sessionId);
    const sessionSnap = await tx.get(sessionRef);
    tx.delete(materialRef);
    if (sessionSnap.exists) {
      const currentCount = typeof sessionSnap.data().materialCount === 'number' ? sessionSnap.data().materialCount : 0;
      tx.update(sessionRef, { materialCount: Math.max(0, currentCount - 1) });
    }
    return { sessionId: current.sessionId };
  });
  if (result === null) return { sessionId: null };
  await logAdminWrite({
    db, action: 'deleteSessionMaterial', materialId, sessionId: result.sessionId, actor, now,
  });
  return result;
}

/** Map a store.cjs error to an HTTP response. Shared by all three handlers
 * below so the error shape (spec: `{ error: { code, message } }`) stays
 * consistent across create/update/delete. */
function sendStoreError(res, err, log) {
  if (err instanceof AlreadyCreatedError) return sendError(res, err.status, err.code, err.message);
  if (err instanceof ConfirmationConflict) return sendError(res, err.status, err.code, err.message, err.details);
  if (err instanceof SessionNotFoundError || err instanceof MaterialNotFoundError) {
    return notFound(res, 'Not found.');
  }
  if (err instanceof NotAuthorizedError) {
    return forbidden(res, err.message);
  }
  if (
    err instanceof InvalidUrlError
    || err instanceof InvalidStoragePathError
    || err instanceof InvalidMaterialUploadError
    || err instanceof MaterialFileNotFoundError
    || err instanceof MaterialCapExceededError
  ) {
    return badRequest(res, err.message);
  }
  if (err instanceof MaterialFileTooLargeError) {
    return sendError(res, 413, 'too-large', `storagePath: ${err.message}`);
  }
  log.error('materials store operation failed', err);
  return internal(res, 'The material could not be saved. Keep this page open and contact support for help.');
}

/**
 * Deployable exports: addSessionMaterialLink, uploadSessionMaterial,
 * updateSessionMaterial, deleteSessionMaterial. firebase-functions and
 * firebase-admin required lazily HERE ONLY (house rule).
 */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';

  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return {
      db,
      auth: getAuth(),
      getConfig: () => getEventConfig({ db }),
      getBucket: () => require('firebase-admin/storage').getStorage().bucket(),
    };
  };

  const { withEventCors } = require('../core/http.cjs');

  const withActor = (fn) => async (req, res) => {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const { resolveActor } = require('./actor.cjs');
    const deps = buildDeps();
    const actor = await resolveActor(deps, req);
    if (!actor.ok) return sendError(res, actor.status, actor.code, actor.message);
    await fn(req, res, deps, actor);
  };

  return {
    addSessionMaterialLink: onRequest(
      { region },
      withEventCors(
        withActor(async (req, res, { db }, actor) => {
          const { sessionId, url, label, createId } = req.body || {};
          if (typeof sessionId !== 'string' || !sessionId) {
            return badRequest(res, 'sessionId: must be a non-empty string');
          }
          if (typeof url !== 'string' || !url) {
            return badRequest(res, 'url: must be a non-empty string');
          }
          if (!isCreateId(createId)) return badRequest(res, 'createId: must be a new material id');
          try {
            const result = await addSessionMaterialLink({
              db,
              sessionId,
              url,
              label: typeof label === 'string' ? label : '',
              createId,
              actor,
            });
            res.status(200).json(result);
          } catch (err) {
            sendStoreError(res, err, console);
          }
        }),
      ),
    ),
    uploadSessionMaterial: onRequest(
      { region },
      withEventCors(
        withActor(async (req, res, { db, getBucket }, actor) => {
          try {
            const result = await uploadSessionMaterialRequest({
              db,
              bucket: getBucket(),
              body: req.body,
              actor,
            });
            res.status(200).json(result);
          } catch (err) {
            sendStoreError(res, err, console);
          }
        }),
      ),
    ),
    updateSessionMaterial: onRequest(
      { region },
      withEventCors(
        withActor(async (req, res, { db }, actor) => {
          const { materialId, filename, url, expected } = req.body || {};
          if (typeof materialId !== 'string' || !materialId) {
            return badRequest(res, 'materialId: must be a non-empty string');
          }
          if (expected !== undefined && (expected === null || typeof expected !== 'object' || Array.isArray(expected))) {
            return badRequest(res, 'expected: must be an object');
          }
          try {
            const result = await updateSessionMaterial({
              db,
              materialId,
              patch: { filename, url },
              expected,
              actor,
            });
            res.status(200).json(result);
          } catch (err) {
            sendStoreError(res, err, console);
          }
        }),
      ),
    ),
    deleteSessionMaterial: onRequest(
      { region },
      withEventCors(
        withActor(async (req, res, { db }, actor) => {
          const { materialId, expected } = req.body || {};
          if (typeof materialId !== 'string' || !materialId) {
            return badRequest(res, 'materialId: must be a non-empty string');
          }
          try {
            const result = await deleteSessionMaterial({ db, materialId, seen: expected, actor });
            res.status(200).json(result);
          } catch (err) {
            sendStoreError(res, err, console);
          }
        }),
      ),
    ),
  };
}

module.exports = {
  addSessionMaterialLink,
  uploadSessionMaterial,
  uploadSessionMaterialBytes,
  uploadSessionMaterialRequest,
  updateSessionMaterial,
  deleteSessionMaterial,
  get handlers() {
    return buildHandlers();
  },
  internals: {
    SessionNotFoundError,
    MaterialNotFoundError,
    NotAuthorizedError,
    InvalidUrlError,
    InvalidStoragePathError,
    InvalidMaterialUploadError,
    MaterialFileNotFoundError,
    MaterialFileTooLargeError,
    MaterialFileSizeUnavailableError,
    MaterialCapExceededError,
    isSpeakerOfSession,
    SESSIONS,
    MATERIALS,
    MAX_MATERIALS_PER_SESSION,
    MAX_MATERIAL_FILENAME_LENGTH,
    decodeMaterialUpload,
    sendStoreError,
  },
};
