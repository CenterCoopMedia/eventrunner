// Profile setup/edit: what the form may write (never a server-owned field),
// the visibility choices the event config allows, and the waiting state
// before the account document exists (issue #17).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { installPhotoCropStubs, uninstallPhotoCropStubs } from '../test/photoCropStubs.js';

let features;
let badgesConfig;
let authValue;
let profileValue;
const saveProfileMock = vi.fn(() => Promise.resolve());
const showToastMock = vi.fn();
const dismissMock = vi.fn();

vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features, badges: badgesConfig }),
}));
vi.mock('../contexts/AuthContext.jsx', () => ({
  useAuth: () => authValue,
}));
vi.mock('../contexts/ProfileContext.jsx', () => ({
  useProfile: () => ({ ...profileValue, saveProfile: saveProfileMock }),
}));
vi.mock('../contexts/ToastContext.jsx', () => ({
  useToast: () => ({ showToast: showToastMock, dismiss: dismissMock }),
}));
const deleteOwnPhotoMock = vi.fn(() => Promise.resolve());
const uploadProfilePhotoMock = vi.fn(async ({ uid }) => ({
  path: `profile-photos/${uid}/photo.png`,
}));
vi.mock('../lib/photoUpload.js', () => ({
  deleteOwnPhoto: (...args) => deleteOwnPhotoMock(...args),
  uploadProfilePhoto: (...args) => uploadProfilePhotoMock(...args),
}));

const confirmSaveMock = vi.fn(async () => 'unknown');
vi.mock('../lib/profileSource.js', async (importOriginal) => ({
  ...(await importOriginal()),
  confirmOwnProfileSave: (...args) => confirmSaveMock(...args),
}));

const { default: Profile } = await import('./Profile.jsx');

function renderPage() {
  return render(
    <MemoryRouter>
      <Profile />
    </MemoryRouter>,
  );
}

const SEEDED_PROFILE = {
  displayName: 'Rae Okonkwo',
  pronouns: '',
  jobTitle: '',
  organization: '',
  bio: '',
  profileVisibility: 'attendees_only',
  badges: [],
  // Server-owned fields ride along on the document; the form must not offer
  // or send any of them.
  registrationStatus: 'pending',
  speakerId: null,
};

beforeEach(() => {
  features = { publicAttendeeProfiles: false, badges: false };
  badgesConfig = null;
  authValue = { user: { uid: 'u1' } };
  profileValue = { profile: SEEDED_PROFILE, status: 'ready', needsProfileSetup: false };
  saveProfileMock.mockClear();
  confirmSaveMock.mockClear();
  showToastMock.mockClear();
  deleteOwnPhotoMock.mockClear();
  uploadProfilePhotoMock.mockClear();
});

describe('Profile', () => {
  it('sends visitors who are not signed in to sign-in', () => {
    authValue = { user: null };
    renderPage();
    expect(
      screen.getByRole('heading', { name: 'Sign in to set up your profile' }),
    ).toBeInTheDocument();
  });

  it('asks for the name, its one required field, before the photo (issue 2745)', () => {
    renderPage();
    const [first] = document.querySelectorAll('form input, form button, form textarea');
    expect(first).toBe(screen.getByLabelText('Name'));
  });

  it('lets a person on an organization site keep their profile private, in words without a directory', () => {
    features = { ...features, events: true };
    renderPage();
    const group = screen.getByRole('group', { name: 'Who can see your profile' });
    expect(group).not.toHaveTextContent(/attendee|speaker|directory/i);
    fireEvent.click(screen.getByRole('radio', { name: /^Nobody/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(saveProfileMock.mock.calls[0][0].profileVisibility).toBe('private');
  });

  it('waits, without an error, while the auth trigger seeds the account document', () => {
    profileValue = { profile: null, status: 'pending-account', needsProfileSetup: false };
    renderPage();
    // The shared loading stages, as on the dashboard (#614).
    expect(screen.getByText('Setting up your account…').closest('[data-loading-stage]')).not.toBeNull();
    expect(screen.queryByRole('heading', { name: 'Setting up your account' })).toBeNull();
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('saves only self-editable fields — never registrationStatus or speakerId', async () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Amara Diallo' } });
    fireEvent.change(screen.getByLabelText('Organization'), { target: { value: 'The Weekly' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
    const payload = saveProfileMock.mock.calls[0][0];
    expect(payload).toEqual({
      displayName: 'Amara Diallo',
      pronouns: '',
      jobTitle: '',
      organization: 'The Weekly',
      bio: '',
      profileVisibility: 'attendees_only',
      badges: [],
      // photoPath is on the self-editable allowlist (firestore.rules); with
      // no photo chosen it saves as null, never as an empty string.
      photoPath: null,
    });
    expect(showToastMock).toHaveBeenCalledWith('Profile saved.');
  });

  it('refuses to save a profile with no name, and moves focus to the field', () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    expect(saveProfileMock).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveFocus();
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
  });

  it('says so when the save is rejected instead of pretending it worked', async () => {
    saveProfileMock.mockRejectedValueOnce(new Error('permission denied'));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() =>
      expect(showToastMock).toHaveBeenCalledWith(
        'Your profile could not be saved. Try again.',
        { tone: 'error' },
      ),
    );
  });

  it('reads the profile back after a lost answer and reports it saved when it is stored', async () => {
    saveProfileMock.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'unavailable' }));
    confirmSaveMock.mockResolvedValueOnce('stored');
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(showToastMock).toHaveBeenCalledWith('Profile saved.'));
    expect(confirmSaveMock.mock.calls[0][0]).toBe('u1');
    expect(confirmSaveMock.mock.calls[0][1].displayName).toBe('Rae Okonkwo');
  });

  it('never calls a profile save with a lost answer "not saved" when the read-back fails too', async () => {
    saveProfileMock.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'deadline-exceeded' }));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(showToastMock).toHaveBeenCalledWith(
      'Your profile could not be confirmed. Reload the page to check it before you save again. Your changes are still on this form.',
      { tone: 'error' },
    ));
    expect(showToastMock).not.toHaveBeenCalledWith('Your profile could not be saved. Try again.', { tone: 'error' });
    expect(deleteOwnPhotoMock).not.toHaveBeenCalled();
  });

  describe('on a bad signal', () => {
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    it('sends nothing with no connection, and says so at once', async () => {
      const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      try {
        renderPage();
        save();
        expect(showToastMock).toHaveBeenCalledWith(
          'You have no connection, so nothing was sent. Try again when the signal is back.', { tone: 'error' });
        expect(saveProfileMock).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Save profile' })).toBeEnabled();
      } finally {
        online.mockRestore();
      }
    });

    it.each([
      ['stored', (sent) => sent.resolve(), ['Profile saved.']],
      ['refused', (sent) => sent.reject(new Error('permission denied')), ['Your profile could not be saved. Try again.', { tone: 'error' }]],
    ])('says after 20 seconds that a save has no answer, keeps a second save back, and says when it was %s later', async (_name, settle, words) => {
      const sent = Promise.withResolvers();
      saveProfileMock.mockReturnValueOnce(sent.promise);
      showToastMock.mockReturnValueOnce('no-answer');
      dismissMock.mockClear();
      renderPage();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        save();
        await act(() => vi.advanceTimersByTimeAsync(19_000));
        expect(showToastMock).not.toHaveBeenCalled();
        await act(() => vi.advanceTimersByTimeAsync(1_000));
        expect(showToastMock).toHaveBeenLastCalledWith(
          'There is no answer yet. Keep this page open: your profile is saved when the signal is back.', { tone: 'error', duration: 0 });
        expect(screen.getByRole('button', { name: /Still saving…/ })).toBeDisabled();
        // The write waits on this device, so a read here would find it and prove nothing.
        expect(confirmSaveMock).not.toHaveBeenCalled();
        // "Keep this page open" holds for the whole wait, so the notice does too.
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(dismissMock).not.toHaveBeenCalled();
        settle(sent);
        await act(() => vi.advanceTimersByTimeAsync(0));
        expect(dismissMock).toHaveBeenCalledWith('no-answer');
        expect(showToastMock).toHaveBeenLastCalledWith(...words);
        expect(screen.getByRole('button', { name: 'Save profile' })).toBeEnabled();
        expect(saveProfileMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('offers a public profile only when the event runs public attendee profiles', () => {
    const { unmount } = renderPage();
    expect(screen.queryByRole('radio', { name: /Anyone/ })).toBeNull();
    expect(screen.getByRole('radio', { name: /Attendees only/ })).toBeInTheDocument();
    unmount();

    features.publicAttendeeProfiles = true;
    renderPage();
    expect(screen.getByRole('radio', { name: /Anyone/ })).toBeInTheDocument();
  });

  it('keeps showing a profile already stored as public even with the flag off, and says who sees it then', () => {
    profileValue = {
      profile: { ...SEEDED_PROFILE, profileVisibility: 'public' },
      status: 'ready',
      needsProfileSetup: false,
    };
    const { unmount } = renderPage();
    expect(screen.getByRole('radio', { name: /Anyone/ })).toBeChecked();
    expect(screen.getByText(/^Public profiles are turned off for this event, so only approved attendees and speakers/)).toBeVisible();
    expect(screen.queryByText(/readable by anyone/)).toBeNull();
    unmount();

    features = { ...features, events: true };
    renderPage();
    expect(screen.getByText(/^Public profiles are turned off on this site, so only people whose account is approved/)).toBeVisible();
    expect(screen.queryByText(/^Anyone can read/)).toBeNull();
  });

  it('offers the configured badge set only when the badges feature is on', async () => {
    badgesConfig = {
      categories: [{ id: 'craft', label: 'Craft', maxPicks: 2, badges: [{ id: 'writer', label: 'Writer' }] }],
    };
    const { unmount } = renderPage();
    expect(screen.queryByRole('checkbox', { name: /Writer/ })).toBeNull();
    unmount();

    features.badges = true;
    renderPage();
    fireEvent.click(screen.getByRole('checkbox', { name: /Writer/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
    expect(saveProfileMock.mock.calls[0][0].badges).toEqual(['writer']);
  });

  it('loads and saves three custom badge fields only when the feature is on', async () => {
    features.customBadges = true;
    profileValue = {
      ...profileValue,
      profile: { ...SEEDED_PROFILE, customBadges: ['First Timers'] },
    };
    renderPage();

    const fields = screen.getAllByLabelText(/Custom badge \d/);
    expect(fields).toHaveLength(3);
    expect(fields[0]).toHaveValue('First Timers');
    expect(fields[0]).toHaveAttribute('maxlength', '24');
    fireEvent.change(fields[1], { target: { value: '  News   nerd  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
    expect(saveProfileMock.mock.calls[0][0].customBadges).toEqual([
      'First Timers',
      'News nerd',
    ]);
  });

  it('refuses a custom badge rejected by the live block list and focuses its field', () => {
    features.customBadges = true;
    badgesConfig = { customBadgeBlockList: ['crypto'] };
    renderPage();

    const blocked = screen.getByLabelText('Custom badge 2');
    fireEvent.change(blocked, { target: { value: 'Crypto fan' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    expect(saveProfileMock).not.toHaveBeenCalled();
    expect(blocked).toHaveFocus();
    expect(blocked).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Custom badge 2 uses a word this event does not allow on badges. Change it or clear it, then save again.',
    );
  });

  it('accepts the ADR 0011 legitimate words the old substring check refused', async () => {
    features.customBadges = true;
    renderPage();
    fireEvent.change(screen.getByLabelText('Custom badge 1'), { target: { value: 'Badminton' } });
    fireEvent.change(screen.getByLabelText('Custom badge 2'), { target: { value: 'Impressionist' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalledTimes(2));
    expect(saveProfileMock.mock.calls[0]).toEqual([
      { customBadges: ['Badminton', 'Impressionist'], profileVisibility: 'attendees_only' },
      { user: authValue.user, previousCustomBadges: [] },
    ]);
    expect(saveProfileMock.mock.calls[1][0]).not.toHaveProperty('customBadges');
  });

  it('shows the server refusal on the right field, writes nothing else, and keeps unsaved edits', async () => {
    features.customBadges = true;
    profileValue = { ...profileValue, profile: { ...SEEDED_PROFILE, customBadges: ['Reader'] } };
    const refusal = Object.assign(new Error('refused'), { code: 'custom-badge-removed', index: 1 });
    saveProfileMock.mockImplementationOnce(() => Promise.reject(refusal));
    renderPage();
    fireEvent.change(screen.getByLabelText('Organization'), { target: { value: 'New desk' } });
    // Slot 2 is left empty, so the server's second entered badge is slot 3.
    fireEvent.change(screen.getByLabelText('Custom badge 3'), { target: { value: 'News nerd' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    const field = screen.getByLabelText('Custom badge 3');
    await waitFor(() => expect(field).toHaveFocus());
    expect(saveProfileMock).toHaveBeenCalledTimes(1);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Event staff removed custom badge 3 from your profile, so it cannot be added again. Choose a different badge or clear it, then save again.',
    );
    expect(screen.getByLabelText('Organization')).toHaveValue('New desk');
    expect(field).toHaveValue('News nerd');
    expect(showToastMock).toHaveBeenCalledWith(
      'Your profile was not saved. Your changes are still on this form.', { tone: 'error' },
    );
  });

  it('reads custom badges back after a lost answer and goes on when they are stored', async () => {
    features.customBadges = true;
    saveProfileMock.mockImplementationOnce(() => Promise.reject(Object.assign(new Error('lost'), { code: 'unconfirmed' })));
    confirmSaveMock.mockResolvedValueOnce('stored');
    renderPage();
    fireEvent.change(screen.getByLabelText('Custom badge 1'), { target: { value: 'News nerd' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalledTimes(2));
    expect(confirmSaveMock.mock.calls[0][1]).toEqual({ customBadges: ['News nerd'], profileVisibility: 'attendees_only' });
    await waitFor(() => expect(showToastMock).toHaveBeenCalledWith('Profile saved.'));
  });

  it('says custom badges with a lost answer could not be confirmed, not that they were not saved', async () => {
    features.customBadges = true;
    const lost = Object.assign(new Error('The server did not confirm your custom badges. They may be saved. Reload the page to check them before you save again.'), { code: 'unconfirmed' });
    saveProfileMock.mockImplementationOnce(() => Promise.reject(lost));
    renderPage();
    fireEvent.change(screen.getByLabelText('Custom badge 1'), { target: { value: 'News nerd' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('They may be saved.'));
    expect(saveProfileMock).toHaveBeenCalledTimes(1);
    expect(showToastMock).toHaveBeenCalledWith(
      'Your profile could not be confirmed. Reload the page to check it before you save again. Your changes are still on this form.',
      { tone: 'error' },
    );
    expect(showToastMock).not.toHaveBeenCalledWith('Your profile was not saved. Your changes are still on this form.', { tone: 'error' });
  });

  it('commits a narrower visibility with an added badge, before the photo and other fields', async () => {
    features.customBadges = true;
    features.publicAttendeeProfiles = true;
    profileValue = { ...profileValue, profile: { ...SEEDED_PROFILE, profileVisibility: 'public' } };
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /Nobody/ }));
    fireEvent.change(screen.getByLabelText('Custom badge 1'), { target: { value: 'News nerd' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalledTimes(2));
    expect(saveProfileMock.mock.calls[0][0]).toEqual({ customBadges: ['News nerd'], profileVisibility: 'private' });
    expect(saveProfileMock.mock.calls[1][0].profileVisibility).toBe('private');
  });

  it('writes nothing, badges included, when legacy profile text is over its bounds', async () => {
    features.customBadges = true;
    profileValue = { ...profileValue, profile: { ...SEEDED_PROFILE, bio: 'x'.repeat(2001) } };
    renderPage();
    fireEvent.change(screen.getByLabelText('Custom badge 1'), { target: { value: 'News nerd' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(showToastMock).toHaveBeenCalled());
    expect(saveProfileMock).not.toHaveBeenCalled();
  });

  it('leaves a wider visibility to the profile write that follows the badge save', async () => {
    features.customBadges = true;
    features.publicAttendeeProfiles = true;
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /Anyone/ }));
    fireEvent.change(screen.getByLabelText('Custom badge 1'), { target: { value: 'News nerd' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalledTimes(2));
    expect(saveProfileMock.mock.calls[0][0]).toEqual({ customBadges: ['News nerd'] });
    expect(saveProfileMock.mock.calls[1][0].profileVisibility).toBe('public');
  });

  it('shows a refusal that names no field, such as an unreadable policy, above the badges', async () => {
    features.customBadges = true;
    const refusal = Object.assign(new Error('Your custom badges could not be checked right now. Try saving again later.'), {
      code: 'policy-unavailable',
    });
    saveProfileMock.mockImplementationOnce(() => Promise.reject(refusal));
    renderPage();
    fireEvent.change(screen.getByLabelText('Custom badge 1'), { target: { value: 'Reader' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try saving again later.');
    expect(saveProfileMock).toHaveBeenCalledTimes(1);
  });

  it('marks a saved badge the current list refuses, and lets unrelated edits save', async () => {
    features.customBadges = true;
    badgesConfig = { customBadgeBlockList: ['crypto'] };
    profileValue = { ...profileValue, profile: { ...SEEDED_PROFILE, customBadges: ['Crypto fan'] } };
    renderPage();
    expect(screen.getByText(/Other attendees do not see this badge/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Organization'), { target: { value: 'New desk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalledTimes(1));
    expect(saveProfileMock.mock.calls[0][0]).not.toHaveProperty('customBadges');
    expect(saveProfileMock.mock.calls[0][0].organization).toBe('New desk');
  });

  it('lets an attendee remove saved badges while the feature is off', async () => {
    features.customBadges = false;
    profileValue = { ...profileValue, profile: { ...SEEDED_PROFILE, customBadges: ['Reader', 'Writer'] } };
    renderPage();
    expect(screen.getByText(/Custom badges are turned off for this event/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Custom badge 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Reader' }));
    expect(screen.queryByRole('button', { name: 'Remove Reader' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalledTimes(1));
    expect(saveProfileMock.mock.calls[0][0].customBadges).toEqual(['Writer']);
    expect(saveProfileMock.mock.calls[0][1]).toEqual({
      user: authValue.user, previousCustomBadges: ['Reader', 'Writer'],
    });
  });

  it('persists clearing a stored badge newly rejected by the live block list', async () => {
    features.customBadges = true;
    badgesConfig = { customBadgeBlockList: ['crypto'] };
    profileValue = {
      ...profileValue,
      profile: { ...SEEDED_PROFILE, customBadges: ['Crypto fan'] },
    };
    renderPage();

    fireEvent.change(screen.getByLabelText('Custom badge 1'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
    expect(saveProfileMock.mock.calls[0][0].customBadges).toEqual([]);
  });

  it('does not resend unchanged custom badges with unrelated profile edits', async () => {
    features.customBadges = true;
    profileValue = { ...profileValue, profile: { ...SEEDED_PROFILE, customBadges: ['News nerd'] } };
    renderPage();
    fireEvent.change(screen.getByLabelText('Organization'), { target: { value: 'New desk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
    expect(saveProfileMock.mock.calls[0][0]).not.toHaveProperty('customBadges');
  });

  it('merges remote removals while preserving a different unsaved custom badge', async () => {
    features.customBadges = true;
    profileValue = { ...profileValue, profile: { ...SEEDED_PROFILE, customBadges: ['News nerd', 'Local editor'] } };
    const view = renderPage();
    fireEvent.change(screen.getByLabelText('Custom badge 2'), { target: { value: 'Community editor' } });
    profileValue = { ...profileValue, profile: { ...profileValue.profile, customBadges: ['Local editor'] } };
    view.rerender(<MemoryRouter><Profile /></MemoryRouter>);
    expect(screen.getByLabelText('Custom badge 1')).toHaveValue('');
    expect(screen.getByLabelText('Custom badge 2')).toHaveValue('Community editor');
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
    expect(saveProfileMock.mock.calls[0][0].customBadges).toEqual(['Community editor']);
  });

  it('omits custom badges from the save when the feature is not exactly true', async () => {
    features.customBadges = 'true';
    profileValue = {
      ...profileValue,
      profile: { ...SEEDED_PROFILE, customBadges: ['First Timers'] },
    };
    renderPage();

    expect(screen.queryByLabelText('Custom badge 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
    expect(saveProfileMock.mock.calls[0][0]).not.toHaveProperty('customBadges');
  });

  it('enforces the category maxPicks in the form, instead of letting the projection truncate silently', async () => {
    features.badges = true;
    badgesConfig = {
      categories: [
        {
          id: 'craft',
          label: 'Craft',
          maxPicks: 1,
          badges: [
            { id: 'writer', label: 'Writer' },
            { id: 'editor', label: 'Editor' },
          ],
        },
      ],
    };
    renderPage();
    expect(screen.getByText('Pick up to 1 (0 chosen).')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Writer' }));
    // At the cap: the unchosen badge is no longer selectable, and the copy
    // says why rather than letting the save look complete and publish one.
    expect(screen.getByRole('checkbox', { name: 'Editor' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Writer' })).toBeEnabled();
    expect(
      screen.getByText('You’ve picked all 1 — clear one to choose another.'),
    ).toBeInTheDocument();

    // Clearing the pick frees the other one again.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Writer' }));
    expect(screen.getByRole('checkbox', { name: 'Editor' })).toBeEnabled();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Editor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
    expect(saveProfileMock.mock.calls[0][0].badges).toEqual(['editor']);
  });

  it('groups badges by category, with no cap copy for an uncapped category', () => {
    features.badges = true;
    badgesConfig = {
      categories: [
        { id: 'craft', label: 'Craft', badges: [{ id: 'writer', label: 'Writer' }] },
      ],
    };
    renderPage();
    expect(screen.getByRole('group', { name: 'Craft' })).toBeInTheDocument();
    expect(screen.queryByText(/Pick up to/)).toBeNull();
  });

  it('warns when the configured badge total is close to the platform limit', async () => {
    const { MAX_TOTAL_BADGES } = await import('shared/badges');
    features.badges = true;
    badgesConfig = {
      categories: [
        {
          id: 'craft',
          label: 'Craft',
          maxPicks: MAX_TOTAL_BADGES - 2,
          badges: Array.from({ length: MAX_TOTAL_BADGES - 2 }, (_, i) => ({ id: `b${i}` })),
        },
      ],
    };
    renderPage();
    expect(screen.getByText(new RegExp(`close to the platform.s ${MAX_TOTAL_BADGES}-badge total`)))
      .toBeInTheDocument();
  });

  it('does not warn when the configured badge total is well under the platform limit', async () => {
    features.badges = true;
    badgesConfig = {
      categories: [{ id: 'craft', label: 'Craft', maxPicks: 2, badges: [{ id: 'writer', label: 'Writer' }] }],
    };
    renderPage();
    expect(screen.queryByText(/close to the platform/)).toBeNull();
  });
});

// syncUserPublic deletes a saved photo after users_public names the new
// path. This page deletes only a new object whose profile write failed.
describe('the profile photo lifecycle', () => {
  const withPhoto = { ...SEEDED_PROFILE, photoPath: 'profile-photos/u1/old.png' };

  it('keeps a pending photo local while legacy text is oversized and allows a corrected retry', async () => {
    installPhotoCropStubs();
    try {
      profileValue = { profile: { ...withPhoto, bio: 'x'.repeat(2001) }, status: 'ready', needsProfileSetup: false };
      renderPage();
      fireEvent.change(screen.getByLabelText(/^Replace photo/), {
        target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] },
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Use this crop' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
      await waitFor(() => expect(showToastMock).toHaveBeenCalled());
      expect(uploadProfilePhotoMock).not.toHaveBeenCalled();
      expect(saveProfileMock).not.toHaveBeenCalled();
      expect(deleteOwnPhotoMock).not.toHaveBeenCalled();
      expect(screen.getByAltText('Your new profile photo')).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('About you'), { target: { value: 'A corrected bio.' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
      await waitFor(() => expect(saveProfileMock).toHaveBeenCalledTimes(1));
      expect(uploadProfilePhotoMock).toHaveBeenCalledTimes(1);
      expect(saveProfileMock.mock.calls[0][0].bio).toBe('A corrected bio.');
    } finally {
      uninstallPhotoCropStubs();
    }
  });

  it('deletes nothing when a removal is never saved', async () => {
    profileValue = { profile: withPhoto, status: 'ready', needsProfileSetup: false };
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    expect(deleteOwnPhotoMock).not.toHaveBeenCalled();
  });

  it('saves a removal without deleting the object from the browser', async () => {
    profileValue = { profile: withPhoto, status: 'ready', needsProfileSetup: false };
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
    expect(saveProfileMock.mock.calls[0][0].photoPath).toBeNull();
    expect(deleteOwnPhotoMock).not.toHaveBeenCalled();
  });

  it('keeps the object when a save fails', async () => {
    saveProfileMock.mockRejectedValueOnce(new Error('permission denied'));
    profileValue = { profile: withPhoto, status: 'ready', needsProfileSetup: false };
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(showToastMock).toHaveBeenCalled());
    expect(deleteOwnPhotoMock).not.toHaveBeenCalled();
  });

  it('leaves an unchanged photo alone across a save', async () => {
    profileValue = { profile: withPhoto, status: 'ready', needsProfileSetup: false };
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
    expect(deleteOwnPhotoMock).not.toHaveBeenCalled();
  });

  it('does not save while the crop step is open', async () => {
    installPhotoCropStubs();
    try {
      profileValue = { profile: withPhoto, status: 'ready', needsProfileSetup: false };
      renderPage();
      fireEvent.change(screen.getByLabelText(/^Replace photo/), {
        target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] },
      });
      const save = screen.getByRole('button', { name: 'Save profile' });
      expect(save).toBeDisabled();
      fireEvent.submit(save.closest('form'));
      expect(saveProfileMock).not.toHaveBeenCalled();
      expect(uploadProfilePhotoMock).not.toHaveBeenCalled();
    } finally {
      uninstallPhotoCropStubs();
    }
  });

  it('uploads a new photo only when the profile is saved', async () => {
    installPhotoCropStubs();
    try {
      uploadProfilePhotoMock.mockResolvedValueOnce({ path: 'profile-photos/u1/fresh/photo.png' });
      profileValue = { profile: withPhoto, status: 'ready', needsProfileSetup: false };
      renderPage();
      fireEvent.change(screen.getByLabelText(/^Replace photo/), {
        target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] },
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Use this crop' }));
      expect(uploadProfilePhotoMock).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
      await waitFor(() => expect(saveProfileMock).toHaveBeenCalled());
      expect(uploadProfilePhotoMock).toHaveBeenCalledTimes(1);
      expect(saveProfileMock.mock.calls[0][0].photoPath).toBe('profile-photos/u1/fresh/photo.png');
      expect(deleteOwnPhotoMock).not.toHaveBeenCalled();
    } finally {
      uninstallPhotoCropStubs();
    }
  });

  it('deletes a new photo when the save fails and leaves the saved photo', async () => {
    installPhotoCropStubs();
    try {
      uploadProfilePhotoMock.mockResolvedValueOnce({ path: 'profile-photos/u1/fresh/photo.png' });
      saveProfileMock.mockRejectedValueOnce(new Error('permission denied'));
      profileValue = { profile: withPhoto, status: 'ready', needsProfileSetup: false };
      renderPage();
      fireEvent.change(screen.getByLabelText(/^Replace photo/), {
        target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] },
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Use this crop' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

      await waitFor(() => expect(deleteOwnPhotoMock).toHaveBeenCalledWith('profile-photos/u1/fresh/photo.png'));
      expect(deleteOwnPhotoMock).not.toHaveBeenCalledWith('profile-photos/u1/old.png');
      expect(showToastMock).toHaveBeenCalledWith('Your profile could not be saved. Try again.', { tone: 'error' });
    } finally {
      uninstallPhotoCropStubs();
    }
  });

  it('deletes a new photo when a save with no answer is refused later', async () => {
    installPhotoCropStubs();
    const sent = Promise.withResolvers();
    try {
      uploadProfilePhotoMock.mockResolvedValueOnce({ path: 'profile-photos/u1/fresh/photo.png' });
      saveProfileMock.mockReturnValueOnce(sent.promise);
      profileValue = { profile: withPhoto, status: 'ready', needsProfileSetup: false };
      renderPage();
      fireEvent.change(screen.getByLabelText(/^Replace photo/), {
        target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] },
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Use this crop' }));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(showToastMock).toHaveBeenLastCalledWith(expect.stringContaining('There is no answer yet.'), { tone: 'error', duration: 0 });
      expect(deleteOwnPhotoMock).not.toHaveBeenCalled();
      sent.reject(new Error('permission denied'));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(deleteOwnPhotoMock).toHaveBeenCalledWith('profile-photos/u1/fresh/photo.png');
    } finally {
      vi.useRealTimers();
      uninstallPhotoCropStubs();
    }
  });

  it('retries the same new photo when cleanup fails, and uploads a different one after cleanup works', async () => {
    installPhotoCropStubs();
    try {
      uploadProfilePhotoMock
        .mockResolvedValueOnce({ path: 'profile-photos/u1/fresh/photo.png' })
        .mockResolvedValueOnce({ path: 'profile-photos/u1/retry/photo.png' });
      saveProfileMock
        .mockRejectedValueOnce(new Error('permission denied'))
        .mockRejectedValueOnce(new Error('permission denied'));
      deleteOwnPhotoMock.mockRejectedValueOnce(new Error('network'));
      profileValue = { profile: withPhoto, status: 'ready', needsProfileSetup: false };
      renderPage();
      fireEvent.change(screen.getByLabelText(/^Replace photo/), {
        target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] },
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Use this crop' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

      await waitFor(() => expect(showToastMock).toHaveBeenCalledWith(
        'Your profile could not be saved. The new photo is still public. Try again.',
        { tone: 'error' },
      ));
      expect(uploadProfilePhotoMock).toHaveBeenCalledTimes(1);

      deleteOwnPhotoMock.mockResolvedValueOnce();
      fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
      await waitFor(() => expect(showToastMock).toHaveBeenCalledTimes(2));
      expect(uploadProfilePhotoMock).toHaveBeenCalledTimes(1);
      expect(saveProfileMock.mock.calls[1][0].photoPath).toBe('profile-photos/u1/fresh/photo.png');
      expect(showToastMock).toHaveBeenLastCalledWith('Your profile could not be saved. Try again.', { tone: 'error' });

      fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
      await waitFor(() => expect(saveProfileMock).toHaveBeenCalledTimes(3));
      expect(uploadProfilePhotoMock).toHaveBeenCalledTimes(2);
      expect(saveProfileMock.mock.calls[2][0].photoPath).toBe('profile-photos/u1/retry/photo.png');
    } finally {
      uninstallPhotoCropStubs();
    }
  });
});
