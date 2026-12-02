import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import ActionMenu from './ActionMenu.jsx';

function renderMenu(onDuplicate = vi.fn()) {
  render(
    <MemoryRouter>
      <ActionMenu
        label="More speaker actions"
        items={[
          { label: 'Duplicate', onSelect: onDuplicate },
          { label: 'View on site', to: '/speakers/ada' },
          { label: 'Delete', onSelect: vi.fn(), tone: 'danger' },
        ]}
      />
    </MemoryRouter>,
  );
  return { button: screen.getByRole('button', { name: 'More speaker actions' }), onDuplicate };
}

describe('the ⋯ action menu', () => {
  it('opens from the keyboard on the first or last item and moves with the arrows, Home and End', () => {
    const { button } = renderMenu();
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    expect(button).toHaveAttribute('aria-expanded', 'false');

    fireEvent.keyDown(button, { key: 'ArrowDown' });
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu', { name: 'More speaker actions' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toHaveFocus();

    const menu = screen.getByRole('menu');
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'View on site' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'End' });
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveFocus();

    fireEvent.keyDown(button, { key: 'ArrowUp' });
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
  });

  it('runs an item and closes, and closes on Tab or a press outside', () => {
    const { button, onDuplicate } = renderMenu();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));
    expect(onDuplicate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveFocus();

    fireEvent.click(button);
    const tab = fireEvent.keyDown(screen.getByRole('menu'), { key: 'Tab' });
    expect(tab).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    // The browser's Tab then moves on from the button, not from a removed item.
    expect(button).toHaveFocus();

    fireEvent.click(button);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('renders nothing with no items', () => {
    render(<ActionMenu label="More actions" items={[]} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
