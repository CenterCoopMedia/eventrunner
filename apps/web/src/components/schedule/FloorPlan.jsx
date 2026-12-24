// The schedule as a floor plan (#550), Gallery's drawing of the room view. On
// a wide screen the rooms stand side by side with walls between them and the
// hours at the left; on a narrow one they follow each other, with links to
// each room on top (siteLook.css).
//
// The document goes room by room at every width: a room is a heading with its
// sessions in time order. The hours at the left are for the eye only, because
// each card says its own time.
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { PublicLink as Link } from '../PublicLink.jsx';
import { useLocation } from 'react-router';
import { floorPlan } from '../../lib/floorPlan.js';
import { sessionStateOf } from '../../lib/scheduleState.js';
import SessionTile from './SessionTile.jsx';
import StartTime from './StartTime.jsx';

/** A door in the wall at the room's foot. */
function Door() {
  return (
    <svg className="floor-plan__door" viewBox="0 0 66 68" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M2 66V2" strokeWidth="4" /><path d="M2 2a62 62 0 0 1 62 64" strokeWidth="1.5" />
    </svg>
  );
}

/** @param {{ dayId: string }} props the open day, which each room link keeps */
export default function FloorPlan({ dayId, entries, eventConfig, features, bookmarkedIds, backIssue, countsById, now, typeSlots }) {
  const { text } = usePublicLanguage();
  const { search } = useLocation();
  // A link to a session (/schedule#id) opens its day with no day in the
  // address, and a room's link takes that fragment's place.
  const inDay = new URLSearchParams(search);
  inDay.set('day', dayId);
  const floors = floorPlan(entries, eventConfig);
  const idOf = (floor, room) => `room-${floor + 1}-${room + 1}`;
  const noRoom = text('No room listed', 'Sin sala indicada');
  const list = (items, room) => (
    <ul className="floor-plan__sessions">
      {items.map(({ entry, row }) => (
        <SessionTile
          key={entry.session.id}
          style={{ '--floor-row': row }}
          room={room}
          parent={entry.parent}
          titleLevel={4}
          lead={<StartTime range eventConfig={eventConfig} session={entry.session} />}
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
  );
  const links = floors.flatMap(({ rooms, open }, floor) => [
    ...rooms.map(({ name }, room) => ({ id: idOf(floor, room), name })),
    ...(open.length > 0 ? [{ id: 'room-none', name: noRoom }] : []),
  ]);
  return (
    <div data-schedule-results="" className="floor-plan">
      {links.length > 1 ? (
        <nav className="floor-plan__links no-print" aria-label={text('Rooms', 'Salas')}>
          <ul>
            {links.map(({ id, name }) => <li key={id}><Link to={{ pathname: '/schedule', search: `?${inDay}`, hash: `#${id}` }} className="touch-target">{name}</Link></li>)}
          </ul>
        </nav>
      ) : null}
      {floors.map(({ rows, times, rooms, open }, floor) => (
        <div key={rooms[0]?.id ?? 'none'} className="floor-plan__floor" style={{ '--floor-rooms': Math.max(1, rooms.length), '--floor-rows': rows }}>
          {times.map(({ time, row, session }) => (
            <StartTime key={time} className="floor-plan__time" style={{ '--floor-row': row }} eventConfig={eventConfig} session={session} />
          ))}
          {rooms.map((room, index) => (
            <section key={room.id} className="floor-plan__room" style={{ '--floor-room': index + 2 }} aria-labelledby={idOf(floor, index)}>
              <div className="floor-plan__name">
                <h3 id={idOf(floor, index)} tabIndex={-1} className="wrap-anywhere font-heading font-semibold text-text-primary">{room.name}</h3>
                <p className="text-text-secondary">{room.items.length === 1 ? text('1 session', '1 sesión') : text(`${room.items.length} sessions`, `${room.items.length} sesiones`)}</p>
              </div>
              {list(room.items, room.name)}
              <Door />
            </section>
          ))}
          {open.length > 0 ? (
            <section className="floor-plan__open" aria-labelledby="room-none">
              <h3 id="room-none" tabIndex={-1} className="font-heading font-semibold text-text-primary">{noRoom}</h3>
              {list(open, null)}
            </section>
          ) : null}
        </div>
      ))}
    </div>
  );
}
