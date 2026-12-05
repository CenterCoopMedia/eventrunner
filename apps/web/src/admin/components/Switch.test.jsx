import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import Switch from './Switch.jsx';

describe('Switch', () => {
  it('names its state in a word and reports the new value', () => {
    const onChange = vi.fn();
    const { rerender } = render(<Switch label="Ticket sales" checked={false} onChange={onChange} hint="Attendees can buy tickets." />);
    const control = screen.getByRole('switch', { name: 'Ticket sales' });
    expect(control).toHaveAccessibleDescription('Attendees can buy tickets.');
    expect(screen.getByText('Off')).toBeInTheDocument();
    fireEvent.click(control);
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(<Switch label="Ticket sales" checked onChange={onChange} />);
    expect(screen.getByText('On')).toBeInTheDocument();
  });
});
