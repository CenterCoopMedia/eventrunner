import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SaveBar from './SaveBar.jsx';
import SaveStatus from './SaveStatus.jsx';

describe('SaveStatus', () => {
  it('says saving, the saved time, or not saved with Retry', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<SaveStatus state="saving" />);
    expect(screen.getByRole('status')).toHaveTextContent('Saving the draft…');
    rerender(<SaveStatus state="saved" savedAt={new Date(2026, 11, 2, 14, 14)} />);
    expect(screen.getByRole('status')).toHaveTextContent('Draft saved 2:14 PM');
    rerender(<SaveStatus state="error" onRetry={onRetry} />);
    expect(screen.getByRole('status')).toHaveTextContent('Not saved.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('SaveBar', () => {
  it('shows only with changes, counts them, and submits its form', () => {
    const submit = vi.fn((event) => event.preventDefault());
    const onDiscard = vi.fn();
    const { rerender } = render(<form id="settings" onSubmit={submit}><SaveBar count={0} form="settings" onDiscard={onDiscard} /></form>);
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();
    rerender(<form id="settings" onSubmit={submit}><SaveBar count={2} where="in event settings" form="settings" onDiscard={onDiscard} /></form>);
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toHaveTextContent('2 unsaved changes in event settings');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(submit).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onDiscard).toHaveBeenCalledOnce();
  });

  it('keeps Save focusable but inert while a save runs', () => {
    const onSave = vi.fn();
    render(<SaveBar count={1} onSave={onSave} onDiscard={() => {}} busy />);
    const save = screen.getByRole('button', { name: 'Saving your changes…' });
    expect(save).not.toBeDisabled();
    expect(save).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
  });
});
