import { webcrypto } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import StripeReconnect from './StripeReconnect.jsx';

const ENDED = { connectionEnded: true, reconnect: null };
const STRIPE_PAGE = 'https://connect.stripe.com/oauth/authorize?state=site_x';
const button = () => screen.queryByRole('button', { name: 'Connect Stripe again' });

function show(props = {}) {
  const all = { call: vi.fn(), data: ENDED, isOperator: true, onData: vi.fn(), onRefresh: vi.fn(), goTo: vi.fn(), ...props };
  const view = render(<StripeReconnect {...all} />);
  return { ...all, update: (more) => view.rerender(<StripeReconnect {...all} {...more} />) };
}

describe('StripeReconnect', () => {
  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
    sessionStorage.clear();
    window.history.replaceState(null, '', '/admin/ticketing');
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('sends an Owner to Stripe and keeps the secret in this tab', async () => {
    const { call, goTo } = show({ call: vi.fn().mockResolvedValue({ url: STRIPE_PAGE }) });
    fireEvent.click(button());
    await waitFor(() => expect(goTo).toHaveBeenCalledWith(STRIPE_PAGE));
    const [name, body] = call.mock.calls[0];
    const verifier = sessionStorage.getItem('stripe-connect-verifier');
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const hash = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('hex');
    expect([name, body]).toEqual(['ticketingCommerceAdmin', {
      action: 'startStripe', verifierHash: hash, returnUrl: `${window.location.origin}/admin/ticketing`,
    }]);
  });

  it('gives an Editor the sentence and no button', () => {
    show({ isOperator: false });
    expect(screen.getByRole('status')).toHaveTextContent('An Owner can connect Stripe again.');
    expect(button()).toBeNull();
  });

  it('finishes after Stripe, once, and takes the code out of the address', async () => {
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing?a=1#state=site_x&code=ac_1');
    const result = { ...ENDED, reconnect: 'moving', connected: true };
    const { call, onData, update } = show({ call: vi.fn().mockResolvedValue(result) });
    expect(window.location.href).toMatch(/\/admin\/ticketing\?a=1$/);
    await waitFor(() => expect(onData).toHaveBeenCalledWith(result));
    update({ data: result });
    expect(call.mock.calls).toEqual([['ticketingCommerceAdmin', { action: 'finishStripe', verifier: 'v1', state: 'site_x', code: 'ac_1' }]]);
    expect(sessionStorage.length).toBe(0);
    expect(screen.getByRole('status')).toHaveTextContent('Paid ticket sales stay closed while we check the account.');
  });

  it('says so when the Owner said no at Stripe or the console refused', async () => {
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&denied=1');
    const { call } = show({ call: vi.fn().mockResolvedValue({ ...ENDED, connected: false }) });
    expect(await screen.findByRole('alert')).toHaveTextContent('Stripe was not connected. Paid ticket sales are still closed.');
    expect(call.mock.calls[0][1]).toEqual({ action: 'finishStripe', verifier: 'v1', state: 'site_x', denied: true });
    call.mockRejectedValue(new Error('That is a different Stripe account.'));
    fireEvent.click(button());
    expect(await screen.findByText('That is a different Stripe account.')).toBeVisible();
    expect(button()).toBeEnabled();
  });

  it('keeps the answer while the access check failed, and finishes after it', async () => {
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&code=ac_1');
    const { call, update } = show({ isOperator: false, tierKnown: false, call: vi.fn().mockResolvedValue({ ...ENDED, reconnect: 'moving', connected: true }) });
    expect(window.location.hash).toBe('#state=site_x&code=ac_1');
    update({ isOperator: true, tierKnown: true });
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', { action: 'finishStripe', verifier: 'v1', state: 'site_x', code: 'ac_1' }));
    expect(window.location.hash).toBe('');
  });

  it('sends nothing for an Editor, another tab or another page fragment', async () => {
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&code=ac_1');
    const other = show();
    expect(await screen.findByRole('alert')).toHaveTextContent('another tab or browser');
    expect(other.call).not.toHaveBeenCalled();
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&code=ac_1');
    const editor = show({ isOperator: false });
    expect(window.location.hash).toBe('');
    window.history.replaceState(null, '', '/admin/ticketing#orders');
    const plain = show();
    expect(window.location.hash).toBe('#orders');
    expect([...editor.call.mock.calls, ...plain.call.mock.calls]).toEqual([]);
  });

  it('looks again while Stripe is checked, and says when sales are open', () => {
    vi.useFakeTimers();
    const { onRefresh, update } = show({ data: { ...ENDED, reconnect: 'moving' } });
    act(() => { vi.advanceTimersByTime(61_000); });
    expect(onRefresh).toHaveBeenCalledTimes(2);
    update({ data: { ...ENDED, reconnect: 'waiting', missing: ['bank', 'terms'] } });
    expect(screen.getByRole('status')).toHaveTextContent(/so visitors cannot buy paid tickets\. Stripe still needs a bank account for payouts and agreement to Stripe’s terms\. Add this in your Stripe Dashboard\.$/);
    expect(screen.getByRole('link', { name: 'Stripe Dashboard' })).toBeVisible();
    expect(button()).toBeNull();
    update({ data: { ...ENDED, reconnect: 'failed' } });
    expect(screen.getByRole('status')).toHaveTextContent('we could not finish');
    expect(button()).toBeVisible();
    update({ data: { connectionEnded: false, reconnect: null } });
    expect(screen.getByRole('status')).toHaveTextContent('Stripe is connected and allows payments.');
    onRefresh.mockClear();
    act(() => { vi.advanceTimersByTime(61_000); });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it.each([
    [[], 'Your Stripe Dashboard says what is missing.'],
    [['setup'], 'The account is not set up yet. Finish it in your Stripe Dashboard.'],
    [['review'], 'Stripe is checking the details of the account. Your Stripe Dashboard says when it is done.'],
    [['refused'], 'Stripe does not accept this account. Your Stripe Dashboard says why. To use another Stripe account, contact support.'],
    [['person', 'other'], 'Stripe still needs details about the person responsible for the account and other details. Add this in your Stripe Dashboard.'],
  ])('says what Stripe still wants: %s', (missing, text) => {
    show({ data: { ...ENDED, reconnect: 'waiting', missing } });
    expect(screen.getByRole('status').textContent.endsWith(text)).toBe(true);
  });

  it('promises that sales open by themselves only when ticket sales are on', () => {
    const type = { id: 'general', unitAmount: 2500, active: true, visibility: 'public' };
    const catalog = { published: true, salesPaused: false, ticketTypes: [type] };
    const { update } = show({ data: { ...ENDED, reconnect: 'waiting', missing: ['bank'], catalog } });
    const promise = /Paid ticket sales then open without another step here\.$/;
    expect(screen.getByRole('status')).toHaveTextContent(promise);
    update({ data: { ...ENDED, reconnect: 'waiting', missing: ['bank'], catalog: { ...catalog, salesPaused: true } } });
    expect(screen.getByRole('status')).not.toHaveTextContent(promise);
    update({ data: { ...ENDED, reconnect: 'waiting', missing: ['refused'], catalog } });
    expect(screen.getByRole('status')).not.toHaveTextContent(promise);
  });

  it('leaves Stripe\'s questions to an Owner', () => {
    show({ isOperator: false, data: { ...ENDED, reconnect: 'waiting', missing: ['bank'] } });
    expect(screen.getByRole('status')).toHaveTextContent('Stripe still needs a bank account for payouts. An Owner can see this in the Stripe Dashboard.');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('promises no ticket sales after registration has closed', () => {
    const { update } = show({ closed: true });
    expect(screen.getByRole('status')).not.toHaveTextContent(/Free tickets|open paid sales/);
    expect(button()).toBeVisible();
    update({ data: { ...ENDED, reconnect: 'waiting' } });
    expect(screen.getByRole('status')).not.toHaveTextContent('without another step here');
    update({ data: { connectionEnded: false, reconnect: null } });
    expect(screen.getByRole('status')).toHaveTextContent('Stripe is connected. Visitors cannot buy tickets, because registration has closed.');
  });

  it('shows nothing on a site whose connection never ended', () => {
    show({ data: { connectionEnded: false, reconnect: null } });
    expect(screen.queryByRole('status')).toBeNull();
  });
});
