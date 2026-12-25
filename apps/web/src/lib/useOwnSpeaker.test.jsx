// The sign-in answer opens the speaker pages before the account document does.
// The real providers run here, so the order the two answers land in is real.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { onAuthStateChanged } from 'firebase/auth';
import { getDocs } from 'firebase/firestore';
import { auth } from '../firebase.js';

let pushAccount;
vi.mock('./profileSource.js', () => ({
  subscribeOwnProfile: (_uid, onNext) => { pushAccount = onNext; return () => {}; },
  saveOwnProfile: vi.fn(),
}));

const { AuthProvider } = await import('../contexts/AuthContext.jsx');
const { ProfileProvider } = await import('../contexts/ProfileContext.jsx');
const { useOwnSpeaker } = await import('./useOwnSpeaker.js');

let answerSignIn;

function Probe() {
  const { speakerId, pending } = useOwnSpeaker();
  return <output>{pending ? 'pending' : speakerId ?? 'none'}</output>;
}

const shown = () => screen.getByRole('status').textContent;
const account = (speakerId) => act(async () => pushAccount({ displayName: 'Rae', speakerId }));
const signInAnswer = () => act(async () => answerSignIn({ ok: true, status: 200, json: async () => ({ ok: true, speakerId: 'rae' }) }));

beforeEach(async () => {
  pushAccount = undefined;
  answerSignIn = undefined;
  vi.stubEnv('VITE_FUNCTIONS_ORIGIN', 'https://functions.example.test');
  vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { answerSignIn = resolve; })));
  auth.currentUser = { uid: 'u1', email: 'rae@example.test', emailVerified: true, getIdToken: async () => 'id-token' };
  vi.mocked(onAuthStateChanged).mockImplementation((_auth, listener) => { listener(auth.currentUser); return () => {}; });
  vi.mocked(getDocs).mockResolvedValue({ docs: [], metadata: { fromCache: false } });
  render(<AuthProvider><ProfileProvider><Probe /></ProfileProvider></AuthProvider>);
  await waitFor(() => { expect(pushAccount).toBeTypeOf('function'); expect(answerSignIn).toBeTypeOf('function'); });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete auth.currentUser;
});

it('uses the sign-in answer until the account document names the speaker', async () => {
  await account(null);
  expect(shown()).toBe('pending');
  await signInAnswer();
  await waitFor(() => expect(shown()).toBe('rae'));
  await account('rae');
  expect(shown()).toBe('rae');
});

it.each([
  ['before', async () => { await signInAnswer(); await waitFor(() => expect(shown()).toBe('rae')); await account('rae'); }],
  ['after', async () => { await account('rae'); await signInAnswer(); }],
])('forgets a speaker staff deleted when the sign-in answer landed %s the account document', async (_order, arrive) => {
  await arrive();
  expect(shown()).toBe('rae');
  // For a revoked account a delete only clears the link: it sets no removedSpeakerId.
  await account(null);
  await waitFor(() => expect(shown()).toBe('none'));
});
