import { lazy } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import AuthContext from '../contexts/AuthContext.jsx';
import EventConfigContext from '../contexts/EventConfigContext.jsx';
import ToastContext from '../contexts/ToastContext.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import DeferredPage from '../components/DeferredPage.jsx';
import Login from './Login.jsx';

const demo = vi.hoisted(() => ({ staticDemo: false }));
const probe = vi.hoisted(() => ({ answer: null }));
vi.mock('../lib/adminProbe.js', () => ({ probeAdmin: async () => probe.answer }));
vi.mock('../lib/demoMode.js', () => ({ get IS_DEMO() { return demo.staticDemo; } }));

const signInWithGoogle = vi.fn();
const sendOtpCode = vi.fn();
const verifyOtpCode = vi.fn();
const signOut = vi.fn();

function renderSignIn({ eventConfig = {}, user = null, loading = false, panel = false, from = null } = {}) {
  const entry = from ? { pathname: '/signin', state: { from } } : '/signin';
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <EventConfigContext.Provider value={{ eventConfig }}>
        <AuthContext.Provider value={{ user, loading, signInWithGoogle, sendOtpCode, verifyOtpCode, signOut }}>
          <ToastContext.Provider value={{ showToast: vi.fn() }}>
            <Routes><Route path="/signin" element={panel ? <SignInPanel /> : <Login />} /></Routes>
          </ToastContext.Provider>
        </AuthContext.Provider>
      </EventConfigContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  demo.staticDemo = false;
  sessionStorage.clear();
  vi.clearAllMocks();
});

function expectDisabled() {
  expect(screen.getByText('Sign-in is disabled in this demo')).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByText(/one-time code by email/)).not.toBeInTheDocument();
  for (const action of [signInWithGoogle, sendOtpCode, verifyOtpCode, signOut]) {
    expect(action).not.toHaveBeenCalled();
  }
}

describe('/signin read-only demo gate', () => {
  it('shows the notice on a deployed historical demo in a normal build', () => {
    renderSignIn({ eventConfig: { historicalDemo: true } });
    expectDisabled();
  });

  it.each([
    { loading: true },
    { user: { uid: 'saved-account', email: 'account@example.test' } },
  ])('gates historical demos before auth state branches: %j', (auth) => {
    renderSignIn({ eventConfig: { historicalDemo: true }, ...auth });
    expectDisabled();
  });

  it('also gates the shared panel outside the sign-in page', () => {
    renderSignIn({ eventConfig: { historicalDemo: true }, panel: true });
    expectDisabled();
  });

  it('keeps the static demo disabled without deployed configuration', () => {
    demo.staticDemo = true;
    renderSignIn();
    expectDisabled();
  });

  it('opens Google sign-in when the admin CMS sent the visitor here', () => {
    renderSignIn({ eventConfig: { historicalDemo: true }, from: '/admin/pages' });
    expect(screen.getByRole('button', { name: /Google/ })).toBeInTheDocument();
    expect(screen.getByText(/does not send email codes/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText('Sign-in is disabled in this demo')).not.toBeInTheDocument();
  });

  it.each(['https://evil.test/admin', '//admin', '/administrator', '/signin'])(
    'keeps the notice for a return path outside the admin CMS: %s',
    (from) => {
      renderSignIn({ eventConfig: { historicalDemo: true }, from });
      expectDisabled();
    },
  );

  it.each([{ auth: { googleProviderEnabled: true } }, { historicalDemo: false, auth: { googleProviderEnabled: true } }])('offers both enabled sign-in methods: %j', (eventConfig) => {
    renderSignIn({ eventConfig });
    expect(screen.getByRole('textbox', { name: 'Email address' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Google/ })).toBeInTheDocument();
    expect(screen.queryByText('Sign-in is disabled in this demo')).not.toBeInTheDocument();
  });

  it.each([{}, { auth: { googleProviderEnabled: false } }])('offers emailed codes while Google setup is incomplete: %j', async (eventConfig) => {
    sendOtpCode.mockResolvedValueOnce({ challengeId: 'fresh-client-code', expiresInMinutes: 10 });
    renderSignIn({ eventConfig });
    expect(screen.queryByRole('button', { name: /Google/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Email address' }), { target: { value: 'owner@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
    expect(await screen.findByRole('textbox', { name: 'Six-digit code' })).toBeInTheDocument();
    expect(sendOtpCode).toHaveBeenCalledWith('owner@example.test', 'en');
  });
});

describe('after the site deleted its attendee accounts (issue 675)', () => {
  const SENTENCE = 'This event is over, and the accounts were deleted on October 21, 2027.';
  const closed = { days: [{ date: '2026-10-21' }], accountsDeletedOn: '2027-10-21', auth: { googleProviderEnabled: true } };

  it('says so above the form, which the team and the speakers still use', () => {
    renderSignIn({ eventConfig: closed });
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Email address' })).toBeInTheDocument();
    expect(screen.queryByText(/No password needed/)).not.toBeInTheDocument();
  });

  it('says so in place of the demo notice on a read-only site', () => {
    renderSignIn({ eventConfig: { ...closed, historicalDemo: true } });
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
    expect(screen.queryByText('Sign-in is disabled in this demo')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it.each([
    ['the deletion is on', { conferenceDeletionSince: '2026-12-01T00:00:00Z' }],
    ['the accounts were deleted', closed],
  ])('emails a code to the team of a read-only site where %s', async (_name, site) => {
    sendOtpCode.mockResolvedValueOnce({ challengeId: 'owner-code', expiresInMinutes: 10 });
    renderSignIn({ eventConfig: { ...site, historicalDemo: true }, from: '/admin/data-export' });
    expect(screen.queryByText(/does not send email codes/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Email address' }), { target: { value: 'owner@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }));
    expect(await screen.findByRole('textbox', { name: 'Six-digit code' })).toBeInTheDocument();
  });

  it('shows the normal form again when the site has a later event', () => {
    renderSignIn({ eventConfig: { ...closed, days: [{ date: '2028-10-19' }] } });
    expect(screen.queryByText(SENTENCE)).not.toBeInTheDocument();
  });

  it.each([['denied', 1], ['admin', 0]])('a new Google account of a person who is %s is deleted %i times', async (status, times) => {
    probe.answer = { status };
    const user = { delete: vi.fn(async () => {}) };
    signInWithGoogle.mockResolvedValueOnce({ user, isNewUser: true });
    renderSignIn({ eventConfig: closed });
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
    await waitFor(() => expect(user.delete).toHaveBeenCalledTimes(times));
    if (times) expect(screen.getAllByText(SENTENCE)).toHaveLength(2);
  });
});

describe('a route that ends on the demo notice (issue 957)', () => {
  it('says the notice after a wait the reader heard', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let finish;
    const Route = lazy(() => new Promise((resolve) => { finish = () => resolve({ default: SignInPanel }); }));
    const view = render(
      <MemoryRouter initialEntries={['/tickets/mine']}>
        <EventConfigContext.Provider value={{ eventConfig: { historicalDemo: true } }}>
          <AuthContext.Provider value={{ user: null, loading: false, signInWithGoogle, sendOtpCode, verifyOtpCode, signOut }}>
            <ToastContext.Provider value={{ showToast: vi.fn() }}>
              <DeferredPage component={Route} label="your tickets" routeKey="/tickets/mine" />
            </ToastContext.Provider>
          </AuthContext.Provider>
        </EventConfigContext.Provider>
      </MemoryRouter>,
    );
    try {
      act(() => vi.advanceTimersByTime(2_000));
      await act(async () => finish());
      expect(screen.getByText('Sign-in is disabled in this demo')).toBeInTheDocument();
      expect(document.querySelector('[data-route-result]')).toHaveTextContent(/^Sign-in is disabled in this demo\.$/);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });
});
