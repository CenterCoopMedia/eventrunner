// What is on now and what starts next, on the home page while the event runs
// (issue #2379). It reads the published schedule, so staff enter nothing. The
// home page's `showNow` switch turns it on.
//
// THE BOX KEEPS ITS HEIGHT. A session's row always has room for three lines,
// and each cell keeps the same number of rows for as long as the page is open:
// the most sessions that run at one time at this event, up to three. So nothing
// below moves when the live schedule answers or when the hour changes. Two
// things can still add height, because a visitor needs them more: a live
// schedule with more sessions at one time than the built one, and a row where
// the room and the title both wrap.
//
// The clock is the event's. Only the printed times follow the time zone the
// reader picked on the schedule page.
import { useEffect, useId, useMemo, useState } from 'react';
import { listedSessions, nowAndNext } from 'shared/nowNext';
import { sessionRoom } from 'shared/venue';
import { useContent } from '../contexts/ContentContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { usePublicContent } from '../contexts/PublicLanguageProvider.jsx';
import { useEventClock } from '../hooks/useEventClock.js';
import { useScheduleZone } from '../lib/scheduleZone.js';
import { clock24, formatSessionTimeRange } from '../lib/sessionTime.js';
import { PublicLink as Link } from './PublicLink.jsx';
import SectionHead from './editorial/SectionHead.jsx';

const MAX_ROWS = 3;
const TIME_CLASS = 'font-data text-caption text-text-secondary';
const TITLE_CLASS = 'line-clamp-2 text-body';
const LAYER_CLASS = 'col-start-1 row-start-1 min-w-0';

/** The empty lines that hold a row's height. */
const Blank = () => (
  <div aria-hidden="true" className={`invisible ${LAYER_CLASS} py-xs`}><p className={TIME_CLASS}>&nbsp;</p><p className={TITLE_CLASS}>&nbsp;<br />&nbsp;</p></div>
);

/**
 * The most sessions that run at one time, from 1 to MAX_ROWS. The number is
 * highest when a session starts, so each start is the moment to count. A
 * schedule with no session yet holds all the rows.
 */
export function rowsFor(sessions) {
  const spans = listedSessions(sessions).map(({ dayId, startTime, endTime }) => {
    const start = clock24(startTime);
    const end = clock24(endTime);
    return { dayId, start, end: end > start ? end : '24:00' };
  });
  const counts = spans.map(({ dayId, start }) => spans.filter((other) => other.dayId === dayId
    && other.start <= start && (other.end > start || other.start === start)).length);
  return counts.length ? Math.min(MAX_ROWS, Math.max(...counts)) : MAX_ROWS;
}

function Row({ session, timeConfig, language }) {
  const range = formatSessionTimeRange(timeConfig, session, language);
  const room = sessionRoom(timeConfig, session);
  return (
    <li className="grid">
      <Blank />
      <div className={`${LAYER_CLASS} py-xs`}>
        <p className={TIME_CLASS}>
          <time dateTime={range.startIso}>{range.startLabel}</time>
          {range.endLabel ? <>–<time dateTime={range.endIso}>{range.endLabel}</time></> : null}
          {` ${range.zone}`}{room ? ` · ${room}` : null}
        </p>
        <p className={TITLE_CLASS}>
          <Link to={`/schedule/${session.id}`} lang={session.publicLanguage} className="font-semibold text-text-primary hover:underline">{session.title}</Link>
        </p>
      </div>
    </li>
  );
}

function Cell({ title, none, sessions, rows, text, ...row }) {
  const id = useId();
  const shown = sessions.slice(0, rows);
  return (
    <section aria-labelledby={id}>
      <SectionHead id={id} title={title} folio={sessions.length > rows ? text(`${rows} of ${sessions.length}`, `${rows} de ${sessions.length}`) : null} />
      <div className="mt-sm grid">
        <div className={LAYER_CLASS}>{Array.from({ length: rows }, (_, index) => <Blank key={index} />)}</div>
        {shown.length ? (
          <ul className={LAYER_CLASS}>
            {shown.map((session) => <Row key={session.id} session={session} {...row} />)}
          </ul>
        ) : <p className={`${LAYER_CLASS} py-xs text-body text-text-secondary`}>{none}</p>}
      </div>
    </section>
  );
}

export default function OnNow() {
  const { eventConfig, features } = useEventConfig();
  const { wantSchedule } = useContent();
  const { scheduleData, getPublicPage } = usePublicContent();
  const { language, text } = usePublicLanguage();
  const { timeConfig } = useScheduleZone(eventConfig);
  const at = useEventClock();
  const needed = useMemo(() => rowsFor(scheduleData), [scheduleData]);
  const [rows, setRows] = useState(needed);
  if (needed > rows) setRows(needed);
  useEffect(wantSchedule, [wantSchedule]);
  const sessions = getPublicPage('schedule', features) ? nowAndNext(eventConfig, scheduleData, at) : null;
  if (!sessions) return null;
  const shared = { rows, timeConfig, language, text };
  return (
    <div className="page-section">
      <div className="stage-row">
        <Cell title={text('On now', 'En curso')} none={text('No session is on right now.', 'No hay ninguna sesión en este momento.')} sessions={sessions.now} {...shared} />
        <Cell title={text('Next', 'A continuación')} none={text('No more sessions start today.', 'Hoy no empieza ninguna otra sesión.')} sessions={sessions.next} {...shared} />
      </div>
      <Link to="/schedule" className="mt-sm inline-block font-medium text-accent hover:underline">{text('See the full schedule', 'Ver el programa completo')}</Link>
    </div>
  );
}
