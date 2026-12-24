import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import StripePromoCodesPanel from './StripePromoCodesPanel.jsx';
import { saveTextFile } from '../downloadFile.js';

vi.mock('../downloadFile.js', () => ({ saveTextFile: vi.fn() }));

const CATALOG = {
  currency: 'usd',
  ticketTypes: [
    { id: 'general', name: 'Full event pass', unitAmount: 2500 },
    { id: 'student', name: 'Student pass', unitAmount: 1000 },
    { id: 'free', name: 'Volunteer', unitAmount: 0 },
  ],
  addOns: [
    { id: 'reception', name: 'Evening reception', unitAmount: 1500 },
    { id: 'lanyard', name: 'Lanyard', unitAmount: 0 },
  ],
};
const EARLY = {
  code: 'EARLY', kind: 'percent', value: 20, ticketTypeIds: [], maxUses: 10, maxPerOrder: null,
  startsAt: null, endsAt: '2026-11-20T05:00:00.000Z', active: true, used: 3,
};
const PRESS = { ...EARLY, code: 'PRESS', kind: 'amount', value: 500, ticketTypeIds: ['student'], maxUses: null, endsAt: null, active: false, used: 0 };

function setup(codes = [EARLY, PRESS], redemptions) {
  let stored = codes;
  const call = vi.fn(async (_name, body) => {
    if (body.action === 'promoCodes') return { codes: stored };
    if (body.action === 'promoRedemptions' && redemptions) return redemptions(body);
    if (body.action === 'savePromoCode') {
      const saved = { ...body.promo, code: body.promo.code.toUpperCase(), used: 0 };
      stored = [...stored.filter((code) => code.code !== saved.code), saved];
      return { codes: stored };
    }
    if (body.action === 'deletePromoCode') {
      stored = stored.filter((code) => code.code !== body.code);
      return { codes: stored };
    }
    throw new Error(`Unexpected action: ${body.action}`);
  });
  const onOpenOrder = vi.fn();
  render(<StripePromoCodesPanel call={call} catalog={CATALOG} timezone="America/New_York" onOpenOrder={onOpenOrder} />);
  return { call, onOpenOrder };
}

describe('promo codes panel', () => {
  it('shows an active code before its start as scheduled, with its start on the event clock', async () => {
    setup([{ ...EARLY, code: 'LATER', startsAt: '2099-12-02T13:00:00.000Z', endsAt: null }]);
    const later = await screen.findByRole('listitem', { name: 'LATER' });
    expect(within(later).getByText('Scheduled')).toBeInTheDocument();
    expect(within(later).queryByText('Active')).not.toBeInTheDocument();
    expect(within(later).getByText(/Starts .*Dec.*2, 2099.*8:00/)).toBeInTheDocument();
  });

  it('shows buyer, organization and redeemed ticket types, opens an order, and exports the entire code report after paging', async () => {
    vi.mocked(saveTextFile).mockClear();
    const { call, onOpenOrder } = setup([EARLY], ({ cursor }) => cursor ? {
      redemptions: [{ orderId: 'order-2', purchaserEmail: 'two@example.org', count: 1, types: [{ id: 'student', name: 'Student', quantity: 1 }] }],
      nextCursor: null,
    } : {
      redemptions: [{ orderId: 'order-1', purchaserEmail: 'one@example.org', purchaserOrganization: 'Gazette', count: 2, types: [{ id: 'general', name: '=Historical "pass"', quantity: 2 }] }],
      nextCursor: 'order-1',
    });
    fireEvent.click(await screen.findByRole('button', { name: 'View redemptions for EARLY' }));
    await screen.findByText('2 redeemed tickets loaded so far.');
    expect(screen.getByText('one@example.org — Gazette')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open order order-1' }));
    expect(onOpenOrder).toHaveBeenCalledExactlyOnceWith('order-1');
    expect(screen.getByText('2 × =Historical "pass"')).toBeInTheDocument();
    expect(saveTextFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Download redemptions CSV' }));
    await screen.findByText('3 redeemed tickets.');
    expect(screen.getByText('1 × Student')).toBeInTheDocument();
    expect(call).toHaveBeenLastCalledWith('ticketingCommerceAdmin', { action: 'promoRedemptions', code: 'EARLY', cursor: 'order-1' });
    expect(saveTextFile).toHaveBeenCalledExactlyOnceWith('promo-early-redemptions.csv',
      '"Code","Order","Buyer email","Buyer organization","Ticket type ID","Ticket type","Redeemed tickets"\r\n'
      + '"EARLY","order-1","one@example.org","Gazette","general","\'=Historical ""pass""","2"\r\n'
      + '"EARLY","order-2","two@example.org","","student","Student","1"\r\n');
  });

  it('lists each code with its discount, its tickets, its uses and its end on the event clock', async () => {
    setup();
    const early = await screen.findByRole('listitem', { name: 'EARLY' });
    expect(within(early).getByText('20% off each ticket')).toBeInTheDocument();
    expect(within(early).getByText('All paid tickets')).toBeInTheDocument();
    expect(within(early).getByText('Used 3 of 10')).toBeInTheDocument();
    expect(within(early).getByText(/Ends .*Nov.*20, 2026/)).toBeInTheDocument();
    const press = screen.getByRole('listitem', { name: 'PRESS' });
    expect(within(press).getByText('$5.00 off each ticket')).toBeInTheDocument();
    expect(within(press).getByText('Student pass')).toBeInTheDocument();
    expect(within(press).getByText('Inactive')).toBeInTheDocument();
    expect(within(early).getByText('Ended')).toBeInTheDocument();
    // A used code is kept for its orders; only an unused one can be deleted.
    expect(within(early).queryByRole('button', { name: 'Delete EARLY' })).not.toBeInTheDocument();
    expect(within(press).getByRole('button', { name: 'Delete PRESS' })).toBeInTheDocument();
  });

  it('creates an amount code in major units, limited to the chosen paid tickets and add-ons', async () => {
    const { call } = setup([]);
    fireEvent.click(await screen.findByRole('button', { name: 'New promo code' }));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'speaker' } });
    fireEvent.change(screen.getByLabelText('Discount'), { target: { value: 'amount' } });
    fireEvent.change(screen.getByLabelText('Amount off each ticket (USD)'), { target: { value: '12.50' } });
    // A free ticket type cannot be discounted, so it is not offered.
    expect(screen.queryByLabelText('Volunteer')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Full event pass'));
    expect(screen.queryByLabelText('Lanyard')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Evening reception'));
    fireEvent.change(screen.getByLabelText('Use limit (tickets)'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    await screen.findByText('Promo code saved.');
    const save = call.mock.calls.find(([, body]) => body.action === 'savePromoCode')[1];
    expect(save).toEqual({
      action: 'savePromoCode', create: true,
      promo: {
        code: 'speaker', kind: 'amount', value: 1250, ticketTypeIds: ['general'], addOnIds: ['reception'], maxUses: 25, maxPerOrder: null,
        startsAt: null, endsAt: null, active: true,
      },
    });
    const speaker = screen.getByRole('listitem', { name: 'SPEAKER' });
    expect(within(speaker).getByText('Full event pass · Add-ons: Evening reception')).toBeInTheDocument();
  });

  it('marks the code field for the server\'s refusal of a taken code (issue 2616)', async () => {
    const { AdminApiError } = await import('../adminApi.js');
    // promoCodes.cjs savePromoCode's words; promoCodes.test.cjs pins them.
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'promoCodes') return { codes: [EARLY] };
      throw new AdminApiError({ code: 'conflict', status: 409, message: 'code: A code with this name already exists.' });
    });
    render(<StripePromoCodesPanel call={call} catalog={CATALOG} timezone="America/New_York" onOpenOrder={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New promo code' }));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'early' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    const summary = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await waitFor(() => expect(summary).toHaveFocus());
    const field = screen.getByLabelText('Code');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(expect.stringContaining('A code with this name already exists.'));
    fireEvent.click(within(summary).getByRole('button', { name: 'A code with this name already exists.' }));
    expect(field).toHaveFocus();
  });

  it('marks every field the server names in one refusal (issue 2622)', async () => {
    const { AdminApiError } = await import('../adminApi.js');
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'promoCodes') return { codes: [EARLY] };
      throw new AdminApiError({ code: 'bad-request', status: 400, message: 'value: Another editor changed this code. Enter a whole percent from 1 to 100.; ticketTypeIds: Choose each ticket type from the current catalog.' });
    });
    render(<StripePromoCodesPanel call={call} catalog={CATALOG} timezone="America/New_York" onOpenOrder={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit EARLY' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    const summary = await screen.findByRole('alert');
    expect(within(summary).getByRole('button', { name: 'Another editor changed this code. Enter a whole percent from 1 to 100.' })).toBeInTheDocument();
    fireEvent.click(within(summary).getByRole('button', { name: 'Choose each ticket type from the current catalog.' }));
    expect(screen.getByRole('group', { name: 'Tickets it applies to' })).toContainElement(document.activeElement);
  });

  it('lists a removed add-on, so its refusal is marked and can be cleared (issue 2622)', async () => {
    const { AdminApiError } = await import('../adminApi.js');
    const code = { ...EARLY, addOnIds: ['gone'] };
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'promoCodes') return { codes: [code] };
      // promoCodes.cjs savePromoCode's words.
      if (body.promo.addOnIds.length) throw new AdminApiError({ code: 'bad-request', status: 400, message: 'addOnIds: Choose each add-on from the current catalog.' });
      return { codes: [{ ...code, addOnIds: [] }] };
    });
    render(<StripePromoCodesPanel call={call} catalog={{ ...CATALOG, addOns: [] }} timezone="America/New_York" onOpenOrder={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit EARLY' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    const summary = await screen.findByRole('alert');
    await waitFor(() => expect(summary).toHaveFocus());
    fireEvent.click(within(summary).getByRole('button', { name: 'Choose each add-on from the current catalog.' }));
    const removed = screen.getByRole('checkbox', { name: 'Removed add-on' });
    expect(removed).toHaveFocus();
    fireEvent.click(removed);
    expect(removed).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    expect(await screen.findByText('Promo code saved.')).toBeInTheDocument();
  });

  it('lists each removed ticket type, so it can be cleared (issue 2622)', async () => {
    const { call } = setup([{ ...EARLY, ticketTypeIds: ['general', 'old-a', 'old-b'] }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit EARLY' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Removed ticket type 1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Removed ticket type 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    await screen.findByText('Promo code saved.');
    expect(call.mock.calls.find(([, body]) => body.action === 'savePromoCode')[1].promo.ticketTypeIds).toEqual(['general']);
  });

  it.each([
    ['startsAt', 'Enter a valid start time.'],
    ['active', 'Choose active or inactive.'],
  ])('shows a refusal of %s (issue 2622)', async (field, words) => {
    const { AdminApiError } = await import('../adminApi.js');
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'promoCodes') return { codes: [EARLY] };
      throw new AdminApiError({ code: 'bad-request', status: 400, message: `${field}: ${words}` });
    });
    render(<StripePromoCodesPanel call={call} catalog={CATALOG} timezone="America/New_York" onOpenOrder={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit EARLY' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    expect((await screen.findAllByText(words)).length).toBeGreaterThan(0);
  });

  it('says a taken code in the notice when another editor opened while the save was pending (issue 2616)', async () => {
    const { AdminApiError } = await import('../adminApi.js');
    let refuse;
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'promoCodes') return { codes: [EARLY] };
      return new Promise((_resolve, reject) => {
        refuse = () => reject(new AdminApiError({ code: 'conflict', status: 409, message: 'code: A code with this name already exists.' }));
      });
    });
    render(<StripePromoCodesPanel call={call} catalog={CATALOG} timezone="America/New_York" onOpenOrder={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New promo code' }));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'early' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit EARLY' }));
    await act(async () => refuse());
    expect(await screen.findByText(/A code with this name already exists\./)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /^Code/ })).toBeNull();
  });

  it('marks a bad value and sends nothing', async () => {
    const { call } = setup([]);
    fireEvent.click(await screen.findByRole('button', { name: 'New promo code' }));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'no' } });
    fireEvent.change(screen.getByLabelText('Percent off'), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    // One alert lists both fields and takes the focus (#2616).
    const summary = await screen.findByRole('alert');
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent('Fix 2 things before saving.');
    expect(screen.getByLabelText('Code')).toHaveAccessibleDescription(expect.stringMatching(/Use 3 to 32 letters/));
    fireEvent.click(within(summary).getByRole('button', { name: 'Enter a whole percent from 1 to 100.' }));
    expect(screen.getByLabelText('Percent off')).toHaveFocus();
    expect(call.mock.calls.some(([, body]) => body.action === 'savePromoCode')).toBe(false);
  });

  it('edits a code without changing its name, and deletes an unused one after a confirmation', async () => {
    const { call } = setup();
    const early = await screen.findByRole('listitem', { name: 'EARLY' });
    fireEvent.click(within(early).getByRole('button', { name: 'Edit EARLY' }));
    expect(screen.queryByLabelText('Code')).toBeNull();
    fireEvent.change(screen.getByLabelText('Percent off'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    await screen.findByText('Promo code saved.');
    const save = call.mock.calls.find(([, body]) => body.action === 'savePromoCode')[1];
    expect(save.create).toBe(false);
    expect(save.promo).toMatchObject({ code: 'EARLY', value: 25, maxUses: 10 });
    expect(save.promo).not.toHaveProperty('used');

    fireEvent.click(within(screen.getByRole('listitem', { name: 'PRESS' })).getByRole('button', { name: 'Delete PRESS' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete code' }));
    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'PRESS' })).not.toBeInTheDocument());
    expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', { action: 'deletePromoCode', code: 'PRESS' });
  });

  it('sends the code as opened and keeps the typing when someone else changed it', async () => {
    const { call } = setup([EARLY]);
    const early = await screen.findByRole('listitem', { name: 'EARLY' });
    fireEvent.click(within(early).getByRole('button', { name: 'Edit EARLY' }));
    const base = call.getMockImplementation();
    call.mockImplementation(async (name, body) => {
      if (body.action === 'promoCodes') return { codes: [{ ...EARLY, value: 30 }] };
      if (body.action === 'savePromoCode') {
        throw Object.assign(new Error('Someone else changed this.'), { status: 409, code: 'edit-conflict', conflict: { fields: ['value'] } });
      }
      return base(name, body);
    });
    fireEvent.change(screen.getByLabelText('Percent off'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    const save = call.mock.calls.find(([, body]) => body.action === 'savePromoCode')[1];
    expect(save.expected).toEqual({ code: 'EARLY', kind: 'percent', value: 20, ticketTypeIds: [], addOnIds: [], maxUses: 10, maxPerOrder: null, startsAt: null, endsAt: EARLY.endsAt, active: true });
    expect(screen.getByLabelText('Percent off')).toHaveValue('25');
    await within(screen.getByRole('listitem', { name: 'EARLY' })).findByText('30% off each ticket');
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Percent off')).toHaveValue('30');
    expect(screen.queryByText('Someone else changed this while you were editing')).toBeNull();
  });

  it('saves the form as it is now when the person saves theirs over a conflict', async () => {
    const { call } = setup([EARLY]);
    const early = await screen.findByRole('listitem', { name: 'EARLY' });
    fireEvent.click(within(early).getByRole('button', { name: 'Edit EARLY' }));
    const base = call.getMockImplementation();
    let refused = false;
    call.mockImplementation(async (name, body) => {
      if (body.action === 'promoCodes') return { codes: [{ ...EARLY, value: 30 }] };
      if (body.action === 'savePromoCode' && !refused) {
        refused = true;
        throw Object.assign(new Error('Someone else changed this.'), { status: 409, code: 'edit-conflict', conflict: { fields: ['value'] } });
      }
      return base(name, body);
    });
    fireEvent.change(screen.getByLabelText('Percent off'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save promo code' }));
    await screen.findByText('Someone else changed this while you were editing');
    fireEvent.change(screen.getByLabelText('Percent off'), { target: { value: '35' } });
    fireEvent.click(screen.getByText('See their version'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save mine anyway' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save mine anyway' }));
    await screen.findByText('Promo code saved.');
    const retry = call.mock.calls.filter(([, body]) => body.action === 'savePromoCode')[1][1];
    expect(retry.promo.value).toBe(35);
    expect(retry.expected).toMatchObject({ value: 30, maxUses: 10 });
  });
});
