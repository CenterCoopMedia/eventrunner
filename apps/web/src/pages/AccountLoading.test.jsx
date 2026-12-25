import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import DeferredPage from '../components/DeferredPage.jsx';
import MyTicketsRoute from '../components/MyTicketsRoute.jsx';
import MyTickets from './MyTickets.jsx';
import TicketStatus from './TicketStatus.jsx';
import MyChangeRequests from './MyChangeRequests.jsx';
import { withAuthGate } from '../components/AuthGate.jsx';
import { ToastProvider } from '../contexts/ToastContext.jsx';

const state = vi.hoisted(() => ({ user: null, loading: false, tickets: vi.fn(), changes: vi.fn() }));
vi.mock('../contexts/AuthContext.jsx', async (original) => ({
  ...await original(), useAuth: () => ({ user: state.user, loading: state.loading }),
}));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ profile: null, attendeeAccess: false }) }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig: { historicalDemo: false, name: 'Test event', timezone: 'UTC' }, features: { changeRequests: true } }),
}));
vi.mock('../lib/ticketingCommerce.js', async (original) => ({ ...await original(), ticketingRequest: state.tickets }));
vi.mock('../lib/changeRequestApi.js', async (original) => ({ ...await original(), listMyChangeRequests: state.changes }));
vi.mock('../lib/fieldVitals.js', async (original) => ({ ...await original(), reportHeldUp: vi.fn() }));

const READER = { uid: 'reader', email: 'reader@example.test', emailVerified: true };
// Every public route has a navigation attempt (App keys it on the pathname),
// so each case renders behind DeferredPage as it does on the site. The wait
// speaks in its own region; the route says the result once in its region.
const CASES = [
  { name: 'tickets', Page: MyTickets, path: '/tickets/mine', route: 'your tickets', label: 'Loading your tickets…', region: 'Tickets',
    minute: 'This is taking longer than a minute.', retry: 'Try again',
    result: { tickets: [], nextCursor: null }, ready: 'No tickets found for this account', completion: 'You have no tickets for this account.' },
  { name: 'order', waitLeaves: true, Page: TicketStatus, path: '/tickets/status?orderId=order-1', route: 'order status', label: 'Loading your order…', region: 'Order status content',
    minute: 'We don’t know your order status yet.', retry: 'Check again',
    result: { orderId: 'order-1', status: 'free', paymentStatus: 'succeeded', totalAmount: 0, currency: 'usd', lines: [], tickets: [] }, ready: 'Your order is confirmed',
    completion: 'Finished loading order status.' },
  { name: 'change requests', Page: MyChangeRequests, path: '/profile/change-requests', route: 'your change requests', label: 'Loading your change requests…', region: 'Change requests',
    minute: 'We haven’t received a result after a minute. You can keep waiting.',
    result: { ok: true, requests: [] }, ready: 'You have not sent a change request.', completion: 'Your change requests are ready.' },
];

let finish;
beforeEach(() => {
  localStorage.clear();
  state.user = READER; state.loading = false;
  const pending = new Promise((resolve) => { finish = resolve; });
  state.tickets.mockReset().mockReturnValue(pending);
  state.changes.mockReset().mockReturnValue(pending);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
});
afterEach(() => vi.useRealTimers());

// Each page waits for sign-in behind its route's gate, as routes.jsx wraps it.
const GATED = new Map([MyTickets, TicketStatus, MyChangeRequests].map((Page) => [Page, withAuthGate(Page)]));
function tree({ Page, path, route }) {
  const Route = Page === MyTickets ? MyTicketsRoute : DeferredPage;
  return (
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider><Route component={GATED.get(Page)} label={route} routeKey={path} /></ToastProvider>
    </MemoryRouter>
  );
}
const routeStatus = () => document.querySelector('[data-route-result]');
const waitStatus = () => screen.queryByRole('status');

it('announces only the error when refreshing a loaded ticket list fails', async () => {
  const page = CASES[0];
  render(tree(page));
  act(() => vi.advanceTimersByTime(1000));
  await act(async () => finish(page.result));
  // The page's region said the wait, so it says the result (#957).
  expect(waitStatus()).toHaveTextContent(page.completion);
  expect(routeStatus()).toBeEmptyDOMElement();

  let failRefresh;
  state.tickets.mockReturnValueOnce(new Promise((_, reject) => { failRefresh = reject; }));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh tickets' }));
  act(() => vi.advanceTimersByTime(1000));
  await act(async () => failRefresh(new Error('Could not refresh tickets.')));

  expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh tickets.');
  expect(waitStatus()).toBeEmptyDOMElement();
  expect(routeStatus()).toBeEmptyDOMElement();
  expect(screen.getByText(page.ready, { exact: true })).toBeInTheDocument();
});

describe.each(CASES)('$name loading feedback', (page) => {
  it('names the wait, escalates outside the busy content and says the result once when the read resolves', async () => {
    render(tree(page));
    // The tickets read loads its module on first use (lib/ticketingOnDemand.js).
    await act(() => import('../lib/ticketingCommerce.js'));
    const status = waitStatus();
    const region = screen.getByRole('region', { name: page.region });
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(status.closest('.loading-state')).toHaveAttribute('data-loading-stage', 'initial');
    expect(status).toBeEmptyDOMElement();
    expect(screen.getByText(page.label)).toBeVisible();
    act(() => vi.advanceTimersByTime(1000));
    expect(status.closest('.loading-state')).toHaveAttribute('data-loading-stage', 'active');
    expect(status.textContent).toBe(page.label);
    act(() => vi.advanceTimersByTime(9000));
    expect(status.textContent).toBe('This is taking longer than usual. We’re still waiting for a response.');
    act(() => vi.advanceTimersByTime(50000));
    expect(status).toHaveTextContent(page.minute);
    if (page.retry) expect(screen.getByRole('button', { name: page.retry })).toBeVisible();
    if (page.name === 'order') expect(region).toHaveAttribute('aria-busy', 'false');
    expect(state.tickets.mock.calls.length + state.changes.mock.calls.length).toBe(1);
    expect(routeStatus()).toBeEmptyDOMElement();

    await act(async () => finish(page.result));
    // The region that said the wait says the result, once; the order page
    // removes its wait with the wait, so there the route says it (#957).
    expect(page.waitLeaves ? routeStatus() : status).toHaveTextContent(page.completion);
    if (!page.waitLeaves) expect(routeStatus()).toBeEmptyDOMElement();
    expect([...document.querySelectorAll('[aria-live]')].filter((element) => element.textContent === page.completion)).toHaveLength(1);
    expect(screen.queryByText(page.label)).not.toBeInTheDocument();
    expect(region).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByText(page.ready, { exact: true })).toBeInTheDocument();
  });

  it('names the data wait after sign-in and keeps the original deadline', async () => {
    state.user = null; state.loading = true;
    const view = render(tree(page));
    const auth = waitStatus();
    expect(auth).toBeEmptyDOMElement();
    act(() => vi.advanceTimersByTime(1000));
    expect(auth.textContent).toBe('Checking your sign-in…');
    act(() => vi.advanceTimersByTime(29_000));
    expect(auth).toHaveTextContent('This is taking longer than usual.');
    expect(state.tickets).not.toHaveBeenCalled();
    expect(state.changes).not.toHaveBeenCalled();

    state.user = READER; state.loading = false;
    view.rerender(tree(page));
    expect(screen.queryByText('Checking your sign-in…')).toBeNull();
    expect(screen.getByText(page.label)).toBeVisible();
    const data = waitStatus();
    expect(data.closest('.loading-state')).toHaveAttribute('data-loading-stage', 'slow');
    expect(data.closest('[aria-busy="true"]')).toBeNull();
    expect(data).toBeEmptyDOMElement();
    expect(data.closest('.loading-state').querySelector('.loading-status__detail')).toHaveTextContent('This is taking longer than usual.');
    act(() => vi.advanceTimersByTime(29_999));
    if (page.retry) expect(screen.queryByRole('button', { name: page.retry })).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(data).toHaveTextContent(page.minute);
    if (page.retry) expect(screen.getByRole('button', { name: page.retry })).toBeVisible();
    await act(async () => finish(page.result));
    // The data wait's region said the last line, so it says the result,
    // once; on the order page that region has gone, so the route says it.
    expect(page.waitLeaves ? routeStatus() : data).toHaveTextContent(page.completion);
    if (!page.waitLeaves) expect(routeStatus()).toBeEmptyDOMElement();
    expect([...document.querySelectorAll('[aria-live]')].filter((element) => element.textContent === page.completion)).toHaveLength(1);
    expect(screen.queryByText(page.label)).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: page.region })).toHaveAttribute('aria-busy', 'false');
  });
});

// #957: one result line per route, only for content, never for a fast load.
describe('route result', () => {
  function record() {
    const spoken = [];
    const observer = new MutationObserver(() => {
      for (const region of document.querySelectorAll('[aria-live]')) {
        if (region.textContent && !spoken.includes(region.textContent)) spoken.push(region.textContent);
      }
    });
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    return { spoken, stop: () => observer.disconnect() };
  }

  it('says ready once when a quick read follows a long sign-in check', async () => {
    const page = CASES[2];
    state.user = null; state.loading = true;
    const log = record();
    const view = render(tree(page));
    await act(async () => vi.advanceTimersByTime(2000));
    state.user = READER; state.loading = false;
    view.rerender(tree(page));
    await act(async () => vi.advanceTimersByTime(100));
    await act(async () => finish(page.result));
    await act(async () => vi.advanceTimersByTime(60_000));
    log.stop();
    expect(log.spoken).toEqual(['Checking your sign-in…', page.completion]);
  });

  // A long sign-in check that ends on a way to sign in says so, once (#957).
  const UNVERIFIED = {
    tickets: 'Sign in with an emailed code to verify your ticket email.',
    order: 'A verified email is required to view an order. Sign in with an emailed code.',
    'change requests': 'Sign in with an emailed code to see your change requests.',
  };
  describe.each(CASES)('$name after a long sign-in check', (page) => {
    it.each([
      ['signed out', null, 'Sign-in options are ready.'],
      ['with an unverified email', { ...READER, emailVerified: false }, UNVERIFIED[page.name]],
    ])('says what a reader %s can do', async (_, user, line) => {
      state.user = null; state.loading = true;
      const log = record();
      const view = render(tree(page));
      await act(async () => vi.advanceTimersByTime(2000));
      state.user = user; state.loading = false;
      view.rerender(tree(page));
      await act(async () => vi.advanceTimersByTime(1000));
      log.stop();
      expect(log.spoken).toEqual(['Checking your sign-in…', line]);
      expect(routeStatus()).toHaveTextContent(line);
    });
  });

  it('says no ready line when the read fails', async () => {
    const page = CASES[2];
    const log = record();
    render(tree(page));
    await act(async () => vi.advanceTimersByTime(2000));
    await act(async () => finish({ ok: false, error: 'Your change requests could not be loaded.' }));
    await act(async () => vi.advanceTimersByTime(1000));
    log.stop();
    expect(screen.getByRole('alert')).toHaveTextContent('Your change requests could not be loaded.');
    expect(routeStatus()).toBeEmptyDOMElement();
    expect(log.spoken).toEqual([page.label]);
  });

  it('says nothing for a fast load', async () => {
    const page = CASES[2];
    const log = record();
    render(tree(page));
    await act(async () => vi.advanceTimersByTime(100));
    await act(async () => finish(page.result));
    await act(async () => vi.advanceTimersByTime(1000));
    log.stop();
    expect(screen.getByText(page.ready, { exact: true })).toBeInTheDocument();
    expect(log.spoken).toEqual([]);
  });
});
