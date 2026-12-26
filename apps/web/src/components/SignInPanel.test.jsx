// The code step after the page is loaded again (#2790).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter, Link, MemoryRouter, Route, Routes } from 'react-router';
import { OtpRequestError } from '../lib/signInRequests.js';
import { readSignInStep } from '../lib/signInStep.js';

const auth = vi.hoisted(() => ({ value: null }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => auth.value }));
vi.mock('../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../contexts/EventConfigContext.jsx', async (original) => ({
  ...(await original()),
  useEventConfig: () => ({ eventConfig: { auth: { googleProviderEnabled: true } }, features: {} }),
}));
const { default: SignInPanel } = await import('./SignInPanel.jsx');

const EMAIL = 'ada@example.org';
const open = (page = '/tickets') => render(<MemoryRouter initialEntries={[page]}><SignInPanel /></MemoryRouter>);
const codeField = () => screen.queryByLabelText('Six-digit code');
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));
const navigation = vi.fn();

async function askForCode(page) {
  const view = open(page);
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value: EMAIL } });
  press('Email me a code');
  await screen.findByLabelText('Six-digit code');
  return view;
}

beforeEach(() => {
  vi.restoreAllMocks();
  navigation.mockReturnValue([{ type: 'reload' }]);
  vi.stubGlobal('performance', Object.create(performance, {
    getEntriesByType: { value: navigation },
  }));
  sessionStorage.clear();
  auth.value = {
    user: null,
    signInWithGoogle: vi.fn(async () => ({ user: {} })),
    sendOtpCode: vi.fn(async () => ({ challengeId: 'c1', expiresInMinutes: 10 })),
    verifyOtpCode: vi.fn(async () => ({})),
  };
});

afterEach(() => vi.unstubAllGlobals());

describe('the code step after a reload', () => {
  it('does not read browser state during server rendering', () => {
    navigation.mockReturnValue([]);
    vi.stubGlobal('document', undefined);
    expect(readSignInStep('server-render')).toBeNull();
  });

  it('comes back with the address and the time left, and the code is never stored', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const view = await askForCode();
    expect(codeField()).toHaveFocus();
    fireEvent.change(codeField(), { target: { value: '123456' } });
    expect(Object.values({ ...sessionStorage }).map((value) => JSON.parse(value)))
      .toEqual([{ challengeId: 'c1', email: EMAIL, expiresAt: 1_600_000 }]);
    view.unmount();

    now.mockReturnValue(1_000_000 + 9.5 * 60_000);
    open();
    expect(codeField()).toHaveValue('');
    expect(codeField()).not.toHaveFocus();
    expect(codeField()).toHaveAccessibleDescription(/ada@example\.org ?\. Enter it here within 1 minute\.$/);
    fireEvent.change(codeField(), { target: { value: '123456' } });
    press('Sign in');
    await waitFor(() => expect(auth.value.verifyOtpCode).toHaveBeenCalledWith({ challengeId: 'c1', email: EMAIL, code: '123456' }, expect.any(Function)));
  });

  it('stays with the page and the account it was asked for, until the code expires', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    (await askForCode('/tickets')).unmount();
    const signedOut = auth.value;

    const elsewhere = open('/speaker/accept');
    expect(codeField()).toBeNull();
    elsewhere.unmount();

    auth.value = { ...signedOut, user: { uid: 'someone' } };
    const signedIn = open('/tickets');
    expect(codeField()).toBeNull();
    signedIn.unmount();

    auth.value = signedOut;
    now.mockReturnValue(1_600_000);
    open('/tickets');
    expect(codeField()).toBeNull();
    expect(sessionStorage).toHaveLength(0);
  });

  const enterCode = () => {
    fireEvent.change(codeField(), { target: { value: '123456' } });
    press('Sign in');
  };
  it('starts from email when reopening the page on a normal navigation', async () => {
    (await askForCode()).unmount();
    navigation.mockReturnValue([{ type: 'navigate' }]);
    open();
    expect(codeField()).toBeNull();
  });

  it('clears the step when leaving for another page in this tab', async () => {
    window.history.replaceState(null, '', '/tickets');
    try {
      render(
        <BrowserRouter><Routes>
          <Route path="/tickets" element={<><SignInPanel /><Link to="/schedule">Schedule</Link></>} />
          <Route path="/schedule" element={<Link to="/tickets">Tickets</Link>} />
        </Routes></BrowserRouter>,
      );
      fireEvent.change(screen.getByLabelText('Email address'), { target: { value: EMAIL } });
      press('Email me a code');
      await screen.findByLabelText('Six-digit code');
      fireEvent.click(screen.getByRole('link', { name: 'Schedule' }));
      expect(sessionStorage).toHaveLength(0);
      fireEvent.click(screen.getByRole('link', { name: 'Tickets' }));
      expect(codeField()).toBeNull();
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('does not restore a code accepted before browser sign-in failed', async () => {
    auth.value.verifyOtpCode.mockImplementation(async (_code, accepted) => {
      accepted();
      throw new Error('Browser auth failed.');
    });
    const view = await askForCode();
    enterCode();
    await screen.findByText('Sign-in could not be confirmed. Try again.');
    view.unmount();
    open();
    expect(codeField()).toBeNull();
    expect(sessionStorage).toHaveLength(0);
  });

  it('keeps a pending request and its code step when changing the page language', async () => {
    let finishRequest;
    auth.value.sendOtpCode.mockImplementationOnce(() => new Promise((resolve) => { finishRequest = resolve; }));
    window.history.replaceState(null, '', '/tickets');
    try {
      render(
        <BrowserRouter>
          <SignInPanel />
          <Link to="?lang=es">Español</Link>
          <Link to="?lang=en">English</Link>
        </BrowserRouter>,
      );
      fireEvent.change(screen.getByLabelText('Email address'), { target: { value: EMAIL } });
      press('Email me a code');
      fireEvent.click(screen.getByRole('link', { name: 'Español' }));
      await act(async () => finishRequest({ challengeId: 'c1', expiresInMinutes: 10 }));
      expect(codeField()).toBeVisible();
      fireEvent.click(screen.getByRole('link', { name: 'English' }));
      expect(sessionStorage).toHaveLength(1);
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('allows a new code request after going back to another wizard step during a send', async () => {
    let finishRequest;
    auth.value.sendOtpCode.mockImplementationOnce(() => new Promise((resolve) => { finishRequest = resolve; }));
    window.history.replaceState(null, '', '/speaker/profile/bio');
    try {
      render(
        <BrowserRouter><Routes>
          <Route path="/speaker/profile/:step" element={
            <><SignInPanel /><Link to="/speaker/profile/links">Links</Link></>
          } />
        </Routes></BrowserRouter>,
      );
      fireEvent.click(screen.getByRole('link', { name: 'Links' }));
      fireEvent.change(screen.getByLabelText('Email address'), { target: { value: EMAIL } });
      press('Email me a code');
      expect(screen.getByRole('button', { name: 'Sending code…' })).toBeDisabled();
      window.history.back();
      await waitFor(() => expect(window.location.pathname).toBe('/speaker/profile/bio'));
      await act(async () => finishRequest({ challengeId: 'old', expiresInMinutes: 10 }));
      expect(codeField()).toBeNull();
      expect(screen.getByRole('button', { name: 'Email me a code' })).toBeEnabled();
      press('Email me a code');
      await screen.findByLabelText('Six-digit code');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('ignores a resend that arrives after choosing a different email', async () => {
    await askForCode();
    let finishResend;
    auth.value.sendOtpCode.mockImplementationOnce(() => new Promise((resolve) => { finishResend = resolve; }));
    press('Email me a new code');
    press('Use a different email');
    await act(async () => finishResend({ challengeId: 'c2', expiresInMinutes: 10 }));
    expect(screen.getByRole('button', { name: 'Email me a code' })).toBeEnabled();
    expect(codeField()).toBeNull();
    expect(sessionStorage).toHaveLength(0);
  });

  it.each([
    ['the code signed the person in', enterCode],
    ['Google signed the person in', () => press('Continue with Google')],
    ['the person chose a different email', () => press('Use a different email')],
    ['the site refused the account', () => {
      auth.value.verifyOtpCode.mockRejectedValue(new OtpRequestError({ code: 'team-only', status: 403, message: 'Refused.' }));
      enterCode();
    }],
  ])('does not come back once %s', async (_name, finish) => {
    await askForCode();
    expect(sessionStorage).toHaveLength(1);
    finish();
    await waitFor(() => expect(sessionStorage).toHaveLength(0));
  });

  it('signs in when the browser blocks storage', async () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
    await askForCode();
    enterCode();
    await waitFor(() => expect(auth.value.verifyOtpCode).toHaveBeenCalledWith({ challengeId: 'c1', email: EMAIL, code: '123456' }, expect.any(Function)));
  });
});
