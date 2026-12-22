// The dashboard and its cards in Spanish. Each card's own tests cover its flow.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import AuthContext from '../contexts/AuthContext.jsx';
import ContentContext from '../contexts/ContentContext.jsx';
import EventConfigContext from '../contexts/EventConfigContext.jsx';
import ProfileContext from '../contexts/ProfileContext.jsx';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';

const state = vi.hoisted(() => ({ user: { uid: 'u1' }, registration: {}, updates: [], watch: null }));
vi.mock('../hooks/useMyBookmarks.js', () => ({ useMyBookmarks: () => ({ bookmarkedIds: new Set(), loading: false }) }));
vi.mock('../hooks/useLiveUpdates.js', () => ({ useLiveUpdates: () => ({ updates: state.updates, loading: false }) }));
vi.mock('../hooks/useSocialFeed.js', () => ({ useSocialAccess: () => ({ compose: Boolean(state.user), uid: state.user?.uid, user: state.user }) }));
vi.mock('../lib/useRegistrationTargets.js', () => ({ useRegistrationTargets: () => state.registration }));
vi.mock('../lib/socialNotificationSource.js', () => ({
  watchSocialNotifications: (options) => { state.watch = options; return () => {}; },
  loadSocialNotificationPage: vi.fn(), markSocialNotificationRead: vi.fn(),
}));
import { markSocialNotificationRead } from '../lib/socialNotificationSource.js';
import Dashboard from './Dashboard.jsx';

const spanish = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, translated) => translated };
const ENGLISH = /\b(your|you|profile|registration|sign|tickets?|sessions?|schedule|updates?|repl(y|ies|ied)|read|badges|dates|notifications?|pinned|selected|dashboard|welcome|event)\b/i;
// Each text apart, so words in neighboring elements do not run together.
const words = (container) => {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const found = [];
  while (walker.nextNode()) found.push(walker.currentNode.data);
  return found.join(' ');
};
const READY = { displayName: 'Ana', registrationStatus: 'approved', profileVisibility: 'private', badges: ['a'] };

function page({ language = spanish, profile = READY, status = 'ready', setup = false, features = {} } = {}) {
  const event = { eventConfig: { timezone: 'UTC', days: [], milestones: [{ date: '2027-05-01', label: 'Cierre' }] }, features: { liveUpdates: true, sessionBookmarks: true, ...features }, badges: null };
  const account = { views: [{ id: 'attendee' }, { id: 'admin' }] };
  return (
    <LanguageContext.Provider value={language}>
      <MemoryRouter>
        <EventConfigContext.Provider value={event}>
          <AuthContext.Provider value={{ user: state.user, loading: false }}>
            <ProfileContext.Provider value={{ profile, status, needsProfileSetup: setup }}>
              <ContentContext.Provider value={{ scheduleData: [], pages: [{ id: 'faq', label: 'Preguntas', path: '/faq' }] }}>
                <Routes><Route element={<Outlet context={account} />}><Route path="*" element={<Dashboard />} /></Route></Routes>
              </ContentContext.Provider>
            </ProfileContext.Provider>
          </AuthContext.Provider>
        </EventConfigContext.Provider>
      </MemoryRouter>
    </LanguageContext.Provider>
  );
}

describe('the dashboard in Spanish', () => {
  beforeEach(() => {
    state.user = { uid: 'u1' };
    state.registration = { status: 'ready', questionCount: 2, targets: [{ id: 'a' }, { id: 'b' }], saved: { a: {} } };
    state.updates = [{ id: 'n', message: 'Hola', pinned: true, audience: 'attendees', postedAt: new Date('2027-05-13T14:00:00Z') }];
    vi.mocked(markSocialNotificationRead).mockReset();
  });

  it('has no English in any card', async () => {
    const { container, rerender } = render(page());
    expect(await screen.findByText('Para asistentes')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Panel personal' })).toBeInTheDocument();
    expect(screen.getByText('Hola de nuevo, Ana. Aquí tienes todo lo tuyo en el evento.')).toBeInTheDocument();
    expect(screen.getByText('Faltan respuestas en 1 de tus 2 entradas.')).toBeInTheDocument();
    expect(screen.getByText('Inscripción aprobada')).toBeInTheDocument();
    expect(screen.getByText('Fuera del directorio')).toBeInTheDocument();
    expect(screen.getByText('sábado, 1 de mayo de 2027')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Administrar el evento' })).toBeInTheDocument();
    expect(words(container)).not.toMatch(ENGLISH);

    for (const registrationStatus of ['pending', 'ticketed', 'revoked']) {
      for (const profileVisibility of ['public', 'attendees_only']) {
        rerender(page({ profile: { registrationStatus, profileVisibility }, setup: true }));
        expect(words(container)).not.toMatch(ENGLISH);
      }
    }
    rerender(page({ setup: true, features: { events: true } }));
    expect(words(container)).not.toMatch(ENGLISH);
  });

  it('has no English while signed out or while the account is set up', () => {
    const waiting = render(page({ profile: null, status: 'pending-account' }));
    expect(words(waiting.container)).not.toMatch(ENGLISH);
    waiting.unmount();
    state.user = null;
    for (const events of [false, true]) {
      const { container, unmount } = render(page({ profile: null, status: 'signed-out', features: { events } }));
      expect(screen.getByRole('heading', { name: 'Inicia sesión para ver tu panel' })).toBeInTheDocument();
      expect(words(container)).not.toMatch(ENGLISH);
      unmount();
    }
  });

  it('gives the inbox and its failures in Spanish, and a failure follows a language switch', async () => {
    const { container, rerender } = render(page());
    await screen.findByText('Para asistentes');
    act(() => state.watch.onError(new Error('offline')));
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudieron cargar tus notificaciones. Inténtalo de nuevo.');
    rerender(page({ language: englishLanguage }));
    expect(screen.getByRole('alert')).toHaveTextContent('Your inbox could not load. Try again.');
    rerender(page());
    act(() => state.watch.onData({ items: [{ id: 'n1', rootPostId: 'p1', createdAt: '2027-05-13T14:00:00Z', readAt: null }], cursor: 'c', hasMore: true }));
    expect(words(container)).not.toMatch(ENGLISH);

    vi.mocked(markSocialNotificationRead).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Marcar como leída' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se confirmó el cambio.');
    vi.mocked(markSocialNotificationRead).mockRejectedValueOnce(Object.assign(new Error('x'), { status: 403, code: 'ticket-resource' }));
    fireEvent.click(screen.getByRole('button', { name: 'Marcar como leída' }));
    expect(await screen.findByText('Tu entrada no incluye el muro de asistentes.')).toBeInTheDocument();
    expect(words(container)).not.toMatch(ENGLISH);
  });
});
