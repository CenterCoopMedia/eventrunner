// The page preview's language (#1465): a bilingual site's preview draws the
// public language selector and fallback notice, and switching language there
// changes only the preview, never the admin document's language or the
// visitor's saved choice.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import EventConfigContext from '../../contexts/EventConfigContext.jsx';
import LanguageChoice from '../../components/LanguageChoice.jsx';
import PagePreviewDialog from './PagePreviewDialog.jsx';

// The frame's public routes are covered by e2e/cms-page-preview.spec.js;
// here the real frame draws only the selector the public header draws.
vi.mock('../../App.jsx', () => ({ AppRoutes: () => <LanguageChoice /> }));

afterEach(() => localStorage.clear());

const config = (contentLanguages) => ({ eventConfig: { contentLanguages }, features: {}, sources: {} });

function renderDialog(contentLanguages) {
  return render(
    <EventConfigContext.Provider value={config(contentLanguages)}>
      <PagePreviewDialog content={{}} path="/" label="Home" onClose={() => {}} />
    </EventConfigContext.Provider>,
  );
}

it('switches a bilingual preview without writing the document language or the saved choice', () => {
  document.documentElement.lang = 'en';
  renderDialog({ default: 'en', available: ['en', 'es'] });
  const dialog = screen.getByRole('dialog', { name: 'Preview: Home' });
  const control = within(dialog).getByRole('group', { name: 'Language' });
  const page = () => within(dialog.querySelector('iframe').contentDocument.body);
  const site = page().getByRole('group', { name: 'Site language' });
  expect(within(site).getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
  expect(page().queryByText('Algunos contenidos pueden aparecer en inglés.')).toBeNull();

  fireEvent.click(within(control).getByRole('button', { name: 'Español' }));
  const spanish = page().getByRole('group', { name: 'Idioma del sitio' });
  expect(within(spanish).getByRole('button', { name: 'Español' })).toHaveAttribute('aria-pressed', 'true');
  expect(page().getByText('Algunos contenidos pueden aparecer en inglés.')).toBeInTheDocument();

  // The selector the frame draws switches the preview the same way.
  fireEvent.click(within(spanish).getByRole('button', { name: 'English' }));
  expect(within(control).getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');

  expect(document.documentElement.lang).toBe('en');
  expect(localStorage.length).toBe(0);
});

it('opens in Spanish for a site that opens in Spanish', () => {
  renderDialog({ default: 'es', available: ['en', 'es'] });
  const control = screen.getByRole('group', { name: 'Language' });
  expect(within(control).getByRole('button', { name: 'Español' })).toHaveAttribute('aria-pressed', 'true');
});

it('draws no language controls for an English-only site', () => {
  renderDialog(undefined);
  expect(screen.queryByRole('group', { name: 'Language' })).toBeNull();
  expect(within(document.querySelector('iframe').contentDocument.body).queryByRole('group', { name: 'Site language' })).toBeNull();
});
