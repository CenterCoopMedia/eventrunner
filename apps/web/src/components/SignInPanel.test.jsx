// The code step after the page is loaded again (#2790).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { OtpRequestError } from '../lib/signInRequests.js';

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

async function askForCode(page) {
  const view = open(page);
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value: EMAIL } });
  press('Email me a code');
  await screen.findByLabelText('Six-digit code');
  return view;
}

beforeEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  auth.value = {
    user: null,
    signInWithGoogle: vi.fn(async () => ({ user: {} })),
    sendOtpCode: vi.fn(async () => ({ challengeId: 'c1', expiresInMinutes: 10 })),
    verifyOtpCode: vi.fn(async () => ({})),
  };
});

describe('the code step after a reload', () => {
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
    await waitFor(() => expect(auth.value.verifyOtpCode).toHaveBeenCalledWith({ challengeId: 'c1', email: EMAIL, code: '123456' }));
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
    await waitFor(() => expect(auth.value.verifyOtpCode).toHaveBeenCalledWith({ challengeId: 'c1', email: EMAIL, code: '123456' }));
  });
});
