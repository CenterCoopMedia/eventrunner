// The setup nudge: it must reach a new account's first landing, and it must
// not trap anyone (issue #17 review finding).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { saveSessionView } from '../lib/accountViews.js';

let profileValue;
let authValue;
let features;
let eventConfig;
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig, features }),
}));
vi.mock('../contexts/AuthContext.jsx', () => ({
  useAuth: () => authValue,
}));
vi.mock('../contexts/ProfileContext.jsx', () => ({
  useProfile: () => profileValue,
}));

const { default: ProfileSetupRedirect } = await import('./ProfileSetupRedirect.jsx');

function CurrentPath() {
  const { pathname } = useLocation();
  return <p>path:{pathname}</p>;
}

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ProfileSetupRedirect />
      <Routes>
        <Route path="*" element={<CurrentPath />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  features = {};
  eventConfig = {};
  authValue = { adminStatus: 'denied' };
  profileValue = { status: 'ready', needsProfileSetup: true };
});

describe('ProfileSetupRedirect', () => {
  it('sends a new account from the post-sign-in landing to the setup flow', () => {
    renderAt('/');
    expect(screen.getByText('path:/profile')).toBeInTheDocument();
  });

  it('leaves a new account on an organization site where it landed', () => {
    features = { events: true };
    renderAt('/');
    expect(screen.getByText('path:/')).toBeInTheDocument();
  });

  it.each(['/', '/signin'])('leaves a new account at %s where people register with an account (issue 2786)', (path) => {
    eventConfig = { registration: { registerAt: 'site' } };
    renderAt(path);
    expect(screen.getByText(`path:${path}`)).toBeInTheDocument();
  });

  it.each([
    ['named by the account', () => { profileValue.profile = { speakerId: 'ana' }; }],
    ['named by the sign-in answer', () => { authValue.accountLinks = { pending: false, speakerId: 'ana' }; }],
    ['on a site where people register with an account', () => {
      eventConfig = { registration: { registerAt: 'site' } };
      profileValue.profile = { speakerId: 'ana' };
    }],
  ])('takes a speaker %s to the speaker dashboard', (_how, arrange) => {
    arrange();
    renderAt('/');
    expect(screen.getByText('path:/speaker/dashboard')).toBeInTheDocument();
  });

  it('leaves a speaker who opened a view in this session on the home page', () => {
    authValue.user = { uid: 'u-ana' };
    saveSessionView('u-ana', 'speaker');
    profileValue.profile = { speakerId: 'ana' };
    renderAt('/');
    expect(screen.getByText('path:/')).toBeInTheDocument();
  });

  it('routes a speaker from the dashboard opened by sign-in on an account registration site', () => {
    eventConfig = { registration: { registerAt: 'site' } };
    profileValue.profile = { speakerId: 'ana' };
    renderAt({ pathname: '/dashboard', state: { fromSignIn: true } });
    expect(screen.getByText('path:/speaker/dashboard')).toBeInTheDocument();
  });

  it('keeps a speaker on the attendee dashboard when they open it directly', () => {
    profileValue.profile = { speakerId: 'ana' };
    renderAt('/dashboard');
    expect(screen.getByText('path:/dashboard')).toBeInTheDocument();
  });

  it('waits while the sign-in still looks for a speaker record', () => {
    authValue.accountLinks = { pending: true, speakerId: null };
    renderAt('/');
    expect(screen.getByText('path:/')).toBeInTheDocument();
  });

  it('leaves an admin on the site they opened', () => {
    authValue = { adminStatus: 'admin' };
    renderAt('/');
    expect(screen.getByText('path:/')).toBeInTheDocument();
  });

  it('waits until it knows whether this is an admin', () => {
    authValue = { adminStatus: 'unknown' };
    renderAt('/');
    expect(screen.getByText('path:/')).toBeInTheDocument();
  });

  it('also catches the /signin landing', () => {
    renderAt('/signin');
    expect(screen.getByText('path:/profile')).toBeInTheDocument();
  });

  it('leaves a deep link alone', () => {
    renderAt('/schedule');
    expect(screen.getByText('path:/schedule')).toBeInTheDocument();
  });

  it('does nothing for a complete profile', () => {
    profileValue = { status: 'ready', needsProfileSetup: false };
    renderAt('/');
    expect(screen.getByText('path:/')).toBeInTheDocument();
  });

  it('waits until the account document exists', () => {
    profileValue = { status: 'pending-account', needsProfileSetup: false };
    renderAt('/');
    expect(screen.getByText('path:/')).toBeInTheDocument();
  });

  it('does nothing at all when signed out', () => {
    profileValue = { status: 'signed-out', needsProfileSetup: false };
    renderAt('/');
    expect(screen.getByText('path:/')).toBeInTheDocument();
  });
});
