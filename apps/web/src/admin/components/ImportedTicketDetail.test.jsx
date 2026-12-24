import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ImportedTicketDetail from './ImportedTicketDetail.jsx';

const TICKET = { externalId: 'SHEET-7', id: 'SHEET-7', imported: true, ticketClass: 'Member', firstName: 'Ida', lastName: '', email: 'ida@example.test', status: 'valid', claimedByUid: null, checkedInAt: null, createdAt: '2026-01-01T12:00:00Z' };
const DETAIL = { confirmationVersion: 'v1', ticket: TICKET, audit: [] };
const call = vi.fn();
const onChanged = vi.fn();
const open = (props) => render(<ImportedTicketDetail call={call} ticketId="SHEET-7" isOperator={false} timezone="UTC" onChanged={onChanged} onClose={vi.fn()} {...props} />);
const button = (name) => screen.queryByRole('button', { name });
const giveReason = () => fireEvent.change(screen.getByLabelText('Reason for this action'), { target: { value: 'Sold on.' } });
const refusal = (code, message) => Object.assign(new Error(message), { status: 409, code });

beforeEach(() => { call.mockReset(); onChanged.mockReset(); call.mockResolvedValue(DETAIL); });

describe('ImportedTicketDetail', () => {
  it('cancels the ticket that staff reviewed, with a reason, and shows the audit line', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel ticket' }));
    const dialog = within(screen.getByRole('dialog'));
    dialog.getByText(/This ticket will lose admission/);
    dialog.getByText(/sends no email about it and refunds no money/);
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel this ticket' }));
    expect(call).toHaveBeenCalledTimes(1);

    call.mockResolvedValue({ confirmationVersion: 'v2', ticket: { ...TICKET, status: 'cancelled' }, audit: [{ id: 'a1', action: 'ticketing.tickets-cancelled', at: '2026-01-02T12:00:00Z', actorEmail: 'staff@example.test', reason: 'Sold on.', ticketIds: ['SHEET-7'] }] });
    giveReason();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel this ticket' }));
    expect(await screen.findByText('Ticket cancelled. Check-in now refuses it.')).toBeInTheDocument();
    expect(call).toHaveBeenLastCalledWith('ticketingCommerceAdmin', { action: 'cancelImportedTicket', ticketId: 'SHEET-7', reason: 'Sold on.', confirmed: true, expectedVersion: 'v1' });
    expect(screen.getByText('Tickets canceled')).toBeInTheDocument();
    expect(button('Cancel ticket')).toBeNull();
    expect(screen.getByRole('heading', { name: 'SHEET-7' })).toHaveFocus();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('shows the ticket as it is now when it changed after staff opened it', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel ticket' }));
    giveReason();
    call.mockRejectedValueOnce(refusal('stale-confirmation', 'This record changed.')).mockResolvedValue({ ...DETAIL, ticket: { ...TICKET, email: 'new@example.test' } });
    fireEvent.click(button('Cancel this ticket'));
    expect(await screen.findByText(/it was not cancelled/)).toBeInTheDocument();
    expect(await screen.findByText('new@example.test')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('corrects the holder, and lets a name that the file left out stay empty', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Correct attendee' }));
    fireEvent.change(screen.getByLabelText('Corrected attendee email'), { target: { value: 'new@example.test' } });
    giveReason();
    fireEvent.click(button('Save attendee correction'));
    expect(await screen.findByText('Attendee details corrected.')).toBeInTheDocument();
    expect(call).toHaveBeenLastCalledWith('ticketingCommerceAdmin', {
      action: 'updateAttendee', ticketId: 'SHEET-7', firstName: 'Ida', lastName: '', email: 'new@example.test', reason: 'Sold on.',
      expected: { email: 'ida@example.test', firstName: 'Ida', lastName: '' },
    });
  });

  it('shows the other version when someone else corrected the ticket first', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Correct attendee' }));
    fireEvent.change(screen.getByLabelText('Corrected first name'), { target: { value: 'Ada' } });
    giveReason();
    call.mockRejectedValueOnce(Object.assign(refusal('edit-conflict', 'Someone else changed this.'), { conflict: { fields: ['firstName'] } }))
      .mockResolvedValue({ ...DETAIL, ticket: { ...TICKET, firstName: 'Eda' } });
    fireEvent.click(button('Save attendee correction'));
    expect(await screen.findByText(/Someone else changed this/)).toBeInTheDocument();
    expect(await screen.findByText(/Eda/, { selector: 'dialog *' })).toBeInTheDocument();
    expect(screen.getByLabelText('Corrected first name')).toHaveValue('Ada');
  });

  it('leaves a checked-in ticket to an operator', async () => {
    call.mockResolvedValue({ ...DETAIL, ticket: { ...TICKET, checkedInAt: '2026-01-02T10:00:00Z' } });
    const { unmount } = open();
    expect(await screen.findByText('An operator must cancel a checked-in ticket.')).toBeInTheDocument();
    expect(button('Cancel ticket')).toBeNull();
    unmount();
    open({ isOperator: true });
    await waitFor(() => expect(button('Cancel ticket')).toBeInTheDocument());
  });
});
