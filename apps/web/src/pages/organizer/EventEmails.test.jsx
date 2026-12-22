// The event email form against a scripted server: what it sends, and what it
// says for each answer.
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const post = vi.fn();
vi.mock('../../lib/feedbackApi.js', () => ({ postPublicForm: (...args) => post(...args) }));
vi.mock('../../lib/firebaseLoader.js', () => ({ prepareAppCheck: () => {} }));
const site = vi.hoisted(() => ({ privacyPage: null, features: {} }));
vi.mock('../../contexts/ContentContext.jsx', () => ({ useContent: () => ({ getPublicPage: () => site.privacyPage }) }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ features: site.features, eventConfig: { name: 'Example Press Club' } }) }));
import EventEmails from './EventEmails.jsx';

const open = (organizer = null) => render(<MemoryRouter><EventEmails className="organizer-section" organizer={organizer} /></MemoryRouter>);
const type = (value) => fireEvent.change(screen.getByLabelText('Email'), { target: { value } });
const press = (name = 'Get event emails') => fireEvent.click(screen.getByRole('button', { name }));
const keys = () => post.mock.calls.map(([, payload]) => payload.submissionKey);

beforeEach(() => {
  site.privacyPage = { path: '/privacy' };
  site.features = { events: true, eventEmails: true };
  post.mockReset();
});

it('is not there while the switch is off', () => {
  site.features = { events: true };
  expect(open().container).toBeEmptyDOMElement();
});

it('shows what the person agrees to and what the site stores, with the privacy policy only while visitors can open it', () => {
  const { unmount } = open();
  expect(screen.getByText('Send me emails from Example Press Club about its events. I can unsubscribe at any time.')).toBeVisible();
  expect(screen.getByText(/we store your email address, your language, and when you agreed\./)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', '/privacy');
  unmount();
  site.privacyPage = null;
  open();
  expect(screen.queryByRole('link', { name: 'Privacy policy' })).toBeNull();
});

it('names the organizer, not the site, when their names differ', () => {
  open({ name: 'Example Reporters Guild' });
  expect(screen.getByText('Send me emails from Example Reporters Guild about its events. I can unsubscribe at any time.')).toBeVisible();
});

it('asks once however often the button is pressed, and says to confirm by email', async () => {
  let answer;
  post.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  open();
  type(' Ada@Example.org ');
  press();
  fireEvent.submit(screen.getByRole('button', { name: 'Sending the email…' }).closest('form'));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('requestEventEmails', {
    email: 'ada@example.org', language: 'en', honeypot: '', submissionKey: expect.stringMatching(/^[A-Za-z0-9_-]{8,128}$/),
  }, expect.anything(), { attest: true });
  answer({ ok: true, emailed: true });
  expect(await screen.findByText('Check your email. Open the link we sent to ada@example.org to confirm your address.')).toHaveFocus();
  press('Use another address');
  expect(screen.getByLabelText('Email')).toHaveValue('');
  await waitFor(() => expect(screen.getByLabelText('Email')).toHaveFocus());
});

it('marks an address that cannot work and sends nothing', async () => {
  open();
  type('ada@example');
  press();
  await waitFor(() => expect(screen.getByLabelText('Email')).toHaveFocus());
  expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(/name@example\.org/);
  expect(post).not.toHaveBeenCalled();
  post.mockResolvedValueOnce({ ok: false, error: 'x', code: 'bad-request' });
  type('ada@-example.org');
  press();
  await waitFor(() => expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true'));
});

it('keeps the request key after a lost answer and takes a new one after an answer', async () => {
  post.mockResolvedValueOnce({ ok: false, error: 'No answer.' }).mockResolvedValueOnce({ ok: false, error: 'x', code: 'rate-limited' })
    .mockResolvedValueOnce({ ok: true, emailed: false });
  open();
  type('ada@example.org');
  press();
  expect(await screen.findByRole('alert')).toHaveTextContent('No answer.');
  press();
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Too many requests came from this address or network.'));
  press();
  expect(await screen.findByRole('status')).toHaveTextContent('We could not confirm that the email to ada@example.org was sent. If you do not find it, send it again.');
  expect(keys()[1]).toBe(keys()[0]);
  expect(keys()[2]).not.toBe(keys()[0]);
  press('Send the email again');
  expect(screen.getByLabelText('Email')).toHaveValue('ada@example.org');
});
