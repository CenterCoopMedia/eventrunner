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
import { clock24 } from '../../lib/sessionTime.js';
import { sessionStateOf } from '../../lib/scheduleState.js';
import SessionTile from './SessionTile.jsx';
import StartTime from './StartTime.jsx';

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
  entries, eventConfig, features, bookmarkedIds, backIssue, countsById, now, typeSlots, ranked = false, program = false,
}) {
  return (
    <ol data-schedule-results="" className={program ? 'schedule-cards schedule-cards--program' : 'schedule-cards'}>
      {(ranked ? rankedRows(entries) : groupByStart(entries)).map((group) => {
        return (
          <li key={group.key} className="schedule-slot">
            <StartTime eventConfig={eventConfig} session={group.entries[0].session} />
            <ul className="schedule-slot__sessions" data-reveal-group="">
              {group.entries.map((entry) => (
                <SessionTile
                  key={entry.session.id}
                  underStart={program}
                  credit={program}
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
