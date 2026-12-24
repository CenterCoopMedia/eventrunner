// ProfileProvider: the account states the UI branches on, and the attendee
// access predicate the directory query is chosen from (issue #17).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';

import { accountHash, chooseKeptSchedule, getKeptSchedule, keepSchedule } from '../lib/keptSchedule.js';
import { rememberSignedIn } from '../lib/signedInHint.js';

const subscriptions = new Map();
const saveOwnProfileMock = vi.fn(() => Promise.resolve());
vi.mock('../lib/profileSource.js', () => ({
  subscribeOwnProfile: (uid, onNext, onConfirmed, onFailed) => {
    subscriptions.set(uid, { onNext, onConfirmed, onFailed });
    return () => subscriptions.delete(uid);
  },
  saveOwnProfile: (...args) => saveOwnProfileMock(...args),
}));

let authValue = { user: null, isAdmin: false };
vi.mock('./AuthContext.jsx', () => ({
  useAuth: () => authValue,
}));

const { ProfileProvider, useProfile } = await import('./ProfileContext.jsx');

function Probe() {
  const { status, attendeeAccess, needsProfileSetup, profileConfirmed, profileReady, profileFailed } = useProfile();
  return (
    <ul>
      <li>status:{status}</li>
      <li>access:{String(attendeeAccess)}</li>
      <li>setup:{String(needsProfileSetup)}</li>
      <li>confirmed:{String(profileConfirmed)}</li>
      <li>ready:{String(profileReady)}</li>
      <li>failed:{String(profileFailed)}</li>
    </ul>
  );
}

function renderProvider() {
  return render(
    <ProfileProvider>
      <Probe />
    </ProfileProvider>,
  );
}

/**
 * Push an account document through the captured subscription. The provider
 * loads the profile source when a user exists, so the subscription starts
 * after that load.
 */
async function pushProfile(uid, profile) {
  await waitFor(() => expect(subscriptions.has(uid)).toBe(true));
  act(() => {
    subscriptions.get(uid).onNext(profile);
  });
}

beforeEach(() => {
  subscriptions.clear();
  saveOwnProfileMock.mockClear();
  authValue = { user: null, isAdmin: false };
});

describe('ProfileProvider', () => {
  it('keeps resolved account readiness offline while live confirmation and identity remain separate', async () => {
    const profile = { displayName: 'Rae', profileVisibility: 'private', registrationStatus: 'approved' };
    authValue = { user: { uid: 'u1' }, isAdmin: false };
    const { rerender } = renderProvider();
    await pushProfile('u1', profile);
    expect(screen.getByText('ready:false')).toBeInTheDocument();
    act(() => subscriptions.get('u1').onConfirmed(true));
    expect(screen.getByText('ready:true')).toBeInTheDocument();
    expect(screen.getByText('confirmed:true')).toBeInTheDocument();
    await pushProfile('u1', profile);
    act(() => subscriptions.get('u1').onConfirmed(false));
    expect(screen.getByText('ready:true')).toBeInTheDocument();
    expect(screen.getByText('confirmed:false')).toBeInTheDocument();
    expect(screen.getByText('access:true')).toBeInTheDocument();
    await pushProfile('u1', null);
    act(() => subscriptions.get('u1').onConfirmed(true));
    expect(screen.getByText('ready:false')).toBeInTheDocument();
    await pushProfile('u1', profile);
    act(() => subscriptions.get('u1').onConfirmed(true));
    const old = subscriptions.get('u1');
    authValue = { user: { uid: 'u2' }, isAdmin: false };
    rerender(<ProfileProvider><Probe /></ProfileProvider>);
    act(() => { old.onNext(profile); old.onConfirmed(true); });
    expect(screen.getByText('ready:false')).toBeInTheDocument();
    expect(screen.getByText('confirmed:false')).toBeInTheDocument();
    expect(screen.getByText('access:false')).toBeInTheDocument();
    await pushProfile('u2', profile);
    act(() => subscriptions.get('u2').onConfirmed(false));
    expect(screen.getByText('ready:false')).toBeInTheDocument();
    act(() => subscriptions.get('u2').onConfirmed(true));
    expect(screen.getByText('ready:true')).toBeInTheDocument();
    authValue = { user: null, isAdmin: false };
    rerender(<ProfileProvider><Probe /></ProfileProvider>);
    expect(screen.getByText('ready:false')).toBeInTheDocument();
    expect(screen.getByText('confirmed:false')).toBeInTheDocument();
  });

  it.each([
    ['no access', { registrationStatus: 'none' }],
    ['no account', null],
  ])('takes the kept schedule off this device on any page when the server confirms %s', async (_name, ended) => {
    rememberSignedIn(true);
    chooseKeptSchedule(accountHash('u1'), true);
    keepSchedule('u1', ['s1'], 1000);
    authValue = { user: { uid: 'u1' }, isAdmin: false, adminStatus: 'unknown' };
    const { rerender } = renderProvider();
    await pushProfile('u1', { registrationStatus: 'approved' });
    act(() => subscriptions.get('u1').onConfirmed(true));
    await pushProfile('u1', ended);
    // An administrator has access, so an open probe decides nothing.
    if (ended) expect(getKeptSchedule().list).not.toBeNull();
    authValue = { ...authValue, adminStatus: 'not-admin' };
    act(() => subscriptions.get('u1').onConfirmed(true));
    rerender(<ProfileProvider><Probe /></ProfileProvider>);
    expect(getKeptSchedule()).toBeNull();
    // A tab that has not heard of it yet stores nothing.
    keepSchedule('u1', ['s1'], 2000);
    expect(getKeptSchedule()).toBeNull();
    localStorage.clear();
  });

  it('says that a read failed until the next answer', async () => {
    authValue = { user: { uid: 'u1' }, isAdmin: false };
    renderProvider();
    await waitFor(() => expect(subscriptions.has('u1')).toBe(true));
    expect(screen.getByText('failed:false')).toBeInTheDocument();
    act(() => subscriptions.get('u1').onFailed());
    expect(screen.getByText('failed:true')).toBeInTheDocument();
    expect(screen.getByText('ready:false')).toBeInTheDocument();
    await pushProfile('u1', { displayName: 'Rae', registrationStatus: 'approved' });
    act(() => subscriptions.get('u1').onConfirmed(true));
    expect(screen.getByText('failed:false')).toBeInTheDocument();
    expect(screen.getByText('ready:true')).toBeInTheDocument();
  });

  it('is signed-out with no subscription when nobody is signed in', () => {
    renderProvider();
    expect(screen.getByText('status:signed-out')).toBeInTheDocument();
    expect(screen.getByText('access:false')).toBeInTheDocument();
    expect(subscriptions.size).toBe(0);
  });

  it('reports pending-account between first sign-in and the auth trigger seeding the doc', async () => {
    authValue = { user: { uid: 'u1' }, isAdmin: false };
    renderProvider();
    await pushProfile('u1', null);
    expect(screen.getByText('status:pending-account')).toBeInTheDocument();
    expect(screen.getByText('access:false')).toBeInTheDocument();
  });

  it('denies attendee access to a pending account', async () => {
    authValue = { user: { uid: 'u1' }, isAdmin: false };
    renderProvider();
    await pushProfile('u1', {
      displayName: 'Rae',
      profileVisibility: 'attendees_only',
      registrationStatus: 'pending',
      speakerId: null,
    });
    expect(screen.getByText('status:ready')).toBeInTheDocument();
    expect(screen.getByText('access:false')).toBeInTheDocument();
    expect(screen.getByText('setup:false')).toBeInTheDocument();
  });

  it('grants attendee access to an approved account, a speaker, and an admin', async () => {
    for (const [profile, isAdmin] of [
      [{ registrationStatus: 'approved', speakerId: null }, false],
      [{ registrationStatus: 'pending', speakerId: 'spk-1' }, false],
      [{ registrationStatus: 'pending', speakerId: null }, true],
    ]) {
      authValue = { user: { uid: 'u1' }, isAdmin };
      const { unmount } = renderProvider();
      await pushProfile('u1', { displayName: 'Rae', profileVisibility: 'public', ...profile });
      expect(screen.getByText('access:true')).toBeInTheDocument();
      unmount();
      subscriptions.clear();
    }
  });

  it('flags a seeded but unfinished profile for setup', async () => {
    authValue = { user: { uid: 'u1' }, isAdmin: false };
    renderProvider();
    await pushProfile('u1', {
      displayName: '',
      profileVisibility: 'attendees_only',
      registrationStatus: 'pending',
    });
    expect(screen.getByText('setup:true')).toBeInTheDocument();
  });

  it('refuses to save when nobody is signed in', async () => {
    let saveProfile;
    function Saver() {
      ({ saveProfile } = useProfile());
      return null;
    }
    render(
      <ProfileProvider>
        <Saver />
      </ProfileProvider>,
    );
    await expect(saveProfile({ displayName: 'Rae' })).rejects.toThrow(/Sign in/);
    expect(saveOwnProfileMock).not.toHaveBeenCalled();
  });
});
