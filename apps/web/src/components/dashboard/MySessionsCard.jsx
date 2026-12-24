// The dashboard's personal schedule card (issue #169).
//
// A SHORT LIST, NOT THE WHOLE ITINERARY. The reader is checking what is
// coming up, not planning their day — the full personal schedule page owns
// that, and the card's one link hands them to it. Five entries is short
// enough to scan and long enough to answer "what's next" on the first
// screen of the event.
//
// The session titles and times are the event's own data. An event with the
// bookmarking feature off draws nothing at all — there is nothing to list.
import { dayLabel } from 'shared/dayLabel';
import { useLayoutEffect, useMemo } from 'react';
import { PublicLink as Link } from '../PublicLink.jsx';
import { usePublicContent as useContent } from '../../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { useMyBookmarks } from '../../hooks/useMyBookmarks.js';
import CancelledWord from '../session/CancelledWord.jsx';
import SessionTitle from '../session/SessionTitle.jsx';
import { clock24, formatSessionTimeRange } from '../../lib/sessionTime.js';

const SHOWN = 5;

const cardClass =
  'rounded-brand-lg border-hairline border-rule-hairline bg-surface-alt p-md';

/** `onWaitingChange` says whether the card still waits for the reader's saved sessions. */
export default function MySessionsCard({ onWaitingChange }) {
  const { language, text } = usePublicLanguage();
  const { eventConfig, features } = useEventConfig();
  const { scheduleData } = useContent();
  const { bookmarkedIds, loading, unread, unanswered } = useMyBookmarks();
  const waiting = Boolean(features.sessionBookmarks) && loading && !unanswered;
  useLayoutEffect(() => {
    onWaitingChange?.(waiting);
  }, [onWaitingChange, waiting]);

  // Days are runtime config — drop entries without a usable id the same way
  // the schedule page does, so a malformed day can never throw here.
  const days = useMemo(
    () =>
      Array.isArray(eventConfig.days)
        ? eventConfig.days.filter((day) => day && typeof day.id === 'string')
        : [],
    [eventConfig.days],
  );
  const dayIndex = useMemo(() => new Map(days.map((day, index) => [day.id, index])), [days]);
  const dayNames = useMemo(() => new Map(days.map((day) => [day.id, dayLabel(day.label, language)])), [days, language]);

  // Programme order: the day's place in config/event.days, then the day's
  // own time order — the same two keys the schedule page sorts by, so the
  // card can never disagree with the pages it links to.
  const upcoming = useMemo(() => {
    if (bookmarkedIds.size === 0) return [];
    return scheduleData
      .filter((session) => session.visible && bookmarkedIds.has(session.id))
      .sort(
        (a, b) =>
          (dayIndex.get(a.dayId) ?? days.length) - (dayIndex.get(b.dayId) ?? days.length) ||
          String(clock24(a.startTime)).localeCompare(String(clock24(b.startTime))) ||
          (a.order ?? 0) - (b.order ?? 0) ||
          String(a.title).localeCompare(String(b.title)),
      )
      .slice(0, SHOWN);
  }, [scheduleData, bookmarkedIds, dayIndex, days.length]);

  if (!features.sessionBookmarks) return null;

  return (
    <section aria-labelledby="my-sessions-heading" className={cardClass}>
      <h2 id="my-sessions-heading" className="font-heading text-h3 font-semibold text-text-primary">
        {text('My sessions', 'Mis sesiones')}
      </h2>
      {upcoming.length === 0 ? (
        <>
          <p className="mt-xs text-body text-text-secondary">
            {unread || unanswered
              ? text('Your saved sessions could not be loaded. They show here when the connection is back.', 'No se pudieron cargar tus sesiones guardadas. Aparecerán aquí cuando vuelva la conexión.')
              : text('Bookmark sessions from the schedule and the next ones up show here.', 'Guarda sesiones en el programa y aquí verás las próximas.')}
          </p>
          <Link
            to="/schedule"
            className="mt-md inline-block font-medium text-accent hover:underline"
          >
            {text('Browse the schedule', 'Ver el programa')}
          </Link>
        </>
      ) : (
        <>
          <ul className="mt-sm">
            {upcoming.map((session) => {
              const range = formatSessionTimeRange(eventConfig, session, language);
              return (
                <li
                  key={session.id}
                  className="border-t-hairline border-t-rule-hairline py-xs first:border-t-0 first:pt-0"
                >
                  <Link
                    to={`/schedule/${session.id}`}
                    lang={session.publicLanguage}
                    className="font-medium text-text-primary hover:underline"
                  >
                    <SessionTitle session={session} />
                  </Link>
                  <CancelledWord session={session} />{' '}
                  <span className="font-mono text-caption text-text-secondary">
                    {[dayNames.get(session.dayId), range ? [range.startLabel, range.endLabel].filter(Boolean).join('–') : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </li>
              );
            })}
          </ul>
          <Link
            to="/schedule/mine"
            className="mt-md inline-block font-medium text-accent hover:underline"
          >
            {text('Your full schedule', 'Tu programa completo')}
          </Link>
        </>
      )}
    </section>
  );
}
