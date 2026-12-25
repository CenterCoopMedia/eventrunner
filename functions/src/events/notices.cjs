'use strict';

/**
 * The emails to people signed up for a small event, after the confirmation:
 *
 *   - a reminder one day before the start, and one to two hours before
 *   - the current details, when the time, the place or the joining details changed
 *   - that the event is cancelled
 *
 * WHEN. The reminders are a branch of the hourly reminder job
 * (reminders/run.cjs). A change goes out at once: `onEventPublished` and
 * `onEventMeetingSaved` run the same pass for that one event, and the hourly
 * branch takes what they did not finish. While a publish that saved joining
 * details is under way (meeting.cjs), every pass leaves that event alone, so
 * one email has the details and the new date.
 *
 * NO QUEUE. A sign-up's `told` holds the last news its holder got, and
 * `newsKey` gives the news as it is now (eventEmail.cjs). A pass looks at the
 * sign-ups where the two differ. A changed email has all the details, so it
 * also stands for a reminder that is due at the same time.
 *
 * THE ORGANIZER'S CHOICE. A change that the organizer chose not to send
 * (noticeChoice.cjs) is stored as told, with no email, for the people who had
 * the news from before it. Reminders still go.
 *
 * ONCE EACH. The email core claims `noticeKey` with the news before it sends,
 * and the key changes only when the result is stored. So two passes at once
 * send one email. When storing fails, the same news is not sent again and
 * later news still is. News that is already old when its email has left keeps
 * the key, so a pass that is sending the newer news can still store it. A
 * provider that refuses a message is tried in three passes, then the news
 * counts as told. So does a claim that three passes found with no result:
 * the pass that made it stopped. A send with an unknown result counts as
 * told at once, because a second copy is worse.
 *
 * NOT SILENT. An email that is given up leaves `missed` on the sign-up: what
 * the person was last told, and whether the email may have arrived. Staff see
 * it in the list of sign-ups and can send the news again (`resendNotice`). An
 * accepted email clears it, because each one has all the details.
 *
 * WHICH EVENTS. Those that have not ended, on a site with the `events`
 * feature on. A hidden event still counts: hiding takes its page off the
 * site, and only cancelling calls the event off.
 */

const { SMALL_EVENTS_COLLECTION } = require('shared/smallEvent');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { EVENT_PRIVATE, publishUnderWay } = require('./meeting.cjs');
const { SIGNUPS, freshNews } = require('./signup.cjs');
const { TOTALS } = require('./noticeChoice.cjs');
const { eventNews, meetingNews, newsKey, eventEmailProblem, sendEventEmail } = require('./eventEmail.cjs');

const MAX_TRIES = 3;
const PARALLEL_SENDS = 10;
/** People read at once for one event. */
const BATCH = 2000;
/** The 540-second function timeout, less a minute for the sends in flight. */
const RUN_BUDGET_MS = 480_000;

const PHASES = ['planned', 'day', 'soon'];

/** The email that takes a person from what they were told to the news now, or null for none. */
function templateFor(told, news, event, meeting) {
  const [toldPhase, toldDetails, toldLink] = told.split(':');
  const [phase, details, link] = news.split(':');
  // A deploy replaces the triggers before the publish and the save (scripts/deploy-functions.cjs), so for some minutes
  // the earlier version stores a "no", as `quietEvent` and `quietLink`. Remove both when every site has this version and
  // its events from before it have ended.
  const quietBefore = meeting?.quietEvents === undefined && meeting?.quietEvent === eventNews(event);
  const quietEvents = meeting?.quietEvents ?? [];
  // The cancellation is the only email left to send, so a quiet one is quiet for everybody, also for a person who missed an earlier change.
  const loudEvent = details !== toldDetails && !quietBefore && !(event.cancelled ? quietEvents.length > 0 : quietEvents.includes(toldDetails ?? 'cancelled'));
  if (event.cancelled) return loudEvent ? 'event.cancelled' : null;
  // A person told that it is cancelled has no link to compare.
  const loudLink = Boolean(toldLink) && link !== toldLink && event.format !== 'in_person'
    && !meeting?.quietLinks?.includes(toldLink) && meeting?.quietLink !== true;
  if (loudEvent || loudLink) return 'event.changed';
  return PHASES.indexOf(phase) > Math.max(0, PHASES.indexOf(toldPhase)) ? 'event.reminder' : null;
}

/** The email that takes a person from `told` to the news now, or null for none. A reminder after the start is none. */
function dueTemplate(told, event, meeting, nowMs) {
  const templateId = templateFor(told, newsKey(event, meeting, nowMs), event, meeting);
  return templateId === 'event.reminder' && nowMs >= Date.parse(event.startsAt) ? null : templateId;
}

/** The email that a person whose last one was given up still needs, or null. */
function missedTemplate(signup, event, meeting, nowMs) {
  if (signup?.status !== 'registered' || !signup.missed || !(Date.parse(event?.endsAt) > nowMs)) return null;
  return dueTemplate(signup.missed.told, event, meeting, nowMs);
}

/**
 * What staff read about one person's last email: given up (`missed`, or
 * `unknown` when it may have arrived), or a change that the next pass still
 * has to send (`pending`). Null when the person is up to date.
 */
function noticeStatus(signup, event, meeting, nowMs) {
  const missed = missedTemplate(signup, event, meeting, nowMs);
  if (missed) return { state: signup.missed.unknown ? 'unknown' : 'missed', about: missed };
  if (signup?.status !== 'registered' || !(Date.parse(event?.endsAt) > nowMs)) return null;
  const next = templateFor(signup.told, newsKey(event, meeting, nowMs), event, meeting);
  return next && next !== 'event.reminder' ? { state: 'pending', about: next } : null;
}

/**
 * Email one person, and store what they know now.
 *
 * @returns {Promise<'cannot-send'|'sent'|'sending'|'refused'|'unknown'>}
 *   `sent` also when there was nothing to send
 */
async function tellPerson(deps, { ref, eventRef, meetingRef, lastTry = false }) {
  const { db, log, now } = deps;
  // The event again for each person: a pass that started before a change must
  // not send the old details after the pass that sent the new ones. One read
  // of all three, so an email never mixes an old time with a new link.
  const [snap, eventSnap, meetingSnap] = await db.getAll(ref, eventRef, meetingRef);
  const signup = snap.exists ? snap.data() : null;
  if (signup?.status !== 'registered' || !eventSnap.exists) return 'sent';
  const event = eventSnap.data();
  const meeting = meetingSnap.exists ? meetingSnap.data() : null;
  const news = newsKey(event, meeting, now());
  if (signup.told === news) {
    // Nothing left to send: another pass has just stored how its email went.
    if (!signup.missed) return 'sent';
    return signup.missed.unknown ? 'unknown' : 'refused';
  }
  // The end of the publish starts the pass that sends it.
  if (publishUnderWay(meeting, now())) return 'sending';
  const templateId = templateFor(signup.told, news, event, meeting);
  // Stored as told with no email, so this person does not take a place in the
  // batch of every later pass: no news to send, or a reminder after the start.
  const late = templateId === 'event.reminder' && now() >= Date.parse(event.startsAt);
  // A change is one email even when a reminder comes due while it leaves.
  const about = templateId === 'event.reminder' ? news : news.slice(news.indexOf(':') + 1);
  const sent = !templateId || late ? { status: 'sent' } : await sendEventEmail(deps, {
    templateId, onceKey: `event-notice:${ref.id}:${signup.noticeKey}:${about}`, signupId: ref.id, signup, event, meeting, nowMs: now(),
  }, { reportPreviousFailure: true });
  if (!sent) return 'cannot-send';
  // Another pass claimed this email and waits for the provider, or stopped.
  const waiting = Boolean(sent.skipped) && sent.status === 'sent' && sent.accepted !== true;
  const tries = signup.noticeTries + 1;
  const refused = sent.status !== 'sent' && !sent.ambiguous && !sent.uncertain;
  if (refused) log.warn('event notice refused', { signupId: ref.id, templateId, tries });
  const givenUp = lastTry ? !waiting : tries >= MAX_TRIES;
  const accepted = Boolean(templateId) && !late && !waiting && sent.status === 'sent';
  await db.runTransaction(async (tx) => {
    const [latest, eventNow, meetingNow] = await Promise.all([tx.get(ref), tx.get(eventRef), tx.get(meetingRef)]);
    // Cancelled and signed up again, or told something newer, while the email left.
    if (!latest.exists || latest.data().noticeKey !== signup.noticeKey) return;
    const current = eventNow.exists && newsKey(eventNow.data(), meetingNow.exists ? meetingNow.data() : null, now()) === news;
    if (!current) {
      if (!refused && !waiting) tx.update(ref, { told: news });
    } else if (waiting && !givenUp) tx.update(ref, { noticeTries: tries });
    else if (refused && !givenUp) tx.update(ref, freshNews(signup.told, tries));
    else if (accepted) tx.update(ref, { ...freshNews(news), missed: null });
    else if (!templateId || late) tx.update(ref, freshNews(news));
    // The oldest news they missed stays, so a send again covers all of it. So
    // does its doubt: a later refusal does not say that it never arrived.
    else {
      const earlier = latest.data().missed;
      tx.update(ref, { ...freshNews(news), missed: { told: earlier?.told ?? signup.told, unknown: !refused || earlier?.unknown === true, at: new Date(now()) } });
    }
  });
  if (waiting) return 'sending';
  if (refused) return 'refused';
  return sent.status === 'sent' ? 'sent' : 'unknown';
}

/**
 * Send one person the news that was given up, for staff. Taking `missed` off
 * the sign-up is the claim: a second press finds none and sends nothing. The
 * hourly pass sends it if this call stops after the claim.
 *
 * When there is newer news that a pass still has to send, that email covers
 * what was given up. It may be leaving now, so this call keeps the pass's
 * `noticeKey`, and one of the two sends it.
 *
 * @param {{ db, getConfig, sendEmail: Function, canAttach?: boolean, now?: () => number, log?: Console }} options
 * @param {{ eventId: string, signupId: string, confirmed: boolean }} request
 *   `confirmed` when staff accept that the first email may have arrived
 * @returns {Promise<'nothing'|'confirm'|'cannot-send'|'sent'|'sending'|'refused'|'unknown'>}
 */
async function resendNotice({ db, getConfig, sendEmail, canAttach = false, now = Date.now, log = console }, { eventId, signupId, confirmed }) {
  const config = await getConfig();
  if (eventEmailProblem(config)) return 'cannot-send';
  const ref = db.collection(SIGNUPS).doc(signupId);
  const eventRef = db.collection(SMALL_EVENTS_COLLECTION).doc(eventId);
  const meetingRef = db.collection(EVENT_PRIVATE).doc(eventId);
  const refusal = await db.runTransaction(async (tx) => {
    const [snap, event, meeting] = await Promise.all([tx.get(ref), tx.get(eventRef), tx.get(meetingRef)]);
    const signup = snap.data();
    if (signup?.eventId !== eventId || !missedTemplate(signup, event.data(), meeting.data() ?? null, now())) return 'nothing';
    if (signup.missed.unknown && !confirmed) return 'confirm';
    if (dueTemplate(signup.told, event.data(), meeting.data() ?? null, now())) return null;
    tx.update(ref, { ...freshNews(signup.missed.told), missed: null });
    return null;
  });
  return refusal ?? tellPerson({ db, sendEmail, canAttach, now, log, config }, { ref, eventRef, meetingRef, lastTry: true });
}

/**
 * One pass over every event ahead, or over one event.
 *
 * @param {{ db, getConfig, sendEmail: Function, canAttach?: boolean, eventId?: string,
 *           deadlineMs?: number, batchSize?: number, now?: () => number, log?: Console }} options
 */
async function runEventNotices({ db, getConfig, sendEmail, canAttach = false, eventId: only = null, now = Date.now, log = console, deadlineMs = now() + RUN_BUDGET_MS, batchSize = BATCH }) {
  const features = await db.collection('config').doc('features').get();
  if (features.data()?.events !== true) return { outcome: 'off' };
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return { outcome: 'off' };
  const events = db.collection(SMALL_EVENTS_COLLECTION);
  const nowIso = new Date(now()).toISOString();
  const ahead = only
    ? [await events.doc(only).get()].filter((snap) => snap.data()?.endsAt > nowIso)
    : (await events.where('endsAt', '>', nowIso).orderBy('endsAt').get()).docs;
  let deps = null;
  for (const { id: eventId, ref: eventRef } of ahead) {
    const total = await db.collection(TOTALS).doc(eventId).get();
    if (!total.data()?.registered) continue;
    const meetingRef = db.collection(EVENT_PRIVATE).doc(eventId);
    const [eventSnap, meetingSnap] = await db.getAll(eventRef, meetingRef);
    if (!eventSnap.exists || publishUnderWay(meetingSnap.data(), now())) continue;
    const news = newsKey(eventSnap.data(), meetingSnap.exists ? meetingSnap.data() : null, now());
    // Somebody whose email was refused stays behind until the next pass, so
    // each batch asks for that many more.
    const seen = new Set();
    while (now() < deadlineMs) {
      const behind = await db.collection(SIGNUPS)
        .where('eventId', '==', eventId).where('status', '==', 'registered').where('told', '!=', news).limit(batchSize + seen.size).get();
      const queue = behind.docs.filter(({ id }) => !seen.has(id));
      if (queue.length === 0) break;
      for (const { id } of queue) seen.add(id);
      deps ??= { db, sendEmail, canAttach, now, log, config: await getConfig() };
      let canSend = true;
      await Promise.all(Array.from({ length: PARALLEL_SENDS }, async () => {
        while (canSend && queue.length > 0 && now() < deadlineMs) {
          const { ref } = queue.shift();
          try {
            canSend = await tellPerson(deps, { ref, eventRef, meetingRef }) !== 'cannot-send' && canSend;
          } catch (err) {
            log.error('event notice failed', { signupId: ref.id, error: String(err?.message || err) });
          }
        }
      }));
      if (!canSend) break;
    }
  }
  return { outcome: 'done' };
}

/** Whether a write to the published event or to its meeting record is news. */
const eventChanged = (before, after) => Boolean(before && after) && eventNews(before) !== eventNews(after);
const meetingChanged = (before, after) => Boolean(after) && !after.waitsForPublish
  && (Boolean(before?.waitsForPublish) || meetingNews(before) !== meetingNews(after));

/** Deployable exports. */
function buildHandlers() {
  const { onDocumentWritten } = require('firebase-functions/v2/firestore');
  const { defineSecret } = require('firebase-functions/params');
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const providerName = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secrets = (SEND_SECRETS_BY_PROVIDER[providerName] || []).map(defineSecret);
  // No `retry`: the hourly branch takes what a failed pass left.
  const onNews = (collection, isNews) => onDocumentWritten({
    region, document: `${collection}/{eventId}`, secrets, timeoutSeconds: 540,
  }, async ({ data, params }) => {
    if (!isNews(data?.before?.data(), data?.after?.data())) return;
    const { getDb } = require('../core/firestore.cjs');
    const { getEventConfig } = require('../core/config.cjs');
    const { getEmailProvider } = require('../email/providers/index.cjs');
    const { createEmailCore } = require('../email/send.cjs');
    const db = getDb();
    const getConfig = () => getEventConfig({ db });
    const provider = getEmailProvider({ env: process.env });
    const { send } = createEmailCore({ db, provider, getConfig });
    await runEventNotices({
      db, getConfig, sendEmail: send, canAttach: provider.capabilities?.attachments === true, eventId: params.eventId,
    });
  });
  return {
    onEventPublished: onNews(SMALL_EVENTS_COLLECTION, eventChanged),
    onEventMeetingSaved: onNews(EVENT_PRIVATE, meetingChanged),
  };
}

module.exports = {
  get handlers() { return buildHandlers(); },
  runEventNotices,
  noticeStatus,
  resendNotice,
  internals: { MAX_TRIES, eventChanged, meetingChanged },
};
