import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import AuthContext from '../contexts/AuthContext.jsx';
import { withAuthGate } from './AuthGate.jsx';
import { publicRoutes } from '../routes.jsx';

function renderGated(auth, prefetch = vi.fn()) {
  // A page in the shape the swept pages had: it decides on `!user` alone.
  const Gated = withAuthGate(function Page() {
    return (
      <AuthContext.Consumer>
        {({ user }) => (user ? <h1>Your speaker profile</h1> : <h1>Sign in to continue</h1>)}
      </AuthContext.Consumer>
    );
  }, prefetch);
  const view = render(
    <MemoryRouter>
      <AuthContext.Provider value={auth}>
        <Gated />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
  return { ...view, prefetch };
}

describe('the auth gate', () => {
  it('shows the sign-in check, not the signed-out page, while auth restores a session', () => {
    const { prefetch } = renderGated({ user: null, loading: true });
    expect(screen.getByText('Checking your sign-in…', { selector: '.loading-status__label' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Sign in to continue' })).toBeNull();
    // The page's code loads during the wait.
    expect(prefetch).toHaveBeenCalled();
  });

  it('gives a signed-in reader the page once auth answers', () => {
    renderGated({ user: { uid: 'u1' }, loading: false });
    expect(screen.getByRole('heading', { name: 'Your speaker profile' })).toBeInTheDocument();
    expect(screen.queryByText('Checking your sign-in…')).toBeNull();
  });

  it('still gives a signed-out reader the sign-in page once auth answers', () => {
    renderGated({ user: null, loading: false });
    expect(screen.getByRole('heading', { name: 'Sign in to continue' })).toBeInTheDocument();
  });

  it('wraps every route whose page shows a signed-in or a signed-out view', () => {
    const gated = publicRoutes.filter(({ Component }) => Component.name === 'AuthGatedPage').map(({ path }) => path);
    expect(gated.sort()).toEqual([
      'attendees',
      'attendees/:uid',
      'dashboard',
      'profile',
      'profile/change-requests',
      'profile/organization',
      'registration/:stepSlug?',
      'schedule/user/:uid',
      'speaker/dashboard',
      'speaker/profile/:stepSlug?',
      'tickets/mine',
      'tickets/status',
    ]);
  });
});
