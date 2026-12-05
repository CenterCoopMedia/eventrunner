import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { releaseAllEditHolds } from '../lib/editHoldRegistry.js';
import { EditHold } from './editHold.jsx';
import { askHold, claimHold, giveHold, keepHold, releaseHold, subscribeHold, withdrawAsk } from './editHoldSource.js';

// Made-up people: this tab's (Rowan) and another organizer (Quinn).
const ME = { uid: 'rowan', name: 'Rowan Field', tab: 'tab-1', instance: 'editor-1' };
const QUINN = { uid: 'quinn', name: 'Quinn Ash', tab: 'tab-9', instance: 'editor-9' };

vi.mock('./editHoldSource.js', () => ({
  holdOwner: () => ({ uid: 'rowan' }),
  newInstance: () => 'editor-1',
  openInstance: () => () => {},
  isMine: (entry, instance) => Boolean(entry && entry.uid === 'rowan' && entry.tab === 'tab-1' && entry.instance === instance),
  claimHold: vi.fn(),
  askHold: vi.fn(),
  keepHold: vi.fn(),
  giveHold: vi.fn(),
  withdrawAsk: vi.fn(),
  releaseHold: vi.fn(),
  subscribeHold: vi.fn(),
}));

const at = (hours, minutes) => {
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return { toDate: () => date };
};

let push;
beforeEach(() => {
  for (const write of [claimHold, askHold, keepHold, giveHold, withdrawAsk, releaseHold]) {
    vi.mocked(write).mockReset().mockResolvedValue(undefined);
  }
  vi.mocked(subscribeHold).mockReset().mockImplementation((key, onNext) => {
    push = (hold) => act(() => onNext(hold));
    return () => {};
  });
});

function Editor({ onSubmit = vi.fn(), onLeave = vi.fn() }) {
  return (
    <EditHold holdKey="cmsUpdates/u1" onLeave={onLeave}>
      <form onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
        <label>Title<input defaultValue="Draft title" /></label>
        <button type="submit">Save</button>
        <button type="button" data-hold-exit onClick={onLeave}>Cancel</button>
      </form>
    </EditHold>
  );
}

async function open(props) {
  const view = render(<Editor {...props} />);
  await act(async () => {});
  return view;
}

const press = async (name) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await act(async () => {});
};

describe('one editor at a time', () => {
  it('holds a record no one holds, and lets the holder save', async () => {
    const onSubmit = vi.fn();
    await open({ onSubmit });
    expect(claimHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
    push({ ...ME, since: at(14, 14) });
    expect(screen.getByText('You are editing this. Anyone else who opens it can only read it.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('shows a reader who holds it and since when, read-only, and sends an ask', async () => {
    await open();
    push({ ...QUINN, since: at(14, 14) });
    expect(screen.getByRole('status')).toHaveTextContent('Quinn Ash has been editing this since 2:14 PM. You can read it.');
    expect(screen.getByLabelText('Title')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Take over now' })).toBeNull();

    await press('Ask to edit');
    expect(askHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
    push({ ...QUINN, since: at(14, 14), ask: { ...ME, at: at(14, 20) } });
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for Quinn Ash to answer.');
    expect(screen.queryByRole('button', { name: 'Ask to edit' })).toBeNull();

    push({ ...QUINN, since: at(14, 14), ask: { ...ME, at: at(14, 20) }, answer: 'keep' });
    expect(screen.getByRole('status')).toHaveTextContent('Quinn Ash is still editing this.');
    await press('Take over now');
    expect(claimHold).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1', { takeOver: true });

    push({ ...ME, since: at(14, 30), takenFromUid: QUINN.uid, takenFromName: QUINN.name });
    expect(screen.getByLabelText('Title')).toBeEnabled();
  });

  it('asks the holder, who gives it or keeps editing', async () => {
    await open();
    push({ ...ME, since: at(14, 14) });
    push({ ...ME, since: at(14, 14), ask: { ...QUINN, at: at(14, 20) } });
    expect(screen.getByRole('alert')).toHaveTextContent('Quinn Ash wants to edit this.');
    await press('Keep editing');
    expect(keepHold).toHaveBeenCalledWith('cmsUpdates/u1');
    push({ ...ME, since: at(14, 14), ask: { ...QUINN, at: at(14, 20) }, answer: 'keep' });
    expect(screen.queryByRole('alert')).toBeNull();

    push({ ...ME, since: at(14, 14), ask: { ...QUINN, at: at(14, 25) } });
    await press('Give it to Quinn Ash');
    // The ask the holder was shown, so a newer ask cannot take its place.
    expect(giveHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1', expect.objectContaining({ uid: 'quinn', tab: 'tab-9', instance: 'editor-9' }));
  });

  it('keeps the words of whoever lost it on screen, refuses their save, and lets them ask back', async () => {
    const onSubmit = vi.fn();
    const onLeave = vi.fn();
    await open({ onSubmit, onLeave });
    push({ ...ME, since: at(14, 14) });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Unsaved words' } });

    push({ ...QUINN, since: at(14, 30), takenFromUid: ME.uid, takenFromName: ME.name, handedOver: true });
    expect(screen.getByRole('alert')).toHaveTextContent('You gave this to Quinn Ash. Your changes are not saved; copy any you need.');
    push({ ...QUINN, since: at(14, 30), takenFromUid: ME.uid, takenFromName: ME.name });
    expect(screen.getByRole('alert')).toHaveTextContent('Quinn Ash took over editing at 2:30 PM. Your changes are not saved; copy any you need.');
    const title = screen.getByLabelText('Title');
    expect(title).toBeEnabled();
    expect(title).toHaveValue('Unsaved words');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.submit(title.form);
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onLeave).toHaveBeenCalledTimes(1);
    await press('Ask to edit');
    expect(askHold).toHaveBeenCalledTimes(1);
  });

  it('names a person with no display name as another organizer, and the same person in another tab as you', async () => {
    await open();
    push({ uid: 'kit', tab: 'tab-3', since: at(9, 5) });
    expect(screen.getByRole('status')).toHaveTextContent('Another organizer has been editing this since 9:05 AM.');
    push({ ...ME, tab: 'tab-2', since: at(8, 0) });
    expect(screen.getByRole('status')).toHaveTextContent('You are editing this in another tab since 8:00 AM.');
  });

  it('gives a reader Close, and keeps words typed before the hold was known selectable', async () => {
    const onLeave = vi.fn();
    await open({ onLeave });
    push({ ...QUINN, since: at(9, 5) });
    await press('Close');
    expect(onLeave).toHaveBeenCalledTimes(1);

    vi.mocked(subscribeHold).mockImplementation((key, onNext) => {
      push = (hold) => act(() => onNext(hold));
      return () => {};
    });
    const typedFirst = render(<Editor />);
    fireEvent.input(screen.getAllByLabelText('Title')[1], { target: { value: 'Early words' } });
    push({ ...QUINN, since: at(9, 5) });
    expect(screen.getAllByLabelText('Title')[1]).toBeEnabled();
    expect(screen.getAllByRole('button', { name: 'Save' })[1]).toBeEnabled();
    typedFirst.unmount();
  });

  it('lets go of a claim that lands after the editor closed', async () => {
    let finish;
    vi.mocked(claimHold).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const view = render(<Editor />);
    await act(async () => {});
    view.unmount();
    expect(releaseHold).not.toHaveBeenCalled();
    await act(async () => finish(true));
    expect(releaseHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
  });

  it('offers Edit to a reader once the holder leaves', async () => {
    await open();
    push({ ...QUINN, since: at(9, 5) });
    push(null);
    expect(screen.getByRole('status')).toHaveTextContent('No one is editing this now.');
    expect(screen.getByLabelText('Title')).toBeDisabled();
    await press('Edit');
    expect(claimHold).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1');
  });

  it('lets the person edit when the hold cannot be checked, but not when an ask fails', async () => {
    vi.mocked(claimHold).mockRejectedValue(new Error('offline'));
    const onSubmit = vi.fn();
    const view = await open({ onSubmit });
    expect(screen.getByRole('status')).toHaveTextContent('Could not check who else is editing this.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    view.unmount();

    vi.mocked(claimHold).mockResolvedValue(undefined);
    vi.mocked(askHold).mockRejectedValue(new Error('refused'));
    await open();
    push({ ...QUINN, since: at(9, 5) });
    await press('Ask to edit');
    expect(screen.getByLabelText('Title')).toBeDisabled();
  });

  it('releases its own hold on close, page exit and sign-out, withdraws its ask, and never ends a hold it lost', async () => {
    const view = await open();
    push({ ...ME, since: at(14, 14) });
    window.dispatchEvent(new Event('pagehide'));
    expect(releaseHold).toHaveBeenCalledTimes(1);
    await releaseAllEditHolds();
    expect(releaseHold).toHaveBeenCalledTimes(2);

    push({ ...QUINN, since: at(14, 30), takenFromUid: ME.uid, takenFromName: ME.name });
    await releaseAllEditHolds();
    expect(releaseHold).toHaveBeenCalledTimes(2);
    expect(withdrawAsk).not.toHaveBeenCalled();

    // A release that fails (Firestore unreachable) does not stop sign-out.
    push({ ...ME, since: at(14, 32) });
    vi.mocked(releaseHold).mockRejectedValueOnce(new Error('unavailable'));
    await expect(releaseAllEditHolds()).resolves.toEqual([expect.objectContaining({ status: 'rejected' })]);
    expect(releaseHold).toHaveBeenCalledTimes(3);

    push({ ...QUINN, since: at(14, 40), ask: { ...ME, at: at(14, 45) } });
    view.unmount();
    expect(withdrawAsk).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
    expect(releaseHold).toHaveBeenCalledTimes(3);
  });
});
