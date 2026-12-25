import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { onAuthStateChanged, signInWithCustomToken, signOut as firebaseSignOut } from 'firebase/auth';
import { getDocs } from 'firebase/firestore';
import { auth } from '../firebase.js';
import { AuthProvider, useAuth } from './AuthContext.jsx';
import { openLocalDraft } from '../lib/localDraft.js';
import { readStepperDraft, writeStepperDraft } from '../lib/stepperDraft.js';
import { accountHash, chooseKeptSchedule, getKeptSchedule, keepSchedule } from '../lib/keptSchedule.js';
import { rememberSignedIn } from '../lib/signedInHint.js';
import { saveSignInStep, signInStepKey } from '../lib/signInStep.js';
import { reloadPage } from '../lib/pageReload.js';

const UNVERIFIED = { uid: 'existing-attendee', email: 'attendee@example.test', emailVerified: false };
let authListener;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

function publishAuth(nextUser) {
  auth.currentUser = nextUser;
  authListener(nextUser);
}

// Match the installed SDK: replacing the user with the same UID does not
// notify onAuthStateChanged, even though auth.currentUser is a new object.
function customTokenResult(nextUser) {
  const previousUid = auth.currentUser?.uid;
  auth.currentUser = nextUser;
  if (previousUid !== nextUser.uid) authListener(nextUser);
  return { user: nextUser };
}

function AuthConsumer() {
  const { user, loading, authStalled, adminStatus, adminTier, verifyOtpCode, signOut } = useAuth();
  const [result, setResult] = useState('waiting');
  return <>
    <output aria-label="Account">{user ? `${user.uid}: ${user.emailVerified ? 'verified' : 'unverified'}` : 'signed out'}</output>
    <output aria-label="Account check">{authStalled ? 'stalled' : loading ? 'open' : 'done'}</output>
    <output aria-label="Admin access">{adminStatus}: {adminTier || 'none'}</output>
    <output aria-label="OTP result">{result}</output>
    <button type="button" onClick={async () => {
      try {
        const credential = await verifyOtpCode({ challengeId: 'challenge', email: UNVERIFIED.email, code: '123456' });
        setResult(`complete: ${credential.user.uid}`);
      } catch (error) { setResult(`${error.code}: ${error.message}`); }
    }}>Verify emailed code</button>
    <button type="button" onClick={signOut}>Sign out</button>
  </>;
}

function renderAuth() { return render(<AuthProvider><AuthConsumer /></AuthProvider>); }
function verify() { fireEvent.click(screen.getByRole('button', { name: 'Verify emailed code' })); }

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.stubEnv('VITE_FUNCTIONS_ORIGIN', 'https://functions.example.test');
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ token: 'verified-custom-token' }) })));
  auth.currentUser = { ...UNVERIFIED };
  vi.mocked(onAuthStateChanged).mockImplementation((_auth, listener) => {
    authListener = listener;
    listener(auth.currentUser);
    return () => {};
  });
  vi.mocked(signInWithCustomToken).mockReset();
  vi.mocked(firebaseSignOut).mockImplementation(async () => publishAuth(null));
  vi.mocked(getDocs).mockReset().mockResolvedValue({ docs: [], metadata: { fromCache: false } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete auth.currentUser;
});

it('links own tickets after the verified account session arrives', async () => {
  renderAuth();
  expect(fetch).not.toHaveBeenCalled();
  const user = { ...UNVERIFIED, emailVerified: true, getIdToken: async () => 'verified-id-token' };
  await act(async () => publishAuth(user));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith(
    'https://functions.example.test/ticketingClaimOwnTickets',
    expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer verified-id-token' }) }),
  ));
  expect(screen.getByLabelText('Account')).toHaveTextContent('existing-attendee: verified');
  expect(fetch.mock.calls[0][1].body).toBe('{"lang":""}');
});

it('sends the language of the sign-in address, so the first emails use it', async () => {
  globalThis.history.replaceState(null, '', '/signin?lang=es');
  try {
    renderAuth();
    await act(async () => publishAuth({ ...UNVERIFIED, emailVerified: true, getIdToken: async () => 'verified-id-token' }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(fetch.mock.calls[0][1].body).toBe('{"lang":"es"}');
  } finally {
    globalThis.history.replaceState(null, '', '/');
  }
});

it('sends no language for a person who was signed in already when the page opened', async () => {
  globalThis.history.replaceState(null, '', '/?lang=es');
  auth.currentUser = { ...UNVERIFIED, emailVerified: true, getIdToken: async () => 'verified-id-token' };
  try {
    renderAuth();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(fetch.mock.calls[0][1].body).toBe('{}');
  } finally {
    globalThis.history.replaceState(null, '', '/');
  }
});

describe('same-account OTP credential refresh', () => {
  it('clears local drafts on explicit sign-out, while unexpected session loss preserves them', async () => {
    const draft = openLocalDraft(UNVERIFIED.uid, 'cmsPages/faq', 'v1');
    draft.write('Kept text', 'saved');
    renderAuth();
    await act(async () => publishAuth(null));
    expect(draft.read().value).toBe('Kept text');
    await act(async () => publishAuth({ ...UNVERIFIED }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.getByLabelText('Account')).toHaveTextContent('signed out'));
    expect(draft.read()).toBeNull();
    expect(draft.write('late editor cleanup', 'saved')).toBe(false);
  });

  it('keeps only the signed-in account’s stepper drafts, and none once signed out in any tab', async () => {
    const entries = { bio: { value: 'Typed', baseline: '' } };
    writeStepperDraft('speaker-profile:s1', UNVERIFIED.uid, entries);
    writeStepperDraft('registration', 'earlier-attendee', entries);
    renderAuth();
    expect(readStepperDraft('speaker-profile:s1', UNVERIFIED.uid)).toEqual(entries);
    expect(readStepperDraft('registration', 'earlier-attendee')).toEqual({});
    await act(async () => publishAuth(null));
    expect(readStepperDraft('speaker-profile:s1', UNVERIFIED.uid)).toEqual({});
  });

  it('forgets a signed-out reader’s code step once they are signed in another way, and every step at a sign-out', async () => {
    const step = { challengeId: 'c1', email: UNVERIFIED.email, expiresAt: Date.now() + 60_000 };
    const signedOut = signInStepKey(null, '/signin', 'default');
    const own = signInStepKey(UNVERIFIED.uid, '/ticket/claim', 'default');
    auth.currentUser = null;
    saveSignInStep(signedOut, step);
    renderAuth();
    expect(sessionStorage.getItem(signedOut)).toBe(JSON.stringify(step));
    saveSignInStep(own, step);
    await act(async () => publishAuth({ ...UNVERIFIED }));
    expect(sessionStorage.getItem(signedOut)).toBeNull();
    expect(sessionStorage.getItem(own)).toBe(JSON.stringify(step));
    saveSignInStep(signedOut, step);
    await act(async () => publishAuth(null));
    expect(sessionStorage.getItem(signedOut)).toBeNull();
    expect(sessionStorage.getItem(own)).toBeNull();
  });

  it('takes the kept schedule off this device at a sign-out, and all of it when another account signs in', async () => {
    renderAuth();
    const keep = () => {
      rememberSignedIn(true);
      chooseKeptSchedule(accountHash(UNVERIFIED.uid), true);
      keepSchedule(UNVERIFIED.uid, ['s1'], 1000);
    };
    keep();
    expect(getKeptSchedule().list).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(getKeptSchedule().list).toBeNull());
    await act(async () => publishAuth({ ...UNVERIFIED }));
    keep();
    await act(async () => publishAuth({ ...UNVERIFIED, uid: 'another-attendee' }));
    expect(getKeptSchedule()).toBeNull();
  });

  it('updates the rendered verification state when Firebase replaces the same UID without an auth-state event', async () => {
    const verified = { ...UNVERIFIED, emailVerified: true };
    vi.mocked(signInWithCustomToken).mockImplementation(async () => customTokenResult(verified));
    renderAuth();
    expect(screen.getByLabelText('Account')).toHaveTextContent('existing-attendee: unverified');
    verify();
    await waitFor(() => expect(screen.getByLabelText('OTP result')).toHaveTextContent('complete: existing-attendee'));
    expect(screen.getByLabelText('Account')).toHaveTextContent('existing-attendee: verified');
    expect(auth.currentUser).toBe(verified);
    expect(onAuthStateChanged).toHaveBeenCalledTimes(1);
  });

  it('rechecks admin authority for the refreshed user and keeps the tier unknown until both probes answer', async () => {
    const verified = { ...UNVERIFIED, emailVerified: true };
    const drafts = deferred();
    const logs = deferred();
    vi.mocked(signInWithCustomToken).mockImplementation(async () => customTokenResult(verified));
    renderAuth();
    await waitFor(() => expect(screen.getByLabelText('Admin access')).toHaveTextContent('admin: operator'));
    vi.mocked(getDocs).mockImplementation((query) => query.ref.path === 'cmsContent_drafts' ? drafts.promise : logs.promise);
    verify();
    await waitFor(() => expect(screen.getByLabelText('OTP result')).toHaveTextContent('complete: existing-attendee'));
    expect(screen.getByLabelText('Account')).toHaveTextContent('existing-attendee: verified');
    expect(screen.getByLabelText('Admin access')).toHaveTextContent('unknown: none');
    await act(async () => drafts.resolve({ docs: [], metadata: { fromCache: false } }));
    expect(screen.getByLabelText('Admin access')).toHaveTextContent('unknown: none');
    await act(async () => logs.reject(Object.assign(new Error('Not allowed.'), { code: 'permission-denied' })));
    expect(screen.getByLabelText('Admin access')).toHaveTextContent('admin: staff');
    expect(getDocs).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['sign-out', null],
  ])('does not exchange an old OTP token after %s during the HTTP request', async (_action, nextUser) => {
    const pendingHttp = deferred();
    const verified = { ...UNVERIFIED, emailVerified: true };
    vi.mocked(fetch).mockReturnValue(pendingHttp.promise);
    // If called, this mock really replaces the SDK user and emits the
    // UID-changing event. A returned credential alone would miss the race.
    vi.mocked(signInWithCustomToken).mockImplementation(async () => customTokenResult(verified));
    renderAuth();
    verify();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await act(async () => publishAuth(nextUser));
    await act(async () => pendingHttp.resolve({ ok: true, status: 200, json: async () => ({ token: 'old-custom-token' }) }));
    await waitFor(() => expect(screen.getByLabelText('OTP result')).not.toHaveTextContent('waiting'));
    expect(signInWithCustomToken).not.toHaveBeenCalled();
    expect(auth.currentUser).toBe(nextUser);
    expect(screen.getByLabelText('Account')).toHaveTextContent(nextUser ? 'other-attendee: unverified' : 'signed out');
    expect(screen.getByLabelText('OTP result')).toHaveTextContent('auth-changed: Your signed-in account changed. Request a new code to continue.');
  });

  // These cases guard the React update after Firebase has already changed
  // accounts. They do not simulate cancelling an in-flight SDK exchange.
  it('ignores a stale returned credential after Firebase has already signed out', async () => {
    const pending = deferred();
    const verified = { ...UNVERIFIED, emailVerified: true };
    vi.mocked(signInWithCustomToken).mockReturnValue(pending.promise);
    renderAuth();
    verify();
    await waitFor(() => expect(signInWithCustomToken).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.getByLabelText('Account')).toHaveTextContent('signed out'));
    await act(async () => pending.resolve({ user: verified }));
    expect(screen.getByLabelText('Account')).toHaveTextContent('signed out');
    expect(screen.getByLabelText('Admin access')).toHaveTextContent('denied: none');
    expect(auth.currentUser).toBeNull();
  });

  it('ignores a stale returned credential after Firebase has already switched accounts', async () => {
    const pending = deferred();
    const replacement = { uid: 'other-attendee', emailVerified: false };
    vi.mocked(signInWithCustomToken).mockReturnValue(pending.promise);
    renderAuth();
    verify();
    await waitFor(() => expect(signInWithCustomToken).toHaveBeenCalledTimes(1));
    await act(async () => publishAuth(replacement));
    await act(async () => pending.resolve({ user: { ...UNVERIFIED, emailVerified: true } }));
    // The switch ends the page (issue 1017); no account is shown again.
    expect(screen.getByText('Switching accounts…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Account')).not.toBeInTheDocument();
    expect(auth.currentUser).toBe(replacement);
  });

  it('does not exchange an old OTP token after an account switch during the HTTP request', async () => {
    const pendingHttp = deferred();
    vi.mocked(fetch).mockReturnValue(pendingHttp.promise);
    vi.mocked(signInWithCustomToken).mockImplementation(async () => customTokenResult({ ...UNVERIFIED, emailVerified: true }));
    renderAuth();
    verify();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const replacement = { uid: 'other-attendee', emailVerified: false };
    await act(async () => publishAuth(replacement));
    await act(async () => pendingHttp.resolve({ ok: true, status: 200, json: async () => ({ token: 'old-custom-token' }) }));
    await act(async () => {});
    expect(signInWithCustomToken).not.toHaveBeenCalled();
    expect(auth.currentUser).toBe(replacement);
    expect(screen.getByText('Switching accounts…')).toBeInTheDocument();
  });

  it('ignores a stale result when the SDK already holds a newer object for the same UID', async () => {
    const pending = deferred();
    const newer = { ...UNVERIFIED };
    vi.mocked(signInWithCustomToken).mockReturnValue(pending.promise);
    renderAuth();
    verify();
    await waitFor(() => expect(signInWithCustomToken).toHaveBeenCalledTimes(1));
    auth.currentUser = newer;
    await act(async () => pending.resolve({ user: { ...UNVERIFIED, emailVerified: true } }));
    expect(screen.getByLabelText('Account')).toHaveTextContent('existing-attendee: unverified');
    expect(auth.currentUser).toBe(newer);
  });

  it('leaves different-UID sign-in on the existing auth listener without duplicate access probes', async () => {
    auth.currentUser = null;
    const verified = { uid: 'new-attendee', emailVerified: true };
    vi.mocked(signInWithCustomToken).mockImplementation(async () => customTokenResult(verified));
    renderAuth();
    verify();
    await waitFor(() => expect(screen.getByLabelText('OTP result')).toHaveTextContent('complete: new-attendee'));
    expect(screen.getByLabelText('Account')).toHaveTextContent('new-attendee: verified');
    expect(getDocs).toHaveBeenCalledTimes(2);
  });

  it('does not invent verification when the returned Firebase user remains unverified', async () => {
    vi.mocked(signInWithCustomToken).mockImplementation(async () => customTokenResult({ ...UNVERIFIED }));
    renderAuth();
    verify();
    await waitFor(() => expect(screen.getByLabelText('OTP result')).toHaveTextContent('complete: existing-attendee'));
    expect(screen.getByLabelText('Account')).toHaveTextContent('existing-attendee: unverified');
  });
});

// Issue 1017: the Firestore cache belongs to the tab. A sign-out reloads the
// page; another account in the same document is never published to it.
describe('account change in one tab', () => {
  it('reloads the page after a sign-out and leaves the account unknown until then', async () => {
    renderAuth();
    await act(async () => publishAuth(null));
    expect(reloadPage).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Account')).toHaveTextContent('signed out');
    // No page offers a sign-in form that the reload would empty (#2658).
    expect(screen.getByLabelText('Account check')).toHaveTextContent('open');
  });

  it.each([
    ['directly', [{ uid: 'other-attendee', emailVerified: true }]],
    ['after a sign-out', [null, { uid: 'other-attendee', emailVerified: true }]],
  ])('shows only the switching status when another account signs in %s', async (_how, sequence) => {
    renderAuth();
    for (const nextUser of sequence) await act(async () => publishAuth(nextUser));
    expect(screen.getByText('Switching accounts…')).toBeInTheDocument();
    expect(screen.queryByLabelText('Account')).not.toBeInTheDocument();
    expect(reloadPage).toHaveBeenCalled();
    // A later auth event, even the first account again, does not reopen the tree.
    await act(async () => publishAuth({ ...UNVERIFIED }));
    expect(screen.queryByLabelText('Account')).not.toBeInTheDocument();
  });

  it('gives the reload its own wait after a slow first check (issue 2658)', async () => {
    vi.useFakeTimers();
    try {
      auth.currentUser = null;
      vi.mocked(onAuthStateChanged).mockImplementation((_auth, next) => { authListener = next; return () => {}; });
      renderAuth();
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.getByLabelText('Account check')).toHaveTextContent('stalled');
      await act(async () => publishAuth({ ...UNVERIFIED }));
      expect(screen.getByLabelText('Account check')).toHaveTextContent('done');
      await act(async () => publishAuth(null));
      expect(screen.getByLabelText('Account check')).toHaveTextContent('open');
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.getByLabelText('Account check')).toHaveTextContent('stalled');
    } finally {
      vi.useRealTimers();
    }
  });

  it('knows at once that a page opened signed out', async () => {
    auth.currentUser = null;
    renderAuth();
    await act(async () => publishAuth(null));
    expect(reloadPage).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Account check')).toHaveTextContent('done');
  });

  it('does not reload when the first account signs in or the same account refreshes', async () => {
    auth.currentUser = null;
    renderAuth();
    await act(async () => publishAuth({ uid: 'new-attendee', emailVerified: false }));
    await act(async () => publishAuth({ uid: 'new-attendee', emailVerified: true }));
    expect(reloadPage).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Account')).toHaveTextContent('new-attendee: verified');
  });

  it('keeps the same account after a sign-out and sign-in again in this document', async () => {
    renderAuth();
    await act(async () => publishAuth(null));
    await act(async () => publishAuth({ ...UNVERIFIED }));
    expect(screen.getByLabelText('Account')).toHaveTextContent('existing-attendee: unverified');
  });
});

describe('stalled Firebase startup (issue 1357)', () => {
  it('refuses the emailed code after the wait without sending it, so the code stays usable', async () => {
    vi.useFakeTimers();
    const ready = auth.authStateReady;
    auth.authStateReady = () => new Promise(() => {});
    vi.mocked(onAuthStateChanged).mockImplementation(() => () => {});
    try {
      renderAuth();
      verify();
      await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
      expect(screen.getByLabelText('OTP result')).toHaveTextContent('waiting');
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.getByLabelText('OTP result')).toHaveTextContent('auth-not-ready: Sign-in is not ready on this page. Reload the page and try again.');
      expect(fetch).not.toHaveBeenCalled();
      expect(signInWithCustomToken).not.toHaveBeenCalled();
    } finally {
      auth.authStateReady = ready;
      vi.useRealTimers();
    }
  });
});
