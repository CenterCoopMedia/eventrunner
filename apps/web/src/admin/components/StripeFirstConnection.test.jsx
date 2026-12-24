import { webcrypto } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import StripeFirstConnection from './StripeFirstConnection.jsx';

let auth;
let eventConfig;
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => auth }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig }) }));

const STRIPE_PAGE = 'https://connect.stripe.com/oauth/authorize?state=site_x';
const at = (state, displayName = 'NC Local') => ({ provider: 'manual', start: state ? { state, displayName } : null });
const button = () => screen.queryByRole('button', { name: 'Connect Stripe' });

function show(answers) {
  const call = vi.fn(async (_name, { action }) => {
    const answer = answers[action];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const props = { call, onOpen: vi.fn(), goTo: vi.fn() };
  render(<StripeFirstConnection {...props} />);
  return { ...props, actions: () => call.mock.calls.map(([, { action }]) => action) };
}

describe('StripeFirstConnection', () => {
  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
    auth = { isOperator: true, adminTier: 'operator' };
    eventConfig = { historicalDemo: false };
    sessionStorage.clear();
    window.history.replaceState(null, '', '/admin/ticketing');
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('says what changes before it opens Stripe', async () => {
    const { goTo, actions } = show({ stripeStart: at(null), startStripe: { url: STRIPE_PAGE } });
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Stripe' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Change to Stripe ticket sales?' }));
    dialog.getByText('Tickets that you imported stay valid at check-in.');
    dialog.getByText('You cannot change back to spreadsheet tickets here.');
    expect(actions()).toEqual(['stripeStart']);
    fireEvent.click(dialog.getByRole('button', { name: 'Continue to Stripe' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith(STRIPE_PAGE));
  });

  it('shows the server\'s reason in the question', async () => {
    show({ stripeStart: at(null), startStripe: new Error('Ask support to remove the limits, then connect Stripe.') });
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Stripe' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe' }));
    expect(await within(screen.getByRole('dialog')).findByText('Ask support to remove the limits, then connect Stripe.')).toBeInTheDocument();
  });

  it('finishes after Stripe and names the account', async () => {
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&code=ac_1');
    const { call } = show({ stripeStart: at(null), finishStripe: { ...at('moving'), connected: true } });
    await screen.findByText(/^The Stripe account NC Local is connected\. The site is changing/);
    expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', { action: 'finishStripe', verifier: 'v1', state: 'site_x', code: 'ac_1' });
    expect(window.location.hash).toBe('');
    expect(button()).toBeNull();
  });

  it('keeps the finished answer when an earlier read comes back late', async () => {
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&code=ac_1');
    let late;
    show({ stripeStart: new Promise((resolve) => { late = resolve; }), finishStripe: { ...at('moving'), connected: true } });
    await screen.findByText(/The site is changing/);
    await act(async () => late(at(null)));
    expect(screen.getByText(/The site is changing/)).toBeInTheDocument();
    expect(button()).toBeNull();
  });

  it('changes nothing when the Owner says no at Stripe', async () => {
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&denied=1');
    show({ stripeStart: at(null), finishStripe: { ...at(null), connected: false } });
    await screen.findByText('Stripe was not connected. Nothing changed.');
    expect(button()).toBeInTheDocument();
  });

  it.each([
    ['moving', /is changing to Stripe ticket sales/, false],
    ['changing', /is changing to Stripe ticket sales/, false],
    ['saved', /with its next update/, false],
    ['failed', /still uses spreadsheet tickets\. Try again\./, true],
  ])('says where the change is: %s', async (state, words, again) => {
    show({ stripeStart: at(state) });
    await screen.findByText(words);
    expect(Boolean(button())).toBe(again);
  });

  it('says plainly that Stripe is not connected after a disconnect, with the way back', async () => {
    show({ stripeStart: { provider: 'manual', start: { state: 'ended', changes: true, displayName: 'NC Local' } } });
    await screen.findByText(/^Stripe is not connected\. Paid ticket sales are closed\..*still changes to Stripe ticket sales with its next update/);
    fireEvent.click(screen.getByRole('button', { name: 'Connect Stripe again' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('gives an Editor the words and no button', async () => {
    auth = { isOperator: false, adminTier: 'staff' };
    show({ stripeStart: at(null) });
    await screen.findByText('An Owner can connect Stripe here.');
    expect(button()).toBeNull();
  });

  it('shows the way to Stripe ticketing when the site has changed', async () => {
    vi.useFakeTimers();
    const answers = { stripeStart: at('changing') };
    const { onOpen } = show(answers);
    await act(() => vi.advanceTimersByTimeAsync(0));
    answers.stripeStart = { provider: 'stripe', start: null };
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    fireEvent.click(screen.getByRole('button', { name: 'Show Stripe ticketing' }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('is not on a demo', () => {
    eventConfig = { historicalDemo: true };
    const { call } = show({});
    expect(screen.queryByText('Sell tickets with Stripe')).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });
});
