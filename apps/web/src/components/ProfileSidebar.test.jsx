// The account-setup wait in the profile sidebar (#614).
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import ProfileSidebar from './ProfileSidebar.jsx';

vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features: {}, badges: {} }),
}));
vi.mock('../contexts/ProfileContext.jsx', () => ({
  useProfile: () => ({ profile: null, status: 'pending-account', needsProfileSetup: false }),
}));

describe('ProfileSidebar', () => {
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
