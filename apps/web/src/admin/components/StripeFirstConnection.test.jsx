import { webcrypto } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportClientError } from '../../lib/clientErrorReport.js';
import { resetListenerFailureReportsForTest } from '../useListenerFailureReport.js';
import StripeFirstConnection from './StripeFirstConnection.jsx';

let auth;
let eventConfig;
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => auth }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig }) }));

vi.mock('../../lib/errorReporting.js', async (importOriginal) => ({ ...(await importOriginal()), isClientErrorReportingEnabled: () => true }));
vi.mock('../../lib/clientErrorReport.js', async (importOriginal) => ({ ...(await importOriginal()), reportClientError: vi.fn(async () => true) }));

const STRIPE_PAGE = 'https://connect.stripe.com/oauth/authorize?state=site_x';
const at = (state, displayName = 'NC Local') => ({ provider: 'manual', start: state ? { state, displayName } : null });
const failure = (code, message) => Object.assign(new Error(message), { code });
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
    resetListenerFailureReportsForTest();
    reportClientError.mockClear();
    window.history.replaceState(null, '', '/admin/ticketing');
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('says what changes before it opens Stripe', async () => {
    const { goTo, actions } = show({ stripeStart: at(null), startStripe: { url: STRIPE_PAGE } });
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Stripe' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Change to Stripe ticket sales?' }));
    dialog.getByText('Tickets that you imported stay valid at check-in, and you can go on importing spreadsheets.');
    dialog.getByText(/To use only your spreadsheet, leave them off\.$/);
    dialog.getByText(/^People can no longer register with an account alone\./);
    dialog.getByText('You cannot undo this change here.');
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
    await screen.findByText('You did not connect a Stripe account. Nothing changed.');
    expect(button()).toBeInTheDocument();
  });

  it('shows the account of the Owner who was first, when this one is refused', async () => {
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&code=ac_1');
    const reads = [at(null), at('moving', 'First Newsroom')];
    show({
      get stripeStart() { return reads.length > 1 ? reads.shift() : reads[0]; },
      finishStripe: failure('another-account', 'Another Stripe account was connected to this site while you were at Stripe, so yours was not connected.'),
    });
    await screen.findByText(/so yours was not connected\.$/);
    await screen.findByText(/^The Stripe account First Newsroom is connected\./);
    expect(button()).toBeNull();
  });

  it.each([
    ['console-unavailable', 'We could not reach Event Runner Console. Try again in a few minutes.', 'moving', /The site is changing/],
    ['not-started', 'Stripe is connected, but we could not finish. Try again.', 'failed', null],
  ])('says one thing after a failure: %s', async (code, message, state, words) => {
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&code=ac_1');
    const reads = [at(null), at(state)];
    show({ get stripeStart() { return reads.length > 1 ? reads.shift() : reads[0]; }, finishStripe: failure(code, message) });
    await screen.findByText(words || message);
    await waitFor(() => expect(screen.queryAllByRole('alert').length + screen.queryAllByRole('status').length).toBe(1));
    expect(Boolean(button())).toBe(state === 'failed');
  });

  it('does not say that Stripe is connected while the Console does not answer', async () => {
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&code=ac_1');
    const down = failure('console-unavailable', 'We could not reach Event Runner Console. Try again in a few minutes.');
    const answers = { stripeStart: down, finishStripe: down };
    show(answers);
    await screen.findByText(down.message);
    expect(screen.queryByText(/connected/)).toBeNull();
    answers.stripeStart = at('moving');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText(/^The Stripe account NC Local is connected\. The site is changing/);
  });

  it('keeps the newer answer when the first read comes back after it', async () => {
    sessionStorage.setItem('stripe-connect-verifier', 'v1');
    window.history.replaceState(null, '', '/admin/ticketing#state=site_x&code=ac_1');
    const reads = [];
    show({ get stripeStart() { return new Promise((resolve) => { reads.push(resolve); }); }, finishStripe: failure('another-account', 'Yours was not connected.') });
    await waitFor(() => expect(reads).toHaveLength(2));
    await act(async () => reads[1](at('moving', 'First Newsroom')));
    await act(async () => reads[0](at(null)));
    expect(screen.getByText(/^The Stripe account First Newsroom is connected\./)).toBeInTheDocument();
    expect(button()).toBeNull();
  });

  it('closes the question when another Owner was first, and moves the focus to the answer', async () => {
    const reads = [at(null), at('moving', 'First Newsroom')];
    show({ get stripeStart() { return reads.length > 1 ? reads.shift() : reads[0]; }, startStripe: failure('already-connected', 'This site already has a Stripe account. Reload the page.') });
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Stripe' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe' }));
    const notice = await screen.findByText(/^The Stripe account First Newsroom is connected\./);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toContainElement(notice);
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the state in view when checks fail, and reports it', async () => {
    vi.useFakeTimers();
    const answers = { stripeStart: at('changing') };
    show(answers);
    await act(() => vi.advanceTimersByTimeAsync(0));
    answers.stripeStart = failure('unreachable', 'We could not connect to Event Runner.');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(reportClientError).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(reportClientError).toHaveBeenCalledWith(expect.objectContaining({ context: { source: 'stripe-start-check', code: 'unreachable' } }));
    expect(screen.getByText(/The site is changing/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('can be used again after the Back button of the browser', async () => {
    show({ stripeStart: at(null), startStripe: { url: STRIPE_PAGE } });
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Stripe' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe' }));
    await screen.findByText('Opening Stripe…');
    act(() => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })); });
    expect(screen.getByRole('button', { name: 'Continue to Stripe' })).toBeInTheDocument();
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
    await screen.findByText(/^Stripe is not connected\. Paid ticket sales are closed\..*still changes to Stripe ticket sales with its next update\. People can then no longer register with an account alone\. To stop that, contact support\./);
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
