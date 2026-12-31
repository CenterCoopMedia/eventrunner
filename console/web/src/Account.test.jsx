import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import Account from './Account.jsx';
import { renderPage } from './test/renderPage.jsx';

vi.mock('./api.js', () => ({ callApi: vi.fn() }));

const user = { email: 'ana@example.org', emailVerified: true };
const button = (name) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
});

it('keeps the email and both actions behind one button on a phone', () => {
  renderPage(<Account user={user} />);
  expect(screen.queryByText(user.email)).not.toBeInTheDocument();
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(button('Account'));
  expect(button('Account')).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText(user.email)).toBeInTheDocument();
  button('Sign out').focus();
  fireEvent.keyDown(button('Sign out'), { key: 'Escape' });
  expect(screen.queryByText(user.email)).not.toBeInTheDocument();
  expect(button('Account')).toHaveFocus();
});

it('closes when the reader taps or moves to the page behind it', () => {
  renderPage(<><Account user={user} /><button type="button">Next</button></>);
  fireEvent.click(button('Account'));
  fireEvent.pointerDown(button('Next'));
  expect(screen.queryByText(user.email)).not.toBeInTheDocument();
  fireEvent.click(button('Account'));
  act(() => button('Next').focus());
  expect(screen.queryByText(user.email)).not.toBeInTheDocument();
  expect(button('Next')).toHaveFocus();
});

it('opens the report from the menu and returns the focus to the account button', async () => {
  renderPage(<Account user={user} />);
  fireEvent.click(button('Account'));
  fireEvent.click(button('Report a problem'));
  expect(screen.queryByText(user.email)).not.toBeInTheDocument();
  expect(await screen.findByLabelText('What happened?')).toHaveFocus();
  fireEvent.click(button('Close report'));
  expect(button('Account')).toHaveFocus();
});

it('closes the menu when sign-out fails, so the reason is not covered', async () => {
  let finish;
  const onSignOut = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
  renderPage(<Account user={user} onSignOut={onSignOut} />);
  fireEvent.click(button('Account'));
  fireEvent.click(button('Sign out'));
  expect(screen.getByText(user.email)).toBeInTheDocument();
  await act(async () => finish());
  await waitFor(() => expect(screen.queryByText(user.email)).not.toBeInTheDocument());
  expect(button('Account')).toHaveFocus();
});
