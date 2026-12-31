import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router';

const state = vi.hoisted(() => ({ eventConfig: {}, ticketing: { provider: null } }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: state.eventConfig }) }));
vi.mock('@generated/eventConfig.js', async (importOriginal) => ({
  ...(await importOriginal()),
  get ticketing() { return state.ticketing; },
}));
vi.mock('../lib/ticketingCommerce.js', () => ({ ticketingRequest: vi.fn() }));
import { ticketingRequest } from '../lib/ticketingCommerce.js';
import RegistrationAction from './RegistrationAction.jsx';
import { CATALOG_WAIT_MS, CATALOG_HANG_BACKSTOP_MS, takesSiteRegistrations } from '../lib/useRegistrationLink.js';

let endpoint = 0;
function Navigator() {
  const navigate = useNavigate();
  return <><button type="button" onClick={() => navigate('/travel')}>Open travel</button><button type="button" onClick={() => navigate('/faq')}>Open FAQ</button></>;
}
function persistentHeader() {
  return <MemoryRouter><RegistrationAction placement="header" /><Navigator /></MemoryRouter>;
}
const UNPUBLISHED = { provider: 'stripe', salesEnabled: false, catalogRevision: null };
const PUBLISHED = { provider: 'stripe', salesEnabled: true, catalogRevision: 1 };
const NO_LINK = { registration: { externalUrl: null, actionLabel: null } };

function surface() {
  return <MemoryRouter><RegistrationAction placement="header" /><RegistrationAction placement="lead" /></MemoryRouter>;
}

describe('registration provider destination', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_FUNCTIONS_ORIGIN', `https://functions-${++endpoint}.example.test`);
    state.eventConfig = { registration: { externalUrl: 'https://register.example.test/event', actionLabel: 'Register externally' } };
    state.ticketing = { provider: null };
    ticketingRequest.mockReset();
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

  it('uses one public lookup to replace both configured external actions with native ticketing', async () => {
    ticketingRequest.mockResolvedValue({ provider: 'stripe', salesEnabled: true, catalogRevision: 3 });
    render(surface());
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2));
    for (const link of screen.getAllByRole('link')) {
      expect(link).toHaveAttribute('href', '/tickets');
      expect(link).not.toHaveAttribute('target');
    }
    expect(screen.queryByRole('link', { name: /Register externally/ })).not.toBeInTheDocument();
    expect(ticketingRequest).toHaveBeenCalledExactlyOnceWith('ticketingCatalog');
  });

  it('takes no registrations with an account while tickets are sold through Stripe, or on an organization site', () => {
    const config = { registration: { registerAt: 'site' } };
    for (const [provider, takes] of [['none', true], ['stripe', false]]) {
      state.ticketing = { provider };
      expect(takesSiteRegistrations(config)).toBe(takes);
    }
    state.ticketing = { provider: 'none' };
    expect(takesSiteRegistrations(config, { events: true }), 'an organization site').toBe(false);
  });

  it.each([
    ['for an ended event', { days: [{ date: '2025-03-01', startTime: '09:00', endTime: '18:00' }] }],
    ['after registration closed', { registration: { closesAt: '2025-03-01T18:00' } }],
  ])('hides both placements before requesting a catalog %s', (_, event) => {
    state.ticketing = { provider: 'stripe' };
    Object.assign(state.eventConfig, { timezone: 'America/New_York', announcedAt: '2025-01-01T00:00', ...event });
    const { container } = render(surface());
    expect(container).toBeEmptyDOMElement();
    expect(ticketingRequest).not.toHaveBeenCalled();
  });

  it.each([
    ['the event end', { days: [{ date: '2025-03-01', startTime: '09:00', endTime: '18:00' }] }],
    ['the closing date', { registration: { externalUrl: 'https://register.example.test/event', actionLabel: 'Register externally', closesAt: '2025-03-01T18:01' } }],
  ])('removes registration actions when an open tab passes %s', (_, event) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-03-01T23:00:00Z'));
    state.ticketing = { provider: 'eventbrite' };
    Object.assign(state.eventConfig, { timezone: 'America/New_York', announcedAt: '2025-01-01T00:00', ...event });
    render(surface());
    expect(screen.getAllByRole('link', { name: /Register externally/ })).toHaveLength(2);
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.queryByRole('link', { name: /Register externally/ })).not.toBeInTheDocument();
  });

  it('provides a native action even when no external registration destination is configured', async () => {
    state.eventConfig = {};
    ticketingRequest.mockResolvedValue({ provider: 'stripe', salesEnabled: false, catalogRevision: 0 });
    render(surface());
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2));
    for (const link of screen.getAllByRole('link')) expect(link).toHaveClass('bg-accent');
  });

  it('leaves the native action out of the header on the ticket page only', async () => {
    ticketingRequest.mockResolvedValue(PUBLISHED);
    render(<MemoryRouter initialEntries={['/tickets']}><RegistrationAction placement="header" /><RegistrationAction placement="lead" /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'Get tickets' })).toBeInTheDocument();
    expect(document.querySelector('.site-header-cta')).toBeNull();
  });

  it('shows the configured text and outline on both native ticket links', async () => {
    state.eventConfig.registration.ticketButtonLabel = '<b>Reserve a seat</b>';
    state.eventConfig.registration.ticketButtonStyle = 'outline';
    ticketingRequest.mockResolvedValue(PUBLISHED);
    const { container } = render(surface());
    const links = await screen.findAllByRole('link', { name: '<b>Reserve a seat</b>' });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toHaveAttribute('href', '/tickets');
      expect(link).toHaveClass('bg-surface', 'border-control');
    }
    expect(container.querySelector('b')).toBeNull();
  });

  it('shows no ticket action before a Stripe catalog is published', async () => {
    state.eventConfig = NO_LINK;
    // The public catalog read answers catalogRevision null until staff publish.
    ticketingRequest.mockResolvedValue({
      provider: 'stripe', salesEnabled: false, catalogRevision: null, closedReason: 'Tickets are not on sale yet.',
    });
    render(surface());
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledExactlyOnceWith('ticketingCatalog'));
    await act(async () => {});
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('asks again on a route change once the cached answer is older than 30 seconds', async () => {
    state.eventConfig = NO_LINK;
    vi.useFakeTimers({ toFake: ['Date'] });
    ticketingRequest.mockResolvedValueOnce(UNPUBLISHED).mockResolvedValue(PUBLISHED);
    render(persistentHeader());
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    // A navigation inside the cache window reuses the answer.
    fireEvent.click(screen.getByRole('button', { name: 'Open travel' }));
    await act(async () => {});
    expect(ticketingRequest).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 31_000);
    fireEvent.click(screen.getByRole('button', { name: 'Open FAQ' }));
    expect(await screen.findByRole('link', { name: 'Get tickets' })).toHaveAttribute('href', '/tickets');
    expect(ticketingRequest).toHaveBeenCalledTimes(2);
  });

  it('asks again when the tab becomes visible once the cached answer is older than 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    ticketingRequest.mockResolvedValueOnce(UNPUBLISHED).mockResolvedValue(PUBLISHED);
    render(persistentHeader());
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledTimes(1));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(ticketingRequest).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 31_000);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(await screen.findByRole('link', { name: 'Get tickets' })).toBeInTheDocument();
    expect(ticketingRequest).toHaveBeenCalledTimes(2);
  });

  it('keeps the native action while a published catalog has paused sales or closed windows', async () => {
    ticketingRequest.mockResolvedValue({
      provider: 'stripe', salesEnabled: false, catalogRevision: 2, closedReason: 'Ticket sales are paused.',
    });
    render(surface());
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2));
  });

  it.each(['manual', 'eventbrite', 'none'])('preserves the configured external action for %s', async (provider) => {
    state.eventConfig.registration.ticketButtonLabel = 'Reserve a seat';
    state.eventConfig.registration.ticketButtonStyle = 'outline';
    ticketingRequest.mockResolvedValue({ provider });
    render(surface());
    await waitFor(() => expect(screen.getAllByRole('link', { name: /Register externally/ })).toHaveLength(2));
    for (const link of screen.getAllByRole('link')) expect(link).toHaveAttribute('href', 'https://register.example.test/event');
    expect(screen.queryByRole('link', { name: 'Get tickets' })).not.toBeInTheDocument();
  });

  it('keeps an unknown provider on the native ticket page instead of switching checkout sources during an outage', async () => {
    ticketingRequest.mockRejectedValue(new Error('Unavailable'));
    render(surface());
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2));
    for (const link of screen.getAllByRole('link')) expect(link).toHaveAttribute('href', '/tickets');
    expect(screen.queryByRole('link', { name: /Register externally/ })).not.toBeInTheDocument();
  });

  it('waits for the provider decision before presenting a competing external destination', async () => {
    let resolve;
    ticketingRequest.mockImplementation(() => new Promise((done) => { resolve = done; }));
    render(surface());
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalled());
    await act(async () => resolve({ provider: 'stripe', catalogRevision: 1 }));
    expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2);
  });

  it('holds a Stripe site\'s ticket button place on the first paint, with no link until the catalog answers', async () => {
    state.ticketing = { provider: 'stripe' };
    let resolve;
    ticketingRequest.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const { container } = render(surface());
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    const places = container.querySelectorAll('[aria-hidden="true"]');
    expect(places).toHaveLength(2);
    for (const place of places) {
      expect(place).toHaveTextContent('Get tickets');
      expect(place).toHaveClass('invisible', 'bg-accent');
    }
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalled());
    await act(async () => resolve(PUBLISHED));
    expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2);
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
  });

  it('gives up a Stripe site\'s held place when no catalog is published yet', async () => {
    state.eventConfig = NO_LINK;
    state.ticketing = { provider: 'stripe' };
    ticketingRequest.mockResolvedValue(UNPUBLISHED);
    const { container } = render(surface());
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
    await waitFor(() => expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0));
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('holds no place when the deploy found no published catalog, and still shows a catalog published since', async () => {
    // The organizer's own link waits too: the state of the deploy can be old.
    state.ticketing = { provider: 'stripe', catalogPublished: false };
    let resolve;
    ticketingRequest.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const { container } = render(surface());
    expect(container).toBeEmptyDOMElement();
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalled());
    await act(async () => resolve(PUBLISHED));
    expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2);
  });

  it('holds or drops the place by the state in the page, not by the older one of the deploy (issue 2076)', () => {
    ticketingRequest.mockImplementation(() => new Promise(() => {}));
    const served = document.createElement('meta');
    served.name = 'eventrunner-tickets';
    document.head.append(served);
    try {
      for (const [built, now, places] of [[false, true, 2], [true, false, 0]]) {
        state.ticketing = { provider: 'stripe', catalogPublished: built };
        served.content = JSON.stringify({ catalogPublished: now, homePrice: null });
        const { container, unmount } = render(surface());
        expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(places);
        unmount();
      }
    } finally {
      served.remove();
    }
  });

  it('draws no outage link past the wait when the deploy found no published catalog', async () => {
    state.eventConfig = NO_LINK;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    state.ticketing = { provider: 'stripe', catalogPublished: false };
    let resolve;
    ticketingRequest.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const { container } = render(surface());
    await act(async () => { vi.advanceTimersByTime(CATALOG_WAIT_MS + 5000); });
    expect(container).toBeEmptyDOMElement();
    await act(async () => resolve(PUBLISHED));
    expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2);
  });

  it('ends only a hung lookup after a deploy with no published catalog, at the backstop', async () => {
    state.eventConfig = NO_LINK;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    state.ticketing = { provider: 'stripe', catalogPublished: false };
    ticketingRequest.mockImplementation(() => new Promise(() => {}));
    render(surface());
    await act(async () => { vi.advanceTimersByTime(CATALOG_HANG_BACKSTOP_MS - 1); });
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2);
  });

  it('draws nothing when a slow lookup confirms the deploy\'s unpublished catalog', async () => {
    state.eventConfig = NO_LINK;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    state.ticketing = { provider: 'stripe', catalogPublished: false };
    let resolve;
    ticketingRequest.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const { container } = render(surface());
    await act(async () => { vi.advanceTimersByTime(CATALOG_WAIT_MS + 5000); });
    await act(async () => resolve(UNPUBLISHED));
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the organizer\'s own link on a Stripe site until a catalog is published, from the first paint', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    state.ticketing = { provider: 'stripe', catalogPublished: false };
    ticketingRequest.mockResolvedValueOnce(UNPUBLISHED).mockResolvedValue(PUBLISHED);
    const served = document.createElement('meta');
    served.name = 'eventrunner-tickets';
    served.content = JSON.stringify({ catalogPublished: false, homePrice: null });
    document.head.append(served);
    onTestFinished(() => served.remove());
    render(<><MemoryRouter><RegistrationAction placement="lead" /></MemoryRouter>{persistentHeader()}</>);
    const own = () => screen.getAllByRole('link', { name: /Register externally/ }).map((link) => link.getAttribute('href'));
    expect(own()).toEqual(Array(2).fill('https://register.example.test/event'));
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(own()).toHaveLength(2);
    vi.setSystemTime(Date.now() + 31_000);
    fireEvent.click(screen.getByRole('button', { name: 'Open FAQ' }));
    expect(await screen.findByRole('link', { name: 'Get tickets' })).toHaveAttribute('href', '/tickets');
  });

  it('puts the organizer\'s own link in the held place when the tickets are not published any more', async () => {
    state.ticketing = { provider: 'stripe', catalogPublished: true };
    ticketingRequest.mockResolvedValue(UNPUBLISHED);
    render(surface());
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(await screen.findAllByRole('link', { name: /Register externally/ })).toHaveLength(2);
  });

  it('shows no link that staff turned off, and none for accounts, on a Stripe site', async () => {
    state.ticketing = { provider: 'stripe', catalogPublished: false };
    ticketingRequest.mockResolvedValue(UNPUBLISHED);
    for (const registerAt of ['none', 'site']) {
      state.eventConfig = { registration: { externalUrl: 'https://register.example.test/event', registerAt } };
      const { container, unmount } = render(surface());
      await act(async () => {});
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('still draws the fallback link when the lookup fails after a deploy with no published catalog', async () => {
    state.ticketing = { provider: 'stripe', catalogPublished: false };
    ticketingRequest.mockRejectedValue(new Error('unavailable'));
    render(surface());
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2));
  });

  it('turns a Stripe site\'s held place into the ticket link when the catalog never answers', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    state.ticketing = { provider: 'stripe' };
    ticketingRequest.mockImplementation(() => new Promise(() => {}));
    const { container } = render(surface());
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(CATALOG_WAIT_MS - 1); });
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(screen.getAllByRole('link', { name: 'Get tickets' })).toHaveLength(2);
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
  });

  it('shows the ticket link when a later lookup stalls after a no-catalog answer', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    ticketingRequest.mockResolvedValueOnce(UNPUBLISHED).mockImplementation(() => new Promise(() => {}));
    render(persistentHeader());
    await act(async () => {});
    expect(screen.queryAllByRole('link', { name: 'Get tickets' })).toHaveLength(0);
    vi.setSystemTime(Date.now() + 31_000);
    fireEvent.click(screen.getByRole('button', { name: 'Open FAQ' }));
    await act(async () => { vi.advanceTimersByTime(CATALOG_WAIT_MS); });
    expect(ticketingRequest).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('link', { name: 'Get tickets' })).toHaveAttribute('href', '/tickets');
  });

  it('keeps an answered Eventbrite lookup\'s external link past the wait', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    ticketingRequest.mockResolvedValue({ provider: 'eventbrite', catalogRevision: null });
    render(surface());
    await act(async () => {});
    expect(screen.getAllByRole('link', { name: /Register externally/ })).toHaveLength(2);
    await act(async () => { vi.advanceTimersByTime(CATALOG_WAIT_MS + 1000); });
    expect(screen.getAllByRole('link', { name: /Register externally/ })).toHaveLength(2);
    expect(screen.queryByRole('link', { name: 'Get tickets' })).not.toBeInTheDocument();
  });

  it('keeps a confirmed Eventbrite answer\'s external link when a later lookup stalls', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    ticketingRequest.mockResolvedValueOnce({ provider: 'eventbrite' }).mockImplementation(() => new Promise(() => {}));
    render(persistentHeader());
    await act(async () => {});
    expect(screen.getByRole('link', { name: /Register externally/ })).toBeInTheDocument();
    vi.setSystemTime(Date.now() + 31_000);
    fireEvent.click(screen.getByRole('button', { name: 'Open FAQ' }));
    await act(async () => { vi.advanceTimersByTime(CATALOG_WAIT_MS); });
    expect(ticketingRequest).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('link', { name: /Register externally/ })).toHaveAttribute('href', 'https://register.example.test/event');
    expect(screen.queryByRole('link', { name: 'Get tickets' })).not.toBeInTheDocument();
  });

  it('counts the wait from the lookup\'s start, so navigation while it is pending does not extend it', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    state.ticketing = { provider: 'stripe' };
    ticketingRequest.mockImplementation(() => new Promise(() => {}));
    render(persistentHeader());
    await act(async () => { vi.advanceTimersByTime(CATALOG_WAIT_MS - 2000); });
    fireEvent.click(screen.getByRole('button', { name: 'Open travel' }));
    await act(async () => { vi.advanceTimersByTime(1000); });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(ticketingRequest).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Get tickets' })).toHaveAttribute('href', '/tickets');
  });

  it('lets a catalog answer after the wait replace the outage state without redrawing the link', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    state.ticketing = { provider: 'stripe' };
    let resolve;
    ticketingRequest.mockImplementation(() => new Promise((done) => { resolve = done; }));
    render(surface());
    await act(async () => { vi.advanceTimersByTime(CATALOG_WAIT_MS); });
    const before = screen.getAllByRole('link', { name: 'Get tickets' });
    await act(async () => resolve(PUBLISHED));
    const after = screen.getAllByRole('link', { name: 'Get tickets' });
    expect(after).toHaveLength(2);
    after.forEach((link, index) => expect(link).toBe(before[index]));
  });

  it.each(['eventbrite', 'manual', 'none'])('draws the configured destination at once for a %s site, with no catalog request', (provider) => {
    state.ticketing = { provider };
    render(surface());
    expect(screen.getAllByRole('link', { name: /Register externally/ })).toHaveLength(2);
    expect(ticketingRequest).not.toHaveBeenCalled();
  });

  it('does not probe live ticketing from a historical demo', () => {
    state.eventConfig.historicalDemo = true;
    render(surface());
    expect(screen.getAllByRole('link', { name: /Register externally/ })).toHaveLength(2);
    expect(ticketingRequest).not.toHaveBeenCalled();
  });
});
