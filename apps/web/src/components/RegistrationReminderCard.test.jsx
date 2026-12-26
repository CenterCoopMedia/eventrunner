// The dashboard's "Complete your registration" reminder (ADR 0008 §5).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

let state;
let event;
let isAdmin;
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: event }) }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user: { uid: 'u1' }, isAdmin }) }));
vi.mock('../lib/useRegistrationTargets.js', () => ({ useRegistrationTargets: () => state }));
const { default: RegistrationReminderCard } = await import('./RegistrationReminderCard.jsx');

const TARGETS = [{ id: 't1', label: 'Ticket: General for Ada' }, { id: 't2', label: 'Ticket: General for Bo' }];
const renderCard = () => render(<MemoryRouter><RegistrationReminderCard /></MemoryRouter>);

beforeEach(() => {
  event = { id: 'ev' };
  isAdmin = false;
  state = { status: 'ready', questionCount: 3, targets: TARGETS, saved: { t1: { answers: {} }, t2: null } };
});

describe('RegistrationReminderCard', () => {
  it('says how many are left and links to the questions', () => {
    renderCard();
    expect(screen.getByRole('heading', { name: 'Complete your registration' })).toBeInTheDocument();
    expect(screen.getByText('1 of 2 tickets still needs answers.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Answer the questions' })).toHaveAttribute('href', '/registration');
  });

  it('asks for nothing once registration has closed (issue 2705)', () => {
    event = { id: 'ev', timezone: 'UTC', announcedAt: '2020-01-01T00:00', registration: { closesAt: '2020-02-01T00:00' } };
    renderCard();
    expect(screen.getByRole('heading', { name: 'Your registration' })).toBeInTheDocument();
    expect(screen.getByText('Registration has closed.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Answer the questions' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open your registration' })).toHaveAttribute('href', '/registration');
  });

  it('still asks staff for the answers of their ticket, because the server takes them, but not of their account', () => {
    isAdmin = true;
    event = { id: 'ev', timezone: 'UTC', announcedAt: '2020-01-01T00:00', registration: { closesAt: '2020-02-01T00:00' } };
    const { unmount } = renderCard();
    expect(screen.getByRole('link', { name: 'Answer the questions' })).toBeInTheDocument();
    unmount();
    const ready = state;
    state = { ...ready, status: 'loading', targets: [], saved: {} };
    const loading = renderCard();
    expect(screen.getByText('Checking your answers…')).toBeInTheDocument();
    loading.unmount();
    state = ready;
    state = { ...state, targets: [{ id: 'account-u1', account: true, label: 'Your registration' }], saved: {} };
    renderCard();
    expect(screen.getByText('Registration has closed.')).toBeInTheDocument();
  });

  it('words a single registration plainly', () => {
    state = { ...state, targets: [{ id: 'account-u1', account: true, label: 'Your registration' }], saved: {} };
    renderCard();
    expect(screen.getByText('The organizers have a few questions for you.')).toBeInTheDocument();
  });

  it('never says that every question is answered when a ticket may be missing', () => {
    state = { ...state, saved: { t1: { answers: {} }, t2: { answers: {} } }, incomplete: true };
    renderCard();
    expect(screen.getByText('Your answers could not be checked.')).toBeInTheDocument();
  });

  it('asks again while a saved record lacks a required answer', () => {
    state = {
      ...state, targets: [TARGETS[0]], form: { standard: { organization: { enabled: true }, dietary: { enabled: true, required: true } } },
      saved: { t1: { answers: { organization: 'Example News' }, answerRevision: 1, updatedBy: 'import' } },
    };
    renderCard();
    expect(screen.getByText('The organizers have a few questions for you.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Answer the questions' })).toBeInTheDocument();
  });

  it('asks for an optional photo consent after a claim, until the holder has saved', () => {
    const record = { answers: { organization: 'Example News' }, updatedBy: 'checkout' };
    state = { ...state, targets: [TARGETS[0]], form: { standard: { organization: { enabled: true }, photoConsent: { enabled: true } } }, saved: { t1: record } };
    const { unmount } = renderCard();
    expect(screen.getByRole('link', { name: 'Answer the questions' })).toBeInTheDocument();
    unmount();
    state = { ...state, saved: { t1: { ...record, answerRevision: 1, updatedBy: 'staff@example.test' } } };
    const corrected = renderCard();
    expect(screen.getByRole('link', { name: 'Answer the questions' })).toBeInTheDocument();
    corrected.unmount();
    state = { ...state, saved: { t1: { ...record, answerRevision: 2, holderAsked: ['photoConsent'], updatedBy: 'staff@example.test' } } };
    renderCard();
    expect(screen.getByText('You answered the organizers’ questions.')).toBeInTheDocument();
  });

  it('is hidden until the form is known and when it asks nothing', () => {
    state = { status: 'loading', questionCount: 0, targets: [], saved: {} };
    const waiting = vi.fn();
    const card = () => <MemoryRouter><RegistrationReminderCard onWaitingChange={waiting} /></MemoryRouter>;
    const { container, rerender } = render(card());
    expect(container).toBeEmptyDOMElement();
    expect(waiting).toHaveBeenLastCalledWith(true);
    state = { status: 'ready', questionCount: 0, targets: TARGETS, saved: {} };
    rerender(card());
    expect(container).toBeEmptyDOMElement();
    expect(waiting).toHaveBeenLastCalledWith(false);
  });

  it('keeps its place through every answer once the form asks something', () => {
    const waiting = vi.fn();
    const card = () => <MemoryRouter><RegistrationReminderCard onWaitingChange={waiting} /></MemoryRouter>;
    state = { status: 'loading', questionCount: 2, targets: [], saved: {} };
    const { rerender } = render(card());
    expect(waiting).toHaveBeenLastCalledWith(false);
    const region = screen.getByRole('region', { name: 'Your registration' });
    expect(screen.getByRole('status')).toHaveTextContent('Checking your answers…');
    for (const [next, words] of [
      [{ status: 'ready', targets: TARGETS, saved: { t1: {}, t2: {} } }, 'You answered the organizers’ questions.'],
      [{ status: 'ready', targets: [], saved: {} }, 'There is nothing for you to answer right now.'],
      [{ status: 'error', targets: [], saved: {} }, 'Your answers could not be checked.'],
    ]) {
      state = { questionCount: 2, ...next };
      rerender(card());
      expect(screen.getByRole('region', { name: 'Your registration' })).toBe(region);
      expect(screen.getByRole('status')).toHaveTextContent(words);
      expect(screen.getByRole('link', { name: 'Open your registration' })).toHaveAttribute('href', '/registration');
    }
  });
});
