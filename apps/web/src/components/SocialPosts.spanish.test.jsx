// The post form, a post and their refusals in Spanish (#2216).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import { postRefusalWords, reportRefusalWords } from '../lib/socialSpanish.js';

const send = vi.hoisted(() => vi.fn());
vi.mock('../lib/socialPostSource.js', () => ({ createSocialPost: send }));
const { default: PostComposer } = await import('./PostComposer.jsx');
const { default: SocialPostEntry } = await import('./SocialPostEntry.jsx');

const SPANISH = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, spanish) => spanish };
const show = (children) => render(<MemoryRouter><LanguageContext.Provider value={SPANISH}>{children}</LanguageContext.Provider></MemoryRouter>);
const user = { uid: 'me', getIdToken: async () => 'token' };
const POST_GENERAL = 'No se pudo publicar. Revisa el texto e inténtalo de nuevo.';
const REPORT_GENERAL = 'No se pudo enviar el reporte. Inténtalo de nuevo.';

afterEach(() => send.mockReset());

describe('attendee posts in Spanish', () => {
  it('labels the form, its errors and its result', async () => {
    show(<PostComposer user={user} />);
    const field = screen.getByRole('textbox', { name: 'Escribe una publicación' });
    const button = screen.getByRole('button', { name: 'Publicar' });
    fireEvent.click(button);
    expect(await screen.findByText('Escribe algo antes de enviar.')).toBeInTheDocument();
    fireEvent.change(field, { target: { value: 'x'.repeat(2001) } });
    expect(screen.getByText('2,001 de 2,000 caracteres')).toBeInTheDocument();
    fireEvent.click(button);
    expect(await screen.findByText('Acorta el texto a 2,000 caracteres o menos. Tiene 2,001.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar borrador' }));
    expect(screen.getByText('Borrador descartado.')).toBeInTheDocument();
    fireEvent.change(field, { target: { value: 'Hola' } });
    send.mockResolvedValueOnce({ ok: false, kind: 'limited', error: 'A new sentence.' }).mockResolvedValueOnce({ ok: true, postId: 'p' });
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(POST_GENERAL);
    fireEvent.click(button);
    expect(await screen.findByText('Se publicó. Tu publicación está al principio del muro.')).toBeInTheDocument();
  });

  it('labels the reply form', async () => {
    show(<PostComposer user={user} parentPostId="root" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Tu respuesta' }), { target: { value: 'Hola' } });
    send.mockResolvedValueOnce({ ok: true, postId: 'p' });
    fireEvent.click(screen.getByRole('button', { name: 'Publicar respuesta' }));
    expect(await screen.findByText('Tu respuesta se publicó.')).toBeInTheDocument();
  });

  it.each([
    ['confirm', 'Enviar reporte'], ['sending', 'Enviando reporte…'], ['failed', 'Intentar de nuevo'],
  ])('labels a report that is %s', (phase, name) => {
    show(<ul><SocialPostEntry post={{ id: 'p', authorUid: null, text: 'Hi', createdAt: new Date('2027-05-01T12:00:00Z') }} threadHref="/x" report={{ phase, error: 'This post is not available.' }} /></ul>);
    expect(screen.getByText('Asistente')).toBeInTheDocument();
    expect(screen.getByText(/2027/)).toHaveTextContent('may');
    expect(screen.getByRole('link', { name: 'Ver respuestas' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(screen.queryByText('Esta publicación no está disponible.') !== null).toBe(phase === 'failed');
  });

  // Every sentence the browser modules write has its own Spanish.
  it.each([
    ['socialPostSource.js', postRefusalWords, POST_GENERAL, ['Check the post and try again.']],
    ['socialFeedSource.js', reportRefusalWords, REPORT_GENERAL, ['The report could not be sent. Try again.']],
  ])('has words for each refusal in %s', (file, words, general, generalOnes) => {
    const source = fs.readFileSync(path.resolve('src/lib', file), 'utf8');
    const sentences = [...source.matchAll(/(?:error:|_MESSAGE =|_REPORT =|\|\|)\s+'([A-Z][^']+)'/g)].map((found) => found[1]);
    expect(sentences.length).toBeGreaterThan(4);
    for (const sentence of sentences) {
      if (generalOnes.includes(sentence) || sentence === 'You are posting too fast. Try again in a minute.') continue;
      expect(words(sentence)[1], sentence).not.toBe(general);
    }
    expect(postRefusalWords('You are posting too fast. Try again in a minute. Your text is kept.')[1]).toMatch(/^Publicas demasiado rápido/);
  });
});
