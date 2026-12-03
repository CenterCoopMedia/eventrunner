import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const call = vi.fn();
const posts = new Map();
const loadModerationPost = vi.fn(async (id) => posts.get(id) ?? null);
vi.mock('../socialModerationSource.js', () => ({
  REPORT_LIMIT: 50,
  loadSocialReports: async () => [{ id: 'r1', postId: 'post-a', createdAt: new Date('2026-12-02T18:15:00Z') }],
  loadModerationPost: (id) => loadModerationPost(id),
}));
vi.mock('../adminApi.js', () => ({ useAdminApi: () => call }));
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user: { uid: 'staff' }, adminStatus: 'admin', adminTier: 'staff' }) }));

import AdminFeedModeration from './AdminFeedModeration.jsx';

const unconfirmed = () => Object.assign(new Error('No answer'), { code: 'unconfirmed', status: 0 });

async function removeFirstPost() {
  render(<MemoryRouter><AdminFeedModeration /></MemoryRouter>);
  const row = (await screen.findByText('A reported post.')).closest('li');
  fireEvent.click(within(row).getByRole('button', { name: 'Remove post' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Remove this post' }));
  return row;
}

beforeEach(() => {
  posts.clear();
  posts.set('post-a', { state: 'active', text: 'A reported post.' });
  call.mockReset();
  loadModerationPost.mockClear();
});
afterEach(cleanup);

describe('feed moderation removal', () => {
  it('shows the post text first under a plain heading, with no storage id on the page', async () => {
    render(<MemoryRouter><AdminFeedModeration /></MemoryRouter>);
    const row = (await screen.findByText('A reported post.')).closest('li');
    expect(within(row).getByRole('heading', { name: 'Reported post' })).toBeInTheDocument();
    expect(row).toHaveAttribute('data-post-id', 'post-a');
    expect(row).not.toHaveTextContent('post-a');
  });

  it('reads the post again after an unconfirmed removal and reports it removed when it was', async () => {
    call.mockImplementationOnce(async () => {
      posts.set('post-a', { state: 'removed' });
      throw unconfirmed();
    });
    const row = await removeFirstPost();
    expect(await within(row).findByText('Post removed.')).toBeInTheDocument();
    expect(within(row).queryByText('A reported post.')).toBeNull();
    expect(within(row).queryByRole('alert')).toBeNull();
  });

  it('keeps the outcome open when the read still shows the post, since the request may yet finish', async () => {
    call.mockRejectedValueOnce(unconfirmed());
    const row = await removeFirstPost();
    expect(await within(row).findByText(/The removal got no answer, so we cannot tell yet whether it worked\./)).toBeInTheDocument();
    expect(within(row).getByText('A reported post.')).toBeInTheDocument();
  });

  it('hides the reports when the read after a lost answer is refused for access', async () => {
    call.mockRejectedValueOnce(unconfirmed());
    loadModerationPost.mockImplementationOnce(async (id) => posts.get(id))
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    await removeFirstPost();
    expect(await screen.findByText(/Your staff access could not be confirmed/)).toBeInTheDocument();
    expect(screen.queryByText('A reported post.')).toBeNull();
  });

  it('says the post is still in the feed when the server refused the removal', async () => {
    call.mockRejectedValueOnce(Object.assign(new Error('Refused'), { code: 'internal', status: 500 }));
    const row = await removeFirstPost();
    expect(await within(row).findByText('The post was not removed. It is still in the feed. You can try again.')).toBeInTheDocument();
  });

  it('says the outcome is unknown when the post cannot be read either', async () => {
    call.mockRejectedValueOnce(unconfirmed());
    // The first read draws the post; the read after the lost answer fails.
    loadModerationPost.mockImplementationOnce(async (id) => posts.get(id)).mockRejectedValueOnce(new Error('offline'));
    const row = await removeFirstPost();
    await waitFor(() => expect(call).toHaveBeenCalled());
    expect(await within(row).findByText(/we cannot tell whether the post was removed/)).toBeInTheDocument();
  });
});
