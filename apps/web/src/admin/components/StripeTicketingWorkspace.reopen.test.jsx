// The Stripe workspace as an operator sees it: a sales change from the
// summary panel saves a new catalog revision, and the open catalog editor
// must follow it when it holds no unsaved edits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ isOperator: true, user: { uid: 'operator-synthetic' } }) }));
const event = vi.hoisted(() => ({ registration: {} }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: { name: 'Synthetic event', timezone: 'UTC', ...event } }) }));

vi.mock('../../lib/errorReporting.js', async (importOriginal) => ({ ...(await importOriginal()), isClientErrorReportingEnabled: () => true }));
vi.mock('../../lib/clientErrorReport.js', async (importOriginal) => ({ ...(await importOriginal()), reportClientError: vi.fn(async () => true) }));

import { reportClientError } from '../../lib/clientErrorReport.js';
import { resetListenerFailureReportsForTest } from '../useListenerFailureReport.js';
import StripeTicketingWorkspace from './StripeTicketingWorkspace.jsx';

const TYPE = { id: 'general', name: 'General admission', description: '', unitAmount: 2500, capacity: 100, active: true, visibility: 'public', minPerOrder: 1, maxPerOrder: 10, salesStartAt: null, salesEndAt: null };
const CATALOG = { schemaVersion: 1, revision: 1, published: true, salesPaused: true, currency: 'usd', capacity: 100, maxPerOrder: 10, refundPolicy: 'Contact the organizer.', taxTreatment: 'inclusive', commercialTermsConfirmed: true, salesStartAt: null, salesEndAt: null, ticketTypes: [TYPE] };
const REBASED = 'The editor now shows the current saved catalog.';
const CHANGED = 'The saved catalog has changed. Your unsaved edits are still here; reload to use the current saved version.';

let saved;
const call = vi.fn();

beforeEach(() => {
  saved = CATALOG;
  resetListenerFailureReportsForTest();
  reportClientError.mockClear();
  call.mockReset();
  call.mockImplementation(async (_name, body) => {
    if (body.action === 'catalog') return { mode: 'test', catalog: saved, inventory: { held: 0, sold: 0 } };
    if (body.action === 'pauseSales') {
      saved = { ...saved, revision: saved.revision + 1, salesPaused: body.paused };
      return { mode: 'test', catalog: saved, inventory: { held: 0, sold: 0 } };
    }
    if (body.action === 'saveCatalog') {
      saved = { ...body.catalog, revision: saved.revision + 1 };
      return { mode: 'test', catalog: saved };
    }
    if (body.action === 'orders') return { orders: [], nextCursor: null };
    if (body.action === 'tickets') return { tickets: [], nextCursor: null };
    throw new Error(`Unexpected action: ${body.action}`);
  });
});

async function reopenSales() {
  render(<StripeTicketingWorkspace call={call} />, { wrapper: MemoryRouter });
  await screen.findByRole('heading', { name: 'Stripe sales' });
  fireEvent.click(screen.getByRole('button', { name: 'Reopen sales' }));
  const dialog = screen.getByRole('dialog', { name: 'Reopen new ticket sales?' });
  fireEvent.change(within(dialog).getByLabelText(/Reason for changing sales/), { target: { value: 'Launch approved.' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Reopen new sales' }));
  await screen.findByText('New sales enabled');
}

it('opens the order that an email to the Owners links to', async () => {
  const answer = call.getMockImplementation();
  call.mockImplementation(async (name, body) => (body.action === 'order' ? { order: { orderId: body.orderId, purchaserEmail: 'buyer@example.test' }, tickets: [], audit: [] } : answer(name, body)));
  render(<MemoryRouter initialEntries={['/admin/ticketing?order=ord-1']}><StripeTicketingWorkspace call={call} /></MemoryRouter>);
  expect(await screen.findByRole('heading', { name: 'buyer@example.test' })).toBeVisible();
  expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', { action: 'order', orderId: 'ord-1' });
});

it('says that paid tickets stay closed until Stripe allows payments, then drops the older answer', async () => {
  const account = { chargesEnabled: false, name: 'Riverside Press', missing: ['setup'] };
  let connection = { connectionEnded: true, reconnect: 'waiting', missing: ['setup'] };
  const answer = call.getMockImplementation();
  call.mockImplementation(async (name, body) => ({ ...await answer(name, body), ...connection }));
  render(<StripeTicketingWorkspace call={call} account={account} />, { wrapper: MemoryRouter });
  expect(await screen.findByText(/the account cannot take payments yet/)).toHaveTextContent('The account is not set up yet.');
  fireEvent.click(screen.getByRole('button', { name: 'Reopen sales' }));
  const dialog = screen.getByRole('dialog', { name: 'Reopen new ticket sales?' });
  expect(dialog).toHaveTextContent('Paid tickets stay closed for now. The Stripe sales panel says why.');
  fireEvent.change(within(dialog).getByLabelText(/Reason for changing sales/), { target: { value: 'Launch approved.' } });
  connection = { connectionEnded: false, reconnect: null };
  fireEvent.click(within(dialog).getByRole('button', { name: 'Reopen new sales' }));
  expect(await screen.findByText(/Stripe is connected and allows payments/)).toBeVisible();
  expect(screen.getByText('New sales enabled')).toBeVisible();
  expect(screen.queryByText(/does not allow payments on this account/)).not.toBeInTheDocument();
});

it('checks the connection while the rest of the page stays as it is, and reports checks that keep failing', async () => {
  vi.useFakeTimers();
  try {
    let missing = ['bank', 'terms'];
    let fails = false;
    const answer = call.getMockImplementation();
    call.mockImplementation(async (name, body) => {
      if (fails && body.action === 'catalog') throw new Error('We could not connect to Event Runner.');
      return { ...await answer(name, body), connectionEnded: true, reconnect: 'waiting', missing };
    });
    render(<StripeTicketingWorkspace call={call} />, { wrapper: MemoryRouter });
    await act(() => vi.advanceTimersByTimeAsync(0));
    const reads = () => call.mock.calls.filter(([, { action }]) => ['orders', 'tickets'].includes(action)).length;
    const before = reads();
    expect(screen.getByText(/Stripe still needs a bank account for payouts and agreement/)).toBeVisible();
    missing = ['terms'];
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.getByText(/Stripe still needs agreement to Stripe’s terms\./)).toBeVisible();
    fails = true;
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(reportClientError).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(reportClientError).toHaveBeenCalledWith(expect.objectContaining({ context: { source: 'stripe-connection-check', code: null } }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(reads()).toBe(before);
  } finally { vi.useRealTimers(); }
});

describe('catalog editor after a sales change', () => {
  it('follows the new saved catalog without a warning when the editor holds no edits', async () => {
    await reopenSales();
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Ticket sales' })).toBeChecked());
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discard unsaved edits and reload catalog' })).not.toBeInTheDocument();
    // The flipped checkbox is explained in a status line.
    expect(screen.getByText(REBASED)).toHaveAttribute('role', 'status');
    const submit = screen.getByRole('button', { name: 'Save ticket settings' });
    expect(submit).toHaveAttribute('aria-disabled', 'false');
    // A save from the rebased editor keeps sales open and names the new revision.
    fireEvent.click(submit);
    await screen.findByText('Catalog saved. Existing orders keep the prices they were issued with.');
    const write = call.mock.calls.map(([, body]) => body).find((body) => body.action === 'saveCatalog');
    expect(write).toMatchObject({ expectedRevision: 2, catalog: { salesPaused: false } });
  });

  it('keeps the warning and the unsaved edits when the editor holds real changes', async () => {
    render(<StripeTicketingWorkspace call={call} />, { wrapper: MemoryRouter });
    await screen.findByRole('heading', { name: 'Stripe sales' });
    fireEvent.change(screen.getByLabelText('Ticket name'), { target: { value: 'Unsaved early bird' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reopen sales' }));
    const dialog = screen.getByRole('dialog', { name: 'Reopen new ticket sales?' });
    fireEvent.change(within(dialog).getByLabelText(/Reason for changing sales/), { target: { value: 'Launch approved.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reopen new sales' }));
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(screen.getByLabelText('Ticket name')).toHaveValue('Unsaved early bird');
    expect(screen.queryByText(REBASED)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save ticket settings' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('treats an edit typed back to the saved value as no edit', async () => {
    render(<StripeTicketingWorkspace call={call} />, { wrapper: MemoryRouter });
    await screen.findByRole('heading', { name: 'Stripe sales' });
    fireEvent.change(screen.getByLabelText('Price (USD)'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Price (USD)'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reopen sales' }));
    const dialog = screen.getByRole('dialog', { name: 'Reopen new ticket sales?' });
    fireEvent.change(within(dialog).getByLabelText(/Reason for changing sales/), { target: { value: 'Launch approved.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reopen new sales' }));
    await screen.findByText('New sales enabled');
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Ticket sales' })).toBeChecked());
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
  });
});

it('sends the revision the question was asked about, and shows the refusal with the page read again', async () => {
  const message = 'Someone changed this since you opened it, so nothing was changed. Ticket sales are paused now. Go back and check the ticket settings, then try again.';
  const answer = call.getMockImplementation();
  call.mockImplementation(async (name, body) => {
    if (body.action === 'pauseSales') throw Object.assign(new Error(message), { status: 409, code: 'stale-confirmation' });
    return answer(name, body);
  });
  render(<StripeTicketingWorkspace call={call} />, { wrapper: MemoryRouter });
  await screen.findByRole('heading', { name: 'Stripe sales' });
  fireEvent.click(screen.getByRole('button', { name: 'Reopen sales' }));
  const dialog = screen.getByRole('dialog', { name: 'Reopen new ticket sales?' });
  fireEvent.change(within(dialog).getByLabelText(/Reason for changing sales/), { target: { value: 'Launch approved.' } });
  const reads = call.mock.calls.filter(([, body]) => body.action === 'catalog').length;
  fireEvent.click(within(dialog).getByRole('button', { name: 'Reopen new sales' }));
  expect(await within(dialog).findByText(message)).toBeInTheDocument();
  expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', { action: 'pauseSales', paused: false, expectedRevision: 1, reason: 'Launch approved.' });
  await waitFor(() => expect(call.mock.calls.filter(([, body]) => body.action === 'catalog').length).toBeGreaterThan(reads));
});

describe('after the closing date of registration', () => {
  beforeEach(() => { event.registration = { closesAt: '2025-03-01T18:00' }; });
  afterEach(() => { event.registration = {}; });

  it('says that the date closes sales, not that new sales are enabled', async () => {
    saved = { ...CATALOG, salesPaused: false };
    render(<StripeTicketingWorkspace call={call} />, { wrapper: MemoryRouter });
    expect(await screen.findByText('New sales closed')).toBeInTheDocument();
    expect(screen.queryByText('New sales enabled')).not.toBeInTheDocument();
    expect(screen.getByText(/^The “Registration closes” date has passed, so visitors cannot buy tickets\. An operator can still issue complimentary tickets\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Event settings' })).toHaveAttribute('href', '/admin/settings');
    expect(screen.queryByText(/^Disconnecting Stripe/)).not.toBeInTheDocument();
  });

  it('does not promise new sales when staff reopen them', async () => {
    render(<StripeTicketingWorkspace call={call} />, { wrapper: MemoryRouter });
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen sales' }));
    const dialog = screen.getByRole('dialog', { name: 'Reopen new ticket sales?' });
    expect(within(dialog).getByText('Visitors still cannot buy tickets, because registration has closed.')).toBeInTheDocument();
  });
});

describe('ticket switches that are off', () => {
  it.each([
    [{ published: false, salesPaused: true }, ['Publish tickets', 'Ticket sales']],
    [{ published: false, salesPaused: false }, ['Publish tickets']],
    [{ published: true, salesPaused: true }, ['Ticket sales']],
    [{ published: true, salesPaused: false }, []],
  ])('are named and open at the switch for %o', async (switches, off) => {
    saved = { ...CATALOG, ...switches };
    render(<StripeTicketingWorkspace call={call} />, { wrapper: MemoryRouter });
    await screen.findByText('Test mode');
    expect(screen.queryAllByText(/Visitors cannot buy tickets/)).toHaveLength(off.length ? 1 : 0);
    for (const label of ['Publish tickets', 'Ticket sales']) {
      const go = screen.queryByRole('button', { name: label });
      if (!off.includes(label)) { expect(go).toBeNull(); continue; }
      fireEvent.click(go);
      expect(screen.getByRole('switch', { name: label })).toBeVisible();
      expect(screen.getByRole('switch', { name: label })).toHaveFocus();
    }
  });
});
