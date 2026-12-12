'use strict';

// The pitch call's open/closed rule on its own, so a public page that only
// shows or hides the pitch link does not load the rest of pitch.cjs.

const { isValidCalendarDate } = require('./config/values.cjs');

const RFC3339_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/** Return a canonical RFC3339 instant, or null. */
function readClosesAt(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(RFC3339_RE);
  if (!match) return null;
  const [, y, mo, d, h, mi, s, , oh, om] = match;
  const [hour, minute, second, offsetHour, offsetMinute] = [h, mi, s, oh ?? '0', om ?? '0'].map(Number);
  if (!isValidCalendarDate(`${y}-${mo}-${d}`)
      || hour > 23 || minute > 59 || second > 59
      || offsetHour > 23 || offsetMinute > 59) return null;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : null;
}

/**
 * Whether a stored config/pitch_call document takes pitches at nowMs. It
 * must be enabled. A stored null deadline stays open until staff turn the
 * call off by hand; any other deadline must be a valid instant still ahead.
 * A missing or malformed deadline reads as closed. The server, /pitch and
 * the home page all use this one rule. An external form does not change
 * it: the form's link shows only while this is true.
 */
function isPitchCallOpen(call, nowMs) {
  if (!call || typeof call !== 'object' || call.enabled !== true) return false;
  if (call.closesAt === null) return true;
  const closesAt = readClosesAt(call.closesAt);
  return Boolean(closesAt) && Date.parse(closesAt) > nowMs;
}

module.exports = { readClosesAt, isPitchCallOpen };
