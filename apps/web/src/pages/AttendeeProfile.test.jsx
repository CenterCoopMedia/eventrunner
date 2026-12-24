// One attendee's public profile: the feature gate, the badge labels, and the
// deliberate ambiguity between "private" and "does not exist" (issue #17).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router';
import DeferredPage from '../components/DeferredPage.jsx';

let features;
let badgesConfig;
let profileValue;
let eventConfig;
let authValue;
const fetchPublicProfileMock = vi.fn();
const reportCustomBadgeMock = vi.fn();

vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features, badges: badgesConfig, eventConfig }),
}));
vi.mock('../contexts/AuthContext.jsx', async () => {
  const { createContext } = await import('react');
  return { default: createContext(null) };
});
vi.mock('../lib/customBadgeReportSource.js', () => ({
  reportCustomBadge: (...args) => reportCustomBadgeMock(...args),
}));
vi.mock('../contexts/ProfileContext.jsx', () => ({
  useProfile: () => profileValue,
}));
vi.mock('../lib/profileSource.js', () => ({
  fetchPublicProfile: (...args) => fetchPublicProfileMock(...args),
}));

const { default: AttendeeProfile } = await import('./AttendeeProfile.jsx');
const { default: AuthContext } = await import('../contexts/AuthContext.jsx');

function renderPage(uid = 'u1') {
  return render(
    <AuthContext.Provider value={authValue}>
      <MemoryRouter initialEntries={[`/attendees/${uid}`]}>
        <Routes>
          <Route path="/attendees/:uid" element={<AttendeeProfile />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

beforeEach(() => {
  features = { attendeeDirectory: true, badges: true, customBadges: false };
  badgesConfig = {
    categories: [{ id: 'craft', label: 'Craft', maxPicks: 2, badges: [{ id: 'writer', label: 'Writer' }] }],
  };
  profileValue = {
    profile: null,
    status: 'signed-out',
    needsProfileSetup: false,
    attendeeAccess: false,
  };
  fetchPublicProfileMock.mockReset();
  fetchPublicProfileMock.mockResolvedValue(null);
  reportCustomBadgeMock.mockReset();
  eventConfig = { legal: { conductEmail: null, supportEmail: null } };
  authValue = null;
});

describe('AttendeeProfile', () => {
  it('holds the navigation open for the next profile on the same page (issue 957)', async () => {
    fetchPublicProfileMock.mockResolvedValue({ id: 'u1', displayName: 'Amara Diallo', badges: [] });
    function Routed() {
      const { pathname } = useLocation();
      return <DeferredPage component={AttendeeProfile} label="profile" routeKey={pathname} />;
    }
    render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/attendees/u1']}>
          <Link to="/attendees/u2">Next attendee</Link>
          <Routes><Route path="/attendees/:uid" element={<Routed />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );
    await screen.findByRole('heading', { name: 'Amara Diallo' });
    // The second read starts when the page asks and takes longer than the
    // 300 ms below which a route says nothing.
    fetchPublicProfileMock.mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve({ id: 'u2', displayName: 'Bo Lindqvist', badges: [] }), 350);
    }));
    fireEvent.click(screen.getByRole('link', { name: 'Next attendee' }));
    await screen.findByRole('heading', { name: 'Bo Lindqvist' }, { timeout: 2000 });
    await waitFor(() => expect(document.querySelector('[data-route-result]')).toHaveTextContent('Finished loading profile.'));
  });

  it('renders the attendee photo the projection carries', async () => {
    fetchPublicProfileMock.mockResolvedValue({
      id: 'u1',
      displayName: 'Amara Diallo',
      photoPath: 'profile-photos/u1/photo.png',
      badges: [],
    });
    const { container } = renderPage();
    await screen.findByRole('heading', { name: 'Amara Diallo' });
    expect(container.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringContaining(encodeURIComponent('profile-photos/u1/photo.png')),
    );
  });

  it('falls back to a lettered avatar when there is no photo', async () => {
    fetchPublicProfileMock.mockResolvedValue({
      id: 'u1',
      displayName: 'Amara Diallo',
      badges: [],
    });
    const { container } = renderPage();
    await screen.findByRole('heading', { name: 'Amara Diallo' });
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('A')).toBeInTheDocument();
  });

  it('gates the route behind config/features.attendeeDirectory', async () => {
    features.attendeeDirectory = false;
    renderPage();
    expect(
      await screen.findByRole('heading', {
        name: 'This event doesn’t have an attendee directory',
      }),
    ).toBeInTheDocument();
  });

  it('renders the public projection, badge labels resolved from config/badges', async () => {
    fetchPublicProfileMock.mockResolvedValue({
      id: 'u1',
      displayName: 'Amara Diallo',
      pronouns: 'she/her',
      jobTitle: 'Editor',
      organization: 'The Weekly',
      bio: 'Covers local government.',
      badges: ['writer', 'left-over-id'],
      speakerId: 'spk-1',
    });
    renderPage();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Amara Diallo' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Editor · The Weekly')).toBeInTheDocument();
    expect(screen.getByText('Speaker at this event')).toBeInTheDocument();
    expect(screen.getByText('Writer')).toBeInTheDocument();
    // A badge the operator removed from config/badges is not shown, even
    // though the stored projection still carries it.
    expect(screen.queryByText('left-over-id')).toBeNull();
  });

  it.each([true, false])('keeps predefined and custom badge visibility independent (badges=%s)', async (badgesEnabled) => {
    features.badges = badgesEnabled;
    features.customBadges = true;
    badgesConfig = { ...badgesConfig, customBadgeBlockList: ['crypto'] };
    fetchPublicProfileMock.mockResolvedValue({
      id: 'u1',
      displayName: 'Amara Diallo',
      badges: ['writer'],
      customBadges: ['News nerd', 'Crypto fan', 'Admin'],
    });

    renderPage();
    await screen.findByRole('heading', { name: 'Amara Diallo' });
    expect(screen.getByText('News nerd')).toBeInTheDocument();
    expect(Boolean(screen.queryByText('Writer'))).toBe(badgesEnabled);
    expect(screen.queryByText('Crypto fan')).toBeNull();
    expect(screen.queryByText('Admin')).toBeNull();
  });

  it('does not show custom badges unless the feature is exactly true', async () => {
    features.customBadges = 'true';
    fetchPublicProfileMock.mockResolvedValue({
      id: 'u1',
      displayName: 'Amara Diallo',
      badges: [],
      customBadges: ['News nerd'],
    });

    renderPage();
    await screen.findByRole('heading', { name: 'Amara Diallo' });
    expect(screen.queryByText('News nerd')).toBeNull();
  });

  it('re-reads the profile when the viewer’s access changes, so a denial does not stick', async () => {
    profileValue = { ...profileValue, status: 'ready', attendeeAccess: false };
    const { rerender } = renderPage();
    expect(
      await screen.findByRole('heading', { name: 'This profile isn’t available' }),
    ).toBeInTheDocument();

    // Their approval lands: the rules now allow the read.
    fetchPublicProfileMock.mockResolvedValue({ id: 'u1', displayName: 'Amara Diallo', badges: [] });
    profileValue = { ...profileValue, attendeeAccess: true };
    rerender(
      <MemoryRouter initialEntries={['/attendees/u1']}>
        <Routes>
          <Route path="/attendees/:uid" element={<AttendeeProfile />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Amara Diallo' }),
    ).toBeInTheDocument();
  });

  it('renders a profile whose fields are the wrong type instead of crashing', async () => {
    fetchPublicProfileMock.mockResolvedValue({
      id: 'u1',
      displayName: 'Amara Diallo',
      bio: { html: '<b>hi</b>' },
      pronouns: ['she', 'her'],
      badges: [{ id: 'writer' }],
    });
    renderPage();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Amara Diallo' }),
    ).toBeInTheDocument();
  });

  it('shows the same state for a denied read as for a profile that does not exist', async () => {
    fetchPublicProfileMock.mockResolvedValue(null);
    renderPage('somebody-else');
    expect(
      await screen.findByRole('heading', { name: 'This profile isn’t available' }),
    ).toBeInTheDocument();
    // No hint about which of the two it was.
    expect(screen.queryByText(/permission/i)).toBeNull();
  });

  it('says that a profile did not load, not that it is private, and shows it when an answer comes', async () => {
    vi.useFakeTimers();
    try {
      fetchPublicProfileMock.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'unavailable' }));
      fetchPublicProfileMock.mockResolvedValueOnce({ id: 'u1', displayName: 'Amara Diallo' });
      renderPage();
      await act(async () => {});
      expect(screen.getByRole('heading', { level: 1, name: 'This profile could not be loaded' })).toBeInTheDocument();
      expect(screen.queryByText(/private/i)).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(screen.getByRole('heading', { level: 1, name: 'Amara Diallo' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks a protected profile, keeping it through a network failure and clearing it on denial', async () => {
    vi.useFakeTimers();
    try {
      profileValue = { ...profileValue, status: 'ready', attendeeAccess: true };
      fetchPublicProfileMock.mockResolvedValueOnce(null);
      fetchPublicProfileMock.mockResolvedValueOnce({ id: 'u1', displayName: 'Amara Diallo', profileVisibility: 'attendees_only' });
      fetchPublicProfileMock.mockRejectedValueOnce(new Error('offline'));
      fetchPublicProfileMock.mockResolvedValueOnce(null);
      renderPage();
      await act(async () => {});
      expect(screen.getByRole('heading', { name: 'This profile isn’t available' })).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(screen.getByRole('heading', { level: 1, name: 'Amara Diallo' })).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(screen.getByRole('heading', { level: 1, name: 'Amara Diallo' })).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(screen.getByRole('heading', { name: 'This profile isn’t available' })).toBeInTheDocument();
      expect(fetchPublicProfileMock).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not read again for a signed-out viewer', async () => {
    vi.useFakeTimers();
    try {
      renderPage();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(fetchPublicProfileMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('custom badge reports (ADR 0011 section 6)', () => {
    const reporter = { uid: 'viewer-1', getIdToken: async () => 'token' };

    function signedIn() {
      authValue = { user: reporter };
      profileValue = { ...profileValue, uid: 'viewer-1', status: 'ready', attendeeAccess: true };
    }

    function withCustomBadges() {
      features.customBadges = true;
      fetchPublicProfileMock.mockResolvedValue({
        id: 'u1',
        displayName: 'Amara Diallo',
        profileVisibility: 'public',
        badges: ['writer'],
        customBadges: ['News nerd', 'Night owl'],
      });
    }

    it('offers a named Report control per custom badge to a signed-in viewer, and none for catalogue badges', async () => {
      signedIn();
      withCustomBadges();
      renderPage();
      await screen.findByRole('heading', { name: 'Amara Diallo' });
      expect(screen.getByRole('button', { name: 'Report badge “News nerd”' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Report badge “Night owl”' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Report badge “Writer”/ })).not.toBeInTheDocument();
    });

    it('shows no Report control to a signed-out viewer, on the viewer’s own profile or on a private profile', async () => {
      withCustomBadges();
      const { unmount } = renderPage();
      await screen.findByRole('heading', { name: 'Amara Diallo' });
      expect(screen.queryByRole('button', { name: /^Report badge/ })).not.toBeInTheDocument();
      unmount();
      signedIn();
      profileValue = { ...profileValue, uid: 'u1' };
      const own = renderPage('u1');
      await screen.findByRole('heading', { name: 'Amara Diallo' });
      expect(screen.queryByRole('button', { name: /^Report badge/ })).not.toBeInTheDocument();
      own.unmount();
      // Staff can read a private profile (an account without attendee access is projected as private), but a report there is not stored.
      profileValue = { ...profileValue, uid: 'viewer-1' };
      fetchPublicProfileMock.mockResolvedValue({
        id: 'u1', displayName: 'Amara Diallo', profileVisibility: 'private', customBadges: ['News nerd'],
      });
      renderPage();
      await screen.findByText('News nerd');
      expect(screen.queryByRole('button', { name: /^Report badge/ })).not.toBeInTheDocument();
    });

    it('sends the attendee and label, moves focus through the confirmation, and never names the reporter on screen', async () => {
      signedIn();
      withCustomBadges();
      reportCustomBadgeMock.mockResolvedValue({ ok: true });
      renderPage();
      const trigger = await screen.findByRole('button', { name: 'Report badge “News nerd”' });
      fireEvent.click(trigger);
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      const send = screen.getByRole('button', { name: 'Send report' });
      expect(send).toHaveFocus();
      expect(screen.getByRole('group', { name: /Report the badge “News nerd”/ })).toBeInTheDocument();
      fireEvent.click(send);
      const done = await screen.findByRole('status');
      expect(done).toHaveTextContent('Report sent for “News nerd”.');
      expect(done).toHaveFocus();
      expect(reportCustomBadgeMock).toHaveBeenCalledWith({ user: reporter, uid: 'u1', badge: 'News nerd' });
      expect(document.body).not.toHaveTextContent('viewer-1');
    });

    it('Cancel and Escape close the question and return focus to the trigger', async () => {
      signedIn();
      withCustomBadges();
      renderPage();
      const trigger = await screen.findByRole('button', { name: 'Report badge “Night owl”' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(screen.queryByRole('button', { name: 'Send report' })).not.toBeInTheDocument();
      fireEvent.click(trigger);
      fireEvent.keyDown(screen.getByRole('button', { name: 'Send report' }), { key: 'Escape' });
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(reportCustomBadgeMock).not.toHaveBeenCalled();
    });

    it('clears the report when another eligible account takes over the current view', async () => {
      signedIn();
      withCustomBadges();
      const page = (user) => (
        <AuthContext.Provider value={{ user }}>
          <MemoryRouter initialEntries={['/attendees/u1']}>
            <Routes><Route path="/attendees/:uid" element={<AttendeeProfile />} /></Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      );
      const { rerender } = render(page(reporter));
      const trigger = await screen.findByRole('button', { name: 'Report badge “News nerd”' });
      fireEvent.click(trigger);
      expect(trigger).toHaveAttribute('aria-expanded', 'true');

      profileValue = { ...profileValue, uid: 'viewer-2' };
      rerender(page({ ...reporter, uid: 'viewer-2' }));
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('button', { name: 'Send report' })).toBeNull();
    });

    it('states a refusal and offers Try again', async () => {
      signedIn();
      withCustomBadges();
      reportCustomBadgeMock.mockResolvedValueOnce({ ok: false, error: 'Too many reports. Try again later.' });
      reportCustomBadgeMock.mockResolvedValueOnce({ ok: true });
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Report badge “News nerd”' }));
      fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Too many reports. Try again later.');
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('status')).toHaveTextContent('Report sent');
    });

    it('keeps the open report on screen when a trigger is pressed mid-send, so a failure is still shown', async () => {
      signedIn();
      withCustomBadges();
      let answer;
      reportCustomBadgeMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      renderPage();
      const trigger = await screen.findByRole('button', { name: 'Report badge “News nerd”' });
      const other = screen.getByRole('button', { name: 'Report badge “Night owl”' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
      expect(other).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(trigger);
      fireEvent.click(other);
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      expect(other).toHaveAttribute('aria-expanded', 'false');
      await act(async () => answer({ ok: false, error: 'Too many reports. Try again later.' }));
      expect(screen.getByRole('alert')).toHaveTextContent('Too many reports. Try again later.');
    });

    it('shows the conduct contact, else the support address, with the badges; nothing when both are empty', async () => {
      withCustomBadges();
      eventConfig = { legal: { conductEmail: ' conduct@example.test ', supportEmail: 'help@example.test' } };
      const first = renderPage();
      await screen.findByRole('heading', { name: 'Amara Diallo' });
      expect(screen.getByRole('link', { name: 'conduct@example.test' })).toHaveAttribute('href', 'mailto:conduct@example.test');
      first.unmount();
      eventConfig = { legal: { conductEmail: '', supportEmail: 'help@example.test' } };
      const second = renderPage();
      await screen.findByRole('heading', { name: 'Amara Diallo' });
      expect(screen.getByRole('link', { name: 'help@example.test' })).toBeInTheDocument();
      second.unmount();
      eventConfig = { legal: { conductEmail: '', supportEmail: null } };
      renderPage();
      await screen.findByRole('heading', { name: 'Amara Diallo' });
      expect(screen.queryByText(/To report a custom badge/)).not.toBeInTheDocument();
    });
  });
});
