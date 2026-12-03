import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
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
});

describe('EditConflictNotice', () => {
  it('names the last saver, shows their version, and offers save mine only after a look', () => {
    const onSaveMine = vi.fn();
    const onDiscardMine = vi.fn();
    render(
      <EditConflictNotice
        conflict={{ message: 'm', ...conflictError.conflict }}
        latest={{ title: '<p>Their title</p>' }}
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

  it('renders nothing without a conflict', () => {
    const { container } = render(<EditConflictNotice conflict={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
