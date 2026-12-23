// The /pitch page: the five-step pitch stepper (ADR 0008 §2), and the
// external-form mode that replaces it for a whole call.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

// `undefined` keeps the subscription waiting for its first snapshot.
let pitchCall;
let user;
let authLoading;
let listener;
const call = vi.fn();
vi.mock('../lib/pitchSource.js', () => ({
  subscribePitchCall: (onNext, onError) => {
    listener = { onNext, onError };
    if (pitchCall !== undefined) onNext(pitchCall);
    return () => {};
  },
}));
vi.mock('../contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ user, loading: authLoading, signOut: vi.fn() }),
}));
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig: { shortName: 'Example Summit' } }),
}));
vi.mock('../admin/adminApi.js', () => ({ useAdminApi: () => call }));
const deployed = vi.hoisted(() => ({ pitchCall: null }));
vi.mock('@generated/eventConfig.js', async (importOriginal) => ({
  ...(await importOriginal()),
  get pitchCall() { return deployed.pitchCall; },
}));
vi.mock('../components/SignInPanel.jsx', () => ({
  default: () => <p>Sign-in panel</p>,
  FormError: ({ message }) => (message ? <p role="alert">{message}</p> : null),
}));

import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import SessionPitch from './SessionPitch.jsx';
import { DRAFT_KEY } from '../lib/pitchDraft.js';

const FORM = 'https://airtable.com/appExample/shrExample';
const OPEN_UNTIL = '2999-01-31T23:59:59Z';
const NATIVE = { enabled: true, closesAt: OPEN_UNTIL, externalFormUrl: null };
const WITH_LISTS = {
  ...NATIVE,
  formOptions: { formats: ['Panel', 'Workshop'], lengths: [30, 60], tracks: ['Audience'], maxCoPresenters: 2 },
};
const SIGNED_IN = { email: 'ada@example.org', emailVerified: true, displayName: 'Ada Reporter' };

let location;
function Where() {
  location = useLocation();
  return null;
}

function pitchRoute(path, language = englishLanguage) {
  return (
    <LanguageContext.Provider value={language}><MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/pitch" element={<><SessionPitch /><Where /></>} />
        <Route path="/pitch/:stepSlug" element={<><SessionPitch /><Where /></>} />
      </Routes>
    </MemoryRouter></LanguageContext.Provider>
  );
}

function renderPitch(path = '/pitch') { return render(pitchRoute(path)); }

const stepHeading = () => document.getElementById('pitch-step-heading');
const next = () => fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  deployed.pitchCall = null;
  user = null;
  authLoading = false;
  location = null;
  call.mockReset();
  sessionStorage.clear();
});
afterEach(cleanup);

describe('SessionPitch with an external form', () => {
  it('links to the external form while the call is open and hides the stepper', () => {
    pitchCall = { enabled: true, closesAt: OPEN_UNTIL, externalFormUrl: FORM };
    renderPitch();
    expect(screen.getByRole('status')).toHaveTextContent('Submissions are open');
    const link = screen.getByRole('link', { name: /Open the pitch form/ });
    expect(link).toHaveAttribute('href', FORM);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(screen.queryByLabelText(/Session title/)).toBeNull();
    expect(screen.queryByRole('list', { name: 'Pitch steps' })).toBeNull();
    expect(screen.queryByText(/verified email address is required/)).toBeNull();
  });

  it('shows no link once the call is closed', () => {
    for (const value of [
      { enabled: false, closesAt: OPEN_UNTIL, externalFormUrl: FORM },
      { enabled: true, closesAt: '2000-01-01T00:00:00Z', externalFormUrl: FORM },
    ]) {
      pitchCall = value;
      renderPitch();
      expect(screen.getByRole('status')).toHaveTextContent('Submissions are closed');
      expect(screen.queryByRole('link', { name: /Open the pitch form/ })).toBeNull();
      expect(screen.getByText('The pitch form is not available now.')).toBeInTheDocument();
      cleanup();
    }
  });

  it('never links to an address the server would refuse', () => {
    for (const externalFormUrl of ['http://airtable.com/shr', 'javascript:alert(1)']) {
      pitchCall = { enabled: true, closesAt: OPEN_UNTIL, externalFormUrl };
      renderPitch();
      expect(screen.queryByRole('link', { name: /Open the pitch form/ })).toBeNull();
      expect(screen.getByLabelText(/Session title/)).toBeInTheDocument();
      cleanup();
    }
  });

  it('keeps the external form mode through a read error', () => {
    pitchCall = { enabled: true, closesAt: OPEN_UNTIL, externalFormUrl: FORM };
    renderPitch();
    act(() => listener.onError(new Error('offline')));
    expect(screen.getByRole('status')).toHaveTextContent('Checking your connection…');
    expect(screen.queryByLabelText(/Session title/)).toBeNull();
    expect(screen.getByText('The pitch form is not available now.')).toBeInTheDocument();
  });
});

describe('SessionPitch before the call is known', () => {
  it('retries a stalled call read without guessing whether submissions are open', () => {
    pitchCall = undefined;
    vi.useFakeTimers();
    try {
      renderPitch();
      const first = listener;
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.getByRole('status')).toHaveTextContent('We don’t know whether submissions are open yet.');
      expect(screen.queryByLabelText(/Session title/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      act(() => first.onNext({ enabled: false }));
      expect(screen.queryByText('Submissions are closed')).toBeNull();
      act(() => listener.onNext(NATIVE));
      expect(screen.getByRole('status')).toHaveTextContent('Submissions are open');
      expect(screen.getByLabelText(/Session title/)).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stages the call check outside the busy region and clears it on a listener error', () => {
    pitchCall = undefined;
    vi.useFakeTimers();
    try {
      renderPitch();
      const status = screen.getByRole('status');
      const region = screen.getByRole('region', { name: 'Submission availability' });
      expect(status.closest('[aria-busy="true"]')).toBeNull();
      expect(status).toBeEmptyDOMElement();
      expect(screen.getByText('Checking submissions…')).toBeVisible();
      // The check stands in the line "Submissions are open" takes, with no
      // block padding, so the answer moves nothing below it (#615).
      const shape = document.querySelector('.loading-state');
      expect(shape).toContainElement(screen.getByText('Checking submissions…'));
      expect(shape).not.toHaveClass('py-xl');
      expect(region).toHaveAttribute('aria-busy', 'true');
      expect(screen.queryByLabelText(/Session title/)).toBeNull();
      expect(screen.queryByRole('link', { name: /Open the pitch form/ })).toBeNull();
      act(() => vi.advanceTimersByTime(1000));
      expect(status.textContent).toBe('Checking submissions…');
      act(() => vi.advanceTimersByTime(9000));
      expect(status.textContent).toBe('This is taking longer than usual. We’re still waiting for a response.');

      act(() => listener.onError(new Error('offline')));
      expect(screen.getByRole('status')).toBe(status);
      expect(region).toHaveAttribute('aria-busy', 'false');
      expect(status.textContent).toBe('Checking your connection…');
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.queryByRole('button', { name: 'Try loading again' })).not.toBeInTheDocument();

      act(() => listener.onNext(NATIVE));
      expect(screen.getByRole('status')).toBe(status);
      expect(status.textContent).toBe('Submissions are open');
      expect(screen.getByLabelText(/Session title/)).toBeInTheDocument();
      expect(call).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the availability lines while the call is checked', () => {
  // Each case: the deployed call, then the lines under the check. The live
  // answer equal to the deployed call keeps the lines in place (#1580).
  const lines = () => [...screen.getByRole('region', { name: 'Submission availability' }).querySelectorAll('p')].map((p) => p.textContent);
  it.each([
    ['open with no deadline', { enabled: true, closesAt: null, externalFormUrl: null }],
    ['open until a deadline', { enabled: true, closesAt: OPEN_UNTIL, externalFormUrl: null }],
    ['open with an external form', { enabled: true, closesAt: null, externalFormUrl: FORM }],
    ['closed', { enabled: false, closesAt: null, externalFormUrl: null }],
  ])('sizes them from the deployed call, %s, hidden, and the same live answer moves none', (_, value) => {
    pitchCall = undefined;
    deployed.pitchCall = value;
    renderPitch();
    expect(screen.getByText('Checking submissions…')).toBeVisible();
    const region = screen.getByRole('region', { name: 'Submission availability' });
    // The deployed lines hold their space but are not shown as current.
    expect(region).toHaveClass('invisible');
    const before = lines();
    act(() => listener.onNext(value));
    expect(screen.queryByText('Checking submissions…')).toBeNull();
    expect(region).not.toHaveClass('invisible');
    expect(lines()).toEqual(before);
  });

  it('draws the live answer when the call changed after the deploy', () => {
    pitchCall = undefined;
    deployed.pitchCall = { enabled: true, closesAt: null, externalFormUrl: null };
    renderPitch();
    expect(screen.getByText(/There is no set deadline/)).toBeInTheDocument();
    act(() => listener.onNext({ enabled: false, closesAt: null }));
    expect(screen.queryByText(/There is no set deadline/)).toBeNull();
  });

  it('drops the deployed lines on a read error', () => {
    pitchCall = undefined;
    deployed.pitchCall = { enabled: true, closesAt: null, externalFormUrl: null };
    renderPitch();
    act(() => listener.onError(new Error('offline')));
    expect(screen.queryByText(/There is no set deadline/)).toBeNull();
  });

  it('keeps the deployed lines hidden while a stalled check does not know the answer', () => {
    pitchCall = undefined;
    deployed.pitchCall = { enabled: true, closesAt: null, externalFormUrl: null };
    vi.useFakeTimers();
    try {
      renderPitch();
      act(() => vi.advanceTimersByTime(70_000));
      expect(screen.getByRole('status').textContent).toBe('We don’t know whether submissions are open yet.');
      expect(screen.getByRole('region', { name: 'Submission availability' })).toHaveClass('invisible');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the pitch stepper', () => {
  it('opens on the first step, with every step listed and the later ones not started', () => {
    pitchCall = NATIVE;
    renderPitch();
    expect(stepHeading()).toHaveTextContent('Your session');
    expect(screen.getByText('Step 1 of 5')).toBeInTheDocument();
    const items = within(screen.getByRole('list', { name: 'Pitch steps' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      '1Your sessionTo do', '2FormatNot started', '3PresentersNot started', '4Accessibility and notesNot started', '5Review and submitNot started',
    ]);
    // Sign-in waits for the Review step.
    expect(screen.queryByText('Sign-in panel')).toBeNull();
  });

  it('shows the site\'s own step titles, labels and help text, and the default for the rest', () => {
    pitchCall = { ...NATIVE, formOptions: { formats: [], lengths: [], tracks: [], maxCoPresenters: 0, wording: {
      accessStep: 'Access and notes', reviewStep: 'Check and send', titleLabel: 'Talk title', titleHelp: 'Ten words or fewer.',
    } } };
    renderPitch();
    const items = within(screen.getByRole('list', { name: 'Pitch steps' })).getAllByRole('listitem');
    expect(items[3]).toHaveTextContent('Access and notes');
    expect(items[4]).toHaveTextContent('Check and send');
    expect(screen.getByLabelText('Talk title')).toHaveAccessibleDescription('Ten words or fewer.');
    expect(screen.getByLabelText(/One-line summary \(optional\)/)).toHaveAccessibleDescription('One sentence the organizers can read at a glance.');
  });

  it('words the format questions as the site set them, in both the list and the free-text form', () => {
    pitchCall = { ...WITH_LISTS, formOptions: { ...WITH_LISTS.formOptions, wording: { formatLabel: 'Session type', trackLabel: 'Strand', lengthMinutesHelp: 'Pick the closest.' } } };
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'T', description: 'D' }));
    renderPitch('/pitch/format');
    expect(screen.getByRole('combobox', { name: 'Session type' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Strand' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Length' })).toHaveAccessibleDescription('Pick the closest.');
    cleanup();
    // The review summary names the answers with the same labels.
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'T', description: 'D', format: 'Panel', track: 'Audience', visited: ['session', 'format', 'presenters', 'access'], leadName: 'Ada' }));
    renderPitch('/pitch/review');
    expect(stepHeading()).toHaveTextContent('Review and submit');
    expect(screen.getByText('Session type')).toBeInTheDocument();
    expect(screen.getByText('Strand')).toBeInTheDocument();
    expect(screen.queryByText('Track')).toBeNull();
    cleanup();
    pitchCall = { ...NATIVE, formOptions: { formats: [], lengths: [], tracks: [], maxCoPresenters: 0, wording: { formatLabel: 'Session type' } } };
    renderPitch('/pitch/format');
    expect(screen.getByRole('textbox', { name: /Session type \(optional\)/ })).toHaveAccessibleDescription('For example, panel or workshop.');
  });

  it('checks only the open step on Next, stays on it, and names each problem', async () => {
    pitchCall = NATIVE;
    renderPitch('/pitch/session');
    next();
    expect(await screen.findByText('Enter a session title.')).toBeInTheDocument();
    expect(screen.getByText('Describe your session idea.')).toBeInTheDocument();
    expect(location.pathname).toBe('/pitch/session');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Session title/)));
    expect(call).not.toHaveBeenCalled();
  });

  it('walks every step, shows the answers on Review with Edit links, and submits one body', async () => {
    pitchCall = WITH_LISTS;
    user = SIGNED_IN;
    call.mockResolvedValue({ id: 'pitch-1', ok: true });
    renderPitch();

    type(/Session title/, 'Local news in the library');
    type(/One-line summary/, 'Libraries host newsrooms.');
    type(/Session description/, 'A full description.');
    next();
    await waitFor(() => expect(location.pathname).toBe('/pitch/format'));
    expect(stepHeading()).toHaveTextContent('Format');
    fireEvent.change(screen.getByRole('combobox', { name: 'Format' }), { target: { value: 'Workshop' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Length' }), { target: { value: '60' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Track' }), { target: { value: 'Audience' } });
    type(/Who is it for/, 'beginner');
    next();

    await waitFor(() => expect(location.pathname).toBe('/pitch/presenters'));
    // The lead presenter's name starts from the account.
    expect(screen.getByLabelText(/Your name/)).toHaveValue('Ada Reporter');
    expect(screen.getByText(/ada@example.org, the address you signed in with/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add a co-presenter/ }));
    type(/Co-presenter 1 name/, 'Bo Writer');
    type(/Co-presenter 1 email/, 'bo@example.org');
    next();

    await waitFor(() => expect(location.pathname).toBe('/pitch/access'));
    type(/Accessibility needs/, 'Step-free stage.');
    next();

    await waitFor(() => expect(location.pathname).toBe('/pitch/review'));
    expect(screen.getByText('Submitting as ada@example.org')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit your session' })).toHaveAttribute('href', '/pitch/session');
    expect(screen.getByText('Bo Writer · bo@example.org')).toBeInTheDocument();
    expect(screen.getByText('60 minutes')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Submit pitch' }));
    expect(await screen.findByText('Agree to organizer review before submitting.')).toBeInTheDocument();
    expect(call).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit pitch' }));
    expect(await screen.findByRole('heading', { name: 'Your pitch is saved' })).toBeInTheDocument();
    expect(call).toHaveBeenCalledOnce();
    const [name, body] = call.mock.calls[0];
    expect(name).toBe('submitSessionPitch');
    expect(body).toMatchObject({
      title: 'Local news in the library',
      summary: 'Libraries host newsrooms.',
      format: 'Workshop',
      lengthMinutes: 60,
      track: 'Audience',
      audienceLevel: 'beginner',
      leadName: 'Ada Reporter',
      presenters: [{ name: 'Bo Writer', email: 'bo@example.org', organization: null, role: null }],
      accessNeeds: 'Step-free stage.',
      notes: null,
      consent: true,
    });
    expect(body.submissionKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('sends an address of a step that cannot open yet to the first step that needs work', async () => {
    pitchCall = NATIVE;
    renderPitch('/pitch/review');
    await waitFor(() => expect(location.pathname).toBe('/pitch/session'));
    cleanup();
    // An unknown address goes to /pitch, which opens on the first step.
    renderPitch('/pitch/no-such-step');
    await waitFor(() => expect(location.pathname).toBe('/pitch'));
    expect(stepHeading()).toHaveTextContent('Your session');
  });

  it('shows the staff lists as choices, and a free-text format with no list', () => {
    pitchCall = WITH_LISTS;
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'T', description: 'D' }));
    renderPitch('/pitch/format');
    expect(screen.getByRole('combobox', { name: 'Format' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Track' })).toBeInTheDocument();
    cleanup();
    pitchCall = NATIVE;
    renderPitch('/pitch/format');
    expect(screen.getByRole('textbox', { name: /Format \(optional\)/ })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Track' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Length' })).toBeNull();
  });

  it('lets the reader move on when staff removed a question the reader had answered', async () => {
    pitchCall = { ...NATIVE, formOptions: { formats: [], lengths: [], tracks: [], maxCoPresenters: 0 } };
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'T', description: 'D', leadName: 'Ada', lengthMinutes: 45, track: 'Old',
      presenters: [{ name: 'Bo', email: 'bo@example.org' }] }));
    renderPitch('/pitch/format');
    next();
    await waitFor(() => expect(location.pathname).toBe('/pitch/presenters'));
    next();
    await waitFor(() => expect(location.pathname).toBe('/pitch/access'));
  });

  it('hides co-presenters when the call takes one presenter per pitch', () => {
    pitchCall = { ...WITH_LISTS, formOptions: { ...WITH_LISTS.formOptions, maxCoPresenters: 0 } };
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'T', description: 'D' }));
    renderPitch('/pitch/presenters');
    expect(screen.getByLabelText(/Your name/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add a co-presenter/ })).toBeNull();
  });

  it('asks for sign-in on the Review step', () => {
    pitchCall = NATIVE;
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'T', description: 'D', leadName: 'Ada' }));
    renderPitch('/pitch/review');
    expect(screen.getByText('Sign-in panel')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit pitch' })).toBeNull();
  });

  it('keeps the Review draft and submission key while its account check settles', () => {
    pitchCall = NATIVE;
    authLoading = true;
    const draft = { title: 'Local news in the library', description: 'A full description.', leadName: 'Ada', submissionKey: 'stable-draft-key' };
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    const view = renderPitch('/pitch/review');
    const status = screen.getByText('Checking your sign-in…', { selector: '.loading-status__label' });
    const region = screen.getByRole('region', { name: 'Pitch account' });
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText(draft.title)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit pitch' })).not.toBeInTheDocument();

    authLoading = false;
    user = SIGNED_IN;
    view.rerender(pitchRoute('/pitch/review'));
    expect(region).toHaveAttribute('aria-busy', 'false');
    expect(status).not.toBeInTheDocument();
    expect(screen.getByText('Submitting as ada@example.org')).toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY))).toMatchObject(draft);
    expect(call).not.toHaveBeenCalled();
  });

  it('keeps the answers and says so when the server refuses the pitch', async () => {
    pitchCall = NATIVE;
    user = SIGNED_IN;
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'T', description: 'D', leadName: 'Ada', consent: true }));
    call.mockRejectedValue(Object.assign(new Error('You have sent several pitches in a short time. Wait 15 minutes, then try again.'), { code: 'rate-limited' }));
    renderPitch('/pitch/review');
    fireEvent.click(screen.getByRole('button', { name: 'Submit pitch' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You have sent several pitches in a short time. Wait 15 minutes, then try again. Your answers are still here. Select Submit pitch again.');
    expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY)).title).toBe('T');
  });
});

describe('SessionPitch with no deadline', () => {
  it('takes pitches with no deadline and shows no deadline or countdown', () => {
    pitchCall = { enabled: true, closesAt: null, externalFormUrl: null };
    const { container } = renderPitch();
    expect(screen.getByText('Submissions are open')).toBeInTheDocument();
    expect(screen.getByText('There is no set deadline. The organizers close submissions when they are ready.')).toBeInTheDocument();
    expect(screen.queryByText(/Deadline:/)).toBeNull();
    expect(container.querySelector('time')).toBeNull();
  });

  it('reads as closed after staff close the call by hand, and Submit is unavailable', () => {
    pitchCall = { enabled: true, closesAt: null, externalFormUrl: null };
    user = SIGNED_IN;
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'T', description: 'D', leadName: 'Ada' }));
    renderPitch('/pitch/review');
    act(() => listener.onNext({ enabled: false, closesAt: null, externalFormUrl: null }));
    expect(screen.getByText('Submissions are closed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit pitch' })).toBeDisabled();
  });

  it('treats an open call with no closesAt field as closed', () => {
    pitchCall = { enabled: true, externalFormUrl: null };
    renderPitch();
    expect(screen.getByText('Submissions are closed')).toBeInTheDocument();
  });
});

describe('the pitch form in Spanish', () => {
  const SPANISH = { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish };
  const forward = () => fireEvent.click(screen.getByRole('button', { name: /^Siguiente:/ }));

  it('checks, reviews and answers in Spanish, with the approved Spanish consent', async () => {
    pitchCall = WITH_LISTS;
    user = SIGNED_IN;
    render(pitchRoute('/pitch', SPANISH));
    expect(screen.getByRole('heading', { level: 1, name: 'Propón una sesión' })).toBeInTheDocument();
    expect(screen.getByText('La convocatoria está abierta')).toBeInTheDocument();
    forward();
    expect(screen.getByText('Escribe el título de la sesión.')).toBeInTheDocument();
    expect(screen.getByText('Describe tu idea para la sesión.')).toBeInTheDocument();
    type('Título de la sesión', 'Datos locales');
    type('Descripción de la sesión', 'Un taller.');
    forward();
    expect(stepHeading()).toHaveTextContent('Formato');
    expect(screen.getByRole('option', { name: '60 minutos' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Personas nuevas en el tema' })).toBeInTheDocument();
    forward();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar ponente' }));
    forward();
    expect(screen.getByText('Escribe el nombre de esta persona.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar ponente 1' }));
    forward();
    forward();
    expect(stepHeading()).toHaveTextContent('Revisar y enviar');
    expect(screen.getByRole('link', { name: 'Editar tu sesión' })).toBeInTheDocument();
    const consent = screen.getByRole('checkbox', { name: /^Acepto que los organizadores guarden mi propuesta y el correo con el que inicio sesión/ });
    expect(screen.getByText('Tu propuesta se mantiene privada hasta que el equipo organizador cree, edite y publique de forma expresa contenido del evento.')).not.toHaveAttribute('lang');
    fireEvent.click(consent);
    call.mockRejectedValueOnce(Object.assign(new Error('English from the server.'), { code: 'rate-limited' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar propuesta' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enviaste varias propuestas en poco tiempo. Espera 15 minutos e inténtalo de nuevo. Tus respuestas siguen aquí. Elige Enviar propuesta otra vez.');
    call.mockResolvedValueOnce({ id: 'p1' });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar propuesta' }));
    expect(await screen.findByRole('heading', { name: 'Tu propuesta está guardada' })).toBeInTheDocument();
    expect(call).toHaveBeenLastCalledWith('submitSessionPitch', expect.objectContaining({ lang: 'es', consent: true }), expect.anything());
    expect(document.body).not.toHaveTextContent(/Submit|Deadline|pitch|organizers/);
  });

  it('says in Spanish that the call is closed or on another form', () => {
    pitchCall = { ...NATIVE, enabled: false };
    const view = render(pitchRoute('/pitch', SPANISH));
    expect(screen.getByText('La convocatoria está cerrada')).toBeInTheDocument();
    expect(screen.getByText(/^La convocatoria está cerrada\. No puedes enviar/)).toBeInTheDocument();
    view.unmount();
    pitchCall = { ...NATIVE, externalFormUrl: FORM };
    render(pitchRoute('/pitch', SPANISH));
    expect(screen.getByRole('link', { name: /^Abrir el formulario de propuestas/ })).toHaveAttribute('href', FORM);
    expect(screen.getByText('No necesitas una entrada para proponer una sesión.')).toBeInTheDocument();
  });
});
