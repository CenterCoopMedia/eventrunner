import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { callApi } from './api.js';
import Account from './Account.jsx';
import { renderPage } from './test/renderPage.jsx';

vi.mock('./api.js', () => ({ callApi: vi.fn() }));

const account = <Account user={{ email: 'ana@example.org', emailVerified: true }} />;

const openForm = async () => {
  const opener = screen.getByRole('button', { name: 'Report a problem' });
  fireEvent.click(opener);
  return { opener, field: await screen.findByLabelText('What happened?') };
};

it('closes the report with its named icon and returns focus to the opener', async () => {
  renderPage(account);
  const { opener, field } = await openForm();
  expect(field).toHaveFocus();
  const close = screen.getByRole('button', { name: 'Close report' });
  expect(close).toHaveAttribute('title', 'Close report');
  fireEvent.click(close);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
  expect(callApi).not.toHaveBeenCalled();
});

it('puts the focus in the text field inside the tap when the page was idle first', async () => {
  const { container } = renderPage(account);
  // The closed dialog holds the form once it has loaded.
  await waitFor(() => expect(container.querySelector('dialog textarea')).not.toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
  expect(screen.getByLabelText('What happened?')).toHaveFocus();
});

it('keeps text that was not sent when the report closes', async () => {
  renderPage(account);
  const { opener, field } = await openForm();
  fireEvent.change(field, { target: { value: 'The event name' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(opener);
  expect(screen.getByLabelText('What happened?')).toHaveValue('The event name');
});

it('keeps the report open after sending, returns focus when the success is closed and then opens an empty form', async () => {
  callApi.mockResolvedValue({});
  renderPage(account);
  const { opener, field } = await openForm();
  fireEvent.change(field, { target: { value: 'The event name did not save.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Report sent.'));
  expect(callApi).toHaveBeenCalledWith('reportProblem', expect.objectContaining({
    category: 'bug', description: 'The event name did not save.',
  }));
  expect(callApi.mock.calls[0][1]).not.toHaveProperty('surface');
  fireEvent.click(screen.getByRole('button', { name: 'Close report' }));
  expect(opener).toHaveFocus();
  fireEvent.click(opener);
  expect(screen.getByLabelText('What happened?')).toHaveValue('');
});
