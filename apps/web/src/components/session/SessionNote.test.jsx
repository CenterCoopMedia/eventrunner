// The words of the private note in both languages. The hook that saves the
// note has its own tests; here it only names the state.
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { englishLanguage, LanguageContext } from '../../contexts/PublicLanguageContext.jsx';
import SessionNote from './SessionNote.jsx';

const note = vi.hoisted(() => ({ state: 'idle' }));
vi.mock('../../hooks/useSessionNote.js', () => ({
  useSessionNote: () => ({ draft: '', state: note.state, maxLength: 100, edit() {}, flush() {}, saveNow() {}, discard() {}, unsaved: true }),
}));
const SPANISH = { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish };

it.each([
  ['saving', 'status', 'Saving your note…', 'Guardando tu nota…'],
  ['saved', 'status', 'Saved.', 'Guardada.'],
  ['restored', 'status', 'Unsaved text from your last visit.', 'Texto sin guardar de tu última visita.'],
  ['error', 'alert', 'The note could not be saved.', 'No se pudo guardar la nota.'],
  ['unconfirmed', 'alert', 'It may be saved.', 'Es posible que esté guardada.'],
  ['denied', 'alert', 'your ticket does not include this session', 'tu entrada no incluye esta sesión'],
])('says a %s note in the page’s language', (state, role, english, spanish) => {
  note.state = state;
  const page = (language) => <LanguageContext.Provider value={language}><SessionNote uid="u1" sessionId="s1" /></LanguageContext.Provider>;
  const { rerender } = render(page(englishLanguage));
  expect(screen.getByRole(role)).toHaveTextContent(english);
  rerender(page(SPANISH));
  expect(screen.getByRole(role)).toHaveTextContent(spanish);
  expect(screen.getByLabelText('Nota privada')).toHaveAttribute('placeholder', 'Solo tú puedes ver esto.');
  expect(screen.getByRole('button', { name: 'Guardar ahora' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Descartar el texto sin guardar' })).toBeInTheDocument();
});

it('says nothing for a note with no news', () => {
  note.state = 'idle';
  render(<SessionNote uid="u1" sessionId="s1" />);
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('says that a note waits for the signal, and goes back when it returns', () => {
  note.state = 'saving';
  const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  render(<SessionNote uid="u1" sessionId="s1" />);
  expect(screen.getByRole('status')).toHaveTextContent('No connection. Saves when the signal is back.');
  onLine.mockReturnValue(true);
  fireEvent(window, new Event('online'));
  expect(screen.getByRole('status')).toHaveTextContent('Saving your note…');
  onLine.mockRestore();
});
