// AdminChangeRequests — the change request list and form (issue #188). Mocks
// adminApi, adminSource, and the event config, the same convention as
// AdminFeedback.test.jsx, and renders inside a router so the status filter
// can be read from and written to the address.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';

let rowsCallback;
let errorCallback;
let settingsCallback;
let settingsErrorCallback;
const subscribedTo = [];
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    subscribedTo.push(name);
    // Issue #330: the page also reads the email settings.
    if (name === 'change_request_settings') {
      settingsCallback = onNext;
      settingsErrorCallback = onError;
    } else {
      rowsCallback = onNext;
      errorCallback = onError;
    }
    return () => {};
  },
  // The settings are one document; the tests push them as the collection.
  subscribeAdminDoc: (path, onNext, onError) => {
    const [name, id] = path.split('/');
    subscribedTo.push(name);
    settingsCallback = (docs) => onNext(docs.find((doc) => doc.id === id) ?? null);
    settingsErrorCallback = onError;
    return () => {};
  },
}));

let isOperator = false;
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ isOperator }) }));

const callMock = vi.fn();
vi.mock('../adminApi.js', () => ({ useAdminApi: () => callMock }));

let features = { changeRequests: true };
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features }),
}));

import AdminChangeRequests, { countLine, readFilter } from './AdminChangeRequests.jsx';

let currentSearch = '';
function LocationProbe() {
  currentSearch = useLocation().search;
  return null;
}

function renderPage(path = '/admin/change-requests') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AdminChangeRequests />
      <LocationProbe />
    </MemoryRouter>,
  );
}

function pushRows(rows) {
  act(() => rowsCallback(rows));
}

const request = (id, overrides = {}) => ({
  id,
  message: `Message ${id}`,
  page: '/travel',
  status: 'new',
  uid: `uid-${id}`,
  email: `${id}@example.org`,
  createdAt: new Date('2026-09-01T10:00:00Z'),
  ...overrides,
});

const ROWS = [
  request('older', { createdAt: new Date('2026-09-01T10:00:00Z') }),
  request('newer', { createdAt: new Date('2026-09-10T10:00:00Z'), status: 'in_progress' }),
  request('finished', { createdAt: new Date('2026-09-12T10:00:00Z'), status: 'done' }),
  request('refused', { createdAt: new Date('2026-09-13T10:00:00Z'), status: 'declined' }),
];

const items = () => screen.queryAllByRole('listitem');
/** One filter tab in the Show row, by its word (the count follows it). */
const tab = (name) => within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name });
const rowFor = (id) => items().find((li) => li.textContent.includes(`Message ${id}`));

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  callMock.mockReset();
  subscribedTo.length = 0;
  features = { changeRequests: true };
  currentSearch = '';
  isOperator = false;
  settingsCallback = undefined;
});

describe('AdminChangeRequests: the list', () => {
  it('reads change_requests and lists the open ones newest first by default', () => {
    renderPage();
    expect(subscribedTo).toEqual(['change_requests', 'change_request_settings']);
    pushRows(ROWS);
    const texts = items().map((li) => li.textContent);
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('Message newer');
    expect(texts[1]).toContain('Message older');
    expect(screen.getByText('Showing 2 of 4 requests.')).toHaveAttribute('role', 'status');
  });

  it('reads the filter from ?status= and writes it back when the reader changes it', () => {
    renderPage('/admin/change-requests?status=done');
    pushRows(ROWS);
    expect(tab(/^Done/)).toHaveAttribute('aria-pressed', 'true');
    expect(items().map((li) => li.textContent).join()).toContain('Message finished');
    expect(items()).toHaveLength(1);

    fireEvent.click(tab(/^All/));
    expect(currentSearch).toBe('?status=all');
    expect(items()).toHaveLength(4);
    expect(items()[0].textContent).toContain('Message refused');

    // Open is the default and leaves the address clean.
    fireEvent.click(tab(/^Open/));
    expect(currentSearch).toBe('');
  });

  it('keeps a failed status change in view when the filter hides its row', async () => {
    let fail;
    callMock.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    renderPage();
    pushRows([request('one')]);
    fireEvent.click(screen.getByRole('button', { name: 'Mark in progress' }));
    fireEvent.click(tab(/^Done/));
    await act(async () => { fail(new Error('Refused.')); });
    expect(rowFor('one')).toBeUndefined();
    expect(screen.getByText('This did not save. Refused.')).toBeInTheDocument();
  });

  it('reads an unknown ?status= as Open', () => {
    expect(readFilter('nope')).toBe('open');
    expect(readFilter(null)).toBe('open');
    renderPage('/admin/change-requests?status=nope');
    pushRows(ROWS);
    expect(tab(/^Open/)).toHaveAttribute('aria-pressed', 'true');
    expect(items()).toHaveLength(2);
  });

  it('states each status as a word', () => {
    renderPage('/admin/change-requests?status=all');
    pushRows(ROWS);
    for (const [id, word] of [['older', 'New'], ['newer', 'In progress'], ['finished', 'Done'], ['refused', 'Declined']]) {
      expect(within(rowFor(id)).getByText(word)).toBeInTheDocument();
    }
  });

  it('shows the time, the requester as a mail link, and the page as text, never a link', () => {
    renderPage();
    pushRows([request('one', { page: 'https://elsewhere.example.org/' })]);
    const row = rowFor('one');
    expect(within(row).getByRole('link', { name: 'one@example.org' })).toHaveAttribute('href', 'mailto:one@example.org');
    expect(within(row).getAllByRole('link')).toHaveLength(1);
    expect(row.textContent).toContain('https://elsewhere.example.org/');
    expect(row.querySelector('time')).toHaveAttribute('dateTime', '2026-09-01T10:00:00.000Z');
  });

  it('renders a message that looks like markup as text', () => {
    renderPage();
    pushRows([request('xss', { message: '<img src=x onerror="alert(1)"> and <b>bold</b>' })]);
    const [row] = items();
    expect(row.textContent).toContain('<img src=x onerror="alert(1)"> and <b>bold</b>');
    expect(row.querySelector('img')).toBeNull();
    expect(row.querySelector('b')).toBeNull();
  });

  it('counts in the singular for one request', () => {
    expect(countLine(1, 1)).toBe('Showing 1 of 1 request.');
    expect(countLine(0, 3)).toBe('Showing 0 of 3 requests.');
  });

  it('states loading, then an empty store, then an empty filter with one way out', () => {
    renderPage('/admin/change-requests?status=done');
    expect(screen.getByText('Loading change requests…', { selector: '.loading-status__label' })).toBeInTheDocument();

    pushRows([]);
    expect(screen.getByRole('heading', { name: 'No change requests' })).toBeInTheDocument();
    expect(screen.getByText('No one has sent a change request yet.')).toBeInTheDocument();

    pushRows([request('open-one')]);
    expect(screen.getByRole('heading', { name: 'No done requests' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show all requests' }));
    expect(currentSearch).toBe('?status=all');
    expect(items()).toHaveLength(1);
  });

  // Review finding 3: the empty state's one action removes itself, so the
  // keyboard must land somewhere that stays.
  it('Show all requests moves focus to the list heading, not the page body', () => {
    renderPage('/admin/change-requests?status=declined');
    pushRows([request('open-one')]);
    const showAll = screen.getByRole('button', { name: 'Show all requests' });
    showAll.focus();
    fireEvent.click(showAll);
    expect(showAll).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Requests' })).toHaveFocus();
    expect(items()).toHaveLength(1);
  });

  it('keeps the last rows with no notice when the listener fails', () => {
    renderPage();
    pushRows([request('kept')]);
    act(() => errorCallback(new Error('offline')));
    expect(screen.queryByText(/lost the connection to the change requests/)).not.toBeInTheDocument();
    expect(rowFor('kept')).toBeTruthy();
  });
});

describe('AdminChangeRequests: status changes', () => {
  it('offers the next step as the row action, and Decline on open rows only', () => {
    renderPage('/admin/change-requests?status=all');
    pushRows(ROWS);
    expect(within(rowFor('older')).getByRole('button', { name: 'Mark in progress' })).toBeInTheDocument();
    expect(within(rowFor('newer')).getByRole('button', { name: 'Mark done' })).toBeInTheDocument();
    expect(within(rowFor('finished')).getByRole('button', { name: 'Reopen' })).toBeInTheDocument();
    expect(within(rowFor('refused')).getByRole('button', { name: 'Reopen' })).toBeInTheDocument();
    expect(within(rowFor('older')).getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    expect(within(rowFor('newer')).getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    expect(within(rowFor('finished')).queryByRole('button', { name: 'Decline' })).toBeNull();
    expect(within(rowFor('refused')).queryByRole('button', { name: 'Decline' })).toBeNull();
  });

  it('calls updateChangeRequestStatus for every action', async () => {
    callMock.mockResolvedValue({});
    renderPage('/admin/change-requests?status=all');
    pushRows(ROWS);
    for (const [id, name, status] of [
      ['older', 'Mark in progress', 'in_progress'],
      ['newer', 'Mark done', 'done'],
      ['finished', 'Reopen', 'new'],
      ['refused', 'Reopen', 'new'],
      ['older', 'Decline', 'declined'],
    ]) {
      fireEvent.click(within(rowFor(id)).getByRole('button', { name }));
      await flush();
      expect(callMock).toHaveBeenLastCalledWith('updateChangeRequestStatus', { id, status });
    }
    expect(callMock).toHaveBeenCalledTimes(5);
  });

  it('shows the saving words with aria-busy on the pressed control and holds the row’s others', async () => {
    let settle;
    callMock.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    renderPage();
    pushRows([request('one')]);
    fireEvent.click(screen.getByRole('button', { name: 'Mark in progress' }));

    const saving = screen.getByRole('button', { name: 'Saving the status…' });
    expect(saving).toHaveAttribute('aria-busy', 'true');
    expect(saving).toBeEnabled();
    // Decline stays focusable and says it is unavailable; Remove's confirm is disabled.
    const decline = screen.getByRole('button', { name: 'Decline' });
    expect(decline).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    // A second press while it saves, on either control, sends nothing more.
    fireEvent.click(saving);
    fireEvent.click(decline);
    expect(callMock).toHaveBeenCalledTimes(1);

    await act(async () => { settle({}); });
    expect(screen.getByRole('button', { name: 'Mark in progress' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeEnabled();
  });

  // Review finding 4: the listener can deliver the committed status before
  // the HTTP answer. The pressed control must stay the pressed control,
  // "Saving the status…" and aria-busy, until the call settles.
  it('keeps the saving words on the pressed control when the new status arrives before the answer', async () => {
    let settle;
    callMock.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    renderPage();
    pushRows([request('one', { status: 'in_progress' })]);
    const pressed = screen.getByRole('button', { name: 'Mark done' });
    pressed.focus();
    fireEvent.click(pressed);

    // The snapshot lands first: under Open, a done row would leave the list.
    pushRows([request('one', { status: 'done' })]);
    const saving = screen.getByRole('button', { name: 'Saving the status…' });
    expect(saving).toBe(pressed);
    expect(saving).toHaveAttribute('aria-busy', 'true');
    expect(saving).toBeEnabled();
    expect(saving).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();

    await act(async () => { settle({}); });
    expect(screen.queryByRole('button', { name: 'Saving the status…' })).toBeNull();
  });

  it('keeps a pressed Decline in place, saving, when the declined status arrives first', async () => {
    let settle;
    callMock.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    renderPage('/admin/change-requests?status=all');
    pushRows([request('one')]);
    const pressed = screen.getByRole('button', { name: 'Decline' });
    pressed.focus();
    fireEvent.click(pressed);

    pushRows([request('one', { status: 'declined' })]);
    expect(pressed).toBeInTheDocument();
    expect(pressed).toHaveTextContent('Declining the request…');
    expect(pressed).toHaveAttribute('aria-busy', 'true');
    expect(pressed).toHaveFocus();
    // The following step is drawn, but it is not the pressed control.
    expect(screen.getByRole('button', { name: 'Reopen' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Reopen' })).not.toHaveAttribute('aria-busy');

    await act(async () => { settle({}); });
  });

  // Review finding 1: a status change states its result, and when the
  // row leaves the filter or the pressed control goes, the keyboard lands on
  // the list heading, never on the page body.
  const heading = () => screen.getByRole('heading', { level: 2, name: 'Requests' });

  async function press(rowId, name) {
    const control = within(rowFor(rowId)).getByRole('button', { name });
    control.focus();
    fireEvent.click(control);
    await flush();
    return control;
  }

  for (const [label, path, stored, name, status, result] of [
    ['Mark done under Open', '/admin/change-requests', 'in_progress', 'Mark done', 'done', 'Request marked done.'],
    ['Decline under Open', '/admin/change-requests', 'new', 'Decline', 'declined', 'Request declined.'],
    ['Mark in progress under New', '/admin/change-requests?status=new', 'new', 'Mark in progress', 'in_progress', 'Request marked in progress.'],
    ['Reopen under Done', '/admin/change-requests?status=done', 'done', 'Reopen', 'new', 'Request reopened.'],
    ['Decline under All', '/admin/change-requests?status=all', 'in_progress', 'Decline', 'declined', 'Request declined.'],
  ]) {
    it(`${label}: states the result and moves focus to the list heading`, async () => {
      callMock.mockResolvedValueOnce({ id: 'one', status });
      renderPage(path);
      pushRows([request('one', { status: stored }), request('two', { status: stored, createdAt: new Date('2026-08-01T00:00:00Z') })]);

      await press('one', name);

      expect(callMock).toHaveBeenCalledWith('updateChangeRequestStatus', { id: 'one', status });
      expect(heading()).toHaveFocus();
      expect(screen.getByText(result)).toHaveAttribute('role', 'status');
      // And the snapshot that follows leaves the keyboard there.
      pushRows([request('one', { status }), request('two', { status: stored, createdAt: new Date('2026-08-01T00:00:00Z') })]);
      expect(heading()).toHaveFocus();
    });
  }

  it('the same, when the new status arrives before the answer', async () => {
    let settle;
    callMock.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    renderPage();
    pushRows([request('one', { status: 'in_progress' })]);
    within(rowFor('one')).getByRole('button', { name: 'Mark done' }).focus();
    fireEvent.click(within(rowFor('one')).getByRole('button', { name: 'Mark done' }));
    pushRows([request('one', { status: 'done' })]);

    await act(async () => { settle({}); });

    expect(rowFor('one')).toBeUndefined();
    expect(heading()).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByText('Request marked done.')).toBeInTheDocument();
  });

  it('keeps focus on the pressed control when the row and the control stay', async () => {
    callMock.mockResolvedValueOnce({ id: 'one', status: 'in_progress' });
    renderPage('/admin/change-requests?status=all');
    pushRows([request('one')]);

    const pressed = await press('one', 'Mark in progress');
    pushRows([request('one', { status: 'in_progress' })]);

    expect(pressed).toHaveFocus();
    expect(pressed).toHaveTextContent('Mark done');
    expect(screen.getByText('Request marked in progress.')).toHaveAttribute('role', 'status');
  });

  it('states nothing and moves nothing when the change fails', async () => {
    callMock.mockRejectedValueOnce(new Error('Admin access required.'));
    renderPage();
    pushRows([request('one')]);
    const pressed = await press('one', 'Decline');
    expect(pressed).toHaveFocus();
    expect(screen.queryByText('Request declined.')).toBeNull();
  });

  it('states a failed change on its row until the next try', async () => {
    callMock.mockRejectedValueOnce(new Error('Admin access required.'));
    renderPage();
    pushRows([request('one')]);
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await flush();
    const alert = within(rowFor('one')).getByRole('alert');
    expect(alert).toHaveTextContent('This did not save. Admin access required.');

    callMock.mockResolvedValueOnce({});
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(within(rowFor('one')).queryByRole('alert')).toBeNull();
    await flush();
  });
});

describe('AdminChangeRequests: removal', () => {
  it('asks first, then calls deleteChangeRequest, says so, and puts focus on the list heading', async () => {
    callMock.mockResolvedValueOnce({ id: 'one', deleted: true });
    renderPage();
    pushRows([request('one'), request('two')]);

    fireEvent.click(within(rowFor('one')).getByRole('button', { name: 'Remove' }));
    expect(callMock).not.toHaveBeenCalled();
    expect(within(rowFor('one')).getByText(/The request and its text are deleted\. The admin log keeps who sent it and when\. This cannot be undone\./)).toBeInTheDocument();
    expect(within(rowFor('one')).getByRole('button', { name: 'Keep it' })).toBeInTheDocument();

    fireEvent.click(within(rowFor('one')).getByRole('button', { name: 'Remove this request' }));
    expect(within(rowFor('one')).getByRole('button', { name: 'Removing the request…' })).toBeInTheDocument();
    await flush();

    expect(callMock).toHaveBeenCalledWith('deleteChangeRequest', { id: 'one' });
    expect(screen.getByText('Request removed.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('heading', { level: 2, name: 'Requests' })).toHaveFocus();

    // The listener takes the row away.
    pushRows([request('two')]);
    expect(rowFor('one')).toBeUndefined();
    expect(screen.getByRole('heading', { level: 2, name: 'Requests' })).toHaveFocus();
  });

  // Codex review on #275: the listener can deliver the delete before the
  // HTTP answer. The row, its confirm, and "Removing the request…" stay until the call
  // settles, so focus does not drop and the empty state does not flash.
  it('keeps the row, Removing the request…, and focus when the removal arrives before the answer', async () => {
    let settle;
    callMock.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    renderPage();
    pushRows([request('one')]);
    fireEvent.click(within(rowFor('one')).getByRole('button', { name: 'Remove' }));
    const confirm = within(rowFor('one')).getByRole('button', { name: 'Remove this request' });
    confirm.focus();
    fireEvent.click(confirm);

    pushRows([]);
    const removing = within(rowFor('one')).getByRole('button', { name: 'Removing the request…' });
    expect(removing).toHaveFocus();
    expect(screen.queryByText('No change requests')).toBeNull();

    await act(async () => { settle({ id: 'one', deleted: true }); });
    expect(rowFor('one')).toBeUndefined();
    expect(screen.getByText('No change requests')).toBeInTheDocument();
    expect(screen.getByText('Request removed.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('heading', { level: 2, name: 'Requests' })).toHaveFocus();
  });

  // Review finding 2: an open confirm on one row must not be a live control
  // that silently does nothing while another row's action runs.
  it('an open Remove confirm cannot be pressed while another row saves, and says nothing false', async () => {
    let settle;
    renderPage();
    pushRows([request('a', { createdAt: new Date('2026-09-02T00:00:00Z') }), request('b')]);
    fireEvent.click(within(rowFor('a')).getByRole('button', { name: 'Remove' }));
    const confirm = within(rowFor('a')).getByRole('button', { name: 'Remove this request' });

    callMock.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    fireEvent.click(within(rowFor('b')).getByRole('button', { name: 'Mark in progress' }));

    expect(confirm).toBeDisabled();
    // Only the row being removed ever reads "Removing the request…".
    expect(confirm).toHaveTextContent('Remove this request');
    fireEvent.click(confirm);
    expect(callMock).toHaveBeenCalledTimes(1);
    expect(callMock).not.toHaveBeenCalledWith('deleteChangeRequest', expect.anything());

    await act(async () => { settle({}); });
    expect(confirm).toBeEnabled();
    callMock.mockResolvedValueOnce({ id: 'a', deleted: true });
    fireEvent.click(confirm);
    await flush();
    expect(callMock).toHaveBeenLastCalledWith('deleteChangeRequest', { id: 'a' });
  });

  it('Keep it closes the moment and removes nothing', () => {
    renderPage();
    pushRows([request('one')]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
    expect(callMock).not.toHaveBeenCalled();
  });

  it('states a failed removal on its row', async () => {
    callMock.mockRejectedValueOnce(new Error('No such change request.'));
    renderPage();
    pushRows([request('one')]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove this request' }));
    await flush();
    expect(within(rowFor('one')).getByRole('alert')).toHaveTextContent('The request was not removed. No such change request.');
    expect(screen.queryByText('Request removed.')).toBeNull();
  });
});

describe('AdminChangeRequests: the form and the flag', () => {
  it('with the flag off, there is no form: a notice says who can turn it on, and the list still works', async () => {
    features = { changeRequests: false };
    callMock.mockResolvedValue({});
    renderPage();
    pushRows([request('one')]);
    expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
    expect(screen.queryByLabelText('What should change?')).toBeNull();
    expect(screen.getByText('Change requests: Off. Only an operator can change this setting.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await flush();
    expect(callMock).toHaveBeenCalledWith('updateChangeRequestStatus', { id: 'one', status: 'declined' });
  });

  it('with the flag missing, there is no form either', () => {
    features = {};
    renderPage();
    expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
  });

  it('with the flag on, the form sends through submitChangeRequest with a key, then a new key', async () => {
    callMock.mockResolvedValue({ id: 'k', ok: true });
    renderPage();
    pushRows([]);
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: '  Add the quiet room.  ' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Page (optional)' }), { target: { value: '/travel' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await flush();

    expect(callMock).toHaveBeenCalledTimes(1);
    const [name, payload] = callMock.mock.calls[0];
    expect(name).toBe('submitChangeRequest');
    expect(payload.message).toBe('Add the quiet room.');
    expect(payload.page).toBe('/travel');
    expect(payload.submissionKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(screen.getByText('Request sent.')).toHaveAttribute('role', 'status');
    expect(screen.getByLabelText('What should change?')).toHaveValue('');

    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'A second one.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await flush();
    expect(callMock.mock.calls[1][1].submissionKey).not.toBe(payload.submissionKey);
    expect(callMock.mock.calls[1][1].page).toBeNull();
  });

  it('keeps the same key on a retry after a failure, and states the failure in place', async () => {
    const failure = Object.assign(new Error('Too many change requests. Try again in 12 minutes.'), { fieldErrors: [] });
    callMock.mockRejectedValueOnce(failure);
    callMock.mockResolvedValueOnce({ id: 'k', ok: true });
    renderPage();
    pushRows([]);
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await flush();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Too many change requests. Try again in 12 minutes.');
    expect(alert).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await flush();
    expect(callMock.mock.calls[1][1].submissionKey).toBe(callMock.mock.calls[0][1].submissionKey);
  });

  // Codex review on #275: the server answers changed text under a used key
  // with 409, so text edited after a failure goes under a new key.
  it('takes a new key when the text changed after a failure, and keeps it for the same text', async () => {
    callMock.mockRejectedValue(Object.assign(new Error('We could not reach the server.'), { fieldErrors: [] }));
    renderPage();
    pushRows([]);
    const send = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
      await flush();
    };
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Hello' } });
    await send();
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Hello there' } });
    await send();
    fireEvent.change(screen.getByRole('textbox', { name: 'Page (optional)' }), { target: { value: '/venue' } });
    await send();
    await send();

    const keys = callMock.mock.calls.map(([, payload]) => payload.submissionKey);
    expect(keys).toHaveLength(4);
    expect(new Set(keys.slice(0, 3)).size).toBe(3);
    expect(keys[3]).toBe(keys[2]);
  });

  it('marks an empty message on the field and sends nothing', () => {
    vi.useFakeTimers();
    try {
      renderPage();
      pushRows([]);
      const send = screen.getByRole('button', { name: 'Send request' });
      fireEvent.click(send);
      act(() => { vi.runOnlyPendingTimers(); });
      const field = screen.getByLabelText('What should change?');
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveFocus();
      expect(screen.getByText('Say what should change.')).toBeInTheDocument();
      expect(send).toBeEnabled();
      expect(callMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

// Issue #330: requester emails, their delivery records, and the outcome
// details staff write for the requester.
function pushSettings(settings) {
  act(() => settingsCallback(settings ? [{ id: 'notices', ...settings }] : []));
}

describe('AdminChangeRequests: requester email settings', () => {
  it('tells every staff member whether each email is on, and gives staff no control', () => {
    renderPage();
    pushRows([]);
    pushSettings({ acknowledgement: 'automatic', outcome: 'off', revision: 2 });
    expect(screen.getByText('The acknowledgement email is on. The outcome email is off.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manage requester emails' })).toBeNull();
    expect(screen.queryByLabelText('Acknowledgement email')).toBeNull();
  });

  it('reads both as off before an operator saves them', () => {
    renderPage();
    pushRows([]);
    pushSettings(null);
    expect(screen.getByText('The acknowledgement email is off. The outcome email is off.')).toBeInTheDocument();
  });

  it('lets an operator save them with the revision they edited', async () => {
    isOperator = true;
    callMock.mockResolvedValueOnce({ acknowledgement: 'automatic', outcome: 'automatic', revision: 3 });
    renderPage();
    pushRows([]);
    pushSettings({ acknowledgement: 'off', outcome: 'off', revision: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Manage requester emails' }));
    fireEvent.change(screen.getByLabelText('Acknowledgement email'), { target: { value: 'automatic' } });
    fireEvent.change(screen.getByLabelText('Outcome email'), { target: { value: 'automatic' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save email settings' }));
    await flush();
    expect(callMock).toHaveBeenCalledWith('saveChangeRequestNoticeSettings', {
      acknowledgement: 'automatic', outcome: 'automatic', expectedRevision: 2,
    });
    expect(screen.getByText('Email settings saved.')).toHaveAttribute('role', 'status');
  });

  it('keeps an operator’s edits and refuses the save when another operator saved first', () => {
    isOperator = true;
    renderPage();
    pushRows([]);
    pushSettings({ acknowledgement: 'off', outcome: 'off', revision: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Manage requester emails' }));
    fireEvent.change(screen.getByLabelText('Outcome email'), { target: { value: 'automatic' } });
    pushSettings({ acknowledgement: 'automatic', outcome: 'off', revision: 3 });
    expect(screen.getByText('Another operator saved the email settings. Load the current settings, then make your change again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save email settings' })).toBeDisabled();
    expect(screen.getByLabelText('Outcome email')).toHaveValue('automatic');
  });
});

const failedNotice = (overrides = {}) => ({
  state: 'failed', templateId: 'changeRequest.done', attempt: 1, mode: 'automatic',
  queuedAt: new Date(), updatedAt: new Date(), error: 'Inactive recipient', ...overrides,
});

describe('AdminChangeRequests: email delivery on a request', () => {
  it('states each email’s delivery on its row', () => {
    renderPage('/admin/change-requests?status=all');
    pushSettings({ acknowledgement: 'automatic', outcome: 'automatic', revision: 1 });
    pushRows([request('one', {
      status: 'done',
      notices: { received: failedNotice({ state: 'sent', templateId: 'changeRequest.received', error: null }), done: failedNotice() },
    })]);
    const delivery = within(rowFor('one')).getByRole('list', { name: 'Emails to the requester' });
    const lines = within(delivery).getAllByRole('listitem').map((li) => li.textContent);
    expect(lines[0]).toContain('Acknowledgement');
    expect(lines[0]).toContain('Sent');
    expect(lines[1]).toContain('Done email');
    expect(lines[1]).toContain('Not sent');
    expect(lines[1]).toContain('Reason: Inactive recipient');
  });

  it('retries a failed email and says so', async () => {
    callMock.mockResolvedValueOnce({ id: 'one', slot: 'done', state: 'sent', attempt: 2 });
    renderPage('/admin/change-requests?status=all');
    pushSettings({ acknowledgement: 'off', outcome: 'automatic', revision: 1 });
    pushRows([request('one', { status: 'done', notices: { done: failedNotice() } })]);
    fireEvent.click(within(rowFor('one')).getByRole('button', { name: 'Retry the done email' }));
    await flush();
    expect(callMock).toHaveBeenCalledWith('retryChangeRequestNotice', { id: 'one', slot: 'done' });
    expect(within(rowFor('one')).getByText('Email sent.')).toHaveAttribute('role', 'status');
  });

  it('asks for the Email log check before it retries an email that may have been sent', async () => {
    callMock.mockResolvedValueOnce({ id: 'one', slot: 'done', state: 'sent', attempt: 2 });
    renderPage('/admin/change-requests?status=all');
    pushSettings({ acknowledgement: 'off', outcome: 'automatic', revision: 1 });
    pushRows([request('one', { status: 'done', notices: { done: failedNotice({ state: 'unknown' }) } })]);
    const row = rowFor('one');
    expect(within(row).getByText('May have been sent')).toBeInTheDocument();
    const retryButton = within(row).getByRole('button', { name: 'Retry the done email' });
    expect(retryButton).toBeDisabled();
    fireEvent.click(within(row).getByLabelText('I checked the Email log. The earlier email was not delivered.'));
    expect(retryButton).toBeEnabled();
    fireEvent.click(retryButton);
    await flush();
    expect(callMock).toHaveBeenCalledWith('retryChangeRequestNotice', { id: 'one', slot: 'done', confirmUnknown: true });
  });

  it('offers no retry for a sent email, while that email is off, or once the status moved on', () => {
    renderPage('/admin/change-requests?status=all');
    pushSettings({ acknowledgement: 'automatic', outcome: 'off', revision: 1 });
    pushRows([
      request('sent', { status: 'done', notices: { received: failedNotice({ state: 'sent', templateId: 'changeRequest.received' }) } }),
      request('off', { status: 'done', notices: { done: failedNotice() } }),
      request('moved', { status: 'done', notices: { received: failedNotice({ templateId: 'changeRequest.received' }) } }),
    ]);
    for (const id of ['sent', 'off', 'moved']) {
      expect(within(rowFor(id)).queryByRole('button', { name: /^Retry/ })).toBeNull();
    }
  });

  it('states a refused retry on its row', async () => {
    callMock.mockRejectedValueOnce(new Error('This email was already sent. It is not sent again.'));
    renderPage('/admin/change-requests?status=all');
    pushSettings({ acknowledgement: 'off', outcome: 'automatic', revision: 1 });
    pushRows([request('one', { status: 'declined', notices: { declined: failedNotice({ templateId: 'changeRequest.declined' }) } })]);
    fireEvent.click(within(rowFor('one')).getByRole('button', { name: 'Retry the decline email' }));
    await flush();
    expect(within(rowFor('one')).getByRole('alert')).toHaveTextContent('The email was not sent. This email was already sent. It is not sent again.');
  });
});

describe('AdminChangeRequests: the reply and the result link', () => {
  it('is offered on done and declined requests only', () => {
    renderPage('/admin/change-requests?status=all');
    pushSettings(null);
    pushRows(ROWS);
    expect(within(rowFor('finished')).getByRole('button', { name: 'Reply and result link' })).toHaveAttribute('aria-expanded', 'false');
    expect(within(rowFor('refused')).getByRole('button', { name: 'Reply' })).toBeInTheDocument();
    expect(within(rowFor('older')).queryByRole('button', { name: /^Reply/ })).toBeNull();
    expect(within(rowFor('newer')).queryByRole('button', { name: /^Reply/ })).toBeNull();
  });

  it('saves a reply and a checked link on this site, prefilled from the saved outcome', async () => {
    callMock.mockResolvedValueOnce({ id: 'finished', saved: true });
    renderPage('/admin/change-requests?status=done');
    pushSettings(null);
    pushRows([request('finished', { status: 'done', outcome: { id: 'outcome-1', status: 'done', reply: 'Old reply.', resultUrl: null } })]);
    const row = rowFor('finished');
    fireEvent.click(within(row).getByRole('button', { name: 'Reply and result link' }));
    const reply = within(row).getByLabelText('Reply to the requester (optional)');
    expect(reply).toHaveValue('Old reply.');
    fireEvent.change(reply, { target: { value: 'We fixed the hotel name.' } });
    fireEvent.change(within(row).getByLabelText('Result link (optional)'), { target: { value: 'https://summit.example.org/travel' } });
    const save = within(row).getByRole('button', { name: 'Save the reply and link' });
    // A new link needs the check first.
    fireEvent.click(save);
    expect(callMock).not.toHaveBeenCalled();
    expect(within(row).getByText('Open the link and confirm that it shows the change.')).toBeInTheDocument();
    fireEvent.click(within(row).getByLabelText('I opened this link and it shows the change.'));
    fireEvent.click(save);
    await flush();
    expect(callMock).toHaveBeenCalledWith('saveChangeRequestOutcome', {
      id: 'finished', expectedStatus: 'done', expectedOutcomeId: 'outcome-1', reply: 'We fixed the hotel name.', resultUrl: 'https://summit.example.org/travel', resultChecked: true,
    });
    expect(within(row).getByText('Reply and link saved.')).toHaveAttribute('role', 'status');
  });

  it('a declined request has a reply and no result link', async () => {
    callMock.mockResolvedValueOnce({ id: 'refused', saved: true });
    renderPage('/admin/change-requests?status=declined');
    pushSettings(null);
    pushRows([request('refused', { status: 'declined', outcome: { id: 'outcome-2', status: 'declined', reply: null, resultUrl: null } })]);
    const row = rowFor('refused');
    fireEvent.click(within(row).getByRole('button', { name: 'Reply' }));
    expect(within(row).queryByLabelText('Result link (optional)')).toBeNull();
    fireEvent.change(within(row).getByLabelText('Reply to the requester (optional)'), { target: { value: 'We keep the hotel.' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save the reply' }));
    await flush();
    expect(callMock).toHaveBeenCalledWith('saveChangeRequestOutcome', {
      id: 'refused', expectedStatus: 'declined', expectedOutcomeId: 'outcome-2', reply: 'We keep the hotel.', resultUrl: null,
    });
  });

  it('states the server’s refusal in place', async () => {
    callMock.mockRejectedValueOnce(new Error('resultUrl: must be an address on this site (https://summit.example.org).'));
    renderPage('/admin/change-requests?status=done');
    pushSettings(null);
    // A request done before outcomes had an id: the form names none.
    pushRows([request('finished', { status: 'done', outcome: { status: 'done', reply: null, resultUrl: 'https://summit.example.org/old' } })]);
    const row = rowFor('finished');
    fireEvent.click(within(row).getByRole('button', { name: 'Reply and result link' }));
    // The saved link was checked already, so the check is not asked again.
    expect(within(row).queryByLabelText('I opened this link and it shows the change.')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Save the reply and link' }));
    await flush();
    expect(callMock).toHaveBeenCalledWith('saveChangeRequestOutcome', {
      id: 'finished', expectedStatus: 'done', expectedOutcomeId: null, reply: null, resultUrl: 'https://summit.example.org/old',
    });
    expect(within(row).getByText(/must be an address on this site/)).toBeInTheDocument();
  });
});

// Review finding 5 (#539): the form names the outcome it loaded, so the
// server refuses a save after the outcome changed under it.
describe('AdminChangeRequests: the outcome a reply belongs to', () => {
  it('keeps the outcome the form loaded, even when a newer one arrives, and then names the id the save answered', async () => {
    renderPage('/admin/change-requests?status=done');
    pushSettings(null);
    pushRows([request('finished', { status: 'done', outcome: { id: 'outcome-1', status: 'done', reply: null, resultUrl: null } })]);
    const row = () => rowFor('finished');
    fireEvent.click(within(row()).getByRole('button', { name: 'Reply and result link' }));
    fireEvent.change(within(row()).getByLabelText('Reply to the requester (optional)'), { target: { value: 'Fixed.' } });
    // Reopened and done again elsewhere: the listener brings a new outcome.
    pushRows([request('finished', { status: 'done', outcome: { id: 'outcome-9', status: 'done', reply: null, resultUrl: null } })]);
    callMock.mockRejectedValueOnce(Object.assign(new Error('The request’s outcome changed since you opened this form. Nothing was saved.'), { code: 'outcome-changed' }));
    fireEvent.click(within(row()).getByRole('button', { name: 'Save the reply and link' }));
    await flush();
    expect(callMock).toHaveBeenLastCalledWith('saveChangeRequestOutcome', expect.objectContaining({ expectedOutcomeId: 'outcome-1' }));
    expect(within(row()).getByText(/outcome changed since you opened this form/)).toBeInTheDocument();
  });

  it('names the id the server answered on the next save', async () => {
    renderPage('/admin/change-requests?status=done');
    pushSettings(null);
    pushRows([request('finished', { status: 'done', outcome: { status: 'done', reply: null, resultUrl: null } })]);
    const row = rowFor('finished');
    fireEvent.click(within(row).getByRole('button', { name: 'Reply and result link' }));
    callMock.mockResolvedValueOnce({ id: 'finished', saved: true, outcomeId: 'outcome-new' });
    fireEvent.click(within(row).getByRole('button', { name: 'Save the reply and link' }));
    await flush();
    expect(callMock).toHaveBeenLastCalledWith('saveChangeRequestOutcome', expect.objectContaining({ expectedOutcomeId: null }));
    callMock.mockResolvedValueOnce({ id: 'finished', saved: true, outcomeId: 'outcome-new' });
    fireEvent.click(within(row).getByRole('button', { name: 'Save the reply and link' }));
    await flush();
    expect(callMock).toHaveBeenLastCalledWith('saveChangeRequestOutcome', expect.objectContaining({ expectedOutcomeId: 'outcome-new' }));
  });
});

// Review finding 2 (#539): a failed settings listener says the email state
// is unknown, and the next good snapshot clears that.
describe('AdminChangeRequests: the settings listener fails', () => {
  it('states that the email state is unknown, and clears it on the next snapshot', () => {
    renderPage();
    pushRows([]);
    expect(typeof settingsErrorCallback).toBe('function');
    act(() => settingsErrorCallback(new Error('permission-denied')));
    expect(screen.getByText('We could not read the requester email settings, so we do not know which emails are on. Retrying.')).toBeInTheDocument();
    pushSettings({ acknowledgement: 'automatic', outcome: 'off', revision: 1 });
    expect(screen.queryByText(/could not read the requester email settings/)).toBeNull();
    expect(screen.getByText('The acknowledgement email is on. The outcome email is off.')).toBeInTheDocument();
  });
});

// Review finding 3 (#539): a queued email that turns stale while the page is
// open offers its retry at that moment, without a reload.
describe('AdminChangeRequests: a queued email turns stale', () => {
  it('shows the retry when the queued email crosses the stale time', () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      renderPage('/admin/change-requests?status=all');
      pushSettings({ acknowledgement: 'off', outcome: 'automatic', revision: 1 });
      pushRows([request('one', {
        status: 'done',
        notices: { done: failedNotice({ state: 'queued', error: null, queuedAt: new Date(now - (10 * 60 * 1000 - 5000)) }) },
      })]);
      expect(within(rowFor('one')).queryByRole('button', { name: 'Retry the done email' })).toBeNull();
      act(() => { vi.advanceTimersByTime(6000); });
      expect(within(rowFor('one')).getByRole('button', { name: 'Retry the done email' })).toBeDisabled();
      expect(within(rowFor('one')).getByLabelText('I checked the Email log. The earlier email was not delivered.')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
