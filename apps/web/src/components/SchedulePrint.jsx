// The printed programme (design brief §2.1; every visual story, part 2,
// "Print view").
//
// A registration desk hands this out. So it is not the screen with the
// controls hidden — it is its own view, written for paper: every day of
// the event rather than the one on screen, every session and every calling
// point listed, each line named by its letter and its name, and no control
// anywhere, because a button on paper is a lie.
//
// ONE PRINT VIEW, SIX REGISTERS. Each story asks for a different printed
// object — Broadsheet's ruled programme page, Civic's posted agenda,
// Field Guide's dated observation sheet, Atlas's pocket timetable — and
// those are differences of type and tone, not of structure. They ride the
// active preset automatically here: the faces are the four role tokens and
// the rules are the rule tokens, so the same markup prints as whichever
// object the client's preset is. Nothing in this file asks which theme is
// active.
//
// IT IS NOT A SECOND COPY OF THE PAGE ON SCREEN. `display: none` outside
// print media keeps it out of the layout AND out of the accessibility
// tree, so a screen reader never meets a session twice (index.css).
import { dayLabel } from 'shared/dayLabel';
import { memo } from 'react';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { formatDayDate } from '../lib/eventTime.js';
import { formatSessionStart, formatSessionTimeRange } from '../lib/sessionTime.js';
import { withCallingPoints } from '../lib/scheduleGrid.js';
import { sessionPlainTitle } from 'shared/sessionCancelled';
import { sessionRoom } from 'shared/venue';
import './schedulePrint.css';

/** "A · Practice", or nothing where the session runs on no line. */
function lineLabel(session, columns) {
  const letter = typeof session?.track === 'string' ? session.track.trim().toUpperCase() : '';
  const column = columns.find((one) => one.letter === letter);
  return column ? `${column.letter} · ${column.name}` : null;
}

/** One session's line, room, and speakers, in a fixed order. */
function metaLine(session, columns, eventConfig) {
  return [lineLabel(session, columns), sessionRoom(eventConfig, session)].filter(Boolean).join(' · ');
}

/**
 * @param {{
 *   days: object[],
 *   sessionsByDay: Map<string, object[]>,
 *   columns: Array<{ letter: string, name: string }>,
 *   eventConfig: object,
 * }} props
 */
export default memo(function SchedulePrint({ days, sessionsByDay, columns, eventConfig, zoneNote = null }) {
  const { language, text } = usePublicLanguage();
  return (
    <div className="schedule-print">
      {zoneNote ? <p className="font-data">{zoneNote}</p> : null}
      {days.map((day) => {
        const entries = withCallingPoints(sessionsByDay.get(day.id) ?? []);
        const date = formatDayDate(day, eventConfig.timezone, language);
        return (
          <section key={day.id} className="schedule-print__day">
            <h2 className="schedule-print__day-head">
              {dayLabel(day.label, language)}
              {date ? <span className="schedule-print__date">{date}</span> : null}
            </h2>
            {entries.length === 0 ? (
              // A row is two columns — the time, then everything else. So
              // the day's one line of prose takes the second column, where
              // every session title sits, instead of being squeezed into
              // the time column and wrapping over three lines.
              <p className="schedule-print__row">
                <span />
                <span>{text('No sessions are announced for this day.', 'No hay sesiones anunciadas para este día.')}</span>
              </p>
            ) : (
              <ul>
                {entries.map((entry) => {
                  const range = formatSessionTimeRange(eventConfig, entry.session, language);
                  const meta = metaLine(entry.session, columns, eventConfig);
                  const room = sessionRoom(eventConfig, entry.session);
                  return (
                    <li key={entry.session.id} className="schedule-print__row">
                      <p className="schedule-print__time font-mono">
                        {range ? (
                          <>
                            {range.startLabel}
                            {range.endLabel ? `–${range.endLabel}` : null}
                          </>
                        ) : (
                          text('Time to be announced', 'Hora por confirmar')
                        )}
                      </p>
                      <div>
                        <p className="schedule-print__title font-heading" lang={entry.session.publicLanguage}>{sessionPlainTitle(entry.session)}</p>
                        {meta ? <p className="font-data">{meta}</p> : null}
                        {entry.children.length > 0 ? (
                          <ul className="schedule-print__calls">
                            {entry.children.map((child) => {
                              const start = formatSessionStart(eventConfig, child, language);
                              const childRoom = sessionRoom(eventConfig, child);
                              return (
                                <li key={child.id}>
                                  <span className="schedule-print__time font-mono">
                                    {start ? start.startLabel : '—'}
                                  </span>
                                  <span>
                                    <span lang={child.publicLanguage}>{sessionPlainTitle(child)}</span>
                                    {/* The relationship in words, on paper
                                        as on screen: an indent alone does
                                        not survive a photocopier either. */}
                                    <span className="font-data">
                                      {` (${text('part of', 'parte de')} `}<span lang={entry.session.publicLanguage}>{entry.session.title}</span>)
                                      {childRoom && childRoom !== room ? ` · ${childRoom}` : null}
                                    </span>
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
});
