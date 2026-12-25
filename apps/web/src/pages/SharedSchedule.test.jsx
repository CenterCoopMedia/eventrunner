// The public shared schedule page (issue #173). The projection source is
// mocked; what is under test is who sees what: the permitted viewer, the
// stated reason, and the nothing at all for an owner who never consented.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import AuthContext from '../contexts/AuthContext.jsx';
import ContentContext from '../contexts/ContentContext.jsx';
import EventConfigContext from '../contexts/EventConfigContext.jsx';
import ProfileContext from '../contexts/ProfileContext.jsx';
import ToastContext from '../contexts/ToastContext.jsx';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import SharedSchedule from './SharedSchedule.jsx';

const holder = { share: undefined, error: false };
const clockHolder = { now: new Date('2099-10-15T16:00:00Z') };
vi.mock('../hooks/useEventClock.js', () => ({
  useEventClock: () => clockHolder.now,
}));
const bookmarkHolder = { loading: false };
vi.mock('../hooks/useMyBookmarks.js', () => ({
  useMyBookmarks: () => ({ bookmarkedIds: new Set(), loading: bookmarkHolder.loading }),
}));
const reads = [];
vi.mock('../lib/scheduleShareSource.js', () => ({
  subscribeScheduleShare: (uid, onNext, onError) => {
    reads.push(uid);
    if (holder.error) onError(new Error('denied'));
    else onNext(holder.share);
    return () => {};
  },
}));

const EVENT = {
  name: '[Fixture] Lakeshore Docs Camp',
  timezone: 'America/Chicago',
  days: [{ id: 'fx-day-1', label: 'Day one', date: '2099-10-15' }],
};

const SESSIONS = [
  {
    id: 'fx-s1',
    dayId: 'fx-day-1',
    startTime: '09:05',
    endTime: '09:45',
    title: '[Fixture] Morning kickoff',
    visible: true,
  },
  {
    id: 'fx-s2',
    dayId: 'fx-day-1',
    startTime: '13:30',
    endTime: '14:15',
    title: '[Fixture] Hidden from the share',
    visible: false,
  },
  {
    id: 'fx-reception',
    dayId: 'fx-evening',
    startTime: '17:30',
    endTime: '20:00',
    title: '[Fixture] Evening reception',
    visible: true,
  },
];

function sharedTree({ share, error = false, auth = { user: null, isAdmin: false, loading: false }, profile = { attendeeAccess: false }, features = { schedule: true, sessionBookmarks: true }, eventConfig = EVENT, language = englishLanguage } = {}) {
  holder.share = share;
  holder.error = error;
  return (
    <MemoryRouter initialEntries={['/schedule/user/owner-1']}>
      <Routes>
        <Route path="schedule/user/:uid" element={
          <EventConfigContext.Provider value={{ eventConfig, features, theme: {}, badges: null, source: 'snapshot' }}>
            <AuthContext.Provider value={auth}>
              <ProfileContext.Provider value={{ status: auth.user ? 'ready' : 'signed-out', profileConfirmed: Boolean(auth.user), profileReady: Boolean(auth.user), ...profile }}>
                <ToastContext.Provider value={{ showToast: () => {}, dismiss: () => {} }}>
                  <ContentContext.Provider
                    value={{
                      readSource: 'published',
                      siteContent: {},
                      scheduleData: SESSIONS,
                      speakers: [],
                      organizationsData: [],
                      getBlock: () => null,
                      getPage: () => null,
                      getSectionBlocks: () => [],
                    }}
                  >
                    <LanguageContext.Provider value={language}><SharedSchedule /></LanguageContext.Provider>
                  </ContentContext.Provider>
                </ToastContext.Provider>
              </ProfileContext.Provider>
            </AuthContext.Provider>
          </EventConfigContext.Provider>
        } />
      </Routes>
    </MemoryRouter>
  );
}

function renderShared(options) { return render(sharedTree(options)); }

const VIEWER = { user: { uid: 'viewer-1' }, isAdmin: false, loading: false };

describe('the shared schedule page', () => {
  beforeEach(() => {
    clockHolder.now = new Date('2099-10-15T16:00:00Z');
  });

  it('drops row controls when the open page clock passes the day end', () => {
    const options = {
      share: { scheduleVisibility: 'public', displayName: '[Fixture] Alex Rivera', sessionIds: ['fx-s1'] },
      auth: { user: { uid: 'viewer-1' }, isAdmin: false, loading: false },
      profile: { attendeeAccess: true },
      features: { schedule: true, sessionBookmarks: true, icsExport: true },
    };
    const view = renderShared(options);
    expect(screen.getByRole('button', { name: 'Add to calendar' })).toBeInTheDocument();
    clockHolder.now = new Date('2099-10-16T06:00:00Z');
    view.rerender(sharedTree(options));
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
    expect(screen.queryByRole('button', { name: /bookmark/i })).toBeNull();
  });

  it('keeps row controls after the day’s end time while an evening session is still to come', () => {
    clockHolder.now = new Date('2099-10-15T22:01:00Z'); // 17:01 in Chicago
    renderShared({
      share: { scheduleVisibility: 'public', displayName: 'Alex', sessionIds: ['fx-reception'] },
      features: { schedule: true, sessionBookmarks: true, icsExport: true },
      eventConfig: { ...EVENT, days: [{ id: 'fx-evening', label: 'Day one', date: '2099-10-15', startTime: '09:00', endTime: '17:00' }] },
    });
    expect(screen.getByRole('button', { name: 'Bookmark' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to calendar' })).toBeInTheDocument();
  });

  it('keeps a saved session on a past day and takes off the live controls', () => {
    renderShared({
      share: { scheduleVisibility: 'public', displayName: '[Fixture] Alex Rivera', sessionIds: ['fx-s1'] },
      auth: { user: { uid: 'viewer-1' }, isAdmin: false, loading: false },
      profile: { attendeeAccess: true },
      features: { schedule: true, sessionBookmarks: true, icsExport: true },
      eventConfig: {
        ...EVENT,
        days: [{ id: 'fx-day-1', label: 'Day one', date: '2020-01-01' }],
      },
    });
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /bookmark/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).toBeNull();
  });

  it('a permitted viewer sees the owner named and their saved sessions, as the usual rows', () => {
    renderShared({
      share: { scheduleVisibility: 'public', displayName: '[Fixture] Alex Rivera', sessionIds: ['fx-s1'] },
    });
    expect(
      screen.getByRole('heading', { level: 1, name: '[Fixture] Alex Rivera’s schedule' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
    // An unpublished session is not in the projection's answer.
    expect(screen.queryByText('[Fixture] Hidden from the share')).toBeNull();
  });

  it('a private schedule states the reason, as privacy rather than as failure', () => {
    renderShared({ share: { scheduleVisibility: 'private', displayName: 'Alex', sessionIds: ['fx-s1'] }, auth: VIEWER });
    expect(screen.getByRole('heading', { name: 'This schedule is private' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull();
  });

  // The rules refuse a signed-out reader all three in the same way, so the
  // first case is what the page gets. The others hold the words to that.
  it('tells a signed-out viewer the same thing for every schedule that is not public', () => {
    const answers = [
      { error: true },
      { share: null },
      { share: { scheduleVisibility: 'private', displayName: 'Alex', sessionIds: ['fx-s1'] } },
      { share: { scheduleVisibility: 'attendees_only', displayName: 'Alex', sessionIds: ['fx-s1'] } },
    ].map((options) => {
      const { container, unmount } = renderShared(options);
      expect(screen.getByRole('heading', { level: 1, name: 'You may need to sign in to see this schedule' })).toBeInTheDocument();
      expect(screen.getByLabelText('Email address')).toBeInTheDocument();
      const words = container.textContent;
      unmount();
      return words;
    });
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).not.toMatch(/Alex|private/);
  });

  it('an attendees-only schedule opens for a signed-in attendee with access', () => {
    renderShared({
      share: { scheduleVisibility: 'attendees_only', displayName: 'Alex', sessionIds: ['fx-s1'] },
      auth: { user: { uid: 'viewer-1' }, isAdmin: false, loading: false },
      profile: { attendeeAccess: true },
    });
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
  });

  it('an owner who never consented renders nothing at all', () => {
    const { container } = renderShared({ share: null, auth: VIEWER });
    expect(container).toBeEmptyDOMElement();
  });

  it('a refusal from the rules says that the schedule is not shared with this reader', () => {
    renderShared({ share: null, error: true, auth: VIEWER });
    expect(screen.getByRole('heading', { name: 'This schedule is not shared with you' })).toBeInTheDocument();
  });

  it('an owner with saved sessions that are all unpublished says so plainly', () => {
    renderShared({
      share: { scheduleVisibility: 'public', displayName: 'Alex', sessionIds: ['fx-s2'] },
    });
    expect(screen.getByRole('heading', { name: 'No saved sessions to show' })).toBeInTheDocument();
  });
});

it('retries a denied subscription when the viewer signs in with attendee access', () => {
  const { rerender } = renderShared({ error: true });
  expect(screen.getByRole('heading', { name: 'You may need to sign in to see this schedule' })).toBeInTheDocument();
  rerender(sharedTree({
    share: { scheduleVisibility: 'attendees_only', displayName: 'Alex', sessionIds: ['fx-s1'] },
    auth: { user: { uid: 'viewer-1' }, isAdmin: false, loading: false },
    profile: { attendeeAccess: true },
  }));
  expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
});

describe('while the viewer is not known yet', () => {
  const share = { scheduleVisibility: 'attendees_only', displayName: 'Alex', sessionIds: ['fx-s1'] };
  const user = { uid: 'viewer-1' };
  const known = { share, auth: { user, isAdmin: false, loading: false }, profile: { attendeeAccess: true } };
  const waits = () => {
    expect(screen.getByText('Loading the shared schedule…')).toBeInTheDocument();
    expect(screen.queryByRole('heading')).toBeNull();
  };

  it('waits for the sign-in check and the account, then reads the share once', () => {
    reads.length = 0;
    const view = renderShared({ share, auth: { user: null, isAdmin: false, loading: true } });
    waits();
    view.rerender(sharedTree({ ...known, profile: { attendeeAccess: false, profileReady: false, profileConfirmed: false } }));
    waits();
    expect(reads).toEqual([]);
    view.rerender(sharedTree(known));
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
    expect(reads).toEqual(['owner-1']);
  });

  it('waits for the viewer’s own saved sessions, which can change a row’s height', () => {
    bookmarkHolder.loading = true;
    try {
      const view = renderShared(known);
      waits();
      bookmarkHolder.loading = false;
      view.rerender(sharedTree(known));
      expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
    } finally {
      bookmarkHolder.loading = false;
    }
  });

  it('shows a public schedule as a visitor sees it when the account read fails', () => {
    renderShared({ ...known, share: { ...share, scheduleVisibility: 'public' },
      profile: { attendeeAccess: false, profileReady: false, profileConfirmed: false, profileFailed: true } });
    expect(screen.getByRole('heading', { level: 3, name: '[Fixture] Morning kickoff' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bookmark' })).toBeInTheDocument();
    expect(screen.queryByText(/^Checking your saved sessions/)).toBeNull();
  });

  it('does not refuse an attendee whose account could not be read', () => {
    renderShared({ ...known, profile: { attendeeAccess: false, profileReady: false, profileConfirmed: false, profileFailed: true } });
    waits();
  });

  it('answers an account that the server says has no profile', () => {
    renderShared({ ...known, profile: { attendeeAccess: false, profileReady: false, profileConfirmed: true } });
    expect(screen.getByRole('heading', { name: 'This schedule is shared with attendees' })).toBeInTheDocument();
  });
});

const SPANISH = { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish };

describe('the shared schedule in Spanish', () => {
  const alex = { displayName: '[Fixture] Alex Rivera', sessionIds: ['fx-s1'] };
  it.each([
    ['a public schedule', { share: { ...alex, scheduleVisibility: 'public' } }, 'Programa de [Fixture] Alex Rivera', 'Las sesiones que esta persona guardó y decidió compartir.'],
    ['an owner with no name', { share: { sessionIds: ['fx-s1'], scheduleVisibility: 'public' } }, 'Programa de una persona que asiste', 'Las sesiones que esta persona guardó y decidió compartir.'],
    ['no saved sessions', { share: { ...alex, sessionIds: [], scheduleVisibility: 'public' } }, 'No hay sesiones guardadas para mostrar', 'Esta persona todavía no guardó ninguna sesión publicada.'],
    ['a private schedule', { share: { ...alex, scheduleVisibility: 'private' }, auth: VIEWER }, 'Este programa es privado', 'La persona que compartió este enlace mantiene su programa en privado.'],
    ['a refused read', { error: true, auth: VIEWER }, 'Este programa no se comparte contigo', 'Puede ser privado o compartirse solo con asistentes que tienen la inscripción aprobada.'],
    ['a signed-out reader', { error: true }, 'Es posible que debas iniciar sesión para ver este programa', 'Algunos programas se comparten solo con asistentes. Si este es uno de ellos, inicia sesión abajo con tu cuenta de asistente para verlo.'],
    ['a reader with no access', { share: { ...alex, scheduleVisibility: 'attendees_only' }, auth: VIEWER }, 'Este programa se comparte con asistentes', 'Tu inscripción no tiene acceso de asistente, así que este programa no se comparte contigo.'],
    ['an event with no schedule', { features: { schedule: false } }, 'Este evento no tiene un programa público', 'Encontrarás todo lo demás del evento en la página de inicio.'],
  ])('reads in Spanish for %s', (_name, options, heading, words) => {
    renderShared({ ...options, language: SPANISH });
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(screen.getByText(words)).toBeInTheDocument();
  });
});
