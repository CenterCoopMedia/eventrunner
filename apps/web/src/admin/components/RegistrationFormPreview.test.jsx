// The organizer preview moves focus to the first refused answer on Check
// answers, as the attendee form does (issue #2020).
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import RegistrationFormPreview from './RegistrationFormPreview.jsx';

const FORM = {
  revision: 1,
  standard: {},
  custom: [{ id: 'q_shirt', kind: 'one_choice', label: 'T-shirt size', help: '', choices: ['S', 'M'], required: true }],
};

afterEach(cleanup);

describe('RegistrationFormPreview', () => {
  it('focuses the first choice of a refused choice question, and again on each refused check', () => {
    render(<RegistrationFormPreview form={FORM} />);
    const check = screen.getByRole('button', { name: 'Check answers' });
    const first = screen.getByRole('radio', { name: 'S' });
    fireEvent.click(check);
    expect(first).toHaveAttribute('aria-invalid', 'true');
    expect(first).toHaveFocus();
    // The focused option itself names the error (#2035).
    const error = document.getElementById(first.getAttribute('aria-describedby'));
    expect(error).toHaveTextContent(/\S/);
    expect(first).toHaveAccessibleDescription(/\S/);
    expect(screen.getByRole('group', { name: /T-shirt size/ })).not.toHaveAccessibleDescription(/\S/);

    check.focus();
    fireEvent.click(check);
    expect(first).toHaveFocus();

    fireEvent.click(screen.getByRole('radio', { name: 'M' }));
    check.focus();
    fireEvent.click(check);
    expect(check).toHaveFocus();
    expect(screen.getByText('These answers pass. An attendee could continue.')).toBeInTheDocument();
  });

  it('drops a tried choice that the editor then renames, so the check can pass', () => {
    const optional = (choices) => ({ ...FORM, custom: [{ ...FORM.custom[0], kind: 'many_choices', choices, required: false }] });
    const { rerender } = render(<RegistrationFormPreview form={optional(['S', 'M'])} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'M' }));
    rerender(<RegistrationFormPreview form={optional(['S', 'Medium'])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check answers' }));
    expect(screen.getByText('These answers pass. An attendee could continue.')).toBeInTheDocument();
  });

  it('focuses the Other description, not the choices, when the description is refused', () => {
    render(<RegistrationFormPreview form={{ revision: 1, standard: { dietary: { enabled: true, required: false } }, custom: [] }} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Other' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check answers' }));
    const description = screen.getByRole('textbox', { name: /Other dietary need/ });
    expect(description).toHaveAttribute('aria-invalid', 'true');
    expect(description).toHaveFocus();
    expect(screen.getByRole('checkbox', { name: 'Other' })).not.toHaveAttribute('aria-invalid');
  });
});
