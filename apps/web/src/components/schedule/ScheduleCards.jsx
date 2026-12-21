// The session-card schedule (#2055): one day's sessions grouped by start
// time, each group with its start time set large in the margin and its
// sessions as cards beside it. Parallel sessions share one time, so the
// time is printed once per group, never once per card.
//
// The large time is the group's heading for the eye only. It is a <time>
// in a paragraph, not a heading, because each card's title is the h3 the
// outline needs. A screen reader reads each card's own time in its last line.
//
// Cards settle in through the shared movement module (lib/siteMotion.js)
// when the site has movement on: the list is a data-reveal-group, and this
// file adds no motion of its own.
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { clock24, formatSessionStart } from '../../lib/sessionTime.js';
import { sessionStateOf } from '../../lib/scheduleState.js';
import SessionTile from './SessionTile.jsx';

/**
 * A start label as its clock and its day period: "8:00 AM" → "8:00" and
 * "AM". formatSessionStart always carries the period (a range drops a
 * shared one), and a 24-hour language has none.
 */
export function startParts(label) {
  const text = String(label ?? '').trim();
  // Only a day period splits off ("AM", "p. m."); a 24-hour "13:30"
  // stays whole, so the minutes never drop into the period's place.
  const match = /^(.*\d)\s*([^\d\s:.,].*)$/.exec(text);
  return match ? { clock: match[1], period: match[2] } : { clock: text, period: '' };
}

/**
 * One row per session, keyed by the session: the ranked ("Most saved")
 * order, where live counts move sessions past each other and each must
 * keep its card, focus and open state.
 */
export function rankedRows(entries) {
  return entries.map((entry) => ({ start: clock24(entry.session.startTime) ?? '', key: entry.session.id, entries: [entry] }));
}

/** Entries grouped by start time, in their given order. */
export function groupByStart(entries) {
  const groups = [];
  for (const entry of entries) {
    const key = clock24(entry.session.startTime) ?? '';
    const last = groups[groups.length - 1];
    if (last && last.start === key) last.entries.push(entry);
    else {
      // The key is the start time and which run of it this is: unique when
      // "Most saved" splits one time into two groups, and unchanged when
      // live counts reorder the sessions inside a group.
      const run = groups.filter((group) => group.start === key).length;
      groups.push({ start: key, key: `${key || 'unscheduled'}#${run}`, entries: [entry] });
    }
  }
  return groups;
}

export default function ScheduleCards({
  entries, eventConfig, features, bookmarkedIds, backIssue, countsById, now, typeSlots, ranked = false,
}) {
  const { language, text } = usePublicLanguage();
  return (
    <ol data-schedule-results="" className="schedule-cards">
      {(ranked ? rankedRows(entries) : groupByStart(entries)).map((group) => {
        const shown = formatSessionStart(eventConfig, group.entries[0].session, language);
        // A weekday stands with the day period, so the clock keeps its size.
        const start = shown ? startParts(shown.startDay ? shown.startLabel.slice(shown.startDay.length + 1) : shown.startLabel) : null;
        return (
          <li key={group.key} className="schedule-slot">
            <p className="schedule-slot__time" aria-hidden="true">
              {start ? (
                <>
                  <span className="schedule-slot__clock">{start.clock}</span>
                  {start.period || shown.startDay ? <span className="schedule-slot__meridiem">{[start.period, shown.startDay].filter(Boolean).join(' ')}</span> : null}
                </>
              ) : (
                <span className="schedule-slot__meridiem">{text('Time to be announced', 'Hora por confirmar')}</span>
              )}
            </p>
            <ul className="schedule-slot__sessions" data-reveal-group="">
              {group.entries.map((entry) => (
                <SessionTile
                  key={entry.session.id}
                  session={entry.session}
                  eventConfig={eventConfig}
                  features={features}
                  bookmarked={bookmarkedIds.has(entry.session.id)}
                  backIssue={backIssue}
                  talks={entry.children}
                  savedCount={countsById.get(entry.session.id)}
                  state={sessionStateOf(eventConfig, entry.session, now)}
                  typeSlot={typeSlots.get(entry.session.type) ?? 1}
                />
              ))}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}
