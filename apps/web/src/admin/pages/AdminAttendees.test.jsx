import { MemoryRouter } from 'react-router';
// AdminAttendees — the registration tab (issue #32). Mocks
// adminApi and adminSource directly, same convention as AdminFeedback.test.jsx.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let rowsCallback;
let rowsErrorCallback;
let blocksCallback;
let blocksErrorCallback;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    if (name === 'users') {
      rowsCallback = onNext;
      rowsErrorCallback = onError;
    }
    if (name === 'custom_badge_blocks') {
      blocksCallback = onNext;
      blocksErrorCallback = onError;
    }
    return () => {};
  },
}));
const callMock = vi.fn();
const registrationMock = vi.fn();
const call = (name, input) => name === 'getAttendeeRegistration' ? registrationMock(input) : callMock(name, input);
vi.mock('../adminApi.js', () => ({ useAdminApi: () => call }));

const showToastMock = vi.fn();
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: showToastMock }) }));

const saveTextFileMock = vi.fn();
vi.mock('../downloadFile.js', () => ({ saveTextFile: (...args) => saveTextFileMock(...args) }));

let features = {};
let eventConfig;
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ features, eventConfig }) }));
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ adminTier: 'staff' }) }));
// The lazy badge report panel has its own test (CustomBadgeReports.test.jsx).
vi.mock('../customBadgeReportSource.js', () => ({
  BADGE_REPORT_LIMIT: 50,
  loadCustomBadgeReports: async () => [],
}));

import AdminAttendees from './AdminAttendees.jsx';

beforeEach(() => {
  features = {};
  eventConfig = {};
  registrationMock.mockReset().mockResolvedValue({ names: {}, records: [], form: null });
});

async function pushRegistration(form, records, names = {}, unclaimed = []) {
  await act(async () => {});
  registrationMock.mockResolvedValueOnce({ form, records, names, unclaimed });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh registration' })));
}

async function pushRows(rows) {
  await act(async () => rowsCallback(rows));
}

// RecordList draws the rows twice in jsdom: as a table and as phone cards.
// Row queries read the table.
const table = () => within(screen.getByRole('table'));
const bodyRows = () => table().getAllByRole('row').slice(1);
const filterTab = (name) => within(screen.getByRole('group', { name: 'Show attendees' })).getByRole('button', { name });
const searchBox = () => screen.getByRole('searchbox', { name: 'Search attendees' });

const row = (overrides = {}) => ({
  id: 'uid-ada',
  displayName: 'Ada Lovelace',
  email: 'ada@example.com',
  registrationStatus: 'pending',
  approvalSource: null,
  ...overrides,
});

describe('AdminAttendees', () => {
  it('lists accounts with their registration status', async () => {
    const email = `${'long.synthetic.address.'.repeat(4)}reader@example.test`;
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ email }), row({ id: 'uid-bob', displayName: 'Bob Grace', email: 'bob@example.com', registrationStatus: 'approved', approvalSource: 'ticket' })]);

    const items = bodyRows().map((tr) => tr.textContent);
    expect(items[0]).toContain('Ada Lovelace');
    expect(items[0]).toContain('No ticket');
    expect(items[1]).toContain('Approved');
    expect(table().getByText(email)).toBeVisible();
    expect(callMock).not.toHaveBeenCalled();
  });

  it('asks before approving and keeps Undo when the row leaves the active filter', async () => {
    callMock.mockResolvedValueOnce({ ok: true, changed: true, registrationStatus: 'approved', approvalId: 'approval-1' });
    callMock.mockResolvedValueOnce({ ok: true, changed: true, registrationStatus: 'pending' });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);

    fireEvent.click(filterTab(/^No ticket/));
    fireEvent.click(table().getByRole('button', { name: 'Approve Ada Lovelace' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Approve Ada Lovelace?' }));
    expect(dialog.getByText(/sends a registration email/)).toBeVisible();
    expect(callMock).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(dialog.getByRole('button', { name: 'Confirm approval' })));
    expect(callMock).toHaveBeenCalledWith('approveUser', { uid: 'uid-ada', expected: { registrationStatus: 'pending', approvalSource: null } });
    await pushRows([row({ registrationStatus: 'approved', approvalSource: 'admin' })]);
    expect(screen.queryByRole('button', { name: 'Approve Ada Lovelace' })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Undo approval' })));
    expect(callMock).toHaveBeenLastCalledWith('undoApproval', { uid: 'uid-ada', approvalId: 'approval-1' });
    expect(screen.getByText('Restored Ada Lovelace’s earlier access.')).toBeVisible();
  });

  it('revokes an approved account through revokeUser', async () => {
    callMock.mockResolvedValueOnce({ ok: true, changed: true, registrationStatus: 'revoked' });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ registrationStatus: 'approved', approvalSource: 'admin' })]);

    // Moment 3: revoking access states what the person loses first.
    fireEvent.click(table().getByRole('button', { name: 'Revoke access' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke this person’s access' }));
    await act(async () => { await Promise.resolve(); });

    expect(callMock).toHaveBeenCalledWith('revokeUser', { uid: 'uid-ada', expected: { registrationStatus: 'approved', approvalSource: 'admin' } });
  });

  it('calls a new account a request where people register with an account, and staff decline it', async () => {
    eventConfig = { registration: { registerAt: 'site' } };
    render(<MemoryRouter initialEntries={['/admin/attendees?status=pending']}><AdminAttendees /></MemoryRouter>);
    await pushRows([
      row(),
      row({ id: 'uid-sam', displayName: 'Sam Speaker', speakerId: 'spk-1' }),
    ]);

    // The link from the Overview opens the tab, and a speaker is not a request.
    expect(filterTab(/^Waiting for approval/)).toHaveAttribute('aria-pressed', 'true');
    expect(bodyRows()).toHaveLength(1);
    expect(bodyRows()[0]).toHaveTextContent('Waiting for approval');

    callMock.mockResolvedValueOnce({ ok: true, changed: true, registrationStatus: 'revoked' });
    fireEvent.click(table().getByRole('button', { name: 'Decline' }));
    expect(screen.getByRole('table')).toHaveTextContent('The site does not email them');
    expect(callMock).not.toHaveBeenCalledWith('revokeUser', expect.anything());
    fireEvent.click(table().getByRole('button', { name: 'Decline this request' }));
    await act(async () => { await Promise.resolve(); });
    expect(callMock).toHaveBeenCalledWith('revokeUser', { uid: 'uid-ada', expected: { registrationStatus: 'pending', approvalSource: null } });
    expect(showToastMock).toHaveBeenCalledWith('The request from Ada Lovelace is declined.');

    await pushRows([
      row({ registrationStatus: 'revoked', revocationReason: 'declined' }),
      row({ id: 'uid-sam', displayName: 'Sam Speaker', speakerId: 'spk-1' }),
    ]);
    fireEvent.click(filterTab(/^All/));
    const words = bodyRows().map((item) => item.textContent);
    expect(words[0]).toContain('Declined');
    expect(words[1]).toContain('Speaker access');
    expect(table().queryByRole('button', { name: 'Decline' })).toBeNull();
    expect(table().getByRole('button', { name: 'Approve Ada Lovelace' })).toBeInTheDocument();
    expect(filterTab(/^Declined or revoked/)).toHaveTextContent('1');
  });

  it('offers only the actions the §3.4 table allows', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);

    // pending: approve only — there is no pending → revoked edge.
    await pushRows([row()]);
    expect(table().getByRole('button', { name: 'Approve Ada Lovelace' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revoke access' })).toBeNull();

    // pending removed speaker: keeps attendee access, so staff can revoke it.
    // The row says why there is access, also after the record is deleted.
    await pushRows([row({ removedSpeakerId: 'spk-1' })]);
    expect(table().getByRole('button', { name: 'Revoke access' })).toBeInTheDocument();
    expect(bodyRows()[0]).toHaveTextContent('Has access as a former speaker');
    await pushRows([row({ removedSpeakerId: 'spk-1', registrationStatus: 'revoked' })]);
    expect(bodyRows()[0]).not.toHaveTextContent('Has access as a former speaker');

    // admin-approved: revoke only — approving again would change nothing.
    await pushRows([row({ registrationStatus: 'approved', approvalSource: 'admin' })]);
    expect(screen.queryByRole('button', { name: 'Approve Ada Lovelace' })).toBeNull();
    expect(table().getByRole('button', { name: 'Revoke access' })).toBeInTheDocument();

    // ticket-approved: approve is still offered, because it re-pins the
    // grant to 'admin' so a later refund cannot reverse it; its label says so.
    await pushRows([row({ registrationStatus: 'approved', approvalSource: 'ticket' })]);
    expect(table().getByRole('button', { name: 'Keep after refund for Ada Lovelace' })).toHaveTextContent('Keep after refund');
    expect(table().getByRole('button', { name: 'Revoke access' })).toBeInTheDocument();

    // revoked: re-approval is the only way out.
    await pushRows([row({ registrationStatus: 'revoked' })]);
    expect(table().getByRole('button', { name: 'Approve Ada Lovelace' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revoke access' })).toBeNull();
  });

  it('says on the button that an approval opens the whole event where tickets have limits', async () => {
    registrationMock.mockResolvedValue({ ticketLimits: true, names: {}, records: [], form: null });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    for (const state of [{}, { registrationStatus: 'approved', approvalSource: 'ticket' }]) {
      await pushRows([row(state)]);
      expect(table().getByRole('button', { name: 'Approve whole event for Ada Lovelace' })).toHaveTextContent('Approve whole event');
    }
    expect(screen.getByText(/Your approval opens the whole event, not only the days and sessions of the person’s ticket\./)).toBeInTheDocument();
  });

  it('says the same on the button when it cannot tell whether tickets have limits', async () => {
    registrationMock.mockRejectedValue(new Error('unavailable'));
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({})]);
    await waitFor(() => expect(table().getByRole('button', { name: 'Approve whole event for Ada Lovelace' })).toBeInTheDocument());
  });

  it('lets an organizer keep a refunded account blocked before another purchase', async () => {
    callMock.mockResolvedValueOnce({ ok: true, changed: true, registrationStatus: 'revoked' });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ registrationStatus: 'revoked', revocationReason: 'entitlement_lost' })]);
    expect(table().getByText('Ticket access ended')).toBeInTheDocument();
    fireEvent.click(table().getByRole('button', { name: 'Revoke access' }));
    expect(screen.getByText(/A new ticket will not restore access/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke this person’s access' }));
    await act(async () => { await Promise.resolve(); });
    expect(callMock).toHaveBeenCalledWith('revokeUser', { uid: 'uid-ada', expected: { registrationStatus: 'revoked', approvalSource: null } });
  });

  it('flags a valid ticket for a revoked account and keeps its access revoked', async () => {
    registrationMock.mockResolvedValue({ names: {}, records: [], form: null, validTicketUids: ['uid-ada'] });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ registrationStatus: 'revoked', revocationReason: 'admin_revocation' })]);
    expect(table().getByText('Valid ticket needs an access decision')).toBeVisible();
    expect(table().getByText('Revoked')).toBeVisible();
  });

  it('leaves site-team accounts out of the list and its tab counts', async () => {
    // Issue #1850: an Owner's or an Editor's sign-in is not an attendee.
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row(), row({ id: 'uid-owner', displayName: '', email: 'owner@example.com', role: 'site_team' })]);

    expect(bodyRows()).toHaveLength(1);
    expect(table().queryByText('owner@example.com')).toBeNull();
    expect(filterTab(/^All/)).toHaveTextContent('1');
    expect(filterTab(/^No ticket/)).toHaveTextContent('1');
  });

  it('filters by status and searches by name or email', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([
      row(),
      row({ id: 'uid-bob', displayName: 'Bob Grace', email: 'bob@example.com', registrationStatus: 'approved' }),
    ]);

    fireEvent.click(filterTab(/^Approved/));
    expect(bodyRows()).toHaveLength(1);
    expect(table().getByText('Bob Grace')).toBeInTheDocument();

    fireEvent.click(filterTab(/^All/));
    fireEvent.change(searchBox(), { target: { value: 'ada@' } });
    expect(bodyRows()).toHaveLength(1);
    expect(table().getByText('Ada Lovelace')).toBeInTheDocument();
  });

  it('surfaces a rejected transition instead of pretending it worked', async () => {
    callMock.mockRejectedValueOnce(new Error('An account with registration status "pending" cannot be revoked.'));
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ registrationStatus: 'ticketed' })]);

    // Moment 3: revoking access states what the person loses first.
    fireEvent.click(table().getByRole('button', { name: 'Revoke access' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke this person’s access' }));
    await act(async () => { await Promise.resolve(); });

    expect(showToastMock).toHaveBeenCalledWith(
      'An account with registration status "pending" cannot be revoked.',
      { tone: 'error' },
    );
  });

  it('removes one custom badge through the admin endpoint and shows its pending state', async () => {
    let finish;
    callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ customBadges: ['News nerd'] })]);

    // The badges and their removal live in the record's side panel.
    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const panel = within(screen.getByRole('dialog', { name: 'Ada Lovelace' }));
    fireEvent.click(panel.getByRole('button', { name: 'Remove “News nerd”' }));
    fireEvent.click(panel.getByRole('button', { name: 'Remove “News nerd”' }));

    expect(callMock).toHaveBeenCalledWith('removeUserCustomBadge', {
      uid: 'uid-ada',
      badge: 'News nerd',
    });
    expect(panel.getByRole('button', { name: 'Removing the badge…' })).toBeDisabled();

    await act(async () => { finish({ ok: true }); });
    expect(showToastMock).toHaveBeenCalledWith('Custom badge removed.');
  });

  it('reports a custom badge removal error', async () => {
    callMock.mockRejectedValueOnce(new Error('The custom badge could not be removed.'));
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ customBadges: ['News nerd'] })]);

    // The badges and their removal live in the record's side panel.
    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const panel = within(screen.getByRole('dialog', { name: 'Ada Lovelace' }));
    fireEvent.click(panel.getByRole('button', { name: 'Remove “News nerd”' }));
    fireEvent.click(panel.getByRole('button', { name: 'Remove “News nerd”' }));
    await act(async () => { await Promise.resolve(); });

    expect(showToastMock).toHaveBeenCalledWith(
      'The custom badge could not be removed.',
      { tone: 'error' },
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The custom badge could not be removed.',
    );
  });

  it('shows an empty state when nothing matches', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([]);
    expect(screen.getByText('No attendees yet')).toBeInTheDocument();
  });
});

// Export (issue 184): the title band's one action, over the rows on screen.
describe('AdminAttendees approval email that failed', () => {
  beforeEach(() => { callMock.mockReset(); showToastMock.mockReset(); });
  const approved = (approvalEmail, overrides) => row({ registrationStatus: 'approved', approvalSource: 'admin', approvalEmail, ...overrides });

  it('says so when an approval is saved but its email does not go out', async () => {
    callMock.mockResolvedValueOnce({ ok: true, changed: true, registrationStatus: 'approved', emailed: false, emailProblem: 'refused', approvalId: 'approval-2' });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);
    fireEvent.click(table().getByRole('button', { name: 'Approve Ada Lovelace' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm approval' })));
    expect(screen.getByText('Ada Lovelace is approved, but the email that tells them did not go out. Use Send again in the list.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Undo approval' })).toBeVisible();
  });

  it('marks the person, and one press sends the email again', async () => {
    let answer;
    callMock.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([approved({ state: 'refused', round: 1 }), approved({ state: 'sent', round: 1 }, { id: 'uid-bob', displayName: 'Bob Grace', email: 'bob@example.com' })]);
    expect(table().getAllByText('Did not get the approval email')).toHaveLength(1);
    expect(screen.getByText(/^Approved, but may not know it: Ada Lovelace\./)).toBeInTheDocument();

    const send = table().getByRole('button', { name: 'Send again to ada@example.com' });
    fireEvent.click(send);
    fireEvent.click(send);
    await act(async () => answer({ outcome: 'sent' }));
    expect(callMock.mock.calls).toEqual([['resendApprovalEmail', { uid: 'uid-ada', seenRound: 1, confirmed: false }]]);
    const result = screen.getByText('The approval email to ada@example.com was sent.');
    expect(document.activeElement).toContainElement(result);

    await pushRows([approved({ state: 'sent', round: 2 })]);
    expect(screen.queryByText('Did not get the approval email')).toBeNull();
    expect(screen.queryByText(/^Approved, but may not know it/)).toBeNull();
  });

  it('asks first when the email may have arrived, and says nothing about a revoked person', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([approved({ state: 'unknown', round: 0 })]);
    fireEvent.click(table().getByRole('button', { name: 'Send again to ada@example.com' }));
    expect(table().getByText(/they can get it twice\.$/)).toHaveFocus();
    expect(callMock).not.toHaveBeenCalled();
    fireEvent.click(table().getByRole('button', { name: 'Do not send' }));

    await pushRows([approved({ state: 'refused', round: 0 }, { registrationStatus: 'revoked', approvalSource: null })]);
    expect(screen.queryByRole('button', { name: /^Send again/ })).toBeNull();
    expect(screen.queryByText('Did not get the approval email')).toBeNull();
  });
});

describe('AdminAttendees export', () => {
  const three = () => [
    row({ id: 'uid-cy', displayName: 'Cy Marsh', email: 'cy@example.com', registrationStatus: 'approved' }),
    row(),
    row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com', registrationStatus: 'approved' }),
  ];
  const exportButton = () => screen.getByRole('button', { name: /^Download \d+ attendees?$|^Downloading the list…$/ });

  it('renders once the list has loaded, and counts the rows on screen', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    // While the rows load, the control is there but natively disabled.
    expect(exportButton()).toBeDisabled();

    await pushRows(three());
    expect(exportButton()).toHaveAccessibleName('Download 3 attendees');
    expect(exportButton()).toBeEnabled();

    fireEvent.click(filterTab(/^Approved/));
    expect(exportButton()).toHaveAccessibleName('Download 2 attendees');

    fireEvent.change(searchBox(), { target: { value: 'bo@' } });
    expect(exportButton()).toHaveAccessibleName('Download 1 attendee');
  });

  it('is natively disabled at zero rows and says so', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([]);
    expect(exportButton()).toHaveAccessibleName('Download 0 attendees');
    expect(exportButton()).toBeDisabled();
  });

  it('sends the shown uids in screen order with the filter, and never the search text', async () => {
    callMock.mockClear();
    callMock.mockResolvedValueOnce({ filename: 'attendees-2026-09-23.csv', csv: 'x', rowCount: 2, skipped: 0 });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows(three());

    fireEvent.click(filterTab(/^Approved/));
    fireEvent.change(searchBox(), { target: { value: '  example  ' } });
    await act(async () => {});
    fireEvent.click(exportButton());
    await act(async () => { await Promise.resolve(); });

    expect(callMock).toHaveBeenCalledTimes(1);
    const [name, body] = callMock.mock.calls[0];
    expect(name).toBe('exportAttendees');
    // Sorted by name, as the page lists them.
    expect(body).toEqual({ uids: ['uid-bo', 'uid-cy'], ticketIds: [], filter: { status: 'approved', searched: true } });
    expect(JSON.stringify(body)).not.toContain('example');
  });

  it('reports a blank search as no search', async () => {
    callMock.mockClear();
    callMock.mockResolvedValueOnce({ filename: 'attendees-2026-09-23.csv', csv: 'x', rowCount: 3, skipped: 0 });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows(three());
    fireEvent.change(searchBox(), { target: { value: '   ' } });
    await act(async () => {});
    fireEvent.click(exportButton());
    await act(async () => { await Promise.resolve(); });
    expect(callMock.mock.calls[0][1].filter).toEqual({ status: 'all', searched: false });
  });

  it('is busy and disabled in flight, saves the file, and states the result in place', async () => {
    callMock.mockClear();
    saveTextFileMock.mockClear();
    let finish;
    callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows(three());

    fireEvent.click(exportButton());
    const busy = exportButton();
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    // A second press while the first is in flight writes no second row.
    fireEvent.click(busy);
    expect(callMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish({ filename: 'attendees-2026-09-23.csv', csv: '\uFEFF"Name"\r\n', rowCount: 3, skipped: 0 });
    });

    expect(saveTextFileMock).toHaveBeenCalledWith('attendees-2026-09-23.csv', '\uFEFF"Name"\r\n');
    // The list's own result sentence is a status too; the export's is the one
    // that names the file.
    const exportStatus = () => screen.getAllByRole('status').find((el) => el.textContent.startsWith('Exported'));
    expect(exportStatus()).toHaveTextContent(
      'Exported 3 attendees to attendees-2026-09-23.csv.',
    );
    expect(exportButton()).toHaveAccessibleName('Download 3 attendees');
    expect(exportButton()).toBeEnabled();
    expect(exportButton()).not.toHaveAttribute('aria-busy');

    // The result stays while the list moves under it.
    await pushRows(three().slice(0, 2));
    expect(exportStatus()).toHaveTextContent('Exported 3 attendees');
  });

  it('counts attendees, not rows, when the file has more rows than attendees', async () => {
    callMock.mockClear();
    callMock.mockResolvedValueOnce({ filename: 'attendees.csv', csv: 'x', rowCount: 4, skipped: 0 });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows(three());
    await act(async () => { fireEvent.click(exportButton()); });
    expect(screen.getAllByRole('status').find((el) => el.textContent.startsWith('Exported'))).toHaveTextContent(
      'Exported 3 attendees to attendees.csv. The file has 4 rows, because an attendee with more than one ticket has a row for each.',
    );
  });

  it('says the file may miss people when the list failed to refresh, until a server read', async () => {
    callMock.mockReset();
    callMock.mockResolvedValue({ filename: 'attendees.csv', csv: 'x', rowCount: 3, skipped: 0 });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows(three());
    act(() => rowsErrorCallback(new Error('unavailable')));
    // A cached redelivery clears the error but not the doubt.
    await pushRows(three());
    await act(async () => { fireEvent.click(exportButton()); });
    expect(screen.getByText(/may be missing people who registered since/)).toHaveTextContent(
      'Exported 3 attendees to attendees.csv. The attendee list could not refresh',
    );
    // A server delivery brings the list current, and the next file is complete.
    act(() => rowsCallback(three(), { fromCache: false, hasPendingWrites: false }));
    await act(async () => { fireEvent.click(exportButton()); });
    expect(screen.queryByText(/may be missing people/)).toBeNull();
    const exportStatus = screen.getAllByRole('status').find((el) => el.textContent.startsWith('Exported'));
    expect(exportStatus).toHaveTextContent('Exported 3 attendees to attendees.csv.');
  });

  it('shows a refusal in the server’s words and saves nothing', async () => {
    callMock.mockClear();
    saveTextFileMock.mockClear();
    callMock.mockRejectedValueOnce(new Error('uids: at most 10,000 attendees per export. Narrow the filter.'));
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows(three());

    fireEvent.click(exportButton());
    await act(async () => { await Promise.resolve(); });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'uids: at most 10,000 attendees per export. Narrow the filter.',
    );
    expect(saveTextFileMock).not.toHaveBeenCalled();
    expect(exportButton()).toBeEnabled();
  });
});

// The organizer record (issue 185): the panel under a row, and a delete's
// result stated at page level, where it outlives the row.
describe('AdminAttendees record and delete', () => {
  const INCOMPLETE = 'The account is out of the directory. Some of its data could not be cleared. Try again.';

  function incompleteError() {
    return Object.assign(new Error(INCOMPLETE), { code: 'delete-incomplete', status: 500 });
  }

  async function deleteFromPanel(name = 'Ada Lovelace') {
    fireEvent.click(table().getByRole('button', { name: new RegExp(`^${name}`) }));
    expect(screen.getByRole('region', { name: `Record for ${name}` })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this account' }));
    await act(async () => { await Promise.resolve(); });
  }

  it('counts photo consent given under different wording apart', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row(), row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' })]);
    await pushRegistration(
      { revision: 2, standard: { photoConsent: { enabled: true, label: 'May we film you?', help: 'For the livestream.' } }, custom: [] },
      [
        { id: 't-ada', uid: row().id, answers: { photoConsent: true }, questions: [{ id: 'photoConsent', name: 'Photo consent', label: 'May we photograph you?', help: 'For our website.' }] },
        { id: 't-bo', uid: 'uid-bo', answers: { photoConsent: false }, questions: [{ id: 'photoConsent', name: 'Photo consent', label: 'May we film you?', help: 'For the livestream.' }] },
        // Saved before snapshots: the words were not recorded (#1519).
        { id: 't-cy', uid: 'uid-cy', answers: { photoConsent: true } },
      ],
    );
    const summary = within(screen.getByRole('heading', { level: 2, name: 'Registration answers' }).closest('section'));
    const groups = within(summary.getByRole('list', { name: 'Photo consent by wording' }));
    expect(groups.getByText('Asked as “May we photograph you?”, help “For our website.”: yes 1, no 0.')).toBeInTheDocument();
    expect(groups.getByText('Asked as “May we film you?”, help “For the livestream.”: yes 0, no 1.')).toBeInTheDocument();
    expect(groups.getByText('Asked as: not recorded: yes 1, no 0.')).toBeInTheDocument();
    expect(summary.queryByText(/^Yes: /)).toBeNull();
  });

  it('names the earlier terms when every photo answer was given under them', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);
    await pushRegistration(
      { revision: 2, standard: { photoConsent: { enabled: true, label: 'May we film you?', help: 'For the livestream.' } }, custom: [] },
      [
        { id: 't-ada', uid: row().id, answers: { photoConsent: true }, questions: [{ id: 'photoConsent', name: 'Photo consent', label: 'May we photograph you?', help: 'For our website.' }] },
      ],
    );
    const summary = within(screen.getByRole('heading', { level: 2, name: 'Registration answers' }).closest('section'));
    expect(within(summary.getByRole('list', { name: 'Photo consent by wording' })).getByText('Asked as “May we photograph you?”, help “For our website.”: yes 1, no 0.')).toBeInTheDocument();
  });

  it('summarizes diet, access and photo answers, and shows each attendee their own answers', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row(), row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' })]);
    expect(screen.queryByRole('heading', { name: 'Registration answers' })).toBeNull();
    await pushRegistration(
      { revision: 1, standard: { dietary: { enabled: true }, accessNeeds: { enabled: true }, photoConsent: { enabled: true } }, custom: [] },
      [
        { id: 't-ada', uid: row().id, answers: { dietary: { choices: ['Vegan'], other: null }, accessNeeds: 'Step-free stage.', photoConsent: true }, questions: [{ id: 'photoConsent', name: 'Photo consent' }] },
        { id: 't-bo', uid: 'uid-bo', answers: { dietary: { choices: ['Vegan', 'Other'], other: 'Low sodium' }, photoConsent: false }, questions: [{ id: 'photoConsent', name: 'Photo consent' }] },
        // Refunded: kept on record, left out of the counts.
        { id: 't-cy', uid: 'uid-cy', ticketStatus: 'refunded', answers: { dietary: { choices: ['Vegan'], other: null }, photoConsent: true } },
      ],
    );
    const summary = within(screen.getByRole('heading', { level: 2, name: 'Registration answers' }).closest('section'));
    expect(summary.getByText('Vegan: 2')).toBeInTheDocument();
    expect(summary.getByText('Other: Low sodium')).toBeInTheDocument();
    expect(summary.getByText(/1 attendee told you about access needs/)).toBeInTheDocument();
    expect(summary.queryByText('Step-free stage.')).toBeNull();
    expect(summary.getByText('Yes: 1. No: 1.')).toBeInTheDocument();
    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const answers = within(screen.getByRole('region', { name: 'Registration answers' }));
    expect(answers.getByText('Step-free stage.')).toBeInTheDocument();
    expect(answers.getByText('Access needs (private)')).toBeInTheDocument();
    // Ada's diet and access answers have no snapshot, so their wording was not recorded (#1519).
    expect(answers.getAllByText('Asked as: not recorded')).toHaveLength(2);
  });

  it('lists every question with No answer when the person has not answered', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);
    await pushRegistration({ revision: 1, standard: { accessNeeds: { enabled: true } }, custom: [{ id: 'q_role', kind: 'short_text', label: 'Your newsroom role', help: '', required: false, choices: [] }] }, []);
    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const answers = within(screen.getByRole('region', { name: 'Registration answers' }));
    expect(answers.getByText('No answers yet.')).toBeInTheDocument();
    expect(answers.getByText('Access needs (private)')).toBeInTheDocument();
    expect(answers.getByText('Your newsroom role')).toBeInTheDocument();
    expect(answers.getAllByText('No answer')).toHaveLength(2);
  });

  it('keeps answers to questions the form no longer asks', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);
    await pushRegistration(
      { revision: 3, standard: { accessNeeds: { enabled: true } }, custom: [] },
      [{
        id: 't-ada',
        uid: row().id,
        answers: { accessNeeds: 'Step-free stage.', q_beat: ['Courts', 'Schools'], dietary: { choices: ['Vegan'], other: null }, q_old: 'Kept as typed', q_blank: null },
        questions: [
          { id: 'accessNeeds', name: 'Access needs', label: 'Access needs', help: '', kind: 'long_text', choices: [] },
          { id: 'q_beat', name: 'Beats you cover', label: 'Which beats do you cover?', help: '', kind: 'many_choices', choices: ['Courts', 'Schools'] },
        ],
      }],
    );
    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const answers = within(screen.getByRole('region', { name: 'Registration answers' }));
    expect(answers.getByText('Step-free stage.')).toBeInTheDocument();
    expect(answers.getByText('Beats you cover')).toBeInTheDocument();
    expect(answers.getByText('Asked as “Which beats do you cover?”')).toBeInTheDocument();
    expect(answers.getByText('Courts; Schools')).toBeInTheDocument();
    // A turned-off standard question keeps its private label and reads its value.
    expect(answers.getByText('Dietary needs (private)')).toBeInTheDocument();
    expect(answers.getByText('Vegan')).toBeInTheDocument();
    // No snapshot names it, so the words it was asked in are not recorded.
    expect(answers.getByText('Removed question')).toBeInTheDocument();
    expect(answers.getByText('Kept as typed')).toBeInTheDocument();
    expect(answers.getAllByText('No longer on the form')).toHaveLength(3);
    expect(answers.queryByText('No answer')).toBeNull();
  });

  it('labels the ticket name and unclaimed answers in the matching account record', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ displayName: ' ' })]);
    await pushRegistration(
      { revision: 1, standard: { accessNeeds: { enabled: true } }, custom: [] },
      [{ id: 't-ada', uid: row().id, answers: { accessNeeds: 'Step-free stage.' }, unclaimed: true }],
      { [row().id]: 'Ada Ticket Name' },
      [{ id: 't-ada', uid: row().id, name: 'Ada Ticket Name', email: 'ada@example.com', paid: false, label: 'Ticket not yet claimed' }],
    );
    expect(table().getByText('From ticket')).toBeInTheDocument();
    expect(table().getByText('Ticket not yet claimed')).toBeInTheDocument();
    expect(table().queryByText('No ticket')).toBeNull();
    fireEvent.click(table().getByRole('button', { name: /^Ada Ticket Name/ }));
    const record = within(screen.getByRole('dialog', { name: 'Ada Ticket Name' }));
    expect(record.getByText('Name from ticket')).toBeInTheDocument();
    expect(record.getByText('Ticket not yet claimed')).toBeInTheDocument();
    expect(record.getByText('Ticket 1 · Claim pending')).toBeInTheDocument();
    expect(record.getByText('Step-free stage.')).toBeInTheDocument();
  });

  it('lists a ticket holder with no account, with the answers and no account action', async () => {
    callMock.mockClear();
    callMock.mockResolvedValueOnce({ filename: 'attendees.csv', csv: 'x', rowCount: 1, skipped: 1 });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);
    await pushRegistration(
      { revision: 1, standard: { accessNeeds: { enabled: true } }, custom: [] },
      [{ id: 't-gia', uid: null, answers: { accessNeeds: 'Level access.' }, unclaimed: true }],
      {},
      [
        { id: 't-gia', uid: null, name: 'Gia Guest', email: 'gia@example.org', paid: true, label: 'Paid ticket not yet claimed' },
        { id: 't-one', uid: row().id, name: '', email: 'ada@example.com', paid: true, label: 'Paid ticket not yet claimed' },
        { id: 't-two', uid: row().id, name: '', email: 'ada@example.com', paid: false, label: 'Ticket not yet claimed' },
      ],
    );
    expect(screen.getAllByText('2 attendees')).not.toHaveLength(0);
    fireEvent.click(filterTab(/^Ticket not claimed/));
    expect(bodyRows()).toHaveLength(2);
    expect(table().getAllByText('Paid ticket not yet claimed')).toHaveLength(2);
    const gia = within(bodyRows().find((item) => item.textContent.includes('Gia Guest')));
    expect(gia.getByText('No account')).toBeInTheDocument();
    expect(gia.queryByRole('button', { name: /Approve|Revoke/ })).toBeNull();

    fireEvent.click(gia.getByRole('button', { name: /^Gia Guest/ }));
    const record = within(screen.getByRole('dialog', { name: 'Gia Guest' }));
    expect(record.getByText('Level access.')).toBeInTheDocument();
    expect(record.getByText(/has a ticket and no account/)).toBeInTheDocument();
    expect(record.queryByRole('button', { name: /Delete account/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Download/ }));
    await act(async () => { await Promise.resolve(); });
    expect(callMock.mock.calls[0][1]).toEqual({ uids: [row().id], ticketIds: ['t-gia'], filter: { status: 'unclaimed', searched: false } });
    expect(screen.getByText(/1 attendee changed since the list loaded and is not in the file/)).toBeInTheDocument();
  });

  it('shows a holder once when their account arrives, and reads the tickets again', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);
    await pushRegistration(null, [], {}, [{ id: 't-gia', uid: null, name: 'Gia Guest', email: 'gia@example.org', paid: false, label: 'Ticket not yet claimed' }]);
    expect(bodyRows()).toHaveLength(2);
    const reads = registrationMock.mock.calls.length;
    await pushRows([row(), row({ id: 'uid-gia', displayName: 'Gia Guest', email: 'Gia@example.org' })]);
    expect(bodyRows()).toHaveLength(2);
    expect(table().queryByText('No account')).toBeNull();
    expect(registrationMock.mock.calls).toHaveLength(reads + 1);
  });

  it('shows past attendance as a meta line on the row face', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ pastAttendance: ['2024', '2025'] }), row({ id: 'uid-bo', displayName: 'Bo Reyes' })]);
    const items = bodyRows();
    expect(items[0]).toHaveTextContent('Past attendance: 2024; 2025');
    expect(items[1]).not.toHaveTextContent('Past attendance');
  });

  it('opens one record at a time', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row(), row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' })]);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    expect(screen.getByRole('dialog', { name: 'Ada Lovelace' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Record for Ada Lovelace' })).toBeInTheDocument();

    fireEvent.click(table().getByRole('button', { name: /^Bo Reyes/ }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Bo Reyes' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Record for Ada Lovelace' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Record for Bo Reyes' })).toBeInTheDocument();

    // Close closes it.
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Record for Bo Reyes' })).toBeNull();
  });

  it('shows an account’s removed custom badges in its own record only', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row(), row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' })]);
    await act(async () => blocksCallback([{ id: 'uid-bo', uid: 'uid-bo', labels: ['news nerd'] }]));
    fireEvent.click(table().getByRole('button', { name: /^Bo Reyes/ }));
    expect(within(screen.getByRole('dialog')).getByText('news nerd').closest('li')).toHaveTextContent('Removed');
    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    expect(within(screen.getByRole('dialog')).queryByText('news nerd')).toBeNull();

    // A failed read is stated until the retry delivers.
    await act(async () => blocksErrorCallback(new Error('unavailable')));
    expect(screen.getByText(/^Removed custom badges could not be loaded/)).toBeInTheDocument();
    await act(async () => blocksCallback([]));
    expect(screen.queryByText(/^Removed custom badges could not be loaded/)).toBeNull();
  });

  it('keeps unsaved past attendance when the record closes and opens again', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ pastAttendance: ['2024', '2025'] })]);
    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove 2025' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const list = within(screen.getByRole('dialog')).getByRole('list', { name: 'Past attendance list' });
    expect(within(list).getByText('2024')).toBeInTheDocument();
    expect(within(list).queryByText('2025')).toBeNull();
  });

  it('keeps a typed edition when Escape closes the record', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ pastAttendance: ['2024'] })]);
    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const input = within(screen.getByRole('dialog')).getByLabelText('Past attendance');
    input.focus();
    fireEvent.change(input, { target: { value: '2026' } });
    // A browser sends the keydown, then the dialog's cancel event.
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const list = within(screen.getByRole('dialog')).getByRole('list', { name: 'Past attendance list' });
    expect(within(list).getByText('2026')).toBeInTheDocument();
  });

  it('keeps a typed edition when Close is clicked and the field keeps focus', async () => {
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ pastAttendance: ['2024'] })]);
    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const input = within(screen.getByRole('dialog')).getByLabelText('Past attendance');
    input.focus();
    fireEvent.change(input, { target: { value: '2026' } });
    // As in Safari, the click does not move focus, so the field never blurs.
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const list = within(screen.getByRole('dialog')).getByRole('list', { name: 'Past attendance list' });
    expect(within(list).getByText('2024')).toBeInTheDocument();
    expect(within(list).getByText('2026')).toBeInTheDocument();
  });

  it('lists the accounts of an organization site and deletes one, with no conference part', async () => {
    features = { events: true };
    callMock.mockReset();
    callMock.mockResolvedValueOnce({ ok: true, uid: 'uid-ada', removed: {} });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row({ customBadges: ['Early bird'], pastAttendance: ['2024'] }), row({ id: 'uid-team', role: 'site_team', displayName: 'Tam Editor' })]);

    expect(screen.getByRole('heading', { name: 'Accounts', level: 1 })).toBeVisible();
    expect(screen.getAllByText('1 account')[0]).toBeVisible();
    expect(table().getAllByRole('columnheader').map((cell) => cell.textContent)).not.toContain('Access');
    for (const name of ['Refresh registration', /^Approve/, /^Download/]) expect(screen.queryByRole('button', { name })).toBeNull();

    fireEvent.click(table().getByRole('button', { name: /^Ada Lovelace/ }));
    const panel = within(screen.getByRole('dialog'));
    expect(panel.getByText('ada@example.com')).toBeVisible();
    for (const text of ['No ticket', 'Custom badges', 'Past attendance']) expect(panel.queryByText(text)).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: 'Close' }));
    expect(document.body.textContent).not.toMatch(/attendee|ticket/i);

    await deleteFromPanel();
    expect(callMock).toHaveBeenCalledWith('deleteAttendee', { uid: 'uid-ada', expected: { registrationStatus: 'pending', approvalSource: null } });
    expect(screen.getByText('Deleted the account for Ada Lovelace.')).toBeVisible();
    expect(registrationMock).not.toHaveBeenCalled();
  });

  it('drops the conference registration when the live settings name an organization site', async () => {
    const unclaimed = [{ id: 't1', email: 'holder@example.com', name: 'Hal Holder', label: 'Ticket not yet claimed', uid: null, paid: false }];
    registrationMock.mockResolvedValue({ names: {}, records: [], form: null, unclaimed });
    const loaded = render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);
    expect(table().getByText('Hal Holder')).toBeVisible();
    features = { events: true };
    loaded.rerender(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    expect(table().queryByText('Hal Holder')).toBeNull();
    expect(table().getByText('Ada Lovelace')).toBeVisible();
    loaded.unmount();

    // The settings arrive while the registration read is still open.
    features = {};
    registrationMock.mockReturnValue(new Promise(() => {}));
    const pending = render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);
    expect(screen.queryByRole('table')).toBeNull();
    features = { events: true };
    pending.rerender(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    expect(table().getByText('Ada Lovelace')).toBeVisible();
  });

  it('states a completed delete at page level and moves focus to it once the row has left', async () => {
    callMock.mockReset();
    callMock.mockResolvedValueOnce({ ok: true, uid: 'uid-ada', removed: {} });
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row(), row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' })]);

    await deleteFromPanel();
    expect(callMock).toHaveBeenCalledWith('deleteAttendee', { uid: 'uid-ada', expected: { registrationStatus: 'pending', approvalSource: null } });

    // The listener drops the row.
    await pushRows([row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' })]);
    const done = screen.getByText('Deleted the account for Ada Lovelace.');
    expect(done).toHaveAttribute('role', 'status');
    expect(document.activeElement).toBe(done);
    expect(screen.queryByText('Ada Lovelace')).toBeNull();
  });

  it('keeps a delete-incomplete notice and a retry after the row leaves; the retry deletes the kept uid', async () => {
    callMock.mockReset();
    callMock.mockRejectedValueOnce(incompleteError());
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row(), row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' })]);

    await deleteFromPanel();
    // The account left the directory, so the listener drops the row.
    await pushRows([row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' })]);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(`Ada Lovelace: ${INCOMPLETE}`);
    expect(document.activeElement).toBe(alert.parentElement);
    const retry = screen.getByRole('button', { name: 'Try the delete again' });

    // A retry that fails again keeps the notice and the retry.
    callMock.mockRejectedValueOnce(incompleteError());
    fireEvent.click(retry);
    await act(async () => { await Promise.resolve(); });
    expect(callMock).toHaveBeenLastCalledWith('deleteAttendee', { uid: 'uid-ada', expected: { registrationStatus: 'pending', approvalSource: null } });
    expect(screen.getByRole('button', { name: 'Try the delete again' })).toBeInTheDocument();

    // A retry that succeeds replaces it with the stated result.
    let finish;
    callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Try the delete again' }));
    const busy = screen.getByRole('button', { name: 'Deleting the account…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    await act(async () => { finish({ ok: true, uid: 'uid-ada', removed: {} }); });

    expect(callMock).toHaveBeenCalledTimes(3);
    expect(callMock.mock.calls.every(([name, body]) => name === 'deleteAttendee' && body.uid === 'uid-ada')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Try the delete again' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(screen.getByText('Deleted the account for Ada Lovelace.'));
  });

  // Review finding: phase 1 deletes users/{uid} before the sweep runs, so
  // the listener drops the row, and the panel with it, while the call is
  // still running. A failure the server did not shape (a gateway timeout,
  // a dropped connection) must still leave the retry on the page.
  for (const [label, error] of [
    ['a gateway timeout', { code: 'unknown', status: 504, message: 'Something went wrong. Try again.' }],
    ['a dropped connection', {
      code: 'network', status: 0, message: 'We could not reach the server. Check your connection and try again.',
    }],
  ]) {
    it(`keeps the retry when the call fails with ${label} after the row has left`, async () => {
      callMock.mockReset();
      let fail;
      callMock.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
      render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
      await pushRows([row(), row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' })]);

      await deleteFromPanel();
      // Phase 1 committed: the listener drops the row while the call runs.
      await pushRows([row({ id: 'uid-bo', displayName: 'Bo Reyes', email: 'bo@example.com' })]);
      await act(async () => { fail(Object.assign(new Error(error.message), error)); });

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Ada Lovelace');
      expect(alert).toHaveTextContent(error.message);
      expect(document.activeElement).toBe(alert.parentElement);

      callMock.mockResolvedValueOnce({ ok: true, uid: 'uid-ada', removed: {} });
      fireEvent.click(screen.getByRole('button', { name: 'Try the delete again' }));
      await act(async () => { await Promise.resolve(); });

      expect(callMock).toHaveBeenLastCalledWith('deleteAttendee', { uid: 'uid-ada', expected: { registrationStatus: 'pending', approvalSource: null } });
      expect(screen.getByText('Deleted the account for Ada Lovelace.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try the delete again' })).toBeNull();
    });
  }

  it('returns a retry refused for a newer status to the record, whose next press names that status', async () => {
    callMock.mockReset();
    callMock.mockRejectedValueOnce(Object.assign(new Error('We could not reach the server.'), { code: 'network', status: 0 }));
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);
    await deleteFromPanel();
    await pushRows([row({ registrationStatus: 'approved', approvalSource: 'ticket' })]);

    const message = 'Someone changed this since you opened it, so nothing was changed. This person is approved through a ticket now.';
    callMock.mockRejectedValueOnce(Object.assign(new Error(message), { code: 'stale-confirmation', status: 409 }));
    fireEvent.click(screen.getByRole('button', { name: 'Try the delete again' }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try the delete again' })).toBeNull();

    callMock.mockResolvedValueOnce({ ok: true, uid: 'uid-ada', removed: {} });
    if (screen.queryByRole('button', { name: 'Delete account' })) fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this account' }));
    await act(async () => { await Promise.resolve(); });
    expect(callMock).toHaveBeenLastCalledWith('deleteAttendee', { uid: 'uid-ada', expected: { registrationStatus: 'approved', approvalSource: 'ticket' } });
  });

  it('states a refusal made before anything was deleted in the row’s own panel, with focus', async () => {
    callMock.mockReset();
    callMock.mockRejectedValueOnce(Object.assign(
      new Error('This account is linked to a speaker. Delete the speaker record first.'),
      { code: 'speaker-linked', status: 409 },
    ));
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);

    await deleteFromPanel();

    const panel = screen.getByRole('region', { name: 'Record for Ada Lovelace' });
    const alert = within(panel).getByRole('alert');
    expect(alert).toHaveTextContent('This account is linked to a speaker.');
    expect(document.activeElement).toBe(alert.parentElement);
    expect(screen.queryByRole('button', { name: 'Try the delete again' })).toBeNull();
  });

  it('a pre-commit refusal for a row that is no longer listed still reaches the page with a retry', async () => {
    callMock.mockReset();
    let fail;
    callMock.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    render(<MemoryRouter><AdminAttendees /></MemoryRouter>);
    await pushRows([row()]);
    await deleteFromPanel();
    await pushRows([]);
    await act(async () => {
      fail(Object.assign(new Error('Admin access could not be checked. Try again.'), { code: 'internal', status: 500 }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Admin access could not be checked. Try again.');
    expect(screen.getByRole('button', { name: 'Try the delete again' })).toBeInTheDocument();
  });
});
