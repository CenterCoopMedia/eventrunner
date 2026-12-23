// The site's own words on parts that many pages share, in Spanish (#2425).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import ContentContext from '../contexts/ContentContext.jsx';
import EventConfigContext from '../contexts/EventConfigContext.jsx';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';
import NotFound from '../pages/NotFound.jsx';
import AccountMenu from './AccountMenu.jsx';
import AreaMap from './AreaMap.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';
import { RegistrationLink } from './RegistrationAction.jsx';
import SectionIndexNav from './SectionIndexNav.jsx';

const spanish = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, translated) => translated };
const event = { eventConfig: { name: 'Cumbre', timezone: 'UTC', days: [] }, features: { schedule: true, speakers: true }, badges: null };
const show = (node, language = spanish) => render(
  <LanguageContext.Provider value={language}>
    <MemoryRouter>
      <EventConfigContext.Provider value={event}>
        <ContentContext.Provider value={{ pages: [] }}>{node}</ContentContext.Provider>
      </EventConfigContext.Provider>
    </MemoryRouter>
  </LanguageContext.Provider>,
);
const views = [
  { id: 'attendee', label: 'Attendee', to: '/dashboard' },
  { id: 'speaker', label: 'Speaker', to: '/speaker/dashboard' },
  { id: 'admin', label: 'Admin', to: '/admin' },
];

beforeEach(() => { vi.unstubAllGlobals(); });

describe('shared parts of the site in Spanish', () => {
  it.each([['phone', true], ['desktop', false]])('names the account menu and its views on a %s', (_name, matches) => {
    vi.stubGlobal('matchMedia', () => ({ matches, addEventListener() {}, removeEventListener() {} }));
    show(<AccountMenu account={{ views, current: views[1], select() {} }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cuenta' }));
    const menu = within(screen.getByRole('navigation', { name: 'Vistas de la cuenta', hidden: true }));
    expect(menu.getByText('Ver como: Ponente')).toBeInTheDocument();
    expect(menu.getAllByRole('link', { hidden: true }).map((link) => link.textContent)).toEqual(['Asistente', 'Ponente', 'Administración']);
    if (matches) {
      expect(screen.getByRole('dialog', { name: 'Cuenta', hidden: true })).toHaveTextContent('Tu cuenta');
      expect(screen.getByRole('button', { name: 'Cerrar', hidden: true })).toBeInTheDocument();
    }
  });

  it('translates the default ticket and registration labels and keeps a label that staff wrote', () => {
    show(<>
      <RegistrationLink action={{ label: 'Get tickets', url: '/tickets', native: true }} />
      <RegistrationLink action={{ label: 'Register', url: 'https://example.org/register' }} />
      <RegistrationLink action={{ label: 'Join us', url: '/tickets', native: true }} />
    </>);
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(['Obtén entradas', expect.stringContaining('Inscribirse'), 'Join us']);
  });

  it('names the section list and the area map', () => {
    show(<>
      <SectionIndexNav sections={[{ id: 'a', label: 'Uno' }]} />
      <AreaMap url="https://www.openstreetmap.org/?mlat=35.78&mlon=-78.64" />
    </>);
    expect(screen.getByRole('navigation', { name: 'Secciones de esta página' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Mapa de OpenStreetMap de la zona de la sede' })).toBeInTheDocument();
    expect(screen.getByText('Explorar la zona en OpenStreetMap')).toBeInTheDocument();
  });

  it('shows the missing page in Spanish', () => {
    const { container } = show(<NotFound />);
    expect(screen.getByRole('heading', { level: 1, name: 'Página no encontrada' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir a la página de inicio' })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\b(the|your|page|ticket|this)\b/i);
  });

  it('shows a failed page in Spanish, and marks the English words of the site root as English', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = () => { throw new Error('broken'); };
    const page = show(<ErrorBoundary><Broken /></ErrorBoundary>);
    expect(screen.getByRole('alert')).toHaveAttribute('lang', 'es');
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo mostrar esta página');
    expect(screen.getByRole('button', { name: 'Recargar la página' })).toBeInTheDocument();
    page.unmount();
    show(<ErrorBoundary title="The site could not be shown"><Broken /></ErrorBoundary>, englishLanguage);
    expect(screen.getByRole('alert')).toHaveAttribute('lang', 'en');
  });
});
