'use strict';

/**
 * Site-wide announcements. Public rows contain no actor identity. Staff
 * mutations use authenticated Functions endpoints and write admin_logs.
 */
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { mergeOpenedFields, requireOpened, EditConflict } = require('../core/confirmation.cjs');
const { requireAdmin } = require('../core/auth.cjs');
const { sendError, badRequest, methodNotAllowed, internal } = require('../core/errors.cjs');
const { AlreadyPostedError } = require('../core/createOnce.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { internals: pagesInternals } = require('../cms/pages.cjs');
const {
  ANNOUNCEMENT_LEVELS,
  MAX_ANNOUNCEMENT_MESSAGE_LENGTH,
  MAX_ANNOUNCEMENT_LINK_LABEL_LENGTH,
  announcementTimeMs,
  sanitizeAnnouncementText,
} = require('shared/announcement');
const { safeUrlHref } = require('shared/urlSafety');

const { DOC_ID_RE } = pagesInternals;
const ANNOUNCEMENTS_COLLECTION = 'announcements';
const PUBLIC_COLLECTION = 'announcements_public';
const PUBLIC_DOC_ID = 'current';
const ANNOUNCEMENT_KEYS = Object.freeze(['message', 'level', 'startsAt', 'endsAt', 'link']);

function publicRow(id, data, nowMs) {
  const startsAt = announcementTimeMs(data.startsAt);
  const endsAt = announcementTimeMs(data.endsAt);
  if (startsAt === null || endsAt === null || nowMs === null || startsAt > nowMs || nowMs >= endsAt) {
    return null;
  }
  const level = ANNOUNCEMENT_LEVELS.includes(data.level) ? data.level : 'info';
  const link = data.link && typeof data.link.url === 'string' && typeof data.link.label === 'string'
    ? { url: data.link.url, label: data.link.label }
    : null;
  return {
    id,
    message: typeof data.message === 'string' ? data.message : '',
    level,
    startsAt: data.startsAt,
    endsAt: data.endsAt,
    link,
  };
}

// `overlay` is the write this transaction has not committed yet. Firestore
// hides those writes from a later read in the same transaction.
function projectAnnouncements(docSnaps, nowMs, overlay) {
  const byId = new Map();
  for (const docSnap of docSnaps) byId.set(docSnap.id, docSnap.data() || {});
  if (overlay?.remove) byId.delete(overlay.id);
  else if (overlay) byId.set(overlay.id, overlay.data);
  const announcements = [];
  for (const [id, data] of byId) {
    const row = publicRow(id, data, nowMs);
    if (row) announcements.push(row);
  }
  announcements.sort((a, b) => (
    announcementTimeMs(b.startsAt) - announcementTimeMs(a.startsAt) || a.id.localeCompare(b.id)
  ));
  return announcements;
}

// Ended rows stay out of the read. One inequality uses the automatic index.
// startsAt is applied in projectAnnouncements.
function activeAnnouncementQuery(db, now) {
  return db.collection(ANNOUNCEMENTS_COLLECTION).where('endsAt', '>', now);
}

function publicDoc(db) {
  return db.collection(PUBLIC_COLLECTION).doc(PUBLIC_DOC_ID);
}

/**
 * Rebuild the one public document from canonical rows whose window contains
 * `now`. The read and the write commit together, so a slower rebuild cannot
 * replace a newer save or delete. An equal document is not written again: this
 * runs each minute.
 *
 * @param {{ db: object, now?: Date }} args
 * @returns {Promise<object[]>}
 */
async function syncPublicAnnouncements({ db, now = new Date() }) {
  const nowMs = announcementTimeMs(now);
  return db.runTransaction(async (tx) => {
    // Read the public document first. A commit that changes it retries this
    // body, so an older snapshot cannot overwrite a newer rebuild.
    const current = await tx.get(publicDoc(db));
    const snap = await tx.get(activeAnnouncementQuery(db, now));
    const announcements = projectAnnouncements(snap.docs, nowMs);
    if (!isDeepStrictEqual(current.data()?.announcements, announcements)) tx.set(publicDoc(db), { announcements });
    return announcements;
  });
}

function parsedDate(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function prepareAnnouncement(input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['announcement: must be an object'] };
  }
  for (const key of Object.keys(input)) {
    if (!ANNOUNCEMENT_KEYS.includes(key)) errors.push(`${key}: unknown field`);
  }

  const message = sanitizeAnnouncementText(input.message);
  if (typeof input.message !== 'string' || message === '') {
    errors.push('message: must contain text');
  } else if (input.message.length > MAX_ANNOUNCEMENT_MESSAGE_LENGTH) {
    errors.push(`message: must be ${MAX_ANNOUNCEMENT_MESSAGE_LENGTH} characters or fewer`);
  }
  if (!ANNOUNCEMENT_LEVELS.includes(input.level)) {
    errors.push(`level: must be one of ${ANNOUNCEMENT_LEVELS.join(', ')}`);
  }

  const startsAt = parsedDate(input.startsAt);
  const endsAt = parsedDate(input.endsAt);
  if (!startsAt) errors.push('startsAt: must be a valid date and time');
  if (!endsAt) errors.push('endsAt: must be a valid date and time');
  if (startsAt && endsAt && startsAt >= endsAt) {
    errors.push('endsAt: choose a time after the start.');
  }

  let link = null;
  if (input.link != null) {
    if (typeof input.link !== 'object' || Array.isArray(input.link)) {
      errors.push('link: must be an object or null');
    } else {
      for (const key of Object.keys(input.link)) {
        if (!['url', 'label'].includes(key)) errors.push(`link.${key}: unknown field`);
      }
      const url = safeUrlHref(input.link.url);
      const label = sanitizeAnnouncementText(input.link.label, MAX_ANNOUNCEMENT_LINK_LABEL_LENGTH);
      if (!url) errors.push('link.url: must be an absolute http or https URL');
      if (!label) errors.push('link.label: must contain text');
      if (typeof input.link.label === 'string'
          && input.link.label.length > MAX_ANNOUNCEMENT_LINK_LABEL_LENGTH) {
        errors.push(`link.label: must be ${MAX_ANNOUNCEMENT_LINK_LABEL_LENGTH} characters or fewer`);
      }
      if (url && label) link = { url, label };
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    value: { message, level: input.level, startsAt, endsAt, link },
  };
}

/** A stored time is a Firestore Timestamp; a sent one is a Date. */
function timeMs(value) {
  return typeof value?.toMillis === 'function' ? value.toMillis() : value.getTime();
}

/** A stored announcement as the editor sends one, or null when its times cannot be saved again. */
function sentForm(row) {
  const [startsAt, endsAt] = [row?.startsAt, row?.endsAt].map(announcementTimeMs);
  if (startsAt === null || endsAt === null) return null;
  return {
    message: row.message,
    level: row.level,
    startsAt: new Date(startsAt).toISOString(),
    endsAt: new Date(endsAt).toISOString(),
    link: row.link ?? null,
  };
}

/**
 * Refuse a new banner whose words and link another one shows for part of the
 * same time. The caller passes the banners that have not ended: visitors no
 * longer see an ended one, so it is never a second copy.
 */
function refuseSameBanner(docSnaps, value) {
  const [startsAt, endsAt] = [timeMs(value.startsAt), timeMs(value.endsAt)];
  const same = docSnaps.some((doc) => {
    const row = doc.data() || {};
    const [from, to] = [row.startsAt, row.endsAt].map(announcementTimeMs);
    return row.message === value.message
      && (row.link?.url ?? null) === (value.link?.url ?? null)
      && (row.link?.label ?? null) === (value.link?.label ?? null)
      && from !== null && to !== null && from < endsAt && startsAt < to;
  });
  if (!same) return;
  throw new AlreadyPostedError('A banner with this text is already on the site, or planned for the same time. Nothing was added. Edit that banner in the list to change it.');
}

/** Another editor's start or end time leaves the merged announcement with no time to show. */
class MergedTimesError extends Error {
  constructor() {
    super('endsAt: choose a time after the start. Another editor changed the other time; review both and save again.');
  }
}

function createSaveAnnouncementHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function saveAnnouncement(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);

    const verdict = prepareAnnouncement(req.body?.announcement);
    if (!verdict.ok) return badRequest(res, `Invalid announcement: ${verdict.errors.join('; ')}`);
    const rawId = req.body?.id;
    if (rawId !== undefined && (typeof rawId !== 'string' || !DOC_ID_RE.test(rawId))) {
      return badRequest(res, 'id: must be a valid announcement id');
    }
    // The announcement as the editor opened it. Omitted: last save wins.
    const expected = req.body?.expected;
    if (expected !== undefined && (rawId === undefined || expected === null || typeof expected !== 'object' || Array.isArray(expected))) {
      return badRequest(res, 'expected: must be the announcement as opened, with its id');
    }
    const id = rawId ?? crypto.randomUUID();
    const ref = db.collection(ANNOUNCEMENTS_COLLECTION).doc(id);
    const at = new Date(now());
    // `saved` and `replaced` are the stored values after and before this save: what an Undo sends.
    let result;
    try {
      // The canonical row and the public document commit together. A failed
      // projection leaves nothing, so a retry cannot create a second row.
      result = await db.runTransaction(async (tx) => {
        const existing = await tx.get(ref);
        if (req.body?.undo === true) {
          requireOpened({ expected: expected && prepareAnnouncement(expected).value, stored: existing.data(), sent: verdict.value });
        }
        const value = expected === undefined ? verdict.value : mergeOpenedFields({
          sent: verdict.value, expected: prepareAnnouncement(expected).value ?? {}, stored: existing.data(),
        });
        if (timeMs(value.startsAt) >= timeMs(value.endsAt)) throw new MergedTimesError();
        await tx.get(publicDoc(db));
        const snap = await tx.get(activeAnnouncementQuery(db, at));
        if (rawId === undefined) refuseSameBanner(snap.docs, value);
        const record = {
          ...value,
          createdAt: existing.exists && existing.data()?.createdAt ? existing.data().createdAt : at,
          updatedAt: at,
        };
        const announcements = projectAnnouncements(snap.docs, announcementTimeMs(at), { id, data: record });
        tx.set(ref, record);
        tx.set(publicDoc(db), { announcements });
        const replaced = existing.exists ? sentForm(existing.data()) : null;
        return { saved: sentForm(record), ...(replaced ? { replaced } : {}) };
      });
    } catch (err) {
      if (err instanceof EditConflict) return sendError(res, err.status, err.code, err.message, err.details);
      if (err instanceof AlreadyPostedError) return sendError(res, err.status, err.code, err.message);
      if (err instanceof MergedTimesError) return badRequest(res, err.message);
      log.error('saveAnnouncement write failed', err);
      return internal(res, 'The announcement could not be saved. Keep this page open and contact support for help.');
    }
    await logAdminAction({
      db,
      action: 'saveAnnouncement',
      docPath: `${ANNOUNCEMENTS_COLLECTION}/${id}`,
      actor: { uid: gate.uid, email: gate.email },
      now,
      log,
    });
    return res.status(200).json({ id, ...result });
  };
}

function createDeleteAnnouncementHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function deleteAnnouncement(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const id = req.body?.id;
    if (typeof id !== 'string' || !DOC_ID_RE.test(id)) {
      return badRequest(res, 'id: must be a valid announcement id');
    }
    // The announcement as the caller saw it. Omitted: whatever is stored goes.
    const expected = req.body?.expected;
    if (expected !== undefined && (expected === null || typeof expected !== 'object' || Array.isArray(expected))) {
      return badRequest(res, 'expected: must be the announcement as opened');
    }
    const ref = db.collection(ANNOUNCEMENTS_COLLECTION).doc(id);
    const at = new Date(now());
    let outcome;
    try {
      outcome = await db.runTransaction(async (tx) => {
        const existing = await tx.get(ref);
        if (!existing.exists) return 'missing';
        requireOpened({ expected: expected && prepareAnnouncement(expected).value, stored: existing.data() });
        await tx.get(publicDoc(db));
        const snap = await tx.get(activeAnnouncementQuery(db, at));
        const announcements = projectAnnouncements(
          snap.docs,
          announcementTimeMs(at),
          { id, remove: true },
        );
        tx.delete(ref);
        tx.set(publicDoc(db), { announcements });
        return 'deleted';
      });
    } catch (err) {
      if (err instanceof EditConflict) return sendError(res, err.status, err.code, err.message, err.details);
      log.error('deleteAnnouncement failed', err);
      return internal(res, 'The announcement could not be deleted. Keep this page open and contact support for help.');
    }
    // Already gone: an earlier press deleted it, so this one gets the same
    // success and records nothing (#1790).
    if (outcome === 'missing') return res.status(200).json({ id, deleted: true });
    await logAdminAction({
      db,
      action: 'deleteAnnouncement',
      docPath: `${ANNOUNCEMENTS_COLLECTION}/${id}`,
      actor: { uid: gate.uid, email: gate.email },
      now,
      log,
    });
    return res.status(200).json({ id, deleted: true });
  };
}

function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const buildDeps = () => {
    const { getDb } = require('../core/firestore.cjs');
    const { getAuth } = require('firebase-admin/auth');
    const { getEventConfig } = require('../core/config.cjs');
    const db = getDb();
    return { db, auth: getAuth(), getConfig: () => getEventConfig({ db }) };
  };
  const { withEventCors } = require('../core/http.cjs');
  const expose = (create) => onRequest({ region }, withEventCors(async (req, res) => create(buildDeps())(req, res)));
  const { onSchedule } = require('firebase-functions/v2/scheduler');
  return {
    saveAnnouncement: expose(createSaveAnnouncementHandler),
    deleteAnnouncement: expose(createDeleteAnnouncementHandler),
    // A saved future row stays out of the public document until this runs.
    publishActiveAnnouncements: onSchedule({ region, schedule: 'every 1 minutes' }, async () => {
      const { getDb } = require('../core/firestore.cjs');
      await syncPublicAnnouncements({ db: getDb(), now: new Date() });
    }),
  };
}

module.exports = {
  prepareAnnouncement,
  createSaveAnnouncementHandler,
  createDeleteAnnouncementHandler,
  syncPublicAnnouncements,
  get handlers() { return buildHandlers(); },
  internals: { ANNOUNCEMENTS_COLLECTION, ANNOUNCEMENT_KEYS, PUBLIC_COLLECTION, PUBLIC_DOC_ID },
};
