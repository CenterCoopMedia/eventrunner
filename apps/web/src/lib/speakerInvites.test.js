import { afterEach, describe, expect, it, vi } from 'vitest';
import { reloadPage } from '@/lib/pageReload.js';
import { acceptSpeakerInvite } from './speakerInvites.js';

vi.mock('./firebaseSettings.js', () => ({ functionsOrigin: () => 'https://functions.example.test' }));
vi.mock('./firebaseLoader.js', () => ({ appCheckHeaders: async () => ({}) }));
vi.mock('./demoMode.js', () => ({ IS_DEMO: false }));

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const keyOf = (call) => call[1].headers['Idempotency-Key'];

afterEach(() => { vi.restoreAllMocks(); });

describe('acceptSpeakerInvite', () => {
  it('sends an accept that already ran again with a new key, so the speaker sees the success and no reload', async () => {
    const accepted = { speakerId: 'sp-1', speakerName: 'Ada Lee', emailMismatch: false };
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json(409, { error: { code: 'already-done', message: 'This request already ran.' } }))
      .mockResolvedValueOnce(json(200, accepted));
    vi.stubGlobal('fetch', fetch);

    await expect(acceptSpeakerInvite({ token: 'invite-token', idToken: 'id-token' })).resolves.toEqual(accepted);
    expect(fetch).toHaveBeenCalledTimes(3);
    // The lost answer is retried with its key; the repeat after already-done
    // is a new request that the endpoint's same-account path answers.
    expect(keyOf(fetch.mock.calls[1])).toBe(keyOf(fetch.mock.calls[0]));
    expect(keyOf(fetch.mock.calls[2])).not.toBe(keyOf(fetch.mock.calls[0]));
    expect(reloadPage).not.toHaveBeenCalled();
  });
});
