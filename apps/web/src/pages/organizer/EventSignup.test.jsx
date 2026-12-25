// The sign-up form against a scripted server: what it sends, and what it says
// for each answer.
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const post = vi.fn();
const fetchSignupState = vi.fn();
vi.mock('../../lib/feedbackApi.js', () => ({ postPublicForm: (...args) => post(...args) }));
vi.mock('../../lib/organizerEvents.js', () => ({ fetchSignupState: (...args) => fetchSignupState(...args) }));
vi.mock('../../lib/firebaseLoader.js', () => ({ prepareAppCheck: () => {} }));
const site = vi.hoisted(() => ({ privacyPage: null, eventConfig: null }));
vi.mock('../../contexts/ContentContext.jsx', () => ({ useContent: () => ({ getPublicPage: (path) => (path === '/privacy' ? site.privacyPage : null) }) }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ features: {}, eventConfig: site.eventConfig }) }));
import EventSignup from './EventSignup.jsx';

const open = (event = {}) => render(<MemoryRouter><EventSignup id="clinic" event={{ format: 'online', ...event }} /></MemoryRouter>);
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name = 'Sign up') => fireEvent.click(screen.getByRole('button', { name }));
const keys = () => post.mock.calls.map(([, payload]) => payload.submissionKey);

beforeEach(() => {
  site.privacyPage = { path: '/privacy' };
  site.eventConfig = {};
  post.mockReset();
  fetchSignupState.mockReset().mockResolvedValue('open');
});

it('signs a person up once however often the button is pressed, and says where the details went', async () => {
  let answer;
  post.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  open();
  type('Name', ' Ada Lin ');
  type('Email', ' Ada@Example.org ');
  press();
  fireEvent.submit(screen.getByRole('button', { name: 'Signing you up…' }).closest('form'));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('submitEventSignup', {
    eventId: 'clinic', name: 'Ada Lin', email: 'ada@example.org', language: 'en', honeypot: '', submissionKey: expect.stringMatching(/^[A-Za-z0-9_-]{8,128}$/),
  }, expect.anything(), { attest: true });
  answer({ ok: true, emailed: true });
  const message = await screen.findByText('You are signed up. We sent the details to ada@example.org.');
  expect(message).toHaveFocus();
  press('Sign up another person');
  expect(screen.getByLabelText('Name')).toHaveValue('');
  await waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus());
});

it('tells everybody to use an address of their own, and refuses the one this page just used with another name', async () => {
  post.mockResolvedValue({ ok: true, emailed: true });
  open();
  expect(screen.getByLabelText('Email')).toHaveAccessibleDescription('Each person needs their own email address.');
  type('Name', 'Ada');
  type('Email', 'family@example.org');
  press();
  await screen.findByText(/^You are signed up/);
  press('Sign up another person');
  type('Name', 'Bo');
  type('Email', 'Family@example.org');
  press();
  await waitFor(() => expect(screen.getByLabelText('Email')).toHaveFocus());
  expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(/You just used this address with another name\. Enter a different address\./);
  expect(post).toHaveBeenCalledTimes(1);
  type('Email', 'bo@example.org');
  press();
  await screen.findByText('You are signed up. We sent the details to bo@example.org.');
});

it('sends the email again to a person who lost it and signs up again on the same page', async () => {
  post.mockResolvedValue({ ok: true, emailed: true });
  open();
  for (const name of ['Ada Lin', 'ada lin']) {
    type('Name', name);
    type('Email', 'ada@example.org');
    press();
    await screen.findByText('You are signed up. We sent the details to ada@example.org.');
    press('Sign up another person');
  }
  expect(post).toHaveBeenCalledTimes(2);
  expect(keys()[1]).not.toBe(keys()[0]);
});

it('marks the field that the server refuses, and does not blame the connection', async () => {
  // functions/src/events/signup.cjs writes these words.
  post.mockResolvedValueOnce({ ok: false, code: 'bad-request', error: 'email: enter a valid email address.' })
    .mockResolvedValueOnce({ ok: false, code: 'bad-request', error: 'name: enter a name of up to 120 characters.' });
  open();
  type('Name', 'Ada');
  type('Email', 'ana@example.org,');
  press();
  await waitFor(() => expect(screen.getByLabelText('Email')).toHaveFocus());
  expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(/name@example\.org/);
  expect(screen.queryByRole('alert')).toBeNull();
  press();
  await waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus());
  expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByLabelText('Email')).not.toHaveAttribute('aria-invalid');
});

it('marks the fields that are missing, moves to the first one and sends nothing', async () => {
  open();
  press();
  await waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus());
  expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(/name@example\.org/);
  expect(post).not.toHaveBeenCalled();
});

it('says why the bot check refused the form, and not that the connection failed', async () => {
  post.mockResolvedValueOnce({ ok: false, error: 'x', code: 'security-check' });
  open();
  type('Name', 'Ada');
  type('Email', 'ada@example.org');
  press();
  expect(await screen.findByRole('alert')).toHaveTextContent('A blocker or the network stopped a security check. Allow the check for this site, or try another browser.');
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
  expect(await screen.findByRole('status')).toHaveTextContent('This event is full. If this address has a place, look for our email in the next few minutes. If it does not come, try again.');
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
  type('Name', 'Ada');
  type('Email', 'ada@example.org');
  post.mockResolvedValueOnce({ ok: false, error: 'x', code: 'address-limited' });
  press('Email me again');
  expect(screen.getByRole('button', { name: /Sending your request/ })).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('This address reached its limit of 5 requests in 24 hours, so we sent no email.');
});

it('works when the state cannot be read', async () => {
  fetchSignupState.mockRejectedValue(new Error('offline'));
  open();
  await waitFor(() => expect(fetchSignupState).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: 'Sign up' })).toBeInTheDocument();
});

it('says what the site stores and why, and links the privacy policy only while visitors can open it', () => {
  const { unmount } = open();
  expect(screen.getByText(/we store your name, email address and language to hold your place and to email you about this event\./)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', '/privacy');
  unmount();
  site.privacyPage = null;
  open();
  expect(screen.getByText(/we store your name, email address and language/)).toBeInTheDocument();
  expect(screen.queryByRole('link')).toBeNull();
});

it('says that the sign-up is deleted only on a site that turned the deletion on', () => {
  const line = /We delete it 365 days after the event\./;
  const { unmount } = open();
  expect(screen.queryByText(line)).toBeNull();
  unmount();
  site.eventConfig = { conferenceDeletionSince: '2027-01-01T00:00:00.000Z' };
  const other = open();
  expect(screen.queryByText(line)).toBeNull();
  other.unmount();
  site.eventConfig = { signupDeletionSince: '2027-01-01T00:00:00.000Z' };
  open();
  expect(screen.getByText(/to email you about this event\. We delete it 365 days after the event\./)).toBeInTheDocument();
});
