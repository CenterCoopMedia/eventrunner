import { describe, expect, it, vi } from 'vitest';
import { createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import SidePanel from './SidePanel.jsx';

function panel(props = {}) {
  return (
    <SidePanel title="Aminah Ghaffar-Fulp" status="Live on the site" footer={<button type="button">Publish changes</button>}
      onClose={() => {}} {...props}>
      <p>Speaker details</p>
    </SidePanel>
  );
}

describe('SidePanel', () => {
  it('opens a native modal named by its title, with status, body and footer', () => {
    render(panel());
    const dialog = screen.getByRole('dialog', { name: 'Aminah Ghaffar-Fulp' });
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog).toHaveAttribute('open');
    expect(within(dialog).getByText('Live on the site')).toBeInTheDocument();
    expect(within(dialog).getByText('Speaker details')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Publish changes' })).toBeInTheDocument();
  });

  it('closes from Close, Escape and the dimmed page, but not from inside', () => {
    const onClose = vi.fn();
    render(panel({ onClose }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(screen.getByText('Speaker details'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent(dialog, createEvent('cancel', dialog, { cancelable: true }));
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('stays open when a press inside the record ends on the dimmed page', () => {
    const onClose = vi.fn();
    render(panel({ onClose }));
    fireEvent.pointerDown(screen.getByText('Speaker details'));
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stays open while busy', () => {
    const onClose = vi.fn();
    render(panel({ onClose, busy: true }));
    const dialog = screen.getByRole('dialog');
    fireEvent(dialog, createEvent('cancel', dialog, { cancelable: true }));
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
  });
});
