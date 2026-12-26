'use strict';

/**
 * Tells the Owners that people asked to attend (issue #2795), on a site where
 * a new account is a request (shared/registration takesRequestsToAttend).
 *
 * Only while `config/event.registration.requestEmails` is on: Event settings
 * has the switch, a new site starts with it on, and an older site with it off.
 *
 * At most one email a day, and none while nobody new asked: a person who waits
 * from an earlier email is not named again. The Overview shows the full count.
 *
 * `reminder_schedule_runs/requests` holds `noticedThrough` (the requests up to
 * that time are done) and `noticedAt` (the last email). One pass claims both in
 * a transaction before the email leaves: two passes together send one email,
 * and a mail fault cannot repeat it each hour. A lost email is logged.
 * A pass leaves out the last five minutes: an account gets its time before its
 * record is saved, and the next pass must still find a record saved late.
 * The first pass on a site looks back one hour only, so a site that already
 * has old requests gets no email about them.
 */

const { getEventPhase } = require('shared/config/lifecycle');
const { isWaitingRequest, takesRequestsToAttend } = require('shared/registration');
const { eventPageUrl } = require('../core/config.cjs');
const { SITE_TEAM } = require('./lifecycle.cjs');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SETTLE_MS = 5 * 60 * 1000;

const dateOf = (value) => value.toDate?.() ?? new Date(value);

/** @param {{ db: object, getConfig: () => Promise<object>, notifyOperator?: Function, env?: object, now?: () => number, log?: Pick<Console, 'error'> }} deps */
async function runRequestNotice({ db, getConfig, notifyOperator, env = process.env, now = Date.now, log = console }) {
  const config = await getConfig();
  const nowMs = now();
  const takesRequests = takesRequestsToAttend(config?.event, {
    features: config?.features, ticketingProvider: (env.EVENT_TICKETING_PROVIDER || '').trim(),
  });
  // The dates count on a site with no announced date too, as on the site.
  const over = ['ended', 'archived'].includes(getEventPhase({ ...config?.event, announcedAt: '1970-01-01T00:00' }, new Date(nowMs)));
  if (!notifyOperator || !takesRequests || over || config.event.registration.requestEmails !== true) return { outcome: 'off' };

  const ref = db.collection('reminder_schedule_runs').doc('requests');
  const { noticedThrough, noticedAt } = (await ref.get()).data() ?? {};
  const seen = noticedThrough ? dateOf(noticedThrough).getTime() : null;
  if (noticedAt && nowMs - dateOf(noticedAt).getTime() < DAY_MS) return { outcome: 'waits' };
  const from = new Date(seen ?? nowMs - HOUR_MS);
  const through = new Date(nowMs - SETTLE_MS);
  const recent = await db.collection('users').where('createdAt', '>', from).where('createdAt', '<=', through).get();
  const count = recent.docs.filter((doc) => isWaitingRequest(doc.data()) && doc.data().role !== SITE_TEAM).length;
  if (count === 0) {
    // Never over the claim of a pass that ran beside this one.
    if (seen === null) {
      await db.runTransaction(async (tx) => {
        if (!(await tx.get(ref)).exists) tx.set(ref, { noticedThrough: from });
      });
    }
    return { outcome: 'nothing' };
  }
  const claimed = await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data()?.noticedThrough;
    if ((current ? dateOf(current).getTime() : null) !== seen) return false;
    tx.set(ref, { noticedThrough: through, noticedAt: new Date(nowMs) });
    return true;
  });
  if (!claimed) return { outcome: 'waits' };
  const url = eventPageUrl(config, '/admin/attendees', env);
  const title = count === 1 ? '1 person asked to attend' : `${count} people asked to attend`;
  const sent = await notifyOperator({
    kind: 'approval-required',
    title,
    summary: 'Approve or decline each request in Attendees. You get at most one of these emails a day.',
    ...(url ? { url: `${url}?status=pending` } : {}),
    owner: {
      title,
      paragraphs: [
        count === 1 ? 'A person made an account on your event site and waits for your answer.' : `${count} people made an account on your event site and wait for your answer.`,
        `${count === 1 ? 'This person' : 'They'} cannot use the pages for approved attendees until you approve the request.`,
        'Open Attendees, then approve or decline each request. You get at most one of these emails a day.',
      ],
      path: '/admin/attendees?status=pending',
      linkText: 'Open Attendees',
    },
  });
  if (sent?.delivered) return { outcome: 'sent' };
  // A site with no notifier (sink 'none') has nobody to tell.
  if (sent?.sink !== 'none') log.error('the email about new requests to attend did not go out', { count, error: sent?.error ?? null });
  return { outcome: 'not-sent' };
}

module.exports = { runRequestNotice };
