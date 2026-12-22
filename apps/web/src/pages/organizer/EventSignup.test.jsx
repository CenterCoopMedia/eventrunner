// The sign-up form against a scripted server: what it sends, and what it says
// for each answer.
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const post = vi.fn();
const fetchSignupState = vi.fn();
vi.mock('../../lib/feedbackApi.js', () => ({ postPublicForm: (...args) => post(...args) }));
vi.mock('../../lib/organizerEvents.js', () => ({ fetchSignupState: (...args) => fetchSignupState(...args) }));
vi.mock('../../lib/firebaseLoader.js', () => ({ prepareAppCheck: () => {} }));
import EventSignup from './EventSignup.jsx';

const open = (event = {}) => render(<EventSignup id="clinic" event={{ format: 'online', ...event }} />);
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name = 'Sign up') => fireEvent.click(screen.getByRole('button', { name }));
const keys = () => post.mock.calls.map(([, payload]) => payload.submissionKey);

beforeEach(() => {
  post.mockReset();
  fetchSignupState.mockReset().mockResolvedValue('open');
});

it('signs a person up once however often the button is pressed, and says where the link went', async () => {
  let answer;
  post.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  open();
  type('Name', ' Ada Lin ');
  type('Email', ' Ada@Example.org ');
  press();
  fireEvent.submit(screen.getByRole('button', { name: 'Signing you up…' }).closest('form'));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('submitEventSignup', {
    eventId: 'clinic', name: 'Ada Lin', email: 'ada@example.org', honeypot: '', submissionKey: expect.stringMatching(/^[A-Za-z0-9_-]{8,128}$/),
  }, expect.anything(), { attest: true });
  answer({ ok: true, emailed: true });
  const message = await screen.findByText('You are signed up. We sent the meeting link to ada@example.org.');
  expect(message).toHaveFocus();
  press('Sign up another person');
  expect(screen.getByLabelText('Name')).toHaveValue('');
  await waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus());
});

it('marks the fields that are missing, moves to the first one and sends nothing', async () => {
  open();
  press();
  await waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus());
  expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(/name@example\.org/);
  expect(post).not.toHaveBeenCalled();
});

it('says why the bot check refused the form, and not that the connection failed', async () => {
  post.mockResolvedValueOnce({ ok: false, error: 'x', code: 'unauthorized' });
  open();
  type('Name', 'Ada');
  type('Email', 'ada@example.org');
  press();
  expect(await screen.findByRole('alert')).toHaveTextContent('We could not check that a person sent this form. Reload the page, or use another browser.');
  expect(screen.getByLabelText('Email')).toHaveValue('ada@example.org');
});

it('keeps the request key after a lost answer and takes a new one after an answer', async () => {
  post.mockResolvedValueOnce({ ok: false, error: 'No answer.' }).mockResolvedValueOnce({ ok: false, error: 'x', code: 'event-full' })
    .mockResolvedValueOnce({ ok: true, emailed: true });
  open();
  type('Name', 'Ada');
  type('Email', 'ada@example.org');
  press();
  expect(await screen.findByRole('alert')).toHaveTextContent('No answer.');
  press();
  expect(await screen.findByRole('status')).toHaveTextContent('This event is full. If you already have a place, look for the link in your email.');
  expect(screen.getByLabelText('Email')).toHaveValue('ada@example.org');
  press();
  await screen.findByText(/^You are signed up/);
  expect(keys()[1]).toBe(keys()[0]);
  expect(keys()[2]).not.toBe(keys()[0]);
});

it('offers the email again, with the details kept, when it did not leave', async () => {
  post.mockResolvedValueOnce({ ok: true, emailed: false });
  open();
  type('Name', 'Ada');
  type('Email', 'ada@example.org');
  press();
  expect(await screen.findByRole('status')).toHaveTextContent('You are signed up, but the email to ada@example.org did not leave.');
  press('Send the email again');
  expect(screen.getByLabelText('Email')).toHaveValue('ada@example.org');
});

it('says when the event is full and still lets a person with a place ask for the email', async () => {
  fetchSignupState.mockResolvedValue('full');
  open({ format: 'in_person' });
  expect(await screen.findByRole('status')).toHaveTextContent(/^This event is full\.$/);
  expect(screen.getByText('Have a place? We can email you again.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Email me again' })).toBeInTheDocument();
});

it('works when the state cannot be read', async () => {
  fetchSignupState.mockRejectedValue(new Error('offline'));
  open();
  await waitFor(() => expect(fetchSignupState).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: 'Sign up' })).toBeInTheDocument();
});
