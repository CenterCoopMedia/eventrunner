// The sessions page's day-by-room grid (direction: sessions). One day at a
// time: rooms run across, time runs down in quarter hours, and each session
// is a block that opens its side panel. Sessions that share a room at the
// same time sit side by side and carry the clash word, so a clash is seen,
// never hidden under another block. A session with no room has its own
// column; one with no start time, or one the grid cannot read, is listed
// under the grid with its stored time and room.
//
// On a phone the grid becomes the day's sessions in time order, each block
// naming its room, so nothing scrolls sideways.
import { useState } from 'react';
import { sessionClockMinutes } from 'shared/time';
import { sessionCancelled } from 'shared/sessionCancelled';
import { formatSessionTimeRange } from '../../lib/sessionTime.js';
import { hiddenFromSite, sessionTimeText } from '../sessionDoc.js';
import { clashWord, sessionSpan, shownRoomKey } from '../sessionWarnings.js';
import { RecordState, StatusBadge } from './adminChrome.jsx';
import './sessionScheduleGrid.css';

const SLOT = 15;
// A block is drawn at least this tall, so its time, title and status words
// fit. Blocks are laid out by the drawn span, so a short session that is
// drawn over the next one in its room sits beside it, not on it.
const SHOWN_MIN = 45;
const NO_ROOM = '__no-room__';
const DAY = 24 * 60;

/**
 * A session's column: the room attendees see (shownRoomKey), named by its
 * venue place, else by its location, else Removed room for a place the
 * venue no longer lists; else No room.
 */
function roomOf(session, places) {
  const id = shownRoomKey(session, places);
  if (!id) return { id: NO_ROOM, name: 'No room' };
  if (id.startsWith('location:')) return { id, name: id.slice('location:'.length) };
  const place = places.find((candidate) => `place:${candidate.id}` === id);
  return { id, name: place ? place.name : 'Removed room' };
}

/** A session's minutes on the day, or null when it has no usable start. */
function spanOf(session) {
  const start = sessionClockMinutes(session.startTime);
  if (start === null) return null;
  // The clash checks' span, so an overnight session is drawn as it is
  // checked; a session with no distinct end is drawn as half an hour.
  const stored = sessionSpan(session);
  const open = stored === null;
  const end = open ? start + 30 : stored[1];
  // The drawn span sits on whole quarter-hour lines; lanes and rows both use
  // it, so two blocks that share a drawn row always get separate lanes.
  const shownStart = Math.floor(start / SLOT) * SLOT;
  const shownEnd = Math.ceil(Math.max(end, start + SHOWN_MIN) / SLOT) * SLOT;
  return { start, end, shownStart, shownEnd, open };
}

/**
 * Columns, placed blocks and the time range for one day's rows.
 *
 * @param {Array<object>} dayRows the day's session rows in schedule order
 * @param {Array<{ id: string, name: string }>} places config/event venue places
 */
export function layoutDay(dayRows, places) {
  const timed = [];
  const untimed = [];
  for (const row of dayRows) {
    const span = spanOf(row.current);
    if (span) timed.push({ row, span, room: roomOf(row.current, places).id }); else untimed.push(row);
  }
  const used = new Set(timed.map((block) => block.room));
  const configured = new Set(places.map((place) => `place:${place.id}`));
  // Columns: No room, the configured places in venue order, then places no
  // longer configured, then locations.
  const others = (prefix) => [...used].filter((id) => id.startsWith(prefix) && !configured.has(id)).sort()
    .map((id) => ({ id, name: roomOf(timed.find((block) => block.room === id).row.current, places).name }));
  const columns = [
    ...(used.has(NO_ROOM) ? [{ id: NO_ROOM, name: 'No room' }] : []),
    ...places.filter((place) => used.has(`place:${place.id}`)).map((place) => ({ id: `place:${place.id}`, name: place.name })),
    ...others('place:'),
    ...others('location:'),
  ];
  if (timed.length === 0) return { columns, blocks: [], untimed, from: 0, slots: 0 };
  const from = Math.floor(Math.min(...timed.map((block) => block.span.shownStart)) / 60) * 60;
  const to = Math.ceil(Math.max(...timed.map((block) => block.span.shownEnd)) / 60) * 60;
  // Lanes: within a column, blocks that overlap one another form a cluster.
  // Each block takes the first lane in its cluster that is free at its
  // start, and the cluster's blocks split the width by its lane count, so a
  // session with no clash keeps the whole column.
  const clusterOf = new Map(); // room -> the open cluster { end, ends }
  const blocks = [...timed]
    .sort((a, b) => a.span.shownStart - b.span.shownStart || a.span.shownEnd - b.span.shownEnd)
    .map((block) => {
      let cluster = clusterOf.get(block.room);
      if (!cluster || cluster.end <= block.span.shownStart) {
        cluster = { end: 0, ends: [] };
        clusterOf.set(block.room, cluster);
      }
      let lane = cluster.ends.findIndex((end) => end <= block.span.shownStart);
      if (lane === -1) lane = cluster.ends.length;
      cluster.ends[lane] = block.span.shownEnd;
      cluster.end = Math.max(cluster.end, block.span.shownEnd);
      return { ...block, lane, cluster, column: columns.findIndex((column) => column.id === block.room) };
    });
  for (const block of blocks) {
    block.lanes = block.cluster.ends.length;
    delete block.cluster;
  }
  // A column is as wide as its most crowded moment, so side-by-side blocks
  // keep a readable width.
  for (const [index, column] of columns.entries()) {
    columns[index] = { ...column, lanes: Math.max(1, ...blocks.filter((block) => block.column === index).map((block) => block.lanes)) };
  }
  blocks.sort((a, b) => a.span.start - b.span.start || a.column - b.column || a.lane - b.lane);
  return { columns, blocks, untimed, from, slots: (to - from) / SLOT };
}

/**
 * @param {{
 *   groups: Array<{ dayId: string, label: string, rows: object[] }>,
 *   eventConfig: object,
 *   clashesOf: (row: object) => { room: object[], speaker: object[] },
 *   onOpen: (row: object) => void,
 *   openKey?: string | null,
 * }} props
 */
export default function SessionScheduleGrid({ groups, eventConfig, clashesOf, onOpen, openKey = null }) {
  const [chosen, setChosen] = useState(null);
  const group = groups.find((candidate) => candidate.dayId === chosen) ?? groups[0];
  if (!group) return null;
  const places = eventConfig.venue?.places ?? [];
  const { columns, blocks, untimed, from, slots } = layoutDay(group.rows, places);
  const clock = (minutes) => {
    // An hour past midnight is labeled by its wall clock.
    const wall = minutes % DAY;
    const time = `${String(Math.floor(wall / 60)).padStart(2, '0')}:${String(wall % 60).padStart(2, '0')}`;
    return formatSessionTimeRange(eventConfig, { dayId: group.dayId, startTime: time, endTime: null })?.startLabel ?? time;
  };
  const timeOf = (row) => sessionTimeText(eventConfig, row.current);
  const clashTotal = group.rows.filter((row) => {
    const clashes = clashesOf(row);
    return clashes.room.length + clashes.speaker.length > 0;
  }).length;
  const hours = [];
  for (let minutes = from; minutes < from + slots * SLOT; minutes += 60) hours.push(minutes);

  const words = (row) => {
    const clashes = clashesOf(row);
    return (
      <>
        {row.state.id !== 'live' ? <RecordState state={row.state} /> : null}
        {sessionCancelled(row.current) ? <StatusBadge tone="neutral">Cancelled</StatusBadge> : null}
        {hiddenFromSite(row) ? <StatusBadge tone="neutral">Hidden from site</StatusBadge> : null}
        {clashes.room.length ? <StatusBadge tone="caution">{clashWord(clashes.room, 'Room clash')}</StatusBadge> : null}
        {clashes.speaker.length ? <StatusBadge tone="caution">{clashWord(clashes.speaker, 'Speaker clash')}</StatusBadge> : null}
      </>
    );
  };

  return (
    <section className="admin-schedule flex min-w-0 flex-col gap-sm" aria-label="Schedule by day and room">
      {groups.length > 1 ? (
        <div role="group" aria-label="Day" className="admin-chipset self-start">
          {groups.map((day) => (
            <button key={day.dayId} type="button" aria-pressed={day.dayId === group.dayId} onClick={() => setChosen(day.dayId)}>
              {day.label}
              <span className="admin-chipset__count">{day.rows.length}</span>
            </button>
          ))}
        </div>
      ) : null}
      <p role="status" className="text-admin-sm text-admin-ink-secondary">
        {group.rows.length} {group.rows.length === 1 ? 'session' : 'sessions'} on {group.label}
        {clashTotal ? `, ${clashTotal} with a clash` : ''}
      </p>
      {blocks.length ? (
        <div className="admin-schedule__scroll">
          <ul
            className="admin-schedule__grid"
            aria-label={`${group.label}, by room`}
            style={{
              '--admin-schedule-slots': slots,
              gridTemplateColumns: `5.5rem ${columns.map((column) => `minmax(${10 * column.lanes}rem, ${column.lanes}fr)`).join(' ')}`,
            }}
          >
            {columns.map((column, index) => (
              <li key={column.id} aria-hidden="true" className="admin-schedule__room" style={{ gridColumn: index + 2 }}>{column.name}</li>
            ))}
            {/* An hour rule across every column, as a row of its own, so
                rows that grow to fit a block's words keep the rule on the hour. */}
            {hours.map((minutes) => (
              <li key={`rule-${minutes}`} aria-hidden="true" className="admin-schedule__rule"
                style={{ gridRow: `${(minutes - from) / SLOT + 2} / span ${60 / SLOT}` }} />
            ))}
            {hours.map((minutes) => (
              <li key={minutes} aria-hidden="true" className="admin-schedule__hour tabular-nums"
                style={{ gridRow: `${(minutes - from) / SLOT + 2} / span ${60 / SLOT}` }}>
                {clock(minutes)}
              </li>
            ))}
            {blocks.map(({ row, span, column, lane, lanes }) => {
              const clashes = clashesOf(row);
              return (
                <li
                  key={row.id}
                  className="admin-schedule__block"
                  data-clash={clashes.room.length + clashes.speaker.length > 0 || undefined}
                  data-open={openKey === row.id || undefined}
                  data-state={row.state.id}
                  style={{
                    gridColumn: column + 2,
                    // Grid lines are whole numbers: a start between quarter
                    // hours takes the line before it.
                    gridRow: `${(span.shownStart - from) / SLOT + 2} / ${(span.shownEnd - from) / SLOT + 2}`,
                    '--admin-schedule-lane': lane,
                    '--admin-schedule-lanes': lanes,
                  }}
                >
                  <button type="button" onClick={() => onOpen(row)}>
                    <span className="admin-schedule__time tabular-nums">{timeOf(row)}{span.open ? ', no end time' : ''}</span>
                    <b className="admin-schedule__title">{row.current.title || 'Untitled session'}</b>
                    <span className="admin-schedule__where">{columns[column].name}</span>
                    <span className="admin-schedule__words">{words(row)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {untimed.length ? (
        <div className="flex flex-col gap-xs">
          <h2 className="text-admin-base font-bold text-admin-ink">Not on the grid</h2>
          <ul className="flex flex-col gap-3xs">
            {untimed.map((row) => (
              <li key={row.id} className="admin-schedule__block admin-schedule__block--loose">
                <button type="button" onClick={() => onOpen(row)}>
                  <span className="admin-schedule__time tabular-nums">
                    {row.current.startTime ? `${timeOf(row)}, a start time the grid cannot read` : 'No start time'}
                  </span>
                  <b className="admin-schedule__title">{row.current.title || 'Untitled session'}</b>
                  <span className="admin-schedule__where">{roomOf(row.current, places).name}</span>
                  <span className="admin-schedule__words">{words(row)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
