// Custom badge reports on the Attendees screen (ADR 0011 section 6, issue
// #1081). Synthetic accounts only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const loadMock = vi.fn();
vi.mock('../customBadgeReportSource.js', () => ({
  BADGE_REPORT_LIMIT: 2,
  loadCustomBadgeReports: (...args) => loadMock(...args),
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
  call = vi.fn();
});

function renderPanel(props = {}) {
  return render(<CustomBadgeReports rows={rows} call={call} isOperator={false} {...props} />);
}

describe('CustomBadgeReports', () => {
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

  it('keeps the actions after a failed call so staff can try again', async () => {
    loadMock.mockResolvedValue([report()]);
    call.mockRejectedValueOnce(apiError(0, 'We could not reach the server. Check your connection and try again.'));
    call.mockResolvedValueOnce({ reportId: REPORT_ID, status: 'kept' });
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep badge' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The report is unchanged; you can try again.');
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
});
