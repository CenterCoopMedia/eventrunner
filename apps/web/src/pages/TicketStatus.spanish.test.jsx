// Order status and My tickets in Spanish. TicketStatus.test.jsx covers the flow.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';

const state = vi.hoisted(() => ({ user: null, event: {} }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user: state.user, loading: false }) }));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ profile: null, attendeeAccess: false }) }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: state.event }) }));
vi.mock('../components/SignInPanel.jsx', () => ({ default: () => null }));
vi.mock('../lib/ticketingCommerce.js', async (original) => ({ ...await original(), ticketingRequest: vi.fn() }));
import { TicketingRequestError, ticketingRequest } from '../lib/ticketingCommerce.js';
import TicketStatus from './TicketStatus.jsx';
import MyTickets from './MyTickets.jsx';

const TICKET = { externalId: 'T-1', orderId: 'P-1', ticketClass: 'General', firstName: 'Ana', lastName: 'Prueba', status: 'valid', claimedByMe: false, checkedInAt: '2027-05-13T14:00:00.000Z', addOns: [{ name: 'Cena', status: 'refunded' }] };
const ORDER = { orderId: 'P-1', status: 'paid', paymentStatus: 'succeeded', currency: 'usd', totalAmount: 2500, lines: [{ ticketTypeId: 'g', name: 'General', quantity: 1, unitAmount: 2500 }], tickets: [TICKET], refundStatus: 'none', refundedAmount: 0 };
const spanish = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, words) => words };
const page = (Page, language = spanish) => <LanguageContext.Provider value={language}><MemoryRouter initialEntries={['/tickets/status?orderId=P-1']}><Page /></MemoryRouter></LanguageContext.Provider>;
const ENGLISH = /\b(your|tickets?|orders?|payment|refund(ed)?|sign|checked|attendee|claim(ed)?|the|this|checkout|organizers?|not)\b/i;

describe('order status and My tickets in Spanish', () => {
  beforeEach(() => {
    sessionStorage.clear();
    state.user = { uid: 'u1', email: 'ana@example.test', emailVerified: true };
    state.event = { name: 'Encuentro', timezone: 'UTC' };
    ticketingRequest.mockReset().mockResolvedValue(ORDER);
  });

  it.each([
    ['paid', {}, 'Tu pedido está confirmado'],
    ['pending', { status: 'pending', paymentStatus: 'pending' }, 'Estamos confirmando tu pedido'],
    ['a bank payment', { status: 'pending', paymentStatus: 'pending', paymentSettling: true }, 'Tu pago bancario está en proceso'],
    ['a payment to retry', { status: 'pending', paymentStatus: 'failed', checkoutUrl: 'https://checkout.example.test/a', expiresAt: '2027-05-01T12:00:00.000Z' }, 'Estamos confirmando tu pedido'],
    ['a failed payment', { status: 'pending', paymentStatus: 'failed', canRecoverCheckout: false }, 'Estamos confirmando tu pedido'],
    ['a payment to recover', { status: 'pending', paymentStatus: 'unpaid', canRecoverCheckout: true }, 'Estamos confirmando tu pedido'],
    ['failed', { status: 'failed', paymentStatus: 'failed' }, 'Tu pago bancario no se completó'],
    ['expired', { status: 'expired', paymentStatus: 'expired' }, 'Este pedido está cerrado'],
    ['refunded', { status: 'refunded', refundStatus: 'full', refundedAmount: 2500, tickets: [{ ...TICKET, status: 'refunded' }] }, 'Tu pedido fue reembolsado'],
    ['an exception', { status: 'exception', refundStatus: 'requires_action' }, 'Los organizadores deben revisar tu pedido'],
    ['free', { status: 'free', paymentStatus: 'succeeded', totalAmount: 0 }, 'Tu pedido está confirmado'],
  ])('has no English for an order that is %s', async (_name, order, heading) => {
    ticketingRequest.mockResolvedValue({ ...ORDER, ...order });
    const { container } = render(page(TicketStatus));
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(ENGLISH);
  });

  it('holds the claim link back until the order is drawn', async () => {
    render(page(TicketStatus));
    const link = { name: 'Reclama una entrada con tu correo de asistente' };
    expect(screen.queryByRole('link', link)).toBeNull();
    expect(await screen.findByRole('link', link)).toBeInTheDocument();
  });

  it('gives a refusal in Spanish, and it follows a language switch', async () => {
    ticketingRequest.mockRejectedValue(new TicketingRequestError('not-found', 'This order is not available.', 404));
    const { container, rerender } = render(page(TicketStatus));
    expect(await screen.findByRole('alert')).toHaveTextContent('Este pedido no está disponible en esta cuenta.');
    expect(container.textContent).not.toMatch(ENGLISH);
    rerender(page(TicketStatus, englishLanguage));
    expect(screen.getByRole('alert')).toHaveTextContent('This order is not available.');
  });

  it('refuses a payment link that is not safe, in Spanish', async () => {
    ticketingRequest.mockResolvedValue({ ...ORDER, status: 'pending', paymentStatus: 'unpaid', canRecoverCheckout: true });
    render(page(TicketStatus));
    const recover = await screen.findByRole('button', { name: 'Recuperar el pago actual' });
    ticketingRequest.mockResolvedValueOnce({ orderId: 'P-1', checkoutUrl: 'http://not-safe.example.test' });
    fireEvent.click(recover);
    expect(await screen.findByText(/^No se pudo verificar el enlace de pago\./)).toBeInTheDocument();
  });

  it('lists the tickets, their state and the empty account in Spanish', async () => {
    ticketingRequest.mockResolvedValueOnce({ tickets: [TICKET, { ...TICKET, externalId: 'T-2', status: 'cancelled', claimedByMe: true }], nextCursor: 'more' });
    const { container, unmount } = render(page(MyTickets));
    expect(await screen.findByText('General · Válida')).toBeInTheDocument();
    expect(screen.getByText('General · Cancelada')).toBeInTheDocument();
    expect(screen.getAllByText('Cena (Reembolsada)')).toHaveLength(2);
    expect(screen.getAllByText(/^Llegada registrada: 13 may 2027/)).toHaveLength(2);
    expect(container.textContent).not.toMatch(ENGLISH);
    unmount();
    ticketingRequest.mockResolvedValueOnce({ tickets: [], nextCursor: null });
    const empty = render(page(MyTickets));
    expect(await screen.findByRole('heading', { name: 'No encontramos entradas en esta cuenta' })).toBeInTheDocument();
    expect(empty.container.textContent).not.toMatch(ENGLISH);
  });

  it.each([
    ['no account', () => { state.user = null; }],
    ['an unverified account', () => { state.user = { ...state.user, emailVerified: false }; }],
    ['a demo', () => { state.event = { ...state.event, historicalDemo: true }; }],
  ])('has no English for %s', (_name, change) => {
    change();
    for (const Page of [TicketStatus, MyTickets]) {
      const { container, unmount } = render(page(Page));
      expect(container.textContent).not.toMatch(ENGLISH);
      unmount();
    }
  });
});
