'use strict';

// One arrival per event day for each ticket (#2262).
//
// `arrivals` lists every arrival, oldest first. `checkedInAt` and
// `checkedInByUid` repeat the latest one, so a query, a filter and every rule
// about a "checked-in ticket" read one field. A ticket checked in before
// arrivals existed has only those two fields, and counts as one arrival.
// An arrival that staff allowed on a day the ticket is not for also holds
// `wrongDay: { day, reason }` (#2454). Only staff may read it.

const { splitEventDateTime } = require('shared/eventDateTime');

// An evening that runs past midnight counts as the day it started (#2454), so
// a new date opens at 4:00 AM on the event's clock: after the latest party and
// before the earliest doors.
const DAY_OPENS = '04:00';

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

/** The moment on the event's clock. A time zone nobody can read must not stop the door. */
function localTime(at, event) {
  const instant = at.toISOString();
  return splitEventDateTime(instant, event?.timezone) ?? splitEventDateTime(instant, 'UTC');
}

function eventDays(event) {
  return (Array.isArray(event?.days) ? event.days : []).filter((day) => day?.date);
}

/**
 * Whether a ticket for these days still has a day to come or under way
 * (#2454), so nobody buys admission to a day that is over. `dayIds` is null
 * for the whole event; the event's own end closes those sales.
 */
function hasDayLeft(dayIds, at, event) {
  if (!dayIds) return true;
  const local = localTime(at, event);
  return eventDays(event).some((day) => dayIds.includes(day.id) && `${day.date}T${day.endTime}` >= `${local.date}T${local.time}`);
}

/**
 * The event day a moment belongs to, named by the local time the day opens:
 * the latest day that has opened, or the first day before the event. So a
 * one-day event admits a ticket once, also after midnight or when a badge is
 * collected the evening before.
 *
 * A day opens at DAY_OPENS, not at its start time, because people arrive
 * before the start; a day that starts earlier opens at its start. A second
 * day on one date (a main day and an evening event, #1994) opens when the day
 * before it ends. An event without days uses the calendar date.
 *
 * @param {Date} at
 * @param {{ timezone?: string, days?: Array<{ date?: string, startTime?: string, endTime?: string }> }} [event] config/event, days in time order
 * @returns {{ opens: string, id: string|null }} when it opens, YYYY-MM-DDTHH:MM, or the date for an event without days
 */
function openDay(at, event) {
  const local = localTime(at, event);
  const days = eventDays(event);
  const opens = days.map((day, i) => {
    const time = days[i - 1]?.date === day.date ? days[i - 1].endTime : day.startTime < DAY_OPENS ? day.startTime : DAY_OPENS;
    return { opens: `${day.date}T${time}`, id: day.id ?? null };
  });
  return opens.filter((day) => day.opens <= `${local.date}T${local.time}`).at(-1) ?? opens[0] ?? { opens: local.date, id: null };
}

const arrivalDay = (at, event) => openDay(at, event).opens;

/** The id of the event day a moment belongs to, or null for an event without days. */
const eventDayId = (at, event) => openDay(at, event).id;

/** A stored moment, whether Firestore returned a Timestamp, a Date or text. */
function dateOf(value) {
  return typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
}

/** Whether the ticket has an arrival on the event day of `at`. */
function arrivedOnDay(ticket, at, event) {
  const day = arrivalDay(at, event);
  return arrivalsOf(ticket).some((arrival) => arrivalDay(dateOf(arrival.at), event) === day);
}

module.exports = { arrivalsOf, arrivalPatch, arrivedOnDay, eventDayId, hasDayLeft, internals: { arrivalDay } };
