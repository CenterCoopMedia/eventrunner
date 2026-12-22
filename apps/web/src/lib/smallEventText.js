// A small event's date, time and place in words. The clock is the event's
// own, never the reader's, and the time names its zone.
const LOCALES = { en: 'en-US', es: 'es-US' };

function formatter(event, language, options) {
  return new Intl.DateTimeFormat(LOCALES[language] ?? LOCALES.en, { timeZone: event.timezone, ...options });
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
export function eventHours(event, language) {
  const one = sameDay(event);
  const options = { ...(one ? { weekday: 'long' } : DAY), hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
  if (!one) return formatter(event, language, options).formatRange(new Date(event.startsAt), new Date(event.endsAt));
  const { weekday, ...hours } = options;
  return `${formatter(event, language, { weekday }).format(new Date(event.startsAt))}, ${
    formatter(event, language, hours).formatRange(new Date(event.startsAt), new Date(event.endsAt))}`;
}

/** Where the event is: the venue, "Online", or both. */
export function eventPlace(event, text) {
  const online = text('Online', 'En línea');
  if (event.format === 'online') return online;
  if (event.format === 'hybrid') return [event.venueName, online].filter(Boolean).join(text(' and ', ' y ')).replace(/ (and|y) Online$/, ' $1 online');
  return event.venueName ?? '';
}
