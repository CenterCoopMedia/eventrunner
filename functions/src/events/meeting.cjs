'use strict';

/**
 * How people join a small event: the meeting link and any passcode or
 * dial-in text.
 *
 * PRIVATE. The event itself is public in full once it is published, so these
 * two fields live apart from it in `event_private/{event id}`. Staff read
 * that record through the rules and only this endpoint writes it. The event
 * must exist, and deleting it deletes this record in the same transaction
 * (cms/content.cjs): a new event at the same address must not hand out the
 * old meeting link.
 *
 * The link goes to people who sign up, by email. It takes effect when it is
 * saved, with no draft: a visitor never sees it on the page.
 *
 * STALE EDITS. A save names the revision that it started from, so an editor
 * left open cannot replace a newer link. A revision is random, not a count:
 * an event deleted and made again at the same address would repeat a count,
 * and an editor left open on the first one could then overwrite the second.
 * Sending the stored values again
 * succeeds and writes nothing, so a repeated submit is safe.
 *
 * New details for people who signed up need the organizer's choice about the
 * email (noticeChoice.cjs).
 *
 * WITH A PUBLISH. One press of Publish saves these details and then the event.
 * `publishFollows` stores `waitsForPublish`, so this write starts no email with
 * the old date, and the publish ends the wait. If no publish comes, the wait
 * ends after PUBLISH_WAIT_MS, and the next hourly pass sends the email
 * (events/notices.cjs).
 */

const crypto = require('node:crypto');
const { requireAdmin } = require('../core/auth.cjs');
const {
  sendError, badRequest, notFound, methodNotAllowed, internal,
} = require('../core/errors.cjs');
const { leaseIsLive } = require('../core/lease.cjs');
const { SMALL_EVENTS_COLLECTION, smallEventSlugError } = require('shared/smallEvent');
const { safeUrlHref } = require('shared/urlSafety');
const { draftCollectionFor } = require('../cms/blockTypes.cjs');
const { meetingNews } = require('./eventEmail.cjs');
const { TOTALS, askAboutSignups } = require('./noticeChoice.cjs');

const EVENT_PRIVATE = 'event_private';
const ADMIN_LOGS = 'admin_logs';
const MAX_URL_LENGTH = 2000;
const MAX_NOTES_LENGTH = 1000;
const REVISION_RE = /^[0-9a-f]{16}$/;
const PUBLISH_WAIT_MS = 15 * 60 * 1000;

/** @param {unknown} body */
function readMeetingRequest(body) {
  const source = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (smallEventSlugError(source.eventId)) return { ok: false, message: 'eventId: must be an event address.' };
  const expectedRevision = source.expectedRevision ?? null;
  if (expectedRevision !== null && (typeof expectedRevision !== 'string' || !REVISION_RE.test(expectedRevision))) {
    return { ok: false, message: 'expectedRevision: must be the revision the edit started from, or null for none.' };
  }
  const text = (key) => (source[key] === undefined || source[key] === null ? '' : source[key]);
  const [url, notes] = [text('joinUrl'), text('joinNotes')];
  if (typeof url !== 'string' || typeof notes !== 'string') return { ok: false, message: 'The meeting details must be text.' };
  const joinUrl = url.trim() ? safeUrlHref(url.trim()) : null;
  if (url.trim() && (!joinUrl || joinUrl.length > MAX_URL_LENGTH)) {
    return { ok: false, message: 'joinUrl: must start with http:// or https://' };
  }
  const joinNotes = notes.replace(/\r\n?/g, '\n').trim() || null;
  if (joinNotes && joinNotes.length > MAX_NOTES_LENGTH) {
    return { ok: false, message: `joinNotes: use ${MAX_NOTES_LENGTH.toLocaleString('en-US')} characters or fewer` };
  }
  if (source.emailSignups !== undefined && typeof source.emailSignups !== 'boolean') {
    return { ok: false, message: 'emailSignups: must be true or false.' };
  }
  return { ok: true, eventId: source.eventId, expectedRevision, joinUrl, joinNotes, emailSignups: source.emailSignups, publishFollows: source.publishFollows === true };
}

/** @param {{ db, auth, getConfig, now?: () => number, log?: Console }} deps */
function createSaveEventMeetingHandler({ db, auth, getConfig, now = Date.now, log = console }) {
  return async function saveEventMeeting(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const gate = await requireAdmin({ auth, db, getConfig }, req, { tier: 'staff' });
    if (!gate.ok) return sendError(res, gate.status, gate.code, gate.message);
    const request = readMeetingRequest(req.body);
    if (!request.ok) return badRequest(res, request.message);

    const { eventId, joinUrl, joinNotes } = request;
    const ref = db.collection(EVENT_PRIVATE).doc(eventId);
    let outcome;
    try {
      outcome = await db.runTransaction(async (tx) => {
        const [live, draft, snap, total] = await Promise.all([
          tx.get(db.collection(SMALL_EVENTS_COLLECTION).doc(eventId)),
          tx.get(db.collection(draftCollectionFor(SMALL_EVENTS_COLLECTION)).doc(eventId)),
          tx.get(ref),
          tx.get(db.collection(TOTALS).doc(eventId)),
        ]);
        if (!live.exists && !draft.exists) return { code: 'missing' };
        // A publish can store its choice about the email here before any link is saved.
        const stored = { joinUrl: null, joinNotes: null, revision: null, quietEvents: null, quietLinks: null, emailedNotes: null, ...snap.data() };
        if (stored.joinUrl === joinUrl && stored.joinNotes === joinNotes) return { revision: stored.revision };
        if (stored.revision !== request.expectedRevision) return { code: 'changed' };
        const event = live.data();
        const newLink = stored.joinUrl !== joinUrl;
        if (request.emailSignups === undefined && event && !event.cancelled && event.format !== 'in_person' && Date.parse(event.endsAt) > now()) {
          const ask = askAboutSignups([{ eventId, title: event.title, count: total.data()?.registered ?? 0, notesOnly: !newLink }]);
          if (ask) return { ask };
        }
        const at = new Date(now());
        const revision = crypto.randomBytes(8).toString('hex');
        const emailNotes = !newLink && request.emailSignups === true;
        // With no answer, nobody was asked, because this save alone reaches nobody. The publish that changes that asks.
        const quietLinks = request.emailSignups === true ? null : [...(stored.quietLinks ?? []), meetingNews(stored)];
        tx.set(ref, {
          joinUrl, joinNotes, revision, quietEvents: stored.quietEvents,
          quietLinks: newLink || emailNotes ? quietLinks : stored.quietLinks,
          emailedNotes: emailNotes ? revision : stored.emailedNotes,
          waitsForPublish: request.publishFollows, updatedAt: at, updatedBy: gate.uid,
        });
        // The audit row names the event and never the link.
        tx.set(db.collection(ADMIN_LOGS).doc(), {
          action: 'save-event-meeting', docPath: `${EVENT_PRIVATE}/${eventId}`, uid: gate.uid, email: gate.email, at,
        });
        return { revision };
      });
    } catch (err) {
      log.error('saveEventMeeting failed', err);
      return internal(res, 'The meeting details were not saved. Try again in a moment.');
    }
    if (outcome.ask) return sendError(res, 409, outcome.ask.code, outcome.ask.message, outcome.ask.details);
    if (outcome.code === 'missing') return notFound(res, 'This event was deleted.');
    if (outcome.code === 'changed') {
      return sendError(res, 409, 'meeting-changed', 'These meeting details changed in another window. Copy your text, then reload the page.');
    }
    return res.status(200).json({ joinUrl, joinNotes, revision: outcome.revision });
  };
}

/** Whether the publish that these details were saved for can still come. */
function publishUnderWay(meeting, nowMs) {
  return meeting?.waitsForPublish === true && leaseIsLive({ startedAt: meeting.updatedAt }, nowMs, PUBLISH_WAIT_MS);
}

/** The emails about details that were saved for this publish can leave. */
async function endPublishWait({ db, eventIds }) {
  const snaps = await db.getAll(...eventIds.map((id) => db.collection(EVENT_PRIVATE).doc(id)));
  await Promise.all(snaps.filter((snap) => snap.data()?.waitsForPublish).map(({ ref }) => ref.update({ waitsForPublish: false })));
}

/** Deployable exports. */
function buildHandlers() {
  const { onRequest } = require('../core/onRequest.cjs');
  const { withEventCors } = require('../core/http.cjs');
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  return {
    saveEventMeeting: onRequest({ region }, withEventCors(async (req, res) => {
      const { getDb } = require('../core/firestore.cjs');
      const { getAuth } = require('firebase-admin/auth');
      const { getEventConfig } = require('../core/config.cjs');
      const db = getDb();
      await createSaveEventMeetingHandler({ db, auth: getAuth(), getConfig: () => getEventConfig({ db }) })(req, res);
    }, ['POST'])),
  };
}

module.exports = {
  get handlers() { return buildHandlers(); },
  createSaveEventMeetingHandler,
  endPublishWait,
  publishUnderWay,
  EVENT_PRIVATE,
};
