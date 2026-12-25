vi.mock('../lib/firebaseSettings.js', async (importOriginal) => ({ ...await importOriginal(), functionsOrigin: () => 'https://functions.example.test' }));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

const state = vi.hoisted(() => ({ form: null, pushForm: null, consentCommits: [], auth: { user: { uid: 'purchaser-a', email: 'purchaser@example.test', emailVerified: true }, loading: false }, event: { name: 'Synthetic event', timezone: 'UTC', historicalDemo: false, registration: {} } }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => state.auth }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: state.event, theme: state.theme }) }));
vi.mock('../components/SignInPanel.jsx', () => ({ default: () => <p>Inline verified sign-in</p> }));
vi.mock('../components/forms/Choice.jsx', async (original) => {
  const actual = await original();
  const { useLayoutEffect, useRef } = await import('react');
  function ObservedCheckbox(props) {
    const wrapper = useRef(null);
    useLayoutEffect(() => {
      const article = wrapper.current.closest('article');
      const heading = [...article.querySelectorAll('h3')].find((node) => node.textContent === 'Refund policy');
      // Observe the actual committed control and policy before any parent
      // passive effect can reset an old consent value.
      state.consentCommits.push({
        policy: heading?.nextElementSibling?.textContent,
        checked: wrapper.current.querySelector('input').checked,
        buyer: article.querySelector('span.font-semibold')?.textContent,
      });
    });
    return <div ref={wrapper}><actual.Checkbox {...props} /></div>;
  }
  return { ...actual, Checkbox: ObservedCheckbox };
});

// The registration form is delivered at once; a test can push a newer one.
vi.mock('../lib/registrationFormSource.js', () => ({
  subscribeRegistrationForm: (onNext) => { state.pushForm = onNext; onNext(state.form); return () => {}; },
}));
vi.mock('../lib/ticketingCommerce.js', async (original) => ({ ...await original(), ticketingRequest: vi.fn() }));
import { ticketing } from '@generated/eventConfig.js';
import { ticketingRequest, TicketingRequestError } from '../lib/ticketingCommerce.js';
import { readCheckoutAttempt } from '../lib/ticketingDetails.js';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';
import Tickets from './Tickets.jsx';

const CATALOG = {
  provider: 'stripe', mode: 'test', salesEnabled: true, catalogRevision: 1, currency: 'usd', eventName: 'Synthetic event', maxPerOrder: 3,
  refundPolicy: 'Contact the organizer before the event for a refund.', taxTreatment: 'inclusive',
  ticketTypes: [{ id: 'general', name: 'General admission', description: 'Full event', unitAmount: 2500, available: true, remaining: 3, minPerOrder: 1, maxPerOrder: 3 }],
};
const WIDE_SALES_WINDOW = { salesStartAt: '2030-05-01T14:00:00.000Z', salesEndAt: '2030-06-03T20:00:00.000Z' };
const NARROW_SALES_WINDOW = { salesStartAt: '2030-05-02T15:00:00.000Z', salesEndAt: '2030-06-01T18:00:00.000Z' };
function Location() { const location = useLocation(); return <p>Location: {location.pathname}{location.search}</p>; }
function ticketRoute() { return <MemoryRouter initialEntries={['/tickets']}><Routes><Route path="/tickets" element={<Tickets />} /><Route path="*" element={<Location />} /></Routes></MemoryRouter>; }
function mount() { return render(ticketRoute()); }
const FORM = {
  standard: { organization: { enabled: true, required: true }, photoConsent: { enabled: true, required: false } },
  custom: [],
  revision: 4,
};
/** A refusal that the server marks as one that left no order. */
const refusal = (...args) => Object.assign(new TicketingRequestError(...args), { nothingHeld: true });
const checkoutCalls = () => ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout');
function next(title) { fireEvent.click(screen.getByRole('button', { name: `Next: ${title}` })); }
async function choose(quantity = 1) {
  const add = await screen.findByRole('button', { name: 'Add 1 General admission ticket' });
  for (let press = 0; press < quantity; press += 1) fireEvent.click(add);
}
function nameAttendees(quantity = 1) {
  for (let index = 0; index < quantity; index += 1) {
    fireEvent.change(screen.getAllByLabelText('First name')[index], { target: { value: 'Synthetic' } });
    fireEvent.change(screen.getAllByLabelText('Last name')[index], { target: { value: `Attendee ${index + 1}` } });
    fireEvent.change(screen.getAllByLabelText('Attendee email')[index], { target: { value: `attendee-${index + 1}@example.test` } });
  }
}
/** Walks Tickets → Attendees → Review (no questions asked) and accepts the terms. */
async function fill(quantity = 1) {
  await choose(quantity);
  next('Attendees');
  nameAttendees(quantity);
  next('Review');
  fireEvent.click(screen.getByRole('checkbox', { name: 'I have read and accept the refund policy' }));
}
/** From wherever the buyer was sent back to, Next through to Review. */
function toReview() {
  for (const title of ['Attendees', 'Questions', 'Review']) {
    const button = screen.queryByRole('button', { name: `Next: ${title}` });
    if (button) fireEvent.click(button);
  }
}

describe('attendee ticket selection', () => {
  beforeEach(() => {
    sessionStorage.clear();
    state.form = null;
    state.pushForm = null;
    state.consentCommits = [];
    state.auth = { user: { uid: 'purchaser-a', email: 'purchaser@example.test', emailVerified: true }, loading: false };
    state.event = { name: 'Synthetic event', timezone: 'UTC', historicalDemo: false, registration: {} };
    state.theme = undefined;
    ticketingRequest.mockReset();
    ticketingRequest.mockImplementation(async (name) => name === 'ticketingCatalog' ? CATALOG : { orderId: 'order-synthetic', status: 'pending', paymentStatus: 'pending', checkoutUrl: null });
  });
  it.each([
    ['no theme document', undefined, false],
    ['the band unset', { preset: 'newsroom' }, false],
    ['the band off', { sectionBand: 'none' }, false],
    ['the ticket band on', { sectionBand: 'tickets' }, true],
  ])('draws the ticket section on the inverse band only when chosen: %s', async (_label, theme, banded) => {
    state.theme = theme;
    const { container } = mount();
    await choose();
    expect(Boolean(container.querySelector('.tone-band'))).toBe(banded);
  });
  it.each([
    ['the demo page', { historicalDemo: true }, 'This is an event demo. Ticket sales and payments are unavailable.'],
    ['the ended page', { announcedAt: '2025-01-01T00:00', days: [{ date: '2025-03-01', startTime: '09:00', endTime: '18:00' }] }, 'Registration has ended.'],
  ])('keeps the band on %s, and leaves its markup alone without it', (_label, event, text) => {
    Object.assign(state.event, event);
    state.theme = { sectionBand: 'tickets' };
    const banded = mount();
    expect(banded.container.querySelector('.tone-band')).toHaveTextContent(text);
    banded.unmount();
    state.theme = undefined;
    const plain = mount();
    expect(plain.container.querySelector('.tone-band')).toBeNull();
    expect(screen.getByText(text).parentElement.tagName).toBe('ARTICLE');
  });
  it('shows a ticket type’s email endings and holds an attendee email outside them', async () => {
    const limited = { ...CATALOG, ticketTypes: [{ ...CATALOG.ticketTypes[0], emailEndings: ['edu', 'school.org'] }] };
    ticketingRequest.mockImplementation(async (name) => name === 'ticketingCatalog' ? limited : { orderId: 'order-synthetic', status: 'free', paymentStatus: 'succeeded', checkoutUrl: null });
    mount();
    expect(await screen.findByText('Only for attendee email addresses ending in .edu or .school.org.')).toBeInTheDocument();
    await choose(1);
    next('Attendees');
    nameAttendees(1);
    next('Review');
    expect(screen.getByText('General admission tickets are only for email addresses ending in .edu or .school.org.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Attendee email'), { target: { value: 'attendee@dept.school.org' } });
    next('Review');
    expect(screen.queryByText(/tickets are only for email addresses/)).toBeNull();
  });

  it('puts the sign-in step on the band too, so a signed-out visitor sees it', async () => {
    state.theme = { sectionBand: 'tickets' };
    state.auth = { user: null, loading: false };
    const { container } = mount();
    await screen.findByRole('heading', { name: 'Sign in to buy tickets' });
    expect(container.querySelector('.tone-band [id="ticket-signin-heading"]')).not.toBeNull();
  });
  it('shows a signed-out visitor the public ticket types only when the organizer allows it', async () => {
    state.auth = { user: null, loading: false };
    const restricted = { ...CATALOG.ticketTypes[0], id: 'student', name: 'Student pass', unitAmount: 1000, emailEndings: ['.edu'], available: false, remaining: 0 };
    ticketingRequest.mockImplementation(async () => ({ ...CATALOG, ticketTypes: [...CATALOG.ticketTypes, restricted] }));
    const off = mount();
    await screen.findByRole('heading', { name: 'Sign in to buy tickets' });
    expect(screen.queryByRole('heading', { name: 'Ticket types' })).toBeNull();
    expect(screen.queryByText('General admission')).toBeNull();
    expect(screen.queryByText(/You sign in to buy or manage tickets/)).toBeNull();
    off.unmount();

    ticketingRequest.mockImplementation(async () => ({ ...CATALOG, showBeforeSignIn: true, ticketTypes: [...CATALOG.ticketTypes, restricted] }));
    mount();
    const list = (await screen.findByRole('heading', { name: 'Ticket types' })).closest('section');
    expect(within(list).getByRole('heading', { name: 'General admission' })).toBeInTheDocument();
    expect(within(list).getByText('$25')).toBeInTheDocument();
    expect(within(list).getByText('3 seats available')).toBeInTheDocument();
    expect(within(list).getByRole('heading', { name: 'Student pass' })).toBeInTheDocument();
    expect(within(list).getByText(/^Only for attendee email addresses ending in .*edu\.$/)).toBeInTheDocument();
    expect(within(list).getByText('Sold out')).toBeInTheDocument();
    // Read-only: no quantity choice before sign-in.
    expect(screen.queryByLabelText(/^Quantity/)).toBeNull();
    expect(screen.getByText(/You sign in to buy or manage tickets, not to see what they cost\./)).toBeInTheDocument();
    expect(screen.getByText('Inline verified sign-in')).toBeInTheDocument();
  });
  it('keeps the allowed public ticket types in view while sales are closed', async () => {
    state.auth = { user: null, loading: false };
    const later = { ...CATALOG.ticketTypes[0], available: false, salesStartAt: '2030-05-01T14:00:00.000Z' };
    ticketingRequest.mockImplementation(async () => ({ ...CATALOG, salesEnabled: false, closedReason: 'Ticket sales are currently closed.', showBeforeSignIn: true, ticketTypes: [later] }));
    const open = mount();
    await screen.findByRole('heading', { name: 'Ticket sales are closed' });
    const list = screen.getByRole('heading', { name: 'Ticket types' }).closest('section');
    expect(within(list).getByText('$25')).toBeInTheDocument();
    expect(within(list).getByText(/^Sales open /)).toBeInTheDocument();
    open.unmount();

    // A signed-in visitor of a closed sale sees the closed notice as before.
    state.auth = { user: { uid: 'purchaser-a', email: 'purchaser@example.test', emailVerified: true }, loading: false };
    mount();
    await screen.findByRole('heading', { name: 'Ticket sales are closed' });
    expect(screen.queryByRole('heading', { name: 'Ticket types' })).toBeNull();
  });
  it('retries only the catalog read after a minute, then offers the original saved order', async () => {
    const reference = 'ord_1234567890abcdef1234567890abcdef12345678';
    sessionStorage.setItem('eventrunner.ticket-checkout.purchaser-a', JSON.stringify({ orderId: reference }));
    const reads = [];
    ticketingRequest.mockImplementation((name, { signal } = {}) => {
      if (name !== 'ticketingCatalog') throw new Error(`Unexpected request: ${name}`);
      return new Promise((resolve, reject) => reads.push({ signal, resolve, reject }));
    });
    vi.useFakeTimers();
    try {
      mount();
      const region = screen.getByRole('region', { name: 'Ticket information' });
      const status = screen.getByRole('status');
      expect(status.closest('[aria-busy="true"]')).toBeNull();
      expect(region).toHaveAttribute('aria-busy', 'true');
      expect(status).toBeEmptyDOMElement();
      expect(screen.getByText('Loading ticket information…')).toBeVisible();
      act(() => vi.advanceTimersByTime(999));
      expect(status.parentElement).toHaveAttribute('data-loading-stage', 'initial');
      act(() => vi.advanceTimersByTime(1));
      expect(status.parentElement).toHaveAttribute('data-loading-stage', 'active');
      expect(status.textContent).toBe('Loading ticket information…');
      act(() => vi.advanceTimersByTime(9000));
      expect(status.textContent).toBe('This is taking longer than usual. We’re still waiting for a response.');
      act(() => vi.advanceTimersByTime(49_999));
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1));
      expect(status).toHaveTextContent('This is taking longer than a minute.');
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(reads).toHaveLength(2);
      expect(reads[0].signal.aborted).toBe(true);
      expect(status.parentElement).toHaveAttribute('data-loading-stage', 'initial');
      await act(async () => reads[0].reject(new Error('Stale catalog failure')));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await act(async () => reads[1].resolve(CATALOG));
      expect(status).toBeEmptyDOMElement();
      expect(status.closest('.loading-state')).toBeNull();
      expect(region).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('link', { name: 'View order status' })).toHaveAttribute('href', `/tickets/status?orderId=${reference}`);
      expect(screen.getByRole('button', { name: 'Resume existing checkout' })).toBeInTheDocument();
      expect(checkoutCalls()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps ticket selection gated while the registration questions are still unknown', async () => {
    state.form = undefined;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      await act(async () => { mount(); });
      expect(screen.getByText('Loading registration questions…')).toBeVisible();
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
      expect(screen.queryByLabelText('Quantity — General admission')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Continue to Stripe' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    act(() => state.pushForm(FORM));
    expect(await screen.findByLabelText('Quantity — General admission')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('opens the ticket choice with the questions that came with the tickets', async () => {
    state.form = undefined;
    ticketingRequest.mockImplementation(async (name) => (name === 'ticketingCatalog' ? { ...CATALOG, registrationForm: FORM } : {}));
    mount();
    await choose();
    expect(ticketingRequest).toHaveBeenCalledWith('ticketingCatalog', expect.objectContaining({ query: { questions: '1' } }));
    next('Attendees');
    nameAttendees();
    // The live read answers now, with a change the buyer has not seen.
    act(() => state.pushForm({ ...FORM, standard: {}, revision: 5 }));
    next('Questions');
    expect(screen.getByLabelText(/^Organization/)).toBeInTheDocument();
  });

  it('opens it at once when the event asks no questions', async () => {
    state.form = undefined;
    ticketingRequest.mockImplementation(async (name) => (name === 'ticketingCatalog' ? { ...CATALOG, registrationForm: null } : {}));
    mount();
    await fill();
    expect(screen.getByRole('button', { name: /Continue to Stripe/ })).toBeInTheDocument();
  });

  it('clears a failed catalog wait and names the current work until registration is ready', async () => {
    const buyer = state.auth.user;
    state.auth = { user: null, loading: true };
    state.form = undefined;
    ticketingRequest.mockRejectedValueOnce(new Error('Ticket information is unavailable.'));
    const startedAt = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(startedAt);
    try {
      const view = mount();
      const region = screen.getByRole('region', { name: 'Ticket information' });
      expect(await screen.findByRole('alert')).toHaveTextContent('Ticket information is unavailable.');
      expect(region).toHaveAttribute('aria-busy', 'false');
      expect(screen.queryByText('Loading ticket information…')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Retry ticket information' }));
      const authWait = await screen.findByText('Checking your sign-in…');
      expect(authWait.closest('[aria-busy="true"]')).toBeNull();
      state.auth = { user: buyer, loading: false };
      view.rerender(ticketRoute());
      expect(screen.getByText('Loading registration questions…')).toBeVisible();
      const questions = screen.getByRole('status');
      expect(questions.parentElement).toHaveAttribute('data-loading-stage', 'initial');
      expect(questions.closest('[aria-busy="true"]')).toBeNull();
      expect(screen.queryByText('Checking your sign-in…')).not.toBeInTheDocument();
      clock.mockReturnValue(startedAt + 299);
      act(() => state.pushForm(null));
      expect(region).toHaveAttribute('aria-busy', 'false');
      expect(questions).toBeEmptyDOMElement();
      expect(questions.closest('.loading-state')).toBeNull();
      expect(screen.getByLabelText('Quantity — General admission')).toBeInTheDocument();
      expect(checkoutCalls()).toHaveLength(0);
    } finally {
      clock.mockRestore();
    }
  });
  it.each(['sold-out', 'rate-limited', 'account-not-ready'])('requires renewed terms acceptance when a %s refresh returns another revision', async (code) => {
    const changed = { ...CATALOG, catalogRevision: 2, refundPolicy: 'Updated refund policy requires organizer approval.',
      ticketTypes: CATALOG.ticketTypes.map((type) => ({ ...type, unitAmount: 3500 })) };
    let catalogCalls = 0;
    let checkoutCalls = 0;
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return ++catalogCalls === 1 ? CATALOG : changed;
      if (++checkoutCalls === 1) throw refusal(code, 'Review the available tickets and try again.', code === 'account-not-ready' ? 503 : code === 'rate-limited' ? 429 : 409);
      return { orderId: 'order-synthetic', checkoutUrl: null };
    });
    mount(); await fill();
    expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('Review the available tickets and try again.');
    // A capacity refusal returns the buyer to selection; the others stay on Review.
    if (code === 'sold-out') expect(await screen.findByLabelText('Quantity — General admission')).toHaveTextContent('1');
    await waitFor(() => { toReview(); expect(screen.getByText(changed.refundPolicy)).toBeInTheDocument(); });
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    const updatedCommits = state.consentCommits.filter(({ policy }) => policy === changed.refundPolicy);
    expect(updatedCommits.length).toBeGreaterThan(0);
    expect(updatedCommits.every(({ checked }) => checked === false)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $35' }));
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-invalid', 'true');
    expect(ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout')).toHaveLength(1);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $35' }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    const calls = ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout');
    expect(calls).toHaveLength(2);
    expect(calls[0][1].body.catalogRevision).toBe(1);
    expect(calls[1][1].body.catalogRevision).toBe(2);
    expect(calls[1][1].body.requestId).not.toBe(calls[0][1].body.requestId);
  });
  it.each([undefined, null, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1])('does not accept or submit an invalid displayed revision: %s', async (catalogRevision) => {
    ticketingRequest.mockResolvedValue({ ...CATALOG, catalogRevision });
    mount(); await fill();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-invalid', 'true');
    expect(ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout')).toHaveLength(0);
  });
  it('asks for a ticket choice instead of offering a free reservation when no tickets are chosen', async () => {
    mount();
    await screen.findByLabelText('Quantity — General admission');
    expect(screen.queryByText(/No payment is required/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reserve tickets|Continue to Stripe/ })).not.toBeInTheDocument();
    expect(screen.getByText('Choose a ticket to continue')).toBeInTheDocument();
    // Next stays usable and explains itself rather than going silent.
    next('Attendees');
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose at least one ticket.');
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(screen.getByLabelText('Quantity — General admission')).toBeInTheDocument();
    expect(ticketingRequest).not.toHaveBeenCalledWith('ticketingCheckout', expect.anything());
    // A chosen paid ticket replaces the prompt with its total and clears the
    // empty-cart error; Review then offers the paid handoff.
    fireEvent.click(await screen.findByRole('button', { name: 'Add 1 General admission ticket' }));
    expect(screen.queryByText('Choose a ticket to continue')).not.toBeInTheDocument();
    expect(screen.queryByText('Choose at least one ticket.')).not.toBeInTheDocument();
    expect(screen.getByText('Total for 1 ticket').parentElement).toHaveTextContent('Total for 1 ticket$25');
    next('Attendees');
    nameAttendees(1);
    next('Review');
    expect(screen.getByRole('button', { name: 'Continue to Stripe — $25' })).toBeInTheDocument();
  });

  it('stops fast presses across ticket types at the order limit and speaks the quantity and the total', async () => {
    const [general] = CATALOG.ticketTypes;
    ticketingRequest.mockImplementation(async () => ({ ...CATALOG, ticketTypes: [general, { ...general, id: 'student', name: 'Student', unitAmount: 1000, regularAmount: 1500 }] }));
    mount();
    const addGeneral = await screen.findByRole('button', { name: 'Add 1 General admission ticket' });
    const addStudent = screen.getByRole('button', { name: 'Add 1 Student ticket' });
    // One batch: no press sees the result of the one before it on screen.
    act(() => { for (let press = 0; press < 4; press += 1) { addGeneral.click(); addStudent.click(); } });
    expect(screen.getByLabelText('Quantity — General admission')).toHaveTextContent('2');
    expect(screen.getByLabelText('Quantity — Student')).toHaveTextContent('1');
    expect(addGeneral).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Total for 3 tickets').parentElement).toHaveTextContent('Total for 3 tickets$60');
    expect(screen.getByText('Student: 1. Total for 3 tickets: $60')).toHaveAttribute('role', 'status');
    // The regular price is shown and never added to the total.
    expect(screen.getByText('$15').tagName).toBe('S');
  });

  it('lists types without a group first, then each group under its heading', async () => {
    const [general] = CATALOG.ticketTypes;
    ticketingRequest.mockImplementation(async () => ({ ...CATALOG, ticketTypes: [
      { ...general, id: 'friday', name: 'Friday pass', group: 'One day' },
      { ...general, group: '' },
      { ...general, id: 'gone', name: 'Early bird', group: 'Whole event', available: false, remaining: 0 },
      { ...general, id: 'saturday', name: 'Saturday pass', group: 'One day' },
    ] }));
    mount();
    await screen.findByRole('heading', { name: 'One day', level: 3 });
    expect(screen.getAllByRole('heading').map((heading) => heading.textContent).slice(-6))
      .toEqual(['General admission', 'One day', 'Friday pass', 'Saturday pass', 'Whole event', 'Early bird']);
    expect(screen.getByText('Sold out')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add 1 Early bird ticket' })).toBeNull();
  });

  it('keeps the free-order copy for a chosen free ticket', async () => {
    ticketingRequest.mockImplementation(async () => ({ ...CATALOG, ticketTypes: CATALOG.ticketTypes.map((type) => ({ ...type, unitAmount: 0 })) }));
    mount();
    await screen.findByLabelText('Quantity — General admission');
    expect(screen.queryByText(/No payment is required/)).not.toBeInTheDocument();
    await fill();
    expect(screen.getByText(/No payment is required/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reserve tickets' })).toBeInTheDocument();
  });

  it('accepts revision zero as a valid displayed catalog revision', async () => {
    ticketingRequest.mockImplementation(async (name) => name === 'ticketingCatalog'
      ? { ...CATALOG, catalogRevision: 0 }
      : { orderId: 'order-synthetic', checkoutUrl: null });
    mount(); await fill();
    expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    expect(ticketingRequest.mock.calls.find(([name]) => name === 'ticketingCheckout')[1].body.catalogRevision).toBe(0);
  });
  it('requires the new purchaser to accept even when the displayed revision is unchanged', async () => {
    const view = mount(); await fill();
    expect(screen.getByRole('checkbox')).toBeChecked();
    state.auth.user = { ...state.auth.user, uid: 'purchaser-b', email: 'next-purchaser@example.test' };
    view.rerender(<MemoryRouter initialEntries={['/tickets']}><Routes><Route path="/tickets" element={<Tickets />} /><Route path="*" element={<Location />} /></Routes></MemoryRouter>);
    const nextBuyerCommits = state.consentCommits.filter(({ buyer }) => buyer === 'next-purchaser@example.test');
    expect(nextBuyerCommits.length).toBeGreaterThan(0);
    expect(nextBuyerCommits.every(({ checked }) => checked === false)).toBe(true);
    // The cart resets for the new purchaser, so Review locks and selection opens.
    expect(await screen.findByLabelText('Quantity — General admission')).toHaveTextContent('0');
    expect(screen.queryByRole('checkbox', { checked: true })).not.toBeInTheDocument();
    expect(ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout')).toHaveLength(0);
  });
  it('requires verified sign-in before revealing purchase controls', async () => {
    state.auth.user = null;
    mount();
    expect(await screen.findByText('Inline verified sign-in')).toBeInTheDocument();
    expect(screen.queryByLabelText('Quantity — General admission')).not.toBeInTheDocument();
    expect(ticketingRequest).not.toHaveBeenCalledWith('ticketingCheckout', expect.anything());
  });
  it('never starts account or payment work from the historical demo', async () => {
    state.event.historicalDemo = true;
    mount();
    expect(screen.getByText(/Ticket sales and payments are unavailable/)).toBeInTheDocument();
    expect(ticketingRequest).not.toHaveBeenCalled();
  });
  it('replaces the purchase controls when an open Tickets page passes the event end', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      vi.setSystemTime(new Date('2025-03-01T18:00:00Z'));
      Object.assign(state.event, {
        announcedAt: '2025-01-01T00:00',
        days: [{ date: '2025-03-01', startTime: '09:00', endTime: '18:00' }],
      });
      mount();
      expect(await screen.findByLabelText('Quantity — General admission')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.getByText('Registration has ended.')).toBeInTheDocument();
      expect(screen.queryByLabelText('Quantity — General admission')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes a bookmarked purchase page after the event and keeps existing tickets accessible', () => {
    Object.assign(state.event, {
      announcedAt: '2025-01-01T00:00',
      days: [{ date: '2025-03-01', startTime: '09:00', endTime: '18:00' }],
    });
    mount();
    expect(screen.getByText('Registration has ended.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View your tickets' })).toHaveAttribute('href', '/tickets/mine');
    expect(ticketingRequest).not.toHaveBeenCalled();
  });
  it('says that registration has closed after the closing date, in both languages, and offers no other way to register', () => {
    state.event.registration = { closesAt: '2025-03-01T18:00', externalUrl: 'https://register.example.test/event' };
    const english = mount();
    expect(screen.getByRole('heading', { name: 'Tickets', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('Registration has closed.')).toBeInTheDocument();
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/tickets/mine', '/ticket/claim']);
    expect(ticketingRequest).not.toHaveBeenCalled();
    english.unmount();
    render(<LanguageContext.Provider value={{ ...englishLanguage, language: 'es', text: (_english, spanish) => spanish }}>{ticketRoute()}</LanguageContext.Provider>);
    expect(screen.getByText('La inscripción cerró.')).toBeInTheDocument();
  });
  it('offers no ticket to claim after the closing date on a site with no ticket provider', () => {
    state.event.registration = { closesAt: '2025-03-01T18:00' };
    const { provider } = ticketing;
    ticketing.provider = 'none';
    mount();
    ticketing.provider = provider;
    expect(screen.getByText('Registration has closed.')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
  it.each([
    ['the event', { announcedAt: '2025-01-01T00:00', days: [{ date: '2025-03-01', startTime: '09:00', endTime: '18:00' }] }],
    ['the closing date', { registration: { closesAt: '2025-03-01T18:00' } }],
  ])('keeps the order status and resume controls for a saved order after %s', async (_label, event) => {
    Object.assign(state.event, event);
    const orderId = 'saved-order-123456789';
    sessionStorage.setItem('eventrunner.ticket-checkout.purchaser-a', JSON.stringify({ orderId }));
    ticketingRequest.mockResolvedValue({ orderId });
    mount();
    expect(await screen.findByRole('link', { name: 'View order status' })).toHaveAttribute('href', `/tickets/status?orderId=${orderId}`);
    fireEvent.click(screen.getByRole('button', { name: 'Resume existing checkout' }));
    await screen.findByText(`Location: /tickets/status?orderId=${orderId}`);
    expect(checkoutCalls()).toEqual([['ticketingCheckout', expect.objectContaining({ body: { orderId, resume: true } })]]);
    expect(ticketingRequest).not.toHaveBeenCalledWith('ticketingCatalog', expect.anything());
  });

  describe('a saved order that ended elsewhere', () => {
    const orderId = 'ord_1234567890abcdef1234567890abcdef12345678';
    const storageKey = 'eventrunner.ticket-checkout.purchaser-a';
    const EXPIRED = { orderId, status: 'expired', paymentStatus: 'expired' };
    let order;
    const statusReads = () => ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingOrderStatus');
    const showTab = async () => { await act(async () => { document.dispatchEvent(new Event('visibilitychange')); }); };
    beforeEach(() => {
      sessionStorage.setItem(storageKey, JSON.stringify({ orderId }));
      ticketingRequest.mockImplementation(async (name) => {
        if (name === 'ticketingCatalog') return CATALOG;
        if (order instanceof Error) throw order;
        return order;
      });
    });

    it.each([
      ['an expired order', EXPIRED, 'Your earlier order expired. Nothing was charged.'],
      ['a refused bank payment', { orderId, status: 'failed', paymentStatus: 'failed' }, 'Your bank did not complete the payment for your earlier order. No tickets were issued.'],
    ])('opens a clean order after %s and says why', async (_label, answer, words) => {
      order = answer;
      mount();
      expect(await screen.findByLabelText('Quantity — General admission')).toHaveTextContent('0');
      expect(screen.getByText(words)).toHaveAttribute('role', 'status');
      expect(screen.queryByText('Continue your existing order')).not.toBeInTheDocument();
      expect(sessionStorage.getItem(storageKey)).toBeNull();
      expect(statusReads()).toEqual([['ticketingOrderStatus', expect.objectContaining({ query: { orderId } })]]);
      expect(checkoutCalls()).toHaveLength(0);
    });

    it('reads a request that has no order number yet by its request', async () => {
      sessionStorage.setItem(storageKey, JSON.stringify({ requestId: 'saved-request-123456789' }));
      order = EXPIRED;
      mount();
      await screen.findByText('Your earlier order expired. Nothing was charged.');
      expect(statusReads()[0][1].query).toEqual({ requestId: 'saved-request-123456789' });
    });

    it.each([
      ['an open order', { orderId, status: 'pending', paymentStatus: 'unpaid' }],
      ['a bank payment in process', { orderId, status: 'pending', paymentStatus: 'pending', paymentSettling: true }],
      ['an order in review', { orderId, status: 'exception', paymentStatus: 'pending' }],
      ['an expired order with a payment', { orderId, status: 'expired', paymentStatus: 'succeeded' }],
      ['a read that fails', new TicketingRequestError('network', 'Connection interrupted')],
      ['a request without an order', new TicketingRequestError('not-found', 'Not available.', 404)],
    ])('keeps the way to continue for %s', async (_label, answer) => {
      order = answer;
      mount();
      expect(await screen.findByRole('button', { name: 'Resume existing checkout' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'View order status' })).toBeInTheDocument();
      expect(screen.queryByLabelText('Quantity — General admission')).not.toBeInTheDocument();
      expect(JSON.parse(sessionStorage.getItem(storageKey))).toMatchObject({ orderId });
    });

    it.each([
      ['paid', { orderId, status: 'paid', paymentStatus: 'succeeded' }, 'Your earlier order is confirmed and its tickets are issued.'],
      ['refunded', { orderId, status: 'refunded', paymentStatus: 'succeeded' }, 'Your earlier order was refunded.'],
    ])('says that an order is %s and lets the buyer start another', async (_label, answer, words) => {
      order = answer;
      mount();
      await screen.findByText(words);
      expect(screen.queryByRole('button', { name: 'Resume existing checkout' })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'View order status' })).toHaveAttribute('href', `/tickets/status?orderId=${orderId}`);
      fireEvent.click(screen.getByRole('button', { name: 'Choose tickets for a new order' }));
      expect(screen.getByLabelText('Quantity — General admission')).toHaveTextContent('0');
      expect(screen.getByRole('heading', { name: 'Choose your tickets' })).toHaveFocus();
      expect(sessionStorage.getItem(storageKey)).toBeNull();
    });

    it('shows neither the old order nor the ticket choice until the read ends', async () => {
      let answer;
      ticketingRequest.mockImplementation((name) => (name === 'ticketingCatalog' ? Promise.resolve(CATALOG) : new Promise((resolve) => { answer = resolve; })));
      mount();
      expect(await screen.findByText('Checking your earlier order…')).toBeInTheDocument();
      expect(screen.queryByText('Continue your existing order')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Quantity — General admission')).not.toBeInTheDocument();
      await act(async () => answer(EXPIRED));
      expect(screen.getByLabelText('Quantity — General admission')).toBeInTheDocument();
    });

    it('reads the order again when the buyer comes back to the tab', async () => {
      order = { orderId, status: 'pending', paymentStatus: 'unpaid' };
      mount();
      await screen.findByRole('button', { name: 'Resume existing checkout' });
      order = EXPIRED;
      await showTab();
      expect(screen.getByText('Your earlier order expired. Nothing was charged.')).toBeInTheDocument();
      expect(screen.getByLabelText('Quantity — General admission')).toBeInTheDocument();
    });

    it.each([
      ['paid', { orderId, status: 'paid', paymentStatus: 'succeeded' }],
      ['expired', EXPIRED],
      ['failed', { orderId, status: 'failed', paymentStatus: 'failed' }],
    ])('starts empty after an order that this tab filled in reads %s', async (status, answer) => {
      sessionStorage.clear();
      order = new TicketingRequestError('network', 'Connection interrupted');
      render(<MemoryRouter initialEntries={['/tickets']}><Location /><Tickets /></MemoryRouter>);
      await fill();
      fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
      await screen.findByText('Connection interrupted');
      order = answer;
      await showTab();
      if (status === 'paid') fireEvent.click(screen.getByRole('button', { name: 'Choose tickets for a new order' }));
      else expect(screen.getByText(/^(Your earlier order expired|Your bank did not)/)).toBeInTheDocument();
      expect(await screen.findByText('Location: /tickets?step=tickets')).toBeInTheDocument();
      expect(screen.getByLabelText('Quantity — General admission')).toHaveTextContent('0');
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Choose your tickets' })).toHaveFocus());
      await choose();
      next('Attendees');
      expect(screen.getByLabelText('First name')).toHaveValue('');
      expect(checkoutCalls()).toHaveLength(1);
      expect(ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCatalog')).toHaveLength(2);
    });

    it('leaves the answer to a resume that is running', async () => {
      order = { orderId, status: 'pending', paymentStatus: 'unpaid' };
      mount();
      const resume = await screen.findByRole('button', { name: 'Resume existing checkout' });
      ticketingRequest.mockImplementation((name) => (name === 'ticketingCheckout' ? new Promise(() => {}) : Promise.resolve(EXPIRED)));
      fireEvent.click(resume);
      await showTab();
      expect(statusReads()).toHaveLength(1);
      expect(sessionStorage.getItem(storageKey)).not.toBeNull();
    });

    it('says it on the page of an ended event too', async () => {
      Object.assign(state.event, { announcedAt: '2025-01-01T00:00', days: [{ date: '2025-03-01', startTime: '09:00', endTime: '18:00' }] });
      order = EXPIRED;
      mount();
      expect(await screen.findByText('Your earlier order expired. Nothing was charged.')).toBeInTheDocument();
      expect(screen.getByText('Registration has ended.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Resume existing checkout' })).not.toBeInTheDocument();
    });
  });

  it.each(['manual', 'eventbrite', 'none'])('uses the shared canonical external registration action for %s', async (provider) => {
    state.event.registration = { externalUrl: '  HTTPS://Register.Example.TEST/event tickets  ', actionLabel: '  Register with the organizer  ' };
    ticketingRequest.mockResolvedValue({ provider });
    mount();
    expect(await screen.findByRole('link', { name: 'Register with the organizer' })).toHaveAttribute('href', 'https://register.example.test/event%20tickets');
    expect(screen.queryByRole('button', { name: /Continue to Stripe/ })).not.toBeInTheDocument();
  });
  it('supplies a readable default when the canonical registration action has no label', async () => {
    state.event.registration = { externalUrl: 'https://register.example.test', actionLabel: '   ' };
    ticketingRequest.mockResolvedValue({ provider: 'manual' });
    mount();
    expect(await screen.findByRole('link', { name: 'Register' })).toHaveAttribute('href', 'https://register.example.test/');
  });
  it.each(['javascript:alert(1)', 'https:register.example.test'])('does not render a rejected external registration destination: %s', async (externalUrl) => {
    state.event.registration = { externalUrl, actionLabel: 'Register with the organizer' };
    ticketingRequest.mockResolvedValue({ provider: 'manual' });
    mount();
    expect(await screen.findByText('Tickets are not sold on this site. Check this page again for registration details.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Register with the organizer' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Claim a ticket you already have' })).toHaveAttribute('href', '/ticket/claim');
  });
  it('offers no ticket claim when the event sells no tickets', async () => {
    ticketingRequest.mockResolvedValue({ provider: 'none' });
    mount();
    expect(await screen.findByText('Tickets are not sold on this site. Check this page again for registration details.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Claim a ticket you already have' })).not.toBeInTheDocument();
  });
  it.each([
    ['global-only deadlines', NARROW_SALES_WINDOW, {}],
    ['a tighter global window', NARROW_SALES_WINDOW, WIDE_SALES_WINDOW],
    ['a tighter ticket-type window', WIDE_SALES_WINDOW, NARROW_SALES_WINDOW],
    ['ticket-type-only deadlines', {}, NARROW_SALES_WINDOW],
  ])('shows the effective sales window in the event timezone for %s', async (_label, globalWindow, typeWindow) => {
    state.event.timezone = 'Etc/GMT+5';
    ticketingRequest.mockResolvedValue({
      ...CATALOG, ...globalWindow,
      ticketTypes: CATALOG.ticketTypes.map((type) => ({ ...type, ...typeWindow })),
    });
    mount();
    expect(await screen.findByText('Sales open May 2, 2030, 10:00 AM GMT-5')).toBeInTheDocument();
    expect(screen.getByText('Sales close Jun 1, 2030, 1:00 PM GMT-5')).toBeInTheDocument();
    expect(screen.getAllByText(/^Sales (open|close) /)).toHaveLength(2);
  });
  it('leaves the year out of a sales time in the event year', async () => {
    state.event.timezone = 'Etc/GMT+5';
    state.event.days = [{ date: '2030-06-20', startTime: '09:00', endTime: '18:00' }];
    ticketingRequest.mockResolvedValue({ ...CATALOG, ...NARROW_SALES_WINDOW });
    mount();
    expect(await screen.findByText('Sales open May 2, 10:00 AM GMT-5')).toBeInTheDocument();
    expect(screen.getByText('Sales close Jun 1, 1:00 PM GMT-5')).toBeInTheDocument();
  });
  it('shows no sales times on a sold-out type', async () => {
    ticketingRequest.mockResolvedValue({
      ...CATALOG, ...NARROW_SALES_WINDOW,
      ticketTypes: [{ ...CATALOG.ticketTypes[0], available: false, remaining: 0 }],
    });
    mount();
    expect(await screen.findByText('Sold out')).toBeInTheDocument();
    expect(screen.queryByText(/^Sales (open|close) /)).not.toBeInTheDocument();
  });
  it('validates attendee identity and refund terms, focusing the field that needs correction', async () => {
    mount();
    await choose(1);
    next('Attendees');
    next('Review');
    expect(screen.getByLabelText('First name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('First name')).toHaveFocus();
    expect(screen.getByLabelText('Attendee email')).toHaveAttribute('aria-invalid', 'true');
    // Review stays locked while this step fails.
    expect(screen.queryByRole('link', { name: /Review/ })).not.toBeInTheDocument();
    nameAttendees(1);
    next('Review');
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('checkbox')).toHaveFocus();
    expect(checkoutCalls()).toHaveLength(0);
  });
  it('sends a locked step address to the first step that needs work', async () => {
    render(<MemoryRouter initialEntries={['/tickets?step=review']}><Routes><Route path="/tickets" element={<Tickets />} /><Route path="*" element={<Location />} /></Routes></MemoryRouter>);
    expect(await screen.findByLabelText('Quantity — General admission')).toHaveTextContent('0');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
  it('shows a complete total and submits identities and quantities without trusting browser prices', async () => {
    mount();
    await fill(2);
    expect(screen.getByRole('button', { name: 'Continue to Stripe — $50' })).toBeInTheDocument();
    expect(screen.getByText(CATALOG.refundPolicy)).toBeInTheDocument();
    expect(screen.getByText('Ticket 2: General admission for Synthetic Attendee 2')).toBeInTheDocument();
    expect(screen.getByText('attendee-2@example.test')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $50' }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    const body = ticketingRequest.mock.calls.find(([name]) => name === 'ticketingCheckout')[1].body;
    expect(body).toEqual({ requestId: expect.any(String), lang: 'en', catalogRevision: 1, lines: [{ ticketTypeId: 'general', quantity: 2, attendees: [
      { firstName: 'Synthetic', lastName: 'Attendee 1', email: 'attendee-1@example.test' },
      { firstName: 'Synthetic', lastName: 'Attendee 2', email: 'attendee-2@example.test' },
    ] }] });
    expect(JSON.stringify(body)).not.toMatch(/unitAmount|currency|priceId|entitlement/);
  });
  it.each([false, true])('retries the original frozen request after an uncertain response (storage refuses writes: %s)', async (storageRefused) => {
    let liveCatalog = CATALOG;
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return liveCatalog;
      throw new TicketingRequestError('network', 'Connection interrupted');
    });
    mount();
    await fill();
    const storage = storageRefused ? vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage unavailable', 'SecurityError');
    }) : null;
    try {
      fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
      await screen.findByText('Connection interrupted');
      liveCatalog = { ...CATALOG, catalogRevision: 2, refundPolicy: 'Updated refund policy.' };
      expect(screen.queryByLabelText('Quantity — General admission')).not.toBeInTheDocument();
      vi.useFakeTimers();
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.queryByRole('button', { name: /^Try (loading )?again$/ })).not.toBeInTheDocument();
      expect(checkoutCalls()).toHaveLength(1);
      vi.useRealTimers();
      fireEvent.click(screen.getByRole('button', { name: 'Resume existing checkout' }));
      await waitFor(() => expect(checkoutCalls()).toHaveLength(2));
      const [first, second] = checkoutCalls();
      expect(second[1].body).toEqual(first[1].body);
      expect(second[1].body.catalogRevision).toBe(1);
      const saved = sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a');
      if (storageRefused) expect(saved).toBeNull();
      else expect(saved).not.toContain('attendee-1@example.test');
    } finally {
      vi.useRealTimers();
      storage?.mockRestore();
    }
  });
  it('requires renewed acceptance after changed prices or terms and waits for the refreshed catalog', async () => {
    const changed = { ...CATALOG, catalogRevision: 2, refundPolicy: 'Refunds are available until May 1.',
      ticketTypes: CATALOG.ticketTypes.map((type) => ({ ...type, unitAmount: 3500 })) };
    let catalogCalls = 0;
    let refresh;
    ticketingRequest.mockImplementation((name, { body } = {}) => {
      if (name === 'ticketingCatalog') {
        catalogCalls += 1;
        return catalogCalls === 1 ? Promise.resolve(CATALOG) : new Promise((resolve) => { refresh = resolve; });
      }
      if (body.catalogRevision === 1) return Promise.reject(refusal('catalog-changed', 'Ticket prices or terms have changed. Review the updated catalog before continuing.', 409));
      return Promise.resolve({ orderId: 'order-synthetic', checkoutUrl: null });
    });
    mount(); await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('Loading ticket information…');
    expect(screen.queryByRole('button', { name: /Continue to Stripe/ })).not.toBeInTheDocument();
    expect(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a')).toBeNull();
    await act(async () => refresh(changed));
    expect(screen.getByText(changed.refundPolicy)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Ticket prices or terms have changed.');
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(screen.getByText('attendee-1@example.test')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $35' }));
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-invalid', 'true');
    expect(ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout')).toHaveLength(1);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $35' }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    const calls = ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout');
    expect(calls).toHaveLength(2);
    expect(calls[1][1].body.catalogRevision).toBe(2);
    expect(calls[1][1].body.requestId).not.toBe(calls[0][1].body.requestId);
  });
  it('restores a pending request after reload without retaining attendee details', async () => {
    sessionStorage.setItem('eventrunner.ticket-checkout.purchaser-a', JSON.stringify({ requestId: 'saved-request-123456789' }));
    mount();
    await screen.findByRole('button', { name: 'Resume existing checkout' });
    fireEvent.click(screen.getByRole('button', { name: 'Resume existing checkout' }));
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledWith('ticketingCheckout', expect.objectContaining({ body: { requestId: 'saved-request-123456789', resume: true } })));
  });
  it('returns to selection on a definite no-order capacity refusal', async () => {
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      throw refusal('sold-out', 'The last seat was purchased.', 409);
    });
    mount(); await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('The last seat was purchased.');
    expect(await screen.findByLabelText('Quantity — General admission')).toBeInTheDocument();
    expect(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a')).toBeNull();
  });
  it('keeps the cart and starts a new order after Stripe refused the payment page', async () => {
    let calls = 0;
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      calls += 1;
      throw refusal('checkout-refused', 'Stripe did not accept this order. You were not charged.', 409);
    });
    mount(); await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('Stripe did not accept this order. You were not charged.');
    expect(screen.getByText('attendee-1@example.test')).toBeInTheDocument();
    expect(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /Continue to Stripe/ }));
    await waitFor(() => expect(calls).toBe(2));
    const sent = ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout').map(([, options]) => options.body.requestId);
    expect(new Set(sent).size).toBe(2);
  });
  it.each([
    ['duplicate-free-recipient', 400, 'Name each attendee'],
    ['email-ending-required', 400, 'Name each attendee'],
    ['free-seat-limit', 403, 'Choose your tickets'],
    ['inventory-invalid', 503, 'Review your total'],
    ['a-code-this-page-does-not-know', 409, 'Review your total'],
  ])('keeps the typed details after a %s refusal and opens the step to correct', async (code, status, heading) => {
    let calls = 0;
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      if (++calls === 1) throw refusal(code, 'The server refused this order.', status);
      return { orderId: 'order-synthetic', checkoutUrl: null };
    });
    mount(); await fill(2);
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    const alert = await screen.findByText('The server refused this order.');
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    await waitFor(() => expect(alert).toHaveFocus());
    if (heading === 'Name each attendee') {
      expect(ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCatalog')).toHaveLength(1);
    }
    expect(screen.queryByRole('button', { name: 'Resume existing checkout' })).not.toBeInTheDocument();
    expect(screen.queryByText(/We don’t know whether checkout was completed/)).not.toBeInTheDocument();
    expect(readCheckoutAttempt('purchaser-a')).toBeNull();
    toReview();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    const [first, second] = checkoutCalls().map(([, { body }]) => body);
    expect(second.lines).toEqual(first.lines);
    expect(second.requestId).not.toBe(first.requestId);
  });
  it('clears a first-submission profile refusal so reload returns to ticket selection', async () => {
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      throw refusal('account-not-ready', 'Your account is still being set up. Wait a moment and try again.', 503);
    });
    const view = mount(); await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('Your account is still being set up. Wait a moment and try again.');
    // The buyer stays on Review with the same cart and attendees.
    expect(screen.getByText('General admission × 1')).toBeInTheDocument();
    expect(screen.getByText('attendee-1@example.test')).toBeInTheDocument();
    expect(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a')).toBeNull();

    view.unmount(); mount();
    expect(await screen.findByLabelText('Quantity — General admission')).toHaveTextContent('0');
    expect(screen.queryByRole('button', { name: 'Resume existing checkout' })).not.toBeInTheDocument();
    expect(ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout')).toHaveLength(1);
  });
  it('says that no order was made when the security check refuses a new one, and offers the button again', async () => {
    let calls = 0;
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      if (++calls === 1) throw new TicketingRequestError('security-check', 'A blocker or the network stopped a security check.', 401);
      return { orderId: 'order-synthetic', checkoutUrl: null };
    });
    mount(); await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('A blocker or the network stopped a security check. No order was made.');
    expect(screen.getByText('attendee-1@example.test')).toBeInTheDocument();
    expect(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume existing checkout' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
  });
  it('keeps the saved order when the security check refuses a resume', async () => {
    const saved = JSON.stringify({ requestId: 'saved-request-123456789' });
    sessionStorage.setItem('eventrunner.ticket-checkout.purchaser-a', saved);
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      throw new TicketingRequestError('security-check', 'A blocker or the network stopped a security check.', 401);
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume existing checkout' }));
    await screen.findByText('A blocker or the network stopped a security check.');
    expect(JSON.parse(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a'))).toMatchObject({ requestId: 'saved-request-123456789' });
    expect(screen.getByRole('button', { name: 'Resume existing checkout' })).toBeInTheDocument();
  });
  it.each([
    { requestId: 'stale-request-123456789' },
    { orderId: 'ord_1234567890abcdef1234567890abcdef12345678' },
  ])('clears a saved reference only when its explicit resume confirms it is unavailable: %j', async (attempt) => {
    sessionStorage.setItem('eventrunner.ticket-checkout.purchaser-a', JSON.stringify(attempt));
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      throw new TicketingRequestError('not-found', 'This order is not available to this account.', 404);
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume existing checkout' }));
    expect(await screen.findByLabelText('Quantity — General admission')).toHaveTextContent('0');
    expect(screen.getByRole('alert')).toHaveTextContent('Choose your tickets again.');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Resume existing checkout' })).not.toBeInTheDocument();
    expect(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a')).toBeNull();
    expect(ticketingRequest).toHaveBeenCalledWith('ticketingCheckout', expect.objectContaining({ body: { ...attempt, resume: true } }));
  });
  it.each([false, true])('keeps a missing saved order on closed Tickets (closed during resume: %s)', async (closesDuringResume) => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      vi.setSystemTime(new Date(closesDuringResume ? '2025-03-01T18:00:00Z' : '2025-03-01T18:01:00Z'));
      Object.assign(state.event, {
        announcedAt: '2025-01-01T00:00',
        days: [{ date: '2025-03-01', startTime: '09:00', endTime: '18:00' }],
      });
      const storageKey = 'eventrunner.ticket-checkout.purchaser-a';
      sessionStorage.setItem(storageKey, JSON.stringify({ orderId: 'ord_1234567890abcdef1234567890abcdef12345678' }));
      let refuseResume;
      const resume = new Promise((_, reject) => { refuseResume = reject; });
      ticketingRequest.mockImplementation((name) => {
        if (name === 'ticketingCatalog') return Promise.resolve(CATALOG);
        return name === 'ticketingCheckout' ? resume : Promise.reject(new TicketingRequestError('network', 'No answer.'));
      });
      render(<MemoryRouter initialEntries={['/tickets']}><Location /><Tickets /></MemoryRouter>);
      fireEvent.click(await screen.findByRole('button', { name: 'Resume existing checkout' }));
      if (closesDuringResume) act(() => vi.advanceTimersByTime(60_000));
      expect(screen.getByRole('heading', { name: 'Tickets', level: 1 })).toBeInTheDocument();

      await act(async () => refuseResume(new TicketingRequestError('not-found', 'Order unavailable.', 404)));

      expect(screen.getByText(/^Location: \/tickets$/)).toBeInTheDocument();
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('The saved checkout is no longer available. Registration has ended. Select View your tickets to see tickets you already have.');
      expect(alert).toHaveFocus();
      expect(screen.getByRole('link', { name: 'View your tickets' })).toHaveAttribute('href', '/tickets/mine');
      expect(screen.queryByRole('button', { name: 'Resume existing checkout' })).not.toBeInTheDocument();
      expect(sessionStorage.getItem(storageKey)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it('recovers an active held order when selection resumes after clearing a stale request', async () => {
    const staleId = 'stale-request-123456789';
    const existingOrderId = 'ord_1234567890abcdef1234567890abcdef12345678';
    sessionStorage.setItem('eventrunner.ticket-checkout.purchaser-a', JSON.stringify({ requestId: staleId }));
    ticketingRequest.mockImplementation(async (name, { body } = {}) => {
      if (name === 'ticketingCatalog') return CATALOG;
      if (body.resume) throw new TicketingRequestError('not-found', 'This order is not available to this account.', 404);
      const error = new TicketingRequestError('purchase-in-progress', 'Finish your existing checkout.', 409);
      error.existingOrderId = existingOrderId;
      throw error;
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume existing checkout' }));
    await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText(`Location: /tickets/status?orderId=${existingOrderId}`);
    const calls = ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout');
    expect(calls).toHaveLength(2);
    expect(calls[1][1].body.requestId).not.toBe(staleId);
    expect(JSON.parse(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a'))).toEqual({ requestId: null, orderId: existingOrderId });
  });
  it.each([
    ['ticketing-unavailable', 503],
    ['not-found', 404],
  ])('preserves an initial %s response until explicit resume checks the saved request', async (code, status) => {
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      throw new TicketingRequestError(code, 'The checkout outcome is not confirmed.', status);
    });
    const view = mount(); await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('The checkout outcome is not confirmed.');
    const firstBody = ticketingRequest.mock.calls.find(([name]) => name === 'ticketingCheckout')[1].body;
    expect(screen.queryByLabelText('Quantity — General admission')).not.toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a'))).toEqual({ requestId: firstBody.requestId, orderId: null });

    view.unmount(); mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume existing checkout' }));
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledWith('ticketingCheckout', expect.objectContaining({ body: { requestId: firstBody.requestId, resume: true } })));
  });
  it.each([false, true])('keeps an earlier uncertain attempt if the purchaser profile disappears before retry (reload: %s)', async (reload) => {
    let checkoutCalls = 0;
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      checkoutCalls += 1;
      if (checkoutCalls === 1) throw new TicketingRequestError('network', 'Connection interrupted');
      throw new TicketingRequestError('account-not-ready', 'Your account is still being set up. Wait a moment and try again.', 503);
    });
    const view = mount(); await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('Connection interrupted');
    const firstBody = ticketingRequest.mock.calls.find(([name]) => name === 'ticketingCheckout')[1].body;
    if (reload) { view.unmount(); mount(); }
    fireEvent.click(await screen.findByRole('button', { name: 'Resume existing checkout' }));
    await screen.findByText('Your account is still being set up. Wait a moment and try again.');
    expect(screen.getByRole('button', { name: 'Resume existing checkout' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Quantity — General admission')).not.toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a'))).toEqual({ requestId: firstBody.requestId, orderId: null });
    const calls = ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout');
    expect(calls).toHaveLength(2);
    expect(calls[1][1].body).toEqual(reload ? { requestId: firstBody.requestId, resume: true } : firstBody);
  });
  it('opens the purchaser’s existing order when another device already reserved seats', async () => {
    const error = new TicketingRequestError('purchase-in-progress', 'Finish your existing checkout.', 409);
    error.existingOrderId = 'ord_1234567890abcdef1234567890abcdef12345678';
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      throw error;
    });
    mount(); await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText(`Location: /tickets/status?orderId=${error.existingOrderId}`);
    expect(JSON.parse(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a'))).toEqual({ requestId: null, orderId: error.existingOrderId });
  });
  it('says that a new order is being made, and never calls it an existing one', async () => {
    let refuse;
    ticketingRequest.mockImplementation((name) => (name === 'ticketingCatalog' ? Promise.resolve(CATALOG) : new Promise((_, reject) => { refuse = reject; })));
    mount(); await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    expect(screen.getByRole('heading', { name: 'Making your order' })).toHaveFocus();
    expect(screen.getByText('Stripe’s payment page opens next. Keep this page open.')).toBeInTheDocument();
    expect(screen.queryByText(/Continue your existing order|already saved/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'View order status' })).not.toBeInTheDocument();
    await act(async () => refuse(new TicketingRequestError('network', 'Connection interrupted')));
    expect(screen.getByRole('heading', { name: 'Check your order' })).toBeInTheDocument();
    expect(screen.getByText('Your order may already hold seats. Check or resume it before you start another.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Resume existing checkout' })).toBeInTheDocument();
    expect(screen.queryByText(/Continue your existing order|already saved/)).not.toBeInTheDocument();
  });
  it('repeats a held checkout with its original request ID and attendee details', async () => {
    let finishFirst;
    ticketingRequest.mockImplementation((name) => {
      if (name === 'ticketingCatalog') return Promise.resolve(CATALOG);
      if (checkoutCalls().length === 1) return new Promise((resolve) => { finishFirst = resolve; });
      return Promise.resolve({ orderId: 'order-synthetic', checkoutUrl: null });
    });
    mount();
    await fill();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
      expect(screen.getByRole('button', { name: 'Opening your order…' })).toBeVisible();
      act(() => vi.advanceTimersByTime(15_000));
      expect(screen.getByText(/We don’t know whether checkout was completed/)).toBeVisible();
      const first = checkoutCalls()[0][1];
      expect(screen.getByRole('link', { name: /Check my order/ })).toHaveAttribute('href', `/tickets/status?requestId=${first.body.requestId}`);
      fireEvent.click(screen.getByRole('button', { name: 'Resume existing checkout' }));
      const [, [, retry]] = checkoutCalls();
      expect(retry.body).toEqual(first.body);
      expect(first.signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    await act(async () => finishFirst({ orderId: 'stale-order', checkoutUrl: null }));
    expect(screen.getByText('Location: /tickets/status?orderId=order-synthetic')).toBeVisible();
  });
  it('resumes a saved order reference without inventing a new request id or attendee body', async () => {
    sessionStorage.setItem('eventrunner.ticket-checkout.purchaser-a', JSON.stringify({ orderId: 'ord_1234567890abcdef1234567890abcdef12345678' }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume existing checkout' }));
    await waitFor(() => expect(ticketingRequest).toHaveBeenCalledWith('ticketingCheckout', expect.objectContaining({ body: { orderId: 'ord_1234567890abcdef1234567890abcdef12345678', resume: true } })));
  });
  it('does not issue another POST for double activation while checkout is running', async () => {
    let resolve;
    ticketingRequest.mockImplementation((name) => name === 'ticketingCatalog' ? Promise.resolve(CATALOG) : new Promise((done) => { resolve = done; }));
    mount(); await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Opening your order…' }));
    expect(ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingCheckout')).toHaveLength(1);
    await act(async () => resolve({ orderId: 'order-synthetic', checkoutUrl: null, status: 'pending' }));
  });
});

describe('registration questions in the ticket stepper', () => {
  const VIP = { id: 'vip', name: 'VIP', description: 'Front rows', unitAmount: 5000, available: true, remaining: 3, minPerOrder: 1, maxPerOrder: 3 };
  beforeEach(() => {
    sessionStorage.clear();
    state.form = FORM;
    state.pushForm = null;
    state.consentCommits = [];
    state.auth = { user: { uid: 'purchaser-a', email: 'purchaser@example.test', emailVerified: true }, loading: false };
    state.event = { name: 'Synthetic event', timezone: 'UTC', historicalDemo: false, registration: {} };
    ticketingRequest.mockReset();
    ticketingRequest.mockImplementation(async (name) => name === 'ticketingCatalog' ? CATALOG : { orderId: 'order-synthetic', checkoutUrl: null });
  });
  async function toQuestions(quantity = 2) {
    await choose(quantity);
    next('Attendees');
    nameAttendees(quantity);
    next('Questions');
  }
  function answerOrganization(index, value) {
    fireEvent.change(screen.getAllByLabelText('Organization (required)')[index], { target: { value } });
  }

  it('shows the Questions step only when the registration form asks something', async () => {
    state.form = { ...FORM, standard: {} };
    const view = mount();
    await choose(1);
    expect(screen.queryByText('Questions')).not.toBeInTheDocument();
    next('Attendees');
    expect(screen.getByRole('button', { name: 'Next: Review' })).toBeInTheDocument();
    view.unmount();

    state.form = FORM;
    mount();
    await choose(1);
    expect(screen.getByText('Questions')).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 4')).toBeInTheDocument();
    next('Attendees');
    expect(screen.getByRole('button', { name: 'Next: Questions' })).toBeInTheDocument();
  });

  it('requires each attendee’s last name before review', async () => {
    mount();
    await choose(1);
    next('Attendees');
    nameAttendees(1);
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    expect(screen.getByLabelText('Last name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Enter the attendee’s last name.')).toBeInTheDocument();
    expect(checkoutCalls()).toHaveLength(0);
  });

  it('checks each attendee’s answers on Next and sends them per attendee with the form revision', async () => {
    // Only the ticket holder answers the photo and directory questions, so checkout never waits for them.
    state.form = { ...FORM, standard: { ...FORM.standard, phone: { enabled: true }, photoConsent: { enabled: true, required: true }, directoryListing: { enabled: true, required: true } } };
    mount();
    await toQuestions(2);
    expect(screen.getByRole('group', { name: 'Ticket 1: General admission for Synthetic Attendee 1' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Ticket 2: General admission for Synthetic Attendee 2' })).toBeInTheDocument();
    next('Review');
    const fields = screen.getAllByLabelText('Organization (required)');
    expect(fields[0]).toHaveAttribute('aria-invalid', 'true');
    expect(fields[1]).toHaveAttribute('aria-invalid', 'true');
    expect(fields[0]).toHaveFocus();
    expect(screen.getAllByText('Answer this question.')).toHaveLength(2);
    answerOrganization(0, '  Synthetic Org  ');
    answerOrganization(1, 'Second Org');
    fireEvent.change(screen.getAllByLabelText('Phone number')[0], { target: { value: '+1 (201) 555-0123' } });
    fireEvent.change(screen.getAllByLabelText('Phone number')[1], { target: { value: '+44 20 7946 0958' } });
    expect(screen.queryByRole('radio')).toBeNull();
    next('Review');
    expect(screen.getByText('Synthetic Org')).toBeInTheDocument();
    expect(screen.getByText('+1 (201) 555-0123', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('+44 20 7946 0958', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('Not answered')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I have read and accept the refund policy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $50' }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    expect(checkoutCalls()[0][1].body).toEqual({ requestId: expect.any(String), lang: 'en', catalogRevision: 1, formRevision: 4, lines: [{ ticketTypeId: 'general', quantity: 2, attendees: [
      { firstName: 'Synthetic', lastName: 'Attendee 1', email: 'attendee-1@example.test', answers: { organization: 'Synthetic Org', phone: { entered: '+1 (201) 555-0123', normalized: '+12015550123' } } },
      { firstName: 'Synthetic', lastName: 'Attendee 2', email: 'attendee-2@example.test', answers: { organization: 'Second Org', phone: { entered: '+44 20 7946 0958', normalized: '+442079460958' } } },
    ] }] });
  });

  it('sends no answers or form revision when every answer is blank', async () => {
    state.form = { ...FORM, standard: { organization: { enabled: true, required: false } } };
    mount();
    await toQuestions(1);
    next('Review');
    fireEvent.click(screen.getByRole('checkbox', { name: 'I have read and accept the refund policy' }));
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    const body = checkoutCalls()[0][1].body;
    expect(body).not.toHaveProperty('formRevision');
    expect(body.lines[0].attendees[0]).not.toHaveProperty('answers');
  });

  it('takes the newer form on form-changed, keeps answers still asked, and returns to Questions', async () => {
    const works = { id: 'q_works', kind: 'many_choices', label: 'Which workshops?', choices: ['Audio', 'Film'], required: false };
    state.form = { ...FORM, custom: [works, { id: 'q_guest', kind: 'yes_no', label: 'Bringing a guest?', required: false }] };
    let checkouts = 0;
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      checkouts += 1;
      if (checkouts === 1) throw refusal('form-changed', 'The registration questions changed.', 409);
      return { orderId: 'order-synthetic', checkoutUrl: null };
    });
    mount();
    await toQuestions(1);
    answerOrganization(0, 'Synthetic Org');
    fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
    for (const name of works.choices) fireEvent.click(screen.getByRole('checkbox', { name }));
    next('Review');
    fireEvent.click(screen.getByRole('checkbox', { name: 'I have read and accept the refund policy' }));
    // The live form moves on while the buyer reviews; the page stays pinned.
    const NEWER = { standard: { organization: { enabled: true, required: true }, jobTitle: { enabled: true, required: true } }, custom: [{ ...works, choices: ['Audio', 'Video'] }], revision: 5 };
    act(() => state.pushForm(NEWER));
    expect(screen.getByText('Bringing a guest?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    // The step re-renders as the newer form lands, so query again until it settles.
    await waitFor(() => {
      expect(screen.getByText(/The registration questions changed while you were buying/)).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Answer the registration questions' })).toBeInTheDocument();
      expect(screen.getByLabelText('Job title (required)')).toBeInTheDocument();
    });
    expect(screen.getByLabelText('Organization (required)')).toHaveValue('Synthetic Org');
    expect(screen.getByLabelText('Job title (required)')).toHaveValue('');
    expect(screen.queryByRole('radio', { name: 'Yes' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Which workshops?' })).toHaveAccessibleDescription('A choice you made is no longer offered.');
    expect(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a')).toBeNull();
    next('Review');
    expect(screen.getByLabelText('Job title (required)')).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(screen.getByLabelText('Job title (required)'), { target: { value: 'Reporter' } });
    next('Review');
    expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    const [first, second] = checkoutCalls().map(([, options]) => options.body);
    expect(first.formRevision).toBe(4);
    expect(first.lines[0].attendees[0].answers).toEqual({ organization: 'Synthetic Org', q_works: ['Audio', 'Film'], q_guest: true });
    expect(second.formRevision).toBe(5);
    expect(second.lines[0].attendees[0].answers).toEqual({ organization: 'Synthetic Org', jobTitle: 'Reporter', q_works: ['Audio'] });
    expect(second.requestId).not.toBe(first.requestId);
  });

  it('waits for the existing listener when a refused checkout adds a Questions step', async () => {
    state.form = { ...FORM, standard: {} };
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      throw refusal('form-changed', 'The registration questions changed.', 409);
    });
    mount();
    await fill();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    const status = await screen.findByText('Loading the updated questions…');
    const region = screen.getByRole('region', { name: 'Ticket information' });
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(checkoutCalls()).toHaveLength(1);
    act(() => state.pushForm({ ...FORM, revision: 5 }));
    expect(screen.getByLabelText('Organization (required)')).toBeInTheDocument();
    expect(status).not.toBeInTheDocument();
    expect(region).toHaveAttribute('aria-busy', 'false');
    expect(checkoutCalls()).toHaveLength(1);
  });

  it('maps a server answer error to that attendee’s field, numbering lines sorted by ticket type id', async () => {
    // The catalog lists VIP first; the server numbers lines sorted by id, so line 0 is general.
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return { ...CATALOG, maxPerOrder: 6, ticketTypes: [VIP, ...CATALOG.ticketTypes] };
      throw refusal('invalid-checkout', 'lines.0.attendees.1.answers.organization: Use at most 200 characters.; lines.1.attendees.0.answers.organization: Answer this question.', 400);
    });
    mount();
    await screen.findByLabelText('Quantity — VIP');
    fireEvent.click(await screen.findByRole('button', { name: 'Add 1 VIP ticket' }));
    await choose(2);
    next('Attendees');
    nameAttendees(3);
    next('Questions');
    // Seats in page order: VIP 1, General 1, General 2.
    answerOrganization(0, 'VIP Org');
    answerOrganization(1, 'General Org 1');
    answerOrganization(2, 'General Org 2');
    next('Review');
    fireEvent.click(screen.getByRole('checkbox', { name: 'I have read and accept the refund policy' }));
    fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
    expect(await screen.findByText('Use at most 200 characters.')).toBeInTheDocument();
    const fields = screen.getAllByLabelText('Organization (required)');
    expect(fields[0]).toHaveAttribute('aria-invalid', 'true');
    expect(fields[1]).not.toHaveAttribute('aria-invalid', 'true');
    expect(fields[2]).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(screen.getAllByLabelText('Organization (required)')[0]).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'Answer the registration questions' })).toBeInTheDocument();
    expect(screen.queryByText(/lines\.0\.attendees/)).not.toBeInTheDocument();
    expect(sessionStorage.getItem('eventrunner.ticket-checkout.purchaser-a')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume existing checkout' })).not.toBeInTheDocument();
  });
});

describe('promo codes on the review step', () => {
  const PREVIEW = {
    code: 'EARLY', subtotalAmount: 4000, totalAmount: 4000, discountAmount: 1000,
    lines: [{ ticketTypeId: 'general', name: 'General admission', quantity: 2, unitAmount: 2000, lineAmount: 4000, listUnitAmount: 2500 }],
  };
  const previewCalls = () => ticketingRequest.mock.calls.filter(([name]) => name === 'ticketingPromoPreview');
  let checkoutError = null;
  beforeEach(() => {
    sessionStorage.clear();
    state.form = null;
    state.consentCommits = [];
    state.auth = { user: { uid: 'purchaser-a', email: 'purchaser@example.test', emailVerified: true }, loading: false };
    state.event = { name: 'Synthetic event', timezone: 'UTC', historicalDemo: false, registration: {} };
    checkoutError = null;
    ticketingRequest.mockReset();
    ticketingRequest.mockImplementation(async (name, { body } = {}) => {
      if (name === 'ticketingCatalog') return CATALOG;
      if (name === 'ticketingPromoPreview') {
        if (body.code.trim().toUpperCase() !== 'EARLY') throw new TicketingRequestError('promo-invalid', 'This code is not valid.', 400);
        return PREVIEW;
      }
      if (checkoutError) throw checkoutError;
      return { orderId: 'order-synthetic', status: 'pending', paymentStatus: 'pending', checkoutUrl: null };
    });
  });
  async function apply(code) {
    fireEvent.change(screen.getByLabelText('Promo code'), { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply code' }));
  }

  it('applies a code, shows the lower total, and sends the code with the order', async () => {
    mount(); await fill(2);
    await apply(' early ');
    expect(await screen.findByText('Promo code EARLY')).toBeInTheDocument();
    expect(previewCalls()[0][1].body).toEqual({ code: 'early', catalogRevision: 1, lines: [{ ticketTypeId: 'general', quantity: 2 }] });
    expect(screen.getByText('−$10')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $40' }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    expect(checkoutCalls()[0][1].body.promoCode).toBe('EARLY');
  });

  it('discards a pending promo response after the purchaser changes', async () => {
    let finish;
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      if (name === 'ticketingPromoPreview') return new Promise((resolve) => { finish = () => resolve(PREVIEW); });
      return { orderId: 'order-synthetic', checkoutUrl: null };
    });
    const view = mount(); await fill(2);
    await apply('EARLY');
    state.auth = { ...state.auth, user: { uid: 'purchaser-b', email: 'buyer-b@example.test', emailVerified: true } };
    view.rerender(<MemoryRouter initialEntries={['/tickets']}><Routes><Route path="/tickets" element={<Tickets />} /><Route path="*" element={<Location />} /></Routes></MemoryRouter>);
    await act(async () => finish());
    expect(screen.queryByText('Promo code EARLY')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Checking code…' })).not.toBeInTheDocument();
  });

  it('does not start checkout while a code check is still running', async () => {
    let finish;
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return CATALOG;
      if (name === 'ticketingPromoPreview') return new Promise((resolve) => { finish = () => resolve(PREVIEW); });
      return { orderId: 'order-synthetic', status: 'pending', paymentStatus: 'pending', checkoutUrl: null };
    });
    mount(); await fill(2);
    await apply('EARLY');
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $50' }));
    expect(checkoutCalls()).toHaveLength(0);
    await act(async () => finish());
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to Stripe — $40' }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    expect(checkoutCalls()).toHaveLength(1);
    expect(checkoutCalls()[0][1].body.promoCode).toBe('EARLY');
  });

  it('keeps a held promo code without repeating its rate-limited check', async () => {
    let finish;
    ticketingRequest.mockImplementation((name) => {
      if (name === 'ticketingCatalog') return Promise.resolve(CATALOG);
      if (name === 'ticketingPromoPreview') return new Promise((resolve) => { finish = resolve; });
      throw new Error('Unexpected checkout');
    });
    mount();
    await fill(2);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      await apply('EARLY');
      expect(screen.getByRole('button', { name: 'Checking code…' })).toBeVisible();
      act(() => vi.advanceTimersByTime(15_000));
      expect(screen.getByText(/We don’t know whether the promo code applies/)).toBeVisible();
      expect(screen.getByLabelText('Promo code')).toHaveValue('EARLY');
      const orderHelp = screen.getByRole('link', { name: 'How to find an earlier order (opens in a new tab)' });
      expect(orderHelp).toHaveAttribute('href', '/tickets/status');
      expect(orderHelp).toHaveAttribute('target', '_blank');
      expect(screen.queryByRole('button', { name: 'Apply code' })).toBeNull();
      fireEvent.keyDown(screen.getByLabelText('Promo code'), { key: 'Enter' });
      fireEvent.click(screen.getByRole('button', { name: /Continue to Stripe/ }));
      expect(previewCalls()).toHaveLength(1);
      expect(checkoutCalls()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
    await act(async () => finish(PREVIEW));
    expect(screen.getByText('Promo code EARLY')).toBeVisible();
  });

  it('uses the order read after a promoted checkout stalls to avoid spending a second code check', async () => {
    ticketingRequest.mockImplementation((name) => {
      if (name === 'ticketingCatalog') return Promise.resolve(CATALOG);
      if (name === 'ticketingPromoPreview') return Promise.resolve(PREVIEW);
      return new Promise(() => {});
    });
    mount();
    await fill(2);
    await apply('EARLY');
    const pay = await screen.findByRole('button', { name: 'Continue to Stripe — $40' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      fireEvent.click(pay);
      expect(screen.getByRole('button', { name: 'Opening your order…' })).toBeVisible();
      act(() => vi.advanceTimersByTime(15_000));
      expect(screen.getByText(/We don’t know whether checkout was completed/)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Resume existing checkout' })).toBeNull();
      const orderPath = `/tickets/status?requestId=${checkoutCalls()[0][1].body.requestId}`;
      const orderStatus = screen.getByRole('link', { name: 'Check my order' });
      expect(orderStatus).toHaveAttribute('href', orderPath);
      expect(orderStatus).not.toHaveAttribute('target');
      fireEvent.click(orderStatus);
      expect(screen.getByText(`Location: ${orderPath}`)).toBeVisible();
      expect(checkoutCalls()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a refused code by the field and sends no code', async () => {
    mount(); await fill(1);
    await apply('GUESS');
    expect(await screen.findByText('This code is not valid.')).toBeInTheDocument();
    expect(screen.getByLabelText('Promo code')).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $25' }));
    await screen.findByText('Location: /tickets/status?orderId=order-synthetic');
    expect(checkoutCalls()[0][1].body).not.toHaveProperty('promoCode');
  });

  it('drops an applied code when the tickets change', async () => {
    mount(); await fill(2);
    await apply('EARLY');
    await screen.findByText('Promo code EARLY');
    fireEvent.click(screen.getByRole('link', { name: 'Back' }));
    fireEvent.click(screen.getByRole('link', { name: 'Back' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove 1 General admission ticket' }));
    toReview();
    await screen.findByRole('button', { name: 'Continue to Stripe — $25' });
    expect(screen.queryByText('Promo code EARLY')).not.toBeInTheDocument();
  });

  it('removes the code when checkout refuses it, and keeps no order', async () => {
    mount(); await fill(2);
    await apply('EARLY');
    await screen.findByText('Promo code EARLY');
    checkoutError = refusal('promo-exhausted', 'This code has no uses left.', 409);
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $40' }));
    expect(await screen.findAllByText('This code has no uses left.')).not.toHaveLength(0);
    expect(screen.queryByText('Promo code EARLY')).not.toBeInTheDocument();
    // A refused code is refused before any order, so no saved checkout is kept.
    expect(readCheckoutAttempt('purchaser-a')).toBeNull();
  });

  it('adds a reception with its acknowledgement for one attendee and sends only the choice', async () => {
    const reception = { id: 'reception', name: 'Evening reception', description: 'Two drinks and appetizers.', unitAmount: 1500,
      acknowledgement: 'I am 21 or older.', ticketTypeIds: ['general'], remaining: 5, available: true };
    ticketingRequest.mockImplementation(async (name) => name === 'ticketingCatalog' ? { ...CATALOG, addOns: [reception] } : { orderId: 'order-synthetic', status: 'pending', paymentStatus: 'pending', checkoutUrl: null });
    mount();
    await choose(1);
    next('Attendees');
    nameAttendees(1);
    expect(screen.getByText('Two drinks and appetizers.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Add Evening reception — $15' }));
    next('Review');
    expect(await screen.findByText('Confirm this statement to add Evening reception.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I am 21 or older.' }));
    next('Review');
    expect(await screen.findByText('Evening reception × 1')).toBeInTheDocument();
    expect(screen.getByText('Add-ons: Evening reception')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I have read and accept the refund policy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $40' }));
    await waitFor(() => expect(checkoutCalls()).toHaveLength(1));
    const [, { body }] = checkoutCalls()[0];
    expect(body.lines[0].attendees[0].addOns).toEqual([{ id: 'reception', acknowledged: true }]);
    expect(JSON.stringify(body)).not.toContain('1500');
  });

  it('asks again for an acknowledgement after the organizer changes its statement', async () => {
    const reception = { id: 'reception', name: 'Evening reception', description: '', unitAmount: 1500,
      acknowledgement: 'I am 21 or older.', ticketTypeIds: ['general'], remaining: null, available: true };
    const changed = { ...CATALOG, catalogRevision: 2, addOns: [{ ...reception, acknowledgement: 'I am 21 or older and will show ID.' }] };
    let catalogCalls = 0;
    ticketingRequest.mockImplementation(async (name, { body } = {}) => {
      if (name === 'ticketingCatalog') { catalogCalls += 1; return catalogCalls === 1 ? { ...CATALOG, addOns: [reception] } : changed; }
      if (body.catalogRevision === 1) throw refusal('catalog-changed', 'Ticket prices or terms have changed. Review the updated catalog before continuing.', 409);
      return { orderId: 'order-synthetic', status: 'pending', paymentStatus: 'pending', checkoutUrl: null };
    });
    mount();
    await choose(1);
    next('Attendees');
    nameAttendees(1);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Add Evening reception — $15' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'I am 21 or older.' }));
    next('Review');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'I have read and accept the refund policy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $40' }));
    const statement = await screen.findByRole('checkbox', { name: 'I am 21 or older and will show ID.' });
    expect(statement).not.toBeChecked();
    expect(checkoutCalls()).toHaveLength(1);
    fireEvent.click(statement);
    next('Review');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'I have read and accept the refund policy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stripe — $40' }));
    await waitFor(() => expect(checkoutCalls()).toHaveLength(2));
    expect(checkoutCalls()[1][1].body.lines[0].attendees[0].addOns).toEqual([{ id: 'reception', acknowledged: true }]);
  });

  it('prices chosen add-ons in the promo preview and charges the preview total', async () => {
    const reception = { id: 'reception', name: 'Evening reception', description: '', unitAmount: 1500,
      acknowledgement: '', ticketTypeIds: ['general'], remaining: null, available: true };
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return { ...CATALOG, addOns: [reception] };
      if (name === 'ticketingPromoPreview') return { ...PREVIEW, subtotalAmount: 2000, totalAmount: 3500, discountAmount: 500,
        lines: [{ ticketTypeId: 'general', name: 'General admission', quantity: 1, unitAmount: 2000, lineAmount: 2000, listUnitAmount: 2500 }],
        addOnLines: [{ addOnId: 'reception', name: 'Evening reception', quantity: 1, unitAmount: 1500, lineAmount: 1500 }] };
      return { orderId: 'order-synthetic', status: 'pending', paymentStatus: 'pending', checkoutUrl: null };
    });
    mount();
    await choose(1);
    next('Attendees');
    nameAttendees(1);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Add Evening reception — $15' }));
    next('Review');
    await screen.findByText('Evening reception × 1');
    await apply('EARLY');
    await screen.findByText('Promo code EARLY');
    expect(previewCalls()[0][1].body.lines).toEqual([{ ticketTypeId: 'general', quantity: 1, addOns: [{ id: 'reception', quantity: 1 }] }]);
    expect(screen.getByRole('button', { name: 'Continue to Stripe — $35' })).toBeInTheDocument();
  });
});

describe('the ticket page in Spanish', () => {
  const spanish = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, words) => words };
  const page = (language) => <LanguageContext.Provider value={language}>{ticketRoute()}</LanguageContext.Provider>;
  const press = (name) => fireEvent.click(screen.getByRole('button', { name }));
  // Words of the page's own English. The catalog and the form keep the organizer's words.
  const ENGLISH = /\b(the|your|ticket|tickets|step|next|back|total for|attendee|attendees|choose|enter|answer|required|refund policy|continue|sold out|add|remove)\b/i;
  const ownWords = (container) => {
    const copy = container.cloneNode(true);
    const labels = [...container.querySelectorAll('[aria-label]')].map((node) => node.getAttribute('aria-label'));
    return [copy.textContent, ...labels].join(' ').replaceAll(CATALOG.refundPolicy, '');
  };

  beforeEach(() => {
    sessionStorage.clear();
    state.form = FORM;
    state.auth = { user: { uid: 'purchaser-a', email: 'purchaser@example.test', emailVerified: true }, loading: false };
    state.event = { name: 'Synthetic event', timezone: 'UTC', historicalDemo: false, registration: {} };
    ticketingRequest.mockReset();
    ticketingRequest.mockImplementation(async (name) => {
      if (name === 'ticketingCatalog') return { ...CATALOG, salesEndAt: '2030-06-03T20:00:00.000Z' };
      throw new TicketingRequestError('promo-invalid', 'This code is not valid.', 400);
    });
  });

  it.each([
    [{ status: 'expired', paymentStatus: 'expired' }, 'Tu pedido anterior venció. No se cobró nada.'],
    [{ status: 'failed', paymentStatus: 'failed' }, 'Tu banco no completó el pago de tu pedido anterior. No se emitieron entradas.'],
    [{ status: 'free', paymentStatus: 'succeeded' }, 'Tu pedido anterior está confirmado y sus entradas ya se emitieron.'],
    [{ status: 'refunded', paymentStatus: 'succeeded' }, 'Tu pedido anterior fue reembolsado.'],
  ])('says what became of an earlier order: %j', async (order, words) => {
    sessionStorage.setItem('eventrunner.ticket-checkout.purchaser-a', JSON.stringify({ orderId: 'order-synthetic' }));
    ticketingRequest.mockImplementation(async (name) => (name === 'ticketingCatalog' ? CATALOG : order));
    render(page(spanish));
    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it('shows no English of its own on any step, in errors or in a refusal', async () => {
    const { container } = render(page(spanish));
    const add = await screen.findByRole('button', { name: 'Agregar 1 entrada de General admission' });
    press('Siguiente: Asistentes');
    expect(screen.getByRole('alert')).toHaveTextContent('Elige al menos una entrada.');
    expect(ownWords(container)).not.toMatch(ENGLISH);
    fireEvent.click(add);
    expect(container).toHaveTextContent('Total de 1 entrada');
    expect(container).toHaveTextContent(/La venta cierra: .*jun/);

    press('Siguiente: Asistentes');
    press('Siguiente: Preguntas');
    expect(screen.getByLabelText('Nombre')).toHaveAccessibleDescription(/Escribe el nombre de la persona\./);
    expect(ownWords(container)).not.toMatch(ENGLISH);
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText('Apellido'), { target: { value: 'Prueba' } });
    fireEvent.change(screen.getByLabelText('Correo electrónico de la persona'), { target: { value: 'ana@example.test' } });

    press('Siguiente: Preguntas');
    press('Siguiente: Resumen');
    const organization = screen.getByLabelText('Organización (obligatoria)');
    expect(organization).toHaveAccessibleDescription(/Responde esta pregunta\./);
    fireEvent.change(organization, { target: { value: 'Redacción' } });

    press('Siguiente: Resumen');
    expect(container).toHaveTextContent('Entrada 1: General admission para Ana Prueba');
    fireEvent.change(screen.getByLabelText('Código promocional'), { target: { value: 'NADA' } });
    press('Aplicar el código');
    expect(await screen.findByText('Este código no es válido.')).toBeInTheDocument();
    press(/^Continuar a Stripe/);
    expect(screen.getByText('Lee y acepta la política de reembolsos antes de continuar.')).toBeInTheDocument();
    expect(ownWords(container)).not.toMatch(ENGLISH);
  });

  it('says which days each type is for once one type is a day ticket, on the list and before payment', async () => {
    const [general] = CATALOG.ticketTypes;
    state.event = { ...state.event, days: [{ id: 'fri', date: '2030-05-10' }, { id: 'sat', date: '2030-05-11' }] };
    ticketingRequest.mockResolvedValue({ ...CATALOG, ticketTypes: [{ ...general, dayIds: ['fri'] }, { ...general, id: 'full', name: 'Full pass', dayIds: null }] });
    const { rerender } = render(page(englishLanguage));
    expect(await screen.findByText('Valid only on Friday, May 10')).toBeInTheDocument();
    expect(screen.getByText('Valid on all event days')).toBeInTheDocument();
    expect(screen.queryByText(/include full-event admission/)).not.toBeInTheDocument();
    rerender(page(spanish));
    expect(screen.getByText('Acceso todos los días del evento')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar 1 entrada de General admission' }));
    press('Siguiente: Asistentes');
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText('Apellido'), { target: { value: 'Prueba' } });
    fireEvent.change(screen.getByLabelText('Correo electrónico de la persona'), { target: { value: 'ana@example.test' } });
    press('Siguiente: Preguntas');
    fireEvent.change(screen.getByLabelText('Organización (obligatoria)'), { target: { value: 'Redacción' } });
    press('Siguiente: Resumen');
    expect(screen.getByText('Acceso solo el viernes 10 de mayo')).toBeInTheDocument();
  });

  it('adds no day line while every type is for the whole event', async () => {
    render(page(englishLanguage));
    await screen.findByRole('button', { name: 'Add 1 General admission ticket' });
    expect(screen.queryByText(/Valid on/)).not.toBeInTheDocument();
    expect(screen.getByText(/All ticket types include full-event admission/)).toBeInTheDocument();
  });

  it('changes a message that is already on screen when the reader changes the language', async () => {
    const { rerender } = render(page(englishLanguage));
    await screen.findByRole('button', { name: 'Add 1 General admission ticket' });
    press('Next: Attendees');
    expect(screen.getByRole('alert')).toHaveTextContent('Choose at least one ticket.');
    rerender(page(spanish));
    expect(screen.getByRole('alert')).toHaveTextContent('Elige al menos una entrada.');
  });

  it('gives the reason in Spanish when sales are paused', async () => {
    ticketingRequest.mockResolvedValue({ ...CATALOG, salesEnabled: false, closedReason: 'Ticket sales are paused.' });
    render(page(spanish));
    expect(await screen.findByText('La venta de entradas está en pausa.')).toBeInTheDocument();
  });
});
