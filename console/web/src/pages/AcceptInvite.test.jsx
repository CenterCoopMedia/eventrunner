import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { callApi } from '../api.js';
import { callsTo, serveApi } from '../test/application.js';
import { fakeAuth, renderPage } from '../test/renderPage.jsx';
import AcceptInvite from './AcceptInvite.jsx';

vi.mock('../api.js', () => ({ callApi: vi.fn() }));

const page = (path = '/invite/i1#token=tok123', auth = fakeAuth()) =>
  renderPage(<AcceptInvite />, { path, route: '/invite/:inviteId', auth });

const refused = (code, message) => () => { throw Object.assign(new Error(message), { code }); };
const OPEN = { organization: { name: 'Local News Lab' }, role: 'owner', member: false };

describe('AcceptInvite', () => {
  it('names the organization and role on load, and accepts on request with the token from the link', async () => {
    serveApi({ getInvite: OPEN, acceptInvite: { organization: { id: 'o1', name: 'Local News Lab' }, role: 'owner' } });
    page();
    expect(await screen.findByText('You are invited to join Local News Lab as an Owner.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Join the team' })).toBeInTheDocument();
    expect(screen.getByText(/You are signed in as ana@example\.org/)).toBeInTheDocument();
    expect(callsTo('getInvite')).toEqual([{ inviteId: 'i1', token: 'tok123' }]);
    expect(callsTo('acceptInvite')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Join team' }));
    expect(await screen.findByText('You joined Local News Lab as an Owner.')).toBeInTheDocument();
    expect(screen.getByText('If your event site is already built, your access to it starts in about 20 minutes.')).toBeInTheDocument();
    expect(callsTo('acceptInvite')).toEqual([{ inviteId: 'i1', token: 'tok123' }]);
    expect(screen.getByRole('link', { name: 'Go to the team' })).toHaveAttribute('href', '/organizations/o1/team');
  });

  it('tells a member they keep their role, and promises no new access', async () => {
    serveApi({ getInvite: { organization: { name: 'Local News Lab' }, role: 'editor', member: true },
      acceptInvite: { organization: { id: 'o1', name: 'Local News Lab' }, role: 'editor' } });
    page();
    expect(await screen.findByText('You are already on the Local News Lab team as an Editor. Joining keeps that role.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Join team' }));
    expect(await screen.findByText('You joined Local News Lab as an Editor.')).toBeInTheDocument();
    expect(screen.queryByText(/your access to it starts/)).not.toBeInTheDocument();
  });

  it.each([
    ['invite-invalid', 'This invite link is not valid. Ask an Owner to send a new invite.'],
    ['invite-used', 'This invite was already used.'],
    ['invite-replaced', 'A newer invite replaced this one. Use the link in the latest email.'],
    ['invite-expired', 'This invite has expired. Ask an Owner to send a new one.'],
  ])('shows a dead invite (%s) on load with no Join button', async (code, message) => {
    serveApi({ getInvite: refused(code, message) });
    page();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('button', { name: 'Join team' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('explains a wrong address on load and offers to sign out', async () => {
    serveApi({ getInvite: refused('wrong-email', 'This invite was sent to a different email address. Sign in with that address to accept it.') });
    const auth = fakeAuth();
    page(undefined, auth);
    expect(await screen.findByRole('alert')).toHaveTextContent('sent to a different email address');
    expect(screen.queryByRole('button', { name: 'Join team' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(auth.signOut).toHaveBeenCalled());
  });

  it('replaces the offer with the refusal when the invite dies before the press', async () => {
    serveApi({ getInvite: OPEN, acceptInvite: refused('invite-expired', 'This invite has expired. Ask an Owner to send a new one.') });
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Join team' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This invite has expired.');
    expect(screen.queryByRole('button', { name: 'Join team' })).not.toBeInTheDocument();
  });

  it('offers Try again when the invite could not be read', async () => {
    let calls = 0;
    serveApi({ getInvite: () => { calls += 1; if (calls === 1) throw Object.assign(new Error('We could not reach the console. Try again.'), { code: 'network' }); return OPEN; } });
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('You are invited to join Local News Lab as an Owner.')).toBeInTheDocument();
  });

  it('says when the link has no token', () => {
    page('/invite/i1');
    expect(screen.getByRole('alert')).toHaveTextContent('This invite link is not complete.');
    expect(callApi).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Join team' })).not.toBeInTheDocument();
  });
});
