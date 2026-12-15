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

    check.focus();
    fireEvent.click(check);
    expect(first).toHaveFocus();

    fireEvent.click(screen.getByRole('radio', { name: 'M' }));
    check.focus();
    fireEvent.click(check);
    expect(check).toHaveFocus();
    expect(screen.getByText('These answers pass. An attendee could continue.')).toBeInTheDocument();
  });
});
