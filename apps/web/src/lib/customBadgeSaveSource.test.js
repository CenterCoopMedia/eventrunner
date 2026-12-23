import { afterEach, describe, expect, it, vi } from 'vitest';
import { reloadPage } from '@/lib/pageReload.js';
import { saveOwnCustomBadges } from './customBadgeSaveSource.js';

vi.mock('./firebaseSettings.js', () => ({ functionsOrigin: () => 'https://functions.example.test' }));

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

afterEach(() => { vi.unstubAllGlobals(); });

describe('saveOwnCustomBadges', () => {
  it('reports a save that already ran as unconfirmed, so the profile form reads it back and keeps its other edits', async () => {
    reloadPage.mockClear();
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json(409, { error: { code: 'already-done', message: 'This request already ran.' } }));
    vi.stubGlobal('fetch', fetch);
    const user = { uid: 'u1', getIdToken: async () => 'id-token' };

    await expect(saveOwnCustomBadges(user, [{ label: 'Speaker' }])).rejects.toMatchObject({ code: 'unconfirmed' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it('ends a save that gets no answer after 20 seconds as unconfirmed', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', vi.fn((_url, { signal } = {}) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason));
      })));
      const failed = vi.fn();
      saveOwnCustomBadges({ uid: 'u1', getIdToken: async () => 'id-token' }, ['Speaker']).catch(failed);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code: 'unconfirmed' }));
    } finally {
      vi.useRealTimers();
    }
  });
});
