// The badge settings page shows the server's refusal of the badge total,
// which no one field holds, under the categories (issue 2616).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { AdminApiError } from '../adminApi.js';

const callMock = vi.fn();
vi.mock('../adminApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useAdminApi: () => callMock,
}));
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
const BADGES = {
  categories: [{ id: 'craft', label: 'Craft', maxPicks: 2, badges: [{ id: 'audio', label: 'Audio' }, { id: 'video', label: 'Video' }] }],
};
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ badges: BADGES, sources: { badges: 'live' } }),
}));
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user: { uid: 'staff' }, adminStatus: 'admin', adminTier: 'staff' }) }));
vi.mock('../editHold.jsx', () => ({ EditHold: ({ children }) => children }));

import AdminBadgeSettings from './AdminBadgeSettings.jsx';

beforeEach(() => {
  callMock.mockReset();
});

describe('AdminBadgeSettings', () => {
  it('shows the server\'s refusal of the badge total under the categories', async () => {
    // validateBadgesConfig's words (packages/shared/src/config/schema.cjs); schema.test.cjs pins them.
    const words = 'An attendee could choose 41 badges across all categories, over the platform limit of 40. Lower the max picks of one or more categories.';
    callMock.mockRejectedValue(new AdminApiError({ code: 'bad-request', status: 400, message: `Invalid badges: badges: ${words}` }));
    render(<MemoryRouter><AdminBadgeSettings /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Category 1 max picks'), { target: { value: '1' } });
    fireEvent.click(within(screen.getByRole('region', { name: 'Unsaved changes' })).getByRole('button', { name: /^Save/ }));
    const shown = () => screen.getAllByText(/An attendee could choose 41 badges across all categories/);
    await waitFor(() => expect(shown()).toHaveLength(2));
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    const [underCategories] = shown().filter((element) => !element.closest('[role="alert"]'));
    expect(underCategories).toHaveTextContent(words);
    expect(underCategories.closest('.admin-panel')).toHaveTextContent(/^Categories/);
  });
});
