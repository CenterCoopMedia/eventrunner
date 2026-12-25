// The schedule as a broadcast guide (#550), Listings' drawing of the room view.
// On a wide screen time runs across and each room is a line; on a narrow one
// the sessions follow each other in time order, each with its room on a plate
// (siteLookListings.css).
//
// The document goes by time at every width, as the list does. The room names
// at the left are for the eye only, because each card names its own room.
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { listingsGrid } from '../../lib/listingsGrid.js';
import { sessionStateOf } from '../../lib/scheduleState.js';
import SessionTile from './SessionTile.jsx';
import StartTime from './StartTime.jsx';

export default function ListingsGrid({ entries, eventConfig, features, bookmarkedIds, backIssue, countsById, now, typeSlots }) {
  const { text } = usePublicLanguage();
  const noRoom = text('No room listed', 'Sin sala indicada');
  return (
    <div data-schedule-results="" className="listings">
      {listingsGrid(entries, eventConfig).map(({ lines, slots }) => (
        <div key={slots[0].time} className="listings__band" style={{ '--listings-starts': slots.length }}>
          {lines.map(({ id, name, row, span }) => (
            <p key={id ?? 'none'} className="listings__line" style={{ gridRow: `${row + 1} / span ${span}` }} aria-hidden="true"><span>{name ?? noRoom}</span></p>
          ))}
          <ol>
            {slots.map(({ time, column, items }) => (
              <li key={time} className="schedule-slot">
                <StartTime eventConfig={eventConfig} session={items[0].entry.session} style={{ '--listings-column': column + 1 }} />
                <ul className="schedule-slot__sessions">
                  {items.map(({ entry, room, row, end }) => (
                    <SessionTile
                      key={entry.session.id}
                      style={{ '--listings-row': row + 1, '--listings-column': column + 1, '--listings-end': end + 1 }}
                      room={room}
                      parent={entry.parent}
                      underStart
                      lead={room ? <p className="listings__plate font-heading">{room}</p> : null}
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
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}
