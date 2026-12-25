// The profile sidebar: the account-setup wait (#614) and who can see the profile.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';
import ProfileSidebar from './ProfileSidebar.jsx';

const PENDING = { profile: null, status: 'pending-account', needsProfileSetup: false };
let features;
let account;
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features, badges: {} }),
}));
vi.mock('../contexts/ProfileContext.jsx', () => ({
  useProfile: () => account,
}));
beforeEach(() => { features = {}; account = PENDING; });

describe('ProfileSidebar', () => {
  it('says that only attendees see a public profile while public profiles are off', () => {
    account = { profile: { displayName: 'Ada', profileVisibility: 'public' }, status: 'ready', needsProfileSetup: false };
    const spanish = { ...englishLanguage, language: 'es', text: (_english, words) => words };
    const page = (language) => <LanguageContext.Provider value={language}><MemoryRouter><ProfileSidebar /></MemoryRouter></LanguageContext.Provider>;
    const { rerender } = render(page(englishLanguage));
    expect(screen.getByText('Visible to attendees')).toBeVisible();
    rerender(page(spanish));
    expect(screen.getByText('Visible para asistentes')).toBeVisible();
    features = { publicAttendeeProfiles: true };
    rerender(page(englishLanguage));
    expect(screen.getByText('Visible to anyone')).toBeVisible();
  });

  it('shows account setup through the shared loading stages, with one status region', () => {
    vi.useFakeTimers();
    try {
      render(<MemoryRouter><ProfileSidebar /></MemoryRouter>);
      const label = screen.getByText('Setting up your account…');
      const feedback = label.closest('[data-loading-stage]');
      expect(feedback).toHaveAttribute('data-loading-stage', 'initial');
      expect(screen.getAllByRole('status')).toHaveLength(1);
      act(() => vi.advanceTimersByTime(60_000));
      expect(feedback).toHaveAttribute('data-loading-stage', 'prolonged');
      expect(screen.getAllByRole('status')).toHaveLength(1);
      expect(screen.getByRole('status')).toHaveTextContent('We haven’t received a result after a minute.');
    } finally {
      vi.useRealTimers();
    }
  });
});
