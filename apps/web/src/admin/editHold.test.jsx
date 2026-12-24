import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { releaseAllEditHolds } from '../lib/editHoldRegistry.js';
import EditorDisclosure from './components/EditorDisclosure.jsx';
import EditHoldAsks from './editHoldAsks.jsx';
import { AGENT_EDIT_FLAG } from './agentBrowser.js';
import { CHECK_WAIT_MS, EditHold } from './editHold.jsx';
import { useEditHoldCanSave, useEditHoldLocked } from './editHoldContext.js';
import {
  accountName, answerCheck, askHold, claimAdopts, claimHold, giveHold, keepHold, leaveHold, newInstance, sendHoldExit, subscribeHold,
} from './editHoldSource.js';

// Made-up people: this tab's (Rowan) and another organizer (Quinn).
const ME = { uid: 'rowan', name: 'Rowan Field', tab: 'tab-1', instance: 'editor-1' };
const QUINN = { uid: 'quinn', name: 'Quinn Ash', tab: 'tab-9', instance: 'editor-9' };

vi.mock('./editHoldSource.js', () => ({
  holdOwner: () => ({ uid: 'rowan' }),
  newInstance: vi.fn(),
  openInstance: () => () => {},
  isMine: (entry, instance) => Boolean(entry && entry.uid === 'rowan' && entry.tab === 'tab-1' && entry.instance === instance),
  claimAdopts: vi.fn(),
  // A closed editor of this tab (editor-0 in tab-1), or one the claim wrote over (written-over).
  predatesClaim: (held) => Boolean(held && held.uid === 'rowan'
    && ((held.tab === 'tab-1' && held.instance === 'editor-0') || held.instance === 'written-over')),
  claimHold: vi.fn(),
  askHold: vi.fn(),
  keepHold: vi.fn(),
  giveHold: vi.fn(),
  leaveHold: vi.fn(),
  sendHoldExit: vi.fn(),
  subscribeHold: vi.fn(),
  accountName: vi.fn(),
  answerCheck: vi.fn(),
}));

const at = (hours, minutes) => {
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return { toDate: () => date };
};

let push;
beforeEach(() => {
  for (const write of [claimHold, askHold, keepHold, giveHold, leaveHold, answerCheck]) {
    vi.mocked(write).mockReset().mockResolvedValue(undefined);
  }
  vi.mocked(newInstance).mockReset().mockReturnValue('editor-1');
  // As claimHold: Rowan's hold from another tab or an earlier load is taken over.
  vi.mocked(claimAdopts).mockReset().mockImplementation((held) => held.uid === 'rowan' && (held.tab !== 'tab-1' || held.instance === 'editor-0'));
  vi.mocked(sendHoldExit).mockReset();
  vi.mocked(accountName).mockReset().mockResolvedValue(null);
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
  it('lets a save through while the first check is still out, so an early click is not lost', async () => {
    const onSubmit = vi.fn();
    await open({ onSubmit });
    expect(screen.getByText('Checking whether anyone else is editing this…')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
  it('keeps what the outer hold locks locked inside an inner hold that is off', async () => {
    function Probe() {
      return <p>{`locked ${useEditHoldLocked()}, can save ${useEditHoldCanSave()}`}</p>;
    }
    render(<EditHold holdKey="cmsPages/home"><EditHold holdKey={null}><Probe /></EditHold></EditHold>);
    await act(async () => {});
    push({ ...QUINN, since: at(9, 5) });
    expect(screen.getByText('locked true, can save false')).toBeInTheDocument();
    push({ ...ME, since: at(9, 5) });
    expect(screen.getByText('locked false, can save true')).toBeInTheDocument();
  });
  it('gives each open its own id, so the release from an open React ran twice ends only that open\'s hold', async () => {
    vi.mocked(newInstance).mockReturnValueOnce('editor-0').mockReturnValue('editor-1');
    render(<StrictMode><Editor /></StrictMode>);
    await act(async () => {});
    expect(leaveHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-0');
    expect(leaveHold).not.toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
    expect(claimHold).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1');
    push({ ...ME, since: at(9, 0) });
    expect(screen.getByText('You are editing this. Anyone else who opens it can only read it.')).toBeInTheDocument();
  });
  it('holds a record no one holds, and lets the holder save', async () => {
    const onSubmit = vi.fn();
    await open({ onSubmit });
    expect(claimHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
    push({ ...ME, since: at(14, 14) });
    expect(screen.getByText('You are editing this. Anyone else who opens it can only read it.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('keeps the editor enabled between a successful claim and its listener update', async () => {
    let finishClaim;
    vi.mocked(claimHold).mockImplementation(() => new Promise((resolve) => { finishClaim = resolve; }));
    await open();
    push(null);
    const title = screen.getByLabelText('Title');
    expect(title).toBeEnabled();

    await act(async () => finishClaim(true));
    expect(title).toBeEnabled();

    push({ ...ME, since: at(14, 14) });
    expect(screen.getByText('You are editing this. Anyone else who opens it can only read it.')).toBeInTheDocument();
    push(null);
    expect(screen.getByRole('status')).toHaveTextContent('No one is editing this now.');
  });

  it('keeps the editor enabled and its collapsed parts closed while the claim writes over the person\'s earlier hold', async () => {
    let finishClaim;
    vi.mocked(claimHold).mockImplementation(() => new Promise((resolve) => { finishClaim = resolve; }));
    render(
      <EditHold holdKey="cmsUpdates/u1">
        <label>Title<input defaultValue="Draft title" /></label>
        <EditorDisclosure title="Block settings"><p>Block type</p></EditorDisclosure>
      </EditHold>,
    );
    await act(async () => {});
    // The release from the page this one replaced has not landed yet.
    push({ ...ME, tab: 'tab-0', instance: 'editor-0', since: at(14, 10), away: true });
    expect(screen.getByLabelText('Title')).toBeEnabled();
    expect(screen.getByText('Block type')).not.toBeVisible();
    expect(screen.queryByText(/Read only/)).toBeNull();

    await act(async () => finishClaim(true));
    expect(screen.getByLabelText('Title')).toBeEnabled();
    push({ ...ME, since: at(14, 14) });
    expect(screen.getByText('You are editing this. Anyone else who opens it can only read it.')).toBeInTheDocument();
  });

  it('keeps a reopened editor enabled when a delivery after its claim still shows the closed editor\'s hold', async () => {
    let finishClaim;
    vi.mocked(claimHold).mockImplementation(() => new Promise((resolve) => { finishClaim = resolve; }));
    await open();
    await act(async () => finishClaim(true));
    // The editor this tab closed a moment ago still holds it in this delivery.
    push({ ...ME, instance: 'editor-0', since: at(14, 10) });
    expect(screen.getByLabelText('Title')).toBeEnabled();
    expect(screen.queryByText(/Read only/)).toBeNull();
    push({ ...ME, since: at(14, 14) });
    expect(screen.getByText('You are editing this. Anyone else who opens it can only read it.')).toBeInTheDocument();
  });

  it('keeps a reopened editor enabled when the hold its claim wrote over is delivered as away after the claim', async () => {
    vi.mocked(claimHold).mockResolvedValue(true);
    await open();
    push({ ...ME, tab: 'tab-0', instance: 'written-over', since: at(14, 10), away: true });
    expect(screen.getByLabelText('Title')).toBeEnabled();
    expect(screen.queryByText(/Read only/)).toBeNull();
    push({ ...ME, since: at(14, 14) });
    expect(screen.getByText('You are editing this. Anyone else who opens it can only read it.')).toBeInTheDocument();
  });

  it('still reads the same person\'s hold from another tab, delivered after the claim, as theirs', async () => {
    vi.mocked(claimHold).mockResolvedValue(true);
    await open();
    push({ ...ME, tab: 'tab-0', instance: 'editor-0', since: at(14, 16) });
    expect(screen.getByLabelText('Title')).toBeDisabled();
    expect(screen.getByText(/Read only\. You are editing this in another tab\./)).toBeInTheDocument();
  });

  it('still locks the editor for another person\'s hold, or an open editor in this tab, while the claim is out', async () => {
    vi.mocked(claimHold).mockImplementation(() => new Promise(() => {}));
    await open();
    push({ ...QUINN, since: at(14, 14) });
    expect(screen.getByLabelText('Title')).toBeDisabled();
    expect(screen.getByText('Read only. Quinn Ash is editing this.')).toBeInTheDocument();
    push({ ...ME, instance: 'editor-2', since: at(14, 14) });
    expect(screen.getByLabelText('Title')).toBeDisabled();
  });

  it('shows a reader who holds it and since when, read-only, and sends an ask', async () => {
    await open();
    push({ ...QUINN, since: at(14, 14) });
    expect(screen.getByRole('status')).toHaveTextContent('Quinn Ash is editing this. You can read it but not change it. They have had it open since 2:14 PM.');
    expect(screen.getByText('Read only. Quinn Ash is editing this.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Quinn Ash is editing this.' })).toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    await press('Ask to edit');
    expect(askHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
    push({ ...QUINN, since: at(14, 14), ask: { ...ME, at: at(14, 20) } });
    expect(screen.getByRole('status')).toHaveTextContent('You asked to edit. Waiting for Quinn Ash to answer.');
    expect(screen.queryByRole('button', { name: 'Ask to edit' })).toBeNull();

    push({ ...QUINN, since: at(14, 14), ask: { ...ME, at: at(14, 20) }, answer: 'keep' });
    expect(screen.getByRole('status')).toHaveTextContent('Quinn Ash is still editing.');
    await press('Take over');
    await press('Take over');
    expect(claimHold).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1', { takeOver: true });

    push({ ...ME, since: at(14, 30), takenFromUid: QUINN.uid, takenFromName: QUINN.name });
    expect(screen.getByLabelText('Title')).toBeEnabled();
  });

  it('answers a press on a locked control by moving focus to the reason once, and moves the bar each time', async () => {
    const onSubmit = vi.fn();
    await open({ onSubmit });
    push({ ...QUINN, since: at(14, 14) });
    const bar = screen.getByRole('region', { name: 'Quinn Ash is editing this.' });
    expect(bar).not.toHaveAttribute('data-nudge');
    fireEvent.pointerUp(screen.getByLabelText('Title'));
    const message = screen.getByRole('status');
    expect(message).toHaveFocus();
    expect(bar).toHaveAttribute('data-nudge', '1');
    // The screen reader has heard the reason; a second press only moves the bar.
    message.blur();
    fireEvent.pointerUp(screen.getByRole('button', { name: 'Save' }));
    expect(message).not.toHaveFocus();
    expect(bar).toHaveAttribute('data-nudge', '0');
    expect(onSubmit).not.toHaveBeenCalled();
    // A new reason is said again.
    push({ ...QUINN, since: at(14, 14), ask: { ...ME, at: at(14, 20) } });
    fireEvent.pointerUp(screen.getByLabelText('Title'));
    expect(screen.getByRole('status')).toHaveFocus();
  });

  it('answers a refused save of whoever lost it the same way, and leaves their text alone', async () => {
    await open();
    push({ ...ME, since: at(14, 14) });
    push({ ...QUINN, since: at(14, 30), takenFromUid: ME.uid, takenFromName: ME.name });
    const title = screen.getByLabelText('Title');
    fireEvent.pointerUp(title);
    expect(title).not.toHaveFocus();
    expect(screen.getByRole('alert')).not.toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toHaveFocus();
  });

  it('takes over in one step after a confirmation that says what happens to the other person', async () => {
    await open();
    push({ ...QUINN, since: at(14, 14) });
    await press('Take over');
    expect(claimHold).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Take over from Quinn Ash? Quinn Ash’s editor stops saving at once. Anything they typed and did not save stays on their screen for them to copy.');
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    await press('Keep reading');
    expect(screen.getByRole('status')).toHaveTextContent('Quinn Ash is editing this.');
    expect(screen.getByRole('button', { name: 'Ask to edit' })).toBeInTheDocument();

    await press('Take over');
    screen.getByRole('button', { name: 'Take over' }).focus();
    await press('Take over');
    expect(claimHold).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1', { takeOver: true });
    push({ ...ME, since: at(14, 30), takenFromUid: QUINN.uid, takenFromName: QUINN.name });
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByText('You are editing this. Anyone else who opens it can only read it.')).toHaveFocus();
    expect(screen.getByLabelText('Title')).toBeEnabled();
  });

  it('keeps the bar with its editor, in a modal dialog or a hidden tab panel', async () => {
    const listeners = [];
    vi.mocked(subscribeHold).mockImplementation((key, onNext) => {
      listeners.push(onNext);
      return () => {};
    });
    render(
      <>
        <dialog open data-testid="panel"><Editor /></dialog>
        <div hidden data-testid="tab"><EditHold holdKey="cmsUpdates/u2"><input aria-label="Banner" /></EditHold></div>
      </>,
    );
    await act(async () => {});
    act(() => listeners.forEach((onNext) => onNext({ ...QUINN, since: at(9, 5) })));
    const [inPanel, inTab] = screen.getAllByRole('region', { hidden: true });
    expect(screen.getByTestId('panel')).toContainElement(inPanel);
    expect(screen.getByTestId('tab')).toContainElement(inTab);
    expect(screen.getAllByRole('region')).toEqual([inPanel]);
  });

  it('shows an ask for a record held in a hidden part of the page in the shell, and answers it there', async () => {
    render(
      <>
        <EditHoldAsks />
        <div hidden><EditHold holdKey="cmsContent/hero" label="the home page image"><input aria-label="Image" /></EditHold></div>
      </>,
    );
    await act(async () => {});
    push({ ...ME, since: at(14, 14) });
    expect(screen.queryByRole('region', { name: 'Edit request' })).toBeNull();
    push({ ...ME, since: at(14, 14), ask: { ...QUINN, at: at(14, 20) } });
    expect(screen.getByRole('region', { name: 'Edit request' })).toHaveTextContent(
      'Quinn Ash wants to edit the home page image. It is open in a part of this page you are not viewing.',
    );
    await press('Give it to Quinn Ash');
    expect(giveHold).toHaveBeenCalledWith('cmsContent/hero', 'editor-1', expect.objectContaining({ uid: 'quinn' }));
    push({ ...ME, since: at(14, 14), ask: { ...QUINN, at: at(14, 20) }, answer: 'keep' });
    expect(screen.queryByRole('region', { name: 'Edit request' })).toBeNull();
  });

  it('holds both answers in the shell while one is being written', async () => {
    vi.mocked(giveHold).mockReturnValue(new Promise(() => {}));
    render(
      <>
        <EditHoldAsks />
        <div hidden><EditHold holdKey="cmsContent/hero" label="the home page image"><input aria-label="Image" /></EditHold></div>
      </>,
    );
    await act(async () => {});
    push({ ...ME, since: at(14, 14), ask: { ...QUINN, at: at(14, 20) } });
    await press('Give it to Quinn Ash');
    expect(screen.getByRole('button', { name: 'Give it to Quinn Ash' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Keep editing' })).toBeDisabled();
    expect(keepHold).not.toHaveBeenCalled();
  });

  it('stacks the bars in sight in page order and gives their total height, while a hidden bar gives none', async () => {
    const listeners = [];
    vi.mocked(subscribeHold).mockImplementation((key, onNext) => {
      listeners.push(onNext);
      return () => {};
    });
    const observed = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { observed.push(callback); }
      observe() {}
      disconnect() {}
    });
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function rectsOf() {
      return this.closest('[hidden]') ? [] : [{}];
    });
    const sizes = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function heightOf() {
      if (this.closest('[hidden]')) return 0;
      return this.closest('[data-testid="image"]') ? 60 : 48;
    });
    const height = () => document.documentElement.style.getPropertyValue('--admin-hold-bar-height');
    const view = render(
      <>
        <Editor />
        <div data-testid="image"><EditHold holdKey="cmsContent/hero"><input aria-label="Image" /></EditHold></div>
        <div hidden><EditHold holdKey="cmsContent/logo"><input aria-label="Logo" /></EditHold></div>
      </>,
    );
    await act(async () => {});
    act(() => listeners.forEach((onNext) => onNext({ ...QUINN, since: at(9, 5) })));
    expect(screen.getAllByRole('region', { hidden: true })).toHaveLength(3);
    // Two bars on screen stack, so neither covers the other's buttons
    // (#2071): the second sits after the first, and the page makes room for
    // both. The one that starts hidden gives nothing.
    const [first, second] = screen.getAllByRole('region', { hidden: true });
    const offset = (bar) => bar.style.getPropertyValue('--admin-float-offset');
    expect(height()).toBe('108px');
    expect([offset(first), offset(second)]).toEqual(['0px', '48px']);
    // The image's task is switched away while the other bar stays on screen.
    screen.getByTestId('image').hidden = true;
    act(() => observed.forEach((callback) => callback([])));
    // observeSize places the bars at the next frame (#1419).
    await act(() => new Promise((resolve) => { requestAnimationFrame(resolve); }));
    expect(height()).toBe('48px');
    expect([offset(first), offset(second)]).toEqual(['0px', '']);
    view.unmount();
    expect(height()).toBe('');
    sizes.mockRestore();
    rects.mockRestore();
    vi.unstubAllGlobals();
  });

  it('stacks bars that mount only once their hold is known, as in a read-only automated browser (issue 2071)', async () => {
    // An automated browser reads until Edit (#1974): barred while the holds
    // load, with nothing to say yet, so each bar mounts a commit later.
    const webdriver = Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver');
    Object.defineProperty(Navigator.prototype, 'webdriver', { configurable: true, get: () => true });
    const listeners = [];
    vi.mocked(subscribeHold).mockImplementation((key, onNext) => {
      listeners.push(onNext);
      return () => {};
    });
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}]);
    const sizes = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(56);
    render(
      <>
        <EditHold holdKey="cmsContent/attendees"><input aria-label="Attendees" /></EditHold>
        <EditHold holdKey="cmsContent/speakers"><input aria-label="Speakers" /></EditHold>
      </>,
    );
    await act(async () => {});
    // Nothing to say while the holds load: no bar yet.
    expect(screen.queryAllByRole('region', { hidden: true })).toHaveLength(0);
    act(() => listeners.forEach((onNext) => onNext(null)));
    const bars = screen.getAllByRole('region', { hidden: true });
    expect(bars.map((bar) => bar.textContent)).toEqual([expect.stringContaining('No one is editing this now.'), expect.stringContaining('No one is editing this now.')]);
    expect(bars.map((bar) => bar.style.getPropertyValue('--admin-float-offset'))).toEqual(['0px', '56px']);
    expect(document.documentElement.style.getPropertyValue('--admin-hold-bar-height')).toBe('112px');
    sizes.mockRestore();
    rects.mockRestore();
    vi.unstubAllGlobals();
    if (webdriver) Object.defineProperty(Navigator.prototype, 'webdriver', webdriver);
    else delete Navigator.prototype.webdriver;
  });

  it('leaves an ask in the bar when the bar is in sight', async () => {
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}]);
    render(<><EditHoldAsks /><Editor /></>);
    await act(async () => {});
    push({ ...ME, since: at(14, 14), ask: { ...QUINN, at: at(14, 20) } });
    expect(screen.getByRole('alert')).toHaveTextContent('Quinn Ash wants to edit this.');
    expect(screen.queryByRole('region', { name: 'Edit request' })).toBeNull();
    rects.mockRestore();
  });

  it('asks the holder, who gives it or keeps editing', async () => {
    await open();
    push({ ...ME, since: at(14, 14) });
    push({ ...ME, since: at(14, 14), ask: { ...QUINN, at: at(14, 20) } });
    expect(screen.getByRole('alert')).toHaveTextContent('Quinn Ash wants to edit this.');
    await press('Keep editing');
    expect(keepHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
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
    expect(screen.getByRole('alert')).toHaveTextContent('You gave this to Quinn Ash. Your changes here are not saved. Copy anything you need.');
    push({ ...QUINN, since: at(14, 30), takenFromUid: ME.uid, takenFromName: ME.name });
    expect(screen.getByRole('alert')).toHaveTextContent('Quinn Ash took over editing at 2:30 PM. Your changes here are not saved. Copy anything you need.');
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

  it('names a person with no display name by their account, else as another organizer, and the same person in another tab as you', async () => {
    vi.mocked(accountName).mockImplementation(async (uid) => (uid === 'kit' ? 'kit@example.test' : null));
    await open();
    push({ uid: 'kit', tab: 'tab-3', since: at(9, 5) });
    await act(async () => {});
    expect(screen.getByRole('status')).toHaveTextContent('kit@example.test is editing this.');
    expect(screen.getByRole('status')).toHaveTextContent('They have had it open since 9:05 AM.');
    push({ uid: 'sky', tab: 'tab-4', since: at(9, 5) });
    await act(async () => {});
    expect(screen.getByRole('status')).toHaveTextContent('Another organizer is editing this.');
    expect(accountName).toHaveBeenCalledTimes(2);
    push({ ...ME, tab: 'tab-2', since: at(8, 0) });
    expect(screen.getByRole('status')).toHaveTextContent('You are editing this in another tab. This tab can only read it. That tab has had it open since 8:00 AM.');
    expect(accountName).toHaveBeenCalledTimes(2);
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

  it('takes back a take over or an ask that lands after the editor closed', async () => {
    let finish;
    const view = await open();
    push({ ...QUINN, since: at(9, 5) });
    await press('Ask to edit');
    push({ ...QUINN, since: at(9, 5), ask: { ...ME, at: at(9, 6) } });
    vi.mocked(claimHold).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await press('Take over');
    fireEvent.click(screen.getByRole('button', { name: 'Take over' }));
    await act(async () => {});
    view.unmount();
    expect(leaveHold).toHaveBeenCalledTimes(1);
    await act(async () => finish(true));
    expect(leaveHold).toHaveBeenCalledTimes(2);
    expect(leaveHold).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1');
  });

  it('opens read-only in an automated browser on a live site, and holds only on Edit or with the session flag', async () => {
    const webdriver = Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver');
    Object.defineProperty(Navigator.prototype, 'webdriver', { configurable: true, get: () => true });
    try {
      const onSubmit = vi.fn();
      const view = await open({ onSubmit });
      expect(claimHold).not.toHaveBeenCalled();
      // Locked before the first snapshot too, so nothing saves unheld.
      expect(screen.getByLabelText('Title')).toBeDisabled();
      fireEvent.submit(screen.getByLabelText('Title').form);
      expect(onSubmit).not.toHaveBeenCalled();
      // A restore before Edit stays read-only.
      act(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      expect(claimHold).not.toHaveBeenCalled();
      push(null);
      expect(screen.getByRole('status')).toHaveTextContent('No one is editing this now.');
      expect(screen.getByLabelText('Title')).toBeDisabled();
      await press('Edit');
      expect(claimHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
      // After Edit, a restore from the back-forward cache claims again.
      vi.mocked(claimHold).mockClear();
      await act(async () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      expect(claimHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
      view.unmount();
      vi.mocked(claimHold).mockClear();
      sessionStorage.setItem(AGENT_EDIT_FLAG, '1');
      await open();
      expect(claimHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
    } finally {
      sessionStorage.removeItem(AGENT_EDIT_FLAG);
      if (webdriver) Object.defineProperty(Navigator.prototype, 'webdriver', webdriver);
      else delete Navigator.prototype.webdriver;
    }
  });

  it('treats a hold an agent reader is given as Edit, and unlocks it when the check fails', async () => {
    const webdriver = Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver');
    Object.defineProperty(Navigator.prototype, 'webdriver', { configurable: true, get: () => true });
    try {
      const view = await open();
      push({ ...QUINN, since: at(9, 5), ask: ME });
      push({ ...ME, since: at(9, 6), handedOver: true });
      expect(screen.getByLabelText('Title')).not.toBeDisabled();
      await act(async () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      expect(claimHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1');
      view.unmount();
      let fail;
      vi.mocked(subscribeHold).mockImplementation((key, onNext, onError) => { fail = () => act(() => onError(new Error('offline'))); return () => {}; });
      await open();
      expect(screen.getByLabelText('Title')).toBeDisabled();
      fail();
      expect(screen.getByLabelText('Title')).not.toBeDisabled();
    } finally {
      if (webdriver) Object.defineProperty(Navigator.prototype, 'webdriver', webdriver);
      else delete Navigator.prototype.webdriver;
    }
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

  it('leaves the hold on close and sign-out, sends a request that outlives the page on exit, and sign-out goes on when leaving fails', async () => {
    const view = await open();
    push({ ...ME, since: at(14, 14) });
    window.dispatchEvent(new Event('pagehide'));
    expect(sendHoldExit).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1', 'release');
    expect(leaveHold).not.toHaveBeenCalled();
    vi.mocked(leaveHold).mockRejectedValueOnce(new Error('unavailable'));
    await expect(releaseAllEditHolds()).resolves.toEqual([expect.objectContaining({ status: 'rejected' })]);
    expect(leaveHold).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(leaveHold).toHaveBeenCalledTimes(2);
    expect(leaveHold).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1');
    await releaseAllEditHolds();
    expect(leaveHold).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event('pagehide'));
    expect(sendHoldExit).toHaveBeenCalledTimes(1);
  });

  it('marks the holder away while its tab is hidden and back when it shows again', async () => {
    const hidden = vi.spyOn(document, 'visibilityState', 'get');
    try {
      await open();
      push({ ...QUINN, since: at(9, 5) });
      hidden.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(sendHoldExit).not.toHaveBeenCalled();

      // The record reaches this tab while it is hidden (a give, or a claim
      // in a background tab): it is marked away at once.
      push({ ...ME, since: at(9, 6), handedOver: true });
      expect(sendHoldExit).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1', 'away');
      push({ ...ME, since: at(9, 6), away: true });
      hidden.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(sendHoldExit).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1', 'back');
      push({ ...ME, since: at(9, 6) });
      hidden.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      hidden.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      // That away mark lands after the tab is shown again, and is cleared.
      push({ ...ME, since: at(9, 6), away: true });
      expect(sendHoldExit.mock.calls.map((call) => call[2])).toEqual(['away', 'back', 'away', 'back']);
    } finally {
      hidden.mockRestore();
    }
  });

  it('shows a reader that the holder is away, and the reader can take over', async () => {
    await open();
    push({ ...QUINN, since: at(9, 7), away: true });
    expect(screen.getByRole('status')).toHaveTextContent('Quinn Ash is away. Quinn Ash is not on this page now. Take over to edit it; they will be told.');
    expect(screen.getByText('Read only. Quinn Ash is away.')).toBeInTheDocument();
    await press('Take over');
    await press('Take over');
    expect(claimHold).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1', { takeOver: true });
  });

  describe('a holder whose tab may be gone (issue 2582)', () => {
    const held = { ...QUINN, answers: true, since: at(9, 5) };
    const checked = { ...held, check: at(9, 30) };
    const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    beforeEach(() => {
      vi.useFakeTimers();
      vi.mocked(claimHold).mockResolvedValue('checking');
    });
    afterEach(() => vi.useRealTimers());

    async function openChecking() {
      const view = await open();
      push(held);
      push(checked);
      return view;
    }

    it('says it is checking, readable at once, then replaces a holder who does not answer', async () => {
      await openChecking();
      expect(screen.getByRole('status')).toHaveTextContent('Quinn Ash is editing this. You can read it but not change it. Checking if they are still here…');
      expect(screen.getByLabelText('Title')).toBeDisabled();
      await wait(CHECK_WAIT_MS - 1);
      expect(claimHold).toHaveBeenCalledTimes(1);
      vi.mocked(claimHold).mockResolvedValue(true);
      await wait(1);
      expect(claimHold).toHaveBeenLastCalledWith('cmsUpdates/u1', 'editor-1', { unanswered: 'editor-9' });
      // The bar keeps its words, and so its height, until it leaves.
      expect(screen.getByRole('status')).toHaveTextContent('Checking if they are still here');
      push({ ...ME, since: at(9, 31), unanswered: true, takenFromUid: 'quinn' });
      expect(screen.getByLabelText('Title')).toBeEnabled();
      expect(screen.queryByRole('region')).toBeNull();
    });

    it('stops checking when the holder answers, and keeps Take over', async () => {
      await openChecking();
      push(held);
      expect(screen.getByRole('status')).toHaveTextContent('They have had it open since 9:05 AM.');
      expect(screen.getByRole('button', { name: 'Take over' })).toBeEnabled();
      await wait(CHECK_WAIT_MS * 2);
      expect(claimHold).toHaveBeenCalledTimes(1);
    });

    it('keeps the record read-only when the claim after the check cannot be written', async () => {
      await openChecking();
      vi.mocked(claimHold).mockRejectedValue(new Error('offline'));
      await wait(CHECK_WAIT_MS);
      expect(screen.getByLabelText('Title')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Take over' })).toBeEnabled();
    });

    it('gives nothing away by itself when the holder answered just as the wait ended', async () => {
      await openChecking();
      vi.mocked(claimHold).mockResolvedValue(false);
      await wait(CHECK_WAIT_MS);
      push(held);
      vi.mocked(claimHold).mockResolvedValue(true);
      push({ ...ME, since: at(9, 31), takenFromUid: 'quinn' });
      push({ ...ME, since: at(9, 31), takenFromUid: 'quinn', ask: { ...QUINN, at: at(9, 32) } });
      await act(async () => {});
      expect(giveHold).not.toHaveBeenCalled();
      expect(screen.getByRole('region', { name: 'Quinn Ash wants to edit this.' })).toBeInTheDocument();
    });

    const comesBack = { ...ME, answers: true, since: at(9, 31), unanswered: true, takenFromUid: 'quinn', ask: { ...QUINN, answers: true, at: at(9, 32) } };
    async function replaceQuinn() {
      await openChecking();
      vi.mocked(claimHold).mockResolvedValue(true);
      await wait(CHECK_WAIT_MS);
      push({ ...ME, since: at(9, 31), unanswered: true, takenFromUid: 'quinn' });
    }

    it('gives the record back when the silent holder returns before anything changed', async () => {
      await replaceQuinn();
      push(comesBack);
      await act(async () => {});
      expect(giveHold).toHaveBeenCalledWith('cmsUpdates/u1', 'editor-1', comesBack.ask);
      push({ ...held, handedOver: true, takenFromUid: 'rowan' });
      expect(screen.getByRole('region', { name: 'Quinn Ash is editing this.' })).toBeInTheDocument();
      expect(screen.getByLabelText('Title')).toBeDisabled();
    });

    it.each([
      ['typing', () => fireEvent.input(screen.getByLabelText('Title'), { target: { value: 'New title' } })],
      ['a key the rich text editor handles', () => fireEvent.keyDown(screen.getByLabelText('Title'), { key: 'Enter' })],
      ['a Tab in the rich text editor', () => {
        screen.getByLabelText('Title').setAttribute('contenteditable', 'true');
        fireEvent.keyDown(screen.getByLabelText('Title'), { key: 'Tab' });
      }],
      ['a cut', () => fireEvent.cut(screen.getByLabelText('Title'))],
      ['a paste', () => fireEvent.paste(screen.getByLabelText('Title'))],
      ['a drop', () => fireEvent.drop(screen.getByLabelText('Title'))],
      ['a button press', () => fireEvent.click(screen.getByRole('button', { name: 'Save' }))],
    ])('asks instead once %s may have changed the record', async (_name, change) => {
      await replaceQuinn();
      change();
      push(comesBack);
      await act(async () => {});
      expect(giveHold).not.toHaveBeenCalled();
      expect(screen.getByRole('region', { name: 'Quinn Ash wants to edit this.' })).toBeInTheDocument();
    });

    it('asks instead when something was typed before the first check came back', async () => {
      await open();
      fireEvent.input(screen.getByLabelText('Title'), { target: { value: 'New title' } });
      push(held);
      push(checked);
      vi.mocked(claimHold).mockResolvedValue(true);
      await wait(CHECK_WAIT_MS);
      push({ ...ME, since: at(9, 31), unanswered: true, takenFromUid: 'quinn' });
      push(comesBack);
      await act(async () => {});
      expect(giveHold).not.toHaveBeenCalled();
      expect(screen.getByRole('region', { name: 'Quinn Ash wants to edit this.' })).toBeInTheDocument();
    });

    it('keeps words typed while the record goes back on screen to copy', async () => {
      await replaceQuinn();
      vi.mocked(giveHold).mockReturnValue(new Promise(() => {}));
      push(comesBack);
      await act(async () => {});
      expect(giveHold).toHaveBeenCalled();
      fireEvent.input(screen.getByLabelText('Title'), { target: { value: 'New title' } });
      push({ ...held, handedOver: true, takenFromUid: 'rowan' });
      expect(screen.getByLabelText('Title')).toBeEnabled();
      expect(screen.getByRole('alert')).toHaveTextContent('Your changes here are not saved. Copy anything you need.');
    });

    it('keeps the check of the record opened next when the claim on the one before ends late', async () => {
      vi.mocked(newInstance).mockReturnValueOnce('editor-1').mockReturnValue('editor-2');
      const editor = (key) => <EditHold holdKey={key}><label>Title<input /></label></EditHold>;
      const { rerender } = render(editor('cmsPages/a'));
      await act(async () => {});
      push(held);
      push(checked);
      let endFirst;
      vi.mocked(claimHold).mockReturnValueOnce(new Promise((resolve) => { endFirst = resolve; }));
      await wait(CHECK_WAIT_MS);
      rerender(editor('cmsPages/b'));
      await act(async () => {});
      push(held);
      push(checked);
      await act(async () => endFirst(false));
      vi.mocked(claimHold).mockClear();
      await wait(CHECK_WAIT_MS);
      expect(claimHold).toHaveBeenCalledExactlyOnceWith('cmsPages/b', 'editor-2', { unanswered: 'editor-9' });
    });

    it('answers a check as the holder, and asks once to have the record back after missing one', async () => {
      vi.mocked(claimHold).mockResolvedValue(true);
      await open();
      push({ ...ME, answers: true, since: at(9, 0) });
      expect(answerCheck).not.toHaveBeenCalled();
      push({ ...ME, answers: true, since: at(9, 0), check: at(9, 30) });
      expect(answerCheck).toHaveBeenCalledExactlyOnceWith('cmsUpdates/u1');
      await act(async () => {});

      const taken = { ...held, unanswered: true, takenFromUid: 'rowan' };
      push(taken);
      await act(async () => {});
      push({ ...taken, away: true });
      await act(async () => {});
      expect(askHold).toHaveBeenCalledExactlyOnceWith('cmsUpdates/u1', 'editor-1');
      // Given back, then lost to the same editor once more.
      push({ ...ME, answers: true, handedOver: true, since: at(9, 40) });
      push(taken);
      await act(async () => {});
      expect(askHold).toHaveBeenCalledTimes(2);
    });

    it('does not ask back after a take over the other person chose', async () => {
      await open();
      push({ ...ME, answers: true, since: at(9, 0) });
      push({ ...held, takenFromUid: 'rowan' });
      await act(async () => {});
      expect(askHold).not.toHaveBeenCalled();
    });
  });

  it('lets a disclosure open after the hold is lost', async () => {
    const onToggle = vi.fn();
    render(
      <EditHold holdKey="cmsUpdates/u1">
        <form><button type="button" aria-expanded="false" onClick={onToggle}>Section</button><button type="button" onClick={onToggle}>Delete</button></form>
      </EditHold>,
    );
    await act(async () => {});
    push({ ...ME, since: at(14, 14) });
    push({ ...QUINN, since: at(14, 30), takenFromUid: ME.uid, takenFromName: ME.name });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onToggle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Section' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('shows a reader every collapsed part, and the holder the parts as they chose', async () => {
    render(
      <EditHold holdKey="cmsUpdates/u1">
        <EditorDisclosure title="Section settings"><p>Hidden setting</p></EditorDisclosure>
      </EditHold>,
    );
    await act(async () => {});
    push({ ...ME, since: at(14, 14) });
    expect(screen.getByText('Hidden setting')).not.toBeVisible();
    push({ ...QUINN, since: at(14, 30), takenFromUid: ME.uid, takenFromName: ME.name });
    expect(screen.getByText('Hidden setting')).not.toBeVisible();
    push(null);
    vi.mocked(subscribeHold).mockImplementation((key, onNext) => {
      push = (hold) => act(() => onNext(hold));
      return () => {};
    });
    render(
      <EditHold holdKey="cmsUpdates/u2">
        <EditorDisclosure title="Other settings"><p>Reader setting</p></EditorDisclosure>
      </EditHold>,
    );
    await act(async () => {});
    push({ ...QUINN, since: at(9, 5) });
    expect(screen.getByText('Reader setting')).toBeVisible();
    expect(screen.getByRole('button', { name: /Other settings/ })).toHaveAttribute('aria-expanded', 'true');
  });
});
