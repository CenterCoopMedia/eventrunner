// The reply inbox under a ticket resource policy (#1007). The real
// markSocialNotificationRead runs against a fake fetch that answers with the
// server's grant refusals (functions/src/ticketing/resourceAccess.cjs); the
// Firestore watch is a fake that can refuse the read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import NotificationInbox from './NotificationInbox.jsx';
import { watchSocialNotifications } from '../../lib/socialNotificationSource.js';

const user = { uid: 'u1', getIdToken: async () => 'token' };

vi.mock('../../hooks/useSocialFeed.js', () => ({
  useSocialAccess: () => ({ compose: true, uid: 'u1', user }),
}));

vi.mock('../../lib/socialNotificationSource.js', async (importOriginal) => ({
  ...(await importOriginal()),
  watchSocialNotifications: vi.fn(),
  loadSocialNotificationPage: vi.fn(),
}));

const page = { items: [{ id: 'n1', rootPostId: 'p1', createdAt: null, readAt: null }], cursor: null, hasMore: false };

function renderInbox() {
  return render(<MemoryRouter><NotificationInbox /></MemoryRouter>);
}

beforeEach(() => {
  vi.stubEnv('VITE_FUNCTIONS_ORIGIN', 'https://functions.test');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.mocked(watchSocialNotifications).mockReset();
});

describe('NotificationInbox ticket access refusals', () => {
  it.each([
    ['access-updating', 'Access updating. Try again in a few minutes.'],
    ['ticket-resource', 'Your ticket does not include the attendee feed.'],
  ])('a 403 %s on Mark as read shows its own state', async (code, text) => {
    vi.mocked(watchSocialNotifications).mockImplementation(({ onData }) => { onData(page); return () => {}; });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: { code, message: 'server text' } }),
      { status: 403, headers: { 'Content-Type': 'application/json' } },
    )));
    renderInbox();
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(fetch).toHaveBeenCalledWith('https://functions.test/markSocialNotificationRead', expect.anything());
  });

  it('a refused Firestore read names both ticket states', async () => {
    vi.mocked(watchSocialNotifications).mockImplementation(({ onError }) => {
      onError(Object.assign(new Error('denied'), { code: 'permission-denied' }));
      return () => {};
    });
    renderInbox();
    expect(await screen.findByRole('alert'))
      .toHaveTextContent('Your ticket does not include the attendee feed, or your access is updating.');
  });

  it('an account refusal keeps the generic text', async () => {
    vi.mocked(watchSocialNotifications).mockImplementation(({ onError }) => {
      onError(Object.assign(new Error('gone'), { code: 'forbidden', status: 403 }));
      return () => {};
    });
    renderInbox();
    expect(await screen.findByRole('alert')).toHaveTextContent('Your inbox is unavailable. Reload to check your access again.');
  });
});
