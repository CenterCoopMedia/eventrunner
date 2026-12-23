// AttendeeRecordPanel — one attendee's organizer record (issue 185).
import { useState } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { AdminApiError } from '../adminApi.js';

const callMock = vi.fn();
vi.mock('../adminApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useAdminApi: () => callMock,
}));

const showToastMock = vi.fn();
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: showToastMock }) }));

import AttendeeRecordPanel, {
  SPEAKER_LINKED_REASON,
  refusedBeforeDelete,
} from './AttendeeRecordPanel.jsx';

const row = (overrides = {}) => ({
  id: 'uid-ada',
  displayName: 'Ada Quill',
  email: 'ada@example.com',
  registrationStatus: 'approved',
  pastAttendance: ['2024', '2025'],
  speakerId: null,
  ...overrides,
});

/**
 * The panel, as the page's side panel holds it. The page owns a delete's
 * outcome; this stand-in hands a failure back to the panel as
 * `deleteError`, the way the page does for a refusal on a row that is still
 * listed. Opening and closing from the row is the page's job
 * (AdminAttendees.test.jsx, "opens one record at a time").
 */
function Harness({ account = row(), onDeleted = () => {}, onDeleteFailed = () => {}, onDeleteStart = () => {}, ...rest }) {
  const [deleteError, setDeleteError] = useState(null);
  return (
    <AttendeeRecordPanel
      {...rest}
      row={account}
      deleteError={deleteError}
      onDeleteStart={onDeleteStart}
      onDeleted={onDeleted}
      onDeleteFailed={(result) => { onDeleteFailed(result); setDeleteError(result.error); }}
    />
  );
}

function openPanel(props) {
  render(<Harness {...props} />);
}

const flush = () => act(async () => { await Promise.resolve(); });

describe('AttendeeRecordPanel', () => {
  beforeEach(() => {
    callMock.mockReset();
  });

  it('prefills each edition, with the hint that says who owns the list', () => {
    openPanel();
    const list = screen.getByRole('list', { name: 'Past attendance list' });
    expect(within(list).getByText('2024')).toBeInTheDocument();
    expect(within(list).getByText('2025')).toBeInTheDocument();
    expect(screen.getByText(
      'Add past events this person attended, such as 2024.',
    )).toBeInTheDocument();
  });

  it('saves trimmed lines with no blanks through updateAttendee, and the result stays', async () => {
    callMock.mockResolvedValueOnce({ ok: true, uid: 'uid-ada', pastAttendance: ['2023', '2024', 'Spring 2025'] });
    openPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Remove 2025' }));
    fireEvent.paste(screen.getByLabelText('Past attendance'), {
      clipboardData: { getData: () => '  2023 \n\n2024\r\n   \nSpring 2025  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await flush();

    expect(callMock).toHaveBeenCalledWith('updateAttendee', {
      uid: 'uid-ada',
      pastAttendance: ['2024', '2023', 'Spring 2025'],
    });
    expect(screen.getByRole('status')).toHaveTextContent('Past attendance saved.');
    expect(screen.getByText('Spring 2025')).toBeInTheDocument();
  });

  it('is busy while the save is in flight', async () => {
    let finish;
    callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const busy = screen.getByRole('button', { name: 'Saving the attendee record…' });
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(busy);
    expect(callMock).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ ok: true, pastAttendance: [] }); });
    expect(screen.getByRole('button', { name: 'Save' })).not.toHaveAttribute('aria-disabled');
  });

  it('marks the field and moves focus to the summary when the server refuses the list', async () => {
    callMock.mockRejectedValueOnce(new AdminApiError({
      code: 'bad-request',
      status: 400,
      message: 'pastAttendance: "2024" is listed twice.',
    }));
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await flush();

    const summary = screen.getByRole('alert');
    expect(summary).toHaveTextContent('Past attendance: "2024" is listed twice.');
    expect(document.activeElement).toBe(summary);
    expect(screen.getByLabelText('Past attendance')).toHaveAttribute('aria-invalid', 'true');
    // The rejected value is kept for the fix.
    expect(screen.getByRole('button', { name: 'Remove 2025' })).toBeInTheDocument();
  });

  it('deletes through deleteAttendee only after the confirm step, and reports the result up', async () => {
    const onDeleted = vi.fn();
    callMock.mockResolvedValueOnce({ ok: true, uid: 'uid-ada', removed: {} });
    openPanel({ onDeleted });

    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    expect(callMock).not.toHaveBeenCalled();
    // The still surface states what goes, what stays, and that it is final.
    expect(screen.getByRole('heading', { name: 'Delete the account for Ada Quill' })).toBeInTheDocument();
    expect(screen.getByText(/its sign-in, its saved sessions, its private notes, its profile photo, its change requests, its organization representative access and any edit it sent for review, its registration answers, its session pitches, and its ticket claim/))
      .toHaveTextContent('The ticket record, sent email records, feedback, session reactions, and the admin log stay. This cannot be undone.');

    fireEvent.click(screen.getByRole('button', { name: 'Delete this account' }));
    expect(screen.getByRole('button', { name: 'Deleting the attendee…' })).toBeDisabled();
    await flush();

    expect(callMock).toHaveBeenCalledWith('deleteAttendee', { uid: 'uid-ada', expected: { registrationStatus: 'approved', approvalSource: null } });
    expect(onDeleted).toHaveBeenCalledWith({ uid: 'uid-ada', name: 'Ada Quill' });
  });

  it('hands every failure to the page, whatever its shape, because the row may already be gone', async () => {
    for (const shape of [
      { code: 'delete-incomplete', status: 500, message: 'The account is out of the directory. Some of its data could not be cleared. Try again.' },
      { code: 'unknown', status: 504, message: 'Something went wrong. Try again.' },
      { code: 'network', status: 0, message: 'We could not reach the server. Check your connection and try again.' },
    ]) {
      const onDeleteFailed = vi.fn();
      const onDeleteStart = vi.fn();
      const error = new AdminApiError(shape);
      callMock.mockRejectedValueOnce(error);
      const { unmount } = render(<Harness onDeleteFailed={onDeleteFailed} onDeleteStart={onDeleteStart} />);

      fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete this account' }));
      await flush();

      expect(onDeleteStart).toHaveBeenCalledWith('uid-ada');
      expect(onDeleteFailed).toHaveBeenCalledWith({ uid: 'uid-ada', name: 'Ada Quill', expected: { registrationStatus: 'approved', approvalSource: null }, error });
      unmount();
    }
  });

  it('knows which failures came before anything was deleted', () => {
    for (const shape of [
      { status: 409, code: 'own-account' },
      { status: 409, code: 'admin-account' },
      { status: 409, code: 'speaker-linked' },
      { status: 409, code: 'too-many-claims' },
      { status: 400, code: 'bad-request' },
      { status: 401, code: 'unauthorized' },
      { status: 403, code: 'forbidden' },
      { status: 500, code: 'internal' },
    ]) {
      expect(refusedBeforeDelete(shape), JSON.stringify(shape)).toBe(true);
    }
    for (const shape of [
      { status: 500, code: 'delete-incomplete' },
      { status: 504, code: 'unknown' },
      { status: 500, code: 'unknown' },
      { status: 0, code: 'network' },
      { status: 409, code: 'something-else' },
      null,
    ]) {
      expect(refusedBeforeDelete(shape), JSON.stringify(shape)).toBe(false);
    }
  });

  it('states a refusal the page hands back in place, in the server’s words, and moves focus to it', async () => {
    callMock.mockRejectedValueOnce(new AdminApiError({
      code: 'admin-account',
      status: 409,
      message: 'This account has admin access. An operator must remove that access before the account can be deleted.',
    }));
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this account' }));
    await flush();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('This account has admin access.');
    expect(document.activeElement).toBe(alert.parentElement);
  });

  it('lets an operator reverse a removal once, keeps focus on the result, and keeps the row after a failure', async () => {
    let finish;
    callMock.mockRejectedValueOnce(new AdminApiError({ code: 'internal', status: 500, message: 'The removal could not be reversed.' }));
    const { rerender } = render(<Harness isOperator blockedBadges={['news nerd']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reverse removal of “news nerd”' }));
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('The removal could not be reversed.');

    callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Reverse removal of “news nerd”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reversing the removal…' }));
    expect(callMock).toHaveBeenCalledTimes(2);
    expect(callMock).toHaveBeenLastCalledWith('reverseUserCustomBadgeRemoval', { uid: 'uid-ada', badge: 'news nerd' });
    await act(async () => { finish({ ok: true }); });
    // The block listener then delivers the account without the label; its row stays with the result.
    rerender(<Harness isOperator blockedBadges={[]} />);
    const item = screen.getByText('news nerd').closest('li');
    expect(item).toHaveTextContent('Reversed');
    expect(item).toContainElement(document.activeElement);
    expect(within(item).queryByRole('button')).not.toBeInTheDocument();
    expect(showToastMock).toHaveBeenLastCalledWith('Removal reversed. The attendee may add this badge again.');
  });

  it('keeps the row and its focus when the listeners deliver a change before the call answers', async () => {
    let finish;
    const pending = () => callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { rerender } = render(<Harness isOperator account={row({ customBadges: ['Chair'] })} />);
    pending();
    fireEvent.click(screen.getByRole('button', { name: 'Remove “Chair”' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Remove “Chair”' })).getByRole('button', { name: 'Remove “Chair”' }));
    // The account arrives without the badge first, then its block, then the answer.
    rerender(<Harness isOperator account={row({ customBadges: [] })} />);
    const item = screen.getByRole('button', { name: 'Removing the badge…' }).closest('li');
    rerender(<Harness isOperator account={row({ customBadges: [] })} blockedBadges={['chair']} />);
    await act(async () => { finish({ ok: true }); });
    expect(item).toBeInTheDocument();
    expect(item).toHaveTextContent('ChairRemoved');
    expect(item).toContainElement(document.activeElement);

    pending();
    fireEvent.click(within(item).getByRole('button', { name: 'Reverse removal of “Chair”' }));
    rerender(<Harness isOperator account={row({ customBadges: [] })} blockedBadges={[]} />);
    expect(item).toBeInTheDocument();
    await act(async () => { finish({ ok: true }); });
    expect(item).toHaveTextContent('ChairReversed');
    expect(item).toContainElement(document.activeElement);
  });

  it('offers the reversal only after the removal answers, so the answer cannot take focus from it', async () => {
    let finish;
    callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { rerender } = render(<Harness isOperator account={row({ customBadges: ['Chair'] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove “Chair”' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Remove “Chair”' })).getByRole('button', { name: 'Remove “Chair”' }));
    rerender(<Harness isOperator account={row({ customBadges: [] })} blockedBadges={['chair']} />);
    expect(screen.getByRole('button', { name: 'Removing the badge…' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reverse removal/ })).not.toBeInTheDocument();
    await act(async () => { finish({ ok: true }); });
    expect(screen.getByRole('button', { name: 'Reverse removal of “Chair”' })).toBeInTheDocument();
  });

  it('leaves focus where staff moved it while a removal was on its way', async () => {
    let finish;
    callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<Harness isOperator account={row({ customBadges: ['Chair'] })} blockedBadges={['news nerd']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove “Chair”' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Remove “Chair”' })).getByRole('button', { name: 'Remove “Chair”' }));
    const other = screen.getByRole('button', { name: 'Reverse removal of “news nerd”' });
    other.focus();
    await act(async () => { finish({ ok: true }); });
    expect(document.activeElement).toBe(other);
  });

  it('keeps focus when a removal made before the panel opened leaves the listener before the answer', async () => {
    let finish;
    callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { rerender } = render(<Harness isOperator blockedBadges={['news nerd']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reverse removal of “news nerd”' }));
    rerender(<Harness isOperator blockedBadges={[]} />);
    await act(async () => { finish({ ok: true }); });
    const item = screen.getByText('news nerd').closest('li');
    expect(item).toHaveTextContent('Reversed');
    expect(item).toContainElement(document.activeElement);
  });

  it('shows staff a removed badge without the operator-only reversal', () => {
    openPanel({ account: row({ customBadges: ['Chair'] }), blockedBadges: ['news nerd'] });
    expect(screen.getByText('news nerd').closest('li')).toHaveTextContent('Removed');
    expect(screen.getByRole('button', { name: 'Remove “Chair”' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reverse removal/ })).not.toBeInTheDocument();
  });

  it('keeps the removed badge in its row, marked removed, when it leaves the account', async () => {
    callMock.mockResolvedValue({ ok: true });
    const { rerender } = render(<Harness account={row({ customBadges: ['Chair'] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove “Chair”' }));
    const confirm = screen.getByRole('region', { name: 'Remove “Chair”' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Remove “Chair”' }));
    await flush();
    expect(callMock).toHaveBeenCalledWith('removeUserCustomBadge', { uid: 'uid-ada', badge: 'Chair' });

    // The listeners then deliver the account without the badge, and its block.
    rerender(<Harness account={row({ customBadges: [] })} blockedBadges={['chair']} />);
    const item = screen.getByText('Chair').closest('li');
    expect(item).toHaveTextContent('Removed');
    expect(item).toContainElement(document.activeElement);
  });

  it('a speaker-linked account shows the reason and a natively disabled delete', () => {
    openPanel({ account: row({ speakerId: 'spk-1' }) });
    expect(screen.getByText(SPEAKER_LINKED_REASON)).toBeInTheDocument();
    expect(SPEAKER_LINKED_REASON).toBe('This account is linked to a speaker. Delete the speaker record first.');
    expect(screen.getByRole('button', { name: 'Delete account' })).toBeDisabled();
  });
});
