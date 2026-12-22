'use strict';

// One arrival per event day for each ticket (#2262).
//
// `arrivals` lists every arrival, oldest first. `checkedInAt` and
// `checkedInByUid` repeat the latest one, so a query, a filter and every rule
// about a "checked-in ticket" read one field. A ticket checked in before
// arrivals existed has only those two fields, and counts as one arrival.

const { splitEventDateTime } = require('shared/eventDateTime');

/**
 * @param {{ arrivals?: Array<{ at: unknown, byUid: string|null }>, checkedInAt?: unknown, checkedInByUid?: string|null }} ticket
 * @returns {Array<{ at: unknown, byUid: string|null }>} oldest first
 */
function arrivalsOf(ticket) {
  if (!ticket?.checkedInAt) return [];
  if (Array.isArray(ticket.arrivals) && ticket.arrivals.length) return ticket.arrivals;
  return [{ at: ticket.checkedInAt, byUid: ticket.checkedInByUid || null }];
}

/** The ticket fields that hold these arrivals. */
function arrivalPatch(arrivals) {
  const latest = arrivals.at(-1);
  return { arrivals, checkedInAt: latest?.at ?? null, checkedInByUid: latest?.byUid ?? null };
}

/**
 * The event day a moment belongs to, named by the local time the day opens:
 * the latest day that has opened, or the first day before the event. So a
 * one-day event admits a ticket once, also after midnight or when a badge is
 * collected the evening before.
 *
 * A day opens at midnight, not at its start time, because people arrive
 * before the start. A second day on one date (a main day and an evening
 * event, #1994) opens when the day before it ends. An event without days
 * uses the calendar date.
 *
 * @param {Date} at
 * @param {{ timezone?: string, days?: Array<{ date?: string, endTime?: string }> }} [event] config/event, days in time order
 * @returns {string} YYYY-MM-DD, or YYYY-MM-DDTHH:MM for a second day on a date
 */
function arrivalDay(at, event) {
  const instant = at.toISOString();
  // A time zone nobody can read must not stop the door.
  const local = splitEventDateTime(instant, event?.timezone) ?? splitEventDateTime(instant, 'UTC');
  const days = (Array.isArray(event?.days) ? event.days : []).filter((day) => day?.date);
  const opens = days.map((day, i) => (days[i - 1]?.date === day.date ? `${day.date}T${days[i - 1].endTime}` : day.date));
  return opens.filter((open) => open <= `${local.date}T${local.time}`).at(-1) ?? opens[0] ?? local.date;
}

/** A stored moment, whether Firestore returned a Timestamp, a Date or text. */
function dateOf(value) {
  return typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
}

/** Whether the ticket's latest arrival is on the event day of `at`. */
function arrivedOnDay(ticket, at, event) {
  const latest = arrivalsOf(ticket).at(-1);
  return Boolean(latest) && arrivalDay(dateOf(latest.at), event) === arrivalDay(at, event);
}

module.exports = { arrivalsOf, arrivalPatch, arrivedOnDay, internals: { arrivalDay } };
