// The overview (issue #179): /admin opens here, and every figure on it is
// the number getEventStats answered, printed inside the sentence that says
// what it counts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const configSubscriptions = new Map();
vi.mock('../../lib/clientErrorReport.js', async (importOriginal) => ({ ...(await importOriginal()), reportClientError: vi.fn() }));
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext, _onStatus, onSettled) => {
    configSubscriptions.set(docId, onNext);
    onSettled?.();
    return () => configSubscriptions.delete(docId);
  },
}));
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (_name, onNext) => {
    onNext([]);
    return () => {};
  },
}));
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {},
  onAuthStateChanged: (_auth, next) => {
    next({ uid: 'admin-1', email: 'admin@example.org', getIdToken: async () => 'id-token' });
    return () => {};
  },
  signInWithCustomToken: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ name })),
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn((ref) => ref),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn(() => Promise.resolve({ docs: [], metadata: { fromCache: false } })),
}));

import App from '../../App.jsx';
import { markTourDone } from '../tourState.js';
import { reportClientError } from '../../lib/clientErrorReport.js';

// A distinct value for every figure, so a swapped mapping cannot pass.
const STATS = {
  readAt: '2026-10-14T13:14:00.000Z',
  registrations: {
    total: 412,
    byStatus: { pending: 120, ticketed: 30, approved: 250, revoked: 12 },
    profileComplete: 300,
  },
  tickets: { total: 280, byStatus: { valid: 260, refunded: 13, cancelled: 5, pending_info: 2 }, unclaimed: 11, unclaimedNoAccount: 8 },
  speakers: { total: 24, byStatus: { draft: 6, invited: 7, accepted: 3, approved: 4, removed: 1 } },
  content: {
    cmsContent: { published: 90, drafts: 8 },
    cmsSchedule: { published: 48, drafts: 9 },
    cmsOrganizations: { published: 11, drafts: 0 },
    cmsTimeline: { published: 0, drafts: 0 },
    cmsUpdates: { published: 17, drafts: 14 },
    cmsPages: { published: 15, drafts: 16 },
  },
  funnel: [
    { id: 'people', count: 420 },
    { id: 'accounts', count: 412 },
    { id: 'ticketed-or-approved', count: 280 },
    { id: 'approved', count: 250 },
  ],
};

/** Every figure at zero: the endpoint's answer for an empty deployment. */
const ZERO = {
  readAt: '2026-10-14T13:14:00.000Z',
  registrations: { total: 0, byStatus: { pending: 0, ticketed: 0, approved: 0, revoked: 0 }, profileComplete: 0 },
  tickets: { total: 0, byStatus: { valid: 0, refunded: 0, cancelled: 0, pending_info: 0 }, unclaimed: 0, unclaimedNoAccount: 0 },
  speakers: { total: 0, byStatus: { draft: 0, invited: 0, accepted: 0, approved: 0, removed: 0 } },
  content: Object.fromEntries(
    ['cmsContent', 'cmsSchedule', 'cmsOrganizations', 'cmsTimeline', 'cmsUpdates', 'cmsPages']
      .map((name) => [name, { published: 0, drafts: 0 }]),
  ),
  funnel: [
    { id: 'people', count: 0 },
    { id: 'accounts', count: 0 },
    { id: 'ticketed-or-approved', count: 0 },
    { id: 'approved', count: 0 },
  ],
};

function okResponse(body) {
  return { ok: true, status: 200, json: async () => body };
}
function errorResponse(status, code, message) {
  return { ok: false, status, json: async () => ({ error: { code, message } }) };
}

/** A fetch that answers only when the test says so. */
function heldResponse() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function renderAt(path) {
  const result = render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  await waitFor(
    () => {
      expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Loading overview…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    },
    { timeout: 10_000 },
  );
  return result;
}

/** A labeled card keeps its total and every server breakdown together. */
function card(title) { return screen.getByRole('article', { name: title }); }
function total(title) { return card(title).querySelector('.admin-figure-total').textContent.replace(/\s+/g, ' ').trim(); }
/** How many times the page asked for the figures. */
function statsCalls() { return fetch.mock.calls.filter(([url]) => String(url).endsWith('/getEventStats')).length; }
/** The status line under the title. */
function readLine() { return document.querySelector('.admin-job-line__status > span')?.textContent; }
/** The figures have landed once their section stops saying it is busy. */
async function figuresLoaded() {
  const section = (await screen.findByRole('heading', { name: 'Event figures' })).closest('section');
  await waitFor(() => expect(section).not.toHaveAttribute('aria-busy'));
}
/** A control's words as a person reads them, without hidden reserve text. */
function visibleText(el) {
  const copy = el.cloneNode(true);
  copy.querySelectorAll('[aria-hidden="true"], .invisible').forEach((node) => node.remove());
  return copy.textContent.trim();
}
function breakdown(title) { return within(card(title)).getAllByRole('listitem').map((item) => item.textContent); }

/** Push a config/event doc through the live listener, the way a save echoes back. */
async function pushEvent(data) {
  await waitFor(() => expect(configSubscriptions.has('event')).toBe(true));
  act(() => configSubscriptions.get('event')(data));
}

beforeEach(() => {
  // The editor tour (issue #198) opens on a first visit; this file tests
  // the page, so the account has already ended it.
  markTourDone('admin-1');
  configSubscriptions.clear();
  reportClientError.mockClear();
  // The overview also counts the invoice payments that need review; by
  // default there are none. Figure reads are queued per test with mock*Once.
  globalThis.fetch = vi.fn(async (url) => (String(url).endsWith('/invoiceAdmin')
    ? okResponse({ count: 0 })
    : undefined));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the admin overview', () => {
  it('names the requests that wait, where people register with an account', async () => {
    fetch.mockResolvedValue(okResponse({ ...STATS, registrations: { ...STATS.registrations, waiting: 3 } }));
    await renderAt('/admin');
    await figuresLoaded();
    expect(screen.queryByText(/wait for approval/)).toBeNull();
    await pushEvent({ registration: { registerAt: 'site' } });
    expect(await screen.findByRole('link', { name: '3 people wait for approval' })).toHaveAttribute('href', '/admin/attendees?status=pending');
    expect(breakdown('Attendees')).toEqual(['3 waiting for approval', '30 ticketed', '250 approved', '12 declined or revoked']);
  });

  it('opens at /admin and groups every server figure into labeled actionable cards', async () => {
    fetch.mockResolvedValueOnce(okResponse({
      ...STATS, registrations: { ...STATS.registrations, pendingClaim: 3, pendingPaidClaim: 2 },
    }));
    await renderAt('/admin');

    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    await figuresLoaded();
    expect(statsCalls()).toBe(1);
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/getEventStats$/);
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer id-token');

    expect(total('Attendees')).toBe('412 accounts');
    expect(breakdown('Attendees')).toEqual(['120 no ticket', '30 ticketed', '250 approved', '12 revoked']);
    expect(within(card('Attendees')).getByText('Ticket not yet claimed').parentElement).toHaveTextContent('3 accounts, 2 with a paid ticket');
    expect(card('Attendees')).toHaveTextContent('300 of 412 profiles complete.');
    expect(total('Tickets')).toBe('280 tickets');
    expect(breakdown('Tickets')).toEqual(['260 valid', '13 refunded', '5 canceled', '2 waiting for details']);
    expect(card('Tickets')).toHaveTextContent('11 not yet claimed, 8 of them for people with no account.');
    expect(total('Speakers')).toBe('24 speakers');
    expect(breakdown('Speakers')).toEqual(['6 draft', '7 invited', '3 accepted', '4 approved', '1 removed']);
    expect(total('Program')).toBe('48 sessions on the site');
    expect(card('Program')).toHaveTextContent('9 with unpublished changes.');

    // Readiness offers the same management routes as the navigation, so
    // a count can lead straight to the work without another menu search.
    const readiness = screen.getByRole('table', { name: /by content type/ });
    for (const [name, href] of [
      ['Pages', '/admin/pages'], ['Content blocks', '/admin/pages'],
      ['Sessions', '/admin/sessions'], ['Organizations', '/admin/organizations'],
      ['Timeline', '/admin/timeline'], ['Updates', '/admin/updates'],
    ]) {
      expect(within(readiness).getByRole('link', { name, exact: true })).toHaveAttribute('href', href);
    }

    // The number is in the interface face, bold and tabular, beside its words.
    const [figure] = screen.getAllByText('412', { selector: 'span' });
    expect(figure.className).toMatch(/admin-figure/);
    expect(figure.className).not.toMatch(/font-admin-data/);
    expect(figure.className).toMatch(/tabular-nums/);
    expect(figure.className).toMatch(/font-bold/);

    // When the figures were read, on the event's clock.
    expect(readLine()).toBe('Figures read at 9:14 AM EDT.');
    expect(screen.getByRole('status')).toHaveTextContent('Figures read at 9:14 AM EDT.');
    // No invoice waits for review, so the line is not there.
    expect(screen.queryByRole('link', { name: /need(s)? review/ })).toBeNull();
    // No decorative rings: every figure remains labeled in words.
    expect([...screen.getByRole('main').querySelectorAll('svg circle')]).toEqual([]);
  });

  it('links to the invoice payments that need review, only when there are some', async () => {
    fetch.mockImplementation(async (url) => (String(url).endsWith('/invoiceAdmin') ? okResponse({ count: 2 }) : okResponse(STATS)));
    await renderAt('/admin');
    const link = await screen.findByRole('link', { name: '2 invoices have a payment to review' });
    expect(link).toHaveAttribute('href', '/admin/invoices?status=review');
    expect(readLine()).toBe('Figures read at 9:14 AM EDT. 2 invoices have a payment to review');
    expect(JSON.parse(fetch.mock.calls.find(([url]) => String(url).endsWith('/invoiceAdmin'))[1].body))
      .toEqual({ action: 'reviewCount' });
  });

  it('says how many emails failed on a line that is there from the first frame, and keeps the last count (issue 2446)', async () => {
    let answer = () => new Promise(() => {});
    fetch.mockImplementation(async (url) => (String(url).endsWith('/countFailedEmails') ? answer() : okResponse(STATS)));
    await renderAt('/admin');
    const line = await screen.findByText('Counting the emails that failed…');
    const refresh = () => fireEvent.click(screen.getByRole('button', { name: 'Refresh figures' }));
    await waitFor(() => expect(readLine()).toBe('Figures read at 9:14 AM EDT.'));
    answer = () => errorResponse(500, 'internal', 'Not available.');
    refresh();
    await waitFor(() => expect(line).toHaveTextContent('The failed emails could not be counted.'));
    expect(reportClientError).toHaveBeenCalledWith(expect.objectContaining({ context: { source: 'overview-failed-emails' } }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh figures' })).not.toHaveAttribute('aria-busy'));
    answer = () => okResponse({ count: 0, days: 7 });
    refresh();
    await waitFor(() => expect(line).toHaveTextContent('No emails failed in the last 7 days.'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh figures' })).not.toHaveAttribute('aria-busy'));
    answer = () => okResponse({ count: 1203, days: 7 });
    refresh();
    expect(await screen.findByRole('link', { name: '1,203 emails failed in the last 7 days' })).toHaveAttribute('href', '/admin/email-log?status=failed');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh figures' })).not.toHaveAttribute('aria-busy'));
    reportClientError.mockClear();
    answer = () => errorResponse(500, 'internal', 'Not available.');
    refresh();
    await waitFor(() => expect(reportClientError).toHaveBeenCalled());
    expect(line).toHaveTextContent('1,203 emails failed in the last 7 days');
  });

  it('links to the coming-soon page editor (issue 2090)', async () => {
    fetch.mockImplementation(async () => okResponse(STATS));
    await renderAt('/admin');
    expect(await screen.findByRole('link', { name: 'Edit the coming-soon page' })).toHaveAttribute('href', '/admin/coming-soon');
  });

  it('takes the singular at one, and shows the line even when the figures fail', async () => {
    fetch.mockImplementation(async (url) => (String(url).endsWith('/invoiceAdmin')
      ? okResponse({ count: 1 })
      : errorResponse(500, 'internal', 'Not available.')));
    await renderAt('/admin');
    expect(await screen.findByRole('link', { name: '1 invoice has a payment to review' })).toHaveAttribute('href', '/admin/invoices?status=review');
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('keeps the last count, says nothing and reports to the team when a count read fails', async () => {
    let counts = 0;
    fetch.mockImplementation(async (url) => {
      const name = String(url);
      if (name.endsWith('/invoiceAdmin')) {
        counts += 1;
        return counts === 1 ? okResponse({ count: 3 }) : errorResponse(500, 'internal', 'Not available.');
      }
      return okResponse(STATS);
    });
    await renderAt('/admin');
    await screen.findByRole('link', { name: '3 invoices have a payment to review' });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh figures' }));
    await waitFor(() => expect(reportClientError).toHaveBeenCalledWith(expect.objectContaining({ context: { source: 'overview-invoice-review' } })));
    expect(counts).toBe(2);
    expect(screen.getByRole('link', { name: '3 invoices have a payment to review' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not report a count read the person has no access to', async () => {
    fetch.mockImplementation(async (url) => (String(url).endsWith('/invoiceAdmin')
      ? errorResponse(403, 'forbidden', 'Admin access required.')
      : okResponse(STATS)));
    await renderAt('/admin');
    await figuresLoaded();
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/invoiceAdmin'))).toBe(true));
    expect(reportClientError).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: /need(s)? review/ })).toBeNull();
  });

  it('shows the figures while the count read is still waiting', async () => {
    fetch.mockImplementation(async (url) => (String(url).endsWith('/invoiceAdmin') ? new Promise(() => {}) : okResponse(STATS)));
    await renderAt('/admin');
    await figuresLoaded();
    expect(total('Attendees')).toBe('412 accounts');
  });

  it('takes the singular at one and prints zero as 0', async () => {
    fetch.mockResolvedValueOnce(okResponse({
      ...ZERO,
      registrations: { total: 1, byStatus: { pending: 1, ticketed: 0, approved: 0, revoked: 0 }, profileComplete: 0 },
      tickets: { total: 1, byStatus: { valid: 1, refunded: 0, cancelled: 0, pending_info: 0 } },
      speakers: { total: 1, byStatus: { draft: 1, invited: 0, accepted: 0, approved: 0, removed: 0 } },
      content: { ...ZERO.content, cmsSchedule: { published: 1, drafts: 1 } },
    }));
    await renderAt('/admin/overview');
    await figuresLoaded();

    expect(total('Attendees')).toBe('1 account');
    expect(breakdown('Attendees')).toEqual(['1 no ticket', '0 ticketed', '0 approved', '0 revoked']);
    expect(card('Attendees')).toHaveTextContent('0 of 1 profile complete.');
    expect(total('Tickets')).toBe('1 ticket');
    expect(breakdown('Tickets')).toEqual(['1 valid', '0 refunded', '0 canceled', '0 waiting for details']);
    expect(total('Speakers')).toBe('1 speaker');
    expect(breakdown('Speakers')).toEqual(['1 draft', '0 invited', '0 accepted', '0 approved', '0 removed']);
    expect(total('Program')).toBe('1 session on the site');
    expect(card('Program')).toHaveTextContent('1 with unpublished changes.');
  });

  it('states zero for every figure of an empty deployment', async () => {
    fetch.mockResolvedValueOnce(okResponse(ZERO));
    await renderAt('/admin/overview');
    await figuresLoaded();

    expect(total('Attendees')).toBe('0 accounts');
    expect(breakdown('Attendees')).toEqual(['0 no ticket', '0 ticketed', '0 approved', '0 revoked']);
    expect(card('Attendees')).toHaveTextContent('0 of 0 profiles complete.');
  });

  it('says what is loading until the first answer arrives', async () => {
    const held = heldResponse();
    fetch.mockReturnValueOnce(held.promise);
    await renderAt('/admin/overview');

    // The status line says so from the first frame, and every panel already
    // stands at its final size with no number in it, so nothing moves later.
    await waitFor(() => expect(readLine()).toBe('Reading the event figures…'));
    expect(screen.getByRole('status')).toHaveTextContent('Loading the event figures…');
    const section = screen.getByRole('heading', { name: 'Event figures' }).closest('section');
    expect(section).toHaveAttribute('aria-busy', 'true');
    expect(total('Attendees')).toBe('accounts');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Registration funnel' })).toBeInTheDocument();

    await act(async () => {
      held.release(okResponse(STATS));
    });
    await waitFor(() => expect(section).not.toHaveAttribute('aria-busy'));
    expect(total('Attendees')).toBe('412 accounts');
    expect(readLine()).toBe('Figures read at 9:14 AM EDT.');
  });

  it('shows the waiting ring beside the status words from one second, not before', async () => {
    const held = heldResponse();
    fetch.mockReturnValueOnce(held.promise);
    await renderAt('/admin/overview');
    await waitFor(() => expect(readLine()).toBe('Reading the event figures…'));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const line = document.querySelector('.admin-overview-reading');
    // The slot is there from the start, so the ring arriving moves nothing.
    expect(line.querySelector('.loading-status__activity-slot')).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(1_100); });
    await waitFor(() => expect(line.querySelector('.loading-status__activity')).not.toBeNull());
    expect(line.querySelector('.loading-status__activity-slot')).toHaveAttribute('aria-hidden', 'true');

    await act(async () => {
      held.release(okResponse(STATS));
    });
    await figuresLoaded();
    expect(document.querySelector('.loading-status__activity')).toBeNull();
  });

  it('shows the server’s words and no figures when the first read fails', async () => {
    fetch.mockResolvedValueOnce(
      errorResponse(500, 'internal', 'The event figures are not available right now. Try again.'),
    );
    await renderAt('/admin/overview');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The event figures could not be loaded.');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Event figures' })).toBeNull();
    expect(screen.queryByText(/read at/i)).toBeNull();
    expect(readLine()).toBe('The figures are not available.');
  });

  it('leaves the focus where the person moved it during a retry', async () => {
    fetch.mockResolvedValueOnce(errorResponse(500, 'internal', 'Not available.'));
    await renderAt('/admin/overview');
    const retry = within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' });
    const held = heldResponse();
    fetch.mockReturnValueOnce(held.promise);
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(statsCalls()).toBe(2));
    const review = screen.getByRole('link', { name: 'Review changes' });
    review.focus();

    await act(async () => {
      held.release(okResponse(STATS));
    });
    await figuresLoaded();
    expect(document.activeElement).toBe(review);
  });

  it('offers to replace a retry that stalls past ten seconds', async () => {
    fetch.mockResolvedValueOnce(errorResponse(500, 'internal', 'Not available.'));
    await renderAt('/admin/overview');
    const alert = await screen.findByRole('alert');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fetch.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(statsCalls()).toBe(2));

    await act(async () => { vi.advanceTimersByTime(11_000); });
    const slow = await screen.findByText(/Loading is taking longer than usual/);
    fetch.mockResolvedValueOnce(okResponse(STATS));
    fireEvent.click(within(slow.closest('div')).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(statsCalls()).toBe(3));
    await figuresLoaded();
    expect(total('Attendees')).toBe('412 accounts');
  });

  it('keeps Try again, and the focus on it, while the retry runs', async () => {
    fetch.mockResolvedValueOnce(errorResponse(500, 'internal', 'Not available.'));
    await renderAt('/admin/overview');
    const retry = within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' });
    const held = heldResponse();
    fetch.mockReturnValueOnce(held.promise);
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(statsCalls()).toBe(2));
    expect(retry).toBeInTheDocument();
    expect(retry).toHaveAccessibleName('Trying again…');
    expect(retry).toHaveAttribute('aria-busy', 'true');
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(statsCalls()).toBe(2);

    await act(async () => {
      held.release(okResponse(STATS));
    });
    await figuresLoaded();
    expect(total('Attendees')).toBe('412 accounts');
    expect(screen.queryByRole('alert')).toBeNull();
    // The retry is gone, so the focus moves to Refresh figures.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Refresh figures' }));
  });

  it('refuses a non-admin answer the same way, with the server’s words', async () => {
    fetch.mockResolvedValueOnce(errorResponse(403, 'forbidden', 'Admin access required.'));
    await renderAt('/admin/overview');
    expect(await screen.findByRole('alert')).toHaveTextContent('The event figures could not be loaded');
    expect(screen.queryByRole('heading', { name: 'Event figures' })).toBeNull();
  });

  it('refreshes on request, states the new time, and ignores a second press while busy', async () => {
    fetch.mockResolvedValueOnce(okResponse(STATS));
    await renderAt('/admin/overview');
    await waitFor(() => expect(readLine()).toBe('Figures read at 9:14 AM EDT.'));

    const refresh = screen.getByRole('button', { name: 'Refresh figures' });
    const held = heldResponse();
    fetch.mockReturnValueOnce(held.promise);
    refresh.focus();
    fireEvent.click(refresh);

    await waitFor(() => expect(statsCalls()).toBe(2));
    expect(refresh).toHaveAccessibleName('Refreshing the figures…');
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(refresh).toHaveAttribute('aria-disabled', 'true');
    // Never disabled, so the focus stays on it.
    expect(refresh).not.toBeDisabled();
    expect(document.activeElement).toBe(refresh);

    // A second press while the first request runs sends nothing.
    fireEvent.click(refresh);
    fireEvent.keyDown(refresh, { key: 'Enter' });
    expect(statsCalls()).toBe(2);

    await act(async () => {
      held.release(okResponse({
        ...STATS,
        readAt: '2026-10-14T13:20:00.000Z',
        registrations: { ...STATS.registrations, total: 413 },
      }));
    });
    await waitFor(() => expect(readLine()).toBe('Figures read at 9:20 AM EDT.'));
    expect(screen.getByRole('status')).toHaveTextContent('Figures read at 9:20 AM EDT.');
    expect(total('Attendees')).toBe('413 accounts');
    expect(refresh).toHaveAccessibleName('Refresh figures');
    expect(refresh).not.toHaveAttribute('aria-busy');
    expect(document.activeElement).toBe(refresh);
  });

  it('keeps the figures it has when a refresh fails, and says when they were read', async () => {
    fetch.mockResolvedValueOnce(okResponse(STATS));
    await renderAt('/admin/overview');
    await waitFor(() => expect(readLine()).toBe('Figures read at 9:14 AM EDT.'));

    fetch.mockResolvedValueOnce(errorResponse(500, 'internal', 'The event figures are not available right now. Try again.'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh figures' }));

    expect(
      await screen.findByText('The figures could not be refreshed. Showing the figures from 9:14 AM EDT; refresh to try again.'),
    ).toBeInTheDocument();
    expect(total('Attendees')).toBe('412 accounts');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // MILESTONES AND THE GOAL (issue #180): read from config/event, which the
  // event settings page saves and the live listener delivers here.
  describe('milestones', () => {
    it('lists a saved milestone with the days left, and the goal against the approved count', async () => {
      // Noon on Wednesday 14 October in the event's zone (America/New_York).
      vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-10-14T16:00:00Z'));
      fetch.mockResolvedValueOnce(okResponse(STATS));
      await renderAt('/admin/overview');
      await figuresLoaded();
      await pushEvent({
        milestones: [
          { label: 'Programme announced', date: '2026-10-26' },
          { label: 'Proposals close', date: '2026-10-11' },
          { label: 'Doors open', date: '2026-10-14' },
        ],
        registration: { goal: 500 },
      });

      const panel = (await screen.findByRole('heading', { name: 'Milestones' })).closest('section');
      const goal = within(panel).getByText(/toward the registration goal/);
      expect(goal.textContent).toBe('250 of 500 approved toward the registration goal.');
      const bar = within(panel).getByRole('progressbar');
      expect(bar.tagName).toBe('PROGRESS');
      expect(bar).toHaveAttribute('value', '250');
      expect(bar).toHaveAttribute('max', '500');
      expect(bar).toHaveAccessibleName('250 of 500 approved toward the registration goal.');
      expect(bar.className).toMatch(/admin-overview-progress/);

      // Date order, each with its date in tabular figures and its distance in words.
      const items = within(panel).getAllByRole('listitem').map((li) => li.textContent);
      expect(items).toEqual([
        'Proposals close, Sunday, October 11, 3 days ago',
        'Doors open, Wednesday, October 14, Today',
        'Programme announced, Monday, October 26, In 12 days',
      ]);
      expect(within(panel).getByText('Monday, October 26').className).toMatch(/tabular-nums/);
    });

    it('renders nothing for an empty set and no goal', async () => {
      fetch.mockResolvedValueOnce(okResponse(STATS));
      await renderAt('/admin/overview');
      await figuresLoaded();

      await pushEvent({ milestones: [], registration: { goal: null } });
      expect(screen.queryByRole('heading', { name: 'Milestones' })).toBeNull();
      expect(screen.queryByRole('progressbar', { name: /registration goal/ })).toBeNull();
      expect(screen.queryByText(/registration goal/i)).toBeNull();

      // A goal alone is enough to draw the panel; clearing it removes it again.
      await pushEvent({ milestones: [], registration: { goal: 400 } });
      expect(await screen.findByRole('heading', { name: 'Milestones' })).toBeInTheDocument();
      await pushEvent({ milestones: null, registration: {} });
      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Milestones' })).toBeNull());
    });

    it('holds the goal line at its final shape until the approved count arrives', async () => {
      const held = heldResponse();
      fetch.mockReturnValueOnce(held.promise);
      await renderAt('/admin/overview');
      await pushEvent({ registration: { goal: 500 } });

      const panel = (await screen.findByRole('heading', { name: 'Milestones' })).closest('section');
      expect(panel.textContent).toContain(' of 500 approved toward the registration goal.');
      expect(within(panel).queryByRole('progressbar')).toBeNull();

      await act(async () => {
        held.release(okResponse(STATS));
      });
      expect(await within(panel).findByRole('progressbar')).toBeInTheDocument();
    });

    it('states the goal on its own when the figures could not be read', async () => {
      fetch.mockResolvedValueOnce(errorResponse(500, 'internal', 'Not available.'));
      await renderAt('/admin/overview');
      await screen.findByRole('alert');
      await pushEvent({ registration: { goal: 500 } });

      const panel = (await screen.findByRole('heading', { name: 'Milestones' })).closest('section');
      expect(panel.textContent).toContain('Registration goal: 500 approved.');
      expect(within(panel).queryByRole('progressbar')).toBeNull();
    });
  });

  // THE FUNNEL AND READINESS PANELS (issue #181), read from the same answer.
  describe('the funnel and content readiness', () => {
    it('gives small events a row only on a site that has some', async () => {
      fetch.mockResolvedValueOnce(okResponse({ ...ZERO, content: { ...ZERO.content, cmsEvents: { published: 2, drafts: 1 } } }));
      await renderAt('/admin/overview');
      await figuresLoaded();
      const readiness = screen.getByRole('heading', { name: 'Content readiness' }).closest('section');
      expect(within(readiness).getByText('Small events')).toBeInTheDocument();
    });

    it('gives old sessions and organizations no row on a site that runs only small events', async () => {
      fetch.mockResolvedValueOnce(okResponse({ ...ZERO, content: { ...ZERO.content, cmsSchedule: { published: 3, drafts: 0 }, cmsOrganizations: { published: 1, drafts: 1 } } }));
      await renderAt('/admin/overview');
      await waitFor(() => expect(configSubscriptions.has('features')).toBe(true));
      act(() => configSubscriptions.get('features')({ events: true }));
      const readiness = screen.getByRole('heading', { name: 'Content readiness' }).closest('section');
      await waitFor(() => expect(within(readiness).queryByRole('link', { name: 'Sessions' })).toBeNull());
      expect(within(readiness).getByRole('link', { name: 'Small events' })).toBeInTheDocument();
      expect(within(readiness).queryByRole('link', { name: /Sessions|Organizations/ })).toBeNull();
    });

    it('states each funnel stage as a fraction of the first beside a bar it labels', async () => {
      fetch.mockResolvedValueOnce(okResponse(STATS));
      await renderAt('/admin/overview');
      await figuresLoaded();
      const panel = screen.getByRole('heading', { name: 'Registration funnel' }).closest('section');

      const stages = within(panel).getAllByRole('listitem');
      expect(stages.map((li) => li.querySelector('p').textContent.replace(/\s+/g, ' ').trim())).toEqual([
        'Accounts, and tickets for people with no account: 420 of 420',
        'Accounts: 412 of 420',
        'Ticketed or approved: 280 of 420',
        'Approved: 250 of 420',
      ]);
      const bars = within(panel).getAllByRole('progressbar');
      expect(bars.map((bar) => bar.tagName)).toEqual(['PROGRESS', 'PROGRESS', 'PROGRESS', 'PROGRESS']);
      expect(bars.map((bar) => [bar.getAttribute('value'), bar.getAttribute('max')])).toEqual([
        ['420', '420'], ['412', '420'], ['280', '420'], ['250', '420'],
      ]);
      expect(bars[2]).toHaveAccessibleName('Ticketed or approved: 280 of 420');
      expect(panel.textContent).toContain('12 revoked. They count as accounts but not in the later stages.');
    });

    it('lists what is on the site and what has unpublished changes, per collection', async () => {
      fetch.mockResolvedValueOnce(okResponse(STATS));
      await renderAt('/admin/overview');
      await figuresLoaded();

      const table = screen.getByRole('table', { name: 'Records on the site and records with unpublished changes, by content type.' });
      expect(within(table).getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
        'Content', 'On the site', 'Unpublished changes',
      ]);
      const rows = within(table).getAllByRole('row').slice(1)
        .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent));
      expect(rows).toEqual([
        ['Pages', '15', '16'],
        ['Content blocks', '90', '8'],
        ['Sessions', '48', '9'],
        ['Organizations', '11', '0'],
        ['Timeline', '0', '0'],
        ['Updates', '17', '14'],
      ]);
      // Figures end-aligned in the data face.
      const cell = within(table).getAllByRole('cell')[1];
      expect(cell.className).toMatch(/text-end/);
      expect(cell.className).toMatch(/tabular-nums/);
      expect(screen.queryByText('Nothing is on the site yet.')).toBeNull();
      // "saved" is the attendee's word for a bookmark; it never labels a draft.
      expect(table.textContent).not.toMatch(/saved/i);
    });

    it('states zero clearly in both panels for an empty deployment', async () => {
      fetch.mockResolvedValueOnce(okResponse(ZERO));
      await renderAt('/admin/overview');

      await figuresLoaded();
      const funnel = screen.getByRole('heading', { name: 'Registration funnel' }).closest('section');
      expect(funnel.textContent).toContain('No one has signed up yet.');
      expect(within(funnel).queryByRole('progressbar')).toBeNull();
      expect(funnel.textContent).not.toContain('revoked');

      const readiness = screen.getByRole('heading', { name: 'Content readiness' }).closest('section');
      expect(readiness.textContent).toContain('Nothing is on the site yet.');
      const cells = within(readiness).getAllByRole('cell').map((cell) => cell.textContent);
      expect(cells.filter((text) => /^\d+$/.test(text))).toEqual(Array(12).fill('0'));
    });

    it('provides a predictable keyboard path through the overview actions', async () => {
      fetch.mockResolvedValueOnce(okResponse({
        ...STATS,
        registrations: { ...STATS.registrations, byStatus: { ...STATS.registrations.byStatus, revoked: 1 } },
      }));
      await renderAt('/admin/overview');
      await figuresLoaded();

      const main = document.getElementById('admin-content');
      const stops = [...main.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
        .filter((el) => el.getAttribute('tabindex') !== '-1');
      expect(stops.map((el) => el.getAttribute('aria-label') ?? visibleText(el))).toEqual([
        'Refresh figures',
        'Review changes',
        'Edit the coming-soon page',
        'Manage attendees',
        'Open ticketing',
        'Manage speakers',
        'Manage sessions',
        'Records on the site and records with unpublished changes, by content type.',
        'Pages',
        'Content blocks',
        'Sessions',
        'Organizations',
        'Timeline',
        'Updates',
      ]);
      const region = screen.getByRole('region', { name: 'Records on the site and records with unpublished changes, by content type.' });
      expect(region).toHaveAttribute('tabindex', '0');
      const funnel = screen.getByRole('heading', { name: 'Registration funnel' }).closest('section');
      expect(funnel.textContent).toContain('1 revoked. It counts as an account but not in the later stages.');
    });
  });
});
