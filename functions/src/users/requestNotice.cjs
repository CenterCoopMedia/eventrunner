'use strict';

/**
 * Tells the Owners that people asked to attend (issue #2795), on a site where
 * a new account is a request (shared/registration takesRequestsToAttend).
 *
 * At most one email a day, and none while nobody new asked: a person who waits
 * from an earlier email is not named again. The Overview shows the full count.
 *
 * `reminder_schedule_runs/requests` holds `noticedThrough` (the requests up to
 * that time are done) and `noticedAt` (the last email). Both move before the email leaves, so a mail fault
 * cannot repeat the email each hour: the Email log shows an email that failed.
 * The first pass on a site looks back one hour only, so a site that already
 * has old requests gets no email about them.
 */

const { getEventPhase } = require('shared/config/lifecycle');
const { isWaitingRequest, takesRequestsToAttend } = require('shared/registration');
const { eventPageUrl } = require('../core/config.cjs');
const { SITE_TEAM } = require('./lifecycle.cjs');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const dateOf = (value) => value.toDate?.() ?? new Date(value);

/** @param {{ db: object, getConfig: () => Promise<object>, notifyOperator?: Function, env?: object, now?: () => number }} deps */
async function runRequestNotice({ db, getConfig, notifyOperator, env = process.env, now = Date.now }) {
  const config = await getConfig();
  const nowMs = now();
  const takesRequests = takesRequestsToAttend(config?.event, {
    features: config?.features, ticketingProvider: (env.EVENT_TICKETING_PROVIDER || '').trim(),
  });
  // The dates count on a site with no announced date too, as on the site.
  const over = ['ended', 'archived'].includes(getEventPhase({ ...config?.event, announcedAt: '1970-01-01T00:00' }, new Date(nowMs)));
  if (!notifyOperator || !takesRequests || over) return { outcome: 'off' };

  const ref = db.collection('reminder_schedule_runs').doc('requests');
  const { noticedThrough, noticedAt } = (await ref.get()).data() ?? {};
  if (noticedAt && nowMs - dateOf(noticedAt).getTime() < DAY_MS) return { outcome: 'waits' };
  const from = noticedThrough ? dateOf(noticedThrough) : new Date(nowMs - HOUR_MS);
  const recent = await db.collection('users').where('createdAt', '>', from).get();
  const count = recent.docs.filter((doc) => isWaitingRequest(doc.data()) && doc.data().role !== SITE_TEAM).length;
  if (count === 0) {
    if (!noticedThrough) await ref.set({ noticedThrough: from });
    return { outcome: 'nothing' };
  }
  await ref.set({ noticedThrough: new Date(nowMs), noticedAt: new Date(nowMs) });
  const url = eventPageUrl(config, '/admin/attendees', env);
  await notifyOperator({
    kind: 'approval-required',
    title: count === 1 ? '1 person asked to attend' : `${count} people asked to attend`,
    summary: 'Approve or decline each request in Attendees. You get at most one of these emails a day.',
    ...(url ? { url: `${url}?status=pending` } : {}),
  });
  return { outcome: 'sent' };
}

module.exports = { runRequestNotice };
