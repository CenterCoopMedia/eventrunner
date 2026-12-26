// AdminAccess — the operator-only access page (issue #187). Mocks adminApi
// directly, same convention as AdminAttendees.test.jsx; there is no
// Firestore listener because config/bootstrap is server-only.
//
// The review of the first cut found focus falling to the body after every
// confirmed change, an unfocused invalid field, a false consequence for a
// re-grant, an empty state drawn over a failed load, and double
// announcements; each has a test here that reads document.activeElement or
// the exact words.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const callMock = vi.fn();
vi.mock('../adminApi.js', () => ({ useAdminApi: () => callMock }));

const showToastMock = vi.fn();
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: showToastMock }) }));

// The signed-in operator, and the re-probe the page asks for after it
// changes its OWN standing (connector review): the rail and the route
// refusal must follow at once, not on the next sign-in.
const refreshAdminStatusMock = vi.fn(() => Promise.resolve());
vi.mock('../../contexts/AuthContext.jsx', () => ({
  useAuth: () => ({
    user: { uid: 'ops-1', email: 'Ops@Example.org' },
    adminTier: 'operator',
    refreshAdminStatus: refreshAdminStatusMock,
  }),
}));

const EVENT_ZONE = 'America/Los_Angeles';
vi.mock('../../contexts/EventConfigContext.jsx', async (actual) => ({
  ...await actual(),
  useEventConfig: () => ({ eventConfig: { timezone: EVENT_ZONE }, features: {} }),
}));

import AdminAccess, { describeChange, describeResult, nextEndReloadDelay } from './AdminAccess.jsx';
import { formatEndTime } from '../components/AdminAccessList.jsx';
import { splitEventDateTime } from '../../lib/eventDateTime.js';
import { tierScope } from '../AdminLayout.jsx';
import { noteAdminWrite } from '../adminWriteClock.js';

// The account list has its own region; every other region is a confirmation.
const CONFIRMATION_REGION = { name: /^(?!Admin accounts and their roles$)/ };

const LIST = {
  accounts: [
    { email: 'ops@example.org', tier: 'operator' },
    { email: 'second@example.org', tier: 'operator' },
    { email: 'desk@example.org', tier: 'staff' },
  ],
  callerEmail: 'ops@example.org',
};

function serverError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

/**
 * listAdminAccess answers `list`, or the next entry of `lists` per call (an
 * Error entry fails that call, a null one hangs);
 * setAdminAccess answers `set`, throws it when it is an Error, or hangs
 * when it is null.
 */
function serve({ list = LIST, lists = null, set = { ok: true, changed: true } } = {}) {
  let n = 0;
  callMock.mockImplementation((name) => {
    if (name === 'listAdminAccess') {
      if (lists) {
        const next = lists[Math.min(n++, lists.length - 1)];
        if (next === null) return new Promise(() => {});
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      }
      return Promise.resolve(list);
    }
    if (set === null) return new Promise(() => {});
    if (set instanceof Error) return Promise.reject(set);
    // A confirmed write stamps the write clock, as the real endpoint call does.
    noteAdminWrite();
    return Promise.resolve(set);
  });
}

async function renderPage(options) {
  serve(options);
  const result = render(<AdminAccess />);
  await screen.findByText('ops@example.org');
  return result;
}

/** The table row that holds `email`. */
function rowFor(email) {
  return screen.getByText(email).closest('tr');
}

const setCalls = () => callMock.mock.calls.filter(([name]) => name === 'setAdminAccess');
const listCalls = () => callMock.mock.calls.filter(([name]) => name === 'listAdminAccess');

beforeEach(() => {
  callMock.mockReset();
  showToastMock.mockReset();
  refreshAdminStatusMock.mockClear();
});

describe('a change to the signed-in account', () => {
  it('re-probes the tier after the operator changes their OWN standing, and not after anyone else’s', async () => {
    await renderPage();
    // Someone else: no re-probe.
    fireEvent.click(rowFor('desk@example.org').querySelector('button'));
    fireEvent.click(within(screen.getByRole('region', { name: 'Change desk@example.org to operator' })).getByRole('button', { name: 'Change to operator' }));
    await waitFor(() => expect(setCalls()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Change desk@example.org to operator' })).toBeNull());
    expect(refreshAdminStatusMock).not.toHaveBeenCalled();

    // Their own row (the address as the server lowercases it): the tier is
    // read again so the rail and the route refusal follow at once.
    fireEvent.click(within(rowFor('ops@example.org')).getByRole('button', { name: 'Remove access for ops@example.org' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Remove access for ops@example.org' })).getByRole('button', { name: 'Remove access' }));
    await waitFor(() => expect(setCalls()).toHaveLength(2));
    await waitFor(() => expect(refreshAdminStatusMock).toHaveBeenCalledTimes(1));
  });

  it('reports a write that only tidied the stored lists as no change of access', async () => {
    // The server answers changed:true when it rewrote a mis-normalized list,
    // with the tier unchanged; the sentence must not claim a new tier.
    await renderPage({ set: { ok: true, changed: true, tier: 'operator', previousTier: 'operator' } });
    fireEvent.click(rowFor('desk@example.org').querySelector('button'));
    fireEvent.click(within(screen.getByRole('region', { name: 'Change desk@example.org to operator' })).getByRole('button', { name: 'Change to operator' }));
    expect(await screen.findByText('desk@example.org already had this access.')).toBeInTheDocument();
    expect(screen.queryByText('desk@example.org is now operator.')).toBeNull();
  });
});

describe('AdminAccess', () => {
  it('holds the count’s line in the title band while the list loads', async () => {
    callMock.mockImplementation(() => new Promise(() => {}));
    const { container } = render(<AdminAccess />);
    expect(container.querySelector('.admin-job-line__status .tabular-nums')?.textContent).toBe('\u00a0');
  });

  it('lists every account in a ruled table with a tier word, and marks the signed-in operator', async () => {
    await renderPage();
    const table = screen.getByRole('table', { name: 'Admin accounts and their roles' });
    expect(table).toBeInTheDocument();
    expect(callMock).toHaveBeenCalledWith('listAdminAccess', {});

    expect(table.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(rowFor('ops@example.org').textContent).toContain('Operator');
    expect(rowFor('ops@example.org').textContent).toContain('(you)');
    expect(rowFor('desk@example.org').textContent).toContain('Staff');
    expect(rowFor('desk@example.org').textContent).not.toContain('(you)');
    // The address is the machine's: set in the data face.
    expect(screen.getByText('desk@example.org').className).toContain('font-admin-data');
    // Standing facts in the title band.
    expect(screen.getByText('3 accounts, 2 operators')).toBeInTheDocument();
  });

  it('names each tier’s sections in the rail’s own words, Event included, and never “deployment settings”', async () => {
    const { container } = await renderPage();
    expect(container.textContent).toContain(`Staff can manage ${tierScope().staff}.`);
    expect(tierScope().staff).toContain('Event');
    expect(container.textContent).toContain(`Operators can manage ${tierScope().operatorOnly}.`);
    expect(container.textContent).not.toMatch(/deployment settings/);
  });

  it('grants staff access only after a confirmation that states the consequence, lowercasing the address', async () => {
    await renderPage();
    const email = screen.getByLabelText('Email address');
    fireEvent.change(email, { target: { value: 'New.Desk@Example.ORG' } });
    // The field lowercases as it goes, so the list and the field agree.
    expect(email).toHaveValue('new.desk@example.org');
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));

    // Nothing was sent yet: the change waits on the surface.
    expect(setCalls()).toHaveLength(0);
    const surface = screen.getByRole('region', { name: 'Grant staff access to new.desk@example.org' });
    expect(surface.textContent).toContain(`run ${tierScope().staff}`);
    // Focus moved to the surface, so a keyboard reader lands on the question.
    expect(document.activeElement).toBe(surface);

    fireEvent.click(within(surface).getByRole('button', { name: 'Grant staff access' }));
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith('setAdminAccess', { email: 'new.desk@example.org', tier: 'staff', expected: { tier: null, expiresAt: null } });
    });
    // The list reloads and the result is stated in place; the toast repeats
    // it without announcing it a second time.
    await waitFor(() => expect(listCalls()).toHaveLength(2));
    expect(await screen.findByText('Staff access granted to new.desk@example.org.')).toBeInTheDocument();
    expect(showToastMock).toHaveBeenCalledWith('Staff access granted to new.desk@example.org.', { announce: false });
    expect(screen.queryByRole('region', { name: /Grant staff access/ })).toBeNull();
    // The form clears for the next grant, and focus goes back to the control
    // that opened the surface — not to the body.
    expect(screen.getByLabelText('Email address')).toHaveValue('');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Grant access' })));
  });

  it('says the list has not caught up when its reload after a grant fails, and reads it again on request', async () => {
    // Each answer is a new list, as a real response is.
    await renderPage({ lists: [LIST, new Error('unavailable'), null, { ...LIST, accounts: [...LIST.accounts] }] });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'new.desk@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Grant staff access to new.desk@example.org' }))
      .getByRole('button', { name: 'Grant staff access' }));
    expect(await screen.findByText('The list has not caught up with your change yet.')).toBeInTheDocument();
    // The surface closes and the keyboard returns to its trigger first.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Grant access' })));
    // The first read hangs; a second press still reads again.
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(listCalls()).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: /Check again|Loading the access list/ }));
    await waitFor(() => expect(listCalls()).toHaveLength(4));
    await waitFor(() => expect(screen.queryByText('The list has not caught up with your change yet.')).toBeNull());
    // The keyboard goes to the list that landed.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('ops@example.org').closest('table')));
  });

  it('refuses an address that is not one, marks the field, and links it from the alert that takes the keyboard', async () => {
    await renderPage();
    const email = screen.getByLabelText('Email address');
    fireEvent.change(email, { target: { value: 'not-an-address' } });
    const submit = screen.getByRole('button', { name: 'Grant access' });
    submit.focus();
    fireEvent.click(submit);
    expect(email).toHaveAccessibleDescription('Enter an email address.');
    expect(email).toHaveAttribute('aria-invalid', 'true');
    const summary = screen.getByRole('alert');
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent('Fix 1 thing before granting access.');
    fireEvent.click(within(summary).getByRole('button', { name: 'Enter an email address.' }));
    expect(email).toHaveFocus();
    expect(screen.queryByRole('region', CONFIRMATION_REGION)).toBeNull();
    expect(setCalls()).toHaveLength(0);
  });


  it('locks the grant form during a write and preserves a newer draft behind its confirmation', async () => {
    await renderPage();
    const email = screen.getByLabelText('Email address');
    fireEvent.change(email, { target: { value: 'first@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    const surface = screen.getByRole('region', { name: 'Grant staff access to first@example.org' });

    // The confirmation records the first grant, even if the operator starts
    // another draft before confirming it.
    fireEvent.change(email, { target: { value: 'next@example.org' } });
    const tier = screen.getByLabelText('Role');
    fireEvent.change(tier, { target: { value: 'operator' } });
    let finish;
    callMock.mockImplementation((name) => name === 'setAdminAccess'
      ? new Promise((resolve) => { finish = resolve; })
      : Promise.resolve(LIST));
    const confirm = within(surface).getByRole('button', { name: 'Grant staff access' });
    fireEvent.click(confirm);
    expect(email).toBeDisabled();
    expect(tier).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Grant access' })).toBeDisabled();
    fireEvent.click(confirm);
    expect(setCalls()).toHaveLength(1);
    expect(setCalls()[0][1]).toEqual({ email: 'first@example.org', tier: 'staff', expected: { tier: null, expiresAt: null } });

    await act(async () => { finish({ ok: true, changed: true, previousTier: null, tier: 'staff' }); });
    await screen.findByText('Staff access granted to first@example.org.');
    expect(email).toBeEnabled();
    expect(email).toHaveValue('next@example.org');
    expect(tier).toHaveValue('operator');
  });

  it('says so in place when the address already holds the chosen tier, and opens no confirmation', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'desk@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    expect(screen.getByText('desk@example.org already has staff access.')).toBeInTheDocument();
    expect(screen.queryByRole('region', CONFIRMATION_REGION)).toBeNull();
    expect(setCalls()).toHaveLength(0);
  });

  it('changes a tier through a confirmation that repeats the consequence, then hands focus back to the row’s control', async () => {
    await renderPage();
    const trigger = rowFor('desk@example.org').querySelector('button');
    // A word, not a lone pencil: the visible words lead the name, the address follows.
    expect(trigger).toHaveAccessibleName('Change to operator: desk@example.org');
    expect(trigger).toHaveTextContent('Change to operator');
    trigger.focus();
    fireEvent.click(trigger);

    const surface = screen.getByRole('region', { name: 'Change desk@example.org to operator' });
    expect(surface.textContent).toContain(`gains ${tierScope().operatorOnly}`);
    expect(document.activeElement).toBe(surface);
    fireEvent.click(within(surface).getByRole('button', { name: 'Change to operator' }));
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith('setAdminAccess', { email: 'desk@example.org', tier: 'operator', expected: { tier: 'staff', expiresAt: null } });
    });
    expect(await screen.findByText('desk@example.org is now operator.')).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('removes access through a still, alarm-toned confirmation', async () => {
    await renderPage();
    fireEvent.click(within(rowFor('desk@example.org')).getByRole('button', { name: 'Remove access for desk@example.org' }));
    const surface = screen.getByRole('region', { name: 'Remove access for desk@example.org' });
    expect(surface.className).toContain('bg-admin-ground-alarm');
    expect(surface.textContent).toContain('loses access to the admin panel at once');
    // The confirm button repeats the consequence, never "Yes".
    fireEvent.click(within(surface).getByRole('button', { name: 'Remove access' }));
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith('setAdminAccess', { email: 'desk@example.org', tier: 'none', expected: { tier: 'staff', expiresAt: null } });
    });
    expect(await screen.findByText('Access removed for desk@example.org.')).toBeInTheDocument();
  });

  it('after a removal, focus lands on the grant field rather than on the body', async () => {
    const without = { ...LIST, accounts: LIST.accounts.filter((account) => account.email !== 'desk@example.org') };
    await renderPage({ lists: [LIST, without] });
    fireEvent.click(within(rowFor('desk@example.org')).getByRole('button', { name: 'Remove access for desk@example.org' }));
    const surface = screen.getByRole('region', { name: 'Remove access for desk@example.org' });
    fireEvent.click(within(surface).getByRole('button', { name: 'Remove access' }));
    await waitFor(() => expect(screen.queryByText('desk@example.org')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Email address')));
  });

  it('cancelling closes the surface, sends nothing, and returns focus to the control that opened it', async () => {
    await renderPage();
    const trigger = rowFor('second@example.org').querySelector('button');
    trigger.focus();
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Change second@example.org to staff' }));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('region', CONFIRMATION_REGION)).toBeNull());
    expect(setCalls()).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('shows the server’s refusal verbatim, in place, focuses it, and keeps the surface open for another try', async () => {
    const message = 'At least one operator must keep access.';
    await renderPage({ set: serverError(409, 'last-operator', message) });
    fireEvent.click(within(rowFor('ops@example.org')).getByRole('button', { name: 'Remove access for ops@example.org' }));
    const surface = screen.getByRole('region', { name: 'Remove access for ops@example.org' });
    const confirm = within(surface).getByRole('button', { name: 'Remove access' });
    confirm.focus();
    expect(document.activeElement).toBe(confirm);
    fireEvent.click(confirm);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(message);
    expect(screen.getByRole('region', { name: 'Remove access for ops@example.org' })).toBeInTheDocument();
    // The refusal is where the keyboard is — exactly its container, not the
    // body the disabled confirm button dropped it to.
    await waitFor(() => expect(document.activeElement).toBe(alert.parentElement));
    expect(alert.parentElement.tagName).toBe('DIV');
    expect(showToastMock).toHaveBeenCalledWith(message, { tone: 'error', announce: false });
  });

  it('marks the confirm control busy while the change is in flight', async () => {
    await renderPage({ set: null });
    fireEvent.click(rowFor('desk@example.org').querySelector('button'));
    const surface = screen.getByRole('region', { name: 'Change desk@example.org to operator' });
    fireEvent.click(within(surface).getByRole('button', { name: 'Change to operator' }));
    const busyButton = await within(surface).findByRole('button', { name: 'Saving the access change…' });
    expect(busyButton).toHaveAttribute('aria-busy', 'true');
    // Busy, not disabled: the control keeps the keyboard and refuses the press.
    expect(busyButton).toHaveAttribute('aria-disabled', 'true');
    expect(busyButton).not.toBeDisabled();
    const calls = callMock.mock.calls.length;
    fireEvent.click(busyButton);
    expect(callMock.mock.calls.length).toBe(calls);
  });

  it('says so when a change changed nothing', async () => {
    await renderPage({ set: { ok: true, changed: false, tier: 'operator', previousTier: 'operator' } });
    // desk is staff here, so asking for operator is a change the server may
    // still report as already so (a race with another operator).
    fireEvent.click(rowFor('desk@example.org').querySelector('button'));
    const surface = screen.getByRole('region', { name: 'Change desk@example.org to operator' });
    fireEvent.click(within(surface).getByRole('button', { name: 'Change to operator' }));
    expect(await screen.findByText('desk@example.org already had this access.')).toBeInTheDocument();
  });

  it('a failed first load is an error state with one retry — not an empty list, not a count', async () => {
    callMock.mockImplementation(() => Promise.reject(serverError(500, 'internal', 'down')));
    render(<AdminAccess />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The access list could not be loaded');
    expect(screen.queryByText('No admin accounts')).toBeNull();
    expect(screen.queryByText(/accounts?, \d+ operator/)).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.querySelector('.admin-job-line__status .tabular-nums')).toBeNull();

    // A grant is still possible; its confirmation claims nothing about a
    // standing the page does not know, and its sentence is a sentence.
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'new@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    const surface = screen.getByRole('region', { name: 'Set staff access for new@example.org' });
    expect(surface.textContent).not.toMatch(/loses|gains/);
    expect(surface.textContent).toContain(`new@example.org will have staff access to the admin panel at once and can run ${tierScope().staff}.`);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // One retry action, and it loads the list.
    serve();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Admin accounts and their roles' })).toBeInTheDocument();
    expect(screen.getByText('3 accounts, 2 operators')).toBeInTheDocument();
  });

  it('keeps “Try again” mounted and focused while a retry is in flight and after a second failure', async () => {
    // The first load fails at once; the retry is held open until the test
    // has looked at the page mid-flight, then fails too.
    let failures = 0;
    let failRetry;
    callMock.mockImplementation((name) => {
      if (name !== 'listAdminAccess') return Promise.resolve({});
      failures += 1;
      if (failures === 1) return Promise.reject(serverError(500, 'internal', 'down 1'));
      return new Promise((_, reject) => {
        failRetry = reject;
      });
    });
    render(<AdminAccess />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    // In flight: the SAME control, busy, still where the keyboard is.
    const busy = await screen.findByRole('button', { name: 'Loading the access list…' });
    expect(busy).toBe(retry);
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(document.activeElement).toBe(retry);
    expect(screen.getByRole('alert').textContent).toContain('The access list could not be loaded. Try again.');
    // Second failure: the block stays, the button is back, focus never left.
    await act(async () => {
      failRetry(serverError(500, 'internal', 'down 2'));
    });
    expect(screen.getByRole('button', { name: 'Try again' })).toBe(retry);
    expect(retry).not.toHaveAttribute('aria-busy');
    expect(screen.getByRole('alert').textContent).toContain('The access list could not be loaded. Try again.');
    expect(document.activeElement).toBe(retry);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('offers a fresh read beside a retry still waiting at ten seconds, and only the newest read lands', async () => {
    vi.useFakeTimers();
    try {
      const answers = [];
      callMock.mockImplementation((name) => {
        if (name !== 'listAdminAccess') return Promise.resolve({});
        if (answers.length === 0) {
          answers.push(null);
          return Promise.reject(serverError(500, 'internal', 'down'));
        }
        return new Promise((resolve) => answers.push(resolve));
      });
      const reads = () => callMock.mock.calls.filter(([name]) => name === 'listAdminAccess').length;
      render(<AdminAccess />);
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(reads()).toBe(2);
      act(() => vi.advanceTimersByTime(9999));
      expect(screen.getByRole('button', { name: 'Loading the access list…' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByRole('button', { name: 'Still loading…' })).toHaveAttribute('aria-busy', 'true');

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(reads()).toBe(3);
      await act(async () => answers[2](LIST));
      expect(screen.getByRole('table', { name: 'Admin accounts and their roles' })).toBeInTheDocument();
      expect(rowFor('desk@example.org')).toBeTruthy();

      // The read that never answered in time lands last and changes nothing.
      await act(async () => answers[1]({ accounts: [], callerEmail: 'ops@example.org' }));
      expect(rowFor('desk@example.org')).toBeTruthy();
      expect(reads()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the first list to answer at once, even while a newer read is still out', async () => {
    vi.useFakeTimers();
    try {
      const answers = [];
      callMock.mockImplementation((name) => {
        if (name !== 'listAdminAccess') return Promise.resolve({});
        if (answers.length === 0) {
          answers.push(null);
          return Promise.reject(serverError(500, 'internal', 'down'));
        }
        return new Promise((resolve) => answers.push(resolve));
      });
      render(<AdminAccess />);
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      act(() => vi.advanceTimersByTime(10000));
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      // The older retry answers first: its list shows without waiting.
      await act(async () => answers[1](LIST));
      expect(rowFor('desk@example.org')).toBeTruthy();
      // The newer read still lands after it.
      const later = { ...LIST, accounts: [...LIST.accounts, { email: 'new@example.org', tier: 'staff' }] };
      await act(async () => answers[2](later));
      expect(rowFor('new@example.org')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a newer failed read when an older list answers after it', async () => {
    vi.useFakeTimers();
    try {
      const answers = [];
      callMock.mockImplementation((name) => {
        if (name !== 'listAdminAccess') return Promise.resolve({});
        if (answers.length === 0) {
          answers.push(null);
          return Promise.reject(serverError(500, 'internal', 'down'));
        }
        return new Promise((resolve, reject) => answers.push({ resolve, reject }));
      });
      render(<AdminAccess />);
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      act(() => vi.advanceTimersByTime(10000));
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await act(async () => answers[2].reject(serverError(500, 'internal', 'down again')));
      await act(async () => answers[1].resolve(LIST));
      expect(screen.queryByRole('table')).toBeNull();
      expect(screen.getByRole('alert').textContent).toContain('The access list could not be loaded. Try again.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a list load that lands while a confirmation is open does not pull focus back onto the surface', async () => {
    callMock.mockImplementation((name) => (name === 'listAdminAccess'
      ? Promise.reject(serverError(500, 'internal', 'down'))
      : Promise.resolve({})));
    render(<AdminAccess />);
    await screen.findByRole('button', { name: 'Try again' });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'new@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    const surface = screen.getByRole('region', { name: 'Set staff access for new@example.org' });
    expect(document.activeElement).toBe(surface);
    const cancel = within(surface).getByRole('button', { name: 'Cancel' });
    cancel.focus();

    serve();
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    const table = await screen.findByRole('table', { name: 'Admin accounts and their roles' });
    // The surface is still open; the keyboard went to what was asked for.
    expect(screen.getByRole('region', { name: 'Set staff access for new@example.org' })).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).not.toBe(surface));
    expect(document.activeElement).toBe(table.closest('[tabindex]') ?? table);
  });

  it('a failed LATER reload keeps the list and shows no notice', async () => {
    await renderPage();
    callMock.mockImplementation((name) => (name === 'listAdminAccess'
      ? Promise.reject(serverError(500, 'internal', 'down'))
      : Promise.resolve({ ok: true, changed: true })));
    fireEvent.click(rowFor('desk@example.org').querySelector('button'));
    const surface = screen.getByRole('region', { name: 'Change desk@example.org to operator' });
    fireEvent.click(within(surface).getByRole('button', { name: 'Change to operator' }));
    await waitFor(() => expect(callMock.mock.calls.filter(([name]) => name === 'listAdminAccess').length).toBeGreaterThan(1));
    expect(screen.queryByText(/could not refresh the access list/)).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Admin accounts and their roles' })).toBeInTheDocument();
  });

  it('describes every change and every result in one vocabulary', () => {
    expect(describeChange({ email: 'a@example.org', tier: 'staff', previousTier: null }).confirmLabel).toBe('Grant staff access');
    expect(describeChange({ email: 'a@example.org', tier: 'operator', previousTier: null }).confirmLabel).toBe('Grant operator access');
    expect(describeChange({ email: 'a@example.org', tier: 'operator', previousTier: 'staff' }).confirmLabel).toBe('Change to operator');
    expect(describeChange({ email: 'a@example.org', tier: 'staff', previousTier: 'operator' }).confirmLabel).toBe('Change to staff');
    expect(describeChange({ email: 'a@example.org', tier: 'staff', previousTier: undefined })).toMatchObject({
      title: 'Set staff access for a@example.org',
      confirmLabel: 'Set staff access',
      destructive: false,
    });
    // No colon runs into a lowercase sentence (docs/COPY_STYLE.md).
    for (const tier of ['staff', 'operator']) {
      const words = describeChange({ email: 'a@example.org', tier, previousTier: undefined });
      expect(words.consequence).not.toMatch(/at once: [a-z]/);
      expect(words.consequence).toMatch(/at once and can (run|open)/);
    }
    expect(describeChange({ email: 'a@example.org', tier: 'none', previousTier: 'staff' })).toMatchObject({
      confirmLabel: 'Remove access',
      destructive: true,
    });
    for (const change of [
      { tier: 'staff', previousTier: null },
      { tier: 'operator', previousTier: 'staff' },
      { tier: 'staff', previousTier: 'operator' },
    ]) {
      const words = describeChange({ email: 'a@example.org', ...change });
      expect(words.consequence.includes(tierScope().staff) || words.consequence.includes(tierScope().operatorOnly)).toBe(true);
    }
    // Door access (issue 2700) says what the person can do, and what they lose.
    expect(describeChange({ email: 'a@example.org', tier: 'door', previousTier: null }).consequence)
      .toBe('a@example.org can only find people and check them in on the Door check-in page. Access has no end time. Remove it after the event.');
    expect(describeChange({ email: 'a@example.org', tier: 'door', previousTier: 'staff' }).consequence).toMatch(/^a@example\.org loses every other admin page/);
    expect(describeChange({ email: 'a@example.org', tier: 'staff', previousTier: 'door' }).consequence).not.toMatch(/loses/);
    expect(describeResult({ email: 'a@example.org', tier: 'door', previousTier: null })).toBe('Door access granted to a@example.org.');
    expect(describeResult({ email: 'a@example.org', tier: 'door', previousTier: 'staff' })).toBe('a@example.org now has door access only.');
    // View-only access (issue 2870).
    const viewOnly = 'a@example.org can open every admin page and cannot change anything.';
    for (const previousTier of [undefined, null, 'staff', 'operator', 'door']) {
      expect(describeChange({ email: 'a@example.org', tier: 'view', previousTier }).consequence).toBe(viewOnly);
    }
    expect(describeChange({ email: 'a@example.org', tier: 'staff', previousTier: 'view' }).consequence).not.toMatch(/keeps/);
    expect(describeResult({ email: 'a@example.org', tier: 'view', previousTier: null })).toBe('View-only access granted to a@example.org.');
    expect(describeResult({ email: 'a@example.org', tier: 'view', previousTier: 'staff' })).toBe('a@example.org is now view only.');
    expect(describeResult({ email: 'a@example.org', tier: 'view', previousTier: 'view' })).toBe('a@example.org keeps view-only access with no end time.');
    expect(describeResult({ email: 'a@example.org', tier: null, previousTier: 'staff' })).toBe('Access removed for a@example.org.');
    expect(describeResult({ email: 'a@example.org', tier: 'operator', previousTier: null })).toBe('Operator access granted to a@example.org.');
    expect(describeResult({ email: 'a@example.org', tier: 'staff', previousTier: 'operator' })).toBe('a@example.org is now staff.');
  });
});

describe('view-only access', () => {
  const VIEWERS = {
    ...LIST,
    accounts: [
      ...LIST.accounts,
      { email: 'looks@example.org', tier: 'view' },
      { email: 'until@example.org', tier: 'view', expiresAt: '2026-10-27T17:00:00.000Z', expiryState: 'active' },
    ],
  };

  it('lists each viewer with the role and a stored end time, and changes or removes one', async () => {
    await renderPage({ list: VIEWERS, set: { ok: true, changed: true, tier: 'staff', previousTier: 'view' } });
    expect(rowFor('looks@example.org')).toHaveTextContent('View only');
    expect(rowFor('until@example.org')).toHaveTextContent('Access ends Oct 27, 2026');
    fireEvent.click(screen.getByRole('button', { name: 'Remove access for looks@example.org' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Change to staff: looks@example.org' }));
    fireEvent.click(screen.getByRole('button', { name: 'Change to staff' }));
    await waitFor(() => expect(setCalls()).toEqual([
      ['setAdminAccess', { email: 'looks@example.org', tier: 'staff', expected: { tier: 'view', expiresAt: null } }],
    ]));
    expect(await screen.findByText('looks@example.org is now staff.')).toBeInTheDocument();
  });

  it('gives the right after a question that says what the person can do, and offers no end time', async () => {
    await renderPage({ set: { ok: true, changed: true, tier: 'view', previousTier: null } });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'New@Example.org' } });
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'view' } });
    expect(screen.queryByLabelText('Access ends (optional) Date')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    const surface = screen.getByRole('region', { name: 'Give view-only access to new@example.org' });
    expect(surface).toHaveTextContent('new@example.org can open every admin page and cannot change anything.');
    fireEvent.click(within(surface).getByRole('button', { name: 'Give view-only access' }));
    await waitFor(() => expect(setCalls()).toEqual([
      ['setAdminAccess', { email: 'new@example.org', tier: 'view', expected: { tier: null, expiresAt: null } }],
    ]));
  });
});

// Expiring staff access (issue #331). The server decides whether a grant
// has ended (expiryState), by its own clock; the page states it in words.
describe('staff access with an end time', () => {
  const ENDS = '2026-10-27T17:00:00.000Z';
  const TEMP_LIST = {
    accounts: [
      { email: 'ops@example.org', tier: 'operator' },
      { email: 'bad@example.org', tier: 'staff', expiresAt: null, expiryState: 'invalid' },
      { email: 'demo@example.org', tier: 'staff', expiresAt: ENDS, expiryState: 'active' },
      { email: 'desk@example.org', tier: 'staff' },
      { email: 'ended@example.org', tier: 'staff', expiresAt: '2026-10-01T12:00:00.000Z', expiryState: 'expired' },
    ],
    callerEmail: 'ops@example.org',
  };

  const endDate = () => screen.getByLabelText('Access ends (optional) Date');
  const endTime = () => screen.getByLabelText('Access ends (optional) Time');
  /** Type an instant into the end-time field as the event's clock shows it. */
  function enterEnd(isoString) {
    const { date, time } = splitEventDateTime(isoString, EVENT_ZONE);
    fireEvent.change(endDate(), { target: { value: date } });
    fireEvent.change(endTime(), { target: { value: time } });
  }

  it('shows each end time under the role, and says in words when a grant has ended or cannot be read', async () => {
    await renderPage({ list: TEMP_LIST });
    expect(rowFor('demo@example.org').textContent).toContain(`Access ends ${formatEndTime(ENDS, EVENT_ZONE)}`);
    expect(rowFor('ended@example.org').textContent).toContain('Ended');
    expect(rowFor('ended@example.org')).toHaveTextContent('Access ended Oct 1, 2026, 5:00 AM PDT. No access now.');
    expect(rowFor('bad@example.org').textContent).toContain('The end time cannot be read. No access now.');
    expect(rowFor('bad@example.org').textContent).toContain('No access');
    expect(rowFor('demo@example.org').textContent).not.toContain('Ended');
    // A permanent grant says nothing about an end (the account cell holds the role).
    expect(within(rowFor('desk@example.org')).getAllByRole('cell')[0]).not.toHaveTextContent(/end/i);
  });

  it('offers an end time for staff only, and sends it as an ISO instant after a confirmation that names it', async () => {
    await renderPage();
    expect(endDate()).toHaveAttribute('type', 'date');
    expect(endTime()).toHaveAttribute('type', 'time');
    expect(screen.getByText(/^Event time zone: .*America\/Los_Angeles/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'operator' } });
    expect(screen.queryByLabelText('Access ends (optional)')).toBeNull();
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'staff' } });

    const ends = new Date(Date.now() + 3 * 24 * 3_600_000);
    ends.setSeconds(0, 0);
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'demo@example.org' } });
    enterEnd(ends.toISOString());
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));

    const surface = screen.getByRole('region', { name: 'Grant staff access to demo@example.org until ' + formatEndTime(ends.toISOString(), EVENT_ZONE) });
    // The scope, the end, and that the end does not make the account read-only.
    expect(surface.textContent).toContain(`run ${tierScope().staff}`);
    expect(surface.textContent).toContain(`Access ends ${formatEndTime(ends.toISOString(), EVENT_ZONE)}.`);
    expect(surface.textContent).toContain('Until then, staff can edit and publish content. ');

    fireEvent.click(within(surface).getByRole('button', { name: 'Grant staff access' }));
    await waitFor(() => {
      expect(callMock).toHaveBeenCalledWith('setAdminAccess', { email: 'demo@example.org', tier: 'staff', expected: { tier: null, expiresAt: null }, expiresAt: ends.toISOString() });
    });
  });

  it('refuses an end time that is not later than now, or more than 90 days away, before asking anything', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'demo@example.org' } });
    enterEnd(new Date(Date.now() - 3_600_000).toISOString());
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    expect(endTime()).toHaveAccessibleDescription(expect.stringContaining('Pick a time later than now.'));
    expect(endTime()).toHaveAttribute('aria-invalid', 'true');

    enterEnd(new Date(Date.now() + 91 * 24 * 3_600_000).toISOString());
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    expect(endTime()).toHaveAccessibleDescription(expect.stringContaining('Pick a time at most 90 days from now.'));
    expect(screen.queryByRole('region', CONFIRMATION_REGION)).toBeNull();
    expect(setCalls()).toHaveLength(0);
  });

  it('reads the end time on the event clock, not the browser clock', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-20T12:00:00Z') });
    try {
      await renderPage();
      fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'demo@example.org' } });
      fireEvent.change(endDate(), { target: { value: '2026-10-23' } });
      fireEvent.change(endTime(), { target: { value: '09:00' } });
      fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
      const surface = screen.getByRole('region', CONFIRMATION_REGION);
      fireEvent.click(within(surface).getByRole('button', { name: 'Grant staff access' }));
      // 9:00 AM Pacific Daylight Time is 16:00 UTC, whatever zone the browser is in.
      await waitFor(() => {
        expect(callMock).toHaveBeenCalledWith('setAdminAccess', { email: 'demo@example.org', tier: 'staff', expected: { tier: null, expiresAt: null }, expiresAt: '2026-10-23T16:00:00.000Z' });
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a date with no time before asking anything', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'demo@example.org' } });
    fireEvent.change(endDate(), { target: { value: '2026-10-23' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    expect(endTime()).toHaveAccessibleDescription(expect.stringContaining('Enter a time.'));
    expect(screen.queryByRole('region', CONFIRMATION_REGION)).toBeNull();
    expect(setCalls()).toHaveLength(0);
  });

  it('lists a bad address and a bad end time in one alert (issue 2616)', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'not-an-address' } });
    enterEnd(new Date(Date.now() - 3_600_000).toISOString());
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    const summary = screen.getByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(summary).toHaveTextContent('Fix 2 things before granting access.');
    fireEvent.click(within(summary).getByRole('button', { name: 'Pick a time later than now.' }));
    expect(endTime()).toHaveFocus();
    expect(setCalls()).toHaveLength(0);
  });

  it('marks the end time for the server\'s refusal of an end that passed while the question was open (issue 2616)', async () => {
    // access.cjs readExpiresAt's words, parsed as the real AdminApiError does.
    const { fieldErrorsOf } = await vi.importActual('../adminApi.js');
    const refusal = serverError(400, 'bad-request', 'expiresAt: must be later than now.');
    refusal.fieldErrors = fieldErrorsOf(refusal.message);
    await renderPage({ set: refusal });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'new.desk@example.org' } });
    enterEnd(new Date(Date.now() + 3_600_000).toISOString());
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    fireEvent.click(within(screen.getByRole('region', CONFIRMATION_REGION)).getByRole('button', { name: /^Grant staff access/ }));
    const summary = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByRole('region', { name: /Grant staff access to/ })).toBeNull();
    await waitFor(() => expect(summary).toHaveFocus());
    expect(endTime()).toHaveAccessibleDescription(expect.stringContaining('Must be later than now.'));
    fireEvent.click(within(summary).getByRole('button', { name: 'Must be later than now.' }));
    expect(endTime()).toHaveFocus();
  });

  it('says a refused end time in the question when the form no longer shows it (issue 2616)', async () => {
    const { fieldErrorsOf } = await vi.importActual('../adminApi.js');
    const refusal = serverError(400, 'bad-request', 'expiresAt: must be later than now.');
    refusal.fieldErrors = fieldErrorsOf(refusal.message);
    await renderPage({ set: refusal });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'new.desk@example.org' } });
    enterEnd(new Date(Date.now() + 3_600_000).toISOString());
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    // The role changes while the question is open, so the end time is hidden.
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'operator' } });
    fireEvent.click(within(screen.getByRole('region', CONFIRMATION_REGION)).getByRole('button', { name: /^Grant staff access/ }));
    expect(await screen.findByText('Access could not be changed. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('region', CONFIRMATION_REGION)).toBeInTheDocument();
  });

  it('a new end time for an account that is already staff is a change, stated as one', async () => {
    await renderPage({ list: TEMP_LIST });
    const ends = new Date(Date.now() + 5 * 24 * 3_600_000);
    ends.setSeconds(0, 0);
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'desk@example.org' } });
    enterEnd(ends.toISOString());
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    const surface = screen.getByRole('region', { name: 'Change when access ends for desk@example.org' });
    expect(surface.textContent).toContain(`desk@example.org keeps staff access until ${formatEndTime(ends.toISOString(), EVENT_ZONE)}, then loses it.`);
  });

  it('staff with no end time, for an account with one, makes the grant permanent, and says so', async () => {
    await renderPage({ list: TEMP_LIST });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'demo@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    const surface = screen.getByRole('region', { name: 'Change when access ends for demo@example.org' });
    expect(surface.textContent).toContain('demo@example.org keeps staff access with no end time.');
    fireEvent.click(within(surface).getByRole('button', { name: 'Remove the end time' }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('setAdminAccess', { email: 'demo@example.org', tier: 'staff', expected: { tier: 'staff', expiresAt: ENDS } }));
  });

  it('the same tier and the same end time again is said in place and asks nothing', async () => {
    // ENDS is a fixed instant; hold the clock before it so the end time stays in the future.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-20T12:00:00Z') });
    try {
      await renderPage({ list: TEMP_LIST });
      fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'demo@example.org' } });
      enterEnd(ENDS);
      fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
      expect(screen.getByText(`demo@example.org already has staff access until ${formatEndTime(ENDS, EVENT_ZONE)}.`)).toBeInTheDocument();
      expect(screen.queryByRole('region', CONFIRMATION_REGION)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('making a temporary staff account an operator says the end time goes', async () => {
    await renderPage({ list: TEMP_LIST });
    fireEvent.click(rowFor('demo@example.org').querySelector('button'));
    const surface = screen.getByRole('region', { name: 'Change demo@example.org to operator' });
    expect(surface.textContent).toContain('Operator access has no end time, so the end time is removed.');
  });

  it('reports a grant with an end time in the result line', () => {
    expect(describeResult({ email: 'a@example.org', tier: 'staff', previousTier: null, expiresAt: ENDS }))
      .toBe(`Staff access granted to a@example.org until ${formatEndTime(ENDS)}.`);
    expect(describeResult({ email: 'a@example.org', tier: 'staff', previousTier: 'staff', expiresAt: ENDS }))
      .toBe(`a@example.org keeps staff access until ${formatEndTime(ENDS)}.`);
    expect(describeResult({ email: 'a@example.org', tier: 'staff', previousTier: 'staff', expiresAt: null }))
      .toBe('a@example.org keeps staff access with no end time.');
  });

  it('formats an end time with its time zone, and says so when there is none', () => {
    expect(formatEndTime(ENDS)).toMatch(/2026/);
    expect(formatEndTime(ENDS)).toMatch(/[A-Z]{2,}|GMT|UTC/);
    expect(formatEndTime('not a time')).toBe('an unreadable time');
  });
});

describe('an ended grant the sweep removed', () => {
  it('is simply gone from the table on the next load', async () => {
    const ended = { email: 'ended@example.org', tier: 'staff', expiresAt: '2026-10-01T12:00:00.000Z', expiryState: 'expired' };
    await renderPage({
      lists: [
        { accounts: [{ email: 'ops@example.org', tier: 'operator' }, ended], callerEmail: 'ops@example.org' },
        { accounts: [{ email: 'ops@example.org', tier: 'operator' }], callerEmail: 'ops@example.org' },
      ],
    });
    expect(rowFor('ended@example.org').textContent).toContain('Ended');
    // Any reload (here, after a change to another account) shows the list
    // the server now holds.
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'new@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Grant staff access to new@example.org' })).getByRole('button', { name: 'Grant staff access' }));
    await waitFor(() => expect(screen.queryByText('ended@example.org')).toBeNull());
    expect(screen.getByText('1 account, 1 operator')).toBeInTheDocument();
  });
});

// Codex review on #541: an open page must show "Ended" when an end time
// passes, without a manual reload. The page reloads the list from the
// server just after the nearest active end time.
describe('an end time passing while the page is open', () => {
  const MAX_DELAY = 2_147_483_647;
  const at = (ms) => new Date(ms).toISOString();

  it('reloads the list just after the nearest end time, so the row shows Ended', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const ends = Date.now() + 10 * 60_000;
      const later = Date.now() + 60 * 60_000;
      const ops = { email: 'ops@example.org', tier: 'operator' };
      await renderPage({
        lists: [
          { accounts: [ops, { email: 'demo@example.org', tier: 'staff', expiresAt: at(ends), expiryState: 'active' }, { email: 'later@example.org', tier: 'staff', expiresAt: at(later), expiryState: 'active' }], callerEmail: 'ops@example.org' },
          { accounts: [ops, { email: 'demo@example.org', tier: 'staff', expiresAt: at(ends), expiryState: 'expired' }, { email: 'later@example.org', tier: 'staff', expiresAt: at(later), expiryState: 'active' }], callerEmail: 'ops@example.org' },
        ],
      });
      expect(rowFor('demo@example.org').textContent).not.toContain('Ended');
      expect(listCalls()).toHaveLength(1);
      // A second before the end: nothing yet.
      await act(async () => { vi.advanceTimersByTime(ends - Date.now() - 1000); });
      expect(listCalls()).toHaveLength(1);
      await act(async () => { vi.advanceTimersByTime(5000); });
      await waitFor(() => expect(listCalls()).toHaveLength(2));
      await waitFor(() => expect(rowFor('demo@example.org').textContent).toContain('Ended'));
      expect(rowFor('later@example.org').textContent).not.toContain('Ended');
    } finally {
      vi.useRealTimers();
    }
  });

  it('never asks setTimeout for more than its maximum delay, and stops when the page goes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const spy = vi.spyOn(window, 'setTimeout');
    try {
      const far = Date.now() + 60 * 24 * 3_600_000;
      const { unmount } = await renderPage({
        list: { accounts: [{ email: 'ops@example.org', tier: 'operator' }, { email: 'demo@example.org', tier: 'staff', expiresAt: at(far), expiryState: 'active' }], callerEmail: 'ops@example.org' },
      });
      const delays = spy.mock.calls.map(([, delay]) => delay).filter((delay) => typeof delay === 'number');
      expect(Math.max(...delays)).toBeLessThanOrEqual(MAX_DELAY);
      expect(delays).toContain(MAX_DELAY);
      unmount();
      const before = listCalls().length;
      await act(async () => { vi.advanceTimersByTime(MAX_DELAY + 1000); });
      expect(listCalls()).toHaveLength(before);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('sets no timer when no grant has an active end time', async () => {
    const spy = vi.spyOn(window, 'setTimeout');
    try {
      await renderPage();
      const long = spy.mock.calls.filter(([, delay]) => typeof delay === 'number' && delay > 60_000);
      expect(long).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('nextEndReloadDelay', () => {
  it('picks the nearest active end time plus a second, caps at the timer maximum, and backs off when the server lags', () => {
    const now = Date.parse('2026-10-20T12:00:00Z');
    const row = (offsetMs, expiryState = 'active') => ({ tier: 'staff', expiresAt: new Date(now + offsetMs).toISOString(), expiryState });
    expect(nextEndReloadDelay(null, now)).toBeNull();
    expect(nextEndReloadDelay([{ tier: 'operator' }, row(-5000, 'expired'), { tier: 'staff', expiresAt: null, expiryState: 'invalid' }], now)).toBeNull();
    expect(nextEndReloadDelay([row(60_000), row(5000)], now)).toBe(6000);
    expect(nextEndReloadDelay([row(80 * 24 * 3_600_000)], now)).toBe(2_147_483_647);
    expect(nextEndReloadDelay([row(-1000)], now)).toBe(30_000);
  });
});

describe('access sign-in instructions', () => {
  it.each([
    [serverError(500, 'internal', 'The access change could not be saved.'), 'Access could not be changed. Try again.'],
    [serverError(0, 'network', 'response lost'), 'The response could not be confirmed. Access may already be saved. Refresh the list before trying again.'],
    [serverError(502, 'unknown', 'proxy response'), 'The response could not be confirmed. Access may already be saved. Refresh the list before trying again.'],
  ])('distinguishes an explicit save refusal from an unknown response (%s)', async (error, message) => {
    await renderPage({ set: error });
    fireEvent.click(rowFor('desk@example.org').querySelector('button'));
    fireEvent.click(within(screen.getByRole('region', { name: 'Change desk@example.org to operator' })).getByRole('button', { name: 'Change to operator' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Change desk@example.org to operator' })).toBeInTheDocument();
  });

  it.each([
    ['accepted', 'The email provider accepted the sign-in instructions. This does not confirm delivery.'],
    ['failed', 'Sign-in instructions could not be sent.'],
    ['uncertain', 'Email acceptance is uncertain.'],
  ])('keeps the saved grant distinct from the %s email result', async (status, words) => {
    await renderPage({ set: { ok: true, changed: true, previousTier: null, tier: 'staff', emailResult: { status } } });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'new@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Grant staff access to new@example.org' })).getByRole('button', { name: 'Grant staff access' }));
    const notice = await screen.findByText((text) => text.startsWith('Staff access granted to new@example.org. Access saved.'));
    expect(notice.textContent).toContain(words);
    expect(showToastMock).toHaveBeenCalledWith(notice.textContent, status === 'accepted'
      ? { announce: false } : { tone: 'error', announce: false });
    expect(screen.getByLabelText('Email address')).toHaveValue('');
    expect(setCalls()).toHaveLength(1);
    expect(callMock.mock.calls.filter(([name]) => name === 'resendAdminAccessInstructions')).toHaveLength(0);
  });

  it('resends only after confirmation, keeps one id across a lost response and rapid retry, and restores focus', async () => {
    await renderPage();
    const trigger = within(rowFor('desk@example.org')).getByRole('button', { name: 'Send sign-in instructions to desk@example.org' });
    fireEvent.click(trigger);
    const surface = screen.getByRole('region', { name: 'Send sign-in instructions to desk@example.org' });
    expect(document.activeElement).toBe(surface);
    expect(surface.textContent).toContain('Check the Email log before sending again');
    const resendCalls = () => callMock.mock.calls.filter(([name]) => name === 'resendAdminAccessInstructions');
    expect(resendCalls()).toHaveLength(0);
    let rejectFirst;
    const first = new Promise((resolve, reject) => { rejectFirst = reject; });
    callMock.mockImplementation((name) => {
      if (name === 'listAdminAccess') return Promise.resolve(LIST);
      return resendCalls().length === 1 ? first : Promise.resolve({ ok: true, emailResult: { status: 'uncertain' } });
    });
    const confirm = within(surface).getByRole('button', { name: 'Send sign-in instructions' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(resendCalls()).toHaveLength(1);
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveAccessibleName('Sending sign-in instructions…');
    await act(async () => rejectFirst(new Error('response lost')));
    expect(await screen.findByText('Email acceptance could not be confirmed. Try again checks this attempt without sending a second copy.')).toBeInTheDocument();
    fireEvent.click(within(surface).getByRole('button', { name: 'Send sign-in instructions' }));
    await waitFor(() => expect(resendCalls()).toHaveLength(2));
    expect(resendCalls()[0][1]).toEqual(resendCalls()[1][1]);
    expect(resendCalls()[0][1]).toEqual({ email: 'desk@example.org', sendId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/) });
    expect(await screen.findByText(/Email acceptance is uncertain\. This attempt will not send another copy/)).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(setCalls()).toHaveLength(0);
  });

  it('offers resend for active existing accounts, hides it for ended/invalid grants, and states a server-side removal', async () => {
    const list = { ...LIST, accounts: [
      ...LIST.accounts,
      { email: 'ended@example.org', tier: 'staff', expiryState: 'expired', expiresAt: '2026-01-01T00:00:00Z' },
      { email: 'invalid@example.org', tier: 'staff', expiryState: 'invalid', expiresAt: null },
    ] };
    await renderPage({ list, set: serverError(409, 'inactive-access', 'removed meanwhile') });
    for (const email of ['ended@example.org', 'invalid@example.org']) {
      expect(within(rowFor(email)).queryByRole('button', { name: `Send sign-in instructions to ${email}` })).toBeNull();
    }
    fireEvent.click(within(rowFor('desk@example.org')).getByRole('button', { name: 'Send sign-in instructions to desk@example.org' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Send sign-in instructions to desk@example.org' })).getByRole('button', { name: 'Send sign-in instructions' }));
    expect(await screen.findByText('This account no longer has active access. No instructions were sent.')).toBeInTheDocument();
    expect(setCalls()).toHaveLength(0);
  });
});
