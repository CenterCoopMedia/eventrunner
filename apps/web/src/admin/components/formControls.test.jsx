// The copy bench and the destructive moment
// (docs/plans/2026-08-27-admin-identity-story.md, part 2 and moment 3).
import { useState } from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import {
  AddOneListField,
  AdminForm,
  DestructiveConfirm,
  FieldError,
  Panel,
  ServerErrorSummary,
  TextField,
  SelectField,
  CheckboxField,
  dangerButtonClass,
  primaryButtonClass,
} from './formControls.jsx';

describe('a panel on the stone', () => {
  it('is a ruled, raised panel — never a floating card', () => {
    const { container } = render(<Panel title="Days">body</Panel>);
    const panel = container.querySelector('section');

    expect(panel.className).toContain('border-admin-rule-hairline');
    expect(panel.className).toContain('bg-admin-ground-raised');
    expect(panel.className).toContain('rounded-admin-panel');
    expect(panel.className).toContain('p-md');
    // Elevation in this room is the step from the canvas to the paper. No
    // shadow family ships.
    expect(panel.className).not.toMatch(/shadow/);
  });

  it('drops its own padding when flush, so a galley runs to the rule', () => {
    // `p-0` in className cannot do this: Tailwind emits the named spacing
    // steps after the numeric ones, so `p-md` would win the cascade and the
    // hairline rows would sit inset from the panel edge.
    const { container } = render(
      <Panel flush>
        <ul />
      </Panel>,
    );
    const panel = container.querySelector('section');

    expect(panel.className).not.toMatch(/\bp-md\b/);
    expect(panel.className).toContain('border-admin-rule-hairline');
  });
});

describe('the copy bench', () => {
  it('runs on the admin tokens, never on the client theme', () => {
    const { container } = render(<TextField label="Page id" value="faq" onChange={() => {}} />);
    expect(container.innerHTML).not.toMatch(/brand-|rounded-brand|font-(heading|body)\b/);
    expect(screen.getByLabelText('Page id')).toHaveClass('bg-admin-ground-input');
  });

  it('keeps the label above its own input — a control label is not an eyebrow', () => {
    render(<TextField label="Path" hint="Where the page is served." value="" onChange={() => {}} />);
    const label = screen.getByText('Path');
    const input = screen.getByLabelText('Path');
    expect(label.tagName).toBe('LABEL');
    expect(label.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('draws a field boundary that clears 3:1, not the hairline rule', () => {
    // WCAG 1.4.11 again, on the admin side: --admin-rule-hairline is tuned
    // for row separators and does not clear the bar against the input
    // ground, so a control's boundary is --admin-rule-control.
    render(<TextField label="Title" value="" onChange={() => {}} />);
    expect(screen.getByLabelText('Title')).toHaveClass('border-admin-rule-control');
    expect(screen.getByLabelText('Title')).not.toHaveClass('border-admin-rule-hairline');
  });

  it('keeps its own classes when a caller adds one', () => {
    // A place id is set in the data face, so the venue editor passes a face
    // class. That must join the field's classes, never replace them: a
    // field that loses its rule, its ground and its height is not a field.
    render(<TextField label="Place id" value="" onChange={() => {}} className="font-admin-data" />);
    const input = screen.getByLabelText('Place id');
    expect(input).toHaveClass('font-admin-data');
    expect(input).toHaveClass('border-admin-rule-control');
    expect(input).toHaveClass('min-h-admin-control');
  });

  it('holds the control height on every pointer', () => {
    // A field and a button are the same height everywhere (desk amendment,
    // part k): density comes from the gutters, never from the targets.
    render(<TextField label="Title" value="" onChange={() => {}} />);
    expect(screen.getByLabelText('Title')).toHaveClass('min-h-admin-control');
    expect(primaryButtonClass).toContain('min-h-admin-control');
  });

  it('shows a field error as a mark and a word, never as colour alone', () => {
    render(<TextField label="Title" value="" onChange={() => {}} error="Title is required" />);
    const input = screen.getByLabelText('Title');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/Title is required/)).toBeInTheDocument();
  });

  it('gives a hand-built field the same rejection the built ones get', () => {
    // The room has fields this file does not build — an image slot, a file
    // input, a group of checkboxes. They render FieldError rather than their
    // own spelling of it, so a rejected field looks the same everywhere.
    const built = render(
      <TextField label="Title" value="" onChange={() => {}} error="Title is required" />,
    );
    const hand = render(<FieldError message="Title is required" />);
    const paragraph = (view) => view.container.querySelector('p.text-admin-state-error');
    expect(paragraph(hand)?.className).toBe(paragraph(built)?.className);
  });

  it('announces a rejection only where it is asked to', () => {
    // A page with several fields announces once, through the server error
    // summary; several alerts at once is noise. A surface with one thing to
    // reject and no summary asks for the alert here.
    const quiet = render(<FieldError message="No file chosen" />);
    expect(quiet.container.querySelector('p')).not.toHaveAttribute('role');
    const loud = render(<FieldError message="No file chosen" role="alert" />);
    expect(loud.container.querySelector('p')).toHaveAttribute('role', 'alert');
  });
});

describe('the query', () => {
  it('renders the server’s message verbatim, in an alert, focusable', () => {
    render(
      <ServerErrorSummary
        error={{ message: 'theme.colors.primary: must be a hex color, got "teal"' }}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('theme.colors.primary: must be a hex color, got "teal"');
    expect(alert).toHaveAttribute('tabindex', '-1');
    expect(alert.className).toContain('bg-admin-ground-alarm');
    expect(alert.className).toContain('border-admin-rule-alarm');
  });

  it('never calls a write whose answer was lost "not saved"', () => {
    render(
      <ServerErrorSummary
        title="The invoice was not saved"
        error={{ code: 'unconfirmed', message: 'Open this page in a new tab to check.' }}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('This could not be confirmed');
    expect(alert).toHaveTextContent('Open this page in a new tab to check.');
    expect(alert).not.toHaveTextContent(/not saved/);
  });
});

describe('a destructive moment', () => {
  const props = {
    trigger: 'Delete this page',
    confirmLabel: 'Delete this page',
    consequence: 'The live page and its draft both go. Nothing on the public site links to it after that.',
    permanence: 'This cannot be undone.',
  };

  it('states what is lost before it does anything', () => {
    const onConfirm = vi.fn();
    render(<DestructiveConfirm {...props} onConfirm={onConfirm} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete this page' }));
    expect(screen.getByText(/The live page and its draft both go/)).toBeInTheDocument();
    expect(screen.getByText(/This cannot be undone/)).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete this page' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('repeats the consequence in the button and stands still', () => {
    render(<DestructiveConfirm {...props} onConfirm={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete this page' }));

    const confirm = screen.getByRole('button', { name: 'Delete this page' });
    // Never "Confirm": the button repeats what it will do.
    expect(confirm.className).toBe(dangerButtonClass);
    // And never an oversized primary action — the destructive button is the
    // same size as every other button in the room (§2.4, moment 3).
    for (const size of ['min-h-admin-control', 'px-md', 'py-xs', 'text-admin-base']) {
      expect(dangerButtonClass).toContain(size);
      expect(primaryButtonClass).toContain(size);
    }
    // Nothing animates in a destructive moment.
    expect(document.body.innerHTML).not.toMatch(/animate-|transition-|duration-/);
  });

  it('asks about the version it opened with, and after a refusal about the one on screen', () => {
    const onConfirm = vi.fn();
    const question = (seen, busy = false) => <DestructiveConfirm {...props} seen={seen} busy={busy} onConfirm={onConfirm} />;
    const { rerender } = render(question('first'));
    rerender(question('second'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this page' }));
    rerender(question('third'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this page' }));
    expect(onConfirm).toHaveBeenLastCalledWith('second');
    rerender(question('third', true));
    rerender(question('third'));
    rerender(question('fourth'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this page' }));
    expect(onConfirm).toHaveBeenLastCalledWith('fourth');
  });

  it('lets an operator back out', () => {
    const onConfirm = vi.fn();
    render(<DestructiveConfirm {...props} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete this page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));

    expect(screen.queryByText(/This cannot be undone/)).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Delete this page' })).toHaveFocus();
  });

  it('focuses the consequence and restores the trigger on Escape', () => {
    const onConfirm = vi.fn();
    render(<DestructiveConfirm {...props} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete this page' }));
    const heading = screen.getByRole('heading', { name: 'Delete this page' });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAccessibleDescription(`${props.consequence} ${props.permanence}`);
    fireEvent.keyDown(heading, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Delete this page' })).toHaveFocus();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('does not dismiss an in-flight deletion', () => {
    render(<DestructiveConfirm {...props} initiallyOpen busy onConfirm={vi.fn()} />);
    const heading = screen.getByRole('heading', { name: 'Delete this page' });
    fireEvent.keyDown(heading, { key: 'Escape' });
    expect(heading).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep it' })).toBeDisabled();
  });
});

describe('AddOneListField and a click that leaves the input', () => {
  function Harness({ onChange }) {
    const [items, setItems] = useState(['2024']);
    return (
      <AddOneListField
        label="Past events"
        itemName="event"
        items={items}
        onChange={(next) => { setItems(next); onChange(next); }}
      />
    );
  }

  it('updates the value on blur but draws the row after the mouse is released', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByLabelText('Past events');
    fireEvent.change(input, { target: { value: '2025' } });

    fireEvent.mouseDown(document.body);
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(['2024', '2025']);
    expect(screen.queryByText('2025')).toBeNull();

    fireEvent.mouseUp(document.body);
    expect(await screen.findByText('2025')).toBeTruthy();
  });

  it('draws the row if the window loses focus before the release', async () => {
    render(<Harness onChange={vi.fn()} />);
    const input = screen.getByLabelText('Past events');
    fireEvent.change(input, { target: { value: '2025' } });
    fireEvent.mouseDown(document.body);
    fireEvent.blur(input);
    fireEvent.blur(window);
    expect(await screen.findByText('2025')).toBeTruthy();
  });

  it('draws the row at once when the keyboard leaves the input', () => {
    render(<Harness onChange={vi.fn()} />);
    const input = screen.getByLabelText('Past events');
    fireEvent.change(input, { target: { value: '2025' } });
    fireEvent.blur(input);
    expect(screen.getByText('2025')).toBeTruthy();
  });
});


describe('shared field grid rows', () => {
  it('shares separate label, hint, control, and feedback rows in field grids', () => {
    const { container } = render(
      <div className="grid gap-sm sm:grid-cols-2">
        <TextField label="Name" value="" onChange={() => {}} error="Enter a name" />
        <SelectField label="Position" value="main" onChange={() => {}} hint="Choose where this section appears." options={[{ value: 'main', label: 'After the main content' }]} />
        <CheckboxField label="Reorderable" checked onChange={() => {}} />
      </div>,
    );
    const fields = container.querySelectorAll('.admin-field');
    expect(fields).toHaveLength(2);
    expect(fields[0].querySelector('.admin-field__hint')).toBeNull();
    expect([...fields[1].children].map((element) => element.className.split(' ').find((name) => name.startsWith('admin-field__')))).toEqual(['admin-field__label', 'admin-field__hint', 'admin-field__control']);
    expect(fields[0].querySelector('.admin-field__feedback')).toHaveTextContent('Enter a name');
    expect(screen.getByLabelText('Reorderable').closest('.admin-field-toggle')).toBeInTheDocument();
    const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'adminWorkspace.css'), 'utf8');
    expect(css).toContain(':has(> .admin-field)');
    expect(css).toContain(':has(> .admin-field) > *');
    expect(css).toContain('grid-row: span 4; grid-template-rows: subgrid;');
    expect(css).toMatch(/\.admin-field__label \{ grid-row: 1;/);
    expect(css).toMatch(/\.admin-field__hint \{ grid-row: 2;/);
    expect(css).toMatch(/\.admin-field__control \{ grid-row: 3;/);
    expect(css).toMatch(/\.admin-field__feedback \{ grid-row: 4;/);
    expect(css).toMatch(/> \.admin-field-toggle > \*,[\s\S]*?grid-row: 3; align-self: start;/);
  });
});

describe('AdminForm', () => {
  function NameForm({ onSubmit }) {
    const [name, setName] = useState('');
    const errors = name ? [] : [{ name: 'eventName', message: 'Enter the event name.' }];
    return (
      <AdminForm errors={errors} onSubmit={onSubmit}>
        <TextField label="Event name" name="eventName" value={name} onChange={setName} />
        <button type="submit">Save changes</button>
      </AdminForm>
    );
  }

  it('shows errors only after a save attempt, links them, and saves once they are fixed', () => {
    const onSubmit = vi.fn();
    render(<NameForm onSubmit={onSubmit} />);
    const field = screen.getByRole('textbox', { name: 'Event name' });
    expect(screen.queryByText('Enter the event name.')).not.toBeInTheDocument();
    expect(field).not.toHaveAttribute('aria-invalid');

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Fix 1 thing before saving.');
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Enter the event name.' }));
    expect(field).toHaveFocus();

    fireEvent.change(field, { target: { value: 'NC News Summit' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('still shows a new error after a first save that had none', () => {
    const onSubmit = vi.fn();
    render(<NameForm onSubmit={onSubmit} />);
    const field = screen.getByRole('textbox', { name: 'Event name' });
    fireEvent.change(field, { target: { value: 'NC News Summit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    fireEvent.change(field, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(field).toHaveAttribute('aria-invalid', 'true');
  });
});
