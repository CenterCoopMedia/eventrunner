// The unpublished count mark (PendingChangesCount.jsx), drawn without the
// shell's count document.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { PendingChangesCountView } from './PendingChangesCount.jsx';

const draw = (props) => render(<MemoryRouter><PendingChangesCountView {...props} /></MemoryRouter>);

describe('the unpublished count mark', () => {
  it('keeps an empty slot at zero', () => {
    const { container } = draw({ total: 0 });
    expect(container.querySelector('.admin-pending-count')).not.toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('names the count as a sentence, shows the number, and opens the list', () => {
    draw({ total: 3 });
    const link = screen.getByRole('link', { name: '3 unpublished changes' });
    expect(link).toHaveAttribute('href', '/admin/unpublished');
    expect(link).toHaveTextContent('3');
    draw({ total: 1 });
    expect(screen.getByRole('link', { name: '1 unpublished change' })).toBeInTheDocument();
  });

  it('shows 99+ for a large count and still names the exact figure', () => {
    draw({ total: 140 });
    const link = screen.getByRole('link', { name: '140 unpublished changes' });
    expect(link).toHaveTextContent('99+');
  });

  it('shows the words in a tooltip on focus and hides them on Escape', () => {
    draw({ total: 12 });
    fireEvent.focus(screen.getByRole('link', { name: '12 unpublished changes' }));
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent('12 unpublished changes');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull();
  });

  it('tells the shell when it opens the list, so a phone menu can close', () => {
    const onNavigate = vi.fn();
    draw({ total: 2, onNavigate });
    fireEvent.click(screen.getByRole('link', { name: '2 unpublished changes' }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });
});
