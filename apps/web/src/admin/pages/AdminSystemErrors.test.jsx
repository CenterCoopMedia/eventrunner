// System errors admin surface (issue #58 done-when: an admin can see and
// resolve unresolved system_errors rows). Follows AdminSettings.test.jsx's
// pattern: mount the real App at the admin route, fake `fetch` for the
// listSystemErrors/resolveSystemErrors round trips (there is no Firestore
// listener here — system_errors is server-only).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.mock('../../lib/configSource.js', () => ({ subscribeConfigDoc: () => () => {} }));
vi.mock('../../lib/contentSource.js', () => ({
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
  collection: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn(() => Promise.resolve({ docs: [], metadata: { fromCache: false } })),
}));

import App from '../../App.jsx';

function okResponse(body = {}) {
  return { ok: true, status: 200, json: async () => body };
}
function errorResponse(status, code, message) {
  return { ok: false, status, json: async () => ({ error: { code, message } }) };
}
function urlOf(callIndex) {
  return String(fetch.mock.calls[callIndex][0]);
}
function bodyOf(callIndex) {
  return JSON.parse(fetch.mock.calls[callIndex][1].body);
}

const ROW_OPEN = {
  id: 'e-open-1',
  kind: 'client-error',
  message: 'TypeError: boom',
  errors: null,
  resolved: false,
  alertedAt: null,
  lastSeenAt: 1700000000000,
  createdAt: 1700000000000,
};
const ROW_ALERTED = {
  id: 'e-open-2',
  kind: 'template-override-invalid',
  message: null,
  errors: ['token missing'],
  resolved: false,
  alertedAt: 1700000001000,
  lastSeenAt: 1700000001000,
  createdAt: 1700000001000,
};

async function renderPage() {
  const result = render(
    <MemoryRouter
      initialEntries={['/admin/system-errors']}
    >
      <App />
    </MemoryRouter>,
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  // Two waits, not one: the lazy admin chunk, and then the admin probe the
  // gate holds on (AdminGate renders "Checking your access…" until it
  // answers). Waiting only for the chunk lets an assertion run while the
  // gate is still checking, which is a flake under load, not a bug.
  await waitFor(
    () => {
      expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    },
    // The admin chunk now pulls the whole public app in with it (the theme
    // editor's frame renders real pages), so the first mount in a file can
    // outrun the default budget on a loaded machine.
    { timeout: 5000 },
  );
  return result;
}

beforeEach(() => {
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('system errors list', () => {
  it('loads and shows unresolved rows with kind, message, last-seen, and alert state', async () => {
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_OPEN, ROW_ALERTED], nextCursor: null }));
    await renderPage();

    expect(await screen.findByText('A browser error occurred')).toBeInTheDocument();
    expect(urlOf(0)).toMatch(/\/listSystemErrors$/);
    expect(screen.getByText('Email wording needs attention')).toBeInTheDocument();
    expect(screen.queryByText('client-error')).not.toBeInTheDocument();
    expect(screen.queryByText('TypeError: boom')).not.toBeInTheDocument();
    // "attempted" wording, not "alerted": alertedAt is stamped when a notify
    // attempt is CLAIMED, before the notifier runs, so it does not mean the
    // notification was actually delivered (Codex review finding).
    expect(screen.queryByText('No alert attempted')).not.toBeInTheDocument();
    expect(screen.queryByText('Alert attempted')).not.toBeInTheDocument();
  });

  it('shows an empty state when nothing is unresolved and there is no further page', async () => {
    fetch.mockResolvedValueOnce(okResponse({ rows: [], nextCursor: null }));
    await renderPage();
    expect(await screen.findByText('No unresolved errors')).toBeInTheDocument();
  });

  it('fails soft on a load error: a status notice, no crash', async () => {
    fetch.mockRejectedValueOnce(new Error('network down'));
    await renderPage();
    expect(await screen.findByRole('status', { name: '' })).toBeTruthy();
    expect(
      screen.getByText(/could not load the error list/i),
    ).toBeInTheDocument();
    expect(screen.queryByText('No unresolved errors')).not.toBeInTheDocument();
    fetch.mockResolvedValueOnce(okResponse({ rows: [], nextCursor: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No unresolved errors')).toBeInTheDocument();
  });

  it('keeps raw diagnostic messages out of the page and gives a next action', async () => {
    const longMessage = 'TypeError: internalFunction failed at private/document/path';
    fetch.mockResolvedValueOnce(okResponse({ rows: [{ ...ROW_OPEN, message: longMessage }], nextCursor: null }));
    await renderPage();
    expect(await screen.findByText('A browser error occurred')).toBeInTheDocument();
    expect(screen.queryByText(longMessage)).toBeNull();
    expect(screen.getByText(/Ask the Event Runner team to check it/)).toBeInTheDocument();
  });

  it('explains the five reported page failures without treating ticket settings as a failed payment', async () => {
    // The incident records identify these activities and two browser wordings.
    // Use synthetic origins and IDs; no operator or visitor details are needed.
    const safari = "undefined is not an object (evaluating 'e._result.default')";
    const chrome = "Cannot read properties of undefined (reading 'default')";
    const examples = [
      ['/admin/overview', chrome, 'Page error while viewing the event overview'],
      ['/admin/ticketing', safari, 'Page error while managing tickets'],
      ['/updates', chrome, 'Page error while reading live updates'],
      ['/admin/pages/new', safari, 'Page error while creating a page'],
      ['/admin/versions', safari, 'Page error while viewing version history'],
    ];
    fetch.mockResolvedValueOnce(okResponse({
      rows: examples.map(([path, message], index) => ({
        ...ROW_OPEN, id: `page-error-${index}`, message,
        url: `https://event.example.test${path}/?email=visitor%40example.test#private-detail`,
      })),
      nextCursor: null,
    }));
    const { container } = await renderPage();
    for (const [, , title] of examples) {
      expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    }
    expect(screen.getAllByText(/^A required page file could not be loaded/)).toHaveLength(3);
    expect(screen.getAllByText(/^Part of the page failed in the browser/)).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Resolve' })).toHaveLength(5);
    expect(container).not.toHaveTextContent(/example\.test|private-detail|payment|registration|_result|TypeError/);
  });

  it('does not expose unknown URLs or raw messages, or guess an activity from them', async () => {
    fetch.mockResolvedValueOnce(okResponse({
      rows: [{
        ...ROW_OPEN,
        url: 'https://event.example.test/people/private-name?email=visitor%40example.test',
        message: 'Payment failed for visitor@example.test at private/document/path',
      }],
      nextCursor: null,
    }));
    const { container } = await renderPage();
    expect(await screen.findByRole('heading', { name: 'A browser error occurred' })).toBeInTheDocument();
    expect(screen.getByText(/The report does not confirm whether an action finished/)).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/private-name|visitor@|example\.test|Payment failed|private\/document/);
  });
});

describe('manual refresh', () => {
  it('preserves the last rows when refresh fails', async () => {
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_OPEN], nextCursor: null }));
    await renderPage();
    await screen.findByText('A browser error occurred');
    fetch.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText(/showing the last values/)).toBeInTheDocument();
    expect(screen.getByText('A browser error occurred')).toBeInTheDocument();
    expect(screen.queryByText('No unresolved errors')).not.toBeInTheDocument();
  });
  it('refetches the list on demand', async () => {
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_OPEN], nextCursor: null }));
    await renderPage();
    await screen.findByText('A browser error occurred');

    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_ALERTED], nextCursor: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(urlOf(1)).toMatch(/\/listSystemErrors$/);
    expect(await screen.findByText('Email wording needs attention')).toBeInTheDocument();
    expect(screen.queryByText('A browser error occurred')).toBeNull();
  });
});

describe('load more', () => {
  it('places a next-page failure beside its retry control and keeps the first page', async () => {
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_OPEN], nextCursor: 'page-2' }));
    await renderPage();
    fetch.mockRejectedValueOnce(new Error('offline'));
    const more = await screen.findByRole('button', { name: 'Load more' });
    fireEvent.click(more);
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('The next page could not be loaded. Try again.');
    expect(notice.parentElement).toContainElement(more);
    expect(screen.getByText('A browser error occurred')).toBeInTheDocument();
    expect(more).toBeEnabled();
  });
  it('fetches the next page with the server cursor and appends it', async () => {
    const cursor = { createdAt: 1700000000000, id: 'e-open-1' };
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_OPEN], nextCursor: cursor }));
    await renderPage();
    await screen.findByText('A browser error occurred');
    expect(screen.getByRole('button', { name: 'Load more' })).toBeInTheDocument();

    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_ALERTED], nextCursor: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(urlOf(1)).toMatch(/\/listSystemErrors$/);
    expect(bodyOf(1)).toEqual({ limit: 100, cursor });
    // Both pages' rows are visible, and the exhausted cursor removes the button.
    expect(await screen.findByText('Email wording needs attention')).toBeInTheDocument();
    expect(screen.getByText('A browser error occurred')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });
});

describe('resolving a row', () => {
  it('reloads from the server after a successful resolve, rather than only patching local state', async () => {
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_OPEN], nextCursor: null }));
    await renderPage();
    await screen.findByText('A browser error occurred');

    fetch.mockResolvedValueOnce(okResponse({ id: 'e-open-1', resolved: true }));
    // The reload can surface a row that was past this page's limit — assert
    // the page renders the SERVER's post-resolve answer, not a client-side
    // guess (Codex review finding, P1).
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_ALERTED], nextCursor: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(urlOf(1)).toMatch(/\/resolveSystemErrors$/);
    expect(bodyOf(1)).toEqual({ id: 'e-open-1', expectedLastSeenAt: ROW_OPEN.lastSeenAt });
    expect(urlOf(2)).toMatch(/\/listSystemErrors$/);

    await waitFor(() => expect(screen.queryByText('A browser error occurred')).toBeNull());
    expect(await screen.findByText('Email wording needs attention')).toBeInTheDocument();
  });

  it('keeps Refresh and the other Resolve focusable during a resolve, and refuses them', async () => {
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_OPEN, ROW_ALERTED], nextCursor: null }));
    await renderPage();
    await screen.findByText('A browser error occurred');
    expect(screen.getByText('2 unresolved errors.')).toBeInTheDocument();

    fetch.mockReturnValueOnce(new Promise(() => {}));
    const [first, second] = screen.getAllByRole('button', { name: 'Resolve' });
    fireEvent.click(first);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

    const refresh = screen.getByRole('button', { name: 'Refresh' });
    expect(refresh).not.toBeDisabled();
    expect(refresh).toHaveAttribute('aria-disabled', 'true');
    expect(second).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(refresh);
    fireEvent.click(second);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reloads to an empty state when the server confirms nothing unresolved remains', async () => {
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_OPEN], nextCursor: null }));
    await renderPage();
    await screen.findByText('A browser error occurred');

    fetch.mockResolvedValueOnce(okResponse({ id: 'e-open-1', resolved: true }));
    fetch.mockResolvedValueOnce(okResponse({ rows: [], nextCursor: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));

    expect(await screen.findByText('No unresolved errors')).toBeInTheDocument();
  });

  it('reports a reopen race instead of pretending the resolve worked, and does not reload', async () => {
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_OPEN], nextCursor: null }));
    await renderPage();
    await screen.findByText('A browser error occurred');

    fetch.mockResolvedValueOnce(okResponse({ id: 'e-open-1', resolved: false, reopened: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/recurred since the list loaded/i);
    // The row stays visible — it was NOT actually resolved.
    expect(screen.getByText('A browser error occurred')).toBeInTheDocument();
    // Not a "successful" resolve, so no reload — only the initial list call.
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('surfaces a server rejection against the row it came from', async () => {
    fetch.mockResolvedValueOnce(okResponse({ rows: [ROW_OPEN], nextCursor: null }));
    await renderPage();
    await screen.findByText('A browser error occurred');

    fetch.mockResolvedValueOnce(errorResponse(404, 'not-found', 'system_errors/e-open-1 does not exist.'));
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This error could not be marked as resolved. Refresh and try again.');
  });
});
