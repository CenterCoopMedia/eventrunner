import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import StripeTicketList from './StripeTicketList.jsx';
import StripeOrderDetail from './StripeOrderDetail.jsx';
import StripeCompPanel from './StripeCompPanel.jsx';
import StripeCheckInPanel from './StripeCheckInPanel.jsx';
import StripeCatalogPanel from './StripeCatalogPanel.jsx';
import StripePromoCodeEditor, { EMPTY_PROMO } from './StripePromoCodeEditor.jsx';
import { saveTextFile } from '../downloadFile.js';

vi.mock('../downloadFile.js', () => ({ saveTextFile: vi.fn() }));
// The camera itself has its own tests; here a code comes from it.
const camera = vi.hoisted(() => ({ see: null, busy: false }));
vi.mock('./DoorCamera.jsx', () => ({ default: ({ onCode, busy }) => { camera.see = onCode; camera.busy = busy; return null; } }));

const TYPE = { id: 'general', name: 'General admission', description: '', unitAmount: 2500, capacity: 100, active: true, visibility: 'public', minPerOrder: 1, maxPerOrder: 10, salesStartAt: null, salesEndAt: null };
const CATALOG = { schemaVersion: 1, revision: 1, published: true, salesPaused: true, currency: 'usd', capacity: 100, maxPerOrder: 10, refundPolicy: 'Contact the organizer.', taxTreatment: 'inclusive', commercialTermsConfirmed: true, salesStartAt: null, salesEndAt: null, ticketTypes: [TYPE] };
const TICKET = { externalId: 'opaque-seat-1', id: 'opaque-seat-1', orderId: 'order-1', ticketTypeId: 'general', ticketClass: 'General admission', firstName: 'Synthetic', lastName: 'Attendee', email: 'attendee@example.test', status: 'valid', claimedByUid: null, checkedInAt: null };
const ORDER = { id: 'order-1', orderId: 'order-1', purchaserEmail: 'purchaser@example.test', paymentStatus: 'succeeded', refundStatus: 'none', totalAmount: 2500, currency: 'usd', createdAt: '2026-01-01T12:00:00Z' };
const DETAIL = { order: ORDER, tickets: [TICKET], audit: [], stripeDashboardUrl: 'https://dashboard.stripe.com/acct_synthetic/test/payments/pi_synthetic' };
const call = vi.fn();

beforeEach(() => {
  localStorage.clear();
  call.mockReset();
  call.mockImplementation(async (_name, body) => {
    if (body.action === 'order') return DETAIL;
    if (body.action === 'orders') return { orders: [ORDER], nextCursor: null };
    if (body.action === 'tickets') return { tickets: [TICKET], nextCursor: null };
    return DETAIL;
  });
});

describe('organizer order management', () => {
  it('requires an action-time cancellation review with the order, selected ticket, money, and admission consequences', async () => {
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    await screen.findByRole('button', { name: 'Correct attendee' });
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Synthetic Attendee/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Review ticket cancellation' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/No refund payment is created/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Original payment: \$25\.00/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Sold seats will not be returned/)).toBeInTheDocument();
    expect(call.mock.calls.some(([, body]) => body.action === 'cancelTickets')).toBe(false);
    fireEvent.change(within(dialog).getByLabelText('Reason for this action'), { target: { value: 'Attendee cannot attend.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel 1 admission tickets' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', { action: 'cancelTickets', orderId: 'order-1', ticketIds: ['opaque-seat-1'], reason: 'Attendee cannot attend.', confirmed: true }));
  });
  it('locks email corrections on an already claimed ticket and does not expose ticket transfers', async () => {
    call.mockResolvedValue({ ...DETAIL, tickets: [{ ...TICKET, claimedByUid: 'holder' }] });
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct attendee' }));
    expect(screen.queryByLabelText('Corrected attendee email')).toBeNull();
    expect(screen.getByText('Email: attendee@example.test')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Transfer ticket/ })).not.toBeInTheDocument();
  });
  it('locks the email on an already checked-in unclaimed ticket', async () => {
    call.mockResolvedValue({ ...DETAIL, tickets: [{ ...TICKET, checkedInAt: '2026-01-02T10:00:00Z' }] });
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct attendee' }));
    expect(screen.queryByLabelText('Corrected attendee email')).toBeNull();
    expect(screen.getByText('Email: attendee@example.test')).toBeInTheDocument();
  });
  it('surfaces reconciliation exceptions and dispute ownership without changing admission', async () => {
    call.mockResolvedValue({ ...DETAIL, order: { ...ORDER, reconciliationException: { code: 'payment-disputed', message: 'A dispute needs an organizer decision.' }, disputes: [{ id: 'dp_synthetic', status: 'needs_response', amount: 2500, currency: 'usd' }] } });
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText('This payment needs review. Check it in Stripe before changing admission.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Payment disputes' })).toBeInTheDocument();
    expect(screen.getByText(/A dispute does not automatically change admission/)).toBeInTheDocument();
    expect(call).toHaveBeenCalledTimes(1);
  });
  it('keeps refund money in Stripe Dashboard with an account and mode-specific link', async () => {
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    const link = await screen.findByRole('link', { name: /Open this payment in Stripe Dashboard/ });
    expect(link).toHaveAttribute('href', DETAIL.stripeDashboardUrl);
    expect(link).toHaveAccessibleName(/opens in a new tab/);
    expect(screen.queryByRole('button', { name: /^Refund payment$/ })).not.toBeInTheDocument();
  });
  it('allows an operator to record an amount-only partial refund without removing tickets', async () => {
    call.mockResolvedValue({ ...DETAIL, order: { ...ORDER, refundStatus: 'partial', refunds: [{ id: 'refund-1', amount: 500, currency: 'usd', status: 'succeeded', createdAt: '2026-01-02T12:00:00Z' }] } });
    render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" onChanged={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText('Refund to allocate'), { target: { value: 'refund-1' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep every ticket valid' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review refund allocation' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/All ticket admission stays/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Reason for this action'), { target: { value: 'Organizer approved a price adjustment.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record refund with admission retained' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'allocateRefund', refundId: 'refund-1', ticketIds: [], preserveAdmission: true, confirmed: true })));
  });
});

describe('complimentary tickets and online check-in', () => {
  it('keeps a comp request id stable if the confirmed issue request must be retried', async () => {
    call.mockRejectedValue(new Error('The network response was lost.'));
    render(<StripeCompPanel call={call} catalog={CATALOG} onComplete={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Comp ticket type'), { target: { value: 'general' } });
    for (const [label, value] of [['First name', 'Synthetic'], ['Last name', 'Attendee'], ['Attendee email', 'comp@example.test'], ['Reason for complimentary admission', 'Speaker admission.']]) fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Review complimentary tickets' }));
    expect(call).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Charge: \$0\.00/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Issue 1 complimentary tickets' }));
    await screen.findByText('The network response was lost.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Issue 1 complimentary tickets' }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
    expect(call.mock.calls[0][1]).toEqual(call.mock.calls[1][1]);
    expect(call.mock.calls[0][1]).toMatchObject({ action: 'issueComp', confirmed: true, requestId: expect.any(String), attendees: [{ firstName: 'Synthetic', lastName: 'Attendee', email: 'comp@example.test' }] });
  });
  it('maps a ticket type per CSV row, issues rows in batches of 50 and offers a per-row result file', async () => {
    const onComplete = vi.fn();
    const catalog = { ...CATALOG, ticketTypes: [TYPE, { ...TYPE, id: 'speaker', name: 'Speaker pass' }, { ...TYPE, id: 'board', name: 'Board pass' }, { ...TYPE, id: 'board-2', name: 'board' }, { ...TYPE, id: 'press', name: 'id:speaker' }] };
    render(<StripeCompPanel call={call} catalog={catalog} onComplete={onComplete} />);
    fireEvent.change(screen.getByLabelText('Reason for complimentary admission'), { target: { value: 'Speaker admission.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload attendees from CSV' }));
    expect(screen.getByRole('button', { name: 'Download complimentary ticket CSV template' })).toBeInTheDocument();
    const input = screen.getByLabelText('Complimentary ticket CSV');
    // The same file can be chosen again after a correction.
    const clear = vi.spyOn(input, 'value', 'set');
    const load = (body) => {
      const text = `firstName,lastName,email,ticketType\n${body}`;
      fireEvent.change(input, { target: { files: [{ size: text.length, arrayBuffer: async () => new TextEncoder().encode(text).buffer }] } });
    };
    load('Synthetic,Guest,not-an-email,\nGuest,One,guest@example.org,speaker pass\nGuest,One,GUEST@EXAMPLE.ORG,Speaker pass\nGuest,Two,two@example.org,board\nGuest,Three,three@example.org,\nGuest,Four,four@example.org,id:speaker');
    await screen.findByText(/Row 2: Enter a first name/);
    expect(clear).toHaveBeenCalledWith('');
    expect(screen.getByText(/Row 4: This email and ticket type appear earlier/)).toBeInTheDocument();
    expect(screen.getByText(/Row 5: Use the unique name of an active ticket type, or its ID written as id:ID/)).toBeInTheDocument();
    expect(screen.getByText(/Row 6: Choose a ticket type for this row/)).toBeInTheDocument();
    expect(screen.getByText(/Row 7: Use the unique name/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review complimentary tickets' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    const guests = Array.from({ length: 49 }, (_, index) => `Guest,${index},guest${index}@example.org,`);
    load(['Guest,Speaker,speaker@example.org,Speaker pass', ...guests, 'Guest,Board,board@example.org,id:board', 'Guest,Late,late@example.org,'].join('\n'));
    await screen.findByText('2 valid rows.');
    expect(screen.getByText(/Row 3: Choose a ticket type/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Comp ticket type'), { target: { value: 'general' } });
    expect(screen.getByText('52 valid rows.')).toBeInTheDocument();
    expect(screen.queryByLabelText('CSV row errors')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review complimentary tickets' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/speaker@example.org — Speaker pass/)).toBeInTheDocument();
    expect(within(dialog).getByText(/board@example.org — Board pass$/)).toBeInTheDocument();
    expect(call).not.toHaveBeenCalled();
    call.mockImplementationOnce(async (_name, body) => ({ results: body.rows.map(({ row }) => ({ row, status: row === 2 ? 'existing' : 'issued', orderId: `order-${row}` })) }));
    call.mockRejectedValueOnce(new Error('The network response was lost.'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Issue 52 complimentary tickets' }));
    await screen.findByText(/49 issued, 1 already issued, 0 not issued, 2 with an unknown outcome/);
    expect(call).toHaveBeenCalledTimes(2);
    const [first, second] = call.mock.calls.map(([, body]) => body);
    expect(first).toMatchObject({ action: 'issueCompCsv', reason: 'Speaker admission.', confirmed: true });
    expect(first.rows).toHaveLength(50);
    expect(first.rows[0]).toEqual({ row: 2, ticketTypeId: 'speaker', attendee: { firstName: 'Guest', lastName: 'Speaker', email: 'speaker@example.org' } });
    expect(second.rows).toEqual([
      { row: 52, ticketTypeId: 'board', attendee: { firstName: 'Guest', lastName: 'Board', email: 'board@example.org' } },
      { row: 53, ticketTypeId: 'general', attendee: { firstName: 'Guest', lastName: 'Late', email: 'late@example.org' } },
    ]);
    expect(screen.getByText(/Upload the same file again to finish/)).toBeInTheDocument();
    expect(onComplete).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Download complimentary ticket results' }));
    const [name, text] = saveTextFile.mock.calls.at(-1);
    expect(name).toBe('complimentary-ticket-results.csv');
    const lines = text.split('\r\n');
    expect(lines[0]).toBe('"row","firstName","lastName","email","ticketType","result","orderId","message"');
    expect(lines[1]).toBe('"2","Guest","Speaker","speaker@example.org","Speaker pass","Already issued","order-2",""');
    expect(lines[52]).toBe('"53","Guest","Late","late@example.org","General admission","Outcome unknown","",""');
  });
  it('marks the box and links to it when the server says the text is not a ticket code (issue 2622)', async () => {
    const { AdminApiError } = await import('../adminApi.js');
    // commerceAdmin.cjs ticketingCheckIn's words; commerceAdmin.test.cjs pins them.
    call.mockRejectedValue(new AdminApiError({ code: 'bad-request', status: 400, message: 'ticketId: This is not a ticket code. Scan or enter the code again.' }));
    render(<StripeCheckInPanel call={call} timezone="UTC" />);
    const box = screen.getByLabelText('Name or ticket code');
    fireEvent.change(box, { target: { value: 'https://example.test/tickets/1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check in or find' }));
    const words = 'This is not a ticket code. Scan or enter the code again.';
    const summary = await screen.findByRole('alert');
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box).toHaveAccessibleDescription(expect.stringContaining(words));
    await waitFor(() => expect(box).toHaveFocus());
    box.blur();
    fireEvent.click(within(summary).getByRole('button', { name: words }));
    expect(box).toHaveFocus();
    fireEvent.change(box, { target: { value: 'opaque-seat-1' } });
    expect(box).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('states duplicate scans and requires operator confirmation before undoing a check-in', async () => {
    call.mockResolvedValue({ result: 'already_checked_in', ticket: { ...TICKET, checkedInAt: '2026-01-03T10:00:00Z', undo: 'operator' } });
    render(<StripeCheckInPanel call={call} timezone="UTC" />);
    fireEvent.change(screen.getByLabelText('Name or ticket code'), { target: { value: TICKET.externalId } });
    fireEvent.click(screen.getByRole('button', { name: 'Check in or find' }));
    expect(await screen.findByText(/This attendee is already checked in/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo check-in' }));
    expect(call).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('Reason for check-in correction'), { target: { value: 'Test scan before attendee arrival.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Undo recorded check-in' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCheckIn', { ticketId: 'opaque-seat-1', action: 'undo', reason: 'Test scan before attendee arrival.', confirmed: true }));
  });
  it('shows each day a returning attendee came, and undoes only the latest', async () => {
    const arrivals = ['2026-01-03T10:00:00Z', '2026-01-04T09:00:00Z'];
    call.mockResolvedValue({ result: 'checked_in', ticket: { ...TICKET, arrivals, checkedInAt: arrivals[1], undo: 'operator' } });
    render(<StripeCheckInPanel call={call} timezone="UTC" />);
    fireEvent.change(screen.getByLabelText('Name or ticket code'), { target: { value: TICKET.externalId } });
    fireEvent.click(screen.getByRole('button', { name: 'Check in or find' }));
    const message = await screen.findByText('Checked in. Admit this attendee.');
    expect(message.parentElement).toHaveClass('bg-admin-state-ok');
    expect(message.parentElement).toHaveTextContent('Synthetic Attendee');
    expect(screen.getAllByText(/^Checked in Jan/).map((line) => line.textContent)).toEqual([expect.stringContaining('Jan 3'), expect.stringContaining('Jan 4')]);
    fireEvent.click(screen.getByRole('button', { name: 'Undo check-in' }));
    expect(screen.getByText(/This removes only the check-in recorded at Jan 4/)).toBeInTheDocument();
  });
  describe('day tickets at the door', () => {
    const DAYS = [{ id: 'fri', date: '2027-05-14' }, { id: 'sat', date: '2027-05-15' }];
    const FRIDAY = { ...TICKET, ticketClass: 'Friday pass', dayIds: ['fri'], confirmationVersion: 'v1', arrivals: [], wrongDays: [] };
    const lost = (code) => Object.assign(new Error('No answer.'), { code });
    /** Answers the day line, then these check-ins in order. An Error is thrown. */
    function door(...answers) {
      call.mockImplementation(async (_name, body) => {
        if (body.action === 'today') return { today: 'sat' };
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return answer;
      });
      render(<StripeCheckInPanel call={call} timezone="UTC" days={DAYS} />);
    }
    const scan = () => {
      fireEvent.change(screen.getByLabelText('Name or ticket code'), { target: { value: FRIDAY.externalId } });
      fireEvent.click(screen.getByRole('button', { name: 'Check in or find' }));
    };
    const sentScans = () => call.mock.calls.map(([, body]) => body).filter((body) => body.action === 'checkIn');
    /** The check-ins without the id and the age that every one carries. */
    const requests = () => sentScans().map(({ scanId, secondsAgo, ...body }) => {
      expect([scanId, secondsAgo]).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/), expect.any(Number)]);
      return body;
    });

    it('stops a wrong day, needs a reason and sends it with the ticket staff saw', async () => {
      const at = '2027-05-15T13:00:00Z';
      door({ result: 'wrong_day', today: 'sat', ticket: FRIDAY, otherTicket: null },
        { result: 'checked_in', today: 'sat', ticket: { ...FRIDAY, arrivals: [at], checkedInAt: at, wrongDays: [{ at, day: 'sat', reason: 'Workshop was full.' }] } });
      expect((await screen.findByText('Saturday, May 15')).closest('p')).toHaveTextContent('Today counts as Saturday, May 15.');
      scan();
      expect(await screen.findByText(/Wrong day. This ticket is not valid today/)).toBeInTheDocument();
      expect(screen.getByText('Friday, May 14')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Admit with this reason' }));
      const field = screen.getByLabelText(/Reason to admit on the wrong day/);
      expect(field).toHaveFocus();
      expect(requests()).toHaveLength(1);
      fireEvent.change(field, { target: { value: 'Workshop was full.' } });
      fireEvent.click(screen.getByRole('button', { name: 'Admit with this reason' }));
      expect(await screen.findByText('Checked in. Admit this attendee.')).toBeInTheDocument();
      expect(screen.getByText('Wrong day. Reason: Workshop was full.')).toBeInTheDocument();
      expect(requests()[1]).toEqual({ ticketId: FRIDAY.externalId, action: 'checkIn', reason: 'Workshop was full.', expectedVersion: 'v1' });
    });

    const person = (over) => ({ id: 'seat-a', firstName: 'Ana', lastName: 'Núñez', ticketClass: 'General admission', emailStart: 'ana', status: 'valid', arrivedAt: null, validToday: true, ...over });
    const type = (value) => {
      fireEvent.change(screen.getByLabelText('Name or ticket code'), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Check in or find' }));
    };

    it('finds people by name and checks in the one staff choose, and only that one', async () => {
      door({ today: 'sat', more: false, people: [
        person(), person({ id: 'seat-b', emailStart: 'nun' }), person({ id: 'seat-c', status: 'cancelled' }), person({ id: 'seat-d', arrivedAt: '2027-05-15T13:05:00Z' }),
      ] }, { result: 'checked_in', today: 'sat', ticket: { ...FRIDAY, id: 'seat-b', firstName: 'Ana', lastName: 'Núñez', dayIds: undefined } });
      type('ana nunez');
      expect(await screen.findByText('4 people found.')).toBeInTheDocument();
      expect(screen.getByText('General admission · nun…')).toBeInTheDocument();
      expect(screen.getByText('In at 1:05 PM')).toBeInTheDocument();
      expect(requests()).toEqual([]);
      // Rows that would read the same show the ticket code, and their buttons say it.
      expect(screen.getAllByText(/^seat-/).map((line) => line.textContent)).toEqual(['seat-a', 'seat-c', 'seat-d']);
      const buttons = screen.getAllByRole('button', { name: /^Check in Ana Núñez/ });
      expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Check in Ana Núñez, General admission, seat-a', 'Check in Ana Núñez, General admission']);
      fireEvent.click(buttons[1]);
      fireEvent.click(buttons[0]);
      expect(await screen.findByText('Checked in. Admit this attendee.')).toBeInTheDocument();
      expect(requests()).toEqual([{ ticketId: 'seat-b', action: 'checkIn' }]);
      expect(screen.queryByText('4 people found.')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Name or ticket code')).toHaveValue('');
      expect(screen.getByLabelText('Name or ticket code')).toHaveFocus();
    });

    it('says why a ticket is refused', async () => {
      door({ result: 'invalid', why: 'cancelled', ticket: FRIDAY }, { result: 'invalid', why: 'unpaid', ticket: FRIDAY }, { result: 'invalid', why: 'something-new', ticket: FRIDAY });
      scan();
      expect(await screen.findByText('Do not admit. This ticket was canceled.')).toBeInTheDocument();
      scan();
      expect(await screen.findByText('Do not admit. The order for this ticket is not paid.')).toBeInTheDocument();
      scan();
      expect(await screen.findByText('Do not admit. This ticket is not valid.')).toBeInTheDocument();
    });

    it('takes one word as a code first and then as a name', async () => {
      door({ result: 'invalid', ticket: null }, { today: 'sat', more: true, people: [person()] }, { result: 'invalid', ticket: null }, { today: 'sat', more: false, people: [] });
      type('nunez');
      expect(await screen.findByText(/^The first 1 people\. Type more of the name/)).toBeInTheDocument();
      type('nobody');
      const summary = await screen.findByRole('alert');
      expect(within(summary).getByRole('button', { name: /^No ticket has this name or code/ })).toBeInTheDocument();
      expect(screen.queryByText(/Do not admit/)).not.toBeInTheDocument();
      expect(call.mock.calls.map(([, body]) => body.action).filter((action) => action !== 'today')).toEqual(['checkIn', 'findAtDoor', 'checkIn', 'findAtDoor']);
    });

    it('checks in the ticket this person has for today', async () => {
      door({ result: 'wrong_day', today: 'sat', ticket: FRIDAY, otherTicket: { id: 'saturday-seat', ticketClass: 'Saturday pass' } },
        { result: 'checked_in', today: 'sat', ticket: { ...FRIDAY, externalId: 'saturday-seat', ticketClass: 'Saturday pass', dayIds: ['sat'] } });
      scan();
      fireEvent.click(await screen.findByRole('button', { name: 'Check in with Saturday pass' }));
      expect(await screen.findByText('Checked in. Admit this attendee.')).toBeInTheDocument();
      expect(requests()[1]).toEqual({ ticketId: 'saturday-seat', action: 'checkIn' });
    });

    it('admits nobody when staff choose not to', async () => {
      door({ result: 'wrong_day', today: 'sat', ticket: FRIDAY, otherTicket: null });
      scan();
      fireEvent.click(await screen.findByRole('button', { name: 'Do not admit' }));
      expect(screen.queryByText(/Wrong day/)).not.toBeInTheDocument();
      expect(screen.getByLabelText('Name or ticket code')).toHaveFocus();
      expect(requests()).toHaveLength(1);
    });

    it('asks again with the same id when a slow phone lost the answer of a recorded check-in', async () => {
      const at = '2027-05-15T13:00:00Z';
      door(lost('already-done'), { result: 'checked_in', ticket: { ...TICKET, arrivals: [at], checkedInAt: at } });
      scan();
      expect(await screen.findByText('Checked in. Admit this attendee.')).toBeInTheDocument();
      expect(sentScans()).toHaveLength(2);
      expect(sentScans()[1].scanId).toBe(sentScans()[0].scanId);
    });

    it('takes the last answer off the page while the next camera code is checked, and sends every code an import can hold', async () => {
      let answer;
      door({ result: 'checked_in', ticket: { ...TICKET, firstName: 'Ana' } }, new Promise((resolve) => { answer = resolve; }), { result: 'invalid', ticket: null });
      fireEvent.click(screen.getByRole('button', { name: 'Scan with the camera' }));
      act(() => { camera.see('code-1'); });
      expect(await screen.findByText('Checked in. Admit this attendee.')).toBeInTheDocument();
      act(() => { camera.see('IMP 77120'); });
      expect(screen.queryByText('Checked in. Admit this attendee.')).not.toBeInTheDocument();
      expect(camera.busy).toBe(true);
      await act(async () => answer({ result: 'checked_in', ticket: { ...TICKET, firstName: 'Imani' } }));
      expect(screen.getByText('Imani Attendee')).toBeInTheDocument();
      act(() => { camera.see('x'.repeat(200)); });
      expect(await screen.findByText(/^This QR code is not a ticket for this event/)).toBeInTheDocument();
      act(() => { camera.see('https://example.test/menu'); });
      expect(requests().map(({ ticketId }) => ticketId)).toEqual(['code-1', 'IMP 77120', 'x'.repeat(200)]);
    });

    describe('without a network', () => {
      const CARD = 'Saved on this phone, waiting for network. The ticket is not checked yet.';
      let online;
      beforeEach(() => { online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true); });
      afterEach(() => online.mockRestore());
      const back = () => act(async () => { online.mockReturnValue(true); window.dispatchEvent(new Event('online')); });

      it('saves a check-in whose answer never came, and sends the same id by itself when the network is back', async () => {
        const at = '2027-05-15T13:00:00Z';
        door(lost('unconfirmed'), lost('unconfirmed'), { result: 'checked_in', today: 'sat', ticket: { ...TICKET, checkedInAt: at } });
        scan();
        expect(await screen.findByText(CARD)).toBeInTheDocument();
        expect(screen.getByText('1 check-in is saved on this phone, waiting for network.')).toBeInTheDocument();
        expect(screen.queryByText(/may or may not/)).not.toBeInTheDocument();
        await waitFor(() => expect(sentScans()).toHaveLength(2));
        await back();
        expect(await screen.findByText('Sent. The check-in is recorded.')).toBeInTheDocument();
        expect(screen.queryByText(/waiting for network/)).not.toBeInTheDocument();
        expect(new Set(sentScans().map(({ scanId }) => scanId)).size).toBe(1);
        expect(localStorage).toHaveLength(0);
      });

      it('keeps the check-ins through a reload, and counts them', async () => {
        online.mockReturnValue(false);
        door();
        for (const code of ['code-1', 'code-2']) {
          type(code);
          expect(await screen.findByText(code)).toBeInTheDocument();
        }
        expect(screen.getByText('2 check-ins are saved on this phone, waiting for network.')).toBeInTheDocument();
        expect(sentScans()).toEqual([]);
        cleanup();
        door({ result: 'checked_in', ticket: TICKET }, { result: 'checked_in', ticket: TICKET });
        expect(screen.getByText('2 check-ins are saved on this phone, waiting for network.')).toBeInTheDocument();
        await back();
        await waitFor(() => expect(screen.queryByText(/waiting for network/)).not.toBeInTheDocument());
        expect(requests().map(({ ticketId }) => ticketId)).toEqual(['code-1', 'code-2']);
      });

      it('warns when the same ticket comes again before the network is back', async () => {
        online.mockReturnValue(false);
        door({ result: 'checked_in', ticket: TICKET });
        scan();
        await screen.findByText(CARD);
        scan();
        expect(await screen.findByText(/^This phone already saved this ticket at .* Do not admit a second person with it\.$/)).toBeInTheDocument();
        expect(screen.getByText('1 check-in is saved on this phone, waiting for network.')).toBeInTheDocument();
        // The first person's check-in is recorded now. The second person still gets the warning.
        await back();
        expect(await screen.findByText('This attendee is already checked in for this event day.')).toBeInTheDocument();
        expect(screen.getByText(/Do not admit a second person with it\./)).toBeInTheDocument();
        expect(screen.queryByText('Sent. The check-in is recorded.')).not.toBeInTheDocument();
      });

      it('keeps the id of a code without a digit when its answer was lost', async () => {
        door(lost('unconfirmed'), { result: 'checked_in', ticket: TICKET });
        type('VIP-ANNA');
        fireEvent.click(await screen.findByRole('button', { name: 'Save “VIP-ANNA” as a ticket code' }));
        expect(await screen.findByText('Checked in. Admit this attendee.')).toBeInTheDocument();
        expect(sentScans()[1].scanId).toBe(sentScans()[0].scanId);
      });

      it('sends staff to a search, not to a scan, when the answer to an undo is lost', async () => {
        const ticket = { ...TICKET, checkedInAt: '2027-05-15T13:00:00Z', undo: 'own' };
        door({ result: 'checked_in', ticket }, lost('unconfirmed'));
        scan();
        fireEvent.click(await screen.findByRole('button', { name: 'Undo check-in' }));
        fireEvent.click(screen.getByRole('button', { name: 'Undo recorded check-in' }));
        expect(await screen.findByText(/find the person by name to see if the check-in is undone\. Do not scan the ticket/)).toBeInTheDocument();
      });

      it('shows what the server refused later, until staff clear it', async () => {
        online.mockReturnValue(false);
        door({ result: 'already_checked_in', arrivedAt: '2027-05-15T13:00:00Z', ticket: { ...TICKET, checkedInAt: '2027-05-15T13:00:00Z' } }, { result: 'invalid', why: 'refunded', ticket: FRIDAY }, { result: 'invalid', ticket: null });
        for (const code of ['code-1', 'code-2', 'code-3']) {
          type(code);
          expect(await screen.findByText(code)).toBeInTheDocument();
        }
        await back();
        expect(await screen.findByText(/This ticket was already checked in at .* Two people may have used it\./)).toBeInTheDocument();
        expect(await screen.findByText(/This ticket was refunded\. This check-in is not recorded\./)).toBeInTheDocument();
        expect(await screen.findByText(/No ticket has this code\. This check-in is not recorded\./)).toBeInTheDocument();
        // The names are on the page and not in the phone's storage.
        expect(screen.getAllByText('Synthetic Attendee')).toHaveLength(2);
        expect(JSON.stringify({ ...localStorage })).toContain('code-1');
        expect(JSON.stringify({ ...localStorage })).not.toMatch(/Synthetic|Attendee/);
        // The refusal takes the place of the card that said it was saved.
        expect(screen.queryByText(/not checked yet|Sent\./)).not.toBeInTheDocument();
        for (const button of screen.getAllByRole('button', { name: /^Clear the notice about/ })) fireEvent.click(button);
        expect(screen.queryByText(/without a network|Sent\./)).not.toBeInTheDocument();
        expect(screen.getByLabelText('Name or ticket code')).toHaveFocus();
        expect(localStorage).toHaveLength(0);
      });

      it('keeps every check-in when the account is refused, and says why', async () => {
        online.mockReturnValue(false);
        door(Object.assign(new Error('Your access has ended.'), { status: 403, code: 'forbidden' }));
        scan();
        await screen.findByText(CARD);
        await back();
        expect(await screen.findByText('Your access has ended.')).toBeInTheDocument();
        expect(screen.getByText('1 check-in is saved on this phone, waiting for network.')).toBeInTheDocument();
      });

      it('keeps every check-in on the page when the phone cannot store them', async () => {
        online.mockReturnValue(false);
        door({ result: 'checked_in', ticket: TICKET }, { result: 'checked_in', ticket: TICKET }, { result: 'checked_in', ticket: TICKET });
        type('code-1');
        await screen.findByText('code-1');
        const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
        for (const code of ['code-2', 'code-3']) {
          type(code);
          expect(await screen.findByText(code)).toBeInTheDocument();
        }
        expect(screen.getByText('3 check-ins are saved on this phone, waiting for network.')).toBeInTheDocument();
        expect(screen.getByText(/^This phone cannot store them/)).toBeInTheDocument();
        await back();
        await waitFor(() => expect(screen.queryByText(/waiting for network/)).not.toBeInTheDocument());
        full.mockRestore();
        expect(requests().map(({ ticketId }) => ticketId)).toEqual(['code-1', 'code-2', 'code-3']);
      });

      it('saves an imported code without a digit when staff say that it is a code', async () => {
        online.mockReturnValue(false);
        door();
        type('VIP-ANNA');
        fireEvent.click(await screen.findByRole('button', { name: 'Save “VIP-ANNA” as a ticket code' }));
        expect(await screen.findByText(CARD)).toBeInTheDocument();
        expect(screen.getByLabelText('Name or ticket code')).toHaveFocus();
        expect(screen.queryByText(/^Finding a name/)).not.toBeInTheDocument();
        type('101');
        expect(await screen.findByText('2 check-ins are saved on this phone, waiting for network.')).toBeInTheDocument();
      });

      it.each([
        ['5 PM and 9 AM, on a clock that is 9 hours fast', '2027-05-15T06:00:00Z', 16],
        ['4:30 AM and 12:30 AM of one event day', '2027-05-14T08:30:00Z', 20],
        ['4:40 PM and 5:10 PM, when an evening event follows the main day', '2027-05-14T16:40:00Z', 0.5],
      ])('sends two scans at different times, and warns: %s', async (_, first, hours) => {
        online.mockReturnValue(false);
        const start = Date.parse(first);
        const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
        door({ result: 'checked_in', ticket: TICKET }, { result: 'checked_in', ticket: TICKET });
        scan();
        await screen.findByText(CARD);
        clock.mockReturnValue(start + hours * 3_600_000);
        scan();
        expect(await screen.findByText('2 check-ins are saved on this phone, waiting for network.')).toBeInTheDocument();
        expect(screen.getByText(/already saved this ticket at .* Do not admit a second person with it/)).toBeInTheDocument();
        await back();
        await waitFor(() => expect(sentScans().map(({ secondsAgo }) => secondsAgo)).toEqual([hours * 3600, 0]));
        expect(new Set(sentScans().map(({ scanId }) => scanId)).size).toBe(2);
        expect(await screen.findByText('Sent. A ticket counts once for each event day.')).toBeInTheDocument();
        clock.mockRestore();
      });

      it.each([
        ['is quiet when the later scan met its own first scan', true],
        ['shows a conflict when the later scan met another phone', false],
      ])('%s', async (_, own) => {
        online.mockReturnValue(false);
        const start = Date.parse('2027-05-14T12:00:00Z');
        const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
        const second = { result: 'already_checked_in', arrivedAt: '2027-05-14T12:00:00Z', ticket: TICKET };
        door({ result: 'checked_in', ticket: TICKET }, second);
        scan();
        await screen.findByText(CARD);
        clock.mockReturnValue(start + 3 * 3_600_000);
        scan();
        await screen.findByText('2 check-ins are saved on this phone, waiting for network.');
        const [{ id }] = JSON.parse(Object.values({ ...localStorage })[0]);
        second.arrivedScanId = own ? id : 'c3'.repeat(16);
        await back();
        await waitFor(() => expect(screen.queryByText(/waiting for network/)).not.toBeInTheDocument());
        expect(screen.queryAllByText(/Two people may have used it/)).toHaveLength(own ? 0 : 1);
        clock.mockRestore();
      });

      it('names the arrival of the scanned day, an undo, and a refusal without its field key', async () => {
        online.mockReturnValue(false);
        const refused = Object.assign(new Error('ticketId: This is not a ticket code.'), { status: 400, code: 'bad-request', fieldErrors: [{ field: 'ticketId', message: 'Ticket id: This is not a ticket code.' }] });
        const other = new Date().toISOString();
        door({ result: 'already_checked_in', arrivedAt: '2099-05-14T13:00:00Z', ticket: { ...TICKET, arrivals: ['2099-05-14T13:00:00Z', other], checkedInAt: other } }, { result: 'corrected', ticket: TICKET }, refused);
        for (const code of ['code-1', 'code-2', 'code/3']) {
          type(code);
          expect(await screen.findByText(code)).toBeInTheDocument();
        }
        await back();
        expect(await screen.findByText(/already checked in at/)).toHaveTextContent('May 14');
        expect(await screen.findByText(/someone undid this check-in/)).toBeInTheDocument();
        expect(await screen.findByText(/This is not a ticket code\./)).not.toHaveTextContent(/ticket ?id/i);
        expect(screen.queryByText('Sent. The check-in is recorded.')).not.toBeInTheDocument();
      });

      it('stops waiting for a search that never answers', async () => {
        vi.useFakeTimers();
        try {
          door(new Promise(() => {}));
          type('ana nunez');
          await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
          expect(screen.getByText(/^Finding a name needs the network\./)).toBeInTheDocument();
        } finally { vi.useRealTimers(); }
      });

      it('does not save a name, because only the server can look one up', async () => {
        online.mockReturnValue(false);
        door(lost('unreachable'));
        type('nunez');
        expect(await screen.findByText(/^Finding a name needs the network\./)).toBeInTheDocument();
        expect(screen.queryByText(/saved on this phone, waiting/)).not.toBeInTheDocument();
        type('ana nunez');
        expect(await screen.findByText(/^Finding a name needs the network\./)).toBeInTheDocument();
        expect(screen.queryByText(/saved on this phone, waiting/)).not.toBeInTheDocument();
      });
    });

    it('keeps an event with one day as it was', () => {
      render(<StripeCheckInPanel call={call} timezone="UTC" days={DAYS.slice(0, 1)} />);
      expect(screen.queryByText(/Today counts as/)).not.toBeInTheDocument();
      expect(call).not.toHaveBeenCalled();
    });

    it('shows the days, the wrong-day arrival, the reason and the person on the order', async () => {
      const at = '2027-05-15T13:00:00Z';
      call.mockResolvedValue({ ...DETAIL, tickets: [{ ...FRIDAY, arrivals: [at], checkedInAt: at, wrongDays: [{ at, day: 'sat', reason: 'Workshop was full.' }] }, { ...TICKET, id: 'b', externalId: 'b' }],
        audit: [{ id: 'log', action: 'ticketing.admitted-wrong-day', at, actorEmail: 'door@example.test', reason: 'Workshop was full.', ticketIds: ['b'], dayIds: ['fri'], day: 'sat' }] });
      render(<StripeOrderDetail call={call} orderId="order-1" isOperator timezone="UTC" days={DAYS} onChanged={vi.fn()} onClose={vi.fn()} />);
      expect(await screen.findByText('May 15 (wrong day)')).toBeInTheDocument();
      expect(screen.getByText('Whole event')).toBeInTheDocument();
      expect(screen.getByText('Admitted on the wrong day')).toBeInTheDocument();
      expect(screen.getByText(/door@example.test/)).toBeInTheDocument();
      expect(screen.getByText('Valid on Friday, May 14. Admitted for Saturday, May 15.')).toBeInTheDocument();
    });
  });
  it('lets a volunteer take back their own check-in without a reason', async () => {
    call.mockResolvedValueOnce({ result: 'checked_in', ticket: { ...TICKET, checkedInAt: '2026-01-03T10:00:00Z', undo: 'own', confirmationVersion: 'v1' } });
    render(<StripeCheckInPanel call={call} timezone="UTC" />);
    fireEvent.change(screen.getByLabelText('Name or ticket code'), { target: { value: TICKET.externalId } });
    fireEvent.click(screen.getByRole('button', { name: 'Check in or find' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo check-in' }));
    expect(screen.queryByLabelText('Reason for check-in correction')).not.toBeInTheDocument();
    call.mockResolvedValueOnce({ result: 'corrected', ticket: { ...TICKET, undo: null } });
    fireEvent.click(screen.getByRole('button', { name: 'Undo recorded check-in' }));
    expect(await screen.findByText(/^Check-in undone/)).toBeInTheDocument();
    expect(call).toHaveBeenLastCalledWith('ticketingCheckIn', { ticketId: 'opaque-seat-1', action: 'undo', confirmed: true, expectedVersion: 'v1' });
    expect(screen.queryByRole('button', { name: 'Undo check-in' })).not.toBeInTheDocument();
  });
  it('shows no undo when the server allows none', async () => {
    call.mockResolvedValue({ result: 'checked_in', ticket: { ...TICKET, checkedInAt: '2026-01-03T10:00:00Z', undo: null } });
    render(<StripeCheckInPanel call={call} timezone="UTC" />);
    fireEvent.change(screen.getByLabelText('Name or ticket code'), { target: { value: TICKET.externalId } });
    fireEvent.click(screen.getByRole('button', { name: 'Check in or find' }));
    await screen.findByText('Checked in. Admit this attendee.');
    expect(screen.queryByRole('button', { name: 'Undo check-in' })).not.toBeInTheDocument();
  });
});

describe('catalog precision and cursor isolation', () => {
  it('distinguishes ticket settings and promo-code saves when both forms are open', () => {
    render(<>
      <StripeCatalogPanel call={call} data={{ catalog: CATALOG }} isOperator timezone="UTC" onSaved={vi.fn()} />
      <StripePromoCodeEditor promo={EMPTY_PROMO} creating catalog={CATALOG} timezone="UTC" busy={false} onSave={vi.fn()} onCancel={vi.fn()} />
    </>);
    expect(screen.getByRole('button', { name: 'Save ticket settings' })).toHaveTextContent('Save');
    expect(screen.getByRole('button', { name: 'Save promo code' })).toHaveTextContent('Save');
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('refuses a price with excessive precision instead of silently rounding money', () => {
    render(<StripeCatalogPanel call={call} data={{ catalog: CATALOG, mode: 'test' }} isOperator timezone="UTC" onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Price (USD)'), { target: { value: '12.345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    expect(screen.getByLabelText('Price (USD)')).toHaveAttribute('aria-invalid', 'true');
    expect(call).not.toHaveBeenCalled();
  });
  it('requires an explicit reload before replacing a catalog changed elsewhere', () => {
    const props = { call, data: { catalog: CATALOG }, isOperator: true, timezone: 'UTC', onSaved: vi.fn() };
    const { rerender } = render(<StripeCatalogPanel {...props} />);
    fireEvent.change(screen.getByLabelText('Ticket name'), { target: { value: 'Local unsaved change' } });
    rerender(<StripeCatalogPanel {...props} data={{ catalog: { ...CATALOG, revision: 2, salesPaused: false } }} />);
    expect(screen.getByLabelText('Ticket name')).toHaveValue('Local unsaved change');
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    expect(call).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Discard unsaved edits and reload catalog' })).toBeInTheDocument();
  });
  it('uses the submitted filters for the next page even if a search field has unsaved text', async () => {
    call.mockResolvedValue({ orders: [ORDER], nextCursor: 'cursor-page-2' });
    render(<StripeTicketList call={call} kind="orders" catalog={CATALOG} timezone="UTC" refreshToken={0} onOpenOrder={vi.fn()} />);
    await screen.findByText('purchaser@example.test');
    fireEvent.change(screen.getByLabelText('Find a purchaser or order'), { target: { value: 'purchaser@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
    await screen.findByText('purchaser@example.test');
    fireEvent.change(screen.getByLabelText('Find a purchaser or order'), { target: { value: 'different@example.test' } });
    call.mockResolvedValueOnce({ orders: [{ ...ORDER, id: 'order-2', orderId: 'order-2' }], nextCursor: null });
    fireEvent.click(screen.getByRole('button', { name: 'Load more orders' }));
    await waitFor(() => expect(call).toHaveBeenLastCalledWith('ticketingCommerceAdmin', { action: 'orders', limit: 25, search: 'purchaser@example.test', created: 'newest', cursor: 'cursor-page-2' }));
  });
  it('ignores a stale search response after a newer filter was submitted', async () => {
    let resolveFirst;
    call.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));
    call.mockResolvedValue({ orders: [{ ...ORDER, orderId: 'new-order', id: 'new-order', purchaserEmail: 'new@example.test' }], nextCursor: null });
    render(<StripeTicketList call={call} kind="orders" catalog={CATALOG} timezone="UTC" refreshToken={0} onOpenOrder={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Find a purchaser or order'), { target: { value: 'new@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('new@example.test');
    await act(async () => resolveFirst({ orders: [ORDER], nextCursor: 'old-cursor' }));
    expect(screen.queryByText('purchaser@example.test')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more orders' })).not.toBeInTheDocument();
  });
});
