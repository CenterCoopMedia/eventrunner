import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BusyButton from './BusyButton.jsx';

function Form({ onSend }) {
  const [busy, setBusy] = useState(false);
  return (
    <form onSubmit={(event) => { event.preventDefault(); setBusy(true); onSend(); }}>
      <BusyButton type="submit" className="button primary" busy={busy} pending="Sending…">Send</BusyButton>
    </form>
  );
}

describe('BusyButton', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps focus, refuses a second press and says when the work is late', () => {
    vi.useFakeTimers();
    const onSend = vi.fn();
    render(<Form onSend={onSend} />);
    const button = screen.getByRole('button', { name: 'Send' });
    button.focus();
    fireEvent.click(button);

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleName('Sending…');

    fireEvent.click(button);
    expect(onSend).toHaveBeenCalledTimes(1);

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    act(() => { vi.advanceTimersByTime(9999); });
    expect(button).toHaveAccessibleName('Sending…');
    act(() => { vi.advanceTimersByTime(1); });
    expect(button).toHaveAccessibleName('Still sending…');
    expect(screen.getByRole('status')).toHaveTextContent('Still sending. This is taking longer than usual.');
  });
});
