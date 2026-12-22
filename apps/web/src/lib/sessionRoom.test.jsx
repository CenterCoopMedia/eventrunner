// Every place that tells an attendee where a session is reads one function,
// sessionRoom (shared/venue). A session with only a Room shows the room's
// name; a session with its own location text shows that text (#2291).
import { describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.mock('../contexts/ContentContext.jsx', () => ({ useContent: () => ({ speakers: [] }) }));
vi.mock('../components/session/SessionActions.jsx', () => ({ default: () => null }));
vi.mock('../components/session/BookmarkAction.jsx', () => ({ default: () => null }));

const { default: SessionCard } = await import('../components/SessionCard.jsx');
const { default: SessionTile } = await import('../components/schedule/SessionTile.jsx');
const { default: ScheduleGrid } = await import('../components/ScheduleGrid.jsx');
const { default: SchedulePrint } = await import('../components/SchedulePrint.jsx');
const { default: SpeakerStatusHeader } = await import('../components/speaker/SpeakerStatusHeader.jsx');
const { default: SpeakerSessionHub } = await import('../components/speaker/SpeakerSessionHub.jsx');
const { withCallingPoints } = await import('./scheduleGrid.js');
const { schedulePlainText } = await import('./scheduleText.js');
const { buildSearchIndex } = await import('./scheduleView.js');
const { calendarEventBody } = await import('./calendarSync.js');
const { buildGoogleCalendarUrl, buildIcsCalendar, buildOutlookCalendarUrl } = await import('../utils/calendar.js');
const { publicToolInternals } = await import('../webmcp/publicTools.js');
const { cancelledSessionEmail } = await import('../admin/cancelledSessionEmail.js');
const { speakerSessions } = await import('../admin/components/SpeakerSessionConfirmations.jsx');

const DAY = { id: 'day-1', label: 'Day one', date: '2099-10-15', startTime: '08:00', endTime: '18:00' };
const EVENT = {
  name: '[Fixture] Camp',
  timezone: 'America/Chicago',
  announcedAt: '2026-01-01T00:00',
  tracks: [{ letter: 'A', name: 'Practice' }],
  venue: { name: 'Lakeshore Hall', city: 'Fixtureville', places: [{ id: 'river-room', name: 'River room' }] },
  days: [DAY],
};
const SESSION = {
  id: 's1', dayId: 'day-1', startTime: '09:00', endTime: '10:00', title: 'Kickoff', track: 'A',
  placeId: 'river-room', location: '', visible: true, speakerIds: ['sp-1'],
};
const TRACKS = [{ letter: 'A', name: 'Practice' }];
const dayMap = (session) => new Map([['day-1', [session]]]);

function shown(element) {
  const { container } = render(<MemoryRouter>{element}</MemoryRouter>);
  const { textContent } = container;
  cleanup();
  return textContent;
}

const SURFACES = {
  'schedule list': (session) => shown(<SessionCard session={session} eventConfig={EVENT} />),
  'schedule card': (session) => shown(<ul><SessionTile session={session} eventConfig={EVENT} /></ul>),
  'track grid': (session) => shown(
    <ScheduleGrid entries={withCallingPoints([session])} eventConfig={EVENT} day={DAY} />),
  'printed schedule': (session) => shown(
    <SchedulePrint days={[DAY]} sessionsByDay={dayMap(session)} columns={TRACKS} eventConfig={EVENT} />),
  'plain-text schedule': (session) => schedulePlainText({
    days: [DAY], sessionsByDay: dayMap(session), columns: TRACKS, eventConfig: EVENT }),
  'calendar file': (session) => buildIcsCalendar(EVENT, [session]).replace(/\r\n /g, ''),
  'Google link': (session) => new URL(buildGoogleCalendarUrl(EVENT, session)).searchParams.get('location'),
  'Outlook link': (session) => new URL(buildOutlookCalendarUrl(EVENT, session)).searchParams.get('location'),
  'Google Calendar sync': (session) => calendarEventBody(session, { eventConfig: EVENT }).location,
  'speaker dashboard': (session) => shown(
    <SpeakerStatusHeader eventConfig={EVENT} scheduleData={[session]} speakerId="sp-1" />),
  'speaker session page': (session) => shown(
    <SpeakerSessionHub eventConfig={EVENT} scheduleData={[session]} speakerId="sp-1" />),
  'speaker confirmation list': (session) =>
    speakerSessions([{ id: 's1', live: session }], 'sp-1', EVENT)[0].room,
  'cancellation email': (session) =>
    cancelledSessionEmail({ id: 's1', live: session }, EVENT, 'https://example.org/s1').message,
  'browser tools': (session) =>
    JSON.stringify(publicToolInternals.publicSchedule({ eventConfig: EVENT, scheduleData: [session] })),
};

describe('the room attendees read', () => {
  it.each(Object.entries(SURFACES))('%s: the room name, unless the session has its own text', (name, read) => {
    expect(read(SESSION)).toContain('River room');
    const own = read({ ...SESSION, location: 'Courtyard tent' });
    expect(own).toContain('Courtyard tent');
    expect(own).not.toContain('River room');
  });

  it('finds a session by its room name', () => {
    expect(buildSearchIndex([SESSION], new Map(), TRACKS, EVENT).get('s1')).toContain('river room');
  });

  it('does not repeat the room inside its own column of the room grid', () => {
    const other = { ...SESSION, id: 's2', title: 'Second', placeId: '', location: 'Garden' };
    render(
      <MemoryRouter>
        <ScheduleGrid entries={withCallingPoints([SESSION, other])} by="room" eventConfig={EVENT} day={DAY} />
      </MemoryRouter>,
    );
    expect(screen.getAllByText('River room')).toHaveLength(1);
  });
});
