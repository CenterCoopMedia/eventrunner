import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import HelpTooltip from './HelpTooltip.jsx';
import AdminIconControl from './AdminIconControl.jsx';
import EventDateTimeField from './EventDateTimeField.jsx';
import { Panel, TextField } from './formControls.jsx';

// jsdom has no layout: give the named elements boxes, and the window a width.
function layout(boxOf) {
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function box() {
    const [left, top, width, height] = boxOf(this) ?? [0, 0, 0, 0];
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
  });
}

afterEach(() => { vi.restoreAllMocks(); });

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

  it('forgets the hover when Escape closes a tooltip under the pointer', () => {
    render(<AdminIconControl label="Refresh" icon="refresh" />);
    const button = screen.getByRole('button', { name: 'Refresh' });
    fireEvent.focus(button);
    fireEvent.pointerEnter(screen.getByRole('tooltip'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    fireEvent.focus(button);
    fireEvent.blur(button);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('closes help when its region scrolls the control out of view, inside the window', () => {
    render(<div data-testid="region"><HelpTooltip label="Seats">Count every row.</HelpTooltip></div>);
    const region = screen.getByTestId('region');
    const help = screen.getByRole('button', { name: 'Help with Seats' });
    let controlTop = 40;
    layout((element) => (element === region ? [0, 0, 300, 100] : element === help ? [20, controlTop, 16, 16] : null));
    fireEvent.focus(help);
    fireEvent.scroll(region);
    expect(screen.getByRole('tooltip', { hidden: true })).toBeInTheDocument();
    // The pointer is on the tooltip when the scroll removes it, with no pointer leave.
    fireEvent.pointerEnter(screen.getByRole('tooltip', { hidden: true }));
    controlTop = 300;
    fireEvent.scroll(region);
    expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument();
    controlTop = 40;
    fireEvent.focus(help);
    fireEvent.blur(help);
    expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument();
  });

  it('keeps a tooltip off a small control between its corners and centre', () => {
    render(<><HelpTooltip label="Seats">Count every row.</HelpTooltip><button type="button">Other</button></>);
    const help = screen.getByRole('button', { name: 'Help with Seats' });
    const other = screen.getByRole('button', { name: 'Other' });
    // Beside, the tooltip would span 124-324 by 58-158; Other sits inside it, off the five old sample points.
    layout((element) => (element === help ? [100, 100, 16, 16] : element === other ? [200, 100, 16, 16]
      : element.getAttribute('role') === 'tooltip' ? [0, 0, 200, 100] : null));
    fireEvent.focus(help);
    const tooltip = screen.getByRole('tooltip', { hidden: true });
    expect(tooltip).toHaveAttribute('data-side', 'below');
    expect(tooltip).not.toHaveAttribute('data-pass-through');
  });

  it('keeps help over other controls hoverable and closes it on a click, while a name lets the pointer through', () => {
    render(<><HelpTooltip label="Seats">Count every row.</HelpTooltip><AdminIconControl label="Refresh" icon="refresh" /><button type="button">Other</button></>);
    const help = screen.getByRole('button', { name: 'Help with Seats' });
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    const other = screen.getByRole('button', { name: 'Other' });
    layout((element) => (element === help || element === refresh ? [100, 100, 16, 16] : element === other ? [0, 0, 1024, 768]
      : element.getAttribute('role') === 'tooltip' ? [0, 0, 200, 100] : null));
    fireEvent.focus(refresh);
    expect(screen.getByRole('tooltip')).toHaveAttribute('data-pass-through');
    fireEvent.blur(refresh);
    fireEvent.focus(help);
    const tooltip = screen.getByRole('tooltip', { hidden: true });
    expect(tooltip).not.toHaveAttribute('data-pass-through');
    // A press alone (a swipe or a scrollbar drag) keeps it; a click closes it.
    fireEvent.pointerDown(tooltip);
    expect(tooltip).toBeInTheDocument();
    fireEvent.click(tooltip);
    expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument();
  });

  it('keeps a name hoverable where only its bridge covers another control, which the bridge lets through', () => {
    render(<><AdminIconControl label="Refresh" icon="refresh" /><button type="button">Beside</button><button type="button">Below</button><button type="button">Above</button></>);
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    // A 60 by 20 name: each control sits in one side's bridge, clear of every side's box.
    const boxes = new Map([[refresh, [100, 100, 16, 16]], [screen.getByRole('button', { name: 'Beside' }), [117, 104, 6, 8]],
      [screen.getByRole('button', { name: 'Below' }), [130, 118, 20, 4]], [screen.getByRole('button', { name: 'Above' }), [130, 94, 20, 4]]]);
    layout((element) => boxes.get(element) ?? (element.getAttribute('role') === 'tooltip' ? [0, 0, 60, 20] : null));
    fireEvent.focus(refresh);
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip).toHaveAttribute('data-side', 'beside');
    expect(tooltip).not.toHaveAttribute('data-pass-through');
    expect(tooltip).toHaveAttribute('data-bridge-pass-through');
  });

  it('keeps help that covers no control open on a click in its text', () => {
    render(<HelpTooltip label="Seats">Count every row.</HelpTooltip>);
    const help = screen.getByRole('button', { name: 'Help with Seats' });
    fireEvent.focus(help);
    fireEvent.click(screen.getByRole('tooltip', { hidden: true }));
    expect(screen.getByRole('tooltip', { hidden: true })).toBeInTheDocument();
  });

  it('scrolls capped help text with the arrow and Page keys from its control', () => {
    render(<HelpTooltip label="Seats">Count every row.</HelpTooltip>);
    const help = screen.getByRole('button', { name: 'Help with Seats' });
    fireEvent.focus(help);
    const text = screen.getByRole('tooltip', { hidden: true }).firstElementChild;
    Object.defineProperty(text, 'scrollHeight', { configurable: true, value: 300 });
    Object.defineProperty(text, 'clientHeight', { configurable: true, value: 100 });
    expect(fireEvent.keyDown(help, { key: 'ArrowDown' })).toBe(false);
    expect(text.scrollTop).toBe(40);
    fireEvent.keyDown(help, { key: 'PageDown' });
    expect(text.scrollTop).toBe(140);
    expect(fireEvent.keyDown(help, { key: 'Tab' })).toBe(true);
  });

  it('starts the bridge at the help trigger\'s extended pointer target', () => {
    render(<HelpTooltip label="Seats">Count every row.</HelpTooltip>);
    const help = screen.getByRole('button', { name: 'Help with Seats' });
    help.style.setProperty('--admin-hit-outset', '4px');
    layout((element) => (element === help ? [100, 100, 16, 16] : element.getAttribute('role') === 'tooltip' ? [0, 0, 200, 28] : null));
    fireEvent.focus(help);
    const { style } = screen.getByRole('tooltip', { hidden: true });
    // Beside at 124, 8px past the border box: the bridge covers only the 4px past the target.
    expect(style.left).toBe('124px');
    expect(style.getPropertyValue('--bridge-x')).toBe('-4px');
    expect(style.getPropertyValue('--bridge-w')).toBe('4px');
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
