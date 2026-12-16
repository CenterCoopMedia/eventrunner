import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const { setLatestUpdatesPending, subscribeLatestUpdates, detach } = vi.hoisted(() => {
  const detach = vi.fn();
  return { setLatestUpdatesPending: vi.fn(), subscribeLatestUpdates: vi.fn(() => detach), detach };
});

vi.mock('../components/blocks/registry.jsx', () => ({
  loadLatestUpdatesBlock: async () => ({ subscribeLatestUpdates }),
}));
vi.mock('../contexts/PublicLanguageProvider.jsx', () => ({
  usePublicContent: () => ({
    pages: [],
    getSectionBlocks: () => [{ blockType: 'latest_updates' }],
    setLatestUpdatesPending,
  }),
}));
vi.mock('./contentSource.js', () => ({ streamAnswers: () => true }));

import { usePageSectionBlocks } from './usePageSectionBlocks.js';

it('keeps the page pending until the rendered Latest updates read settles', async () => {
  const { result, unmount } = renderHook(() => usePageSectionBlocks([{ id: 'news' }], { updates: true }));
  expect(setLatestUpdatesPending).toHaveBeenLastCalledWith(true);
  expect(result.current('news')).toEqual([]);
  await waitFor(() => expect(subscribeLatestUpdates).toHaveBeenCalledOnce());

  const [onNext, onSettled] = subscribeLatestUpdates.mock.calls[0];
  act(() => onNext((block) => [{ ...block, updates: [{ title: 'Latest post' }] }]));
  expect(result.current('news')[0].updates[0].title).toBe('Latest post');
  expect(setLatestUpdatesPending).toHaveBeenLastCalledWith(true);

  act(onSettled);
  expect(setLatestUpdatesPending).toHaveBeenLastCalledWith(false);
  unmount();
  expect(detach).toHaveBeenCalledOnce();
});
