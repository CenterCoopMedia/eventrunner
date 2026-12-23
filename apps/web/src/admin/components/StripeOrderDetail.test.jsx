import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import StripeOrderDetail from './StripeOrderDetail.jsx';

const DETAIL = {
  order: { id: 'order-1', purchaserEmail: 'purchaser@example.test', paymentStatus: 'succeeded',
    refundStatus: 'none', totalAmount: 2500, currency: 'usd', createdAt: '2026-01-01T12:00:00Z' },
  tickets: [], audit: [],
};

async function setup(outcomes) {
  const resend = vi.fn();
  for (const outcome of outcomes) {
    if (outcome instanceof Error) resend.mockRejectedValueOnce(outcome);
    else resend.mockResolvedValueOnce(outcome);
  }
  // The server's resend round: each resend from a view that saw N rounds is round N + 1.
  let rounds = 0;
  const call = vi.fn(async (_name, body) => {
    if (body.action !== 'resend') return { ...DETAIL, order: { ...DETAIL.order, id: body.orderId, confirmationResends: rounds } };
    rounds = Math.max(rounds, body.resendsSeen + 1);
    return resend(body);
  });
  const props = { call, orderId: 'order-1', isOperator: true, timezone: 'UTC', onChanged: vi.fn(), onClose: vi.fn() };
  const view = render(<StripeOrderDetail {...props} />);
  await screen.findByRole('button', { name: 'Resend ticket confirmation' });
  return { resend, props, ...view };
}

function clickResend() { fireEvent.click(screen.getByRole('button', { name: 'Resend ticket confirmation' })); }
function requestIds(resend) { return resend.mock.calls.map(([body]) => body.resendsSeen); }

const UNUSED_TICKET = { externalId: 'seat-unused', firstName: 'Unused', lastName: 'Attendee', email: 'unused@example.test', status: 'valid', checkedInAt: null };
const USED_TICKET = { ...UNUSED_TICKET, externalId: 'seat-used', firstName: 'Used', email: 'used@example.test', checkedInAt: '2026-01-02T10:00:00Z' };

async function cancellationSetup({ isOperator = false, initialTickets = [UNUSED_TICKET, USED_TICKET], latestTickets = initialTickets, lookupError } = {}) {
  let reads = 0;
  const call = vi.fn(async (_name, body) => {
    if (body.action === 'order') {
      reads += 1;
      if (reads > 1 && lookupError) throw lookupError;
      return { ...DETAIL, tickets: reads === 1 ? initialTickets : latestTickets };
    }
    if (body.action === 'cancelTickets') return { ...DETAIL, tickets: latestTickets };
    throw new Error(`Unexpected action: ${body.action}`);
  });
  const props = { call, orderId: 'order-1', isOperator, timezone: 'UTC', onChanged: vi.fn(), onClose: vi.fn() };
  const view = render(<StripeOrderDetail {...props} />);
  await screen.findByRole('checkbox', { name: /Select Unused Attendee/ });
  return { call, props, ...view };
}

function reviewCancellation() { fireEvent.click(screen.getByRole('button', { name: 'Review ticket cancellation' })); }
function confirmCancellation() {
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Reason for this action'), { target: { value: 'Attendee cannot attend.' } });
  fireEvent.click(within(dialog).getByRole('button', { name: /Cancel \d+ admission tickets/ }));
}

describe('staff cancellation authority', () => {
  it('disables checked-in ticket selection for staff while allowing unused tickets from the same order', async () => {
    const { call } = await cancellationSetup();
    const used = screen.getByRole('checkbox', { name: /Select Used Attendee/ });
    expect(used).toBeDisabled();
    expect(used).toHaveAccessibleDescription('An operator must cancel a checked-in ticket.');
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Unused Attendee/ }));
    reviewCancellation();
    await screen.findByRole('dialog');
    confirmCancellation();
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'cancelTickets', ticketIds: ['seat-unused'], confirmed: true })));
  });

  it('refreshes a mixed staff selection before review and excludes a newly checked-in ticket', async () => {
    const { call } = await cancellationSetup({ initialTickets: [UNUSED_TICKET, { ...USED_TICKET, checkedInAt: null }] });
    // The latest lookup must differ from the originally displayed snapshot.
    call.mockImplementationOnce(async () => ({ ...DETAIL, tickets: [UNUSED_TICKET, USED_TICKET] }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Unused Attendee/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Used Attendee/ }));
    reviewCancellation();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Unused Attendee')).toBeInTheDocument();
    expect(within(dialog).queryByText('Used Attendee')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Checked-in or unavailable tickets were removed from the selection/)).toBeInTheDocument();
    confirmCancellation();
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'cancelTickets', ticketIds: ['seat-unused'] })));
  });

  it('blocks staff review when the entire stale selection is now checked in', async () => {
    const { call } = await cancellationSetup({ initialTickets: [UNUSED_TICKET], latestTickets: [{ ...UNUSED_TICKET, checkedInAt: USED_TICKET.checkedInAt }] });
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Unused Attendee/ }));
    reviewCancellation();
    await screen.findByText(/An operator must review their cancellation/);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Select Unused Attendee/ })).toBeDisabled();
    expect(call.mock.calls.some(([, body]) => body.action === 'cancelTickets')).toBe(false);
  });

  it('keeps staff selection available to retry when the current order cannot be checked', async () => {
    const { call } = await cancellationSetup({ lookupError: new Error('Current ticket state is unavailable.') });
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Unused Attendee/ }));
    reviewCancellation();
    await screen.findByText('Current ticket state is unavailable.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Select Unused Attendee/ })).toBeChecked();
    expect(call.mock.calls.some(([, body]) => body.action === 'cancelTickets')).toBe(false);
  });

  it('lets operators explicitly confirm cancellation of checked-in tickets in a mixed selection', async () => {
    const { call } = await cancellationSetup({ isOperator: true });
    const used = screen.getByRole('checkbox', { name: /Select Used Attendee/ });
    expect(used).toBeEnabled();
    fireEvent.click(used);
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Unused Attendee/ }));
    reviewCancellation();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/already checked in/)).toBeInTheDocument();
    expect(call.mock.calls.some(([, body]) => body.action === 'cancelTickets')).toBe(false);
    confirmCancellation();
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'cancelTickets', ticketIds: ['seat-used', 'seat-unused'], confirmed: true })));
  });

  it('rechecks operator authority at confirmation if the role changes during review', async () => {
    const { call, props, rerender } = await cancellationSetup({ isOperator: true });
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Used Attendee/ }));
    reviewCancellation();
    await screen.findByRole('dialog');
    rerender(<StripeOrderDetail {...props} isOperator={false} />);
    confirmCancellation();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(/Review the current tickets before cancelling/)).toBeInTheDocument();
    expect(call.mock.calls.some(([, body]) => body.action === 'cancelTickets')).toBe(false);
  });
});

describe('order confirmation resend outcomes', () => {
  it('reports the sent count and uses a new request for a later deliberate resend after completion', async () => {
    const { resend } = await setup([{ sent: 2, failed: 0, alreadySent: false }, { sent: 2, failed: 0, alreadySent: false }]);
    clickResend();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resend ticket confirmation' })).toHaveAttribute('aria-busy', 'false'));
    clickResend();
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(2));
    const ids = requestIds(resend);
    expect(ids[0]).toBe(0);
    expect(ids[1]).not.toBe(ids[0]);
    expect(resend.mock.calls.every(([body]) => body.orderId === 'order-1')).toBe(true);
    expect(screen.getByText('2 confirmation messages sent. Stripe’s payment receipt is separate.')).toBeInTheDocument();
  });

  it('ignores a second press while the same send is in flight', async () => {
    const { resend } = await setup([]);
    let finish;
    resend.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    clickResend();
    const button = screen.getByRole('button', { name: 'Resend ticket confirmation' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    clickResend();
    expect(resend).toHaveBeenCalledTimes(1);
    await act(async () => finish({ sent: 1, failed: 0, alreadySent: false }));
    expect(screen.getByText('1 confirmation message sent. Stripe’s payment receipt is separate.')).toBeInTheDocument();
  });

  it.each([
    [0, 2, '0 confirmation messages sent. 2 messages failed or could not be confirmed.'],
    [1, 1, '1 confirmation message sent. 1 message failed or could not be confirmed.'],
  ])('retains the request after sent=%i, failed=%i, including an already-recorded replay', async (sent, failed, message) => {
    // emailCore claims each recipient before delivery. A failed recipient's
    // once key also returns skipped on retry, so alreadySent is not evidence
    // that the earlier failed delivery succeeded.
    const { resend } = await setup([
      { sent, failed, alreadySent: false },
      { sent: 0, failed: 0, alreadySent: true },
      { sent: 0, failed: 0, alreadySent: true },
    ]);
    clickResend();
    await screen.findByText(`${message} Retrying keeps this request. Review the email log before another send.`);
    expect(screen.queryByText(/Transactional ticket confirmation sent/)).not.toBeInTheDocument();
    clickResend();
    await screen.findByText(/This request is already recorded\. No messages were sent again\./);
    expect(screen.getByText(/Delivery is still unconfirmed/)).toBeInTheDocument();
    clickResend();
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(3));
    expect(new Set(requestIds(resend)).size).toBe(1);
  });

  it('retains the request after a lost response and does not turn an already-recorded retry into success', async () => {
    const { resend } = await setup([
      new Error('The network response was lost.'),
      { sent: 0, failed: 0, alreadySent: true },
      { sent: 0, failed: 0, alreadySent: true },
    ]);
    clickResend();
    await screen.findByText(/The network response was lost/);
    expect(screen.getByText(/Delivery is unconfirmed\. Retrying keeps this request/)).toBeInTheDocument();
    clickResend();
    await screen.findByText(/This request is already recorded/);
    expect(screen.getByText(/Delivery is still unconfirmed/)).toBeInTheDocument();
    clickResend();
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(3));
    expect(new Set(requestIds(resend)).size).toBe(1);
  });

  it('completes a round once another request finishes its pending sends, so the next press starts a new round', async () => {
    const { resend } = await setup([
      { sent: 0, failed: 0, pending: 1, alreadySent: false },
      { sent: 0, failed: 0, pending: 0, alreadySent: true },
      { sent: 1, failed: 0, alreadySent: false },
    ]);
    clickResend();
    await screen.findByText(/1 message is not confirmed yet/);
    clickResend();
    await screen.findByText('Another request finished sending these confirmations. Stripe’s payment receipt is separate.');
    clickResend();
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(3));
    // The retry kept the round; the press after it completed moved on.
    expect(requestIds(resend)[1]).toBe(requestIds(resend)[0]);
    expect(requestIds(resend)[2]).toBe(requestIds(resend)[0] + 1);
  });

  it('keeps a round unconfirmed when a send failed before another request reported nothing pending', async () => {
    await setup([
      { sent: 0, failed: 1, alreadySent: false },
      { sent: 0, failed: 0, pending: 1, alreadySent: false },
      { sent: 0, failed: 0, pending: 0, alreadySent: true },
    ]);
    clickResend();
    await screen.findByText(/1 message failed or could not be confirmed/);
    clickResend();
    await screen.findByText(/1 message is not confirmed yet/);
    clickResend();
    await screen.findByText(/This request is already recorded. No messages were sent again. Delivery is still unconfirmed/);
  });

  it('does not assume a positive retry count confirms recipients skipped after an earlier partial failure', async () => {
    const { resend } = await setup([
      { sent: 1, failed: 1, alreadySent: false },
      { sent: 1, failed: 0, alreadySent: false },
      { sent: 0, failed: 0, alreadySent: true },
    ]);
    clickResend();
    await screen.findByText(/1 message failed or could not be confirmed/);
    clickResend();
    await screen.findByText(/1 confirmation message sent\. Earlier delivery results are still unconfirmed/);
    clickResend();
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(3));
    expect(new Set(requestIds(resend)).size).toBe(1);
  });

  it.each([
    ['not-confirmed', 'The order’s payment is not confirmed.'],
    ['no-valid-tickets', 'This order has no valid admission tickets.'],
    ['read-only-demo', 'This historical demo is read-only.'],
  ])('explains skipped %s and preserves the request until a later clean send completes', async (skipped, explanation) => {
    const { resend } = await setup([
      { sent: 0, alreadySent: false, skipped },
      { sent: 1, failed: 0, alreadySent: false },
      { sent: 1, failed: 0, alreadySent: false },
    ]);
    clickResend();
    await screen.findByText(`No confirmation messages were sent. ${explanation} Retrying keeps this request.`);
    expect(screen.queryByText(/Transactional ticket confirmation sent/)).not.toBeInTheDocument();
    clickResend();
    await screen.findByText('1 confirmation message sent. Stripe’s payment receipt is separate.');
    expect(requestIds(resend)[1]).toBe(requestIds(resend)[0]);
    clickResend();
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(3));
    expect(requestIds(resend)[2]).not.toBe(requestIds(resend)[1]);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('Network error'))],
    ['never answers', () => new Promise(() => {})],
  ])('starts a new round after a completed send even when the order read that follows %s', async (_label, laterRead) => {
    const resend = vi.fn().mockResolvedValue({ sent: 1, failed: 0, alreadySent: false });
    let reads = 0;
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'resend') return resend(body);
      reads += 1;
      return reads === 1 ? { ...DETAIL, order: { ...DETAIL.order, confirmationResends: 0 } } : laterRead();
    });
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    await screen.findByRole('button', { name: 'Resend ticket confirmation' });
    clickResend();
    await screen.findByText('1 confirmation message sent. Stripe’s payment receipt is separate.');
    clickResend();
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(2));
    expect(requestIds(resend)).toEqual([0, 1]);
  });

  it('adopts a later round shown by the order after a completed send', async () => {
    const resend = vi.fn().mockResolvedValue({ sent: 1, failed: 0, alreadySent: false });
    let reads = 0;
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'resend') return resend(body);
      reads += 1;
      // Another staff member sent two more rounds meanwhile.
      return { ...DETAIL, order: { ...DETAIL.order, confirmationResends: reads === 1 ? 0 : 3 } };
    });
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    await screen.findByRole('button', { name: 'Resend ticket confirmation' });
    clickResend();
    await screen.findByText('1 confirmation message sent. Stripe’s payment receipt is separate.');
    await waitFor(() => expect(reads).toBe(2));
    clickResend();
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(2));
    expect(requestIds(resend)).toEqual([0, 3]);
  });

  it('keeps an already-recorded response without prior completion under review', async () => {
    const { resend } = await setup([{ sent: 0, failed: 0, alreadySent: true }, { sent: 0, failed: 0, alreadySent: true }]);
    clickResend();
    await screen.findByText(/Delivery is still unconfirmed/);
    clickResend();
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(2));
    expect(new Set(requestIds(resend)).size).toBe(1);
  });

  it.each([
    [{ sent: 0, failed: 0, alreadySent: false }, /No confirmation messages were sent\. Review the order’s recipients/],
    [{}, /The confirmation response did not confirm delivery/],
  ])('keeps an empty or unrecognized outcome from reporting success', async (outcome, message) => {
    const { resend } = await setup([outcome, outcome]);
    clickResend();
    await screen.findByText(message);
    clickResend();
    await waitFor(() => expect(resend).toHaveBeenCalledTimes(2));
    expect(new Set(requestIds(resend)).size).toBe(1);
  });

  it('scopes a retained request to its order when the selected order changes', async () => {
    const { resend, props, rerender } = await setup([{ sent: 0, failed: 1, alreadySent: false }, { sent: 1, failed: 0, alreadySent: false }]);
    clickResend();
    await screen.findByText(/1 message failed or could not be confirmed/);
    rerender(<StripeOrderDetail {...props} orderId="order-2" />);
    await screen.findByRole('heading', { name: 'purchaser@example.test' });
    clickResend();
    await screen.findByText('1 confirmation message sent. Stripe’s payment receipt is separate.');
    expect(resend.mock.calls[0][0].orderId).toBe('order-1');
    expect(resend.mock.calls[1][0].orderId).toBe('order-2');
    expect(requestIds(resend)[1]).not.toBe(requestIds(resend)[0]);
  });
});

describe('promo code on an order', () => {
  it('shows the code and the discount; an order with no code shows neither', async () => {
    const promo = { code: 'EARLY', kind: 'percent', value: 20, discountedSeats: 1, discountAmount: 625 };
    const call = vi.fn(async () => ({ ...DETAIL, order: { ...DETAIL.order, promo } }));
    const view = render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    const term = await screen.findByText('Promo code');
    expect(term.nextElementSibling).toHaveTextContent('EARLY: $6.25 off');
    view.unmount();
    await setup([]);
    expect(screen.queryByText('Promo code')).not.toBeInTheDocument();
  });
});

describe('StripeOrderDetail: audit trail', () => {
  it('names each entry by the action the server stores', async () => {
    const audit = ['tickets-cancelled', 'refund-allocated', 'checked-in', 'cancellation-notice-sent', 'cancellation-notice-needs-attention', 'unknown-thing'].map((action, index) => (
      { id: `audit-${index}`, action: `ticketing.${action}`, at: '2026-01-02T12:00:00Z', actorUid: 'staff', reason: null, ticketIds: [] }
    ));
    const call = vi.fn(async () => ({ ...DETAIL, audit }));
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText('Tickets canceled')).toBeInTheDocument();
    for (const label of ['Refund recorded', 'Attendee checked in', 'Cancellation email sent', 'Cancellation email needs attention', 'Order updated']) expect(screen.getByText(label)).toBeInTheDocument();
  });
});

describe('releasing the seats of an order that needs review', () => {
  const STUCK = { ...DETAIL.order, status: 'exception', paymentStatus: 'pending', inventoryState: 'held',
    reconciliationException: { code: 'checkout-outcome-unknown', message: 'Stripe did not answer.' } };

  async function stuckSetup({ isOperator = true } = {}) {
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'order') return { ...DETAIL, order: STUCK, confirmationVersion: 'v-shown' };
      if (body.action === 'releaseHold') return { ...DETAIL, order: { ...STUCK, inventoryState: 'released' } };
      throw new Error(`Unexpected action: ${body.action}`);
    });
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator={isOperator} timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    await screen.findByRole('button', { name: 'Resend ticket confirmation' });
    return call;
  }

  it('lets an operator release the held seats with a reason', async () => {
    const call = await stuckSetup();
    fireEvent.click(screen.getByRole('button', { name: 'Release the held seats' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Reason for this action'), { target: { value: 'Stripe has no session.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release the held seats' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', {
      action: 'releaseHold', orderId: 'order-1', reason: 'Stripe has no session.', confirmed: true,
      // The version of the order this view showed.
      expectedVersion: 'v-shown',
    }));
  });

  it('offers staff no release', async () => {
    await stuckSetup({ isOperator: false });
    expect(screen.queryByRole('button', { name: 'Release the held seats' })).not.toBeInTheDocument();
  });
});

describe('ticket add-ons', () => {
  it('cancels a selected add-on while its ticket keeps admission', async () => {
    const ticket = { ...UNUSED_TICKET, addOns: [{ id: 'reception', name: 'Evening reception', status: 'valid' }] };
    const other = { ...UNUSED_TICKET, externalId: 'seat-other', firstName: 'Other', addOns: [{ id: 'reception', name: 'Evening reception', status: 'refunded' }] };
    const { call } = await cancellationSetup({ isOperator: true, initialTickets: [ticket, other] });
    expect(screen.getByText('Evening reception (Refunded)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Evening reception' }));
    expect(screen.getByRole('status')).toHaveTextContent('1 add-ons selected');
    reviewCancellation();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('These add-ons will be removed. Their tickets keep admission.')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Reason for this action'), { target: { value: 'Reception cancelled on request.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel 1 add-ons' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({
      action: 'cancelTickets', ticketIds: [], addOns: [{ ticketId: 'seat-unused', addOnId: 'reception' }],
    })));
    expect(await screen.findByText('Selected add-ons cancelled. No money was refunded and no seats were restocked.')).toBeInTheDocument();
  });

  it('keeps a selected ticket\'s add-on in a refund that keeps every ticket valid', async () => {
    const ticket = { ...UNUSED_TICKET, addOns: [{ id: 'reception', name: 'Evening reception', status: 'valid' }] };
    const detail = { ...DETAIL, order: { ...DETAIL.order, refundStatus: 'partial' }, tickets: [ticket],
      refunds: [{ id: 're_1', amount: 1500, currency: 'usd', status: 'succeeded', createdAt: '2026-01-03T12:00:00Z' }] };
    const call = vi.fn(async () => detail);
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Evening reception' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Unused Attendee/ }));
    fireEvent.change(screen.getByLabelText('Refund to allocate'), { target: { value: 're_1' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep every ticket valid' }));
    expect(screen.getByRole('checkbox', { name: 'Evening reception' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Review refund allocation' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Reason for this action'), { target: { value: 'Reception refunded.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record refund with admission retained' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({
      action: 'allocateRefund', ticketIds: [], preserveAdmission: true, addOns: [{ ticketId: 'seat-unused', addOnId: 'reception' }],
    })));
  });

  it('allocates a later refund to an add-on that was already cancelled', async () => {
    const ticket = { ...UNUSED_TICKET, addOns: [{ id: 'reception', name: 'Evening reception', status: 'cancelled' }] };
    const detail = { ...DETAIL, order: { ...DETAIL.order, refundStatus: 'partial' }, tickets: [ticket],
      refunds: [{ id: 're_1', amount: 1500, currency: 'usd', status: 'succeeded', createdAt: '2026-01-03T12:00:00Z' }] };
    const call = vi.fn(async () => detail);
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Evening reception (Cancelled)' }));
    fireEvent.change(screen.getByLabelText('Refund to allocate'), { target: { value: 're_1' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep every ticket valid' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review refund allocation' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Reason for this action'), { target: { value: 'Reception refunded after cancellation.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record refund with admission retained' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({
      action: 'allocateRefund', refundId: 're_1', ticketIds: [], preserveAdmission: true,
      addOns: [{ ticketId: 'seat-unused', addOnId: 'reception' }],
    })));
  });
});

describe('attendee correction', () => {
  it('sends the attendee as opened and keeps the typing when someone else changed it', async () => {
    let ticket = UNUSED_TICKET;
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'order') return { ...DETAIL, tickets: [ticket] };
      throw Object.assign(new Error('Someone else changed this.'), { status: 409, code: 'edit-conflict', conflict: { fields: ['firstName'] } });
    });
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct attendee' }));
    ticket = { ...UNUSED_TICKET, firstName: 'Theirs' };
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Corrected first name'), { target: { value: 'Mine' } });
    fireEvent.change(within(dialog).getByLabelText('Reason for this action'), { target: { value: 'Typo.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save attendee correction' }));
    expect(await within(dialog).findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(call.mock.calls.find(([, body]) => body.action === 'updateAttendee')[1].expected)
      .toEqual({ email: 'unused@example.test', firstName: 'Unused', lastName: 'Attendee' });
    expect(within(dialog).getByLabelText('Corrected first name')).toHaveValue('Mine');
    await screen.findByText('Theirs Attendee');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(within(dialog).getByLabelText('Corrected first name')).toHaveValue('Theirs');
  });

  it('offers neither choice until the order is read again, and retries a failed read', async () => {
    let reads = 0;
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'order') {
        reads += 1;
        if (reads === 2) throw new Error('offline');
        return { ...DETAIL, tickets: [reads > 2 ? { ...UNUSED_TICKET, firstName: 'Theirs' } : UNUSED_TICKET] };
      }
      throw Object.assign(new Error('Someone else changed this.'), { status: 409, code: 'edit-conflict', conflict: { fields: ['firstName'] } });
    });
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct attendee' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Corrected first name'), { target: { value: 'Mine' } });
    fireEvent.change(within(dialog).getByLabelText('Reason for this action'), { target: { value: 'Typo.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save attendee correction' }));
    await within(dialog).findByText(/Their version could not be read/);
    expect(within(dialog).getByRole('button', { name: 'Discard mine and load theirs' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Discard mine and load theirs' })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(within(dialog).getByLabelText('Corrected first name')).toHaveValue('Theirs');
  });
});

describe('an email about the order that failed', () => {
  const HOLDER = { ...UNUSED_TICKET, externalId: 'seat-1', email: 'holder@example.test', status: 'cancelled' };
  const entry = (resend) => ({ id: 'row-1', action: `ticketing.cancellation-notice-${resend ? 'needs-attention' : 'sent'}`, at: '2026-01-02T10:00:00Z', reason: null, ticketIds: ['seat-1'], resend });
  const detail = (resend) => ({ ...DETAIL, confirmationVersion: 'v1', tickets: [HOLDER], audit: [entry(resend)] });

  it('is said at the top, and one press sends it again', async () => {
    const call = vi.fn(async (_name, body) => (body.action === 'resendNotice' ? { ...detail(null), outcome: 'sent' } : detail({ kind: 'cancellation', round: 0, mayHaveArrived: false })));
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText(/^An email about this order may not have arrived\./)).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send again to holder@example.test' });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(await screen.findByText('The email to holder@example.test was sent.')).toBeInTheDocument();
    const presses = call.mock.calls.map(([, body]) => body).filter(({ action }) => action === 'resendNotice');
    expect(presses).toEqual([{ action: 'resendNotice', orderId: 'order-1', noticeId: 'row-1', seenRound: 0, confirmed: false, expectedVersion: 'v1' }]);
    expect(screen.queryByText(/may not have arrived\. See the audit trail/)).toBeNull();
    expect(screen.getByText('Cancellation email sent')).toBeInTheDocument();
  });

  it('keeps the reason of a refused send on the screen while the order loads again', async () => {
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'resendNotice') throw new Error('This record changed after you reviewed it. Reload it and confirm again.');
      return detail({ kind: 'cancellation', round: 0, mayHaveArrived: false });
    });
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Send again to holder@example.test' }));
    await waitFor(() => expect(call.mock.calls.filter(([, body]) => body.action === 'order')).toHaveLength(2));
    await act(async () => {});
    expect(screen.getByText(/This record changed after you reviewed it/)).toBeInTheDocument();
  });

  it('asks first when it may have arrived, and "Do not send" sends nothing', async () => {
    const call = vi.fn(async () => detail({ kind: 'payment', round: 2, mayHaveArrived: true }));
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Send again to purchaser@example.test' }));
    expect(screen.getByText(/they can get it twice\.$/)).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Do not send' }));
    expect(screen.getByRole('button', { name: 'Send again to purchaser@example.test' })).toHaveFocus();
    expect(call).toHaveBeenCalledTimes(1);
  });
});

it('an order without names says when they went, and offers only what still works', async () => {
  const order = { ...DETAIL.order, purchaserEmail: '', namesDeletedAt: '2028-03-12T05:00:00.000Z' };
  const refunds = [{ id: 're_1', amount: 500, currency: 'usd', status: 'succeeded', createdAt: '2027-04-01T12:00:00Z' }];
  const call = vi.fn(async () => ({ ...DETAIL, order: { ...order, refunds }, stripeDashboardUrl: 'https://dashboard.stripe.com/acct_1/payments/pi_1' }));
  render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
  expect(await screen.findByText('Deleted on Mar 12, 2028')).toBeInTheDocument();
  expect(screen.getByText(/deleted the names, answers, and tickets of this order/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Open this payment in Stripe Dashboard/ })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Refund history' })).toBeInTheDocument();
  for (const name of [/Resend/, /Review ticket cancellation/, /Review refund allocation/]) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
});
