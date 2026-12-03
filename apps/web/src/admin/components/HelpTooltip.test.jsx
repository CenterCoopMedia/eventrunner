import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import HelpTooltip from './HelpTooltip.jsx';
import AdminIconControl from './AdminIconControl.jsx';
import EventDateTimeField from './EventDateTimeField.jsx';
import { Panel, TextField } from './formControls.jsx';

describe('staff help tooltips', () => {
  it('shows a field or panel help text once, as its hint, with no help button', () => {
    render(<Panel title="Overview" description="Review event totals." help="Review event totals."><TextField label="Address" value="" onChange={() => {}} help="Use the public page address." /></Panel>);
    expect(screen.getAllByText('Review event totals.')).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: 'Address' })).toHaveAccessibleDescription('Use the public page address.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps distinct help beside the hint', () => {
    render(<TextField label="Page address" value="" onChange={() => {}} hint="Choose the link." help="It stays fixed after save." />);
    expect(screen.getByRole('textbox', { name: 'Page address' })).toHaveAccessibleDescription('Choose the link. It stays fixed after save.');
  });

  it('keeps date and time names separate from their help', () => {
    render(<EventDateTimeField label="Deadline" value="" timeZone="UTC" onChange={() => {}} help="Choose when proposals close." />);
    expect(screen.getByRole('group', { name: 'Deadline' })).toBeInTheDocument();
    expect(screen.getByLabelText('Deadline Date')).toHaveAccessibleDescription(expect.stringContaining('Choose when proposals close.'));
    expect(screen.getByLabelText('Deadline Time')).toBeInTheDocument();
  });

  it('keeps a label tooltip while the pointer crosses onto it, and closes it after the pointer leaves both', () => {
    vi.useFakeTimers();
    try {
      render(<AdminIconControl label="Refresh" icon="refresh" />);
      const button = screen.getByRole('button', { name: 'Refresh' });
      fireEvent.focus(button);
      fireEvent.click(button);
      fireEvent.pointerEnter(button);
      fireEvent.pointerLeave(button);
      fireEvent.pointerEnter(screen.getByRole('tooltip'));
      act(() => { vi.advanceTimersByTime(500); });
      expect(screen.getByRole('tooltip')).toHaveTextContent('Refresh');
      fireEvent.pointerLeave(screen.getByRole('tooltip'));
      act(() => { vi.advanceTimersByTime(500); });
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a label tooltip the pointer is on when focus moves on', () => {
    render(<AdminIconControl label="Refresh" icon="refresh" />);
    const button = screen.getByRole('button', { name: 'Refresh' });
    fireEvent.focus(button);
    fireEvent.pointerEnter(screen.getByRole('tooltip'));
    fireEvent.blur(button);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Refresh');
    fireEvent.pointerLeave(screen.getByRole('tooltip'));
  });

  it('describes the help button while closed, then opens on focus and dismisses with Escape', () => {
    render(<HelpTooltip label="Track">Choose a program topic.</HelpTooltip>);
    const help = screen.getByRole('button', { name: 'Help with Track' });
    expect(help).toHaveAccessibleDescription('Choose a program topic.');
    expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument();
    fireEvent.focus(help);
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent('Choose a program topic.');
    fireEvent.keyDown(help, { key: 'Escape' });
    expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument();
    expect(help).toHaveAccessibleDescription('Choose a program topic.');
  });

  it('keeps hovered help readable across the trigger gap and accepts Escape without focus', () => {
    vi.useFakeTimers();
    try {
      render(<HelpTooltip label="Schedule">Use the event’s local clock.</HelpTooltip>);
      const help = screen.getByRole('button', { name: 'Help with Schedule' });
      fireEvent.pointerEnter(help);
      const tooltip = screen.getByRole('tooltip', { hidden: true });
      fireEvent.pointerLeave(help);
      fireEvent.pointerEnter(tooltip);
      vi.advanceTimersByTime(200);
      expect(tooltip).toBeInTheDocument();
      expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);
      expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it('keeps help inside a native modal and closes on an outside press', () => {
    render(<dialog open><HelpTooltip label="Refund">Review the affected tickets.</HelpTooltip></dialog>);
    fireEvent.focus(screen.getByRole('button', { name: 'Help with Refund' }));
    const tooltip = screen.getByRole('tooltip', { hidden: true });
    expect(tooltip.closest('dialog')).toBe(screen.getByRole('dialog'));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument();
  });
});
