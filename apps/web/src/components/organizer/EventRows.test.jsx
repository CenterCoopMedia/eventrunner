// A small event's list row in Spanish: the Spanish words where the organizer
// wrote them, and the English ones, marked as English, where they did not.
import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const language = vi.hoisted(() => ({ value: 'es' }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig: { name: 'Club site', contentLanguages: { default: 'en', available: ['en', 'es'] } } }),
}));
vi.mock('../../contexts/PublicLanguageContext.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    usePublicLanguage: () => ({
      ...actual.englishLanguage,
      language: language.value,
      text: (en, es) => (language.value === 'es' ? es : en),
    }),
  };
});
import EventRows from './EventRows.jsx';

const EVENT = {
  id: 'clinic', path: '/events/clinic', title: 'Records clinic', subtitle: 'Bring your questions', eventType: 'Workshop',
  startsAt: '2027-01-14T19:00:00.000Z', endsAt: '2027-01-14T20:00:00.000Z', timezone: 'America/New_York',
  format: 'online', translations: { es: { title: 'Taller de registros', eventType: 'Taller' } },
};

it('shows the Spanish words, and the English summary marked as English', () => {
  language.value = 'es';
  render(<MemoryRouter><EventRows events={[EVENT]} /></MemoryRouter>);
  const title = screen.getByRole('heading', { name: 'Taller de registros' });
  expect(title).not.toHaveAttribute('lang');
  expect(screen.getByText('Taller')).not.toHaveAttribute('lang');
  expect(screen.getByText('Bring your questions')).toHaveAttribute('lang', 'en');
});

it('keeps the English words on the English page', () => {
  language.value = 'en';
  render(<MemoryRouter><EventRows events={[EVENT]} /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: 'Records clinic' })).not.toHaveAttribute('lang');
  expect(screen.queryByText('Taller de registros')).toBeNull();
});
