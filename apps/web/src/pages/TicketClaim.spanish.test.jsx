// The ticket claim page in Spanish. TicketClaim.test.jsx covers the flow.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';

const state = vi.hoisted(() => ({ user: null }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user: state.user, loading: false }) }));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ profile: state.user && { id: state.user.uid }, status: 'ready' }) }));
vi.mock('../components/SignInPanel.jsx', () => ({ default: () => null }));
vi.mock('../lib/ticketClaim.js', async (original) => ({ ...await original(), verifyTicketOrder: vi.fn() }));
import { TicketClaimError, verifyTicketOrder } from '../lib/ticketClaim.js';
import TicketClaim from './TicketClaim.jsx';

const spanish = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, words) => words };
const page = (language) => <LanguageContext.Provider value={language}><MemoryRouter><TicketClaim /></MemoryRouter></LanguageContext.Provider>;
const ENGLISH = /\b(your|ticket|order|sign|email address|claim|account|confirmation)\b/i;
const claim = () => fireEvent.click(screen.getByRole('button', { name: 'Reclamar entrada' }));

describe('the ticket claim page in Spanish', () => {
  beforeEach(() => {
    state.user = { uid: 'u1', email: 'ana@example.test', emailVerified: true, getIdToken: async () => 'token' };
    verifyTicketOrder.mockReset();
  });

  it('tells a signed-out visitor which address to use', () => {
    state.user = null;
    const { container } = render(page(spanish));
    expect(screen.getByRole('heading', { level: 1, name: 'Reclama tu entrada' })).toBeInTheDocument();
    expect(container).toHaveTextContent('Inicia sesión con el correo electrónico de tu entrada para reclamarla.');
    expect(container.textContent).not.toMatch(ENGLISH);
  });

  it('gives each refusal and the result in Spanish', async () => {
    const { container, rerender } = render(page(spanish));
    claim();
    expect(screen.getByRole('alert')).toHaveTextContent('Escribe el número de pedido de tu correo de confirmación.');
    expect(container.textContent).not.toMatch(ENGLISH);
    rerender(page(englishLanguage));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the order number from your confirmation email.');
    rerender(page(spanish));

    fireEvent.change(screen.getByLabelText('Número de pedido'), { target: { value: 'A-1' } });
    verifyTicketOrder.mockRejectedValueOnce(new TicketClaimError({ code: 'not-found', message: 'No ticket matches.', status: 404 }));
    claim();
    expect(await screen.findByText(/^Ninguna entrada coincide con ese número de pedido\./)).toBeInTheDocument();

    verifyTicketOrder.mockRejectedValueOnce(new TicketClaimError({ code: 'unconfirmed', message: 'Not confirmed.', status: 0 }));
    claim();
    expect(await screen.findByText(/^El servidor no confirmó la solicitud\./)).toBeInTheDocument();

    // An old sign-in token cannot be renewed with no signal; the person is still signed in.
    state.user.getIdToken = async () => { throw Object.assign(new Error('Firebase: Error (auth/network-request-failed).'), { code: 'auth/network-request-failed' }); };
    claim();
    expect(await screen.findByText(/^No tienes conexión, así que no se envió nada\./)).toBeInTheDocument();
    state.user.getIdToken = async () => 'token';

    verifyTicketOrder.mockResolvedValueOnce({ ok: true, claimed: 2 });
    claim();
    expect(await screen.findByText('Las 2 entradas de ese pedido ya están vinculadas a tu cuenta.')).toBeInTheDocument();
    expect(verifyTicketOrder.mock.lastCall[0]).toMatchObject({ orderNumber: 'A-1', language: 'es' });
    expect(container.textContent).not.toMatch(ENGLISH);
  });
});
