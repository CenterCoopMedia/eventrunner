import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import StripeTicketList from './StripeTicketList.jsx';
import { LATE_AFTER } from '../../components/BusyLabel.jsx';

describe('StripeTicketList order filters', () => {
  it('names each order and ticket action even when the buyer and order repeat', async () => {
    const onOpenOrder = vi.fn();
    const call = vi.fn(async (_name, { action }) => action === 'orders' ? {
      orders: ['ord-1', 'ord-2'].map((id) => ({ id, purchaserEmail: 'buyer@example.org' })),
    } : {
      tickets: ['seat-1', 'seat-2'].map((id) => ({ id, orderId: 'ord-1', email: 'buyer@example.org', status: 'valid', claimedByUid: 'holder' })),
    });
    render(<>
      <StripeTicketList call={call} kind="orders" catalog={null} timezone="UTC" refreshToken={0} onOpenOrder={onOpenOrder} />
      <StripeTicketList call={call} kind="tickets" catalog={null} timezone="UTC" refreshToken={0} onOpenOrder={onOpenOrder} />
    </>);
    for (const name of [
      'View order ord-1 for buyer@example.org', 'View order ord-2 for buyer@example.org',
      'View order for ticket seat-1', 'View order for ticket seat-2',
    ]) fireEvent.click(await screen.findByRole('button', { name }));
    expect(screen.getAllByRole('button', { name: /^View order / })).toHaveLength(4);
    expect(onOpenOrder.mock.calls).toEqual([['ord-1'], ['ord-2'], ['ord-1'], ['ord-1']]);
  });

  it('says when the buyer of an order was deleted', async () => {
    const call = vi.fn(async () => ({ orders: [{ id: 'ord-1', purchaserEmail: '', namesDeletedAt: '2028-03-12T05:00:00.000Z' }] }));
    render(<StripeTicketList call={call} kind="orders" catalog={null} timezone="UTC" refreshToken={0} onOpenOrder={vi.fn()} />);
    expect(await screen.findByText('Deleted on Mar 12, 2028')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View order ord-1 for a deleted purchaser' })).toBeInTheDocument();
  });

  it('finds the orders that need organizer attention by order state', async () => {
    const call = vi.fn(async () => ({ orders: [], nextCursor: null }));
    render(<StripeTicketList call={call} kind="orders" catalog={null} timezone="UTC" refreshToken={0} onOpenOrder={vi.fn()} />);
    await waitFor(() => expect(call).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Order state'), { target: { value: 'exception' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(call).toHaveBeenLastCalledWith('ticketingCommerceAdmin', { action: 'orders', limit: 25, status: 'exception', created: 'newest' }));
  });

  it('sorts orders on the server by creation time and keeps the sort across filters and pages', async () => {
    const call = vi.fn(async (_name, body) => ({ orders: [{ id: `ord-${body.created}-${body.cursor ? 2 : 1}`, purchaserEmail: 'buyer@example.org' }], nextCursor: body.cursor ? null : { createdAt: '2026-12-01T00:00:00.000Z', id: 'ord-1' } }));
    render(<StripeTicketList call={call} kind="orders" catalog={null} timezone="UTC" refreshToken={0} onOpenOrder={vi.fn()} />);
    const sort = await screen.findByRole('button', { name: 'Created' });
    expect(sort.closest('th')).toHaveAttribute('aria-sort', 'descending');
    expect(call).toHaveBeenLastCalledWith('ticketingCommerceAdmin', { action: 'orders', limit: 25, created: 'newest' });
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1 orders, newest first; more are available.');

    sort.focus();
    fireEvent.click(sort);
    // The table stays while the reordered page loads, so focus stays on the control.
    expect(sort).toBeInTheDocument();
    await waitFor(() => expect(sort.closest('th')).toHaveAttribute('aria-sort', 'ascending'));
    expect(sort).toHaveFocus();
    await screen.findByRole('button', { name: 'View order ord-oldest-1 for buyer@example.org' });
    expect(call).toHaveBeenLastCalledWith('ticketingCommerceAdmin', { action: 'orders', limit: 25, created: 'oldest' });

    fireEvent.change(screen.getByLabelText('Refund state'), { target: { value: 'partial' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(call).toHaveBeenLastCalledWith('ticketingCommerceAdmin', { action: 'orders', limit: 25, refundStatus: 'partial', created: 'oldest' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Load more orders' }));
    await screen.findByRole('button', { name: 'View order ord-oldest-2 for buyer@example.org' });
    expect(call).toHaveBeenLastCalledWith('ticketingCommerceAdmin', {
      action: 'orders', limit: 25, refundStatus: 'partial', created: 'oldest', cursor: { createdAt: '2026-12-01T00:00:00.000Z', id: 'ord-1' },
    });
  });

  it('drops the kept rows and their cursor when a new sort fails', async () => {
    const call = vi.fn()
      .mockResolvedValueOnce({ orders: [{ id: 'ord-newest', purchaserEmail: 'buyer@example.org' }], nextCursor: { createdAt: '2026-12-01T00:00:00.000Z', id: 'ord-newest' } })
      .mockRejectedValueOnce(new Error('Network unavailable'));
    render(<StripeTicketList call={call} kind="orders" catalog={null} timezone="UTC" refreshToken={0} onOpenOrder={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Created' }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'View order ord-newest for buyer@example.org' })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Load more orders' })).not.toBeInTheDocument();
  });

  it('retries a stalled orders read without letting the old response replace it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      let reply;
      const call = vi.fn()
        .mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }))
        .mockResolvedValueOnce({ orders: [{ id: 'ord-new', purchaserEmail: 'current@example.org' }] });
      render(<StripeTicketList call={call} kind="orders" catalog={null} timezone="UTC" refreshToken={0} onOpenOrder={vi.fn()} />);
      expect(screen.getByText('Loading orders…')).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(LATE_AFTER));
      const retry = screen.getByRole('button', { name: 'Try again' });
      await act(async () => fireEvent.click(retry));
      expect(screen.getByText('current@example.org')).toBeVisible();
      expect(call.mock.calls).toEqual(Array(2).fill(['ticketingCommerceAdmin', { action: 'orders', limit: 25, created: 'newest' }]));

      await act(async () => reply({ orders: [{ id: 'ord-old', purchaserEmail: 'stale@example.org' }] }));
      expect(screen.getByText('current@example.org')).toBeVisible();
      expect(screen.queryByText('stale@example.org')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('StripeTicketList create account from ticket', () => {
  const ROWS = [
    { id: 'ord-1_0_0', externalId: 'ord-1_0_0', orderId: 'ord-1', email: 'ada@example.com', status: 'valid', claimedByUid: null },
    { id: 'ord-1_0_1', externalId: 'ord-1_0_1', orderId: 'ord-1', email: 'bo@example.com', status: 'valid', claimedByUid: 'uid-bo' },
    { id: 'ord-2_0_0', externalId: 'ord-2_0_0', orderId: 'ord-2', email: 'cy@example.com', status: 'cancelled', claimedByUid: null },
  ];

  it('offers the action on an unclaimed valid ticket and marks the row claimed after success', async () => {
    const call = vi.fn(async (name) => {
      if (name === 'createUserFromTicket') return { ok: true, uid: 'new-1', created: true, registrationStatus: 'ticketed' };
      return { tickets: ROWS, nextCursor: null };
    });
    render(<StripeTicketList call={call} kind="tickets" catalog={null} timezone="UTC" refreshToken={0} onOpenOrder={vi.fn()} />);
    const actions = await screen.findAllByRole('button', { name: /^Create account for / });
    expect(actions).toHaveLength(1);

    fireEvent.click(actions[0]);
    const dialog = screen.getByRole('dialog', { name: 'Create an account from this ticket?' });
    expect(dialog).toHaveTextContent('ada@example.com');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account and claim ticket' }));

    expect(await screen.findByText('Account created for ada@example.com. The ticket is claimed.')).toBeInTheDocument();
    expect(call).toHaveBeenCalledWith('createUserFromTicket', { externalId: 'ord-1_0_0' });
    expect(screen.queryByRole('button', { name: /^Create account for / })).not.toBeInTheDocument();
    const row = screen.getByText('ada@example.com').closest('tr');
    expect(within(row).getByText('Claimed')).toBeInTheDocument();
  });
});

describe('StripeTicketList imported tickets', () => {
  it('says that a ticket was imported, and opens the ticket instead of an order', async () => {
    const onOpenTicket = vi.fn();
    const row = { email: 'a@example.test', ticketClass: 'General', status: 'valid', addOns: [] };
    const call = vi.fn().mockResolvedValue({ tickets: [
      { ...row, externalId: 'SHEET-7', orderId: 'SHEET-7', imported: true }, { ...row, externalId: 'sold-1', orderId: 'order-1', imported: false },
    ], nextCursor: null });
    render(<StripeTicketList call={call} kind="tickets" catalog={null} timezone="UTC" refreshToken={0} onOpenOrder={vi.fn()} onOpenTicket={onOpenTicket} />);
    expect(await screen.findByRole('cell', { name: /^Imported/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View imported ticket SHEET-7' }));
    expect(onOpenTicket).toHaveBeenCalledWith('SHEET-7');
    expect(screen.getAllByRole('button', { name: /^View order for ticket/ })).toHaveLength(1);
  });
});

describe('StripeTicketList check-in column', () => {
  it('names every day the attendee came, for new and old records', async () => {
    const row = { orderId: 'order-1', email: 'a@example.test', ticketClass: 'General', status: 'valid', addOns: [] };
    const call = vi.fn().mockResolvedValue({ tickets: [
      { ...row, externalId: 'both-days', arrivals: ['2027-05-13T13:00:00Z', '2027-05-15T03:30:00Z'], checkedInAt: '2027-05-15T03:30:00Z' },
      { ...row, externalId: 'old-record', checkedInAt: '2027-05-13T13:00:00Z' },
      { ...row, externalId: 'never', arrivals: [], checkedInAt: null },
    ], nextCursor: null });
    render(<StripeTicketList call={call} kind="tickets" catalog={null} timezone="America/New_York" refreshToken={0} onOpenOrder={vi.fn()} />);
    expect(await screen.findByText('May 13, May 14')).toBeInTheDocument();
    expect(screen.getByText('May 13')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Not checked in' })).toBeInTheDocument();
  });
});
