'use strict';

const { dayLabel } = require('./dayLabel.cjs');

// The event days a ticket is valid on, in words (#2454): the door, the order,
// the export, checkout, the ticket and its email all say them the same way.

const LOCALES = Object.freeze({ en: 'en-US', es: 'es-US' });

/**
 * "Friday, May 14", or "viernes 14 de mayo" in Spanish. Two event days can
 * share a date (a main day and an evening event), so those add their label.
 *
 * @param {{ id: string, date: string, label?: string }} day
 * @param {Array<{ id: string, date: string }>} days every event day
 */
function eventDayName(day, days, language = 'en') {
  const date = new Intl.DateTimeFormat(LOCALES[language] || LOCALES.en, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' })
    .format(new Date(`${day.date}T12:00:00Z`));
  const name = language === 'es' ? date.replace(',', '') : date;
  const shared = days.some((other) => other.id !== day.id && other.date === day.date);
  return shared && day.label ? `${name} (${dayLabel(day.label, language)})` : name;
}

/** The names of these days, in event order. */
function ticketDayNames(dayIds, days, language) {
  const all = (Array.isArray(days) ? days : []).filter((day) => day?.date);
  return all.filter((day) => dayIds.includes(day.id)).map((day) => eventDayName(day, all, language));
}

const joinDays = (names, language) => [names.slice(0, -1).join('; '), names.at(-1)].filter(Boolean).join(language === 'es' ? ' y ' : ' and ');

/** The names as one text: "Thursday, May 13 and Saturday, May 15". Each name can hold a comma, so three or more take semicolons. */
function ticketDaysText(dayIds, days, language) {
  return joinDays(ticketDayNames(dayIds, days, language), language);
}

/** What a buyer reads: "Valid only on Friday, May 14". `dayIds` is null for the whole event. */
function ticketDaysSentence(dayIds, days, language) {
  if (!dayIds) return language === 'es' ? 'Acceso todos los días del evento' : 'Valid on all event days';
  const names = ticketDayNames(dayIds, days, language);
  if (!names.length) return '';
  return language === 'es' ? `Acceso solo ${joinDays(names.map((name) => `el ${name}`), language)}` : `Valid only on ${joinDays(names, language)}`;
}

module.exports = { ticketDayNames, ticketDaysText, ticketDaysSentence };
