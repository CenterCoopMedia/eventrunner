'use strict';

/**
 * `sendEventNotices`: every five minutes, email the people signed up for a
 * small event what they have not been told yet.
 *
 *   - a reminder one day before the start, and one an hour before
 *   - the current details, when the time, the place or how to join changed
 *   - that the event is cancelled
 *
 * NO QUEUE. A sign-up's `told` holds the last news its holder got, and
 * `newsKey` gives the news as it is now (eventEmail.cjs). A run emails the
 * sign-ups where the two differ. So an edit undone before the next run
 * sends nothing, two edits send one email with the result, and a run that
 * stops early leaves the rest for the next one. A changed email has all the
 * details, so it also stands for a reminder that is due at the same time.
 *
 * ONCE EACH. The email core claims `noticeKey` with the news before it sends,
 * and the key changes only when the result is stored. When storing fails, the
 * same news is not sent again and later news still is. A provider that refuses a message
 * is tried in three runs, then the news counts as told. A send with an
 * unknown result counts as told at once, because a second copy is worse.
 *
 * WHICH EVENTS. Those that have not ended, on a site with the `events`
 * feature on. A hidden event still counts: hiding takes its page off the
 * site, and only cancelling calls the event off.
 */

const { SMALL_EVENTS_COLLECTION } = require('shared/smallEvent');
const { checkDemoWrites, throwIfDemoPolicyUnavailable } = require('../core/demoWrites.cjs');
const { EVENT_PRIVATE } = require('./meeting.cjs');
const { SIGNUPS, TOTALS, freshNews } = require('./signup.cjs');
const { newsKey, sendEventEmail } = require('./eventEmail.cjs');

const MAX_TRIES = 3;
const PARALLEL_SENDS = 10;
/** People read for one event in one run. The next run takes the rest. */
const BATCH = 2000;
/** The 540-second function timeout, less a minute for the sends in flight. */
const RUN_BUDGET_MS = 480_000;

const detailsOf = (key) => key.split(':')[1];

/** The email that takes a person from what they were told to the news now. */
function templateFor(told, news) {
  if (news === 'cancelled') return 'event.cancelled';
  return detailsOf(told) === detailsOf(news) ? 'event.reminder' : 'event.changed';
}

/** Email one person, and store what they know now. False when this site cannot send. */
async function tellPerson(deps, { ref, event, meeting, news }) {
  const { db, log, now } = deps;
  const snap = await ref.get();
  const signup = snap.exists ? snap.data() : null;
  if (signup?.status !== 'registered' || signup.told === news) return true;
  const templateId = templateFor(signup.told, news);
  // A reminder that missed the start is dropped, so it does not take a place
  // in the batch of every later run.
  const late = templateId === 'event.reminder' && now() >= Date.parse(event.startsAt);
  const sent = late ? { status: 'sent' } : await sendEventEmail(deps, {
    templateId, onceKey: `event-notice:${ref.id}:${signup.noticeKey}:${news}`, signupId: ref.id, signup, event, meeting, nowMs: now(),
  });
  if (!sent) return false;
  const tries = signup.noticeTries + 1;
  const refused = sent.status !== 'sent' && !sent.ambiguous;
  if (refused) log.warn('event notice refused', { signupId: ref.id, templateId, tries });
  await db.runTransaction(async (tx) => {
    const latest = await tx.get(ref);
    // Cancelled, or cancelled and signed up again, while the email left.
    if (!latest.exists || latest.data().noticeKey !== signup.noticeKey) return;
    tx.update(ref, refused && tries < MAX_TRIES ? freshNews(signup.told, tries) : freshNews(news));
  });
  return true;
}

/**
 * @param {{ db, getConfig, sendEmail: Function, canAttach?: boolean,
 *           now?: () => number, log?: Console }} options
 */
async function runEventNotices({ db, getConfig, sendEmail, canAttach = false, now = Date.now, log = console }) {
  const features = await db.collection('config').doc('features').get();
  if (features.data()?.events !== true) return;
  const policy = await checkDemoWrites({ db });
  throwIfDemoPolicyUnavailable(policy);
  if (!policy.ok) return;
  const deadline = now() + RUN_BUDGET_MS;
  const ahead = await db.collection(SMALL_EVENTS_COLLECTION).where('endsAt', '>', new Date(now()).toISOString()).orderBy('endsAt').get();
  let deps = null;
  for (const { id: eventId, ref: eventRef } of ahead.docs) {
    const total = await db.collection(TOTALS).doc(eventId).get();
    if (!total.data()?.registered) continue;
    // Both read together, so an email never mixes an old time with a new link.
    const [eventSnap, meetingSnap] = await db.runTransaction((tx) => Promise.all([
      tx.get(eventRef), tx.get(db.collection(EVENT_PRIVATE).doc(eventId)),
    ]));
    if (!eventSnap.exists) continue;
    const event = eventSnap.data();
    const meeting = meetingSnap.exists ? meetingSnap.data() : null;
    const news = newsKey(event, meeting, now());
    const behind = await db.collection(SIGNUPS)
      .where('eventId', '==', eventId).where('status', '==', 'registered').where('told', '!=', news).limit(BATCH).get();
    if (behind.docs.length === 0) continue;
    deps ??= { db, sendEmail, canAttach, now, log, config: await getConfig() };
    const queue = [...behind.docs];
    await Promise.all(Array.from({ length: PARALLEL_SENDS }, async () => {
      while (queue.length > 0 && now() < deadline) {
        const { ref } = queue.shift();
        try {
          if (!await tellPerson(deps, { ref, event, meeting, news })) queue.length = 0;
        } catch (err) {
          log.error('event notice failed', { signupId: ref.id, error: String(err?.message || err) });
        }
      }
    }));
  }
}

/** Deployable exports. */
function buildHandlers() {
  const { onSchedule } = require('firebase-functions/v2/scheduler');
  const { defineSecret } = require('firebase-functions/params');
  const { SEND_SECRETS_BY_PROVIDER } = require('../email/send.cjs').internals;
  const region = (process.env.EVENT_FIREBASE_REGION || '').trim() || 'us-central1';
  const providerName = (process.env.EVENT_EMAIL_PROVIDER || '').trim();
  const secrets = (SEND_SECRETS_BY_PROVIDER[providerName] || []).map(defineSecret);
  return {
    // One run at a time. While a long run works, Cloud Run refuses the next
    // tick, and the tick after that finds whoever is left.
    sendEventNotices: onSchedule({
      region, schedule: 'every 5 minutes', secrets, timeoutSeconds: 540, maxInstances: 1, concurrency: 1,
    }, async () => {
      const { getDb } = require('../core/firestore.cjs');
      const { getEventConfig } = require('../core/config.cjs');
      const { getEmailProvider } = require('../email/providers/index.cjs');
      const { createEmailCore } = require('../email/send.cjs');
      const db = getDb();
      const getConfig = () => getEventConfig({ db });
      const provider = getEmailProvider({ env: process.env });
      const { send } = createEmailCore({ db, provider, getConfig });
      await runEventNotices({ db, getConfig, sendEmail: send, canAttach: provider.capabilities?.attachments === true });
    }),
  };
}

module.exports = {
  get handlers() { return buildHandlers(); },
  runEventNotices,
  internals: { MAX_TRIES },
};
