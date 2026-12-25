// The attendee directory, a profile and the badge report in Spanish (#2216).
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';

const event = vi.hoisted(() => ({ value: null }));
const account = vi.hoisted(() => ({ value: null }));
const directory = vi.hoisted(() => ({ value: null }));
const report = vi.hoisted(() => vi.fn());
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => event.value }));
vi.mock('../contexts/AuthContext.jsx', async () => ({ default: (await import('react')).createContext(null) }));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => account.value }));
vi.mock('../contexts/ContentContext.jsx', () => ({ useContent: () => ({ getPage: () => null, getSectionBlocks: () => [] }) }));
vi.mock('../components/AttendeeFeed.jsx', () => ({ default: () => null }));
vi.mock('../components/ProfileSidebar.jsx', () => ({ default: () => null }));
vi.mock('../lib/customBadgeReportSource.js', () => ({ reportCustomBadge: report }));
vi.mock('../lib/profileSource.js', () => ({
  subscribeDirectory: (_query, next, fail) => {
    if (directory.value === 'failed') fail(new Error('refused'));
    else next(directory.value);
    return () => {};
  },
  fetchPublicProfile: async (uid) => directory.value.find((profile) => profile.id === uid) ?? null,
}));

const { default: Attendees } = await import('./Attendees.jsx');
const { default: AttendeeProfile } = await import('./AttendeeProfile.jsx');
const { default: AuthContext } = await import('../contexts/AuthContext.jsx');

const SPANISH = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, spanish) => spanish };
const ana = { id: 'ana', displayName: 'Ana Prueba', organization: 'Example Desk', speakerId: 's1', customBadges: ['Night owl'], profileVisibility: 'public' };
const beto = { id: 'beto', displayName: 'Beto Prueba', organization: 'Second Desk', profileVisibility: 'public' };

function open(path, { on = {}, people = [ana, beto], who = {} } = {}) {
  event.value = {
    features: { attendeeDirectory: true, publicAttendeeProfiles: true, customBadges: true, ...on },
    badges: { categories: [] }, eventConfig: { legal: { conductContactEmail: 'conduct@example.org', supportEmail: 'help@example.org' } },
  };
  account.value = { uid: 'me', status: 'ready', attendeeAccess: true, ...who };
  directory.value = people;
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LanguageContext.Provider value={SPANISH}>
        <AuthContext.Provider value={{ user: { uid: 'me' } }}>
          <Routes>
            <Route path="/attendees" element={<Attendees />} />
            <Route path="/attendees/:uid" element={<AttendeeProfile />} />
          </Routes>
        </AuthContext.Provider>
      </LanguageContext.Provider>
    </MemoryRouter>,
  );
}

describe('the attendee directory in Spanish', () => {
  it.each([
    ['/attendees', { on: { attendeeDirectory: false } }, 'Este evento no tiene un directorio de asistentes'],
    ['/attendees/ana', { on: { attendeeDirectory: false } }, 'Este evento no tiene un directorio de asistentes'],
    ['/attendees', { on: { publicAttendeeProfiles: false }, who: { status: 'signed-out', attendeeAccess: false } }, 'Inicia sesión para ver quién asiste'],
    ['/attendees', { people: 'failed' }, 'El directorio no está disponible en este momento'],
    ['/attendees', { people: [] }, 'Aún no hay perfiles de asistentes'],
    ['/attendees/nobody', {}, 'Este perfil no está disponible'],
  ])('names the state of %s %#', async (path, options, title) => {
    open(path, options);
    expect(await screen.findByText(title)).toBeInTheDocument();
  });

  it('labels the index, its search and its filter', () => {
    open('/attendees', { who: { attendeeAccess: false } });
    expect(screen.getByRole('heading', { level: 1, name: 'Asistentes' })).toBeInTheDocument();
    expect(screen.getAllByText('1 persona')).toHaveLength(2);
    expect(screen.getByText('Ponente')).toBeInTheDocument();
    expect(screen.getByText(/El directorio completo se abrirá/)).toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: 'Buscar en el directorio' });
    fireEvent.change(search, { target: { value: 'ana' } });
    expect(screen.getByText('1 asistente coincide con “ana”')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByText('Ningún asistente coincide')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Borrar la búsqueda' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Example Desk/ }));
    expect(screen.getByText(/1 activo/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar el filtro de organización' }));
    expect(screen.queryByText(/activo/)).toBeNull();
  });

  it('labels a profile, and a report that was refused and then sent', async () => {
    open('/attendees/ana');
    expect(await screen.findByText('Ponente en este evento')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Insignias' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Volver al directorio' })).toBeInTheDocument();
    expect(screen.getByText(/usa Reportar junto a ella o escribe a/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reportar la insignia “Night owl”' }));
    report.mockResolvedValueOnce({ ok: false, error: 'Too many reports. Try again later.' }).mockResolvedValueOnce({ ok: false, error: 'A new sentence.' }).mockResolvedValueOnce({ ok: true });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }));
    expect(await screen.findByText('Hiciste demasiados reportes. Inténtalo más tarde.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Intentar de nuevo' }));
    expect(await screen.findByText('No se pudo enviar el reporte. Inténtalo de nuevo.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Intentar de nuevo' }));
    expect(await screen.findByText(/^Se envió el reporte sobre “Night owl”/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeInTheDocument();
  });
});
