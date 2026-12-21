import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const state = vi.hoisted(() => ({ ticketing: {} }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: {} }) }));
vi.mock('@generated/eventConfig.js', async (importOriginal) => ({
  ...(await importOriginal()),
  get ticketing() { return state.ticketing; },
}));
vi.mock('../lib/ticketingCommerce.js', () => ({ ticketingRequest: vi.fn() }));
import { ticketingRequest } from '../lib/ticketingCommerce.js';
import { useRegistrationLink } from '../lib/useRegistrationLink.js';
import TicketPrice from './TicketPrice.jsx';

const EARLY = { name: 'Early bird', unitAmount: 2000, regularAmount: 2500, available: true, salesEndAt: null, emailEndings: [] };
const GENERAL = { name: 'General', unitAmount: 2500, regularAmount: null, available: true, salesEndAt: null, emailEndings: [] };
const CATALOG = { provider: 'stripe', catalogRevision: 1, currency: 'usd', showHomePrice: true, salesEndAt: null, ticketTypes: [GENERAL, EARLY] };
let endpoint = 0;

function Surface() {
  return <TicketPrice action={useRegistrationLink()} />;
}
const show = () => render(<MemoryRouter><Surface /></MemoryRouter>);

describe('the ticket price beside the home page button', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_FUNCTIONS_ORIGIN', `https://price-${++endpoint}.example.test`);
    state.ticketing = { provider: 'stripe', catalogPublished: true, homePrice: null };
    ticketingRequest.mockReset();
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

  it('names the cheapest ticket on sale and strikes out its regular price', async () => {
    ticketingRequest.mockResolvedValue(CATALOG);
    const { container } = show();
    expect(await screen.findByText('$20.00')).toBeVisible();
    expect(screen.getByText('Early bird')).toBeVisible();
    expect(container.querySelector('s')).toHaveTextContent('$25.00');
    expect(screen.getByText('Regular price')).toHaveClass('sr-only');
  });

  it('holds the deployed price unseen until the live catalog answers', async () => {
    state.ticketing.homePrice = { name: 'Early bird', unitAmount: 2000, regularAmount: 2500, currency: 'usd' };
    let answer;
    ticketingRequest.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { container } = show();
    expect(container.querySelector('p')).toHaveClass('invisible');
    expect(container.querySelector('p')).toHaveAttribute('aria-hidden', 'true');
    await act(async () => answer({ ...CATALOG, ticketTypes: [GENERAL] }));
    await waitFor(() => expect(container.querySelector('p')).not.toHaveClass('invisible'));
    expect(container).toHaveTextContent('General$25.00');
    expect(container.querySelector('s')).toBeNull();
  });

  it.each([
    ['the switch is off', { showHomePrice: false }],
    ['nothing is on sale', { ticketTypes: [{ ...EARLY, available: false }] }],
    ['the only price is for some email addresses', { ticketTypes: [{ ...EARLY, emailEndings: ['edu'] }] }],
  ])('shows nothing when %s', async (_when, patch) => {
    ticketingRequest.mockResolvedValue({ ...CATALOG, ...patch });
    const { container } = show();
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalled());
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
  });

  it('asks again when one sale ends and the next opens, and keeps a price up until the answer', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-03-01T12:00:00Z'));
    const change = '2027-03-01T12:00:45.000Z';
    const early = { ...EARLY, salesEndAt: change };
    const general = { ...GENERAL, salesStartAt: change };
    ticketingRequest.mockResolvedValueOnce({ ...CATALOG, ticketTypes: [early, { ...general, available: false }] });
    const { container } = show();
    await act(async () => {});
    expect(container).toHaveTextContent('Early bird');
    expect(ticketingRequest).toHaveBeenCalledTimes(1);
    let answer;
    ticketingRequest.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(ticketingRequest).toHaveBeenCalledTimes(2);
    expect(container).toHaveTextContent('Early bird');
    await act(async () => answer({ ...CATALOG, ticketTypes: [{ ...early, available: false }, general] }));
    expect(container).toHaveTextContent('General$25.00');
    expect(container).not.toHaveTextContent('Early bird');
    await act(async () => vi.advanceTimersByTime(180_000));
    expect(ticketingRequest).toHaveBeenCalledTimes(2);
  });
});
