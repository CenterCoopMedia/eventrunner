// Complete your registration (ADR 0008 §5): one Questions step per ticket
// (or one for the account), then Review. The network seams are mocked; the
// shared answer check runs for real.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { createRouteAttempt, RouteLoadingContext } from '../lib/routeLoading.jsx';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';

let authValue;
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => authValue }));
let event = { id: 'ev' };
let features;
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: event, features }) }));
let profile;
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ profile }) }));
vi.mock('../lib/useDocumentTitle.js', () => ({ useDocumentTitle: () => {} }));
vi.mock('../lib/viewport.js', () => ({ useMediaQuery: () => true, WIDE_VIEWPORT: '' }));
vi.mock('../components/SignInPanel.jsx', () => ({ default: () => <div data-testid="sign-in-panel" /> }));

let formListener;
let currentForm;
vi.mock('../lib/registrationFormSource.js', () => ({
  subscribeRegistrationForm: (onNext) => { formListener = onNext; onNext(currentForm); return () => {}; },
}));
let provider;
vi.mock('../lib/useRegistrationLink.js', () => ({ readTicketingCatalog: () => Promise.resolve({ provider }) }));
let tickets;
vi.mock('../lib/ticketingCommerce.js', () => ({ ticketingRequest: () => (tickets instanceof Promise ? tickets : tickets instanceof Error ? Promise.reject(tickets) : Promise.resolve({ provider, tickets, nextCursor: null })) }));

const records = {};
const saveMock = vi.fn();
vi.mock('../lib/registrationAnswersApi.js', async (importActual) => ({
  ...(await importActual()),
  readOwnAnswers: ({ ticketId, uid }) => Promise.resolve(records[ticketId || `account-${uid}`] ?? null),
  saveRegistrationAnswers: (...args) => saveMock(...args),
}));

const { default: CompleteRegistration } = await import('./CompleteRegistration.jsx');
const { readStepperDraft, writeStepperDraft } = await import('../lib/stepperDraft.js');
const { answeredQuestions } = await import('shared/registrationForm');

const FORM = {
  standard: { organization: { enabled: true, required: true }, photoConsent: { enabled: true, required: false } },
  custom: [],
  revision: 2,
};
const TICKETS = [
  { id: 't1', ticketClass: 'General', firstName: 'Ada', lastName: 'Lovelace', status: 'valid' },
  { id: 't2', ticketClass: 'Student', firstName: 'Bo', lastName: 'Lee', status: 'valid' },
  { id: 't3', ticketClass: 'General', firstName: 'Cy', lastName: 'Ng', status: 'refunded' },
];

function apiError(code, message) {
  return Object.assign(new Error(message), { code });
}

function receipt({ ticketId, answers, formRevision, expectedAnswerRevision }) {
  return { ticketId, answers, formRevision, answerRevision: (expectedAnswerRevision ?? 0) + 1 };
}

function renderAt(path = '/registration') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/registration" element={<CompleteRegistration />} />
        <Route path="/registration/:stepSlug" element={<CompleteRegistration />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  authValue = { user: { uid: 'u1', emailVerified: true, getIdToken: async () => 'tok' }, loading: false };
  currentForm = FORM;
  features = { publicAttendeeProfiles: true };
  profile = { profileVisibility: 'attendees_only' };
  provider = 'stripe';
  tickets = TICKETS;
  for (const key of Object.keys(records)) delete records[key];
  saveMock.mockReset();
  saveMock.mockImplementation(async (request) => receipt(request));
});

describe('CompleteRegistration', () => {
  it('asks a signed-out visitor to sign in on the page', () => {
    authValue = { user: null, loading: false };
    renderAt();
    expect(screen.getByTestId('sign-in-panel')).toBeInTheDocument();
  });

  it('says there is nothing to answer when the form asks no questions', async () => {
    currentForm = null;
    renderAt();
    expect(await screen.findByRole('heading', { name: 'Nothing to answer' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /dashboard/i })).toHaveAttribute('href', '/dashboard');
  });

  it('says that a ticket may be missing when the read after the sign-in claim fails, and reads again on request', async () => {
    authValue = { ...authValue, accountLinks: { pending: true } };
    tickets = [TICKETS[0]];
    const page = () => (
      <MemoryRouter initialEntries={['/registration']}>
        <Routes>
          <Route path="/registration" element={<CompleteRegistration />} />
          <Route path="/registration/:stepSlug" element={<CompleteRegistration />} />
        </Routes>
      </MemoryRouter>
    );
    const { rerender } = render(page());
    fireEvent.change(await screen.findByLabelText(/Organization/), { target: { value: 'Acme' } });
    tickets = apiError('network', 'The connection dropped.');
    authValue = { ...authValue, accountLinks: { pending: false } };
    rerender(page());
    expect(await screen.findByRole('alert')).toHaveTextContent('Some of your tickets could not be loaded, so one may be missing here.');
    expect(screen.getByLabelText(/Organization/)).toHaveValue('Acme');
    tickets = TICKETS;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getAllByText(/Student for Bo Lee/).length).toBeGreaterThan(0));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText(/Organization/)).toHaveValue('Acme');
  });

  it('reattaches a stalled question read without treating it as an empty form', async () => {
    currentForm = undefined;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let retry;
    try {
      renderAt();
      expect(screen.getByText('Loading your registration…')).toBeVisible();
      act(() => vi.advanceTimersByTime(60_000));
      retry = screen.getByRole('button', { name: 'Try again' });
      expect(screen.queryByRole('heading', { name: 'Nothing to answer' })).toBeNull();
      expect(screen.queryByRole('heading', { name: 'You need a ticket first' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    currentForm = FORM;
    fireEvent.click(retry);
    expect(await screen.findByRole('heading', { name: 'Ticket: General for Ada Lovelace' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('brings back answers typed since the last save after a reload, and keeps none once saved', async () => {
    const first = renderAt('/registration/answers-1');
    fireEvent.change(await screen.findByLabelText('Organization (required)'), { target: { value: 'Acme' } });
    first.unmount();
    renderAt('/registration/answers-1');
    const organization = await screen.findByLabelText('Organization (required)');
    await waitFor(() => expect(organization).toHaveValue('Acme'));
    expect(saveMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Next: Ticket: Student/ }));
    expect(await screen.findByRole('heading', { name: 'Ticket: Student for Bo Lee' })).toBeVisible();
    expect(saveMock.mock.calls[0][0]).toMatchObject({ ticketId: 't1', answers: { organization: 'Acme' } });
    expect(readStepperDraft('registration', 'u1')).toEqual({});
  });

  it('does not bring back typing over answers saved since, or another account’s typing', async () => {
    records.t1 = { answers: { organization: 'Saved elsewhere' }, formRevision: 2, answerRevision: 1 };
    writeStepperDraft('registration', 'u1', { t1: { value: { organization: 'Stale' }, baseline: null } });
    writeStepperDraft('registration', 'u2', { t2: { value: { organization: 'Not mine' }, baseline: null } });
    renderAt('/registration/answers-2');
    const organization = await screen.findByLabelText('Organization (required)');
    expect(organization).toHaveValue('');
    fireEvent.click(screen.getAllByRole('link', { name: /Ticket: General/ })[0]);
    expect(await screen.findByLabelText('Organization (required)')).toHaveValue('Saved elsewhere');
  });

  it('explains a ticket is needed when the account holds none', async () => {
    tickets = [TICKETS[2]];
    renderAt();
    expect(await screen.findByRole('heading', { name: 'You need a ticket first' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /your tickets/i })).toHaveAttribute('href', '/tickets/mine');
  });

  it('sends nobody to buy a ticket after registration has closed', async () => {
    tickets = [];
    event = { id: 'ev', timezone: 'UTC', registration: { closesAt: '2020-02-01T00:00' } };
    renderAt();
    expect(await screen.findByRole('heading', { name: 'Registration has closed' })).toBeInTheDocument();
    expect(screen.getByText('If you already have a ticket, you can still claim it.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /your tickets/i })).toHaveAttribute('href', '/tickets/mine');
    event = { id: 'ev' };
  });

  it('gives the route no result for the ticket refusal, and a result for the form (issue 957)', async () => {
    const renderWithAttempt = () => {
      const attempt = createRouteAttempt({ startedAt: 0 });
      const view = render(
        <RouteLoadingContext.Provider value={attempt}>
          <MemoryRouter initialEntries={['/registration']}>
            <Routes><Route path="/registration" element={<CompleteRegistration />} /></Routes>
          </MemoryRouter>
        </RouteLoadingContext.Provider>,
      );
      return { attempt, view };
    };
    tickets = [TICKETS[2]];
    const refused = renderWithAttempt();
    await screen.findByRole('heading', { name: 'You need a ticket first' });
    expect(refused.attempt.result).toBeNull();
    refused.view.unmount();

    tickets = TICKETS;
    const shown = renderWithAttempt();
    await screen.findByLabelText('Organization (required)');
    expect(shown.attempt.result).not.toBeNull();
  });

  it('retains answers and lets the original save finish after its deadline', async () => {
    let finish;
    saveMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderAt('/registration/answers-1');
    const organization = await screen.findByLabelText('Organization (required)');
    fireEvent.change(organization, { target: { value: 'Acme' } });
    fireEvent.click(screen.getByLabelText('Yes'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      fireEvent.click(screen.getByRole('button', { name: /Next: Ticket: Student/ }));
      expect(screen.getByText('Saving your answers…')).toBeVisible();
      act(() => vi.advanceTimersByTime(15_000));
      expect(screen.getByText(/We don’t know whether your answers were saved/)).toBeVisible();
      expect(organization).toHaveValue('Acme');
      expect(screen.getByLabelText('Yes')).toBeChecked();
      expect(screen.getByRole('button', { name: 'Try saving again' })).toBeVisible();
      const ticketsLink = screen.getByRole('link', { name: 'View your tickets (opens in a new tab)' });
      expect(ticketsLink).toHaveAttribute('target', '_blank');
      expect(ticketsLink).toHaveAttribute('href', '/tickets/mine');
      expect(screen.queryByRole('button', { name: /^Next:/ })).toBeNull();
      fireEvent.submit(organization.closest('form'));
      expect(saveMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
    await act(async () => finish(receipt(saveMock.mock.calls[0][0])));
    expect(screen.getByRole('heading', { name: 'Ticket: Student for Bo Lee' })).toBeVisible();
  });

  it('replays the same pending write and ignores a late reply from the first send', async () => {
    let finishFirst;
    let finishRetry;
    saveMock
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishRetry = resolve; }));
    renderAt('/registration/answers-1');
    const organization = await screen.findByLabelText('Organization (required)');
    fireEvent.change(organization, { target: { value: 'Acme' } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      fireEvent.click(screen.getByRole('button', { name: /Next: Ticket: Student/ }));
      act(() => vi.advanceTimersByTime(15_000));
      fireEvent.click(screen.getByRole('button', { name: 'Try saving again' }));
      const [original, replay] = saveMock.mock.calls.map(([request]) => request);
      expect(original).toMatchObject({ ticketId: 't1', expectedAnswerRevision: null, requestId: expect.any(String), answers: { organization: 'Acme' } });
      expect(replay).toEqual(original);
      expect(screen.getByText('Saving your answers…')).toBeVisible();
      await act(async () => finishFirst(receipt(original)));
      expect(organization).toHaveValue('Acme');
      expect(screen.getByText('Saving your answers…')).toBeVisible();
      await act(async () => finishRetry(receipt(replay)));
      expect(screen.getByRole('heading', { name: 'Ticket: Student for Bo Lee' })).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it('replays an account save when the response lacks its receipt', async () => {
    provider = 'none';
    saveMock.mockResolvedValueOnce({});
    renderAt('/registration/answers-1');
    const organization = await screen.findByLabelText('Organization (required)');
    fireEvent.change(organization, { target: { value: 'Acme' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(await screen.findByText(/We don’t know whether your answers were saved/)).toBeVisible();
    expect(organization).toHaveValue('Acme');
    expect(screen.queryByRole('link', { name: 'View your tickets (opens in a new tab)' })).toBeNull();
    fireEvent.submit(organization.closest('form'));
    expect(saveMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Try saving again' }));
    expect(await screen.findByRole('heading', { name: 'Review' })).toBeVisible();
    expect(screen.getByText('Acme')).toBeVisible();
    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(saveMock.mock.calls[1]).toEqual(saveMock.mock.calls[0]);
  });

  it('keeps the visitor’s entries when the replay is refused because the saved answers changed', async () => {
    provider = 'none';
    records['account-u1'] = { answers: { organization: 'Earlier entry' }, formRevision: 2, answerRevision: 3 };
    saveMock
      .mockRejectedValueOnce(apiError('network', 'The connection dropped.'))
      .mockRejectedValueOnce(apiError('answers-changed', 'Your saved answers changed. Reload the page to review them before saving again.'));
    renderAt('/registration/answers-1');
    const organization = await screen.findByLabelText('Organization (required)');
    fireEvent.change(organization, { target: { value: 'Acme' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Try saving again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your saved answers changed.');
    expect(organization).toHaveValue('Acme');
    expect(saveMock).toHaveBeenLastCalledWith(expect.objectContaining({ expectedAnswerRevision: 3 }));
    expect(saveMock.mock.calls[1]).toEqual(saveMock.mock.calls[0]);
    expect(screen.queryByRole('heading', { name: 'Review' })).toBeNull();
  });

  it('has one step per valid ticket, checks before saving, then saves and moves on', async () => {
    records.t2 = { answers: { organization: 'Bo Co' }, formRevision: 2 };
    renderAt();
    expect(await screen.findByRole('heading', { name: 'Ticket: General for Ada Lovelace' })).toBeInTheDocument();
    const steps = screen.getByRole('list', { name: 'Registration steps' });
    expect(steps).toHaveTextContent('Ticket: Student for Bo Lee');
    expect(steps).toHaveTextContent('Review');
    expect(steps).not.toHaveTextContent('Cy Ng');

    fireEvent.click(screen.getByRole('button', { name: /Next: Ticket: Student/ }));
    expect(await screen.findByText('Answer this question.')).toBeInTheDocument();
    expect(saveMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Organization (required)'), { target: { value: ' Acme ' } });
    fireEvent.click(screen.getByLabelText('Yes'));
    fireEvent.click(screen.getByRole('button', { name: /Next: Ticket: Student/ }));
    expect(await screen.findByRole('heading', { name: 'Ticket: Student for Bo Lee' })).toBeInTheDocument();
    expect(saveMock).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 't1', formRevision: 2, answers: { organization: 'Acme', photoConsent: true },
    }));
    // The second ticket is pre-filled from its saved record.
    expect(screen.getByLabelText('Organization (required)')).toHaveValue('Bo Co');
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));

    expect(await screen.findByRole('heading', { name: 'Review' })).toBeInTheDocument();
    expect(screen.getByText('Your answers are saved. You can change them until registration closes.')).toBeInTheDocument();
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByText('Yes')).toBeInTheDocument();
    expect(screen.getByText('Bo Co')).toBeInTheDocument();
  });

  it('answers once for the account when the event sells no tickets', async () => {
    provider = 'none';
    renderAt('/registration/answers-1');
    expect(await screen.findByRole('heading', { name: 'Your answers' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Organization (required)'), { target: { value: 'Acme' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await screen.findByRole('heading', { name: 'Review' });
    expect(saveMock).toHaveBeenCalledWith(expect.objectContaining({ account: true, answers: { organization: 'Acme' } }));
  });

  it('shows the server’s per-question errors on the fields', async () => {
    provider = 'none';
    saveMock.mockRejectedValueOnce(apiError('bad-request', 'answers.organization: Use at most 200 characters.'));
    renderAt();
    fireEvent.change(await screen.findByLabelText('Organization (required)'), { target: { value: 'Acme' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(await screen.findByText('Use at most 200 characters.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your answers' })).toBeInTheDocument();
  });

  it('reloads changed questions and keeps answers whose question is still asked', async () => {
    provider = 'none';
    saveMock.mockRejectedValueOnce(apiError('form-changed', 'The questions changed.'));
    renderAt();
    fireEvent.change(await screen.findByLabelText('Organization (required)'), { target: { value: 'Acme' } });
    fireEvent.click(screen.getByLabelText('No'));
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(await screen.findByText(/The questions changed while you were answering/)).toBeInTheDocument();
    act(() => formListener({
      standard: { organization: { enabled: true, required: true }, jobTitle: { enabled: true, required: false } },
      custom: [],
      revision: 3,
    }));
    expect(await screen.findByLabelText('Job title')).toBeInTheDocument();
    expect(screen.getByLabelText('Organization (required)')).toHaveValue('Acme');
    expect(screen.queryByLabelText('No')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await screen.findByRole('heading', { name: 'Review' });
    expect(saveMock).toHaveBeenLastCalledWith(expect.objectContaining({ formRevision: 3, answers: { organization: 'Acme' } }));
  });

  it('keeps reading a saved answer with its own question after the form changes', async () => {
    currentForm = { standard: {}, custom: [{ id: 'q_guest', kind: 'yes_no', label: 'Bringing a guest?', help: '', choices: [], required: true }], revision: 2 };
    saveMock
      .mockImplementationOnce(async (request) => receipt(request))
      .mockRejectedValueOnce(apiError('form-changed', 'The questions changed.'));
    renderAt();
    fireEvent.click(await screen.findByLabelText('Yes'));
    fireEvent.click(screen.getByRole('button', { name: /Next: Ticket: Student/ }));
    await screen.findByRole('heading', { name: 'Ticket: Student for Bo Lee' });
    fireEvent.click(screen.getByLabelText('No'));
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(await screen.findByText(/The questions changed while you were answering/)).toBeInTheDocument();
    // The organizer made the same question short text.
    act(() => formListener({ standard: {}, custom: [{ id: 'q_guest', kind: 'short_text', label: 'Guest name', help: '', choices: [], required: false }], revision: 3 }));
    fireEvent.click(screen.getByRole('link', { name: /Review/ }));
    await screen.findByRole('heading', { name: 'Review' });
    // Ticket 1's saved yes still reads as Yes, not as "Not answered".
    expect(screen.getByText('Yes')).toBeInTheDocument();
  });

  it('saves after staff rename a choice the attendee picked, and says that the choice is gone', async () => {
    tickets = [TICKETS[0]];
    currentForm = { standard: { jobTitle: { enabled: true } }, custom: [
      { id: 'q_works', kind: 'many_choices', label: 'Which workshops?', choices: ['Audio', 'Video'], required: true },
      { id: 'q_track', kind: 'one_choice', label: 'Which track?', choices: ['Data', 'Design'], required: false },
    ], revision: 3 };
    records.t1 = { answers: { q_works: ['Audio', 'Film'], q_track: 'Maps' }, formRevision: 2, answerRevision: 1 };
    renderAt();
    for (const name of ['Which workshops? (required)', 'Which track?']) {
      expect(await screen.findByRole('group', { name })).toHaveAccessibleDescription('A choice you made is no longer offered.');
    }
    expect(screen.getByLabelText('Audio')).toBeChecked();
    fireEvent.change(screen.getByLabelText('Job title'), { target: { value: 'Editor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    expect(saveMock.mock.calls[0][0].answers).toEqual({ jobTitle: 'Editor', q_works: ['Audio'] });
  });

  it('does not count a saved ticket that lacks a required answer as done', async () => {
    tickets = [TICKETS[0]];
    records.t1 = { answers: { photoConsent: true }, holderAsked: ['photoConsent'], formRevision: 1, answerRevision: 1 };
    renderAt('/registration/review');
    expect(await screen.findByRole('heading', { name: 'Review' })).toBeInTheDocument();
    expect(screen.queryByText(/Your answers are saved/)).toBeNull();
    expect(screen.getByRole('link', { name: /Your answers/ })).toHaveTextContent('To do');
  });

  it.each([
    ['left blank keeps the earlier answer under its earlier words', false, []],
    ['answered again records the new words, even with the same answer', true, ['photoConsent']],
  ])('asks a reworded consent question again: %s (issue 1520)', async (_name, choose, reanswered) => {
    tickets = [TICKETS[0]];
    currentForm = { ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true, required: false, label: 'May we film you?' } } };
    records.t1 = {
      answers: { organization: 'Example News', photoConsent: true }, holderAsked: ['photoConsent'], formRevision: 1, answerRevision: 1,
      questions: [{ id: 'photoConsent', name: 'Photo consent', label: 'May the organizers photograph you and use the photos?', help: '', kind: 'yes_no', choices: [] }],
    };
    renderAt();
    expect(await screen.findByText(/Your earlier answer is not on record under this wording/)).toBeInTheDocument();
    expect(screen.getByLabelText('Yes')).not.toBeChecked();
    expect(screen.getByLabelText('No')).not.toBeChecked();
    if (choose) fireEvent.click(screen.getByLabelText('Yes'));
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    expect(saveMock.mock.calls[0][0].answers.photoConsent).toBe(true);
    expect(saveMock.mock.calls[0][0].reanswered).toEqual(reanswered);
  });

  it('keeps a same-answer reaffirmation across a reload, and lets it be cleared (issue 1520)', async () => {
    tickets = [TICKETS[0]];
    currentForm = { ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true, required: false, label: 'May we film you?' } } };
    records.t1 = {
      answers: { organization: 'Example News', photoConsent: true }, holderAsked: ['photoConsent'], formRevision: 1, answerRevision: 1,
      questions: [{ id: 'photoConsent', name: 'Photo consent', label: 'May the organizers photograph you and use the photos?', help: '', kind: 'yes_no', choices: [] }],
    };
    const first = renderAt();
    fireEvent.click(await screen.findByLabelText('Yes'));
    first.unmount();
    renderAt();
    await waitFor(() => expect(screen.getByLabelText('Yes')).toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: 'Clear my choice and keep my earlier answer' }));
    expect(screen.getByLabelText('Yes')).not.toBeChecked();
    expect(screen.getByText(/Your earlier answer is not on record under this wording/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    expect(saveMock.mock.calls[0][0]).toMatchObject({ answers: { photoConsent: true }, reanswered: [] });
  });

  it('does not count an answer carried over a form change as agreeing to new wording (issue 1520)', async () => {
    tickets = [TICKETS[0]];
    const asked = 'May the organizers photograph you and use the photos?';
    currentForm = { ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true, required: false, label: asked } } };
    records.t1 = {
      answers: { organization: 'Example News', photoConsent: true }, holderAsked: ['photoConsent'], formRevision: 2, answerRevision: 1,
      questions: [{ id: 'photoConsent', name: 'Photo consent', label: asked, help: '', kind: 'yes_no', choices: [] }],
    };
    saveMock.mockRejectedValueOnce(apiError('form-changed', 'The questions changed.'));
    renderAt();
    fireEvent.change(await screen.findByLabelText('Organization (required)'), { target: { value: 'Acme' } });
    expect(screen.getByLabelText('Yes')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(await screen.findByText(/The questions changed while you were answering/)).toBeInTheDocument();
    act(() => formListener({ ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true, required: false, label: 'May we film you?' } }, revision: 3 }));
    expect(await screen.findByText(/Your earlier answer is not on record under this wording/)).toBeInTheDocument();
    expect(screen.getByLabelText('Yes')).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(2));
    expect(saveMock.mock.calls[1][0]).toMatchObject({ formRevision: 3, answers: { organization: 'Acme', photoConsent: true }, reanswered: [] });
  });

  it('keeps the saved answer when staff restore the earlier words after a cleared choice (issue 1520)', async () => {
    const clear = true;
    tickets = [TICKETS[0]];
    const asked = 'May the organizers photograph you and use the photos?';
    currentForm = { ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true, required: false, label: 'May we film you?' } } };
    records.t1 = {
      answers: { organization: 'Example News', photoConsent: true }, holderAsked: ['photoConsent'], formRevision: 2, answerRevision: 1,
      questions: [{ id: 'photoConsent', name: 'Photo consent', label: asked, help: '', kind: 'yes_no', choices: [] }],
    };
    saveMock.mockRejectedValueOnce(apiError('form-changed', 'The questions changed.'));
    renderAt();
    fireEvent.click(await screen.findByLabelText('No'));
    if (clear) fireEvent.click(screen.getByRole('button', { name: 'Clear my choice and keep my earlier answer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(await screen.findByText(/The questions changed while you were answering/)).toBeInTheDocument();
    act(() => formListener({ ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true, required: false, label: asked } }, revision: 3 }));
    await waitFor(() => expect(screen.getByLabelText('Yes')).toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(2));
    expect(saveMock.mock.calls[1][0]).toMatchObject({ formRevision: 3, answers: { photoConsent: true }, reanswered: [] });
  });

  it.each([
    ['a first answer', null, true, 'Yes'],
    ['a changed answer', true, false, 'No'],
    ['a choice under new words that staff then undo', true, false, 'No', true],
  ])('asks again for %s when the words change before the save (issue 1520)', async (_name, savedAnswer, chosen, label, restore) => {
    tickets = [TICKETS[0]];
    const asked = 'May the organizers photograph you and use the photos?';
    const firstShown = restore ? 'May we film you?' : asked;
    const nextShown = restore ? asked : 'May we film you?';
    currentForm = { ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true, required: false, label: firstShown } } };
    if (savedAnswer !== null) {
      records.t1 = {
        answers: { organization: 'Example News', photoConsent: savedAnswer }, holderAsked: ['photoConsent'], formRevision: 2, answerRevision: 1,
        questions: [{ id: 'photoConsent', name: 'Photo consent', label: asked, help: '', kind: 'yes_no', choices: [] }],
      };
    }
    saveMock.mockRejectedValueOnce(apiError('form-changed', 'The questions changed.'));
    renderAt();
    if (savedAnswer === null) fireEvent.change(await screen.findByLabelText('Organization (required)'), { target: { value: 'Acme' } });
    fireEvent.click(await screen.findByLabelText(label));
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(await screen.findByText(/The questions changed while you were answering/)).toBeInTheDocument();
    act(() => formListener({ ...FORM, standard: { ...FORM.standard, photoConsent: { enabled: true, required: false, label: nextShown } }, revision: 3 }));
    await waitFor(() => expect(screen.getByLabelText(label)).not.toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(await screen.findByText('The organizers changed this question. Choose your answer again.')).toBeInTheDocument();
    expect(saveMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText(label));
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(2));
    expect(saveMock.mock.calls[1][0]).toMatchObject({ formRevision: 3, answers: { photoConsent: chosen } });
  });

  it('shows the directory setting the profile page set since, and sends the directory answer as a choice only when chosen', async () => {
    tickets = [TICKETS[0]];
    currentForm = { standard: { directoryListing: { enabled: true } }, custom: [], revision: 2 };
    records.t1 = { answers: { directoryListing: 'private' }, formRevision: 2, answerRevision: 1, questions: answeredQuestions(currentForm, { directoryListing: 'private' }) };
    profile = { profileVisibility: 'public' };
    // The server keeps the account's setting when the answer was not chosen again.
    saveMock.mockImplementationOnce(async (request) => receipt({ ...request, answers: { directoryListing: 'public' } }));
    renderAt();
    const listed = 'Yes, list me in the public attendee directory';
    expect(await screen.findByLabelText(listed)).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await screen.findByRole('heading', { name: 'Review' });
    expect(saveMock.mock.calls[0][0]).toMatchObject({ answers: { directoryListing: 'private' }, reanswered: [] });
    expect(screen.getByText(listed)).toBeVisible();

    fireEvent.click(screen.getAllByRole('link', { name: /Your answers/ })[0]);
    fireEvent.click(await screen.findByLabelText('Do not list me'));
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await screen.findByRole('heading', { name: 'Review' });
    expect(saveMock.mock.calls[1][0]).toMatchObject({ answers: { directoryListing: 'private' }, reanswered: ['directoryListing'] });
    expect(screen.getByText('Do not list me')).toBeVisible();
  });

  it('asks the holder about photos and offers only available directory choices', async () => {
    features = {};
    tickets = [TICKETS[0]];
    currentForm = { ...FORM, standard: { ...FORM.standard, directoryListing: { enabled: true } } };
    records.t1 = { answers: { organization: 'Acme', photoConsent: true }, holderAsked: [], formRevision: 2, answerRevision: 1 };
    renderAt('/registration/answers-1');
    expect(await screen.findByRole('radio', { name: 'Yes' })).not.toBeChecked();
    expect(screen.queryByRole('radio', { name: 'Yes, list me in the public attendee directory' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'No' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Do not list me' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledWith(expect.objectContaining({
      answers: { organization: 'Acme', photoConsent: false, directoryListing: 'private' },
    })));
  });

  it('shows a link in saved help text as a new-tab link on the review', async () => {
    currentForm = { standard: {}, custom: [{ id: 'q_rules', kind: 'yes_no', label: 'I agree to the rules', help: 'Read the [Code of Conduct](https://example.org/coc).', choices: [], required: true }], revision: 2 };
    saveMock.mockImplementation(async (request) => receipt(request));
    renderAt();
    fireEvent.click(await screen.findByLabelText('Yes'));
    fireEvent.click(screen.getByRole('button', { name: /Next: Ticket: Student/ }));
    await screen.findByRole('heading', { name: 'Ticket: Student for Bo Lee' });
    fireEvent.click(screen.getByLabelText('Yes'));
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    await screen.findByRole('heading', { name: 'Review' });
    const links = screen.getAllByRole('link', { name: /Code of Conduct/ });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).toHaveAttribute('href', 'https://example.org/coc');
      expect(link).toHaveAttribute('target', '_blank');
    }
    expect(screen.queryByText(/\[Code of Conduct\]/)).toBeNull();
  });

  it('asks nothing when it opens after registration has closed (issue 2705)', async () => {
    provider = 'none';
    event = { id: 'ev', timezone: 'UTC', announcedAt: '2020-01-01T00:00', registration: { closesAt: '2020-02-01T00:00' } };
    renderAt();
    expect(await screen.findByText(/Registration has closed/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Organization (required)')).toBeNull();
    expect(screen.getByText('No answers were saved.')).toBeInTheDocument();
    event = { id: 'ev' };
  });

  it('never says that all answers are saved while it reads the missing tickets again', async () => {
    authValue = { ...authValue, accountLinks: { pending: true } };
    tickets = [TICKETS[0]];
    records.t1 = { answers: { organization: 'Acme' }, formRevision: 2, answerRevision: 1, holderAsked: ['photoConsent'] };
    const page = () => (
      <MemoryRouter initialEntries={['/registration/review']}>
        <Routes><Route path="/registration/:stepSlug" element={<CompleteRegistration />} /></Routes>
      </MemoryRouter>
    );
    const { rerender } = render(page());
    expect(await screen.findByText(/Your answers are saved/)).toBeInTheDocument();
    tickets = apiError('network', 'The connection dropped.');
    authValue = { ...authValue, accountLinks: { pending: false } };
    rerender(page());
    const retry = await screen.findByRole('button', { name: 'Try again' });
    tickets = new Promise(() => {});
    fireEvent.click(retry);
    expect(screen.getByText('Loading all of your tickets…')).toBeInTheDocument();
    expect(screen.queryByText(/Your answers are saved/)).toBeNull();
  });

  it('keeps the focus on the closed page when it reads the missing tickets again', async () => {
    event = { id: 'ev', timezone: 'UTC', announcedAt: '2020-01-01T00:00', registration: { closesAt: '2020-02-01T00:00' } };
    authValue = { ...authValue, accountLinks: { pending: true } };
    const page = () => (
      <MemoryRouter initialEntries={['/registration']}>
        <Routes><Route path="/registration" element={<CompleteRegistration />} /></Routes>
      </MemoryRouter>
    );
    const { rerender } = render(page());
    const note = await screen.findByText(/Registration has closed/);
    tickets = apiError('network', 'The connection dropped.');
    authValue = { ...authValue, accountLinks: { pending: false } };
    rerender(page());
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(note).toHaveFocus();
    event = { id: 'ev' };
  });

  it('turns read-only once registration has closed', async () => {
    provider = 'none';
    records['account-u1'] = { answers: { organization: 'Acme' }, formRevision: 2 };
    saveMock.mockRejectedValueOnce(apiError('registration-closed', 'Registration is closed.'));
    renderAt();
    await screen.findByLabelText('Organization (required)');
    fireEvent.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(await screen.findByText(/Registration has closed/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: /Next/ })).not.toBeInTheDocument());
    expect(screen.getByText('Acme')).toBeInTheDocument();
    // Saved with no snapshot, so the words this answer was given under are unknown (issue 1519).
    expect(screen.getByText('The wording you answered was not recorded.')).toBeInTheDocument();
  });
});

describe('CompleteRegistration in Spanish', () => {
  const spanish = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, words) => words };
  const page = (language, path) => (
    <LanguageContext.Provider value={language}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/registration" element={<CompleteRegistration />} />
          <Route path="/registration/:stepSlug" element={<CompleteRegistration />} />
        </Routes>
      </MemoryRouter>
    </LanguageContext.Provider>
  );
  // Words of the page's own English. The questions keep the organizer's words.
  const ENGLISH = /\b(your|answers?|saved|step|next|back|required|review|ticket|not|registration)\b/i;

  it('shows no English of its own from the first question to the saved answers', async () => {
    tickets = TICKETS.slice(0, 1);
    const { container } = render(page(spanish, '/registration'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Completa tu inscripción' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente: Resumen' }));
    const organization = screen.getByLabelText('Organización (obligatoria)');
    expect(organization).toHaveAccessibleDescription(/Responde esta pregunta\./);
    expect(container.textContent).not.toMatch(ENGLISH);

    saveMock.mockRejectedValueOnce(Object.assign(apiError('bad-request', 'Refused in English.'), { status: 400 }));
    fireEvent.change(organization, { target: { value: 'Redacción' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Sí' }));
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente: Resumen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron guardar tus respuestas. Tus respuestas siguen aquí.');

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente: Resumen' }));
    expect(await screen.findByText('Tus respuestas están guardadas. Puedes cambiarlas hasta que cierre la inscripción.')).toBeInTheDocument();
    expect(screen.getByText('Sí')).toBeInTheDocument();
    expect(saveMock.mock.lastCall[0]).toMatchObject({ language: 'es', answers: { organization: 'Redacción', photoConsent: true } });
    expect(container.textContent).not.toMatch(ENGLISH);
  });

  it('names each ticket, and follows a language change without a new read', async () => {
    const { rerender } = render(page(englishLanguage, '/registration'));
    expect(await screen.findByRole('heading', { level: 2, name: 'Ticket: General for Ada Lovelace' })).toBeInTheDocument();
    rerender(page(spanish, '/registration'));
    expect(screen.getByRole('heading', { level: 2, name: 'Entrada: General para Ada Lovelace' })).toBeInTheDocument();
  });

  it('says that a ticket is needed first', async () => {
    tickets = [];
    render(page(spanish, '/registration'));
    expect(await screen.findByText('Primero necesitas una entrada')).toBeInTheDocument();
  });
});
