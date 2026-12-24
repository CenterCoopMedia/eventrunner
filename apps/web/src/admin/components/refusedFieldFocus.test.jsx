// A refused submit moves focus to the field it names, so the reason is read
// with the field and the field scrolls into view (issue #2020).
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import StripeCheckInPanel from './StripeCheckInPanel.jsx';
import StripePromoCodeEditor from './StripePromoCodeEditor.jsx';

afterEach(cleanup);

describe('refused field focus', () => {
  it('check-in focuses the empty ticket code and sends nothing', () => {
    const call = vi.fn();
    render(<StripeCheckInPanel call={call} isOperator={false} timezone="America/New_York" onChanged={() => {}} />);
    const button = screen.getByRole('button', { name: 'Check in attendee' });
    button.focus();
    fireEvent.click(button);
    const code = screen.getByRole('textbox', { name: /Ticket code for check-in/ });
    expect(code).toHaveAttribute('aria-invalid', 'true');
    expect(code).toHaveFocus();
    expect(call).not.toHaveBeenCalled();
  });

  it('a promo code save with an empty code focuses the summary, which links the code field, and saves nothing', async () => {
    const onSave = vi.fn();
    const formRef = createRef();
    render(
      <StripePromoCodeEditor formRef={formRef} promo={{}} creating catalog={{ ticketTypes: [], addOns: [] }}
        timezone="America/New_York" busy={false} onSave={onSave} onCancel={() => {}} />,
    );
    fireEvent.submit(formRef.current);
    const code = screen.getByRole('textbox', { name: /^Code/ });
    expect(code).toHaveAttribute('aria-invalid', 'true');
    // The linked summary takes the focus first (issue 2616); its link moves it to the field.
    const summary = await screen.findByRole('alert');
    await waitFor(() => expect(summary).toHaveFocus());
    fireEvent.click(within(summary).getAllByRole('button')[0]);
    expect(code).toHaveFocus();
    expect(onSave).not.toHaveBeenCalled();
  });
});
