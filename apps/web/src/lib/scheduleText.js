// The schedule as plain text (issue #166).
//
// ONE PROGRAMME, EVERY CONFIGURED DAY. The screen shows one day at a time;
// the text view is the whole run — the thing a run-of-show doc, a mail to
// volunteers, or a paste into any tool needs. It mirrors the printed
// handout's completeness: every day, every session, every calling point,
// the line and the room — and it adds nothing the page does not state.
import { dayLabel } from 'shared/dayLabel';
import { formatDayDate } from './eventTime.js';
import { formatSessionStart, formatSessionTimeRange } from './sessionTime.js';
import { withCallingPoints } from './scheduleGrid.js';
import { sessionPlainTitle } from 'shared/sessionCancelled';
import { sessionRoom } from 'shared/venue';

/** "A · Practice", or null where the session runs on no line. */
function lineLabel(session, columns) {
  const letter = typeof session?.track === 'string' ? session.track.trim().toUpperCase() : '';
  const column = columns.find((one) => one.letter === letter);
  return column ? `${column.letter} · ${column.name}` : null;
}

/**
 * The full programme as plain text.
 *
 * @param {{
 *   days: object[],
 *   sessionsByDay: Map<string, object[]>,
 *   columns: Array<{ letter: string, name: string }>,
 *   eventConfig: object,
 *   speakerNamesById?: Map<string, string>,
 *   text?: (english: string, spanish: string) => string,
 *   language?: string,
 *   heading?: string,
 *   note?: string|null, a line under the heading, such as whose time this is
 * }} args
 * @returns {string}
 */
export function schedulePlainText({
  days,
  sessionsByDay,
  columns,
  eventConfig,
  speakerNamesById = null,
  text = (english) => english,
  language = 'en',
  heading = text('Full programme', 'Programa completo'),
  note = null,
}) {
  const safeDays = Array.isArray(days) ? days : [];
  const safeColumns = Array.isArray(columns) ? columns : [];
  const eventName =
    typeof eventConfig?.name === 'string' && eventConfig.name.trim()
      ? eventConfig.name.trim()
      : null;
  const out = [];
  out.push(eventName ? `${eventName} — ${heading}` : heading);
  if (note) out.push(note);

  for (const day of safeDays) {
    const date = formatDayDate(day, eventConfig?.timezone, language);
    out.push('');
    out.push(date ? `${dayLabel(day.label, language)} · ${date}` : dayLabel(day.label, language));

    const entries = withCallingPoints(sessionsByDay?.get(day.id) ?? []);
    if (entries.length === 0) {
      out.push(`  ${text('No sessions are announced for this day.', 'No hay sesiones anunciadas para este día.')}`);
      continue;
    }

    for (const entry of entries) {
      const { session, children } = entry;
      const range = formatSessionTimeRange(eventConfig, session, language);
      const time = range
        ? `${range.startLabel}${range.endLabel ? `–${range.endLabel}` : ''}`
        : text('Time to be announced', 'Hora por confirmar');
      out.push('');
      out.push(`${time}  ${sessionPlainTitle(session)}`);
      const meta = [lineLabel(session, safeColumns), sessionRoom(eventConfig, session)].filter(Boolean).join(' · ');
      if (meta) out.push(`  ${meta}`);
      if (speakerNamesById instanceof Map && Array.isArray(session.speakerIds)) {
        const names = session.speakerIds
          .map((id) => speakerNamesById.get(id))
          .filter(Boolean)
          .join(', ');
        if (names) out.push(`  ${text('Speakers', 'Ponentes')}: ${names}`);
      }

      for (const child of children) {
        const start = formatSessionStart(eventConfig, child, language);
        out.push(`    ${start ? start.startLabel : '—'}  ${sessionPlainTitle(child)} (${text('part of', 'parte de')} ${session.title})`);
      }
    }
  }

  return out.join('\n');
}
