// Custom badge reports on the Attendees screen (ADR 0011 section 6, issue
// #1081). Synthetic accounts only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const loadMock = vi.fn();
const loadOneMock = vi.fn();
vi.mock('../customBadgeReportSource.js', () => ({
  BADGE_REPORT_LIMIT: 2,
  loadCustomBadgeReports: (...args) => loadMock(...args),
  loadCustomBadgeReport: (...args) => loadOneMock(...args),
}));

const { default: CustomBadgeReports } = await import('./CustomBadgeReports.jsx');

const REPORT_ID = 'a'.repeat(64);
const report = (overrides = {}) => ({
  id: REPORT_ID,
  targetUid: 'uid-ada',
  label: 'News Nerd',
  labelKey: 'news nerd',
  createdAt: new Date('2026-12-01T10:00:00Z'),
  status: 'open',
  disposedAt: null,
  ...overrides,
});
const rows = [{ id: 'uid-ada', displayName: 'Ada Lovelace', customBadges: ['News Nerd'] }];

function apiError(status, message) {
  return Object.assign(new Error(message), { status });
}

let call;
beforeEach(() => {
  loadMock.mockReset();
  loadOneMock.mockReset();
  call = vi.fn();
});

// The reports open in a side panel from their one-line summary.
function openReports() {
  fireEvent.click(screen.getByRole('button', { name: 'Review reports' }));
}

function renderPanel(props = {}) {
  const view = render(<CustomBadgeReports rows={rows} call={call} isOperator={false} {...props} />);
  openReports();
  return view;
}

describe('CustomBadgeReports', () => {
  it('holds one summary line that counts open reports before the panel opens', async () => {
    loadMock.mockResolvedValue([report(), report({ id: 'b'.repeat(64), status: 'kept' })]);
    render(<CustomBadgeReports rows={rows} call={call} isOperator={false} />);
    expect(screen.getByText('Checking for reports…')).toBeInTheDocument();
    // A full page (the mocked limit is 2) may have more behind it, so the
    // line names the page it counts.
    expect(await screen.findByText('1 open report in the newest 2')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says which page it counts after paging to older reports', async () => {
    loadMock.mockResolvedValueOnce([report({ status: 'kept' }), report({ id: 'b'.repeat(64), status: 'kept' })]);
    loadMock.mockResolvedValueOnce([report({ id: 'c'.repeat(64) })]);
    renderPanel();
    expect(await screen.findByText('No open reports in the newest 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Older reports' }));
    expect(await screen.findByText('1 open report on this page of older reports')).toBeInTheDocument();
    // Until the newest page arrives, the line still names the older page it counts.
    let arrive;
    loadMock.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Newest reports' }));
    expect(screen.getByText('1 open report on this page of older reports')).toBeInTheDocument();
    await act(async () => { arrive([report({ status: 'kept' })]); });
    expect(screen.getByText('No open reports')).toBeInTheDocument();
  });

  it('lists each report with its target and status, and never loads the reporter', async () => {
    loadMock.mockResolvedValue([report()]);
    renderPanel();
    const list = await screen.findByRole('list', { name: 'Custom badge reports' });
    const item = within(list).getByRole('listitem');
    expect(within(item).getByRole('heading', { name: '“News Nerd” on Ada Lovelace' })).toBeInTheDocument();
    expect(within(item).getByText('Open')).toBeInTheDocument();
    expect(loadMock).toHaveBeenCalledWith(null);
  });

  it('records "removed" through removeUserCustomBadge with the report id and the chosen reason', async () => {
    loadMock.mockResolvedValue([report()]);
    call.mockResolvedValue({ ok: true });
    renderPanel();
    await screen.findByRole('list', { name: 'Custom badge reports' });
    fireEvent.change(screen.getByLabelText('Removal reason'), { target: { value: 'role-impersonation' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove badge' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove “News Nerd”' }));
    await screen.findByText('“News Nerd” was removed and blocked for this account.');
    expect(call).toHaveBeenCalledWith('removeUserCustomBadge', {
      uid: 'uid-ada', badge: 'News Nerd', reason: 'role-impersonation', reportId: REPORT_ID,
    });
    expect(screen.getByText('Removed')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '“News Nerd” on Ada Lovelace' })).toHaveFocus();
    // Staff are not offered the operator-only reversal.
    expect(screen.queryByRole('button', { name: 'Reverse removal' })).not.toBeInTheDocument();
  });

  it('records "kept" through keepCustomBadgeReport', async () => {
    loadMock.mockResolvedValue([report()]);
    call.mockResolvedValue({ reportId: REPORT_ID, status: 'kept' });
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep badge' }));
    await screen.findByText('Recorded: badge kept.');
    expect(call).toHaveBeenCalledWith('keepCustomBadgeReport', { reportId: REPORT_ID });
    expect(screen.getByText('Kept')).toBeInTheDocument();
  });

  it('offers operators the reversal after a removal and records "reversed"', async () => {
    loadMock.mockResolvedValue([report({ status: 'removed' })]);
    call.mockResolvedValue({ ok: true });
    renderPanel({ isOperator: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Reverse removal' }));
    await screen.findByText('Removal reversed. The attendee may add this badge again.');
    expect(call).toHaveBeenCalledWith('reverseUserCustomBadgeRemoval', {
      uid: 'uid-ada', badge: 'News Nerd', reportId: REPORT_ID,
    });
    expect(screen.getByText('Reversed')).toBeInTheDocument();
  });

  it('keeps the actions after a refusal', async () => {
    loadMock.mockResolvedValue([report()]);
    call.mockRejectedValueOnce(apiError(403, 'Admin access required.'));
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep badge' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The report is unchanged; you can try again.');
    expect(loadOneMock).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Keep badge' })).toBeEnabled();
  });

  it('keeps the actions after a lost answer that did not commit, so staff can try again', async () => {
    loadMock.mockResolvedValue([report()]);
    call.mockRejectedValueOnce(apiError(0, 'We could not reach the server. Check your connection and try again.'));
    call.mockResolvedValueOnce({ reportId: REPORT_ID, status: 'kept' });
    loadOneMock.mockResolvedValueOnce(report());
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep badge' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The stored report is still Open; you can try again.');
    expect(screen.getByText('Open')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep badge' }));
    await screen.findByText('Recorded: badge kept.');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('notes a report whose badge the account no longer stores', async () => {
    loadMock.mockResolvedValue([report({ label: 'Gone', labelKey: 'gone' })]);
    renderPanel();
    expect(await screen.findByText(/The account no longer stores this badge/)).toBeInTheDocument();
  });

  it('states a denied read and shows no rows', async () => {
    loadMock.mockRejectedValue(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    renderPanel();
    expect(await screen.findByRole('alert')).toHaveTextContent('Your staff access could not be confirmed.');
    expect(screen.queryByRole('list', { name: 'Custom badge reports' })).not.toBeInTheDocument();
  });

  it('pages to older reports with a createdAt and id cursor', async () => {
    const first = [report({ id: 'b'.repeat(64) }), report({ id: 'c'.repeat(64), label: 'Reader', labelKey: 'reader' })];
    loadMock.mockResolvedValueOnce(first).mockResolvedValueOnce([report({ id: 'd'.repeat(64), label: 'Old', labelKey: 'old' })]);
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Older reports' }));
    await waitFor(() => expect(loadMock).toHaveBeenLastCalledWith({ createdAt: first[1].createdAt, id: 'c'.repeat(64) }));
    expect(await screen.findByRole('heading', { name: '“Old” on Ada Lovelace' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Newest reports' })).toBeInTheDocument();
  });

  it('finishes an action under Strict Mode, whose setup runs twice', async () => {
    loadMock.mockResolvedValue([report()]);
    call.mockResolvedValue({ reportId: REPORT_ID, status: 'kept' });
    render(<StrictMode><CustomBadgeReports rows={rows} call={call} isOperator={false} /></StrictMode>);
    openReports();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep badge' }));
    await screen.findByText('Recorded: badge kept.');
    expect(screen.getByText('Kept')).toBeInTheDocument();
  });

  it('after a lost answer, shows the stored outcome instead of claiming no change', async () => {
    loadMock.mockResolvedValue([report()]);
    call.mockRejectedValueOnce(apiError(0, 'We could not reach the server. Check your connection and try again.'));
    loadOneMock.mockResolvedValueOnce(report({ status: 'removed' }));
    renderPanel();
    await screen.findByRole('list', { name: 'Custom badge reports' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove badge' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove “News Nerd”' }));
    await screen.findByText('The answer was lost, but the report is stored as Removed.');
    expect(loadOneMock).toHaveBeenCalledWith(REPORT_ID);
    expect(screen.getByText('Removed')).toBeInTheDocument();
    expect(screen.queryByText(/is unchanged/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove badge' })).not.toBeInTheDocument();
  });

  it('says the outcome is not confirmed when the stored report cannot be read', async () => {
    loadMock.mockResolvedValue([report()]);
    call.mockRejectedValueOnce(apiError(504, 'The request timed out.'));
    loadOneMock.mockRejectedValueOnce(new Error('offline'));
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep badge' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The outcome could not be confirmed. Refresh reports before trying again.');
    expect(screen.getByRole('alert')).not.toHaveTextContent('unchanged');
  });

  it('keeps an unconfirmed outcome after the panel closes and opens again', async () => {
    loadMock.mockResolvedValue([report()]);
    call.mockRejectedValueOnce(apiError(504, 'The request timed out.'));
    loadOneMock.mockRejectedValueOnce(new Error('offline'));
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep badge' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The outcome could not be confirmed.');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    openReports();
    expect(await screen.findByRole('alert')).toHaveTextContent('The outcome could not be confirmed.');
  });

  it('clears an unconfirmed warning once Refresh reports reads the stored status', async () => {
    loadMock.mockResolvedValue([report()]);
    call.mockRejectedValueOnce(apiError(504, 'The request timed out.'));
    loadOneMock.mockRejectedValueOnce(new Error('offline'));
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep badge' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The outcome could not be confirmed.');
    loadMock.mockResolvedValue([report({ status: 'kept' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh reports' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByText('Kept')).toBeInTheDocument();
  });

  it('a refresh that started before a decision finished does not restore the older status', async () => {
    loadMock.mockResolvedValueOnce([report()]);
    renderPanel();
    await screen.findByRole('list', { name: 'Custom badge reports' });
    let finishRefresh;
    loadMock.mockReturnValueOnce(new Promise((resolve) => { finishRefresh = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh reports' }));
    call.mockResolvedValueOnce({ reportId: REPORT_ID, status: 'kept' });
    fireEvent.click(screen.getByRole('button', { name: 'Keep badge' }));
    await screen.findByText('Recorded: badge kept.');
    await act(async () => { finishRefresh([report({ status: 'open' })]); });
    expect(screen.getByText('Kept')).toBeInTheDocument();
    expect(screen.queryByText('Open')).not.toBeInTheDocument();
  });

  it('disables Refresh reports while a decision is in flight', async () => {
    loadMock.mockResolvedValue([report()]);
    let finish;
    call.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep badge' }));
    expect(screen.getByRole('button', { name: 'Refresh reports' })).toBeDisabled();
    await act(async () => { finish({ status: 'kept' }); });
    expect(screen.getByRole('button', { name: 'Refresh reports' })).toBeEnabled();
  });

  it('disables paging while a decision is in flight', async () => {
    loadMock.mockResolvedValue([report({ id: 'b'.repeat(64) }), report({ id: 'c'.repeat(64), label: 'Reader', labelKey: 'reader' })]);
    let finish;
    call.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    renderPanel();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Keep badge' }))[0]);
    expect(screen.getByRole('button', { name: 'Older reports' })).toBeDisabled();
    await act(async () => { finish({}); });
    expect(screen.getByRole('button', { name: 'Older reports' })).toBeEnabled();
  });
});
