import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auth } from '../firebase.js';
import { uploadProfilePhoto } from './photoUpload.js';

const request = vi.fn();

beforeEach(() => {
  auth.currentUser = { uid: 'owner', getIdToken: vi.fn(async () => 'test-id-token') };
  request.mockReset().mockResolvedValue({
    ok: true,
    json: async () => ({ path: 'profile-photos/owner/server-id/photo.webp', expiresAtMs: 20_000 }),
  });
  vi.stubGlobal('fetch', request);
  vi.stubEnv('VITE_FUNCTIONS_ORIGIN', 'https://functions.example.test');
});

afterEach(() => {
  delete auth.currentUser;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('profile photo upload', () => {
  it('posts bytes to the bounded endpoint with the current auth token', async () => {
    const file = new File(['photo'], 'a.png', { type: 'image/png' });
    expect(await uploadProfilePhoto({ uid: 'owner', file })).toEqual({ path: 'profile-photos/owner/server-id/photo.webp', expiresAtMs: 20_000 });
    expect(request).toHaveBeenCalledWith('https://functions.example.test/profilePhotoUpload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-id-token', 'Idempotency-Key': expect.stringMatching(/^[0-9a-f]{32}$/) },
      body: JSON.stringify({ contentType: 'image/png', data: 'cGhvdG8=' }),
      signal: expect.any(AbortSignal),
    });
  });
  it('refuses a signed-out or mismatched account before sending bytes', async () => {
    const file = new File(['photo'], 'a.png', { type: 'image/png' });
    await expect(uploadProfilePhoto({ uid: 'other', file })).rejects.toThrow('Sign in again');
    auth.currentUser = null;
    await expect(uploadProfilePhoto({ uid: 'owner', file })).rejects.toThrow('Sign in again');
    expect(request).not.toHaveBeenCalled();
  });
  it('surfaces quota and network errors to the existing save flow', async () => {
    const file = new File(['photo'], 'a.png', { type: 'image/png' });
    request.mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: async () => ({ error: { code: 'photo-quota', message: 'Photo storage is full.' } }),
    });
    await expect(uploadProfilePhoto({ uid: 'owner', file })).rejects.toThrow('Photo storage is full.');
    // A lost answer is retried with the same key before it is reported.
    request.mockRejectedValue(new Error('network'));
    await expect(uploadProfilePhoto({ uid: 'owner', file })).rejects.toMatchObject({ code: 'unconfirmed' });
  });
  describe('on a slow signal', () => {
    // An answer after `ms`, unless the request is ended first.
    const answerAfter = (ms) => request.mockImplementation((_url, { signal } = {}) => new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason));
      if (ms !== null) setTimeout(() => resolve({ ok: true, json: async () => ({ path: 'profile-photos/owner/slow/photo.webp' }) }), ms);
    }));
    const upload = (bytes) => {
      const result = { done: vi.fn(), failed: vi.fn() };
      const file = new File([new Uint8Array(bytes)], 'a.png', { type: 'image/png' });
      uploadProfilePhoto({ uid: 'owner', file }).then(result.done, result.failed);
      return result;
    };
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it('lets a large photo that needs six minutes finish', async () => {
      answerAfter(360_000);
      const { done, failed } = upload(1_900_000);
      await vi.waitFor(() => expect(request).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(360_000);
      expect(failed).not.toHaveBeenCalled();
      expect(done).toHaveBeenCalledWith(expect.objectContaining({ path: 'profile-photos/owner/slow/photo.webp' }));
    });

    it('ends an upload with no answer after the time for its bytes and 20 seconds, as unconfirmed', async () => {
      answerAfter(null);
      // 187,500 bytes are 250,000 as base64: 40 seconds at 50 kbit/s.
      const { failed } = upload(187_500);
      await vi.waitFor(() => expect(request).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(59_000);
      expect(failed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code: 'unconfirmed' }));
    });
  });
});
