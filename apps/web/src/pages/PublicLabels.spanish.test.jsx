// The fixed labels of the speakers, updates and sponsors pages in Spanish
// (#2216). What an organizer wrote stays in their words.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';

let content;
let features;
vi.mock('../contexts/ContentContext.jsx', () => ({ useContent: () => content }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features, theme: {}, eventConfig: { timezone: 'America/New_York', days: [{ id: 'd1', date: '2099-05-13' }] } }),
}));

const { default: Speakers } = await import('./Speakers.jsx');
const { default: SpeakerDetail } = await import('./SpeakerDetail.jsx');
const { default: Updates } = await import('./Updates.jsx');
const { default: UpdateDetail } = await import('./UpdateDetail.jsx');
const { default: Sponsors } = await import('./Sponsors.jsx');
const { default: SponsorDetail } = await import('./SponsorDetail.jsx');

const SPANISH = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, spanish) => spanish };
const ON = { speakers: true, updates: true, sponsors: true, schedule: true };
const EMPTY = { speakers: [], updates: [], organizationsData: [], scheduleData: [], getPage: () => null, getSectionBlocks: () => [], getPageSections: () => [], isPending: () => false, retry: () => {} };

function open(path, { on = {}, ...data } = {}) {
  features = { ...ON, ...on };
  content = { ...EMPTY, ...data };
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LanguageContext.Provider value={SPANISH}>
        <Routes>
          <Route path="/speakers" element={<Speakers />} />
          <Route path="/speakers/:slug" element={<SpeakerDetail />} />
          <Route path="/updates" element={<Updates />} />
          <Route path="/updates/:id" element={<UpdateDetail />} />
          <Route path="/sponsors" element={<Sponsors />} />
          <Route path="/sponsors/:slug" element={<SponsorDetail />} />
        </Routes>
      </LanguageContext.Provider>
    </MemoryRouter>,
  );
}

const speaker = { id: 'ana', slug: 'ana', displayName: 'Ana Prueba', jobTitle: 'Editor', organization: 'Example Desk', bio: 'Written in English.' };
const org = { id: 'desk', visible: true, name: 'Example Desk', tier: 'Gold', bio: 'Written in English.', supportDescription: 'Pays for lunch.', url: 'https://example.org' };

describe('public labels in Spanish', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['/speakers', { on: { speakers: false } }, 'Este evento no tiene un directorio público de ponentes'],
    ['/speakers/ana', { on: { speakers: false } }, 'Este evento no tiene un directorio público de ponentes'],
    ['/updates', { on: { updates: false } }, 'Este evento no tiene novedades públicas'],
    ['/updates/u1', { on: { updates: false } }, 'Este evento no tiene novedades públicas'],
    ['/sponsors', { on: { sponsors: false } }, 'Este evento no tiene patrocinadores públicos'],
    ['/speakers', {}, 'Todavía no se anunciaron ponentes'],
    ['/speakers/nobody', {}, 'Este perfil no está disponible'],
    ['/updates/nothing', {}, 'Esta novedad no está disponible'],
    ['/sponsors', {}, 'Todavía no se anunciaron patrocinadores'],
    ['/sponsors/nobody', {}, 'Este patrocinador no está disponible'],
  ])('%s says %o in Spanish', (path, options, heading) => {
    const { container } = open(path, options);
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\b(the|this|have|back to|may)\b/i);
  });

  it('labels a speaker page and keeps the biography as written', () => {
    open('/speakers/ana', { speakers: [speaker], scheduleData: [{ id: 's1', visible: true, dayId: 'd1', title: 'Local data', speakerIds: ['ana'] }] });
    expect(screen.getByRole('link', { name: '← Volver a ponentes' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sesiones' })).toBeInTheDocument();
    expect(screen.getByText('Hora por confirmar')).toBeInTheDocument();
    expect(screen.getByText('Written in English.')).toBeInTheDocument();
  });

  it('labels each part of the updates feed', () => {
    open('/updates', { updates: [
      { id: 'a', title: 'Lead', featured: true, visible: true },
      { id: 'b', title: 'Held', pinned: true, visible: true, publishAt: '2099-05-01T12:00:00Z' },
      { id: 'c', title: 'Dated', visible: true, publishAt: '2099-05-01T12:00:00Z' },
      { id: 'd', title: 'No date', visible: true },
    ] });
    expect(screen.getAllByRole('heading', { level: 2 }).map((each) => each.textContent)).toEqual(['Destacada', 'Fijadas', 'mayo de 2099', 'Sin fecha']);
    expect(screen.getByText('Fijada')).toBeInTheDocument();
    expect(screen.queryByText(/Undated|Pinned|Featured/)).toBeNull();
  });

  it('labels an update page', () => {
    open('/updates/c', { updates: [{ id: 'c', title: 'Dated', visible: true }] });
    expect(screen.getByRole('link', { name: '← Volver a novedades' })).toBeInTheDocument();
  });

  it('labels the sponsor wall and names a group with no tier', () => {
    open('/sponsors', { organizationsData: [org, { id: 'x', visible: true, name: 'No Tier', order: 1 }, { id: 'y', visible: true, name: 'No Tier Two', order: 2 }] });
    expect(screen.getByRole('heading', { name: 'Gold' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Colaboradores' })).toBeInTheDocument();
    expect(screen.getByText('1 organización')).toBeInTheDocument();
    expect(screen.getByText('2 organizaciones')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Leer más sobre Example Desk' })).toBeInTheDocument();
  });

  it('keeps a tier with the translated name apart from the group with no tier', () => {
    open('/sponsors', { organizationsData: [{ ...org, tier: 'Colaboradores' }, { id: 'x', visible: true, name: 'No Tier', order: 1 }] });
    expect(screen.getAllByRole('heading', { name: 'Colaboradores' })).toHaveLength(2);
  });

  it('labels a sponsor page', () => {
    open('/sponsors/desk', { organizationsData: [org] });
    expect(screen.getByRole('link', { name: '← Volver a patrocinadores' })).toBeInTheDocument();
    expect(screen.getByText('Nivel')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sobre Example Desk' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'En el evento' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Visitar Example Desk/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver el programa' })).toBeInTheDocument();
    expect(screen.getByText('Pays for lunch.')).toBeInTheDocument();
  });
});
