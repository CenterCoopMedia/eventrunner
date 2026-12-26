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
const { openDayAt } = require('shared/zoneClock');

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

// A bank payment takes up to four business days to clear. The fifth covers a bank holiday.
const BANK_BUSINESS_DAYS = 5;

/**
 * Whether a bank payment made just before Checkout expires clears before
 * the first day the seats can still admit. Past days cannot use a new seat.
 */
function bankPaymentClears(seats, at, expiresAt, event) {
  const selectedAt = localTime(at, event);
  const last = new Date(`${localTime(expiresAt, event).date}T00:00:00Z`);
  for (let left = BANK_BUSINESS_DAYS; left > 0;) {
    last.setUTCDate(last.getUTCDate() + 1);
    if (![0, 6].includes(last.getUTCDay())) left -= 1;
  }
  const until = last.toISOString().slice(0, 10);
  return !eventDays(event).some((day) => day.date <= until
    && `${day.date}T${day.endTime}` >= `${selectedAt.date}T${selectedAt.time}`
    && seats.some((seat) => !seat.dayIds || seat.dayIds.includes(day.id)));
}

/** The event day a moment belongs to (shared/zoneClock openDayAt). */
function openDay(at, event) {
  const local = localTime(at, event);
  return openDayAt(`${local.date}T${local.time}`, eventDays(event));
}

const arrivalDay = (at, event) => openDay(at, event).opens;

/** The id of the event day a moment belongs to, or null for an event without days. */
const eventDayId = (at, event) => openDay(at, event).id;

/** A stored moment, whether Firestore returned a Timestamp, a Date or text. */
function dateOf(value) {
  return typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
}

/** The ticket's arrival on the event day of `at`, or undefined. */
function arrivalOnDay(ticket, at, event) {
  const day = arrivalDay(at, event);
  return arrivalsOf(ticket).find((arrival) => arrivalDay(dateOf(arrival.at), event) === day);
}

module.exports = { arrivalsOf, arrivalPatch, arrivalOnDay, bankPaymentClears, dateOf, eventDayId, hasDayLeft, internals: { arrivalDay } };
