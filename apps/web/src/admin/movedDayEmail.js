// The draft email that a moved event day offers (#2454). It goes to everybody
// with a ticket for that day only: the audience `day:<id>` in
// functions/src/announcements/audience.cjs. Nothing here sends.
import { contentLanguages } from 'shared/contentLanguages';

/** "Friday, May 14, 2027", or "viernes 14 de mayo de 2027". A day can move to another year. */
export function fullDayName(date, language = 'en') {
  const name = new Intl.DateTimeFormat(language === 'es' ? 'es-US' : 'en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
    .format(new Date(`${date}T12:00:00Z`));
  return language === 'es' ? name.replace(',', '') : name;
}

/** @param {{ dayId: string, from: string, to: string }} move the day and its two dates, as YYYY-MM-DD */
export function movedDayEmail({ dayId, from, to }, eventConfig) {
  const draft = {
    audience: `day:${dayId}`,
    subject: `New date for your ticket: ${fullDayName(to)}`,
    message: `The event day on ${fullDayName(from)} moved to ${fullDayName(to)}.\n\nYour ticket for that day moved with it and is valid on the new date. You do not need to do anything to keep your ticket.`,
  };
  if (!contentLanguages(eventConfig).available.includes('es')) return draft;
  return {
    ...draft,
    spanishSubject: `Nueva fecha para tu entrada: ${fullDayName(to, 'es')}`,
    spanishMessage: `El día del evento previsto para el ${fullDayName(from, 'es')} pasó al ${fullDayName(to, 'es')}.\n\nTu entrada para ese día cambió con él y es válida en la nueva fecha. No tienes que hacer nada para conservarla.`,
  };
}
