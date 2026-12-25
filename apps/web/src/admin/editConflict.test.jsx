import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EditConflictNotice, openedValues, useEditConflict } from './editConflict.jsx';

const conflictError = Object.assign(new Error('title: changed since you opened it.'), {
  status: 409,
  code: 'edit-conflict',
  conflict: { fields: ['title'], updatedBy: 'catherine@example.org', updatedAt: '2026-12-02T19:14:00.000Z' },
});

describe('openedValues', () => {
  it('sends the opened values, with Firestore times as ISO strings', () => {
    const publishAt = { toDate: () => new Date('2026-05-14T09:00:00Z') };
    expect(openedValues({ title: 'Venue', publishAt, tags: ['a'] }, ['title', 'publishAt', 'tags', 'body'])).toEqual({
      title: 'Venue', publishAt: '2026-05-14T09:00:00.000Z', tags: ['a'], body: undefined,
    });
  });
});

describe('useEditConflict', () => {
  it('keeps the record as opened while the listener moves on, and captures only edit conflicts', () => {
    const { result } = renderHook(() => useEditConflict());
    expect(result.current.expected(['title'])).toBeUndefined();
    // A listener reports each change as a new record; the opened one stays.
    let row = { title: 'Opened title' };
    act(() => result.current.adopt(row));
    row = { title: 'Changed by another editor' };
    expect(result.current.expected(['title'])).toEqual({ title: 'Opened title' });

    let captured;
    act(() => { captured = result.current.capture(Object.assign(new Error('x'), { status: 409, code: 'stale-confirmation' })); });
    expect(captured).toBe(false);
    act(() => { captured = result.current.capture(conflictError); });
    expect(captured).toBe(true);
    expect(result.current.conflict).toMatchObject({ fields: ['title'], updatedBy: 'catherine@example.org' });
    act(() => result.current.adopt({ title: 'Latest' }));
    expect(result.current.conflict).toBeNull();
    // A save of one field moves only that field and leaves a shown conflict alone.
    act(() => { result.current.capture(conflictError); });
    act(() => result.current.merge({ title: 'Saved' }));
    expect(result.current.expected(['title'])).toEqual({ title: 'Saved' });
    expect(result.current.conflict).not.toBeNull();
  });

  it('overrule takes only the refused fields as opened, so a field left alone still keeps a newer value', () => {
    const { result } = renderHook(() => useEditConflict());
    act(() => result.current.adopt({ title: 'Opened', body: 'Opened body', draft: { subject: 'S0', message: 'M0' } }));
    act(() => { result.current.capture({ ...conflictError, conflict: { fields: ['title', 'draft.subject'] } }); });
    act(() => result.current.overrule({ title: 'Theirs', body: 'Their body', draft: { subject: 'S1', message: 'M1' } }));
    expect(result.current.conflict).toBeNull();
    expect(result.current.expected(['title', 'body', 'draft'])).toEqual({
      title: 'Theirs', body: 'Opened body', draft: { subject: 'S1', message: 'M0' },
    });
  });

  it('refuses a change back to the opened value after someone else saved it, and passes it once overruled', () => {
    const { result } = renderHook(() => useEditConflict());
    const updatedAt = { toDate: () => new Date('2026-12-05T18:00:00Z') };
    act(() => result.current.adopt({ bio: 'A', title: 'T', tags: { b: 1, a: 2 } }));
    const latest = { bio: 'B', title: 'T', tags: { a: 2, b: 1 }, updatedBy: 'catherine@example.org', updatedAt };
    // A changed field, and a field whose stored value equals the sent one, pass.
    expect(() => result.current.refuseReverts({ bio: 'C', tags: { a: 2, b: 1 } }, latest)).not.toThrow();
    expect(() => result.current.refuseReverts({ bio: 'A' }, { bio: 'A' })).not.toThrow();
    let refusal;
    try { result.current.refuseReverts({ bio: 'A', title: 'T2' }, latest); } catch (err) { refusal = err; }
    let captured;
    act(() => { captured = result.current.capture(refusal); });
    expect(captured).toBe(true);
    expect(result.current.conflict).toMatchObject({
      fields: ['bio'], updatedBy: 'catherine@example.org', updatedAt: '2026-12-05T18:00:00.000Z',
    });
    act(() => result.current.overrule(latest));
    expect(() => result.current.refuseReverts({ bio: 'A' }, latest)).not.toThrow();
    expect(result.current.expected(['bio'])).toEqual({ bio: 'B' });
  });

  describe('after a save whose answer was lost', () => {
    const lost = Object.assign(new Error('lost'), { status: 504 });

    it('never names the value being sent as opened while another one may be stored', () => {
      const { result } = renderHook(() => useEditConflict());
      // A first create that was lost, then a second save that was lost too.
      act(() => result.current.noteLost(lost, { title: 'A', body: 'Text' }));
      act(() => result.current.noteLost(lost, { title: 'B', body: 'Text' }));
      expect(result.current.expected(['title', 'body'], { title: 'B', body: 'Text' })).toEqual({ title: 'A', body: 'Text' });
      // Put back to the first text, the title may be stored as the second one.
      expect(result.current.expected(['title'], { title: 'A' })).toEqual({ title: 'B' });
      expect(result.current.expectedWhole({ title: 'A', body: 'Text' })).toEqual({ title: 'B', body: 'Text' });
      // A confirmed save settles it.
      act(() => result.current.adopt({ title: 'A' }));
      expect(result.current.unsure('title')).toBe(false);
      expect(result.current.expected(['title'], { title: 'A' })).toEqual({ title: 'A' });
    });

    it('sends a field put back to its opened value, and names the value the list shows', () => {
      const { result } = renderHook(() => useEditConflict());
      act(() => result.current.adopt({ title: 'Opening', room: 'Hall' }));
      act(() => result.current.noteLost(Object.assign(new Error('refused'), { status: 400 }), { room: 'Other' }));
      expect(result.current.unsure('room')).toBe(false);
      act(() => result.current.noteLost(lost, { title: 'Opening keynote' }));
      expect(result.current.unsure('title')).toBe(true);
      expect(result.current.expected(['title'], { title: 'Opening' })).toEqual({ title: 'Opening keynote' });
      expect(result.current.expected(['title'], { title: 'Third' }, { title: 'Opening' })).toEqual({ title: 'Opening' });
      expect(result.current.expected(['title'], { title: 'Third' }, { title: 'Opening keynote' })).toEqual({ title: 'Opening keynote' });
      expect(() => result.current.refuseReverts({ title: 'Opening' }, { title: 'Opening keynote' })).not.toThrow();
    });

    it('blames nobody for a refusal of a field that the lost save sent', () => {
      const { result } = renderHook(() => useEditConflict());
      act(() => result.current.adopt({ title: 'Opening' }));
      act(() => result.current.noteLost(lost, { title: 'Opening keynote' }));
      act(() => { result.current.capture(conflictError); });
      const { container } = render(<EditConflictNotice conflict={result.current.conflict} latest={{ title: 'Opening keynote' }} />);
      expect(container).toHaveTextContent('The saved version is not the one you opened');
      expect(container).not.toHaveTextContent('Someone else');
      act(() => result.current.overrule({ title: 'Opening keynote' }));
      expect(result.current.expected(['title'], { title: 'Third' })).toEqual({ title: 'Opening keynote' });
    });
  });

  it('reads the latest record again and offers a retry when that read fails', async () => {
    const { result } = renderHook(() => useEditConflict());
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ title: 'Theirs' });
    act(() => result.current.readLatest(load));
    expect(result.current.read.status).toBe('reading');
    await waitFor(() => expect(result.current.read.status).toBe('failed'));
    act(() => result.current.read.retry());
    await waitFor(() => expect(result.current.read).toMatchObject({ status: 'ready', latest: { title: 'Theirs' } }));
  });
});

describe('EditConflictNotice', () => {
  it('names the last saver, shows their version, and offers save mine only after a look', () => {
    const onSaveMine = vi.fn();
    const onDiscardMine = vi.fn();
    render(
      <EditConflictNotice
        conflict={{ message: 'm', ...conflictError.conflict }}
        latest={{ title: '<p>Their title</p>', updatedAt: conflictError.conflict.updatedAt }}
        labels={{ title: 'Title' }}
        timeZone="America/New_York"
        onSaveMine={onSaveMine}
        onDiscardMine={onDiscardMine}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('It was last saved by catherine@example.org on Dec 2, 2026, 2:14 PM.');
    expect(alert).toHaveTextContent('Your edits are still in the form and are not saved yet.');
    expect(screen.queryByRole('button', { name: 'Save mine anyway' })).toBeNull();

    const details = alert.querySelector('details');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(screen.getByText('Title')).toBeInTheDocument();
    expect(screen.getByText('Their title')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save mine anyway' }));
    expect(onSaveMine).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(onDiscardMine).toHaveBeenCalledTimes(1);
  });

  it('never shows a field key: a field without a form label shows the plain message', () => {
    render(<EditConflictNotice conflict={{ message: 'Plain words.', fields: ['speakerBio'] }} latest={{ speakerBio: 'x' }} />);
    expect(screen.getByRole('alert')).not.toHaveTextContent('speakerBio');
    expect(screen.getByText('Plain words.')).toBeInTheDocument();
  });

  it('holds both choices until the latest record is read, and offers a retry after a failed read', () => {
    const retry = vi.fn();
    const props = { conflict: { message: 'm', fields: [] }, onSaveMine: vi.fn(), onDiscardMine: vi.fn() };
    const { rerender } = render(<EditConflictNotice {...props} read={{ status: 'reading', latest: null, retry }} />);
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeDisabled();
    rerender(<EditConflictNotice {...props} read={{ status: 'failed', latest: null, retry }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
    rerender(<EditConflictNotice {...props} read={{ status: 'ready', latest: {}, retry }} />);
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeEnabled();
  });

  it('holds both choices while the listener still has a version older than the refusing save', () => {
    const conflict = { message: 'm', fields: ['title'], updatedAt: '2026-12-02T19:14:00.000Z' };
    const props = { conflict, onSaveMine: vi.fn(), onDiscardMine: vi.fn() };
    const { rerender } = render(<EditConflictNotice {...props} latest={{ title: 'Old', updatedAt: { toDate: () => new Date('2026-12-02T19:00:00Z') } }} />);
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeDisabled();
    expect(screen.getByText('Reading their version…')).toBeInTheDocument();
    rerender(<EditConflictNotice {...props} latest={{ title: 'Theirs', updatedAt: '2026-12-02T19:14:00.000Z' }} />);
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeEnabled();
  });

  it.each([undefined, null, 'invalid'])('holds both choices when a stamped refusal meets a listener timestamp of %s', (updatedAt) => {
    const conflict = { message: 'm', fields: ['title'], updatedAt: '2026-12-02T19:14:00.000Z' };
    const props = { conflict, onSaveMine: vi.fn(), onDiscardMine: vi.fn() };
    const { rerender } = render(<EditConflictNotice {...props} latest={{ title: 'Legacy version', updatedAt }} />);
    const details = screen.getByRole('alert').querySelector('details');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(screen.getByText('Reading their version…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save mine anyway' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save mine anyway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(props.onSaveMine).not.toHaveBeenCalled();
    expect(props.onDiscardMine).not.toHaveBeenCalled();

    rerender(<EditConflictNotice {...props} latest={{ title: 'Theirs', updatedAt: '2026-12-02T19:15:00.000Z' }} />);
    expect(screen.queryByText('Reading their version…')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save mine anyway' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeEnabled();
  });

  it('allows both choices after an explicit read verifies a record with no timestamp', () => {
    const props = { conflict: { message: 'm', ...conflictError.conflict }, onSaveMine: vi.fn(), onDiscardMine: vi.fn() };
    const { rerender } = render(<EditConflictNotice {...props} read={{ status: 'reading', latest: null }} />);
    const details = screen.getByRole('alert').querySelector('details');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(screen.getByRole('button', { name: 'Save mine anyway' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeDisabled();

    rerender(<EditConflictNotice {...props} read={{ status: 'ready', latest: { title: 'Theirs' } }} />);
    expect(screen.getByRole('button', { name: 'Save mine anyway' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save mine anyway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(props.onSaveMine).toHaveBeenCalledTimes(1);
    expect(props.onDiscardMine).toHaveBeenCalledTimes(1);
  });

  it('renders nothing without a conflict', () => {
    const { container } = render(<EditConflictNotice conflict={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
