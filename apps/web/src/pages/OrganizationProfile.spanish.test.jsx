// A representative's organization page in Spanish (#2216).
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import { AdminApiError } from '../admin/adminApi.js';
import { organizationRefusalWords } from '../lib/organizationSpanish.js';

const auth = vi.hoisted(() => ({ value: null }));
const toast = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
const submit = vi.hoisted(() => vi.fn());
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => auth.value }));
vi.mock('../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('../components/SignInPanel.jsx', () => ({ default: () => null }));
vi.mock('../components/media/AssetImage.jsx', () => ({ default: () => null }));
vi.mock('../lib/organizationProfileApi.js', () => ({ getOwnOrganization: get, submitOrganizationEdit: submit }));
const { default: OrganizationProfile } = await import('./OrganizationProfile.jsx');

const SPANISH = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, spanish) => spanish };
const LIVE = { organizationId: 'desk', organization: { name: 'Example Desk', description: 'Written in English.', bio: '', url: '' }, pending: null };
// The real error class: it gives every message a field entry, named or not.
const refusal = (code, message = 'An English sentence.') => new AdminApiError({ code, status: 400, message });
const open = () => render(<MemoryRouter><LanguageContext.Provider value={SPANISH}><OrganizationProfile /></LanguageContext.Provider></MemoryRouter>);

beforeEach(() => {
  vi.resetAllMocks();
  auth.value = { user: { uid: 'me' } };
  get.mockResolvedValue(LIVE);
});

describe('the organization profile in Spanish', () => {
  it('asks a visitor to sign in', () => {
    auth.value = { user: null };
    open();
    expect(screen.getByRole('heading', { name: 'Inicia sesión para editar tu organización' })).toBeInTheDocument();
  });

  it.each([
    [() => get.mockRejectedValue(refusal('not-representative')), 'Esta cuenta no representa a una organización'],
    [() => get.mockRejectedValue(refusal('internal')), 'No se pudo cargar tu organización. Inténtalo de nuevo en un momento.'],
    [() => get.mockResolvedValue({ ...LIVE, organization: null }), 'Tu organización todavía no está en el sitio'],
  ])('names the state %#', async (prepare, words) => {
    prepare();
    open();
    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it('labels the form, marks its errors and says what happened to a send', async () => {
    open();
    const description = await screen.findByRole('textbox', { name: 'Descripción breve' });
    expect(description).toHaveValue('Written in English.');
    expect(screen.getByText(/Hasta 5000 caracteres\./)).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Enviar a revisión' });
    const site = screen.getByRole('textbox', { name: 'Sitio web' });
    fireEvent.change(description, { target: { value: 'x'.repeat(501) } });
    fireEvent.change(site, { target: { value: 'example' } });
    fireEvent.click(send);
    expect(screen.getByText('Usa 500 caracteres o menos.')).toBeInTheDocument();
    expect(screen.getByText('Escribe un enlace que empiece por http:// o https://.')).toBeInTheDocument();
    fireEvent.change(description, { target: { value: 'Nuevo' } });
    fireEvent.change(site, { target: { value: 'https://example.org' } });
    submit.mockRejectedValueOnce(refusal('unconfirmed'));
    fireEvent.click(send);
    expect(await screen.findByRole('alert')).toHaveTextContent('Es posible que se hayan enviado. Abre esta página en otra pestaña');
    // The typed text stays, so the words must not ask for a reload.
    expect(description).toHaveValue('Nuevo');
    submit.mockRejectedValueOnce(refusal('bad-request', 'url: must start with http:// or https://'));
    fireEvent.click(send);
    await waitFor(() => expect(site).toHaveAccessibleDescription(/Escribe un enlace que empiece por/));
    fireEvent.change(site, { target: { value: 'https://example.org/2' } });
    submit.mockResolvedValueOnce({ pending: { fields: { description: 'Nuevo' } } });
    fireEvent.click(send);
    expect(await screen.findByText(/^Tus cambios esperan revisión\./)).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith('Cambios enviados. El equipo del evento los revisa antes de que aparezcan.');
  });

  it('has words for the codes the server sends a representative', () => {
    const server = fs.readFileSync(path.resolve('../../functions/src/cms/organizationRepresentatives.cjs'), 'utf8');
    for (const code of ['not-representative', 'not-published', 'other-edit-waiting']) {
      expect(server).toContain(`'${code}'`);
      expect(organizationRefusalWords(refusal(code))[1]).not.toBe('No se pudieron enviar tus cambios. Inténtalo de nuevo.');
    }
  });
});
