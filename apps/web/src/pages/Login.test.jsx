// Sign-in flow state machine (issue #11): mocked fetch + mocked Firebase
// auth (see src/test/setup.js). Covers send→verify→custom-token happy path,
// 429 rate-limit copy, error focus handling, and the never-block-paste rule.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { onAuthStateChanged, signInWithCustomToken } from 'firebase/auth';
import App from '../App.jsx';
import EventRouter from '../EventRouter.jsx';
import { functionsOrigin } from '../lib/firebaseSettings.js';
import { appCheckHeaders, auth } from '../firebase.js';

// Exercise the existing OTP suite as an ordinary deployed client. The
// committed snapshot is now explicitly a read-only historical fixture.
let registration;
vi.mock('../lib/configSource.js', () => ({
  subscribeConfigDoc: (docId, onNext) => {
    if (docId === 'event') onNext({ historicalDemo: false, ...(registration && { registration, timezone: 'UTC', announcedAt: null, archivedAt: null, days: [] }) });
    return () => {};
  },
}));
let profile;
vi.mock('../lib/ownAccount.js', () => ({
  watchOwnAccount: (uid, onUpdate) => {
    onUpdate({ uid, seeded: Boolean(profile), complete: Boolean(profile), profile });
    return () => {};
  },
}));

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function renderSignIn() {
  return render(
    <MemoryRouter
      initialEntries={['/signin']}
    >
      <App />
    </MemoryRouter>,
  );
}

async function requestCode(email = 'attendee@example.org') {
  fireEvent.change(await screen.findByLabelText('Email address'), {
    target: { value: email },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
  return screen.findByLabelText('Six-digit code');
}

beforeEach(() => {
  registration = undefined;
  profile = null;
  sessionStorage.clear();
  vi.clearAllMocks();
  globalThis.fetch = vi.fn();
  // Test env runs credential-free (no VITE_FIREBASE_PROJECT_ID),
  // which is the one case functionsOrigin() now logs about (see the
  // "functions origin convention" describe block below) — expected here,
  // so keep it out of the rest of the suite's output.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('functions origin convention', () => {
  it('builds https://<region>-<project>.cloudfunctions.net (ADR 0001, decision 4)', () => {
    // Test env deliberately runs credential-free: no
    // VITE_FIREBASE_PROJECT_ID is set, so this pins the default-region
    // shape only, not a real project id.
    expect(functionsOrigin()).toMatch(
      /^https:\/\/us-central1-.*\.cloudfunctions\.net$/,
    );
  });

  it('logs a diagnosable error when the project id is missing, instead of failing silently', () => {
    // console.error is already a vi.fn() from the top-level beforeEach.
    functionsOrigin();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('VITE_FIREBASE_PROJECT_ID'),
    );
  });
});

describe('emailed-code sign-in', () => {
  it('announces the sign-in result outside the busy region after a held auth check', async () => {
    let finishAuth;
    vi.mocked(onAuthStateChanged).mockImplementationOnce((_auth, next) => {
      finishAuth = next;
      return () => {};
    });
    renderSignIn();
    const region = await screen.findByRole('region', { name: 'Sign-in options' });
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    expect(screen.getByText('Checking your sign-in…')).toBeVisible();
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(region).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => expect(finishAuth).toBeTypeOf('function'));
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 400);
    try {
      await act(async () => finishAuth(null));
    } finally {
      clock.mockRestore();
    }
    expect(region).toHaveAttribute('aria-busy', 'false');
    // The route says the page's result once, in its own region (#957).
    expect(document.querySelector('[data-route-result]')).toHaveTextContent('Sign-in options are ready.');
    expect(status).toBeEmptyDOMElement();
    expect(screen.queryByText('Checking your sign-in…')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Email address')).toBeInTheDocument();
  });

  it('opens the mounted signin route and sends the code request to the event API', async () => {
    const base = '/events/conference/';
    const api = 'https://api.example.test';
    const previousUrl = location.href;
    vi.stubEnv('BASE_URL', base);
    vi.stubEnv('VITE_FUNCTIONS_ORIGIN', api);
    history.replaceState(null, '', `${base}signin`);
    fetch.mockImplementation(async (url) => url === `${api}/sendOtpCode`
      ? jsonResponse(200, { challengeId: 'mounted-challenge', expiresInMinutes: 10 })
      : jsonResponse(200, { provider: 'none', salesEnabled: false }));
    const view = render(<EventRouter><App /></EventRouter>);
    try {
      expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
      await requestCode();
      expect(fetch).toHaveBeenCalledWith(`${api}/sendOtpCode`, expect.objectContaining({ method: 'POST' }));
      expect(location.pathname).toBe(`${base}signin`);
    } finally {
      view.unmount();
      history.replaceState(null, '', previousUrl);
      vi.unstubAllEnvs();
    }
  });

  it('states an SDK startup failure and offers an explicit page reload', async () => {
    vi.mocked(onAuthStateChanged).mockImplementationOnce(() => { throw new Error('SDK unavailable'); });
    renderSignIn();
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in could not load');
    // Fixed over the page bottom, so it appears without moving the page and
    // leaves the header's menu reachable (#1580); not printed.
    expect(screen.getByRole('alert')).toHaveClass('fixed', 'bottom-md', 'no-print');
    expect(screen.getByRole('button', { name: 'Reload this page' })).toBeVisible();
    expect(screen.queryByLabelText('Email address')).toBeNull();
  });

  it('shows no reload alert for an SDK failure while offline and loads sign-in when the connection returns', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      vi.mocked(onAuthStateChanged).mockImplementationOnce(() => { throw new Error('SDK unavailable'); });
      renderSignIn();
      await waitFor(() => expect(onAuthStateChanged).toHaveBeenCalledTimes(1));
      await act(async () => {});
      expect(screen.queryByRole('alert')).toBeNull();

      onLine.mockReturnValue(true);
      await act(async () => { globalThis.dispatchEvent(new Event('online')); });
      expect(await screen.findByLabelText('Email address')).toBeVisible();
      expect(onAuthStateChanged).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      onLine.mockRestore();
    }
  });

  it('walks send → verify → signInWithCustomToken and lands on home', async () => {
    fetch
      .mockResolvedValueOnce(
        jsonResponse(200, { challengeId: 'chal-1', expiresInMinutes: 10 }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { token: 'custom-token-abc' }));

    renderSignIn();
    const codeInput = await requestCode();

    // Step 1 request shape.
    expect(fetch).toHaveBeenCalledWith(
      `${functionsOrigin()}/sendOtpCode`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email: 'attendee@example.org', lang: 'en' }),
      }),
    );

    // Android's letter keyboard gives access to its Clipboard panel.
    expect(codeInput).not.toHaveAttribute('inputmode');
    expect(codeInput).toHaveAttribute('pattern', '[0-9]*');
    expect(codeInput).toHaveAttribute('autocomplete', 'one-time-code');
    // Expiry countdown from expiresInMinutes is visible.
    expect(screen.getByText(/Your code expires in/)).toBeInTheDocument();

    fireEvent.change(codeInput, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        `${functionsOrigin()}/verifyOtpCode`,
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            challengeId: 'chal-1',
            email: 'attendee@example.org',
            code: '123456',
          }),
        }),
      );
    });
    expect(signInWithCustomToken).toHaveBeenCalledWith(auth, 'custom-token-abc');

    // Success navigates to the home page — assert on content that only the
    // home page renders (the login page's own "Sign in" h1 would otherwise
    // satisfy a generic `heading level 1` check even with no navigation at
    // all), and confirm the sign-in form itself is gone.
    //
    // The dates section is now titled by its own section head ("Dates")
    // rather than carrying an aria-label, which is what the editorial
    // restyle gave every section boundary (design brief §2.1).
    await screen.findByRole('region', { name: 'Dates' });
    expect(
      screen.queryByRole('button', { name: 'Sign in' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Six-digit code')).not.toBeInTheDocument();
  });

  it('says what an account is where people register with one, and lands on the dashboard', async () => {
    registration = { registerAt: 'site', opensAt: null, closesAt: null };
    fetch
      .mockResolvedValueOnce(jsonResponse(200, { challengeId: 'chal-1', expiresInMinutes: 10 }))
      .mockResolvedValueOnce(jsonResponse(200, { token: 'custom-token-abc' }));
    renderSignIn();
    const email = await screen.findByLabelText('Email address');
    const request = screen.getByText(/^To register, sign in below\. This sends a request to attend/);
    expect(request.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(await requestCode(), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('heading', { name: /dashboard/i });
  });

  it.each([
    ['pending', 'Registration under review'],
    ['approved', 'Registration approved'],
  ])('tells a signed-in person that the registration is %s', async (registrationStatus, words) => {
    registration = { registerAt: 'site', opensAt: null, closesAt: null };
    profile = { registrationStatus };
    vi.mocked(onAuthStateChanged).mockImplementationOnce((_auth, next) => { next({ uid: 'one', email: 'person@example.org' }); return () => {}; });
    renderSignIn();
    expect(await screen.findByText(words)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to your dashboard' })).toHaveAttribute('href', '/dashboard');
  });

  it('keeps the registration state off the sign-in page of other sites', async () => {
    profile = { registrationStatus: 'approved' };
    vi.mocked(onAuthStateChanged).mockImplementationOnce((_auth, next) => { next({ uid: 'one', email: 'person@example.org' }); return () => {}; });
    renderSignIn();
    expect(await screen.findByRole('link', { name: 'Go to the home page' })).toBeVisible();
    expect(screen.queryByText('Registration approved')).toBeNull();
  });

  it('says nothing about registration on other sites', async () => {
    renderSignIn();
    await screen.findByLabelText('Email address');
    expect(screen.queryByText(/^To register/)).toBeNull();
  });

  it('never blocks paste on the code input', async () => {
    fetch.mockResolvedValueOnce(
      jsonResponse(200, { challengeId: 'chal-1', expiresInMinutes: 10 }),
    );
    renderSignIn();
    const codeInput = await requestCode();

    // fireEvent returns false when a handler calls preventDefault — pasting
    // must never be cancelled.
    const notPrevented = fireEvent.paste(codeInput, {
      clipboardData: { getData: () => '123456' },
    });
    expect(notPrevented).toBe(true);
  });

  it('surfaces a 429 as friendly role="status" copy with the retry countdown', async () => {
    fetch.mockResolvedValueOnce(
      jsonResponse(429, {
        error: {
          code: 'rate-limited',
          message: 'Too many code requests. Try again later.',
          retryAfterSeconds: 90,
        },
      }),
    );
    renderSignIn();

    fireEvent.change(await screen.findByLabelText('Email address'), {
      target: { value: 'attendee@example.org' },
    });
    const submit = screen.getByRole('button', { name: 'Email me a code' });
    fireEvent.click(submit);

    const options = within(screen.getByRole('region', { name: 'Sign-in options' }));
    await waitFor(() => {
      const status = options.getByRole('status');
      expect(status).toHaveTextContent('We cannot send a code right now. You can request one in');
      expect(status).toHaveTextContent('1:30');
    });
    // Not styled or announced as an error, and submit stays available.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(submit).toBeEnabled();
    expect(screen.getByLabelText('Email address')).not.toHaveAttribute(
      'aria-invalid',
    );
  });

  it('surfaces a resend failure while already on the code step', async () => {
    fetch
      .mockResolvedValueOnce(
        jsonResponse(200, { challengeId: 'chal-1', expiresInMinutes: 10 }),
      )
      .mockResolvedValueOnce(
        jsonResponse(502, {
          error: { code: 'send-failed', message: 'Your code could not be sent. Try again.' },
        }),
      );
    renderSignIn();
    await requestCode();

    fireEvent.click(screen.getByRole('button', { name: 'Email me a new code' }));

    await screen.findByText(/could not be sent/);
    // Still on the code step, with the code input intact.
    expect(screen.getByLabelText('Six-digit code')).toBeInTheDocument();
  });

  it('says to try again later on a 429 with no retry-after hint', async () => {
    fetch.mockResolvedValueOnce(
      jsonResponse(429, {
        error: {
          code: 'rate-limited',
          message: 'Too many code requests. Try again later.',
          retryAfterSeconds: null,
        },
      }),
    );
    renderSignIn();

    fireEvent.change(await screen.findByLabelText('Email address'), {
      target: { value: 'attendee@example.org' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));

    const options = within(screen.getByRole('region', { name: 'Sign-in options' }));
    await waitFor(() => {
      expect(options.getByRole('status')).toHaveTextContent('We cannot send a code right now. Try again later.');
    });
  });

  it('marks a rejected code aria-invalid and moves focus to the error', async () => {
    fetch
      .mockResolvedValueOnce(
        jsonResponse(200, { challengeId: 'chal-1', expiresInMinutes: 10 }),
      )
      .mockResolvedValueOnce(
        jsonResponse(401, {
          error: {
            code: 'invalid-code',
            message: 'That code is invalid or has expired. Request a new one.',
          },
        }),
      );
    renderSignIn();
    const codeInput = await requestCode();

    fireEvent.change(codeInput, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    const error = await screen.findByText(
      'That code is invalid or has expired. Request a new one.',
    );
    expect(codeInput).toHaveAttribute('aria-invalid', 'true');
    expect(codeInput).toHaveAccessibleDescription(/invalid or has expired/);
    await waitFor(() => {
      expect(error.closest('[tabindex="-1"]')).toHaveFocus();
    });
    expect(signInWithCustomToken).not.toHaveBeenCalled();
    // Submit is re-enabled for another attempt.
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('validates the email on submit with focus moved to the error', async () => {
    renderSignIn();
    fireEvent.change(await screen.findByLabelText('Email address'), {
      target: { value: 'not-an-email' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));

    const error = await screen.findByText(/Enter a valid email address/);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Email address')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await waitFor(() => {
      expect(error.closest('[tabindex="-1"]')).toHaveFocus();
    });
  });
});

describe('App Check attestation (issue #45)', () => {
  it('sends no extra header when App Check is unconfigured', async () => {
    fetch.mockResolvedValueOnce(
      jsonResponse(200, { challengeId: 'chal-1', expiresInMinutes: 10 }),
    );
    renderSignIn();
    await requestCode();

    const [, init] = fetch.mock.calls[0];
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('attaches X-Firebase-AppCheck to both OTP calls when a token is available', async () => {
    vi.mocked(appCheckHeaders).mockResolvedValue({
      'X-Firebase-AppCheck': 'attestation-token',
    });
    fetch
      .mockResolvedValueOnce(
        jsonResponse(200, { challengeId: 'chal-1', expiresInMinutes: 10 }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { token: 'custom-token-abc' }));

    renderSignIn();
    const codeInput = await requestCode();
    fireEvent.change(codeInput, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    for (const [, init] of fetch.mock.calls) {
      expect(init.headers).toEqual({
        'Content-Type': 'application/json',
        'X-Firebase-AppCheck': 'attestation-token',
      });
    }
    vi.mocked(appCheckHeaders).mockResolvedValue({});
  });
});
