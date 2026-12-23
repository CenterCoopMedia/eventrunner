'use strict';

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
  return shared && day.label ? `${name} (${day.label})` : name;
}

/** The names of these days, in event order. */
function ticketDayNames(dayIds, days, language) {
  const all = (Array.isArray(days) ? days : []).filter((day) => day?.date);
  return all.filter((day) => dayIds.includes(day.id)).map((day) => eventDayName(day, all, language));
}

/** The names as one text: "Thursday, May 13 and Saturday, May 15". Each name can hold a comma, so three or more take semicolons. */
function ticketDaysText(dayIds, days, language) {
  const names = ticketDayNames(dayIds, days, language);
  return [names.slice(0, -1).join('; '), names.at(-1)].filter(Boolean).join(language === 'es' ? ' y ' : ' and ');
}

module.exports = { ticketDayNames, ticketDaysText };
