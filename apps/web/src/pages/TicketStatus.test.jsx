vi.mock('../lib/firebaseSettings.js', async (importOriginal) => ({ ...await importOriginal(), functionsOrigin: () => 'https://functions.example.test' }));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const state = vi.hoisted(() => ({ auth: { user: { uid: 'owner-a', email: 'owner@example.test', emailVerified: true }, loading: false }, event: { name: 'Synthetic event', timezone: 'UTC', historicalDemo: false } }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => state.auth }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: state.event }) }));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ status: 'ready' }) }));
vi.mock('../components/SignInPanel.jsx', () => ({ default: () => <p>Inline verified sign-in</p> }));
vi.mock('../lib/ticketingCommerce.js', async (original) => ({ ...await original(), ticketingRequest: vi.fn() }));
import { ticketingRequest } from '../lib/ticketingCommerce.js';
import TicketStatus from './TicketStatus.jsx';
import MyTickets from './MyTickets.jsx';
import { saveTickets } from '../lib/savedTickets.js';

const TICKET = { externalId: 'opaque-ticket-synthetic', orderId: 'order-synthetic', ticketClass: 'General admission', firstName: 'Synthetic', lastName: 'Attendee', email: 'attendee@example.test', status: 'valid', claimedByMe: false };
const ORDER = { orderId: 'order-synthetic', status: 'paid', paymentStatus: 'succeeded', currency: 'usd', subtotalAmount: 2500, totalAmount: 2500, lines: [{ ticketTypeId: 'general', name: 'General admission', quantity: 1, unitAmount: 2500, lineAmount: 2500 }], tickets: [TICKET], refundStatus: 'none', refundedAmount: 0 };
const surface = () => <MemoryRouter initialEntries={['/tickets/status?orderId=order-synthetic&success=true']}><TicketStatus /></MemoryRouter>;

describe('authoritative order status and attendee confirmation', () => {
  beforeEach(() => {
    sessionStorage.clear();
    state.auth = { user: { uid: 'owner-a', email: 'owner@example.test', emailVerified: true }, loading: false };
    state.event = { name: 'Synthetic event', timezone: 'UTC', historicalDemo: false };
    ticketingRequest.mockReset();
    ticketingRequest.mockResolvedValue(ORDER);
  });
  it('shows the days of a day ticket, and nothing more on a ticket for the whole event', async () => {
    state.event = { ...state.event, days: [{ id: 'fri', date: '2027-05-14' }, { id: 'sat', date: '2027-05-15' }] };
    ticketingRequest.mockResolvedValue({ ...ORDER, tickets: [{ ...TICKET, dayIds: ['sat'] }, { ...TICKET, externalId: 'whole-event', dayIds: null }] });
    render(surface());
    expect(await screen.findByText('Saturday, May 15')).toBeInTheDocument();
    expect(screen.getAllByText('Valid on')).toHaveLength(1);
  });
  it('requires purchaser sign-in even if a return URL contains an order and success flag', () => {
    state.auth.user = null;
    render(surface());
    expect(screen.getByText('Inline verified sign-in')).toBeInTheDocument();
    expect(screen.queryByText(TICKET.externalId)).not.toBeInTheDocument();
    expect(ticketingRequest).not.toHaveBeenCalled();
  });
  it('does not treat a success redirect, pending payment, or unverified ticket array as fulfillment', async () => {
    ticketingRequest.mockResolvedValue({
      ...ORDER, status: 'pending', paymentStatus: 'pending', checkoutUrl: null,
      canRecoverCheckout: false, expiresAt: '2026-11-25T12:00:00.000Z',
    });
    render(surface());
    expect(await screen.findByRole('heading', { name: 'We are confirming your order' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Your order is confirmed' })).not.toBeInTheDocument();
    expect(screen.queryByText(TICKET.externalId)).not.toBeInTheDocument();
    expect(screen.getByText(/Returning|Closing Stripe/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check payment status' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Continue your existing Stripe checkout' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Recover existing checkout' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Checkout expires/)).not.toBeInTheDocument();
  });
  it.each([
    ['open and unpaid', { paymentStatus: 'unpaid', checkoutUrl: 'https://checkout.stripe.com/c/pay/example' }],
    ['open after an earlier failed attempt', { paymentStatus: 'failed', checkoutUrl: 'https://checkout.stripe.com/c/pay/example' }],
    ['closed and unpaid', { paymentStatus: 'unpaid', checkoutUrl: null }],
  ])('says that a payment is being confirmed when Stripe returns the buyer and the last read is %s', async (_name, patch) => {
    ticketingRequest.mockResolvedValue({ ...ORDER, status: 'pending', tickets: [], expiresAt: '2026-11-25T12:00:00.000Z', ...patch });
    const page = (query) => <MemoryRouter initialEntries={[`/tickets/status?orderId=order-synthetic${query}`]}><TicketStatus /></MemoryRouter>;
    const { unmount } = render(page('&completed=1'));
    expect(await screen.findByText('Confirming payment')).toBeInTheDocument();
    expect(screen.queryByText('Unpaid')).not.toBeInTheDocument();
    expect(screen.queryByText(/payment attempt failed/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Continue your existing Stripe checkout' })).not.toBeInTheDocument();
    expect(screen.getByText(/Wait for this order to be confirmed/)).toBeInTheDocument();
    unmount();
    // Without the return, for example from a saved link, the stored state shows.
    render(page(''));
    expect(await screen.findByText(patch.paymentStatus === 'failed' ? 'Payment failed' : 'Unpaid')).toBeInTheDocument();
    expect(screen.queryAllByRole('link', { name: 'Continue your existing Stripe checkout' })).toHaveLength(patch.checkoutUrl ? 1 : 0);
  });
  it('still says that a bank refused the payment after a return from Stripe', async () => {
    ticketingRequest.mockResolvedValue({ ...ORDER, status: 'failed', paymentStatus: 'failed', tickets: [] });
    render(<MemoryRouter initialEntries={['/tickets/status?orderId=order-synthetic&completed=1']}><TicketStatus /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Your bank payment did not go through' })).toBeInTheDocument();
    expect(screen.getByText('Payment failed')).toBeInTheDocument();
  });
  it('offers a status check after a held poll without treating the last answer as current', async () => {
    const reads = [];
    ticketingRequest.mockImplementation((_name, { signal }) => new Promise((resolve) => reads.push({ resolve, signal })));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      render(surface());
      await act(async () => reads[0].resolve({ ...ORDER, status: 'pending', paymentStatus: 'pending' }));
      expect(screen.getByRole('heading', { name: 'We are confirming your order' })).toBeVisible();
      act(() => vi.advanceTimersByTime(5000));
      expect(screen.getByRole('button', { name: 'Checking payment…' })).toBeVisible();
      act(() => vi.advanceTimersByTime(59_999));
      expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByText('We don’t know your order status yet.')).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'We are confirming your order' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      expect(reads).toHaveLength(3);
      expect(reads[1].signal.aborted).toBe(true);
      expect(screen.queryByRole('heading', { name: 'We are confirming your order' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    await act(async () => reads[1].resolve({ ...ORDER, status: 'cancelled' }));
    expect(screen.queryByRole('heading', { name: 'This order is closed' })).toBeNull();
    await act(async () => reads[2].resolve(ORDER));
    expect(screen.getByRole('heading', { name: 'Your order is confirmed' })).toBeVisible();
  });
  it('shows authoritative paid tickets with opaque printable codes and an explicit verified claim path', async () => {
    const { container } = render(surface());
    expect(await screen.findByRole('heading', { name: 'Your order is confirmed' })).toBeInTheDocument();
    expect(screen.getByText(TICKET.externalId)).toBeInTheDocument();
    expect(container.querySelector('.ticket-qr')).toBeInTheDocument();
    // Staff read the name, so it comes before the code in words (issue 2684).
    expect([...container.querySelectorAll('.ticket-document dt')].slice(0, 2).map((term) => term.textContent)).toEqual(['Attendee', 'Ticket code']);
    expect(screen.getByRole('button', { name: 'Print tickets' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Claim this ticket with the attendee’s account' })).toHaveAttribute('href', '/ticket/claim?order=order-synthetic');
    expect(ticketingRequest).toHaveBeenCalledTimes(1);
    expect(ticketingRequest).toHaveBeenCalledWith('ticketingOrderStatus', expect.objectContaining({ query: { orderId: 'order-synthetic' }, user: state.auth.user }));
  });
  it('shows the short form of a sold code and keeps the full code one press away (issue 2684)', async () => {
    const sold = `ord_${'9f3a'.repeat(9)}b1c2_0_1`;
    ticketingRequest.mockResolvedValue({ ...ORDER, tickets: [{ ...TICKET, externalId: sold }] });
    const { container } = render(surface());
    expect(await screen.findByText('3ab1c2_0_1')).toBeInTheDocument();
    const fold = screen.getByText('Show full code').closest('details');
    expect(fold.open).toBe(false);
    expect(fold).toHaveTextContent(sold);
    // Paper has nothing to press, so it carries the full code.
    expect(container.querySelector('dd .print\\:inline')).toHaveTextContent(sold);
  });
  it('puts a valid ticket before a cancelled one', async () => {
    ticketingRequest.mockResolvedValue({ ...ORDER, tickets: [{ ...TICKET, externalId: 'a-cancelled', status: 'cancelled' }, { ...TICKET, externalId: 'b-valid' }] });
    render(surface());
    const valid = await screen.findByText('b-valid');
    expect(valid.compareDocumentPosition(screen.getByText('a-cancelled'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
  it('leaves out the words about the door once the event has ended (issue 2684)', async () => {
    const event = state.event;
    const { unmount } = render(surface());
    expect(await screen.findByText('Show this code at check-in.')).toBeInTheDocument();
    unmount();
    state.event = { ...event, timezone: 'UTC', announcedAt: '2020-01-01T00:00', days: [{ id: 'sat', label: 'Saturday', date: '2020-02-01', startTime: '09:00', endTime: '17:00' }] };
    const { container } = render(surface());
    expect(await screen.findByText(TICKET.externalId)).toBeInTheDocument();
    expect(container.querySelector('.ticket-qr')).toBeInTheDocument();
    expect(screen.queryByText('Show this code at check-in.')).toBeNull();
    expect(screen.queryByText(/A printed copy works too/)).toBeNull();
    state.event = event;
  });
  it('confirms a validated free order without describing its payment as a card charge', async () => {
    ticketingRequest.mockResolvedValue({ ...ORDER, status: 'free', totalAmount: 0, subtotalAmount: 0 });
    render(surface());
    await screen.findByRole('heading', { name: 'Your order is confirmed' });
    expect(screen.getByText('No payment required')).toBeInTheDocument();
    expect(screen.getByText(TICKET.externalId)).toBeInTheDocument();
  });
  it('keeps refunded tickets visible as invalid rather than showing a paid pass', async () => {
    ticketingRequest.mockResolvedValue({ ...ORDER, status: 'refunded', refundStatus: 'full', refundedAmount: 2500, tickets: [{ ...TICKET, status: 'refunded' }] });
    const { container } = render(surface());
    await screen.findByRole('heading', { name: 'Your order has been refunded' });
    expect(container.querySelector('.ticket-qr')).toBeNull();
    expect(screen.getByText('This ticket does not currently grant admission.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Claim this ticket with the attendee’s account' })).not.toBeInTheDocument();
  });
  it('immediately hides the prior purchaser’s data when the signed-in account changes', async () => {
    const { rerender } = render(surface());
    await screen.findByText(TICKET.externalId);
    ticketingRequest.mockImplementation(() => new Promise(() => {}));
    state.auth = { ...state.auth, user: { uid: 'owner-b', email: 'other@example.test', emailVerified: true } };
    rerender(surface());
    expect(screen.queryByText(TICKET.externalId)).not.toBeInTheDocument();
    expect(screen.queryByText('Synthetic Attendee')).not.toBeInTheDocument();
  });
  it('rejects a late private response for an account that has signed out', async () => {
    let resolve;
    ticketingRequest.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const { rerender } = render(surface());
    state.auth.user = null;
    rerender(surface());
    await act(async () => resolve(ORDER));
    expect(screen.getByText('Inline verified sign-in')).toBeInTheDocument();
    expect(screen.queryByText(TICKET.externalId)).not.toBeInTheDocument();
  });
  it('keeps a failed card attempt on its existing checkout while the Session remains open', async () => {
    ticketingRequest.mockResolvedValue({ ...ORDER, status: 'pending', paymentStatus: 'failed', tickets: [], checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_synthetic' });
    render(surface());
    await screen.findByRole('heading', { name: 'We are confirming your order' });
    expect(screen.getByText(/Your latest payment attempt failed/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue your existing Stripe checkout' })).toHaveAttribute('href', 'https://checkout.stripe.com/c/pay/cs_test_synthetic');
    expect(screen.queryByRole('button', { name: 'Start a separate order' })).not.toBeInTheDocument();
    expect(ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout')).toHaveLength(0);
  });
  it('directs the buyer to the organizers when payment failed and the checkout has closed', async () => {
    ticketingRequest.mockResolvedValue({
      ...ORDER, status: 'pending', paymentStatus: 'failed', checkoutUrl: null, canRecoverCheckout: false, tickets: [],
    });
    render(surface());
    expect(await screen.findByText('Your latest payment attempt failed. Contact the organizers before trying to pay again.')).toBeInTheDocument();
    expect(screen.queryByText(/Wait for this order to be confirmed/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Recover existing checkout' })).not.toBeInTheDocument();
  });
  it('tells the buyer a settling bank payment holds the seats and issues no ticket yet', async () => {
    ticketingRequest.mockResolvedValue({ ...ORDER, status: 'pending', paymentStatus: 'pending', paymentSettling: true, checkoutUrl: null, canRecoverCheckout: false, tickets: [] });
    render(surface());
    await screen.findByRole('heading', { name: 'Your bank payment is processing' });
    expect(screen.getByText(/can take up to four business days to clear\. Your seats are held/)).toBeInTheDocument();
    expect(screen.queryByText(/Closing Stripe or returning here/)).not.toBeInTheDocument();
    expect(screen.queryByText(/opaque-ticket-synthetic/)).not.toBeInTheDocument();
  });
  it('offers a new order after the bank refused the payment and the seats were released', async () => {
    ticketingRequest.mockResolvedValue({ ...ORDER, status: 'failed', paymentStatus: 'failed', checkoutUrl: null, canRecoverCheckout: false, tickets: [] });
    render(surface());
    await screen.findByRole('heading', { name: 'Your bank payment did not go through' });
    expect(screen.getByText(/no tickets were issued and the seats held for this order were released/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose tickets for a new order' })).toBeInTheDocument();
    expect(screen.queryByText(/Contact the organizers before trying to pay again/)).not.toBeInTheDocument();
  });
  it('offers no new order once registration has closed', async () => {
    state.event = { ...state.event, registration: { closesAt: '2025-03-01T18:00' } };
    ticketingRequest.mockResolvedValue({ ...ORDER, status: 'failed', paymentStatus: 'failed', checkoutUrl: null, canRecoverCheckout: false, tickets: [] });
    render(surface());
    expect(await screen.findByText(/were released\. Registration has closed, so contact the organizers\.$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose tickets for a new order' })).not.toBeInTheDocument();
  });
  it('recovers a pending order by its owner-scoped reference on a different device', async () => {
    ticketingRequest.mockResolvedValue({ ...ORDER, status: 'pending', paymentStatus: 'pending', tickets: [], checkoutUrl: null, canRecoverCheckout: true });
    render(surface());
    fireEvent.click(await screen.findByRole('button', { name: 'Recover existing checkout' }));
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledWith('ticketingCheckout', expect.objectContaining({ user: state.auth.user, body: { orderId: ORDER.orderId, resume: true } })));
    expect(JSON.parse(sessionStorage.getItem('eventrunner.ticket-checkout.owner-a')).orderId).toBe(ORDER.orderId);
  });
  it('ends the recovery of a checkout that gets no answer after 20 seconds, and offers it again', async () => {
    const pending = { ...ORDER, status: 'pending', paymentStatus: 'pending', tickets: [], checkoutUrl: null, canRecoverCheckout: true };
    ticketingRequest.mockImplementation((name, { signal } = {}) => name !== 'ticketingCheckout' ? Promise.resolve(pending)
      : new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => reject(signal.reason)); }));
    render(surface());
    const recover = await screen.findByRole('button', { name: 'Recover existing checkout' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(recover);
      expect(screen.getByRole('button', { name: 'Recovering checkout…' })).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(screen.getByText('We could not reach ticketing. Check your connection and try again.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Recover existing checkout' })).toHaveAttribute('aria-disabled', 'false');
    } finally {
      vi.useRealTimers();
    }
  });
  it('offers a return after a same-tab checkout status read finds no order and storage is empty', async () => {
    const requestId = 'request-synthetic';
    ticketingRequest.mockRejectedValue(Object.assign(new Error('Order not found.'), { status: 404 }));
    render(
      <MemoryRouter initialEntries={[{
        pathname: '/tickets/status',
        search: `?requestId=${requestId}`,
        state: { checkoutRequestId: requestId, checkoutUid: state.auth.user.uid },
      }]}>
        <TicketStatus />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: 'Return to ticket selection' })).toBeVisible();
    expect(ticketingRequest.mock.calls.map(([name, { query }]) => [name, query]))
      .toEqual([['ticketingOrderStatus', { requestId }]]);
  });
});

describe('recipient ticket page', () => {
  beforeEach(() => {
    state.event.historicalDemo = false;
    state.auth = { user: { uid: 'recipient', email: 'attendee@example.test', emailVerified: true }, loading: false };
    ticketingRequest.mockReset();
  });
  it('signs a recipient in without requesting purchaser order details', () => {
    state.auth.user = null;
    render(<MemoryRouter><MyTickets /></MemoryRouter>);
    expect(screen.getByText('Inline verified sign-in')).toBeInTheDocument();
    expect(ticketingRequest).not.toHaveBeenCalled();
  });
  it('prints the recipient’s ticket while keeping purchaser amounts off the page', async () => {
    ticketingRequest.mockResolvedValue({ tickets: [{ ...TICKET, claimedByMe: true }] });
    render(<MemoryRouter><MyTickets /></MemoryRouter>);
    await screen.findByText(TICKET.externalId);
    expect(screen.getByText('Claimed by your account.')).toBeInTheDocument();
    expect(screen.queryByText('Original total')).not.toBeInTheDocument();
    expect(screen.queryByText('$25.00')).not.toBeInTheDocument();
    expect(ticketingRequest).toHaveBeenCalledWith('ticketingMyTickets', expect.objectContaining({ user: state.auth.user, body: {} }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh tickets' }));
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledTimes(2));
  });
  it('shows the tickets this tab read earlier, with their time, when a new read gets no answer', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 4, 13, 8, 40).getTime());
    let fail;
    ticketingRequest.mockReturnValueOnce(new Promise(() => {}));
    const { unmount } = render(<MemoryRouter><MyTickets /></MemoryRouter>);
    // The early read can end while the page waits for its own.
    act(() => { saveTickets(state.auth.user.uid, { tickets: [{ ...TICKET, claimedByMe: true }], nextCursor: null }); });
    expect(screen.getByText(TICKET.externalId)).toBeInTheDocument();
    clock.mockRestore();
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Saved at May 13, 8:40 AM.')).toBeInTheDocument();
    // A read that never ends leaves Refresh ready.
    ticketingRequest.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh tickets' }));
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledTimes(2));
    await act(async () => fail(Object.assign(new Error('We could not reach ticketing.'), { code: 'network' })));
    expect(screen.getByRole('alert')).toHaveTextContent('Saved at May 13, 8:40 AM. No connection.');
    expect(screen.queryByText('We could not reach ticketing.')).toBeNull();
    unmount();

    // Any other answer is said in full, and another account sees nothing of them.
    ticketingRequest.mockRejectedValueOnce(Object.assign(new Error('Sign in again.'), { code: 'unauthenticated' }));
    const second = render(<MemoryRouter><MyTickets /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign in again.');
    second.unmount();
    state.auth.user = { uid: 'owner-b', email: 'b@example.test', emailVerified: true };
    ticketingRequest.mockReturnValueOnce(new Promise(() => {}));
    render(<MemoryRouter><MyTickets /></MemoryRouter>);
    expect(screen.queryByText(TICKET.externalId)).toBeNull();
    saveTickets('', { tickets: [] });
  });
  it('appends the next claimed-ticket page without requesting purchaser financial details', async () => {
    ticketingRequest.mockResolvedValueOnce({ tickets: [{ ...TICKET, claimedByMe: true }], nextCursor: TICKET.externalId });
    ticketingRequest.mockResolvedValueOnce({ tickets: [{ ...TICKET, externalId: 'opaque-ticket-next', claimedByMe: true }], nextCursor: null });
    render(<MemoryRouter><MyTickets /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more tickets' }));
    await screen.findByText('opaque-ticket-next');
    expect(screen.getByText(TICKET.externalId)).toBeInTheDocument();
    expect(ticketingRequest).toHaveBeenLastCalledWith('ticketingMyTickets', expect.objectContaining({ body: { cursor: TICKET.externalId } }));
    expect(screen.queryByRole('button', { name: 'Load more tickets' })).not.toBeInTheDocument();
  });
});
