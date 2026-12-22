// A small event's date, time and place in words. The clock is the event's
// own and the time names its zone. Only eventReaderTime uses another clock.
const LOCALES = { en: 'en-US', es: 'es-US' };

function formatter(event, language, options) {
  return new Intl.DateTimeFormat(LOCALES[language] ?? LOCALES.en, { timeZone: event.timezone, ...options });
}

/** Ends the file name of a picture that staff cut to the wide shape (admin WideCrop.jsx). */
export const WIDE_CROP = '-wide-crop';

/** True for a picture that staff cut to the shape of the event page. */
export function isWideCrop(path) {
  return new RegExp(`${WIDE_CROP}\\.[a-z]+$`).test(path ?? '');
}

const DAY = { month: 'long', day: 'numeric', year: 'numeric' };

function sameDay(event) {
  const day = formatter(event, 'en', DAY);
  return day.format(new Date(event.startsAt)) === day.format(new Date(event.endsAt));
}

/** "January 14, 2027", or "May 13–14, 2027" for an event over several days. */
export function eventDays(event, language) {
  // Two days of one month close up; Intl puts thin spaces around the dash.
  return formatter(event, language, DAY).formatRange(new Date(event.startsAt), new Date(event.endsAt))
    .replace(/(^|\D)(\d{1,2})\s–\s(\d{1,2}\D)/, '$1$2–$3');
}

/** The start time, "2:00 PM EST", or null for an event over several days. */
export function eventStartTime(event, language) {
  if (!sameDay(event)) return null;
  return formatter(event, language, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(event.startsAt));
}

/** The whole time line for the event's own page: "Thursday, 2:00 – 3:00 PM EST". */
export function eventHours(event, language, day = { weekday: 'long' }) {
  const hours = { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
  const range = (options) => formatter(event, language, options).formatRange(new Date(event.startsAt), new Date(event.endsAt));
  if (!sameDay(event)) return range({ ...DAY, ...hours });
  return `${formatter(event, language, day).format(new Date(event.startsAt))}, ${range(hours)}`;
}

/**
 * The same time on the reader's clock: "Thursday, 11:00 AM – 12:00 PM PST",
 * with the date when it is another one there. Null when both clocks agree
 * from start to end, whatever the two zones are called.
 */
export function eventReaderTime(event, language, timezone) {
  const here = { ...event, timezone };
  const wall = (shown, at, options) => formatter(shown, 'en', options).format(new Date(at));
  const differs = (at, options) => wall(event, at, options) !== wall(here, at, options);
  const clock = { dateStyle: 'short', timeStyle: 'short' };
  if (!differs(event.startsAt, clock) && !differs(event.endsAt, clock)) return null;
  return eventHours(here, language, differs(event.startsAt, DAY) ? { weekday: 'long', month: 'long', day: 'numeric' } : undefined);
}

/** Where the event is: the venue, "Online", or both. */
export function eventPlace(event, text) {
  const online = text('Online', 'En línea');
  if (event.format === 'online') return online;
  if (event.format === 'hybrid') return [event.venueName, online].filter(Boolean).join(text(' and ', ' y ')).replace(/ (and|y) Online$/, ' $1 online');
  return event.venueName ?? '';
}
