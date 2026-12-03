import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Notice, ServerErrorSummary } from './formControls.jsx';

vi.mock('./ReportProblemDialog.jsx', () => ({
  default: ({ onClose }) => (
    <div role="dialog" aria-label="Report a problem">
      <button type="button" onClick={onClose}>Cancel</button>
    </div>
  ),
}));

describe('Report a problem as a control', () => {
  it('adds no button unless asked', () => {
    render(<><Notice tone="error" message="This did not finish." /><ServerErrorSummary error={{ message: 'No.' }} /></>);
    expect(screen.queryByRole('button', { name: 'Report a problem' })).not.toBeInTheDocument();
  });

  it('opens the report dialog from a notice and closes it again', async () => {
    render(<Notice tone="error" message="This did not finish." report />);
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
    expect(await screen.findByRole('dialog', { name: 'Report a problem' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the button in a refused-save summary from the prop or from the mapped error', async () => {
    const { unmount } = render(<ServerErrorSummary error={{ message: 'This did not finish.' }} report />);
    expect(screen.getByRole('alert')).toContainElement(screen.getByRole('button', { name: 'Report a problem' }));
    unmount();
    render(<ServerErrorSummary error={{ message: 'This did not finish.', report: true }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
    expect(await screen.findByRole('dialog', { name: 'Report a problem' })).toBeInTheDocument();
  });
});

describe('the server error summary title', () => {
  it('says "not saved" for a refusal, and only that the save did not finish for a 5xx', () => {
    const { unmount } = render(<ServerErrorSummary error={{ status: 400, message: 'The title is too long.' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('This was not saved');
    unmount();
    render(<ServerErrorSummary error={{ status: 503, message: 'We could not tell if the change was saved.' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('This did not finish');
    expect(screen.getByRole('alert')).not.toHaveTextContent('not saved');
  });

  it('does not let a screen say a write did not happen over a 5xx, and keeps its title for a refusal', () => {
    const { unmount } = render(<ServerErrorSummary refusedTitle="The email was not sent" error={{ status: 503, message: 'We could not tell if the email was sent.' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('This did not finish');
    expect(screen.getByRole('alert')).not.toHaveTextContent('was not sent');
    unmount();
    render(<ServerErrorSummary refusedTitle="The email was not sent" error={{ status: 400, message: 'Add a subject.' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('The email was not sent');
  });
});
