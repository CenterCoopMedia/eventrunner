'use strict';

/**
 * The stop for bulk email when too much of a site's mail bounces or is
 * reported as spam (issue #671).
 *
 * Every client site has its own Postmark server, and all the servers are in
 * one account. Postmark's terms ask for a bounce rate under 10% and a spam
 * complaint rate under 0.1%, and let Postmark pause or cancel the account
 * over that. A pause stops sign-in codes, tickets and receipts on every
 * client's site, so a site over a limit stops its own announcements and
 * attendee reminders first.
 *
 * The numbers are Postmark's own for this site's server, over HOLD_DAYS.
 * compose.cjs resolveChannel() asks here, so the check runs before a send
 * and again before every chunk. Email to one person never asks: codes,
 * tickets, receipts and invoices do not use resolveChannel().
 *
 * RELEASE. The hold ends when the numbers go back under the limits. An
 * operator can end it earlier with `config/providers.email.holdCountsFrom`,
 * a date (YYYY-MM-DD): nothing sent before that date counts. Postmark counts
 * whole days, so a hold that today's mail caused needs tomorrow's date, and
 * until then nothing is held. A later date is a mistake and is ignored, or it
 * would turn the check off for good.
 *
 * SEND ANYWAY. An event-day message cannot wait for that, so from the day
 * before the first event day through the last one an Owner may send over the
 * hold, one send at a time, and support hears of it at once. Not on other
 * days: a hold that the sender can always lift stops nobody.
 */

const { nowInZone } = require('shared/zoneClock');

const HOLD_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_BOUNCE_RATE = 0.1;
const MAX_COMPLAINT_RATE = 0.001;
// Ours, not Postmark's. Without them one wrong address in a first send to 8
// people is 12.5% bounced, and one spam report among 300 people is 0.33%:
// both would hold the announcements of a small event that did nothing wrong.
const MIN_BOUNCES = 10;
const MIN_COMPLAINTS = 3;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ERRORS = 'system_errors';

const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * @param {{ provider: object, config: object, now?: () => number, log?: Pick<Console, 'warn'> }} args
 * @returns {Promise<{ sent: number, bounced: number, complaints: number, fromDate: string }|null>} the numbers over a limit, or null
 */
async function findHold({ provider, config, now = Date.now, log = console }) {
  if (typeof provider.getDeliveryCounts !== 'function') return null;
  const start = isoDate(now() - HOLD_DAYS * DAY_MS);
  const released = config?.providers?.email?.holdCountsFrom;
  // Two days: tomorrow for the operator can be the day after in UTC.
  const valid = typeof released === 'string' && DATE_RE.test(released) && released <= isoDate(now() + 2 * DAY_MS);
  if (valid && released > isoDate(now())) return null;
  const fromDate = valid && released > start ? released : start;
  let counts;
  try {
    counts = await provider.getDeliveryCounts({ fromDate });
  } catch (err) {
    // An outage of the numbers must not stop an event-day message.
    log.warn('bulk email goes on without the bounce and spam numbers', err);
    return null;
  }
  const { sent, bounced, complaints } = counts;
  const over = (count, min, rate) => count >= min && count >= sent * rate;
  return over(bounced, MIN_BOUNCES, MAX_BOUNCE_RATE) || over(complaints, MIN_COMPLAINTS, MAX_COMPLAINT_RATE)
    ? { sent, bounced, complaints, fromDate }
    : null;
}

/** The numbers as one sentence, counts only, for the page and the alert. */
function holdNumbers({ sent, bounced, complaints, fromDate }) {
  const since = new Date(fromDate).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
  return `Since ${since}, this site sent ${sent} emails: ${bounced} bounced and ${complaints} ${complaints === 1 ? 'was' : 'were'} reported as spam.`;
}

/** From the day before the first event day through the last one, on the event's clock. */
function isEventTime(event, nowMs) {
  const dates = (Array.isArray(event?.days) ? event.days : []).map((day) => day?.date).filter((date) => DATE_RE.test(date)).sort();
  if (dates.length === 0 || !event.timezone) return false;
  try {
    const today = nowInZone(event.timezone, new Date(nowMs)).slice(0, 10);
    return today >= isoDate(Date.parse(dates[0]) - DAY_MS) && today <= dates.at(-1);
  } catch {
    return false; // The time zone is not one.
  }
}

/** Whether this person may send over the hold now. */
const maySendAnyway = ({ tier, config, nowMs }) => tier === 'operator' && isEventTime(config?.event, nowMs);

/** Why nothing can be sent, for the composer: it alone has "Send anyway", and only near the event. */
const blockerText = (channel, config, nowMs) => (channel.hold && isEventTime(config?.event, nowMs)
  ? `${channel.message} An Owner can send anyway from the preview.`
  : channel.message);

/** The channel under a hold, for the callers that may send over it. */
const channelUnderHold = (channel) => (channel.hold ? channel.underHold : channel);

/**
 * Tell support, through system_errors as every other alert: one row a day for
 * a hold, and one for each send over it. Never stops the caller.
 */
async function reportHold({ db, hold, sendId = null, now = Date.now, log = console }) {
  const nowMs = now();
  const id = sendId ? `mail-hold-sent-${sendId}` : `mail-hold-${isoDate(nowMs)}`;
  try {
    await db.collection(ERRORS).doc(id).create({
      kind: sendId ? 'mail-hold-sent-anyway' : 'mail-hold',
      message: `${sendId
        ? 'An Owner sent an announcement while announcement email is on hold.'
        : 'Announcement email from this site is on hold.'} ${holdNumbers(hold)}`,
      stack: null,
      url: null,
      userAgent: null,
      context: null,
      ipHash: null,
      resolved: false,
      alertedAt: null,
      createdAt: new Date(nowMs),
    });
  } catch (err) {
    if (err?.code === 6 || err?.code === 'already-exists') return;
    log.error('the announcement email hold was not reported', err);
  }
}

module.exports = {
  HOLD_DAYS, MIN_BOUNCES, MIN_COMPLAINTS, findHold, holdNumbers, isEventTime, maySendAnyway, blockerText, channelUnderHold, reportHold,
};
