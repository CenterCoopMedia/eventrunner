// AdminLiveUpdates — the live-updates compose/edit/delete form (issue #28).
// Mocks adminApi and adminSource directly rather than going through the full
// router/auth stack (AdminSettings.test.jsx's style), since this page has no
// EventConfigContext dependency beyond `features` for the off-feature notice.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let rowsCallback;
let rowsError;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (_name, onNext, onError) => {
    rowsCallback = onNext;
    rowsError = onError;
    return () => {};
  },
}));

const callMock = vi.fn();
vi.mock('../adminApi.js', () => ({ useAdminApi: () => callMock }));

const showToastMock = vi.fn();
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: showToastMock }) }));

vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ isOperator: false }) }));

let features = { liveUpdates: true };
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ features }) }));

import AdminLiveUpdates from './AdminLiveUpdates.jsx';
import { noteAdminWrite } from '../adminWriteClock.js';

function pushRows(rows) {
  act(() => rowsCallback(rows));
}

describe('AdminLiveUpdates', () => {
  it('posts a new entry via saveLiveUpdate with a new record id', async () => {
    callMock.mockResolvedValueOnce({ id: 'auto1' });
    render(<AdminLiveUpdates />);
    pushRows([]);

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Doors open at 9am.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(callMock).toHaveBeenCalledWith('saveLiveUpdate', {
      createId: expect.stringMatching(/^[a-f0-9]{32}$/),
      update: { message: 'Doors open at 9am.', pinned: false, category: null, audience: 'everyone' },
    });
  });

  it('says the list has not caught up when it fails after a post, until a server delivery', async () => {
    const SERVER = { fromCache: false, hasPendingWrites: false };
    // The real endpoint call stamps the write clock (adminApi.js).
    callMock.mockImplementationOnce(async () => { noteAdminWrite(); return { id: 'auto1' }; });
    render(<AdminLiveUpdates />);
    act(() => rowsCallback([], SERVER));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Doors open at 9am.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));
    await act(async () => { await Promise.resolve(); });
    act(() => rowsError(new Error('unavailable')));
    expect(screen.getByText('The list has not caught up with your change yet. Trying again…')).toBeInTheDocument();
    act(() => rowsCallback([{ id: 'auto1', message: 'Doors open at 9am.', pinned: false }], SERVER));
    expect(screen.queryByText(/has not caught up/)).toBeNull();
  });

  it('edits an existing entry via saveLiveUpdate with its id', async () => {
    callMock.mockResolvedValueOnce({ id: 'u1' });
    render(<AdminLiveUpdates />);
    pushRows([{ id: 'u1', message: 'Old message', pinned: false, audience: 'everyone', postedAt: new Date('2026-08-01T00:00:00Z') }]);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Fixed message' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(callMock).toHaveBeenCalledWith('saveLiveUpdate', {
      id: 'u1',
      update: { message: 'Fixed message', pinned: false, category: null, audience: 'everyone' },
      expected: { message: 'Old message', pinned: false, audience: 'everyone' },
    });
  });

  it('deletes an entry via deleteLiveUpdate', async () => {
    callMock.mockResolvedValueOnce({ id: 'u1', deleted: true });
    render(<AdminLiveUpdates />);
    pushRows([{ id: 'u1', message: 'Remove me', pinned: false }]);

    // Moment 3: the first press states what goes, the second does it.
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(callMock).not.toHaveBeenCalledWith('deleteLiveUpdate', { id: 'u1', expected: expect.any(Object) });
    fireEvent.click(screen.getByRole('button', { name: 'Remove this update' }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(callMock).toHaveBeenCalledWith('deleteLiveUpdate', { id: 'u1', expected: expect.any(Object) });
  });

  it('shows a notice when the liveUpdates feature is off', () => {
    features = { liveUpdates: false };
    render(<AdminLiveUpdates />);
    pushRows([]);
    expect(screen.getByText('Live updates: Off. Only an operator can change this setting.')).toBeInTheDocument();
    features = { liveUpdates: true };
  });

  it('sends the category and the chosen audience (issue 200)', async () => {
    callMock.mockResolvedValueOnce({ id: 'auto1' });
    render(<AdminLiveUpdates />);
    pushRows([]);

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Green room moved.' } });
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: ' Rooms ' } });
    const audience = screen.getByLabelText('Who can read it');
    expect(audience).toHaveValue('everyone');
    expect(audience).toHaveAccessibleDescription(/database enforces this/);
    fireEvent.change(audience, { target: { value: 'speakers' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(callMock).toHaveBeenCalledWith('saveLiveUpdate', {
      createId: expect.stringMatching(/^[a-f0-9]{32}$/),
      update: { message: 'Green room moved.', pinned: false, category: 'Rooms', audience: 'speakers' },
    });
  });

  it('opens an entry with its own category and audience', () => {
    render(<AdminLiveUpdates />);
    pushRows([{ id: 'u1', message: 'Badge desk', pinned: false, category: 'Venue', audience: 'attendees' }]);
    expect(screen.getByText('For attendees')).toBeInTheDocument();
    expect(screen.getByText('Venue')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Category')).toHaveValue('Venue');
    expect(screen.getByLabelText('Who can read it')).toHaveValue('attendees');
  });

  it('names a row with no audience, which only admins can read, and saving gives it one', async () => {
    callMock.mockResolvedValueOnce({ id: 'old' });
    render(<AdminLiveUpdates />);
    pushRows([
      { id: 'old', message: 'From before audiences', pinned: false },
      { id: 'new', message: 'Has one', pinned: false, audience: 'everyone' },
    ]);
    expect(screen.getByText('Admins only, no audience set')).toBeInTheDocument();
    expect(screen.getByText(/1 update has no audience, so only admins can read it/)).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    expect(screen.getByLabelText('Who can read it')).toHaveValue('everyone');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(callMock).toHaveBeenCalledWith('saveLiveUpdate', {
      id: 'old',
      update: { message: 'From before audiences', pinned: false, category: null, audience: 'everyone' },
      expected: { message: 'From before audiences', pinned: false },
    });
  });
});

describe('live update action feedback', () => {
  beforeEach(() => { callMock.mockReset(); showToastMock.mockReset(); });

  it('focuses the composer on edit and locks the draft until the pending save finishes', async () => {
    let finish;
    callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<AdminLiveUpdates />);
    pushRows([{ id: 'a', message: 'First update', audience: 'everyone' }, { id: 'b', message: 'Second update', audience: 'everyone' }]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    const message = screen.getByLabelText('Message');
    expect(message).toHaveFocus();
    fireEvent.change(message, { target: { value: 'Submitted update' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(message).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    const otherEdit = screen.getAllByRole('button', { name: 'Edit' })[1];
    expect(otherEdit).toBeDisabled();
    fireEvent.click(otherEdit);
    expect(message).toHaveValue('Submitted update');
    await act(async () => finish({ id: 'a' }));
    expect(message).not.toBeDisabled();
    expect(message).toHaveValue('');
    expect(screen.getByRole('status')).toHaveTextContent('Live update saved.');
    // The line with Undo is the only result; a note would repeat it.
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it('focuses a save refusal and keeps the attempted message', async () => {
    callMock.mockRejectedValueOnce(new Error('The update could not be saved.'));
    render(<AdminLiveUpdates />);
    pushRows([]);
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Keep this message' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(screen.getByLabelText('Message')).toHaveValue('Keep this message');
  });

  it('sends the update as opened and keeps the typing when someone else changed it', async () => {
    callMock.mockRejectedValueOnce(Object.assign(new Error('message: changed since you opened it.'), {
      status: 409, code: 'edit-conflict', conflict: { fields: ['message'], updatedBy: null, updatedAt: null },
    }));
    render(<AdminLiveUpdates />);
    pushRows([{ id: 'a', message: 'Opened', pinned: false, audience: 'everyone' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    pushRows([{ id: 'a', message: 'Theirs', pinned: false, audience: 'everyone' }]);
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(callMock.mock.calls[0][1].expected).toEqual({ message: 'Opened', pinned: false, audience: 'everyone' });
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(screen.getByLabelText('Message')).toHaveValue('Mine');
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Message')).toHaveValue('Theirs');
    expect(screen.queryByText('Someone else changed this while you were editing')).toBeNull();
  });

  it('posts the retained draft as a new update after deletion', async () => {
    callMock.mockRejectedValueOnce(Object.assign(new Error('Someone deleted this.'), {
      status: 409, code: 'edit-conflict', conflict: { deleted: true },
    })).mockResolvedValueOnce({ id: 'new-id' });
    render(<AdminLiveUpdates />);
    pushRows([{ id: 'old-id', message: 'Opened', pinned: false, audience: 'everyone' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Keep this update.' } });
    pushRows([]);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Post as new update' }));
    expect(callMock.mock.calls[1]).toEqual(['saveLiveUpdate', { createId: expect.stringMatching(/^[a-f0-9]{32}$/), update: callMock.mock.calls[0][1].update }]);
    expect(await screen.findByText('Live update posted.')).toBeInTheDocument();
  });

  it('sends the same record id when pressed again after a lost answer, and a new one after a success', async () => {
    callMock.mockRejectedValueOnce(Object.assign(new Error('We did not hear back.'), { code: 'unconfirmed', status: 0 }))
      .mockResolvedValue({ id: 'x' });
    render(<AdminLiveUpdates />);
    pushRows([]);
    const post = async () => {
      fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Doors open at 9am.' } });
      fireEvent.click(screen.getByRole('button', { name: 'Post update' }));
      await act(async () => {});
    };
    await post();
    await post();
    await post();
    const [lost, again, next] = callMock.mock.calls.map(([, body]) => body.createId);
    expect(again).toBe(lost);
    expect(next).not.toBe(lost);
  });

  it('keeps a delete failure beside its row after the toast disappears', async () => {
    callMock.mockRejectedValueOnce(new Error('Removal failed. Try again.'));
    render(<AdminLiveUpdates />);
    pushRows([{ id: 'a', message: 'Keep me', audience: 'everyone' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove this update' }));
    const row = screen.getByText('Keep me').closest('li');
    expect(await within(row).findByRole('alert')).toHaveTextContent('Removal failed. Try again.');
    expect(within(row).getByRole('button', { name: 'Remove this update' })).toBeEnabled();
  });

  it('undoes a post once however often Undo is pressed, and keeps it while the next one is typed', async () => {
    const saved = { message: 'Posted by mistake', pinned: false, category: null, audience: 'everyone' };
    callMock.mockResolvedValueOnce({ id: 'new-id', saved }).mockResolvedValueOnce({ id: 'new-id', deleted: true });
    render(<AdminLiveUpdates />);
    pushRows([]);
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Posted by mistake' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post update' }));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'The next one' } });
    const before = callMock.mock.calls.length;
    fireEvent.click(undo);
    fireEvent.click(undo);
    expect(await screen.findByText('Undone. The live update is off the site.')).toBeInTheDocument();
    expect(callMock.mock.calls.slice(before)).toEqual([['deleteLiveUpdate', { id: 'new-id', expected: saved }]]);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.getByLabelText('Message')).toHaveValue('The next one');
  });

  it('undoes an edit with the values the server stored, and says so when someone changed it since', async () => {
    // Another editor pinned the row before this save, so the server kept that.
    const saved = { message: 'After', pinned: true, category: 'Venue', audience: 'speakers' };
    const replaced = { ...saved, message: 'Before' };
    callMock.mockResolvedValueOnce({ id: 'a', saved, replaced }).mockRejectedValueOnce(Object.assign(new Error('raw'), { status: 409, code: 'edit-conflict' }));
    render(<AdminLiveUpdates />);
    pushRows([{ id: 'a', message: 'Before', pinned: false, category: 'Venue', audience: 'speakers' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'After' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(callMock).toHaveBeenLastCalledWith('saveLiveUpdate', { id: 'a', update: replaced, expected: saved, undo: true });
    expect(await screen.findByText('Someone else changed this after your save, so Undo changed nothing.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('offers no Undo when the row had no audience, which no save can put back', async () => {
    callMock.mockResolvedValueOnce({ id: 'a' });
    render(<AdminLiveUpdates />);
    pushRows([{ id: 'a', message: 'Old row' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Live update saved.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });
});
